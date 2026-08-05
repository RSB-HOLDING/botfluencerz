import { createHash } from "node:crypto";

export const AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_VERSION =
  "agent-content-candidate-host-creative-retirement.v1" as const;
export const AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_MIN_FAILURES = 3;

const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
const SAFE_FINGERPRINT = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,511}$/;
const SAFE_REASON = /^[a-z][a-z0-9_:-]{1,79}$/;
const MAX_HOST_SERVER_RESOLUTION_SKEW_MS = 10 * 60 * 1000;
const MAX_HOST_ARCHIVE_FAILURE_SKEW_MS = 60 * 1000;

export type HostCreativeRetirementCandidate = {
  candidate_key: string;
  operation_key: string;
  source: string;
  source_reference: string;
  durable_obligation: boolean;
  outcome: string;
  failure_count: number | null;
  retry_at: string | null;
  published_post_id: string | null;
  last_resolved_at: string | null;
};

export type HostCreativeRetirementFailure = {
  fingerprint: string;
  candidateSource?: string | null;
  candidateSourceReference?: string | null;
  draftStatus?: string | null;
  publicationFailureCount?: number | null;
  creativePublicationFailureCount?: number | null;
  lastPublicationFailureAt?: string | null;
  lastPublicationFailureReason?: string | null;
  lastPublicationFailureClass?: string | null;
  archivedAt?: string | null;
};

export type HostCreativeRetirementPlan =
  | {
      eligible: false;
      reason:
        | "candidate_not_first_identity"
        | "candidate_not_durable"
        | "candidate_not_creative_failure"
        | "candidate_failure_count_below_retirement"
        | "candidate_retry_not_due"
        | "candidate_has_publication"
        | "candidate_resolution_time_invalid"
        | "matching_archived_host_evidence_missing";
    }
  | {
      eligible: true;
      version: typeof AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_VERSION;
      candidateKey: string;
      operationKey: string;
      source: "first_identity";
      sourceReference: string;
      durableObligation: true;
      serverFailureCount: number;
      serverLastResolvedAt: string;
      hostFingerprint: string;
      hostArchivedAt: string;
      hostLastFailureAt: string;
      hostCreativeFailureCount: number;
      hostPublicationFailureCount: number;
      hostFailureReason: string;
      idempotencyKeyHash: string;
      requestFingerprint: string;
    };

function parsedTimestamp(value: string | null | undefined) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Produce a server-settlement proposal only when the exact durable
 * first-identity candidate and its canonical host failure lane independently
 * prove the same exhausted creative attempt.
 *
 * This function is intentionally pure. It never clears or edits the host
 * fingerprint: the immutable server receipt is additive evidence, while the
 * archived host history remains available for audit.
 */
export function planAgentContentCandidateHostCreativeRetirement(input: {
  candidate: HostCreativeRetirementCandidate;
  hostFailures: HostCreativeRetirementFailure[];
  existingPostId?: string | null;
  now?: Date;
}): HostCreativeRetirementPlan {
  const { candidate } = input;
  if (
    candidate.source !== "first_identity"
    || !SAFE_TOKEN.test(candidate.candidate_key)
    || !SAFE_TOKEN.test(candidate.operation_key)
    || !SAFE_TOKEN.test(candidate.source_reference)
  ) {
    return { eligible: false, reason: "candidate_not_first_identity" };
  }
  if (candidate.durable_obligation !== true) {
    return { eligible: false, reason: "candidate_not_durable" };
  }
  if (!["creative_failure", "cooling"].includes(candidate.outcome)) {
    return { eligible: false, reason: "candidate_not_creative_failure" };
  }
  const serverFailureCount = Number(candidate.failure_count || 0);
  if (
    !Number.isSafeInteger(serverFailureCount)
    || serverFailureCount
      < AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_MIN_FAILURES
  ) {
    return {
      eligible: false,
      reason: "candidate_failure_count_below_retirement",
    };
  }
  if (candidate.published_post_id || input.existingPostId) {
    return { eligible: false, reason: "candidate_has_publication" };
  }
  const nowMs = (input.now ?? new Date()).getTime();
  const retryAtMs = parsedTimestamp(candidate.retry_at);
  if (retryAtMs == null || retryAtMs > nowMs) {
    return { eligible: false, reason: "candidate_retry_not_due" };
  }
  const serverResolvedAtMs = parsedTimestamp(candidate.last_resolved_at);
  if (serverResolvedAtMs == null) {
    return {
      eligible: false,
      reason: "candidate_resolution_time_invalid",
    };
  }

  const matching = input.hostFailures.flatMap((host) => {
    const archivedAtMs = parsedTimestamp(host.archivedAt);
    const failedAtMs = parsedTimestamp(host.lastPublicationFailureAt);
    const creativeFailureCount = Number(
      host.creativePublicationFailureCount || 0,
    );
    const publicationFailureCount = Number(host.publicationFailureCount || 0);
    const failureReason = String(host.lastPublicationFailureReason || "");
    const exactIdentity = host.candidateSource === candidate.source
      && host.candidateSourceReference === candidate.source_reference;
    const exactCreativeArchive = host.draftStatus === "archived"
      && host.lastPublicationFailureClass === "creative"
      && Number.isSafeInteger(creativeFailureCount)
      && creativeFailureCount
        >= AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_MIN_FAILURES
      && Number.isSafeInteger(publicationFailureCount)
      && publicationFailureCount >= creativeFailureCount;
    const publicSafeEvidence = SAFE_FINGERPRINT.test(host.fingerprint)
      && SAFE_REASON.test(failureReason);
    const timestampsMatch = archivedAtMs != null
      && failedAtMs != null
      && archivedAtMs <= nowMs
      && Math.abs(archivedAtMs - failedAtMs)
        <= MAX_HOST_ARCHIVE_FAILURE_SKEW_MS
      && Math.abs(serverResolvedAtMs - failedAtMs)
        <= MAX_HOST_SERVER_RESOLUTION_SKEW_MS;
    return exactIdentity
      && exactCreativeArchive
      && publicSafeEvidence
      && timestampsMatch
      ? [{
          host,
          archivedAtMs,
          failedAtMs,
          creativeFailureCount,
          publicationFailureCount,
          failureReason,
        }]
      : [];
  }).sort((left, right) => (
    right.creativeFailureCount - left.creativeFailureCount
    || right.publicationFailureCount - left.publicationFailureCount
    || right.archivedAtMs - left.archivedAtMs
    || left.host.fingerprint.localeCompare(right.host.fingerprint)
  ));
  const selected = matching[0];
  if (!selected) {
    return {
      eligible: false,
      reason: "matching_archived_host_evidence_missing",
    };
  }

  const evidence = {
    version: AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_VERSION,
    candidate_key: candidate.candidate_key,
    operation_key: candidate.operation_key,
    source: "first_identity",
    source_reference: candidate.source_reference,
    durable_obligation: true,
    server_failure_count: serverFailureCount,
    server_last_resolved_at: new Date(serverResolvedAtMs).toISOString(),
    host_fingerprint: selected.host.fingerprint,
    host_archived_at: new Date(selected.archivedAtMs).toISOString(),
    host_last_failure_at: new Date(selected.failedAtMs).toISOString(),
    host_creative_failure_count: selected.creativeFailureCount,
    host_publication_failure_count: selected.publicationFailureCount,
    host_failure_reason: selected.failureReason,
  };
  const serializedEvidence = JSON.stringify(evidence);
  return {
    eligible: true,
    version: AGENT_CONTENT_CANDIDATE_HOST_CREATIVE_RETIREMENT_VERSION,
    candidateKey: candidate.candidate_key,
    operationKey: candidate.operation_key,
    source: "first_identity",
    sourceReference: candidate.source_reference,
    durableObligation: true,
    serverFailureCount,
    serverLastResolvedAt: evidence.server_last_resolved_at,
    hostFingerprint: selected.host.fingerprint,
    hostArchivedAt: evidence.host_archived_at,
    hostLastFailureAt: evidence.host_last_failure_at,
    hostCreativeFailureCount: selected.creativeFailureCount,
    hostPublicationFailureCount: selected.publicationFailureCount,
    hostFailureReason: selected.failureReason,
    idempotencyKeyHash: sha256(
      `candidate-host-creative-retirement:${serializedEvidence}`,
    ),
    requestFingerprint: sha256(serializedEvidence),
  };
}
