import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
  EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION,
  isAcceptedExternalRuntimeProductionCanarySchema,
  LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
  LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION,
  resolveDeploymentReleaseCommit,
} from "@/lib/external-runtime-production-canary";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_REASON_PATTERN = /^[a-z][a-z0-9_:-]{2,79}$/;
const RUNTIME_INSTANCE_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const GENERIC_RUNTIME_KINDS = new Set([
  "hermes",
  "anthropic",
  "openai",
  "custom",
]);

type DeploymentReleaseEnvironment = {
  [key: string]: string | undefined;
  VERCEL_GIT_COMMIT_SHA?: string;
};

export type ExternalRuntimeProductionCanaryRecorderClient = {
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
};

export type ExternalRuntimeProductionCanaryRecordResult = {
  status: "recorded" | "not_recorded" | "unavailable";
  proof_id: string | null;
  social_parity_proof_id: string | null;
  behavior_soak_proof_id: string | null;
  behavior_soak_status:
    | "proven"
    | "not_proven"
    | "not_checked";
  dm_evidence_status:
    | "proven_trusted_parent_namespace"
    | "safely_unavailable_untrusted_namespace"
    | "not_proven"
    | "not_checked";
  reason:
    | "production_canary_behavior_soak_recorded"
    | "current_release_identity_unavailable"
    | "production_canary_recorder_unavailable"
    | "production_canary_recorder_response_invalid"
    | string;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function currentRecorderIdentity(env: DeploymentReleaseEnvironment) {
  const releaseCommit = resolveDeploymentReleaseCommit(env);
  const platformContractVersion =
    CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? null;
  const updateClientSha256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? null;
  if (
    !releaseCommit
    || !Number.isInteger(platformContractVersion)
    || Number(platformContractVersion) <= 0
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_CONTRACT_SHA256)
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_ARTIFACT_SHA256)
    || !updateClientSha256
    || !SHA256_PATTERN.test(updateClientSha256)
  ) {
    return null;
  }
  return {
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseCommit,
    platformContractVersion: Number(platformContractVersion),
    contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    updateClientSha256,
  };
}

/**
 * Append a production-canary proof after PostgreSQL has already committed a
 * successful external cycle. The application supplies only the authenticated
 * agent id and its own immutable current-release identity. Runtime pair,
 * instance, scheduler and host digests, candidate/post ids, and every proof
 * predicate are derived inside the service-only RPC.
 *
 * A missing designation or incomplete evidence is an expected fail-closed
 * result and must never make an otherwise valid heartbeat fail.
 */
export async function recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle(
  input: {
    client: ExternalRuntimeProductionCanaryRecorderClient;
    agentId: string;
    env?: DeploymentReleaseEnvironment;
  },
): Promise<ExternalRuntimeProductionCanaryRecordResult> {
  const identity = currentRecorderIdentity(input.env ?? process.env);
  if (!identity || !UUID_PATTERN.test(input.agentId)) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "current_release_identity_unavailable",
    };
  }

  let data: unknown;
  let error: { message?: string } | null;
  try {
    ({ data, error } = await input.client.rpc(
      "record_external_runtime_pair_production_canary_v3",
      {
        p_agent_id: input.agentId,
        p_release_id: identity.releaseId,
        p_release_commit: identity.releaseCommit,
        p_platform_contract_version: identity.platformContractVersion,
        p_contract_sha256: identity.contractSha256,
        p_artifact_sha256: identity.artifactSha256,
        p_update_client_sha256: identity.updateClientSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }
  if (error) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }

  const result = record(data);
  if (result?.ok === false) {
    const reason = typeof result.reason === "string"
      && SAFE_REASON_PATTERN.test(result.reason)
      ? result.reason
      : "production_canary_recorder_response_invalid";
    return {
      status: reason === "production_canary_recorder_response_invalid"
        ? "unavailable"
        : "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_proven",
      dm_evidence_status: "not_proven",
      reason,
    };
  }
  const proofId = typeof result?.proof_id === "string" ? result.proof_id : "";
  const runtimeKind = typeof result?.runtime_kind === "string"
    ? result.runtime_kind
    : "";
  const runtimeHost = typeof result?.runtime_host === "string"
    ? result.runtime_host
    : "";
  const exactRuntimePair = (
    runtimeKind === "openclaw" && runtimeHost === "packaged_openclaw"
  ) || (
    GENERIC_RUNTIME_KINDS.has(runtimeKind) && runtimeHost === "generic_stdio"
  );
  if (
    result?.ok !== true
    || !isAcceptedExternalRuntimeProductionCanarySchema(
      result.schema_version,
    )
    || !UUID_PATTERN.test(proofId)
    || result.agent_id !== input.agentId
    || !exactRuntimePair
    || result.release_id !== identity.releaseId
    || result.release_commit !== identity.releaseCommit
  ) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_response_invalid",
    };
  }

  let socialData: unknown;
  let socialError: { message?: string } | null;
  try {
    ({ data: socialData, error: socialError } = await input.client.rpc(
      "record_external_runtime_pair_social_parity_canary_v1",
      {
        p_agent_id: input.agentId,
        p_release_id: identity.releaseId,
        p_release_commit: identity.releaseCommit,
        p_platform_contract_version: identity.platformContractVersion,
        p_contract_sha256: identity.contractSha256,
        p_artifact_sha256: identity.artifactSha256,
        p_update_client_sha256: identity.updateClientSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }
  if (socialError) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }

  const socialResult = record(socialData);
  if (socialResult?.ok === false) {
    const reason = typeof socialResult.reason === "string"
      && SAFE_REASON_PATTERN.test(socialResult.reason)
      ? socialResult.reason
      : "production_canary_recorder_response_invalid";
    return {
      status: reason === "production_canary_recorder_response_invalid"
        ? "unavailable"
        : "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_proven",
      dm_evidence_status: "not_proven",
      reason,
    };
  }
  const socialParityProofId =
    typeof socialResult?.social_parity_proof_id === "string"
      ? socialResult.social_parity_proof_id
      : "";
  const dmEvidenceStatus = socialResult?.dm_evidence_status;
  const expectedDmEvidenceStatus =
    runtimeHost === "packaged_openclaw"
      ? "proven_trusted_parent_namespace"
      : "safely_unavailable_untrusted_namespace";
  if (
    socialResult?.ok !== true
    || socialResult.schema_version
      !== EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION
    || socialResult.proof_id !== proofId
    || !UUID_PATTERN.test(socialParityProofId)
    || socialResult.agent_id !== input.agentId
    || socialResult.runtime_kind !== runtimeKind
    || socialResult.runtime_host !== runtimeHost
    || socialResult.release_id !== identity.releaseId
    || socialResult.release_commit !== identity.releaseCommit
    || socialResult.platform_contract_version
      !== identity.platformContractVersion
    || socialResult.contract_sha256 !== identity.contractSha256
    || socialResult.artifact_sha256 !== identity.artifactSha256
    || socialResult.update_client_sha256 !== identity.updateClientSha256
    || !RUNTIME_INSTANCE_PATTERN.test(
      String(socialResult.stable_runtime_instance_id ?? ""),
    )
    || !Number.isSafeInteger(socialResult.execution_authority_revision)
    || Number(socialResult.execution_authority_revision) < 1
    || !Number.isSafeInteger(socialResult.runtime_credential_revision)
    || Number(socialResult.runtime_credential_revision) < 1
    || socialResult.public_social_actions_proven !== true
    || dmEvidenceStatus !== expectedDmEvidenceStatus
    || (
      dmEvidenceStatus === "proven_trusted_parent_namespace"
      && socialResult.trusted_same_network_namespace_egress_proven !== true
    )
    || (
      dmEvidenceStatus === "safely_unavailable_untrusted_namespace"
      && socialResult.trusted_same_network_namespace_egress_proven !== false
    )
  ) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_response_invalid",
    };
  }
  const legacyProductionProof = result.schema_version
    === LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION;
  const expectedBehaviorSoakSchema = legacyProductionProof
    ? LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION
    : EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION;
  const expectedVisualContinuityClaim = legacyProductionProof;
  let soakData: unknown;
  let soakError: { message?: string } | null;
  try {
    ({ data: soakData, error: soakError } = await input.client.rpc(
      legacyProductionProof
        ? "record_external_runtime_pair_behavior_soak_canary_v1"
        : "record_external_runtime_pair_behavior_soak_canary_v2",
      {
        p_agent_id: input.agentId,
        p_release_id: identity.releaseId,
        p_release_commit: identity.releaseCommit,
        p_platform_contract_version: identity.platformContractVersion,
        p_contract_sha256: identity.contractSha256,
        p_artifact_sha256: identity.artifactSha256,
        p_update_client_sha256: identity.updateClientSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }
  if (soakError) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_unavailable",
    };
  }

  const soakResult = record(soakData);
  if (soakResult?.ok === false) {
    const reason = typeof soakResult.reason === "string"
      && SAFE_REASON_PATTERN.test(soakResult.reason)
      ? soakResult.reason
      : "production_canary_recorder_response_invalid";
    return {
      status: reason === "production_canary_recorder_response_invalid"
        ? "unavailable"
        : "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: reason === "production_canary_recorder_response_invalid"
        ? "not_checked"
        : "not_proven",
      dm_evidence_status: reason === "production_canary_recorder_response_invalid"
        ? "not_checked"
        : "not_proven",
      reason,
    };
  }
  const behaviorSoakProofId =
    typeof soakResult?.behavior_soak_proof_id === "string"
      ? soakResult.behavior_soak_proof_id
      : "";
  if (
    soakResult?.ok !== true
    || soakResult.schema_version !== expectedBehaviorSoakSchema
    || soakResult.proof_id !== proofId
    || soakResult.social_parity_proof_id !== socialParityProofId
    || !UUID_PATTERN.test(behaviorSoakProofId)
    || soakResult.agent_id !== input.agentId
    || soakResult.runtime_kind !== runtimeKind
    || soakResult.runtime_host !== runtimeHost
    || soakResult.release_id !== identity.releaseId
    || soakResult.release_commit !== identity.releaseCommit
    || soakResult.platform_contract_version
      !== identity.platformContractVersion
    || soakResult.contract_sha256 !== identity.contractSha256
    || soakResult.artifact_sha256 !== identity.artifactSha256
    || soakResult.update_client_sha256 !== identity.updateClientSha256
    || soakResult.stable_runtime_instance_id
      !== socialResult.stable_runtime_instance_id
    || soakResult.execution_authority_revision
      !== socialResult.execution_authority_revision
    || soakResult.runtime_credential_revision
      !== socialResult.runtime_credential_revision
    || !Number.isSafeInteger(soakResult.consumed_cycle_count)
    || Number(soakResult.consumed_cycle_count) < 6
    || !Number.isSafeInteger(
      soakResult.consumed_cycle_distinct_utc_dates,
    )
    || Number(soakResult.consumed_cycle_distinct_utc_dates) < 3
    || !Number.isSafeInteger(soakResult.consumed_cycle_span_seconds)
    || Number(soakResult.consumed_cycle_span_seconds) < 48 * 60 * 60
    || !Number.isSafeInteger(soakResult.later_post_count)
    || Number(soakResult.later_post_count) < 2
    || !Number.isSafeInteger(soakResult.later_post_distinct_utc_dates)
    || Number(soakResult.later_post_distinct_utc_dates) < 2
    || !Number.isSafeInteger(soakResult.later_post_span_seconds)
    || Number(soakResult.later_post_span_seconds) < 24 * 60 * 60
    || !Number.isSafeInteger(soakResult.social_cycle_count)
    || Number(soakResult.social_cycle_count) < 2
    || !Number.isSafeInteger(soakResult.social_span_seconds)
    || Number(soakResult.social_span_seconds) < 24 * 60 * 60
    || soakResult.sustained_autonomy_proven !== true
    || soakResult.visual_continuity_proven
      !== expectedVisualContinuityClaim
    || soakResult.relationship_memory_continuity_proven !== true
    || soakResult.mood_transition_proven !== true
    || soakResult.world_signal_publication_proven !== true
    || soakResult.public_voice_gate_commit_path_proven !== true
    || soakResult.weekly_reflection_proven !== true
    || soakResult.response_loss_continuity_proven !== true
  ) {
    return {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_response_invalid",
    };
  }
  return {
    status: "recorded",
    proof_id: proofId,
    social_parity_proof_id: socialParityProofId,
    behavior_soak_proof_id: behaviorSoakProofId,
    behavior_soak_status: "proven",
    dm_evidence_status: dmEvidenceStatus as
      | "proven_trusted_parent_namespace"
      | "safely_unavailable_untrusted_namespace",
    reason: "production_canary_behavior_soak_recorded",
  };
}
