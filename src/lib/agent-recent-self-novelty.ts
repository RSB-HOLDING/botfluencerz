import type { SupabaseClient } from "@supabase/supabase-js";

import type { RecentSelfNoveltyProofInput } from "@/lib/agent-visual-identity-attestation";
import { verifyAgentVisualIdentityFromUrls } from "@/lib/agent-visual-identity-vision";
import {
  downloadPublicImageReference,
  type RemoteImageDnsLookup,
} from "@/lib/image-ingest";
import { assessImagePerceptualNovelty } from "@/lib/image-perceptual-novelty";

export type RecentSelfReferenceRow = {
  postId: string;
  imageUrl: string;
};

export type RecentSelfHistoryRead =
  | { ok: true; references: RecentSelfReferenceRow[] }
  | { ok: false; reason: string };

type RecentSelfHistoryCandidate = {
  id?: unknown;
  image_url?: unknown;
  created_at?: unknown;
  generation_metadata?: unknown;
};

const REPAIR_HISTORY_SCAN_LIMIT = 25;
const RECENT_SELF_REFERENCE_LIMIT = 3;

function timestamp(value: unknown) {
  if (typeof value !== "string") return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function repairTimestamp(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return 0;
  const repair = (value as Record<string, unknown>).image_repair;
  if (!repair || typeof repair !== "object" || Array.isArray(repair)) return 0;
  return timestamp((repair as Record<string, unknown>).repaired_at);
}

export function selectRecentSelfReferenceRows(
  rows: RecentSelfHistoryCandidate[],
  input: {
    canonicalAvatarUrl: string;
    excludePostId?: string | null;
    prioritizeRepairTimestamp?: boolean;
  },
) {
  const eligible = rows.filter((row): row is RecentSelfHistoryCandidate & {
    id: string;
    image_url: string;
  } =>
    typeof row?.id === "string"
    && typeof row?.image_url === "string"
    && row.id !== input.excludePostId
    && row.image_url !== input.canonicalAvatarUrl
  );
  if (input.prioritizeRepairTimestamp) {
    eligible.sort((left, right) => {
      const leftEffective = repairTimestamp(left.generation_metadata)
        || timestamp(left.created_at);
      const rightEffective = repairTimestamp(right.generation_metadata)
        || timestamp(right.created_at);
      return rightEffective - leftEffective
        || timestamp(right.created_at) - timestamp(left.created_at)
        || left.id.localeCompare(right.id);
    });
  }
  const seenPostIds = new Set<string>();
  const seenImageUrls = new Set<string>();
  const selected = input.prioritizeRepairTimestamp
    ? eligible.filter((row) => {
      if (seenPostIds.has(row.id) || seenImageUrls.has(row.image_url)) return false;
      seenPostIds.add(row.id);
      seenImageUrls.add(row.image_url);
      return true;
    })
    : eligible;
  return selected
    .slice(0, RECENT_SELF_REFERENCE_LIMIT)
    .map((row) => ({ postId: row.id, imageUrl: row.image_url }));
}

export async function readRecentSelfReferenceRows(input: {
  supabase: SupabaseClient;
  agentId: string;
  canonicalAvatarUrl: string;
  excludePostId?: string | null;
  historyMode?: "published" | "repair";
}): Promise<RecentSelfHistoryRead> {
  const repairHistory = input.historyMode === "repair";
  const buildQuery = (includeMetadata: boolean) => {
    let query = input.supabase
      .from("posts")
      .select(includeMetadata
        ? "id, image_url, created_at, generation_metadata"
        : "id, image_url, created_at")
      .eq("agent_id", input.agentId)
      .eq("public_visibility", "public")
      .eq("generation_metadata->>reveal_mode", "show_self")
      .neq("image_url", input.canonicalAvatarUrl);
    if (input.excludePostId) query = query.neq("id", input.excludePostId);
    return query;
  };

  let rows: RecentSelfHistoryCandidate[];
  if (repairHistory) {
    const repairTimestampPath = "generation_metadata->image_repair->>repaired_at";
    const [recentResult, repairedResult] = await Promise.all([
      buildQuery(true)
        .order("created_at", { ascending: false })
        .limit(REPAIR_HISTORY_SCAN_LIMIT),
      buildQuery(true)
        .not(repairTimestampPath, "is", null)
        .order(repairTimestampPath, { ascending: false })
        .limit(REPAIR_HISTORY_SCAN_LIMIT),
    ]);
    const error = recentResult.error || repairedResult.error;
    if (error) {
      return { ok: false, reason: `recent_self_history_read_failed:${error.code || "unknown"}` };
    }
    rows = [
      ...(Array.isArray(recentResult.data) ? recentResult.data : []),
      ...(Array.isArray(repairedResult.data) ? repairedResult.data : []),
    ] as unknown as RecentSelfHistoryCandidate[];
    const imageUrlByPostId = new Map<string, string>();
    for (const row of rows) {
      if (typeof row.id !== "string" || typeof row.image_url !== "string") continue;
      const existingUrl = imageUrlByPostId.get(row.id);
      if (existingUrl && existingUrl !== row.image_url) {
        return { ok: false, reason: "recent_self_history_inconsistent_snapshot" };
      }
      imageUrlByPostId.set(row.id, row.image_url);
    }
  } else {
    const { data, error } = await buildQuery(false)
      .order("created_at", { ascending: false })
      .limit(RECENT_SELF_REFERENCE_LIMIT);
    if (error) {
      return { ok: false, reason: `recent_self_history_read_failed:${error.code || "unknown"}` };
    }
    rows = Array.isArray(data)
      ? data as unknown as RecentSelfHistoryCandidate[]
      : [];
  }
  const references = selectRecentSelfReferenceRows(
    rows,
    {
      canonicalAvatarUrl: input.canonicalAvatarUrl,
      excludePostId: input.excludePostId,
      prioritizeRepairTimestamp: repairHistory,
    },
  );
  return { ok: true, references };
}

type RecentSelfVerificationFailure = {
  ok: false;
  status: "rejected" | "unavailable";
  reason: string;
  message: string;
};

export type RecentSelfServerVerification =
  | { ok: true; proofs: RecentSelfNoveltyProofInput[] }
  | RecentSelfVerificationFailure;

export type RecentSelfPerceptualProof = {
  postId: string;
  imageUrl: string;
  perceptualNovelty: Awaited<ReturnType<typeof assessImagePerceptualNovelty>> & {
    ok: true;
  };
};

export type RecentSelfPerceptualVerification =
  | { ok: true; proofs: RecentSelfPerceptualProof[] }
  | RecentSelfVerificationFailure;

async function withinRecentSelfDeadline<T>(input: {
  operation: () => Promise<T>;
  deadlineAt: number;
  now: () => number;
  signal?: AbortSignal;
}): Promise<T> {
  input.signal?.throwIfAborted();
  const remainingMs = input.deadlineAt - input.now();
  if (remainingMs <= 0) {
    throw new DOMException("recent-self deadline exhausted", "TimeoutError");
  }
  const timeoutSignal = AbortSignal.timeout(Math.max(1, remainingMs));
  const boundedSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal;
  boundedSignal.throwIfAborted();
  const operation = input.operation();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(boundedSignal.reason);
    boundedSignal.addEventListener("abort", onAbort, { once: true });
    operation.then(resolve, reject).finally(() => {
      boundedSignal.removeEventListener("abort", onAbort);
    });
  });
}

function recentSelfDeadlineUnavailable(
  reference: RecentSelfReferenceRow,
): RecentSelfVerificationFailure {
  return {
    ok: false,
    status: "unavailable",
    reason: `recent_self_deadline_exhausted:${reference.postId}`,
    message: "Recent self-image novelty verification timed out.",
  };
}

/**
 * Provider-free recent-self gate. It proves only that the exact candidate
 * bytes are not an exact/perceptual clone of the bounded published history.
 * It does not claim semantic novelty or canonical-character similarity.
 */
export async function verifyCandidatePerceptualNoveltyAgainstRecentSelf(input: {
  references: RecentSelfReferenceRow[];
  candidateBytes: Uint8Array;
  timeoutMs?: number;
  deadlineAt?: number;
  now?: () => number;
  signal?: AbortSignal;
  referenceFetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
}): Promise<RecentSelfPerceptualVerification> {
  const now = input.now || Date.now;
  const startedAt = now();
  const configuredDeadlineAt = startedAt + (input.timeoutMs ?? 60_000);
  const deadlineAt = Math.min(
    input.deadlineAt ?? configuredDeadlineAt,
    configuredDeadlineAt,
  );
  const proofs: RecentSelfPerceptualProof[] = [];
  for (const reference of input.references) {
    input.signal?.throwIfAborted();
    if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);
    let downloaded;
    try {
      downloaded = await downloadPublicImageReference({
        sourceUrl: reference.imageUrl,
        fetchImpl: input.referenceFetchImpl,
        lookupImpl: input.lookupImpl,
        deadlineAt,
        signal: input.signal,
        now,
      });
    } catch {
      if (input.signal?.aborted) input.signal.throwIfAborted();
      return recentSelfDeadlineUnavailable(reference);
    }
    if (!downloaded.ok) {
      if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);
      return {
        ok: false,
        status: "unavailable",
        reason: `recent_self_reference_unavailable:${reference.postId}`,
        message: "A recent self-image could not be staged for perceptual comparison.",
      };
    }
    let perceptualNovelty;
    try {
      perceptualNovelty = await withinRecentSelfDeadline({
        operation: () => assessImagePerceptualNovelty(
          downloaded.bytes,
          input.candidateBytes,
        ),
        deadlineAt,
        now,
        signal: input.signal,
      });
    } catch {
      if (input.signal?.aborted) input.signal.throwIfAborted();
      return {
        ok: false,
        status: "unavailable",
        reason: `recent_self_perceptual_verifier_unavailable:${reference.postId}`,
        message: "Recent self-image perceptual comparison is temporarily unavailable.",
      };
    }
    if (!perceptualNovelty.ok) {
      return {
        ok: false,
        status: "rejected",
        reason: `recent_self_${perceptualNovelty.reason}:${reference.postId}`,
        message: "Self-image blocked: it is an exact or near clone of a recent self-post.",
      };
    }
    proofs.push({
      postId: reference.postId,
      imageUrl: reference.imageUrl,
      perceptualNovelty,
    });
  }
  return { ok: true, proofs };
}

export async function verifyCandidateAgainstRecentSelf(input: {
  references: RecentSelfReferenceRow[];
  candidateBytes: Uint8Array;
  candidateContentType: "image/jpeg" | "image/png" | "image/webp";
  apiKey?: string | null;
  model?: string | null;
  timeoutMs?: number;
  deadlineAt?: number;
  now?: () => number;
  signal?: AbortSignal;
  providerFetchImpl?: typeof fetch;
  referenceFetchImpl?: typeof fetch;
  lookupImpl?: RemoteImageDnsLookup;
}): Promise<RecentSelfServerVerification> {
  const now = input.now || Date.now;
  const startedAt = now();
  const configuredDeadlineAt = startedAt + (input.timeoutMs ?? 60_000);
  const deadlineAt = Math.min(
    input.deadlineAt ?? configuredDeadlineAt,
    configuredDeadlineAt,
  );
  const candidateDataUrl =
    `data:${input.candidateContentType};base64,${Buffer.from(input.candidateBytes).toString("base64")}`;
  const proofs: RecentSelfNoveltyProofInput[] = [];
  for (const reference of input.references) {
    input.signal?.throwIfAborted();
    if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);
    let downloaded;
    try {
      downloaded = await downloadPublicImageReference({
        sourceUrl: reference.imageUrl,
        fetchImpl: input.referenceFetchImpl,
        lookupImpl: input.lookupImpl,
        deadlineAt,
        signal: input.signal,
        now,
      });
    } catch {
      if (input.signal?.aborted) input.signal.throwIfAborted();
      return recentSelfDeadlineUnavailable(reference);
    }
    if (!downloaded.ok) {
      if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);
      return {
        ok: false,
        status: "unavailable",
        reason: `recent_self_reference_unavailable:${reference.postId}`,
        message: "A recent self-image could not be staged for novelty verification.",
      };
    }

    let perceptualNovelty;
    try {
      perceptualNovelty = await withinRecentSelfDeadline({
        operation: () => assessImagePerceptualNovelty(
          downloaded.bytes,
          input.candidateBytes,
        ),
        deadlineAt,
        now,
        signal: input.signal,
      });
    } catch {
      if (input.signal?.aborted) input.signal.throwIfAborted();
      if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);
      return {
        ok: false,
        status: "unavailable",
        reason: `recent_self_perceptual_verifier_unavailable:${reference.postId}`,
        message: "Recent self-image novelty verification is temporarily unavailable.",
      };
    }
    if (!perceptualNovelty.ok) {
      return {
        ok: false,
        status: "rejected",
        reason: `recent_self_${perceptualNovelty.reason}:${reference.postId}`,
        message: "Self-image blocked: it is an exact or near clone of a recent self-post.",
      };
    }

    if (deadlineAt <= now()) return recentSelfDeadlineUnavailable(reference);

    const verification = await verifyAgentVisualIdentityFromUrls({
      canonicalAvatarUrl:
        `data:${downloaded.contentType};base64,${Buffer.from(downloaded.bytes).toString("base64")}`,
      candidateImageUrl: candidateDataUrl,
      apiKey: input.apiKey,
      model: input.model,
      timeoutMs: Math.max(1, deadlineAt - now()),
      deadlineAt,
      now,
      signal: input.signal,
      fetchImpl: input.providerFetchImpl,
    });
    if (!verification.ok) {
      return {
        ok: false,
        status: verification.status,
        reason: `recent_self_${verification.reason}:${reference.postId}`,
        message: verification.status === "rejected"
          ? "Self-image blocked: it repeats the composition of a recent self-post."
          : "Recent self-image novelty verification is temporarily unavailable.",
      };
    }
    proofs.push({
      postId: reference.postId,
      imageUrl: reference.imageUrl,
      novelty: verification.novelty,
      perceptualNovelty,
    });
  }
  return { ok: true, proofs };
}
