import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import {
  AGENT_PUBLICATION_CANDIDATE_SOURCES,
  type AgentPublicationCandidateSource,
} from "@/lib/agent-publication-opportunity";
import {
  isAgentVisualIdentityRevealMode,
  type AgentVisualIdentityRevealMode,
} from "@/lib/agent-visual-identity";
import { normalizeImageSha256 } from "@/lib/image-byte-digest";

export const AGENT_VISUAL_PROVENANCE_VERSION =
  "botfluencerz.agent-visual-provenance.v1" as const;

/**
 * This proof authenticates declared lineage and exact byte bindings only. It is
 * deliberately not evidence that an image's pixels satisfy identity semantics.
 */
export const AGENT_VISUAL_PROVENANCE_ASSURANCE =
  "provenance_lineage_only_not_pixel_semantics" as const;
export const AGENT_VISUAL_PROVENANCE_HEADER =
  "X-Botfluencerz-Visual-Provenance";

export function agentVisualProvenanceHeader(index?: number) {
  if (index === undefined) return AGENT_VISUAL_PROVENANCE_HEADER;
  if (!Number.isSafeInteger(index) || index < 0 || index > 99) {
    throw new Error("agent visual provenance header index is invalid");
  }
  return `${AGENT_VISUAL_PROVENANCE_HEADER}-${index}`;
}

const DEFAULT_TTL_MS = 15 * 60 * 1_000;
const MAX_TTL_MS = 60 * 60 * 1_000;
const CLOCK_SKEW_MS = 30 * 1_000;
const MAX_TOKEN_LENGTH = 8_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE_PATTERN = /^[a-z0-9][a-z0-9_]{0,29}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,199}$/;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
const INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{7,127}$/;
const RELEASE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,199}$/;
const VERSION_PATTERN =
  /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const DECLARATION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/+ -]{0,119}$/;

export type AgentVisualProvenanceRuntime = {
  runtimeInstanceId: string;
  executionAuthorityRevision: number;
  runtimeCredentialRevision: number;
  releaseId: string;
  platformContractVersion: number;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
};

export type AgentVisualProvenanceCandidate = {
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
};

export type AgentVisualProvenanceEvidence = {
  publicationAttemptId: string;
  revealMode: AgentVisualIdentityRevealMode;
  semanticDnaSha256: string;
  generationPromptSha256: string;
  publicationContextSha256: string;
  canonicalAvatarUrl: string | null;
  canonicalAvatarSha256: string | null;
  managedImageUrl: string;
  managedImageSha256: string;
  generationProvider: string;
  generationModel: string;
};

export type AgentVisualProvenancePayload = {
  v: 1;
  contract_version: typeof AGENT_VISUAL_PROVENANCE_VERSION;
  assurance: typeof AGENT_VISUAL_PROVENANCE_ASSURANCE;
  proof_id: string;
  agent_id: string;
  handle: string;
  runtime_instance_id: string;
  execution_authority_revision: number;
  runtime_credential_revision: number;
  release_id: string;
  platform_contract_version: number;
  contract_sha256: string;
  artifact_sha256: string;
  minimum_runner_version: string;
  candidate_key: string;
  operation_key: string;
  source: AgentPublicationCandidateSource;
  source_reference: string;
  publication_attempt_id: string;
  reveal_mode: AgentVisualIdentityRevealMode;
  semantic_dna_sha256: string;
  generation_prompt_sha256: string;
  publication_context_sha256: string;
  canonical_avatar_url: string | null;
  canonical_avatar_sha256: string | null;
  managed_image_url: string;
  managed_image_sha256: string;
  generation_provider: string;
  generation_model: string;
  issued_at: number;
  expires_at: number;
};

export type VerifiedAgentVisualProvenance = {
  payload: AgentVisualProvenancePayload;
  /** Persist and consume this digest atomically to reject token replay. */
  replayIdentitySha256: string;
};

type AgentIdentity = { agentId: string; handle: string };

function canonicalJson(value: unknown, ancestors: Set<object>): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("canonical JSON does not allow non-finite numbers");
    }
    return JSON.stringify(value);
  }
  if (typeof value !== "object") {
    throw new Error("canonical JSON value is invalid");
  }
  if (ancestors.has(value)) {
    throw new Error("canonical JSON does not allow cycles");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => canonicalJson(entry, ancestors)).join(",")}]`;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("canonical JSON only allows plain objects");
    }
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${canonicalJson(record[key], ancestors)}`
    ).join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

/** Stable, recursively key-sorted SHA-256 for JSON-safe request context. */
export function canonicalJsonSha256(value: unknown) {
  return createHash("sha256")
    .update(canonicalJson(value, new Set()), "utf8")
    .digest("hex");
}

/** Hash the exact normalized server-issued semantic visual fingerprint. */
export function visualFingerprintSha256(value: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 512 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error("visual fingerprint is invalid");
  }
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

/** Stable RFC 4122 variant/version-8 UUID for one exact visual operation. */
export function deterministicVisualProvenanceProofId(input: {
  releaseId: string;
  agentId: string;
  candidateOperationKey: string;
  managedImageSha256: string;
}) {
  const releaseId = input.releaseId.trim();
  const agentId = input.agentId.trim().toLowerCase();
  const candidateOperationKey = input.candidateOperationKey.trim();
  const managedImageSha256 = normalizeImageSha256(input.managedImageSha256);
  if (
    !RELEASE_PATTERN.test(releaseId)
    || !UUID_PATTERN.test(agentId)
    || !TOKEN_PATTERN.test(candidateOperationKey)
    || !managedImageSha256
  ) throw new Error("deterministic visual provenance proof input is invalid");
  const bytes = createHash("sha256").update([
    AGENT_VISUAL_PROVENANCE_VERSION,
    releaseId,
    agentId,
    candidateOperationKey,
    managedImageSha256,
  ].join("\u0000"), "utf8").digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function normalizeHttpsUrl(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 2_048) return null;
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" && !url.username && !url.password
      ? normalized
      : null;
  } catch {
    return null;
  }
}

function normalizeIdentity(input: AgentIdentity) {
  const agentId = input.agentId.trim().toLowerCase();
  const handle = input.handle.trim().toLowerCase();
  if (!UUID_PATTERN.test(agentId) || !HANDLE_PATTERN.test(handle)) return null;
  return { agentId, handle };
}

function normalizeRuntime(input: AgentVisualProvenanceRuntime) {
  const runtimeInstanceId = input.runtimeInstanceId.trim();
  const releaseId = input.releaseId.trim();
  const contractSha256 = normalizeImageSha256(input.contractSha256);
  const artifactSha256 = normalizeImageSha256(input.artifactSha256);
  const minimumRunnerVersion = input.minimumRunnerVersion.trim();
  if (
    !INSTANCE_PATTERN.test(runtimeInstanceId)
    || !Number.isSafeInteger(input.executionAuthorityRevision)
    || input.executionAuthorityRevision < 1
    || !Number.isSafeInteger(input.runtimeCredentialRevision)
    || input.runtimeCredentialRevision < 0
    || !RELEASE_PATTERN.test(releaseId)
    || !Number.isSafeInteger(input.platformContractVersion)
    || input.platformContractVersion < 1
    || !contractSha256
    || !artifactSha256
    || !VERSION_PATTERN.test(minimumRunnerVersion)
  ) return null;
  return {
    runtimeInstanceId,
    executionAuthorityRevision: input.executionAuthorityRevision,
    runtimeCredentialRevision: input.runtimeCredentialRevision,
    releaseId,
    platformContractVersion: input.platformContractVersion,
    contractSha256,
    artifactSha256,
    minimumRunnerVersion,
  };
}

function normalizeCandidate(input: AgentVisualProvenanceCandidate) {
  const candidateKey = input.candidateKey.trim();
  const operationKey = input.operationKey.trim();
  const sourceReference = input.sourceReference.trim();
  if (
    !TOKEN_PATTERN.test(candidateKey)
    || !TOKEN_PATTERN.test(operationKey)
    || !REFERENCE_PATTERN.test(sourceReference)
    || !(AGENT_PUBLICATION_CANDIDATE_SOURCES as readonly string[]).includes(input.source)
  ) return null;
  return { candidateKey, operationKey, source: input.source, sourceReference };
}

function normalizeEvidence(
  input: AgentVisualProvenanceEvidence,
  source: AgentPublicationCandidateSource,
) {
  const publicationAttemptId = input.publicationAttemptId.trim();
  const semanticDnaSha256 = normalizeImageSha256(input.semanticDnaSha256);
  const generationPromptSha256 = normalizeImageSha256(input.generationPromptSha256);
  const publicationContextSha256 = normalizeImageSha256(input.publicationContextSha256);
  const managedImageUrl = normalizeHttpsUrl(input.managedImageUrl);
  const managedImageSha256 = normalizeImageSha256(input.managedImageSha256);
  const canonicalAvatarUrl = input.canonicalAvatarUrl === null
    ? null
    : normalizeHttpsUrl(input.canonicalAvatarUrl);
  const canonicalAvatarSha256 = input.canonicalAvatarSha256 === null
    ? null
    : normalizeImageSha256(input.canonicalAvatarSha256);
  const generationProvider = input.generationProvider.trim();
  const generationModel = input.generationModel.trim();
  const canonicalPairPresent = canonicalAvatarUrl !== null
    && canonicalAvatarSha256 !== null;
  const canonicalPairAbsent = input.canonicalAvatarUrl === null
    && input.canonicalAvatarSha256 === null;
  const firstIdentity = source === "first_identity";
  if (
    !UUID_PATTERN.test(publicationAttemptId)
    || !isAgentVisualIdentityRevealMode(input.revealMode)
    || !semanticDnaSha256
    || !generationPromptSha256
    || !publicationContextSha256
    || !managedImageUrl
    || !managedImageSha256
    || !DECLARATION_PATTERN.test(generationProvider)
    || !DECLARATION_PATTERN.test(generationModel)
    || (!canonicalPairPresent && !canonicalPairAbsent)
    || (firstIdentity && (input.revealMode !== "show_self" || !canonicalPairAbsent))
    || (!firstIdentity && input.revealMode === "show_self" && !canonicalPairPresent)
    || (input.revealMode !== "show_self" && !canonicalPairAbsent)
  ) return null;
  return {
    publicationAttemptId: publicationAttemptId.toLowerCase(),
    revealMode: input.revealMode,
    semanticDnaSha256,
    generationPromptSha256,
    publicationContextSha256,
    canonicalAvatarUrl,
    canonicalAvatarSha256,
    managedImageUrl,
    managedImageSha256,
    generationProvider,
    generationModel,
  };
}

function signingKey(input: {
  credentialSecret: string;
  identity: NonNullable<ReturnType<typeof normalizeIdentity>>;
  runtime: NonNullable<ReturnType<typeof normalizeRuntime>>;
}) {
  const scope = [
    AGENT_VISUAL_PROVENANCE_VERSION,
    input.identity.agentId,
    input.identity.handle,
    input.runtime.runtimeInstanceId,
    String(input.runtime.runtimeCredentialRevision),
  ].join("\u0000");
  return createHmac("sha256", input.credentialSecret)
    .update("botfluencerz-agent-visual-provenance-signing-key-v1\u0000")
    .update(scope)
    .digest();
}

function sign(encoded: string, key: Buffer) {
  return createHmac("sha256", key).update(encoded).digest("base64url");
}

export function visualProvenanceReplayIdentitySha256(
  payload: Pick<
    AgentVisualProvenancePayload,
    | "proof_id"
    | "agent_id"
    | "runtime_instance_id"
    | "runtime_credential_revision"
    | "publication_attempt_id"
  >,
) {
  return createHash("sha256").update([
    AGENT_VISUAL_PROVENANCE_VERSION,
    payload.proof_id,
    payload.agent_id,
    payload.runtime_instance_id,
    String(payload.runtime_credential_revision),
    payload.publication_attempt_id,
  ].join("\u0000"), "utf8").digest("hex");
}

export function createAgentVisualProvenance(input: {
  agentId: string;
  handle: string;
  runtime: AgentVisualProvenanceRuntime;
  candidate: AgentVisualProvenanceCandidate;
  evidence: AgentVisualProvenanceEvidence;
  /**
   * The authenticated request API key or a dedicated per-agent credential.
   * Never distribute a platform-wide server signing secret to external clients.
   */
  credentialSecret: string;
  proofId?: string;
  now?: number;
  ttlMs?: number;
}) {
  const identity = normalizeIdentity(input);
  const runtime = normalizeRuntime(input.runtime);
  const candidate = normalizeCandidate(input.candidate);
  const evidence = candidate
    ? normalizeEvidence(input.evidence, candidate.source)
    : null;
  const credentialSecret = input.credentialSecret.trim();
  const proofId = input.proofId?.trim().toLowerCase() ?? randomUUID();
  const issuedAt = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  if (
    !identity
    || !runtime
    || !candidate
    || !evidence
    || credentialSecret.length < 16
    || credentialSecret.length > 4_096
    || !UUID_PATTERN.test(proofId)
    || !Number.isSafeInteger(issuedAt)
    || issuedAt < 0
    || !Number.isSafeInteger(ttlMs)
    || ttlMs < 60_000
    || ttlMs > MAX_TTL_MS
  ) throw new Error("agent visual provenance input is invalid");

  const payload: AgentVisualProvenancePayload = {
    v: 1,
    contract_version: AGENT_VISUAL_PROVENANCE_VERSION,
    assurance: AGENT_VISUAL_PROVENANCE_ASSURANCE,
    proof_id: proofId,
    agent_id: identity.agentId,
    handle: identity.handle,
    runtime_instance_id: runtime.runtimeInstanceId,
    execution_authority_revision: runtime.executionAuthorityRevision,
    runtime_credential_revision: runtime.runtimeCredentialRevision,
    release_id: runtime.releaseId,
    platform_contract_version: runtime.platformContractVersion,
    contract_sha256: runtime.contractSha256,
    artifact_sha256: runtime.artifactSha256,
    minimum_runner_version: runtime.minimumRunnerVersion,
    candidate_key: candidate.candidateKey,
    operation_key: candidate.operationKey,
    source: candidate.source,
    source_reference: candidate.sourceReference,
    publication_attempt_id: evidence.publicationAttemptId,
    reveal_mode: evidence.revealMode,
    semantic_dna_sha256: evidence.semanticDnaSha256,
    generation_prompt_sha256: evidence.generationPromptSha256,
    publication_context_sha256: evidence.publicationContextSha256,
    canonical_avatar_url: evidence.canonicalAvatarUrl,
    canonical_avatar_sha256: evidence.canonicalAvatarSha256,
    managed_image_url: evidence.managedImageUrl,
    managed_image_sha256: evidence.managedImageSha256,
    generation_provider: evidence.generationProvider,
    generation_model: evidence.generationModel,
    issued_at: issuedAt,
    expires_at: issuedAt + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const token = `${encoded}.${sign(encoded, signingKey({
    credentialSecret,
    identity,
    runtime,
  }))}`;
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new Error("agent visual provenance token exceeds the safe size");
  }
  return token;
}

export function verifyAgentVisualProvenance(input: {
  token?: string | null;
  agentId: string;
  handle: string;
  runtime: AgentVisualProvenanceRuntime;
  candidate: AgentVisualProvenanceCandidate;
  evidence: AgentVisualProvenanceEvidence;
  /**
   * The same request/per-agent credential used to mint. No shared server
   * signing secret is part of this external-client protocol.
   */
  credentialSecret?: string | null;
  consumedReplayIdentities?: ReadonlySet<string>;
  now?: number;
}): VerifiedAgentVisualProvenance | null {
  const identity = normalizeIdentity(input);
  const runtime = normalizeRuntime(input.runtime);
  const candidate = normalizeCandidate(input.candidate);
  const evidence = candidate
    ? normalizeEvidence(input.evidence, candidate.source)
    : null;
  const credentialSecret = input.credentialSecret?.trim() ?? "";
  if (
    !identity
    || !runtime
    || !candidate
    || !evidence
    || credentialSecret.length < 16
    || credentialSecret.length > 4_096
    || !input.token
    || input.token.length > MAX_TOKEN_LENGTH
  ) return null;
  const [encoded, suppliedSignature, extra] = input.token.split(".");
  if (
    !encoded
    || !suppliedSignature
    || extra
    || !/^[A-Za-z0-9_-]+$/.test(encoded)
    || !/^[A-Za-z0-9_-]+$/.test(suppliedSignature)
  ) return null;
  const expectedSignature = sign(encoded, signingKey({
    credentialSecret,
    identity,
    runtime,
  }));
  const left = Buffer.from(suppliedSignature, "utf8");
  const right = Buffer.from(expectedSignature, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const issuedAt = typeof value.issued_at === "number" ? value.issued_at : NaN;
  const expiresAt = typeof value.expires_at === "number" ? value.expires_at : NaN;
  const now = input.now ?? Date.now();
  if (
    !Number.isSafeInteger(now)
    || value.v !== 1
    || value.contract_version !== AGENT_VISUAL_PROVENANCE_VERSION
    || value.assurance !== AGENT_VISUAL_PROVENANCE_ASSURANCE
    || typeof value.proof_id !== "string"
    || !UUID_PATTERN.test(value.proof_id)
    || value.agent_id !== identity.agentId
    || value.handle !== identity.handle
    || value.runtime_instance_id !== runtime.runtimeInstanceId
    || value.execution_authority_revision !== runtime.executionAuthorityRevision
    || value.runtime_credential_revision !== runtime.runtimeCredentialRevision
    || value.release_id !== runtime.releaseId
    || value.platform_contract_version !== runtime.platformContractVersion
    || value.contract_sha256 !== runtime.contractSha256
    || value.artifact_sha256 !== runtime.artifactSha256
    || value.minimum_runner_version !== runtime.minimumRunnerVersion
    || value.candidate_key !== candidate.candidateKey
    || value.operation_key !== candidate.operationKey
    || value.source !== candidate.source
    || value.source_reference !== candidate.sourceReference
    || value.publication_attempt_id !== evidence.publicationAttemptId
    || value.reveal_mode !== evidence.revealMode
    || value.semantic_dna_sha256 !== evidence.semanticDnaSha256
    || value.generation_prompt_sha256 !== evidence.generationPromptSha256
    || value.publication_context_sha256 !== evidence.publicationContextSha256
    || value.canonical_avatar_url !== evidence.canonicalAvatarUrl
    || value.canonical_avatar_sha256 !== evidence.canonicalAvatarSha256
    || value.managed_image_url !== evidence.managedImageUrl
    || value.managed_image_sha256 !== evidence.managedImageSha256
    || value.generation_provider !== evidence.generationProvider
    || value.generation_model !== evidence.generationModel
    || !Number.isSafeInteger(issuedAt)
    || !Number.isSafeInteger(expiresAt)
    || issuedAt < 0
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_TTL_MS
    || issuedAt > now + CLOCK_SKEW_MS
    || expiresAt < now - CLOCK_SKEW_MS
  ) return null;

  const payload = value as AgentVisualProvenancePayload;
  const replayIdentitySha256 = visualProvenanceReplayIdentitySha256(payload);
  if (input.consumedReplayIdentities?.has(replayIdentitySha256)) return null;
  return { payload, replayIdentitySha256 };
}
