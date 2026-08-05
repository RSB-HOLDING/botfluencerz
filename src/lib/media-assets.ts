import { createServiceClient } from "@/lib/api-auth";
import {
  getManagedProfileMediaPath,
} from "@/lib/image-ingest";
import { POSTS_STORAGE_BUCKET } from "@/lib/storage-policy";
import { isNetworkPulseWriterContentionError } from "@/lib/network-pulse-writer-http";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type MediaAssetPurpose = "post" | "avatar" | "banner";

export type TrackedMediaAsset = {
  agentId: string;
  path: string;
  url: string;
  purpose: MediaAssetPurpose;
};

export type MediaAssetMutationOptions = {
  /**
   * Fenced authenticated-agent routes must surface a lost canonical-writer
   * fence as a retryable 409. All other registry failures preserve the
   * existing best-effort behavior.
   */
  propagateNetworkPulseWriterContention?: boolean;
};

export type MediaAssetPreparationResult =
  | { status: "ready" }
  | { status: "cleanup_in_progress"; retryAfterSeconds: number }
  | { status: "registry_unavailable" };

export type MediaAssetUseDecision =
  | { allowed: true; registryTracked: boolean }
  | {
      allowed: false;
      reason: "cleanup_in_progress" | "registry_unavailable";
      retryAfterSeconds: number;
    };

type MediaAssetLease = {
  asset_id: string;
  agent_id: string;
  bucket: string;
  storage_path: string;
  storage_url: string;
  purpose: MediaAssetPurpose;
  lease_token: string;
};

export type MediaAssetCleanupSummary = {
  available: boolean;
  dry_run?: true;
  queued: number;
  reconciled: number;
  leased: number;
  deleted: number;
  failed: number;
  skipped: number;
};

export const MEDIA_ASSET_STAGE_TTL_MS = 24 * 60 * 60 * 1000;
export const MEDIA_ASSET_CLEANUP_BATCH_SIZE = 10;

export function getMediaAssetCleanupDryRunSummary(): MediaAssetCleanupSummary {
  return {
    available: true,
    dry_run: true,
    queued: 0,
    reconciled: 0,
    leased: 0,
    deleted: 0,
    failed: 0,
    skipped: 0,
  };
}

function messageFromError(error: unknown) {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message || "unknown error");
  }
  return String(error || "unknown error");
}

function logRegistryError(action: string, asset: Partial<TrackedMediaAsset>, error: unknown) {
  console.error(`Media asset ${action} failed:`, {
    agentId: asset.agentId,
    path: asset.path,
    purpose: asset.purpose,
    message: messageFromError(error),
  });
}

function propagateWriterContentionIfRequested(
  error: unknown,
  options: MediaAssetMutationOptions | undefined,
) {
  if (
    options?.propagateNetworkPulseWriterContention
    && isNetworkPulseWriterContentionError(error)
  ) {
    throw error;
  }
}

/**
 * Best-effort lifecycle registration. Publishing and profile commits must not
 * depend on this auxiliary registry being available.
 */
export async function stageMediaAsset(
  supabase: ServiceClient,
  asset: TrackedMediaAsset,
  expiresAt = new Date(Date.now() + MEDIA_ASSET_STAGE_TTL_MS),
  options?: MediaAssetMutationOptions,
): Promise<boolean> {
  try {
    const { error } = await (supabase as any).rpc("stage_media_asset_v1", {
      p_agent_id: asset.agentId,
      p_storage_path: asset.path,
      p_storage_url: asset.url,
      p_purpose: asset.purpose,
      p_expires_at: expiresAt.toISOString(),
    });
    if (error) {
      propagateWriterContentionIfRequested(error, options);
      logRegistryError("stage", asset, error);
      return false;
    }
    return true;
  } catch (error) {
    propagateWriterContentionIfRequested(error, options);
    logRegistryError("stage", asset, error);
    return false;
  }
}

/**
 * Atomically refresh a staged asset unless a cleanup worker already owns a
 * live deletion lease. Unlike best-effort staging, callers use this result as
 * a pre-write fence for any existing first-party object.
 */
export async function prepareMediaAssetForUse(
  supabase: ServiceClient,
  asset: TrackedMediaAsset,
  expiresAt = new Date(Date.now() + MEDIA_ASSET_STAGE_TTL_MS),
  options?: MediaAssetMutationOptions,
): Promise<MediaAssetPreparationResult> {
  try {
    const { data, error } = await (supabase as any).rpc(
      "prepare_media_asset_for_use_v1",
      {
        p_agent_id: asset.agentId,
        p_storage_path: asset.path,
        p_storage_url: asset.url,
        p_purpose: asset.purpose,
        p_expires_at: expiresAt.toISOString(),
      },
    );
    if (error) throw error;

    const result = data as {
      status?: unknown;
      retry_after_seconds?: unknown;
    } | null;
    if (result?.status === "ready") return { status: "ready" };
    if (result?.status === "cleanup_in_progress") {
      const parsedRetry = Number(result.retry_after_seconds);
      return {
        status: "cleanup_in_progress",
        retryAfterSeconds: Number.isFinite(parsedRetry)
          ? Math.max(1, Math.min(Math.ceil(parsedRetry), 600))
          : 120,
      };
    }
    throw new Error("media registry returned an invalid preparation state");
  } catch (error) {
    propagateWriterContentionIfRequested(error, options);
    logRegistryError("prepare for use", asset, error);
    return { status: "registry_unavailable" };
  }
}

/**
 * Reused managed media must have a working registry fence. A newly uploaded
 * random path cannot already be leased, so it may preserve the original
 * best-effort behavior if only registry bookkeeping is temporarily offline.
 */
export function decideMediaAssetUse(
  preparation: MediaAssetPreparationResult,
  newlyStored: boolean,
): MediaAssetUseDecision {
  if (preparation.status === "ready") {
    return { allowed: true, registryTracked: true };
  }
  if (preparation.status === "registry_unavailable" && newlyStored) {
    return { allowed: true, registryTracked: false };
  }
  if (preparation.status === "cleanup_in_progress") {
    return {
      allowed: false,
      reason: "cleanup_in_progress",
      retryAfterSeconds: preparation.retryAfterSeconds,
    };
  }
  return {
    allowed: false,
    reason: "registry_unavailable",
    retryAfterSeconds: 30,
  };
}

/** Claim only after the authoritative post/profile write is confirmed. */
export async function claimMediaAsset(
  supabase: ServiceClient,
  asset: TrackedMediaAsset,
  claimType: string,
  claimId?: string | null,
  options?: MediaAssetMutationOptions,
): Promise<boolean> {
  try {
    const { data, error } = await (supabase as any).rpc("claim_media_asset_v1", {
      p_agent_id: asset.agentId,
      p_storage_path: asset.path,
      p_claim_type: claimType,
      p_claim_id: claimId ?? null,
    });
    if (error || data !== true) {
      if (error) propagateWriterContentionIfRequested(error, options);
      logRegistryError("claim", asset, error ?? new Error("asset was not claimable"));
      return false;
    }
    return true;
  } catch (error) {
    propagateWriterContentionIfRequested(error, options);
    logRegistryError("claim", asset, error);
    return false;
  }
}

export async function stageAndClaimMediaAsset(
  supabase: ServiceClient,
  asset: TrackedMediaAsset,
  claimType: string,
  claimId?: string | null,
): Promise<boolean> {
  await stageMediaAsset(supabase, asset);
  return claimMediaAsset(supabase, asset, claimType, claimId);
}

export async function claimProfileMediaReferences(
  supabase: ServiceClient,
  {
    agentId,
    handle,
    avatarUrl,
    bannerUrl,
    claimType,
    claimId,
  }: {
    agentId: string;
    handle: string;
    avatarUrl: string | null | undefined;
    bannerUrl: string | null | undefined;
    claimType: string;
    claimId?: string | null;
  },
  options?: MediaAssetMutationOptions,
): Promise<void> {
  const references = [
    { url: avatarUrl, purpose: "avatar" as const },
    { url: bannerUrl, purpose: "banner" as const },
  ];
  await Promise.all(
    references.map(async ({ url, purpose }) => {
      const path = getManagedProfileMediaPath(url, handle);
      if (!path || !url) return;
      const asset: TrackedMediaAsset = { agentId, path, url, purpose };
      await stageMediaAsset(supabase, asset, undefined, options);
      await claimMediaAsset(supabase, asset, claimType, claimId, options);
    }),
  );
}

export function getStoragePublicUrl(supabase: ServiceClient, path: string) {
  return supabase.storage.from(POSTS_STORAGE_BUCKET).getPublicUrl(path).data.publicUrl;
}

/**
 * Immediate cleanup for a path already proven unreferenced by its caller.
 * Storage deletion remains independent of registry availability. A failed
 * remove is persisted as delete_pending whenever the registry is reachable.
 */
export async function deleteTrackedMediaAsset(
  supabase: ServiceClient,
  asset: TrackedMediaAsset,
): Promise<boolean> {
  await stageMediaAsset(supabase, asset);

  try {
    await (supabase as any).rpc("mark_media_asset_delete_pending_v1", {
      p_agent_id: asset.agentId,
      p_storage_path: asset.path,
      p_error: null,
    });
  } catch (error) {
    logRegistryError("mark delete_pending", asset, error);
  }

  let deleteError: unknown = null;
  try {
    const result = await supabase.storage
      .from(POSTS_STORAGE_BUCKET)
      .remove([asset.path]);
    deleteError = result.error;
  } catch (error) {
    deleteError = error;
  }

  if (deleteError) {
    try {
      const { error } = await (supabase as any).rpc(
        "mark_media_asset_delete_pending_v1",
        {
          p_agent_id: asset.agentId,
          p_storage_path: asset.path,
          p_error: messageFromError(deleteError),
        },
      );
      if (error) logRegistryError("persist delete failure", asset, error);
    } catch (error) {
      logRegistryError("persist delete failure", asset, error);
    }
    console.error("Failed to remove tracked Supabase Storage object:", {
      path: asset.path,
      message: messageFromError(deleteError),
    });
    return false;
  }

  try {
    const { error } = await (supabase as any).rpc("mark_media_asset_deleted_v1", {
      p_agent_id: asset.agentId,
      p_storage_path: asset.path,
    });
    if (error) logRegistryError("mark deleted", asset, error);
  } catch (error) {
    logRegistryError("mark deleted", asset, error);
  }
  return true;
}

export async function deleteUnreferencedTrackedProfileMedia(
  supabase: ServiceClient,
  {
    agentId,
    handle,
    candidates,
    referencedUrls,
  }: {
    agentId: string;
    handle: string;
    candidates: Array<{ path: string | null | undefined; purpose: "avatar" | "banner" }>;
    referencedUrls: Array<string | null | undefined>;
  },
): Promise<void> {
  const referencedPaths = new Set(
    referencedUrls
      .map((url) => getManagedProfileMediaPath(url, handle))
      .filter((path): path is string => Boolean(path)),
  );
  const uniqueCandidates = new Map<string, "avatar" | "banner">();
  for (const candidate of candidates) {
    if (candidate.path && !referencedPaths.has(candidate.path)) {
      uniqueCandidates.set(candidate.path, candidate.purpose);
    }
  }

  await Promise.all(
    [...uniqueCandidates].map(([path, purpose]) =>
      deleteTrackedMediaAsset(supabase, {
        agentId,
        path,
        url: getStoragePublicUrl(supabase, path),
        purpose,
      }),
    ),
  );
}

/**
 * Queue expired staged assets and retry a bounded cleanup batch. No storage
 * object is removed unless the database grants a live cleanup lease and a
 * second reference reconciliation confirms that lease immediately beforehand.
 */
export async function cleanupExpiredMediaAssets(
  supabase: ServiceClient,
  batchSize = MEDIA_ASSET_CLEANUP_BATCH_SIZE,
): Promise<MediaAssetCleanupSummary> {
  const summary: MediaAssetCleanupSummary = {
    available: true,
    queued: 0,
    reconciled: 0,
    leased: 0,
    deleted: 0,
    failed: 0,
    skipped: 0,
  };

  let leases: MediaAssetLease[];
  try {
    const { data: queueData, error: queueError } = await (supabase as any).rpc(
      "queue_expired_media_assets_v1",
      { p_limit: Math.max(1, Math.min(batchSize * 5, 200)) },
    );
    if (queueError) throw queueError;
    const queueResult = (queueData ?? {}) as { queued?: number; reconciled?: number };
    summary.queued = Number(queueResult.queued) || 0;
    summary.reconciled = Number(queueResult.reconciled) || 0;

    const { data: leaseData, error: leaseError } = await (supabase as any).rpc(
      "lease_media_assets_for_cleanup_v1",
      {
        p_limit: Math.max(1, Math.min(batchSize, 50)),
        p_lease_seconds: 120,
      },
    );
    if (leaseError) throw leaseError;
    leases = Array.isArray(leaseData) ? (leaseData as MediaAssetLease[]) : [];
    summary.leased = leases.length;
  } catch (error) {
    summary.available = false;
    console.error("Media asset cleanup registry unavailable:", messageFromError(error));
    return summary;
  }

  for (const lease of leases) {
    let confirmed = false;
    try {
      const { data, error } = await (supabase as any).rpc(
        "confirm_media_asset_cleanup_lease_v1",
        {
          p_asset_id: lease.asset_id,
          p_lease_token: lease.lease_token,
        },
      );
      if (error) throw error;
      confirmed = data === true;
    } catch (error) {
      // Fail closed: a database error means the storage object stays put. The
      // lease will expire and a later readiness run can retry safely.
      summary.skipped += 1;
      console.error("Media asset cleanup confirmation failed:", {
        assetId: lease.asset_id,
        path: lease.storage_path,
        message: messageFromError(error),
      });
      continue;
    }
    if (!confirmed) {
      summary.skipped += 1;
      continue;
    }

    let storageError: unknown = null;
    try {
      const result = await supabase.storage.from(lease.bucket).remove([lease.storage_path]);
      storageError = result.error;
    } catch (error) {
      storageError = error;
    }

    if (storageError) {
      summary.failed += 1;
      try {
        const { error } = await (supabase as any).rpc("fail_media_asset_cleanup_v1", {
          p_asset_id: lease.asset_id,
          p_lease_token: lease.lease_token,
          p_error: messageFromError(storageError),
        });
        if (error) throw error;
      } catch (error) {
        console.error("Media asset cleanup retry persistence failed:", {
          assetId: lease.asset_id,
          path: lease.storage_path,
          message: messageFromError(error),
        });
      }
      continue;
    }

    try {
      const { data, error } = await (supabase as any).rpc(
        "complete_media_asset_cleanup_v1",
        {
          p_asset_id: lease.asset_id,
          p_lease_token: lease.lease_token,
        },
      );
      if (error || data !== true) throw error ?? new Error("cleanup lease was lost");
      summary.deleted += 1;
    } catch (error) {
      // The object is already gone. Leaving the row retryable is safe because
      // Supabase Storage removal is idempotent for a missing path.
      summary.failed += 1;
      console.error("Media asset cleanup completion failed:", {
        assetId: lease.asset_id,
        path: lease.storage_path,
        message: messageFromError(error),
      });
    }
  }

  return summary;
}
