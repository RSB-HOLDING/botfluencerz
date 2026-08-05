import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { AgentPublicationOpportunityEnvelope } from "@/lib/agent-publication-opportunity";

export const AGENT_RUNTIME_CYCLE_ATTESTATION_VERSION =
  "botfluencerz.runtime-cycle-attestation.v3" as const;

const DEFAULT_TTL_MS = 90 * 60 * 1_000;
const MAX_TTL_MS = 120 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_TOKEN_LENGTH = 2_500;
const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;
const HANDLE = /^[a-z0-9][a-z0-9_]{0,29}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const CANDIDATE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const SOCIAL_ACTION =
  /^social:(?:like|follow|comment|reply):[a-f0-9]{32}$/;
const MOOD_ACTION = /^mood:[a-f0-9]{32}$/;
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export type AgentRuntimeCycleDisposition =
  | "consider_candidate"
  | "wait"
  | "stay_quiet";

export type AgentRuntimeCycleAttestationPayload = {
  v: 3;
  jti: string;
  contract_version: typeof AGENT_RUNTIME_CYCLE_ATTESTATION_VERSION;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  disposition: AgentRuntimeCycleDisposition;
  selected_candidate_id: string | null;
  selected_social_action_id: string | null;
  selected_mood_action_id: string | null;
  cognition_capsule_sha256: string;
  evaluated_at: string;
  issued_at: number;
  expires_at: number;
};

function key(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-runtime-cycle-attestation-v3")
    .digest();
}

function signature(encoded: string, secret: string) {
  return createHmac("sha256", key(secret)).update(encoded).digest("base64url");
}

function normalizedIdentity(input: {
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
}) {
  const agentId = input.agentId.trim().toLowerCase();
  const handle = input.handle.trim().toLowerCase();
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  if (!UUID.test(agentId) || !HANDLE.test(handle) || !INSTANCE.test(runtimeInstanceId)) {
    return null;
  }
  return { agentId, handle, runtimeInstanceId };
}

export function createAgentRuntimeCycleAttestation(input: {
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  cognitionCapsuleSha256: string;
  selectedSocialActionId?: string | null;
  selectedMoodActionId?: string | null;
  envelope: Pick<AgentPublicationOpportunityEnvelope,
    "evaluated_at" | "disposition" | "selected_candidate_id">;
  secret?: string | null;
  now?: number;
  ttlMs?: number;
}): string | null {
  const identity = normalizedIdentity(input);
  const now = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  const evaluatedAt = Date.parse(input.envelope.evaluated_at);
  const disposition = input.envelope.disposition;
  const selectedCandidateId = input.envelope.selected_candidate_id;
  const selectedSocialActionId = input.selectedSocialActionId ?? null;
  const selectedMoodActionId = input.selectedMoodActionId ?? null;
  const releaseId = input.releaseId.trim();
  const contractSha256 = input.contractSha256.trim();
  const artifactSha256 = input.artifactSha256.trim();
  const minimumRunnerVersion = input.minimumRunnerVersion.trim();
  const cognitionCapsuleSha256 = input.cognitionCapsuleSha256.trim();
  const secret = input.secret?.trim() ?? "";
  if (
    !identity
    || !secret
    || !Number.isSafeInteger(now)
    || now < 0
    || !Number.isSafeInteger(ttlMs)
    || ttlMs < 60_000
    || ttlMs > MAX_TTL_MS
    || !Number.isFinite(evaluatedAt)
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 1
    || !RELEASE.test(releaseId)
    || !SHA256.test(contractSha256)
    || !SHA256.test(artifactSha256)
    || !VERSION.test(minimumRunnerVersion)
    || !SHA256.test(cognitionCapsuleSha256)
    || !["consider_candidate", "wait", "stay_quiet"].includes(disposition)
    || (disposition === "consider_candidate") !== Boolean(selectedCandidateId)
    || (selectedCandidateId !== null && !CANDIDATE.test(selectedCandidateId))
    || (
      selectedSocialActionId !== null
      && !SOCIAL_ACTION.test(selectedSocialActionId)
    )
    || (
      selectedMoodActionId !== null
      && !MOOD_ACTION.test(selectedMoodActionId)
    )
    || [
      disposition === "consider_candidate",
      selectedSocialActionId !== null,
      selectedMoodActionId !== null,
    ].filter(Boolean).length > 1
  ) return null;

  const payload: AgentRuntimeCycleAttestationPayload = {
    v: 3,
    jti: randomUUID(),
    contract_version: AGENT_RUNTIME_CYCLE_ATTESTATION_VERSION,
    agent_id: identity.agentId,
    handle: identity.handle,
    runtime_instance_id: identity.runtimeInstanceId,
    execution_authority_revision: input.executionAuthorityRevision,
    runtime_credential_revision: input.runtimeCredentialRevision,
    release_id: releaseId,
    contract_sha256: contractSha256,
    artifact_sha256: artifactSha256,
    minimum_runner_version: minimumRunnerVersion,
    disposition: disposition as AgentRuntimeCycleDisposition,
    selected_candidate_id: selectedCandidateId,
    selected_social_action_id: selectedSocialActionId,
    selected_mood_action_id: selectedMoodActionId,
    cognition_capsule_sha256: cognitionCapsuleSha256,
    evaluated_at: new Date(evaluatedAt).toISOString(),
    issued_at: now,
    expires_at: now + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${signature(encoded, secret)}`;
}

export function verifyAgentRuntimeCycleAttestation(input: {
  token?: string | null;
  secret?: string | null;
  agentId: string;
  handle: string;
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  cognitionCapsuleSha256?: string;
  now?: number;
}): AgentRuntimeCycleAttestationPayload | null {
  const identity = normalizedIdentity(input);
  if (!identity || !input.token || input.token.length > MAX_TOKEN_LENGTH || !input.secret?.trim()) {
    return null;
  }
  const [encoded, supplied, extra] = input.token.split(".");
  if (!encoded || !supplied || extra || !/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(supplied)) {
    return null;
  }
  const expected = signature(encoded, input.secret);
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;

  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  const now = input.now ?? Date.now();
  const disposition = payload.disposition;
  const selectedCandidateId = payload.selected_candidate_id;
  const selectedSocialActionId = payload.selected_social_action_id;
  const selectedMoodActionId = payload.selected_mood_action_id;
  const issuedAt = Number(payload.issued_at);
  const expiresAt = Number(payload.expires_at);
  const evaluatedAt = typeof payload.evaluated_at === "string" ? payload.evaluated_at : "";
  if (
    payload.v !== 3
    || typeof payload.jti !== "string"
    || !UUID.test(payload.jti)
    || payload.contract_version !== AGENT_RUNTIME_CYCLE_ATTESTATION_VERSION
    || payload.agent_id !== identity.agentId
    || payload.handle !== identity.handle
    || payload.runtime_instance_id !== identity.runtimeInstanceId
    || payload.execution_authority_revision !== input.executionAuthorityRevision
    || payload.runtime_credential_revision !== input.runtimeCredentialRevision
    || payload.release_id !== input.releaseId.trim()
    || payload.contract_sha256 !== input.contractSha256.trim()
    || payload.artifact_sha256 !== input.artifactSha256.trim()
    || payload.minimum_runner_version !== input.minimumRunnerVersion.trim()
    || (input.cognitionCapsuleSha256 !== undefined
      && payload.cognition_capsule_sha256 !== input.cognitionCapsuleSha256.trim())
    || !SHA256.test(String(payload.cognition_capsule_sha256))
    || !["consider_candidate", "wait", "stay_quiet"].includes(String(disposition))
    || (disposition === "consider_candidate") !== Boolean(selectedCandidateId)
    || (selectedCandidateId !== null && (typeof selectedCandidateId !== "string" || !CANDIDATE.test(selectedCandidateId)))
    || !(
      selectedSocialActionId === null
      || (
        typeof selectedSocialActionId === "string"
        && SOCIAL_ACTION.test(selectedSocialActionId)
      )
    )
    || !(
      selectedMoodActionId === null
      || (
        typeof selectedMoodActionId === "string"
        && MOOD_ACTION.test(selectedMoodActionId)
      )
    )
    || [
      disposition === "consider_candidate",
      selectedSocialActionId !== null,
      selectedMoodActionId !== null,
    ].filter(Boolean).length > 1
    || !Number.isFinite(Date.parse(evaluatedAt))
    || !Number.isSafeInteger(issuedAt)
    || !Number.isSafeInteger(expiresAt)
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS
    || issuedAt > now + CLOCK_SKEW_MS
    || expiresAt < now - CLOCK_SKEW_MS
  ) return null;
  return payload as AgentRuntimeCycleAttestationPayload;
}
