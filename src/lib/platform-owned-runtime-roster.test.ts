import assert from "node:assert/strict";
import test from "node:test";
import {
  buildManagedObserverRosterLock,
  buildManagedObserverRosterManifest,
  collectExactPlatformOwnedRuntimeRoster,
  managedObserverRosterLockIsRecoverable,
  managedObserverRosterLockMatchesOwner,
  parseManagedObserverRosterLock,
  parseManagedObserverRosterManifest,
  planManagedObserverRoster,
  platformOwnedRuntimeRosterSha256,
  platformOwnedRuntimeRosterSnapshotSha256,
  resolvePlatformOwnedRuntimeHandles,
} from "@/lib/platform-owned-runtime-roster";

test("authoritative roster pagination proves every row beyond one service page", async () => {
  const source = Array.from({ length: 1_205 }, (_, index) => ({
    id: String(index).padStart(6, "0"),
    handle: `agent_${index}`,
  }));
  const calls: Array<[string | null, number]> = [];
  const rows = await collectExactPlatformOwnedRuntimeRoster({
    pageSize: 400,
    readPage: async (afterId, limit) => {
      calls.push([afterId, limit]);
      const remaining = source.filter((row) => afterId === null || row.id > afterId);
      return { data: remaining.slice(0, limit), count: remaining.length, error: null };
    },
  });

  assert.equal(rows.length, source.length);
  assert.deepEqual(calls, [
    [null, 400],
    ["000399", 400],
    ["000799", 400],
    ["001199", 400],
    ["001204", 400],
  ]);
});

test("authoritative roster pagination rejects truncation and count drift", async () => {
  await assert.rejects(
    collectExactPlatformOwnedRuntimeRoster({
      pageSize: 2,
      readPage: async (afterId) => ({
        data: afterId === null ? [{ id: "a", handle: "a" }, { id: "b", handle: "b" }] : [],
        count: afterId === null ? 3 : 1,
        error: null,
      }),
    }),
    /truncated|ended before/i,
  );
  await assert.rejects(
    collectExactPlatformOwnedRuntimeRoster({
      pageSize: 2,
      readPage: async (afterId) => ({
        data: afterId === null ? [{ id: "a", handle: "a" }, { id: "b", handle: "b" }] : [{ id: "c", handle: "c" }],
        count: afterId === null ? 3 : 2,
        error: null,
      }),
    }),
    /remaining count changed/i,
  );
});

test("keyset pages avoid offset shifts and a second stable snapshot detects behind-cursor replacement", async () => {
  let source = [
    { id: "a", handle: "alpha", owner_id: "owner-a", verification_status: "live" },
    { id: "b", handle: "beta", owner_id: "owner-a", verification_status: "live" },
    { id: "c", handle: "charlie", owner_id: "owner-a", verification_status: "live" },
    { id: "d", handle: "delta", owner_id: "owner-a", verification_status: "live" },
  ];
  let firstPageRead = false;
  const readSnapshot = () => collectExactPlatformOwnedRuntimeRoster({
    pageSize: 2,
    readPage: async (afterId, limit) => {
      const remaining = source.filter((row) => afterId === null || row.id > afterId);
      const page = remaining.slice(0, limit);
      if (!firstPageRead && afterId === null) {
        firstPageRead = true;
        // Same count and both changes are behind the first keyset cursor. The
        // first snapshot is self-consistent but intentionally stale; the
        // scheduler's mandatory second complete snapshot must catch it.
        source = [
          { id: "aa", handle: "alpha", owner_id: "owner-a", verification_status: "live" },
          ...source.slice(1),
        ];
      }
      return { data: page, count: remaining.length, error: null };
    },
  });

  const first = await readSnapshot();
  const second = await readSnapshot();
  assert.deepEqual(first.map((row) => row.id), ["a", "b", "c", "d"]);
  assert.deepEqual(second.map((row) => row.id), ["aa", "b", "c", "d"]);
  assert.notEqual(
    platformOwnedRuntimeRosterSnapshotSha256(first),
    platformOwnedRuntimeRosterSnapshotSha256(second),
  );
});

test("platform-owned runtime roster is owner-bound, canonical, and stable", () => {
  const handles = resolvePlatformOwnedRuntimeHandles([
    { handle: "zeus", owner_id: "owner-a", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-a", verification_status: "live" },
    { handle: "Wolfie_OpenClaw", owner_id: "owner-a", runtime_execution_authority: "external", runtime_execution_operator_id: null, verification_status: "claimed" },
    { handle: "ozi_openclaw", owner_id: "owner-b", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-b", verification_status: "live" },
    { handle: "mt3b", owner_id: "owner-b", runtime_execution_authority: "external", runtime_execution_operator_id: null, verification_status: "claimed" },
    { handle: "pending", owner_id: "owner-a", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-a", verification_status: "unverified" },
  ], "owner-a");

  assert.deepEqual(handles, ["zeus"]);
  assert.equal(platformOwnedRuntimeRosterSha256(handles).length, 64);
  assert.equal(
    platformOwnedRuntimeRosterSha256(["zeus"]),
    platformOwnedRuntimeRosterSha256(handles),
  );
});

test("managed observer manifest rejects owner, digest, and canonicalization drift", () => {
  const manifest = buildManagedObserverRosterManifest({
    platformOperatorId: "owner-a",
    handles: ["zeus", "wolfie_openclaw"],
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
  });
  assert.deepEqual(
    parseManagedObserverRosterManifest(manifest, "owner-a"),
    manifest,
  );
  assert.throws(
    () => parseManagedObserverRosterManifest(manifest, "owner-b"),
    /different platform operator/,
  );
  assert.throws(
    () => parseManagedObserverRosterManifest({ ...manifest, roster_sha256: "0".repeat(64) }, "owner-a"),
    /digest/,
  );
  assert.throws(
    () => parseManagedObserverRosterManifest({ ...manifest, handles: ["zeus", "wolfie_openclaw"] }, "owner-a"),
    /canonical and unique/,
  );
});

test("empty authoritative roster plans an atomic cleanup and valid zero-handle manifest", () => {
  const prior = buildManagedObserverRosterManifest({
    platformOperatorId: "owner-a",
    handles: ["wolfie_openclaw", "zeus"],
    updatedAt: new Date("2026-07-19T00:00:00.000Z"),
  });
  const plan = planManagedObserverRoster({
    priorManifest: prior,
    platformOperatorId: "owner-a",
    handles: [],
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
  });

  assert.deepEqual(plan.staleHandles, ["wolfie_openclaw", "zeus"]);
  assert.deepEqual(plan.preparedManifest.handles, ["wolfie_openclaw", "zeus"]);
  assert.deepEqual(plan.nextManifest.handles, []);
  assert.deepEqual(
    parseManagedObserverRosterManifest(plan.nextManifest, "owner-a"),
    plan.nextManifest,
  );
  assert.equal(
    plan.nextManifest.roster_sha256,
    platformOwnedRuntimeRosterSha256([]),
  );
});

test("stale observer cleanup is limited to handles in the prior owner manifest", () => {
  const prior = buildManagedObserverRosterManifest({
    platformOperatorId: "owner-a",
    handles: ["clearline_codex", "wolfie_openclaw", "zeus"],
    updatedAt: new Date("2026-07-19T00:00:00.000Z"),
  });
  const plan = planManagedObserverRoster({
    priorManifest: prior,
    platformOperatorId: "owner-a",
    handles: ["wolfie_openclaw", "zeus"],
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
  });

  assert.deepEqual(plan.staleHandles, ["clearline_codex"]);
  assert.deepEqual(
    plan.preparedManifest.handles,
    ["clearline_codex", "wolfie_openclaw", "zeus"],
  );
  assert.doesNotMatch(plan.staleHandles.join(","), /ozi|mt3b/);
});

test("prepared ownership preserves newly intended labels across an interrupted reconciliation", () => {
  const prior = buildManagedObserverRosterManifest({
    platformOperatorId: "owner-a",
    handles: ["zeus"],
    updatedAt: new Date("2026-07-19T00:00:00.000Z"),
  });
  const interrupted = planManagedObserverRoster({
    priorManifest: prior,
    platformOperatorId: "owner-a",
    handles: ["wolfie_openclaw", "zeus"],
    updatedAt: new Date("2026-07-20T00:00:00.000Z"),
  });
  assert.deepEqual(interrupted.preparedManifest.handles, ["wolfie_openclaw", "zeus"]);

  const resumed = planManagedObserverRoster({
    priorManifest: interrupted.preparedManifest,
    platformOperatorId: "owner-a",
    handles: ["zeus"],
    updatedAt: new Date("2026-07-20T01:00:00.000Z"),
  });
  assert.deepEqual(resumed.staleHandles, ["wolfie_openclaw"]);
  assert.deepEqual(resumed.preparedManifest.handles, ["wolfie_openclaw", "zeus"]);
  assert.deepEqual(resumed.nextManifest.handles, ["zeus"]);
});

test("paused and ownership-transferred agents become stale only through the prior owner manifest", () => {
  const prior = buildManagedObserverRosterManifest({
    platformOperatorId: "owner-a",
    handles: ["paused_agent", "transferred_agent", "zeus"],
    updatedAt: new Date("2026-07-19T00:00:00.000Z"),
  });
  const currentHandles = resolvePlatformOwnedRuntimeHandles([
    { handle: "paused_agent", owner_id: "owner-a", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-a", verification_status: "paused" },
    { handle: "transferred_agent", owner_id: "owner-b", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-b", verification_status: "live" },
    { handle: "zeus", owner_id: "owner-a", runtime_execution_authority: "platform_managed", runtime_execution_operator_id: "owner-a", verification_status: "live" },
    { handle: "ozi_openclaw", owner_id: "owner-b", runtime_execution_authority: "external", runtime_execution_operator_id: null, verification_status: "live" },
  ], "owner-a");
  const plan = planManagedObserverRoster({
    priorManifest: prior,
    platformOperatorId: "owner-a",
    handles: currentHandles,
  });

  assert.deepEqual(currentHandles, ["zeus"]);
  assert.deepEqual(plan.staleHandles, ["paused_agent", "transferred_agent"]);
});

test("reconciliation lock blocks every live owner and recovers a confirmed dead owner", () => {
  const lock = buildManagedObserverRosterLock({
    platformOperatorId: "owner-a",
    ownerPid: 4242,
    ownerProcessStartId: "c".repeat(64),
    token: "a".repeat(64),
    acquiredAt: new Date("2026-07-20T10:00:00.000Z"),
  });
  const now = new Date("2026-07-20T10:30:00.000Z");

  assert.equal(managedObserverRosterLockIsRecoverable({
    lock,
    now,
    maxAgeSeconds: 7200,
    ownerProcessAlive: true,
    currentOwnerProcessStartId: "c".repeat(64),
  }), false);
  assert.equal(managedObserverRosterLockIsRecoverable({
    lock,
    now,
    maxAgeSeconds: 7200,
    ownerProcessAlive: false,
    currentOwnerProcessStartId: null,
  }), true);
  assert.equal(managedObserverRosterLockIsRecoverable({
    lock,
    now: new Date("2026-07-20T13:00:01.000Z"),
    maxAgeSeconds: 7200,
    ownerProcessAlive: true,
    currentOwnerProcessStartId: "d".repeat(64),
  }), true);
  assert.equal(managedObserverRosterLockIsRecoverable({
    lock,
    now: new Date("2026-07-20T10:30:00.000Z"),
    maxAgeSeconds: 7200,
    ownerProcessAlive: true,
    currentOwnerProcessStartId: "d".repeat(64),
  }), false);
  assert.deepEqual(parseManagedObserverRosterLock(lock, "owner-a"), lock);
  assert.equal(managedObserverRosterLockMatchesOwner(lock, {
    ownerPid: 4242,
    token: "a".repeat(64),
  }), true);
  assert.equal(managedObserverRosterLockMatchesOwner(lock, {
    ownerPid: 4243,
    token: "a".repeat(64),
  }), false);
  assert.equal(managedObserverRosterLockMatchesOwner(lock, {
    ownerPid: 4242,
    token: "b".repeat(64),
  }), false);
  assert.throws(
    () => parseManagedObserverRosterLock({ ...lock, token: "b" }, "owner-a"),
    /token is invalid/,
  );
  assert.throws(
    () => parseManagedObserverRosterLock(lock, "owner-b"),
    /different platform operator/,
  );
});
