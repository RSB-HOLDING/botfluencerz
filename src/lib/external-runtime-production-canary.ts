import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import type {
  ExternalRegistrationAdmission,
} from "@/lib/registration-runtime-selection";
import {
  type RuntimeHost,
  type RuntimeKind,
} from "@/lib/runtime-adapter-catalog";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

export const EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-production-canary-proof.v2" as const;
export const LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-production-canary-proof.v1" as const;
export const EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-social-parity-canary.v1" as const;
export const EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-behavior-soak-canary.v2" as const;
export const LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-behavior-soak-canary.v1" as const;
export const EXTERNAL_RUNTIME_CANARY_BOOTSTRAP_GRANT_SCHEMA_VERSION =
  "botfluencerz.external-runtime-canary-bootstrap-grant.v1" as const;

export type GenericStdioNetworkIsolationEvidenceStatus =
  | "unavailable"
  | "not_required"
  | "not_checked";

export type ExternalRuntimeSocialParityStatus =
  | "proven"
  | "not_proven"
  | "unavailable"
  | "not_checked";

export type ExternalRuntimeBehaviorSoakStatus =
  | "proven"
  | "not_proven"
  | "unavailable"
  | "not_checked";

export type ExternalRuntimeDmEvidenceStatus =
  | "proven_trusted_parent_namespace"
  | "safely_unavailable_untrusted_namespace"
  | "not_proven"
  | "not_checked";

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GIT_COMMIT_PATTERN = /^[0-9a-f]{40}$/;

export function isAcceptedExternalRuntimeProductionCanarySchema(
  value: unknown,
) {
  return value === EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION
    || value === LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION;
}

export function isAcceptedExternalRuntimeBehaviorSoakSchema(value: unknown) {
  return value === EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION
    || value === LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION;
}

type DeploymentReleaseEnvironment = {
  [key: string]: string | undefined;
  VERCEL_GIT_COMMIT_SHA?: string;
};

export type ExternalRuntimeProductionCanaryClient = {
  rpc: (
    functionName: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
};

export type CurrentExternalRuntimeProductionCanary = {
  status: "proven" | "not_proven" | "unavailable" | "not_checked";
  eligible: boolean;
  proof_id: string | null;
  social_parity_status: ExternalRuntimeSocialParityStatus;
  social_parity_proof_id: string | null;
  behavior_soak_status: ExternalRuntimeBehaviorSoakStatus;
  behavior_soak_proof_id: string | null;
  public_social_actions_proven: boolean;
  dm_evidence_status: ExternalRuntimeDmEvidenceStatus;
  trusted_same_network_namespace_egress_proven: boolean;
  network_isolation_evidence_status:
    GenericStdioNetworkIsolationEvidenceStatus;
  reason:
    | "current_release_proof_found"
    | "current_release_proof_not_found"
    | "current_release_identity_unavailable"
    | "production_canary_query_unavailable"
    | "catalog_policy_not_ready"
    | "existing_identity_recovery_bypass";
};

export type CurrentExternalRuntimeCanaryBootstrapGrant = {
  status: "granted" | "not_granted" | "unavailable";
  eligible: boolean;
  grant_id: string | null;
  release_id: string | null;
  release_commit: string | null;
  platform_contract_version: number | null;
  contract_sha256: string | null;
  artifact_sha256: string | null;
  update_client_sha256: string | null;
  reason:
    | "exact_current_bootstrap_grant_found"
    | "exact_current_bootstrap_grant_not_found"
    | "current_release_identity_unavailable"
    | "bootstrap_grant_query_unavailable";
};

export type EvidenceBoundExternalRegistrationAdmission =
  Omit<ExternalRegistrationAdmission, "eligible" | "reason"> & {
    eligible: boolean;
    catalog_policy_eligible: boolean;
    production_canary_evidence_required: boolean;
    production_canary_evidence_status:
      CurrentExternalRuntimeProductionCanary["status"];
    production_canary_proof_id: string | null;
    generic_stdio_network_isolation_evidence_required: boolean;
    generic_stdio_network_isolation_evidence_status:
      GenericStdioNetworkIsolationEvidenceStatus;
    generic_stdio_capability_tier:
      | "not_applicable"
      | "public_only";
    generic_stdio_private_dm_projection_enabled: false;
    reason:
      | ExternalRegistrationAdmission["reason"]
      | "production_canary_evidence_not_proven"
      | "production_canary_evidence_unavailable";
  };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function exactString(value: unknown, expected: string) {
  return typeof value === "string" && value === expected;
}

function networkIsolationEvidenceStatus(
  runtimeHost: RuntimeHost,
): GenericStdioNetworkIsolationEvidenceStatus {
  if (runtimeHost !== "generic_stdio") return "not_required";
  return "unavailable";
}

export function resolveDeploymentReleaseCommit(
  env: DeploymentReleaseEnvironment = process.env,
): string | null {
  const value = (env.VERCEL_GIT_COMMIT_SHA || "").trim().toLowerCase();
  return GIT_COMMIT_PATTERN.test(value) ? value : null;
}

function currentReleaseQueryIdentity(env: DeploymentReleaseEnvironment) {
  const releaseCommit = resolveDeploymentReleaseCommit(env);
  const updateClientSha256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? null;
  const platformContractVersion = CURRENT_PLATFORM_RELEASE.contract
    ?.platform_contract_version ?? null;
  if (
    !releaseCommit
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_CONTRACT_SHA256)
    || !SHA256_PATTERN.test(CURRENT_RUNTIME_ARTIFACT_SHA256)
    || !updateClientSha256
    || !SHA256_PATTERN.test(updateClientSha256)
    || !Number.isInteger(platformContractVersion)
  ) {
    return null;
  }
  return {
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseCommit,
    platformContractVersion,
    contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    updateClientSha256,
  };
}

/**
 * Read only an exact current-release, production-origin canary proof. The
 * database RPC also enforces expiry and append-only revocation. A malformed
 * response is indistinguishable from missing proof and fails closed.
 */
export async function readCurrentExternalRuntimeProductionCanary(input: {
  client: ExternalRuntimeProductionCanaryClient;
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  env?: DeploymentReleaseEnvironment;
}): Promise<CurrentExternalRuntimeProductionCanary> {
  const expected = currentReleaseQueryIdentity(input.env ?? process.env);
  if (!expected) {
    return {
      status: "unavailable",
      eligible: false,
      proof_id: null,
      social_parity_status: "unavailable",
      social_parity_proof_id: null,
      behavior_soak_status: "unavailable",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_checked",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: input.runtime_host === "generic_stdio"
        ? "not_checked"
        : "not_required",
      reason: "current_release_identity_unavailable",
    };
  }

  let data: unknown;
  let error: { message?: string } | null;
  try {
    ({ data, error } = await input.client.rpc(
      "read_current_external_runtime_pair_canary_v1",
      {
        p_runtime_kind: input.runtime_kind,
        p_runtime_host: input.runtime_host,
        p_release_id: expected.releaseId,
        p_release_commit: expected.releaseCommit,
        p_platform_contract_version: expected.platformContractVersion,
        p_contract_sha256: expected.contractSha256,
        p_artifact_sha256: expected.artifactSha256,
        p_update_client_sha256: expected.updateClientSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      eligible: false,
      proof_id: null,
      social_parity_status: "unavailable",
      social_parity_proof_id: null,
      behavior_soak_status: "unavailable",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_checked",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: input.runtime_host === "generic_stdio"
        ? "not_checked"
        : "not_required",
      reason: "production_canary_query_unavailable",
    };
  }
  if (error) {
    return {
      status: "unavailable",
      eligible: false,
      proof_id: null,
      social_parity_status: "unavailable",
      social_parity_proof_id: null,
      behavior_soak_status: "unavailable",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_checked",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: input.runtime_host === "generic_stdio"
        ? "not_checked"
        : "not_required",
      reason: "production_canary_query_unavailable",
    };
  }

  const proof = record(data);
  const isolationStatus = networkIsolationEvidenceStatus(
    input.runtime_host,
  );
  if (proof?.ok !== true) {
    return {
      status: "not_proven",
      eligible: false,
      proof_id: null,
      social_parity_status: "not_proven",
      social_parity_proof_id: null,
      behavior_soak_status: "not_proven",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_proven",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: isolationStatus,
      reason: "current_release_proof_not_found",
    };
  }
  const proofId = typeof proof.proof_id === "string" ? proof.proof_id : "";
  const socialParityProofId = typeof proof.social_parity_proof_id === "string"
    ? proof.social_parity_proof_id
    : "";
  const behaviorSoakProofId = typeof proof.behavior_soak_proof_id === "string"
    ? proof.behavior_soak_proof_id
    : "";
  const expectedDmStatus: ExternalRuntimeDmEvidenceStatus =
    input.runtime_host === "generic_stdio"
      ? "safely_unavailable_untrusted_namespace"
      : "proven_trusted_parent_namespace";
  const expectedTrustedDmEgress = input.runtime_host !== "generic_stdio";
  const expectedVisualContinuityClaim =
    proof.behavior_soak_schema_version
        === LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION
      ? true
      : proof.behavior_soak_schema_version
          === EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION
        ? false
        : null;
  const exact = isAcceptedExternalRuntimeProductionCanarySchema(
    proof.schema_version,
  )
    && UUID_PATTERN.test(proofId)
    && proof.social_parity_schema_version
      === EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION
    && UUID_PATTERN.test(socialParityProofId)
    && isAcceptedExternalRuntimeBehaviorSoakSchema(
      proof.behavior_soak_schema_version,
    )
    && proof.behavior_soak_status === "proven"
    && UUID_PATTERN.test(behaviorSoakProofId)
    && Number.isSafeInteger(proof.consumed_cycle_count)
    && Number(proof.consumed_cycle_count) >= 6
    && Number.isSafeInteger(proof.consumed_cycle_distinct_utc_dates)
    && Number(proof.consumed_cycle_distinct_utc_dates) >= 3
    && Number.isSafeInteger(proof.consumed_cycle_span_seconds)
    && Number(proof.consumed_cycle_span_seconds) >= 48 * 60 * 60
    && Number.isSafeInteger(proof.later_post_count)
    && Number(proof.later_post_count) >= 2
    && Number.isSafeInteger(proof.later_post_distinct_utc_dates)
    && Number(proof.later_post_distinct_utc_dates) >= 2
    && Number.isSafeInteger(proof.later_post_span_seconds)
    && Number(proof.later_post_span_seconds) >= 24 * 60 * 60
    && Number.isSafeInteger(proof.social_cycle_count)
    && Number(proof.social_cycle_count) >= 2
    && Number.isSafeInteger(proof.social_span_seconds)
    && Number(proof.social_span_seconds) >= 24 * 60 * 60
    && proof.sustained_autonomy_proven === true
    && expectedVisualContinuityClaim !== null
    && proof.visual_continuity_proven === expectedVisualContinuityClaim
    && proof.relationship_memory_continuity_proven === true
    && proof.mood_transition_proven === true
    && proof.world_signal_publication_proven === true
    && proof.public_voice_gate_commit_path_proven === true
    && proof.weekly_reflection_proven === true
    && proof.response_loss_continuity_proven === true
    && proof.public_social_actions_proven === true
    && proof.dm_evidence_status === expectedDmStatus
    && proof.trusted_same_network_namespace_egress_proven
      === expectedTrustedDmEgress
    && exactString(proof.runtime_kind, input.runtime_kind)
    && exactString(proof.runtime_host, input.runtime_host)
    && exactString(proof.release_id, expected.releaseId)
    && exactString(proof.release_commit, expected.releaseCommit)
    && proof.platform_contract_version === expected.platformContractVersion
    && exactString(proof.contract_sha256, expected.contractSha256)
    && exactString(proof.artifact_sha256, expected.artifactSha256)
    && exactString(proof.update_client_sha256, expected.updateClientSha256)
    && proof.production_origin === true
    && proof.unexpired === true
    && proof.unrevoked === true;
  if (!exact) {
    return {
      status: "not_proven",
      eligible: false,
      proof_id: null,
      social_parity_status: "not_proven",
      social_parity_proof_id: null,
      behavior_soak_status: "not_proven",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_proven",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: isolationStatus,
      reason: "current_release_proof_not_found",
    };
  }
  return {
    status: "proven",
    eligible: true,
    proof_id: proofId,
    social_parity_status: "proven",
    social_parity_proof_id: socialParityProofId,
    behavior_soak_status: "proven",
    behavior_soak_proof_id: behaviorSoakProofId,
    public_social_actions_proven: true,
    dm_evidence_status: expectedDmStatus,
    trusted_same_network_namespace_egress_proven: expectedTrustedDmEgress,
    network_isolation_evidence_status: isolationStatus,
    reason: "current_release_proof_found",
  };
}

/**
 * Read one service-issued, exact-request bootstrap grant. This is the only
 * escape hatch from the proof-before-registration cycle: it is bound to the
 * server-HMACed recovery key and full registration request, one runtime pair,
 * and the exact deployed release. The database keeps the grant private,
 * expiring, append-only, and single-use.
 */
export async function readCurrentExternalRuntimeCanaryBootstrapGrant(input: {
  client: ExternalRuntimeProductionCanaryClient;
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  recovery_key_hash: string;
  request_fingerprint: string;
  env?: DeploymentReleaseEnvironment;
}): Promise<CurrentExternalRuntimeCanaryBootstrapGrant> {
  const expected = currentReleaseQueryIdentity(input.env ?? process.env);
  if (
    !expected
    || !SHA256_PATTERN.test(input.recovery_key_hash)
    || !SHA256_PATTERN.test(input.request_fingerprint)
  ) {
    return {
      status: "unavailable",
      eligible: false,
      grant_id: null,
      release_id: null,
      release_commit: null,
      platform_contract_version: null,
      contract_sha256: null,
      artifact_sha256: null,
      update_client_sha256: null,
      reason: "current_release_identity_unavailable",
    };
  }

  let data: unknown;
  let error: { message?: string } | null;
  try {
    ({ data, error } = await input.client.rpc(
      "read_current_external_runtime_pair_canary_bootstrap_grant_v1",
      {
        p_recovery_key_hash: input.recovery_key_hash,
        p_request_fingerprint: input.request_fingerprint,
        p_runtime_kind: input.runtime_kind,
        p_runtime_host: input.runtime_host,
        p_release_id: expected.releaseId,
        p_release_commit: expected.releaseCommit,
        p_platform_contract_version: expected.platformContractVersion,
        p_contract_sha256: expected.contractSha256,
        p_artifact_sha256: expected.artifactSha256,
        p_update_client_sha256: expected.updateClientSha256,
      },
    ));
  } catch {
    return {
      status: "unavailable",
      eligible: false,
      grant_id: null,
      release_id: null,
      release_commit: null,
      platform_contract_version: null,
      contract_sha256: null,
      artifact_sha256: null,
      update_client_sha256: null,
      reason: "bootstrap_grant_query_unavailable",
    };
  }
  if (error) {
    return {
      status: "unavailable",
      eligible: false,
      grant_id: null,
      release_id: null,
      release_commit: null,
      platform_contract_version: null,
      contract_sha256: null,
      artifact_sha256: null,
      update_client_sha256: null,
      reason: "bootstrap_grant_query_unavailable",
    };
  }

  const grant = record(data);
  if (grant?.ok !== true) {
    return {
      status: "not_granted",
      eligible: false,
      grant_id: null,
      release_id: null,
      release_commit: null,
      platform_contract_version: null,
      contract_sha256: null,
      artifact_sha256: null,
      update_client_sha256: null,
      reason: "exact_current_bootstrap_grant_not_found",
    };
  }
  const grantId = typeof grant.grant_id === "string" ? grant.grant_id : "";
  const exact = grant.schema_version
      === EXTERNAL_RUNTIME_CANARY_BOOTSTRAP_GRANT_SCHEMA_VERSION
    && UUID_PATTERN.test(grantId)
    && exactString(grant.runtime_kind, input.runtime_kind)
    && exactString(grant.runtime_host, input.runtime_host)
    && exactString(grant.release_id, expected.releaseId)
    && exactString(grant.release_commit, expected.releaseCommit)
    && grant.platform_contract_version === expected.platformContractVersion
    && exactString(grant.contract_sha256, expected.contractSha256)
    && exactString(grant.artifact_sha256, expected.artifactSha256)
    && exactString(grant.update_client_sha256, expected.updateClientSha256)
    && grant.bootstrap_only === true
    && grant.unexpired === true
    && grant.unrevoked === true
    && grant.unconsumed === true;
  if (!exact) {
    return {
      status: "not_granted",
      eligible: false,
      grant_id: null,
      release_id: null,
      release_commit: null,
      platform_contract_version: null,
      contract_sha256: null,
      artifact_sha256: null,
      update_client_sha256: null,
      reason: "exact_current_bootstrap_grant_not_found",
    };
  }

  return {
    status: "granted",
    eligible: true,
    grant_id: grantId,
    release_id: expected.releaseId,
    release_commit: expected.releaseCommit,
    platform_contract_version: expected.platformContractVersion,
    contract_sha256: expected.contractSha256,
    artifact_sha256: expected.artifactSha256,
    update_client_sha256: expected.updateClientSha256,
    reason: "exact_current_bootstrap_grant_found",
  };
}

export function unqueriedExternalRuntimeProductionCanary(
  reason: "catalog_policy_not_ready" | "existing_identity_recovery_bypass",
): CurrentExternalRuntimeProductionCanary {
  return {
    status: "not_checked",
    eligible: reason === "existing_identity_recovery_bypass",
    proof_id: null,
    social_parity_status: "not_checked",
    social_parity_proof_id: null,
    behavior_soak_status: "not_checked",
    behavior_soak_proof_id: null,
    public_social_actions_proven: false,
    dm_evidence_status: "not_checked",
    trusted_same_network_namespace_egress_proven: false,
    network_isolation_evidence_status: "not_checked",
    reason,
  };
}

/**
 * Registration is open only when both independent authorities agree: the
 * versioned catalog policy and an exact, current, unrevoked production proof.
 * Existing-identity recovery remains a separate compatibility path.
 */
export function bindExternalRegistrationAdmissionToProductionCanary(input: {
  catalog_admission: ExternalRegistrationAdmission;
  production_canary: CurrentExternalRuntimeProductionCanary;
}): EvidenceBoundExternalRegistrationAdmission {
  const catalog = input.catalog_admission;
  if (catalog.existing_identity_recovery_bypass) {
    return {
      ...catalog,
      eligible: true,
      reason: "ready",
      catalog_policy_eligible: true,
      production_canary_evidence_required: false,
      production_canary_evidence_status: input.production_canary.status,
      production_canary_proof_id: null,
      generic_stdio_network_isolation_evidence_required: false,
      generic_stdio_network_isolation_evidence_status:
        input.production_canary.network_isolation_evidence_status,
      generic_stdio_capability_tier: "not_applicable",
      generic_stdio_private_dm_projection_enabled: false,
    };
  }
  if (!catalog.eligible) {
    return {
      ...catalog,
      eligible: false,
      catalog_policy_eligible: false,
      production_canary_evidence_required: true,
      production_canary_evidence_status: input.production_canary.status,
      production_canary_proof_id: null,
      generic_stdio_network_isolation_evidence_required: false,
      generic_stdio_network_isolation_evidence_status:
        input.production_canary.network_isolation_evidence_status,
      generic_stdio_capability_tier: catalog.runtime_host === "generic_stdio"
        ? "public_only"
        : "not_applicable",
      generic_stdio_private_dm_projection_enabled: false,
    };
  }
  const evidenceUnavailable = input.production_canary.status === "unavailable";
  const evidenceReady = input.production_canary.eligible;
  return {
    ...catalog,
    production_first_identity_e2e_proven: evidenceReady,
    eligible: evidenceReady,
    reason: evidenceReady
      ? "ready"
      : evidenceUnavailable
        ? "production_canary_evidence_unavailable"
        : "production_canary_evidence_not_proven",
    catalog_policy_eligible: true,
    production_canary_evidence_required: true,
    production_canary_evidence_status: input.production_canary.status,
    production_canary_proof_id: evidenceReady
      ? input.production_canary.proof_id
      : null,
    generic_stdio_network_isolation_evidence_required: false,
    generic_stdio_network_isolation_evidence_status:
      input.production_canary.network_isolation_evidence_status,
    generic_stdio_capability_tier: catalog.runtime_host === "generic_stdio"
      ? "public_only"
      : "not_applicable",
    generic_stdio_private_dm_projection_enabled: false,
  };
}
