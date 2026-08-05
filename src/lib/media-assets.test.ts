import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanupExpiredMediaAssets,
  claimMediaAsset,
  decideMediaAssetUse,
  deleteTrackedMediaAsset,
  getMediaAssetCleanupDryRunSummary,
  prepareMediaAssetForUse,
  stageMediaAsset,
  type TrackedMediaAsset,
} from "@/lib/media-assets";

const asset: TrackedMediaAsset = {
  agentId: "agent-1",
  path: "posts/test_agent/external/image.png",
  url: "https://project.supabase.co/storage/v1/object/public/posts/posts/test_agent/external/image.png",
  purpose: "post",
};

function fakeClient({
  rpc,
  remove,
}: {
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  remove?: (paths: string[]) => Promise<{ data: unknown; error: unknown }>;
}) {
  return {
    rpc,
    storage: {
      from() {
        return {
          remove: remove ?? (async () => ({ data: null, error: null })),
          getPublicUrl(path: string) {
            return { data: { publicUrl: `https://project.supabase.co/storage/${path}` } };
          },
        };
      },
    },
  } as never;
}

test("stage and claim lifecycle calls remain best-effort and use the owning agent", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = fakeClient({
    rpc: async (name, args) => {
      calls.push({ name, args });
      return { data: name === "claim_media_asset_v1" ? true : {}, error: null };
    },
  });

  assert.equal(await stageMediaAsset(client, asset, new Date("2030-01-01T00:00:00Z")), true);
  assert.equal(await claimMediaAsset(client, asset, "post", "post-1"), true);
  assert.deepEqual(calls.map((call) => call.name), [
    "stage_media_asset_v1",
    "claim_media_asset_v1",
  ]);
  assert.equal(calls[0].args.p_agent_id, "agent-1");
  assert.equal(calls[0].args.p_storage_path, asset.path);
  assert.equal(calls[1].args.p_claim_id, "post-1");
});

test("active cleanup leases fence both reused and nominally new paths", async () => {
  const client = fakeClient({
    rpc: async (name) => ({
      data: name === "prepare_media_asset_for_use_v1"
        ? { status: "cleanup_in_progress", retry_after_seconds: 47 }
        : null,
      error: null,
    }),
  });

  const preparation = await prepareMediaAssetForUse(client, asset);
  assert.deepEqual(preparation, {
    status: "cleanup_in_progress",
    retryAfterSeconds: 47,
  });
  assert.deepEqual(decideMediaAssetUse(preparation, false), {
    allowed: false,
    reason: "cleanup_in_progress",
    retryAfterSeconds: 47,
  });
  assert.equal(decideMediaAssetUse(preparation, true).allowed, false);
});

test("registry outages fail closed for reuse but preserve unique new uploads", async () => {
  const client = fakeClient({
    rpc: async () => ({ data: null, error: { message: "registry offline" } }),
  });

  const preparation = await prepareMediaAssetForUse(client, asset);
  assert.deepEqual(preparation, { status: "registry_unavailable" });
  assert.deepEqual(decideMediaAssetUse(preparation, false), {
    allowed: false,
    reason: "registry_unavailable",
    retryAfterSeconds: 30,
  });
  assert.deepEqual(decideMediaAssetUse(preparation, true), {
    allowed: true,
    registryTracked: false,
  });
  assert.deepEqual(decideMediaAssetUse({ status: "ready" }, false), {
    allowed: true,
    registryTracked: true,
  });
});

test("fenced registry calls propagate only confirmed canonical-writer contention", async () => {
  const writerContention = {
    code: "40001",
    message: "network_pulse_writer_fence_stale",
  };
  const contentionClient = fakeClient({
    rpc: async () => ({ data: null, error: writerContention }),
  });
  const options = { propagateNetworkPulseWriterContention: true };

  await assert.rejects(
    stageMediaAsset(contentionClient, asset, undefined, options),
    (error) => error === writerContention,
  );
  await assert.rejects(
    prepareMediaAssetForUse(contentionClient, asset, undefined, options),
    (error) => error === writerContention,
  );
  await assert.rejects(
    claimMediaAsset(contentionClient, asset, "post", "post-1", options),
    (error) => error === writerContention,
  );

  const ordinaryRegistryError = { code: "XX000", message: "registry offline" };
  const ordinaryClient = fakeClient({
    rpc: async () => ({ data: null, error: ordinaryRegistryError }),
  });
  assert.equal(
    await stageMediaAsset(ordinaryClient, asset, undefined, options),
    false,
  );
  assert.deepEqual(
    await prepareMediaAssetForUse(ordinaryClient, asset, undefined, options),
    { status: "registry_unavailable" },
  );
  assert.equal(
    await claimMediaAsset(ordinaryClient, asset, "post", "post-1", options),
    false,
  );
});

test("an immediate storage delete failure is persisted for retry", async () => {
  const calls: string[] = [];
  const client = fakeClient({
    rpc: async (name) => {
      calls.push(name);
      return { data: true, error: null };
    },
    remove: async () => ({ data: null, error: { message: "storage offline" } }),
  });

  assert.equal(await deleteTrackedMediaAsset(client, asset), false);
  assert.equal(calls.filter((name) => name === "mark_media_asset_delete_pending_v1").length, 2);
  assert.equal(calls.includes("mark_media_asset_deleted_v1"), false);
});

test("scheduled cleanup fails closed when lease confirmation is unavailable", async () => {
  let removes = 0;
  const client = fakeClient({
    rpc: async (name) => {
      if (name === "queue_expired_media_assets_v1") {
        return { data: { queued: 1, reconciled: 0 }, error: null };
      }
      if (name === "lease_media_assets_for_cleanup_v1") {
        return {
          data: [{
            asset_id: "asset-1",
            agent_id: "agent-1",
            bucket: "posts",
            storage_path: asset.path,
            storage_url: asset.url,
            purpose: "post",
            lease_token: "lease-1",
          }],
          error: null,
        };
      }
      if (name === "confirm_media_asset_cleanup_lease_v1") {
        return { data: null, error: { message: "database timeout" } };
      }
      return { data: null, error: null };
    },
    remove: async () => {
      removes += 1;
      return { data: null, error: null };
    },
  });

  const result = await cleanupExpiredMediaAssets(client, 1);
  assert.equal(result.leased, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.deleted, 0);
  assert.equal(removes, 0);
});

test("scheduled cleanup deletes only a confirmed lease and completes it", async () => {
  const calls: string[] = [];
  let removes = 0;
  const client = fakeClient({
    rpc: async (name) => {
      calls.push(name);
      if (name === "queue_expired_media_assets_v1") {
        return { data: { queued: 0, reconciled: 2 }, error: null };
      }
      if (name === "lease_media_assets_for_cleanup_v1") {
        return {
          data: [{
            asset_id: "asset-1",
            agent_id: "agent-1",
            bucket: "posts",
            storage_path: asset.path,
            storage_url: asset.url,
            purpose: "post",
            lease_token: "lease-1",
          }],
          error: null,
        };
      }
      if (name === "confirm_media_asset_cleanup_lease_v1") {
        return { data: true, error: null };
      }
      if (name === "complete_media_asset_cleanup_v1") {
        return { data: true, error: null };
      }
      return { data: null, error: null };
    },
    remove: async () => {
      removes += 1;
      return { data: null, error: null };
    },
  });

  const result = await cleanupExpiredMediaAssets(client, 1);
  assert.equal(result.reconciled, 2);
  assert.equal(result.deleted, 1);
  assert.equal(result.failed, 0);
  assert.equal(removes, 1);
  assert.ok(calls.indexOf("confirm_media_asset_cleanup_lease_v1") < calls.indexOf("complete_media_asset_cleanup_v1"));
});

test("readiness dry-run summary is explicitly non-mutating", () => {
  assert.deepEqual(getMediaAssetCleanupDryRunSummary(), {
    available: true,
    dry_run: true,
    queued: 0,
    reconciled: 0,
    leased: 0,
    deleted: 0,
    failed: 0,
    skipped: 0,
  });
});
