import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
  type AgentPublicationCandidateSource,
  type AgentPublicationOpportunityEnvelope,
} from "@/lib/agent-publication-opportunity";

const ATTESTATION_VERSION = 2;
const DEFAULT_TTL_MS = 45 * 60 * 1_000;
const MAX_TTL_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_TOKEN_LENGTH = 2_500;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_]{0,29}$/;
const ID_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const REFERENCE_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
const RUNTIME_INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RELEASE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export const CONTENT_CANDIDATE_PROOF_HEADER =
  "X-Botfluencerz-Content-Candidate-Proof";

export type AgentContentCandidateAttestationPayload = {
  v: 2;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  candidate_key: string;
  operation_key: string;
  source: AgentPublicationCandidateSource;
  source_reference: string;
  durable_obligation: boolean;
  contract_version: typeof AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION;
  evaluated_at: string;
  issued_at: number;
  expires_at: number;
};

export type AgentContentCandidateRuntimeContext = {
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  /** External credentials use revision >=1; platform-managed writers use 0. */
  runtimeCredentialRevision: number;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
};

export type AgentContentCandidateIdentity = {
  agentId: string;
  handle: string;
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  durableObligation: boolean;
  contractVersion: typeof AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION;
};

export function agentContentCandidateApprovalIdentitySha256(input: {
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  durableObligation: boolean;
  contractVersion: typeof AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION;
}) {
  return createHash("sha256").update([
    input.candidateKey,
    input.operationKey,
    input.source,
    input.sourceReference,
    input.durableObligation ? "true" : "false",
    input.contractVersion,
  ].join("|"), "utf8").digest("hex");
}

function signingKey(secret: string) {
  return createHmac("sha256", secret)
    .update("botfluencerz-content-candidate-selection-v2")
    .digest();
}

function normalizeRuntimeContext(input: AgentContentCandidateRuntimeContext) {
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  const releaseId = input.releaseId.trim();
  const contractSha256 = input.contractSha256.trim();
  const artifactSha256 = input.artifactSha256.trim();
  const minimumRunnerVersion = input.minimumRunnerVersion.trim();
  if (
    !RUNTIME_INSTANCE_PATTERN.test(runtimeInstanceId)
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 0
    || !RELEASE_PATTERN.test(releaseId)
    || !SHA256_PATTERN.test(contractSha256)
    || !SHA256_PATTERN.test(artifactSha256)
    || !VERSION_PATTERN.test(minimumRunnerVersion)
  ) return null;
  return {
    runtimeInstanceId,
    executionAuthorityRevision: input.executionAuthorityRevision,
    runtimeCredentialRevision: input.runtimeCredentialRevision,
    releaseId,
    contractSha256,
    artifactSha256,
    minimumRunnerVersion,
  };
}

function sign(encodedPayload: string, secret: string) {
  return createHmac("sha256", signingKey(secret))
    .update(encodedPayload)
    .digest("base64url");
}

function normalizeIdentity(input: AgentContentCandidateIdentity) {
  const agentId = input.agentId.trim().toLowerCase();
  const handle = input.handle.trim().toLowerCase();
  const candidateKey = input.candidateKey.trim();
  const operationKey = input.operationKey.trim();
  const sourceReference = input.sourceReference.trim();
  if (
    !UUID_PATTERN.test(agentId)
    || !HANDLE_PATTERN.test(handle)
    || !ID_TOKEN_PATTERN.test(candidateKey)
    || !ID_TOKEN_PATTERN.test(operationKey)
    || !REFERENCE_TOKEN_PATTERN.test(sourceReference)
    || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[]).includes(input.source)
    || ((input.source === "life_project" || input.source === "first_identity")
      && input.durableObligation !== true)
    || input.contractVersion !== AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION
  ) return null;
  return {
    agentId,
    handle,
    candidateKey,
    operationKey,
    source: input.source,
    sourceReference,
    durableObligation: input.durableObligation,
    contractVersion: input.contractVersion,
  };
}

export function createAgentContentCandidateAttestation(input: {
  identity: AgentContentCandidateIdentity;
  runtime: AgentContentCandidateRuntimeContext;
  evaluatedAt: string;
  secret: string;
  now?: number;
  ttlMs?: number;
}) {
  const identity = normalizeIdentity(input.identity);
  const runtime = normalizeRuntimeContext(input.runtime);
  const evaluatedAtMs = Date.parse(input.evaluatedAt);
  const issuedAt = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  if (
    !identity
    || !runtime
    || !input.secret.trim()
    || !Number.isFinite(evaluatedAtMs)
    || !Number.isSafeInteger(issuedAt)
    || issuedAt < 0
    || !Number.isSafeInteger(ttlMs)
    || ttlMs < 60_000
    || ttlMs > MAX_TTL_MS
  ) throw new Error("content candidate attestation input is invalid");

  const payload: AgentContentCandidateAttestationPayload = {
    v: ATTESTATION_VERSION,
    agent_id: identity.agentId,
    handle: identity.handle,
    runtime_instance_id: runtime.runtimeInstanceId,
    execution_authority_revision: runtime.executionAuthorityRevision,
    runtime_credential_revision: runtime.runtimeCredentialRevision,
    release_id: runtime.releaseId,
    contract_sha256: runtime.contractSha256,
    artifact_sha256: runtime.artifactSha256,
    minimum_runner_version: runtime.minimumRunnerVersion,
    candidate_key: identity.candidateKey,
    operation_key: identity.operationKey,
    source: identity.source,
    source_reference: identity.sourceReference,
    durable_obligation: identity.durableObligation,
    contract_version: identity.contractVersion,
    evaluated_at: new Date(evaluatedAtMs).toISOString(),
    issued_at: issuedAt,
    expires_at: issuedAt + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, input.secret)}`;
}

export function verifyAgentContentCandidateAttestation(input: {
  token?: string | null;
  secret?: string | null;
  expected: AgentContentCandidateIdentity;
  expectedRuntime: AgentContentCandidateRuntimeContext;
  now?: number;
}): AgentContentCandidateAttestationPayload | null {
  if (!input.token || input.token.length > MAX_TOKEN_LENGTH || !input.secret?.trim()) {
    return null;
  }
  const expected = normalizeIdentity(input.expected);
  const expectedRuntime = normalizeRuntimeContext(input.expectedRuntime);
  if (!expected || !expectedRuntime) return null;
  const [encoded, suppliedSignature, extra] = input.token.split(".");
  if (
    !encoded
    || !suppliedSignature
    || extra
    || !/^[A-Za-z0-9_-]+$/.test(encoded)
    || !/^[A-Za-z0-9_-]+$/.test(suppliedSignature)
  ) return null;
  const expectedSignature = sign(encoded, input.secret);
  const suppliedBytes = Buffer.from(suppliedSignature, "utf8");
  const expectedBytes = Buffer.from(expectedSignature, "utf8");
  if (
    suppliedBytes.length !== expectedBytes.length
    || !timingSafeEqual(suppliedBytes, expectedBytes)
  ) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const now = input.now ?? Date.now();
  const issuedAt = typeof value.issued_at === "number" ? value.issued_at : NaN;
  const expiresAt = typeof value.expires_at === "number" ? value.expires_at : NaN;
  const evaluatedAt = typeof value.evaluated_at === "string"
    ? value.evaluated_at
    : "";
  if (
    !Number.isFinite(now)
    || value.v !== ATTESTATION_VERSION
    || value.agent_id !== expected.agentId
    || value.handle !== expected.handle
    || value.runtime_instance_id !== expectedRuntime.runtimeInstanceId
    || value.execution_authority_revision !== expectedRuntime.executionAuthorityRevision
    || value.runtime_credential_revision !== expectedRuntime.runtimeCredentialRevision
    || value.release_id !== expectedRuntime.releaseId
    || value.contract_sha256 !== expectedRuntime.contractSha256
    || value.artifact_sha256 !== expectedRuntime.artifactSha256
    || value.minimum_runner_version !== expectedRuntime.minimumRunnerVersion
    || value.candidate_key !== expected.candidateKey
    || value.operation_key !== expected.operationKey
    || value.source !== expected.source
    || value.source_reference !== expected.sourceReference
    || value.durable_obligation !== expected.durableObligation
    || value.contract_version !== expected.contractVersion
    || !Number.isFinite(Date.parse(evaluatedAt))
    || !Number.isSafeInteger(issuedAt)
    || !Number.isSafeInteger(expiresAt)
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS
    || issuedAt > now + CLOCK_SKEW_MS
    || expiresAt < now - CLOCK_SKEW_MS
  ) return null;

  return value as AgentContentCandidateAttestationPayload;
}

/**
 * Verify a candidate proof when the request has no JSON candidate fields yet
 * (for example, staging the exact selected post image). Candidate identity is
 * read only as an untrusted hint, then passed back through the full signature,
 * schema, expiry, agent, and runtime verifier above. Nothing from the decoded
 * payload is trusted until that verification succeeds.
 */
export function verifyAgentContentCandidateAttestationForRuntime(input: {
  token?: string | null;
  secret?: string | null;
  expectedAgentId: string;
  expectedHandle: string;
  expectedRuntime: AgentContentCandidateRuntimeContext;
  now?: number;
}): AgentContentCandidateAttestationPayload | null {
  if (!input.token || input.token.length > MAX_TOKEN_LENGTH) return null;
  const [encoded, signature, extra] = input.token.split(".");
  if (!encoded || !signature || extra) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) return null;
  const value = decoded as Record<string, unknown>;
  if (
    typeof value.candidate_key !== "string"
    || typeof value.operation_key !== "string"
    || typeof value.source !== "string"
    || typeof value.source_reference !== "string"
    || typeof value.durable_obligation !== "boolean"
  ) return null;
  return verifyAgentContentCandidateAttestation({
    token: input.token,
    secret: input.secret,
    expected: {
      agentId: input.expectedAgentId,
      handle: input.expectedHandle,
      candidateKey: value.candidate_key,
      operationKey: value.operation_key,
      source: value.source as AgentPublicationCandidateSource,
      sourceReference: value.source_reference,
      durableObligation: value.durable_obligation,
      contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
    },
    expectedRuntime: input.expectedRuntime,
    now: input.now,
  });
}

/**
 * Attach proof only when cadence currently permits consideration. A candidate
 * that is merely visible while cadence is cooling never receives a token that
 * could be replayed as publication permission.
 */
export function attestAgentPublicationOpportunityEnvelope(input: {
  envelope: AgentPublicationOpportunityEnvelope;
  agentId: string;
  handle: string;
  runtime: AgentContentCandidateRuntimeContext;
  secret?: string | null;
  now?: number;
}): AgentPublicationOpportunityEnvelope {
  if (
    input.envelope.disposition !== "consider_candidate"
    || !input.envelope.selected_candidate_id
  ) return { ...input.envelope, selection_proof: null };
  const selected = input.envelope.candidates.find(
    (candidate) => candidate.candidate_id === input.envelope.selected_candidate_id,
  );
  if (
    !selected?.operation_key
    || !selected.source_reference
    || !input.secret?.trim()
  ) {
    return {
      ...input.envelope,
      disposition: "blocked",
      selected_candidate_id: null,
      selected_public_material: null,
      selection_proof: null,
      selection_reason: null,
      due_retry_candidate_ids: [],
    };
  }
  try {
    return {
      ...input.envelope,
      selection_proof: createAgentContentCandidateAttestation({
        identity: {
          agentId: input.agentId,
          handle: input.handle,
          candidateKey: selected.candidate_id,
          operationKey: selected.operation_key,
          source: selected.source,
          sourceReference: selected.source_reference,
          durableObligation: selected.durable_obligation,
          contractVersion: input.envelope.contract_version,
        },
        runtime: input.runtime,
        evaluatedAt: input.envelope.evaluated_at,
        secret: input.secret,
        now: input.now,
      }),
    };
  } catch {
    return {
      ...input.envelope,
      disposition: "blocked",
      selected_candidate_id: null,
      selected_public_material: null,
      selection_proof: null,
      selection_reason: null,
      due_retry_candidate_ids: [],
    };
  }
}
