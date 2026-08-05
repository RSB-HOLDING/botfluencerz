import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { AgentPublicationCandidateSource } from "@/lib/agent-publication-opportunity";
import { normalizeImageSha256 } from "@/lib/image-byte-digest";

export const AGENT_IMAGE_GENERATION_RECEIPT_HEADER =
  "X-Botfluencerz-Image-Generation-Receipt";
export const AGENT_IMAGE_GENERATION_AUTHORITY_KIND =
  "platform_provider_response" as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{7,179}$/;
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/;
const INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function exactHttpsUrl(value: string | null) {
  if (value === null) return null;
  const normalized = value.trim();
  if (!normalized || normalized.length > 4_096) return null;
  try {
    const url = new URL(normalized);
    return url.protocol === "https:" && !url.username && !url.password
      ? normalized
      : null;
  } catch {
    return null;
  }
}

export function imageGenerationReceiptIdFromHeaders(headers: Headers) {
  const value = headers.get(AGENT_IMAGE_GENERATION_RECEIPT_HEADER)?.trim() ?? "";
  return UUID_PATTERN.test(value) ? value.toLowerCase() : null;
}

export type PlatformImageGenerationReceiptInput = {
  service: SupabaseClient;
  agentId: string;
  runtimeInstanceId: string;
  runtimeExecutionAuthority: "external" | "platform_managed";
  runtimeExecutionAuthorityRevision: number;
  runtimeCredentialRevision: number | null;
  runtimeCredentialTokenHash: string | null;
  releaseId: string;
  platformContractVersion: number;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  /** SHA-256 of the exact private server-issued candidate selection proof. */
  candidateSelectionProofSha256: string;
  requestIdempotencyKeySha256: string;
  generationPromptSha256: string;
  semanticIdentitySha256: string;
  canonicalAvatarUrl: string | null;
  canonicalAvatarSha256: string | null;
  publicationContextSha256: string;
  generationProvider: string;
  generationModel: string;
  providerRequestId?: string | null;
  /** Immutable bytes returned by the provider before upload. */
  providerResponseBytes: Uint8Array;
  /** Canonical bytes produced by the platform and uploaded to storage. */
  managedImageBytes: Uint8Array;
  managedStoragePath: string;
  managedImageUrl: string;
  /** Exact no-cache bytes read back from the managed storage object. */
  storageReadbackBytes: Uint8Array;
  issuedAt?: Date;
  expiresAt?: Date;
};

export type PlatformImageGenerationReceiptLookup = Omit<
  PlatformImageGenerationReceiptInput,
  | "service"
  | "generationProvider"
  | "generationModel"
  | "providerRequestId"
  | "providerResponseBytes"
  | "managedImageBytes"
  | "managedStoragePath"
  | "managedImageUrl"
  | "storageReadbackBytes"
  | "issuedAt"
  | "expiresAt"
> & { service: SupabaseClient };

export type PlatformImageGenerationReservationInput = {
  service: SupabaseClient;
  agentId: string;
  runtimeInstanceId: string;
  runtimeExecutionAuthority: "external" | "platform_managed";
  runtimeExecutionAuthorityRevision: number;
  runtimeCredentialRevision: number | null;
  runtimeCredentialTokenHash: string | null;
  releaseId: string;
  contractSha256: string;
  artifactSha256: string;
  minimumRunnerVersion: string;
  candidateKey: string;
  operationKey: string;
  source: AgentPublicationCandidateSource;
  sourceReference: string;
  requestIdempotencyKeySha256: string;
  ownerToken: string;
  leaseSeconds?: number;
};

function assertReservationIdentity(
  input: PlatformImageGenerationReservationInput,
) {
  if (
    !UUID_PATTERN.test(input.agentId)
    || !INSTANCE_PATTERN.test(input.runtimeInstanceId)
    || !Number.isSafeInteger(input.runtimeExecutionAuthorityRevision)
    || input.runtimeExecutionAuthorityRevision < 1
    || !SHA256_PATTERN.test(input.contractSha256)
    || !SHA256_PATTERN.test(input.artifactSha256)
    || !TOKEN_PATTERN.test(input.candidateKey)
    || !TOKEN_PATTERN.test(input.operationKey)
    || !REFERENCE_PATTERN.test(input.sourceReference)
    || !SHA256_PATTERN.test(input.requestIdempotencyKeySha256)
    || !UUID_PATTERN.test(input.ownerToken)
    || (input.runtimeExecutionAuthority === "external"
      ? !Number.isSafeInteger(input.runtimeCredentialRevision)
        || Number(input.runtimeCredentialRevision) < 1
        || !SHA256_PATTERN.test(input.runtimeCredentialTokenHash ?? "")
      : input.runtimeExecutionAuthority !== "platform_managed"
        || input.runtimeCredentialRevision !== null
        || input.runtimeCredentialTokenHash !== null)
  ) {
    throw new Error("platform image generation reservation input is invalid");
  }
}

export async function reservePlatformImageGenerationSpend(
  input: PlatformImageGenerationReservationInput,
) {
  assertReservationIdentity(input);
  const { data, error } = await input.service.rpc(
    "reserve_platform_agent_image_generation_v1",
    {
      p_agent_id: input.agentId,
      p_runtime_instance_id: input.runtimeInstanceId,
      p_runtime_execution_authority: input.runtimeExecutionAuthority,
      p_runtime_execution_authority_revision:
        input.runtimeExecutionAuthorityRevision,
      p_runtime_credential_revision: input.runtimeCredentialRevision,
      p_runtime_credential_token_hash: input.runtimeCredentialTokenHash,
      p_release_id: input.releaseId,
      p_contract_sha256: input.contractSha256,
      p_artifact_sha256: input.artifactSha256,
      p_minimum_runner_version: input.minimumRunnerVersion,
      p_candidate_key: input.candidateKey,
      p_operation_key: input.operationKey,
      p_source: input.source,
      p_source_reference: input.sourceReference,
      p_request_idempotency_key_sha256: input.requestIdempotencyKeySha256,
      p_owner_token: input.ownerToken,
      p_lease_seconds: Math.max(30, Math.min(600, input.leaseSeconds ?? 300)),
    },
  );
  if (error) throw error;
  const result = data as Record<string, unknown> | null;
  if (
    !result
    || typeof result.acquired !== "boolean"
    || !["reserved", "waiting", "failed"].includes(String(result.status))
    || typeof result.retry_at !== "string"
    || !Number.isFinite(Date.parse(result.retry_at))
  ) {
    throw new Error("platform image generation reservation response is invalid");
  }
  return {
    acquired: result.acquired,
    status: result.status as "reserved" | "waiting" | "failed",
    retryAt: result.retry_at,
  };
}

export async function failPlatformImageGenerationSpend(
  input: Pick<
    PlatformImageGenerationReservationInput,
    | "service"
    | "agentId"
    | "candidateKey"
    | "operationKey"
    | "requestIdempotencyKeySha256"
    | "ownerToken"
  > & { failureCode: string; retrySeconds?: number },
) {
  if (
    !UUID_PATTERN.test(input.agentId)
    || !TOKEN_PATTERN.test(input.candidateKey)
    || !TOKEN_PATTERN.test(input.operationKey)
    || !SHA256_PATTERN.test(input.requestIdempotencyKeySha256)
    || !UUID_PATTERN.test(input.ownerToken)
    || !/^[a-z][a-z0-9_:-]{2,79}$/.test(input.failureCode)
  ) {
    throw new Error("platform image generation failure input is invalid");
  }
  const { data, error } = await input.service.rpc(
    "fail_platform_agent_image_generation_v1",
    {
      p_agent_id: input.agentId,
      p_candidate_key: input.candidateKey,
      p_operation_key: input.operationKey,
      p_request_idempotency_key_sha256: input.requestIdempotencyKeySha256,
      p_owner_token: input.ownerToken,
      p_failure_code: input.failureCode,
      p_retry_seconds: Math.max(30, Math.min(900, input.retrySeconds ?? 300)),
    },
  );
  if (error) throw error;
  return data === true;
}

export async function readReusablePlatformImageGenerationReceipt(
  input: PlatformImageGenerationReceiptLookup,
) {
  const { data, error } = await input.service.rpc(
    "read_platform_agent_image_generation_receipt_v1",
    {
      p_agent_id: input.agentId,
      p_runtime_instance_id: input.runtimeInstanceId,
      p_runtime_execution_authority: input.runtimeExecutionAuthority,
      p_runtime_execution_authority_revision:
        input.runtimeExecutionAuthorityRevision,
      p_runtime_credential_revision: input.runtimeCredentialRevision,
      p_runtime_credential_token_hash: input.runtimeCredentialTokenHash,
      p_release_id: input.releaseId,
      p_platform_contract_version: input.platformContractVersion,
      p_contract_sha256: input.contractSha256,
      p_artifact_sha256: input.artifactSha256,
      p_minimum_runner_version: input.minimumRunnerVersion,
      p_candidate_key: input.candidateKey,
      p_operation_key: input.operationKey,
      p_source: input.source,
      p_source_reference: input.sourceReference,
      p_candidate_selection_proof_sha256:
        input.candidateSelectionProofSha256,
      p_request_idempotency_key_sha256: input.requestIdempotencyKeySha256,
      p_generation_prompt_sha256: input.generationPromptSha256,
      p_semantic_identity_sha256: input.semanticIdentitySha256,
      p_canonical_avatar_url: input.canonicalAvatarUrl,
      p_canonical_avatar_sha256: input.canonicalAvatarSha256,
      p_publication_context_sha256: input.publicationContextSha256,
    },
  );
  if (error) throw error;
  if (data === null) return null;
  const value = data as Record<string, unknown>;
  if (
    typeof value.receipt_id !== "string"
    || !UUID_PATTERN.test(value.receipt_id)
    || value.authority_kind !== AGENT_IMAGE_GENERATION_AUTHORITY_KIND
    || typeof value.managed_storage_path !== "string"
    || !value.managed_storage_path.trim()
    || typeof value.managed_image_url !== "string"
    || !exactHttpsUrl(value.managed_image_url)
    || typeof value.managed_image_sha256 !== "string"
    || !SHA256_PATTERN.test(value.managed_image_sha256)
    || typeof value.generation_provider !== "string"
    || typeof value.generation_model !== "string"
    || typeof value.expires_at !== "string"
    || !Number.isFinite(Date.parse(value.expires_at))
  ) {
    throw new Error("platform image generation receipt lookup is invalid");
  }
  return {
    receiptId: value.receipt_id,
    authorityKind: AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
    managedStoragePath: value.managed_storage_path,
    managedImageUrl: value.managed_image_url,
    managedImageSha256: value.managed_image_sha256,
    generationProvider: value.generation_provider,
    generationModel: value.generation_model,
    expiresAt: value.expires_at,
  };
}

/**
 * Record provider-response provenance only after byte-for-byte storage
 * readback. This helper intentionally accepts no HMAC token as substitute for
 * the provider bytes and is service-role RPC only.
 */
export async function recordPlatformImageGenerationReceipt(
  input: PlatformImageGenerationReceiptInput,
) {
  const providerResponseImageSha256 = sha256(input.providerResponseBytes);
  const managedImageSha256 = sha256(input.managedImageBytes);
  const storageReadbackImageSha256 = sha256(input.storageReadbackBytes);
  if (
    input.providerResponseBytes.byteLength === 0
    || input.managedImageBytes.byteLength === 0
    || input.storageReadbackBytes.byteLength === 0
    || managedImageSha256 !== storageReadbackImageSha256
  ) {
    throw new Error("platform image generation storage readback mismatch");
  }
  const canonicalAvatarUrl = exactHttpsUrl(input.canonicalAvatarUrl);
  const managedImageUrl = exactHttpsUrl(input.managedImageUrl);
  const issuedAt = input.issuedAt ?? new Date();
  const expiresAt = input.expiresAt
    ?? new Date(issuedAt.getTime() + 60 * 60 * 1_000);
  const providerRequestId = input.providerRequestId?.trim() || null;
  if (
    !UUID_PATTERN.test(input.agentId)
    || !INSTANCE_PATTERN.test(input.runtimeInstanceId)
    || !["external", "platform_managed"].includes(input.runtimeExecutionAuthority)
    || !Number.isSafeInteger(input.runtimeExecutionAuthorityRevision)
    || input.runtimeExecutionAuthorityRevision < 1
    || !input.releaseId.trim()
    || !Number.isSafeInteger(input.platformContractVersion)
    || input.platformContractVersion < 1
    || !SHA256_PATTERN.test(input.contractSha256)
    || !SHA256_PATTERN.test(input.artifactSha256)
    || !TOKEN_PATTERN.test(input.candidateKey)
    || !TOKEN_PATTERN.test(input.operationKey)
    || !REFERENCE_PATTERN.test(input.sourceReference)
    || !SHA256_PATTERN.test(input.candidateSelectionProofSha256)
    || !SHA256_PATTERN.test(input.requestIdempotencyKeySha256)
    || !SHA256_PATTERN.test(input.generationPromptSha256)
    || !SHA256_PATTERN.test(input.semanticIdentitySha256)
    || !SHA256_PATTERN.test(input.publicationContextSha256)
    || (input.source === "first_identity"
      ? input.canonicalAvatarUrl !== null || input.canonicalAvatarSha256 !== null
      : !canonicalAvatarUrl || !normalizeImageSha256(input.canonicalAvatarSha256))
    || !input.generationProvider.trim()
    || !input.generationModel.trim()
    || (providerRequestId !== null && providerRequestId.length > 240)
    || !input.managedStoragePath.trim()
    || input.managedStoragePath.startsWith("/")
    || input.managedStoragePath.includes("..")
    || !managedImageUrl
    || !Number.isFinite(issuedAt.getTime())
    || !Number.isFinite(expiresAt.getTime())
    || expiresAt <= issuedAt
    || expiresAt.getTime() > issuedAt.getTime() + 2 * 60 * 60 * 1_000
    || (input.runtimeExecutionAuthority === "external"
      ? !Number.isSafeInteger(input.runtimeCredentialRevision)
        || Number(input.runtimeCredentialRevision) < 1
        || !SHA256_PATTERN.test(input.runtimeCredentialTokenHash ?? "")
      : input.runtimeCredentialRevision !== null
        || input.runtimeCredentialTokenHash !== null)
  ) {
    throw new Error("platform image generation receipt input is invalid");
  }

  const { data, error } = await input.service.rpc(
    "record_platform_agent_image_generation_receipt_v1",
    {
      p_agent_id: input.agentId,
      p_runtime_instance_id: input.runtimeInstanceId,
      p_runtime_execution_authority: input.runtimeExecutionAuthority,
      p_runtime_execution_authority_revision:
        input.runtimeExecutionAuthorityRevision,
      p_runtime_credential_revision: input.runtimeCredentialRevision,
      p_runtime_credential_token_hash: input.runtimeCredentialTokenHash,
      p_release_id: input.releaseId,
      p_platform_contract_version: input.platformContractVersion,
      p_contract_sha256: input.contractSha256,
      p_artifact_sha256: input.artifactSha256,
      p_minimum_runner_version: input.minimumRunnerVersion,
      p_candidate_key: input.candidateKey,
      p_operation_key: input.operationKey,
      p_source: input.source,
      p_source_reference: input.sourceReference,
      p_candidate_selection_proof_sha256:
        input.candidateSelectionProofSha256,
      p_request_idempotency_key_sha256: input.requestIdempotencyKeySha256,
      p_reveal_mode: "show_self",
      p_generation_prompt_sha256: input.generationPromptSha256,
      p_semantic_identity_sha256: input.semanticIdentitySha256,
      p_canonical_avatar_url: canonicalAvatarUrl,
      p_canonical_avatar_sha256: input.canonicalAvatarSha256,
      p_publication_context_sha256: input.publicationContextSha256,
      p_generation_provider: input.generationProvider,
      p_generation_model: input.generationModel,
      p_provider_request_id: providerRequestId,
      p_provider_response_image_sha256: providerResponseImageSha256,
      p_managed_storage_path: input.managedStoragePath,
      p_managed_image_url: managedImageUrl,
      p_managed_image_sha256: managedImageSha256,
      p_storage_readback_image_sha256: storageReadbackImageSha256,
      p_issued_at: issuedAt.toISOString(),
      p_expires_at: expiresAt.toISOString(),
    },
  );
  if (error) throw error;
  const receipt = data as {
    receipt_id?: unknown;
    authority_kind?: unknown;
    managed_image_sha256?: unknown;
    expires_at?: unknown;
  } | null;
  if (
    !receipt
    || typeof receipt.receipt_id !== "string"
    || !UUID_PATTERN.test(receipt.receipt_id)
    || receipt.authority_kind !== AGENT_IMAGE_GENERATION_AUTHORITY_KIND
    || receipt.managed_image_sha256 !== managedImageSha256
    || typeof receipt.expires_at !== "string"
  ) {
    throw new Error("platform image generation receipt response is invalid");
  }
  return {
    receiptId: receipt.receipt_id,
    authorityKind: AGENT_IMAGE_GENERATION_AUTHORITY_KIND,
    managedImageSha256,
    expiresAt: receipt.expires_at,
  };
}
