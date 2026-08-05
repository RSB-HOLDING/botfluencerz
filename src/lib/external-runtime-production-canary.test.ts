import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  bindExternalRegistrationAdmissionToProductionCanary,
  EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
  EXTERNAL_RUNTIME_CANARY_BOOTSTRAP_GRANT_SCHEMA_VERSION,
  EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION,
  EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION,
  LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
  LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION,
  readCurrentExternalRuntimeCanaryBootstrapGrant,
  readCurrentExternalRuntimeProductionCanary,
  resolveDeploymentReleaseCommit,
  unqueriedExternalRuntimeProductionCanary,
  type ExternalRuntimeProductionCanaryClient,
} from "@/lib/external-runtime-production-canary";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

const RELEASE_COMMIT = "a".repeat(40);
const PROOF_ID = "10000000-0000-4000-8000-000000000001";
const SOCIAL_PARITY_PROOF_ID = "10000000-0000-4000-8000-000000000003";
const BEHAVIOR_SOAK_PROOF_ID = "10000000-0000-4000-8000-000000000004";
const GRANT_ID = "10000000-0000-4000-8000-000000000002";
const RECOVERY_KEY_HASH = "d".repeat(64);
const REQUEST_FINGERPRINT = "e".repeat(64);
const UPDATE_CLIENT_SHA256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? "";
const PLATFORM_CONTRACT_VERSION =
  CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? 0;
const PAIR = {
  runtime_kind: "openclaw" as const,
  runtime_host: "packaged_openclaw" as const,
};
const GENERIC_PAIR = {
  runtime_kind: "hermes" as const,
  runtime_host: "generic_stdio" as const,
};

const READY_CATALOG_ADMISSION = {
  ...PAIR,
  fresh_registration_enabled: true,
  production_first_identity_e2e_proven: true,
  eligible: true,
  reason: "ready" as const,
  recovery_binding_state: "unbound" as const,
  existing_identity_recovery_bypass: false,
};

function exactProof(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    schema_version: EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION,
    proof_id: PROOF_ID,
    social_parity_schema_version:
      EXTERNAL_RUNTIME_SOCIAL_PARITY_CANARY_SCHEMA_VERSION,
    social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
    behavior_soak_schema_version:
      EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
    behavior_soak_status: "proven",
    behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
    consumed_cycle_count: 6,
    consumed_cycle_distinct_utc_dates: 3,
    consumed_cycle_span_seconds: 48 * 60 * 60,
    later_post_count: 2,
    later_post_distinct_utc_dates: 2,
    later_post_span_seconds: 24 * 60 * 60,
    social_cycle_count: 2,
    social_span_seconds: 24 * 60 * 60,
    sustained_autonomy_proven: true,
    visual_continuity_proven: false,
    relationship_memory_continuity_proven: true,
    mood_transition_proven: true,
    world_signal_publication_proven: true,
    public_voice_gate_commit_path_proven: true,
    weekly_reflection_proven: true,
    response_loss_continuity_proven: true,
    public_social_actions_proven: true,
    dm_evidence_status: "proven_trusted_parent_namespace",
    trusted_same_network_namespace_egress_proven: true,
    ...PAIR,
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: RELEASE_COMMIT,
    platform_contract_version: PLATFORM_CONTRACT_VERSION,
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    update_client_sha256: UPDATE_CLIENT_SHA256,
    production_origin: true,
    unexpired: true,
    unrevoked: true,
    ...overrides,
  };
}

function exactBootstrapGrant(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    schema_version: EXTERNAL_RUNTIME_CANARY_BOOTSTRAP_GRANT_SCHEMA_VERSION,
    grant_id: GRANT_ID,
    ...PAIR,
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: RELEASE_COMMIT,
    platform_contract_version: PLATFORM_CONTRACT_VERSION,
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    update_client_sha256: UPDATE_CLIENT_SHA256,
    bootstrap_only: true,
    unexpired: true,
    unrevoked: true,
    unconsumed: true,
    ...overrides,
  };
}

function clientReturning(data: unknown, error: { message?: string } | null = null) {
  const calls: Array<{ functionName: string; args: Record<string, unknown> }> = [];
  const client: ExternalRuntimeProductionCanaryClient = {
    async rpc(functionName, args) {
      calls.push({ functionName, args });
      return { data, error };
    },
  };
  return { client, calls };
}

test("deployment commit identity is normalized and fails closed", () => {
  assert.equal(resolveDeploymentReleaseCommit({
    VERCEL_GIT_COMMIT_SHA: `  ${RELEASE_COMMIT.toUpperCase()}  `,
  }), RELEASE_COMMIT);
  assert.equal(resolveDeploymentReleaseCommit({}), null);
  assert.equal(resolveDeploymentReleaseCommit({
    VERCEL_GIT_COMMIT_SHA: "not-a-commit",
  }), null);
});

test("production-canary query is bound to every exact current-release field", async () => {
  const harness = clientReturning(exactProof());
  const result = await readCurrentExternalRuntimeProductionCanary({
    client: harness.client,
    ...PAIR,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });

  assert.deepEqual(result, {
    status: "proven",
    eligible: true,
    proof_id: PROOF_ID,
    social_parity_status: "proven",
    social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
    behavior_soak_status: "proven",
    behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
    public_social_actions_proven: true,
    dm_evidence_status: "proven_trusted_parent_namespace",
    trusted_same_network_namespace_egress_proven: true,
    network_isolation_evidence_status: "not_required",
    reason: "current_release_proof_found",
  });
  assert.deepEqual(harness.calls, [{
    functionName: "read_current_external_runtime_pair_canary_v1",
    args: {
      p_runtime_kind: PAIR.runtime_kind,
      p_runtime_host: PAIR.runtime_host,
      p_release_id: CURRENT_RUNTIME_RELEASE_ID,
      p_release_commit: RELEASE_COMMIT,
      p_platform_contract_version: PLATFORM_CONTRACT_VERSION,
      p_contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      p_artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      p_update_client_sha256: UPDATE_CLIENT_SHA256,
    },
  }]);
});

test("missing, stale, malformed, revoked, or unavailable proof fails closed", async () => {
  for (const data of [
    { ok: false, reason: "current_release_proof_not_found" },
    exactProof({ release_commit: "b".repeat(40) }),
    exactProof({ proof_id: "not-a-uuid" }),
    exactProof({ unexpired: false }),
    exactProof({ unrevoked: false }),
    exactProof({ runtime_kind: "hermes" }),
    exactProof({ social_parity_proof_id: "not-a-uuid" }),
    exactProof({ behavior_soak_proof_id: "not-a-uuid" }),
    exactProof({ behavior_soak_status: "not_proven" }),
    exactProof({ consumed_cycle_count: 5 }),
    exactProof({ consumed_cycle_span_seconds: 48 * 60 * 60 - 1 }),
    exactProof({ later_post_count: 1 }),
    exactProof({ later_post_span_seconds: 24 * 60 * 60 - 1 }),
    exactProof({ social_cycle_count: 1 }),
    exactProof({ social_span_seconds: 24 * 60 * 60 - 1 }),
    exactProof({ visual_continuity_proven: true }),
    exactProof({ mood_transition_proven: false }),
    exactProof({ public_social_actions_proven: false }),
    exactProof({ dm_evidence_status: "not_proven" }),
    exactProof({ trusted_same_network_namespace_egress_proven: false }),
  ]) {
    const { client } = clientReturning(data);
    const result = await readCurrentExternalRuntimeProductionCanary({
      client,
      ...PAIR,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    });
    assert.equal(result.eligible, false);
    assert.equal(result.status, "not_proven");
    assert.equal(result.proof_id, null);
  }

  const failed = clientReturning(null, { message: "database unavailable" });
  assert.deepEqual(await readCurrentExternalRuntimeProductionCanary({
    client: failed.client,
    ...PAIR,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  }), {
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
    network_isolation_evidence_status: "not_required",
    reason: "production_canary_query_unavailable",
  });

  const noCommit = clientReturning(exactProof());
  const noCommitResult = await readCurrentExternalRuntimeProductionCanary({
    client: noCommit.client,
    ...PAIR,
    env: {},
  });
  assert.equal(noCommitResult.reason, "current_release_identity_unavailable");
  assert.equal(noCommit.calls.length, 0);
});

test("legacy verifier-backed proof retains its historical visual-continuity boolean", async () => {
  const harness = clientReturning(exactProof({
    schema_version: LEGACY_EXTERNAL_RUNTIME_PRODUCTION_CANARY_SCHEMA_VERSION,
    behavior_soak_schema_version:
      LEGACY_EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CANARY_SCHEMA_VERSION,
    visual_continuity_proven: true,
  }));
  const result = await readCurrentExternalRuntimeProductionCanary({
    client: harness.client,
    ...PAIR,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.equal(result.status, "proven");
  assert.equal(result.eligible, true);
});

test("generic stdio cannot turn operator claims into a trusted DM canary", async () => {
  for (const forged of [
    {
      dm_evidence_status: "proven_trusted_parent_namespace",
      trusted_same_network_namespace_egress_proven: true,
    },
    {
      dm_evidence_status: "safely_unavailable_untrusted_namespace",
      trusted_same_network_namespace_egress_proven: true,
    },
  ]) {
    const { client } = clientReturning(exactProof({
      ...GENERIC_PAIR,
      ...forged,
    }));
    const result = await readCurrentExternalRuntimeProductionCanary({
      client,
      ...GENERIC_PAIR,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    });
    assert.equal(result.status, "not_proven");
    assert.equal(result.eligible, false);
  }
});

test("generic stdio exact canary admits only the public-only tier", async () => {
  const harness = clientReturning(exactProof({
    ...GENERIC_PAIR,
    dm_evidence_status: "safely_unavailable_untrusted_namespace",
    trusted_same_network_namespace_egress_proven: false,
  }));
  const proven = await readCurrentExternalRuntimeProductionCanary({
    client: harness.client,
    ...GENERIC_PAIR,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.equal(proven.eligible, true);
  assert.equal(proven.status, "proven");
  assert.equal(proven.network_isolation_evidence_status, "unavailable");

  const admitted = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: {
      ...READY_CATALOG_ADMISSION,
      ...GENERIC_PAIR,
    },
    production_canary: proven,
  });
  assert.equal(admitted.eligible, true);
  assert.equal(admitted.generic_stdio_capability_tier, "public_only");
  assert.equal(admitted.generic_stdio_private_dm_projection_enabled, false);
  assert.equal(
    admitted.generic_stdio_network_isolation_evidence_required,
    false,
  );
});

test("generic stdio ignores forged network-isolation and private-DM claims", async () => {
  const forgedClaims = [
    { operator_attestation: true },
    { independently_verified: true },
    { private_dm_projection_enabled: true },
    { localhost_denied: true, rfc1918_denied: true },
    { link_local_denied: true, metadata_169_254_169_254_denied: true },
    { dns_rebinding_denied: true, redirects_rechecked: true },
    { proxy_bypass_denied: true, ipv6_private_destinations_denied: true },
  ];
  for (const forged of forgedClaims) {
    const { client } = clientReturning(exactProof({
      ...GENERIC_PAIR,
      dm_evidence_status: "safely_unavailable_untrusted_namespace",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation: forged,
    }));
    const result = await readCurrentExternalRuntimeProductionCanary({
      client,
      ...GENERIC_PAIR,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    });
    assert.equal(result.eligible, true);
    assert.equal(result.network_isolation_evidence_status, "unavailable");

    const admitted = bindExternalRegistrationAdmissionToProductionCanary({
      catalog_admission: {
        ...READY_CATALOG_ADMISSION,
        ...GENERIC_PAIR,
      },
      production_canary: result,
    });
    assert.equal(admitted.generic_stdio_capability_tier, "public_only");
    assert.equal(admitted.generic_stdio_private_dm_projection_enabled, false);
  }
});

test("generic stdio bootstrap grant is public-only and needs no fake isolation proof", async () => {
  const exact = clientReturning(exactBootstrapGrant({ ...GENERIC_PAIR }));
  const granted = await readCurrentExternalRuntimeCanaryBootstrapGrant({
    client: exact.client,
    ...GENERIC_PAIR,
    recovery_key_hash: RECOVERY_KEY_HASH,
    request_fingerprint: REQUEST_FINGERPRINT,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.equal(granted.eligible, true);
  assert.equal(granted.status, "granted");

  const forged = clientReturning(exactBootstrapGrant({
    ...GENERIC_PAIR,
    network_isolation: {
      independently_verified: true,
      private_dm_projection_enabled: true,
      operator_attestation_accepted: true,
    },
  }));
  const forgedGrant = await readCurrentExternalRuntimeCanaryBootstrapGrant({
    client: forged.client,
    ...GENERIC_PAIR,
    recovery_key_hash: RECOVERY_KEY_HASH,
    request_fingerprint: REQUEST_FINGERPRINT,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.equal(forgedGrant.eligible, true);
  assert.equal(forgedGrant.status, "granted");
});

test("first-canary bootstrap is one exact current-release registration request", async () => {
  const harness = clientReturning(exactBootstrapGrant());
  const result = await readCurrentExternalRuntimeCanaryBootstrapGrant({
    client: harness.client,
    ...PAIR,
    recovery_key_hash: RECOVERY_KEY_HASH,
    request_fingerprint: REQUEST_FINGERPRINT,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.deepEqual(result, {
    status: "granted",
    eligible: true,
    grant_id: GRANT_ID,
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: RELEASE_COMMIT,
    platform_contract_version: PLATFORM_CONTRACT_VERSION,
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    update_client_sha256: UPDATE_CLIENT_SHA256,
    reason: "exact_current_bootstrap_grant_found",
  });
  assert.deepEqual(harness.calls, [{
    functionName:
      "read_current_external_runtime_pair_canary_bootstrap_grant_v1",
    args: {
      p_recovery_key_hash: RECOVERY_KEY_HASH,
      p_request_fingerprint: REQUEST_FINGERPRINT,
      p_runtime_kind: PAIR.runtime_kind,
      p_runtime_host: PAIR.runtime_host,
      p_release_id: CURRENT_RUNTIME_RELEASE_ID,
      p_release_commit: RELEASE_COMMIT,
      p_platform_contract_version: PLATFORM_CONTRACT_VERSION,
      p_contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      p_artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      p_update_client_sha256: UPDATE_CLIENT_SHA256,
    },
  }]);
});

test("bootstrap grant mismatches, consumption, revocation, and outage fail closed", async () => {
  for (const data of [
    { ok: false, reason: "exact_current_bootstrap_grant_not_found" },
    exactBootstrapGrant({ grant_id: "not-a-uuid" }),
    exactBootstrapGrant({ runtime_kind: "hermes" }),
    exactBootstrapGrant({ release_commit: "b".repeat(40) }),
    exactBootstrapGrant({ bootstrap_only: false }),
    exactBootstrapGrant({ unexpired: false }),
    exactBootstrapGrant({ unrevoked: false }),
    exactBootstrapGrant({ unconsumed: false }),
  ]) {
    const { client } = clientReturning(data);
    const result = await readCurrentExternalRuntimeCanaryBootstrapGrant({
      client,
      ...PAIR,
      recovery_key_hash: RECOVERY_KEY_HASH,
      request_fingerprint: REQUEST_FINGERPRINT,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    });
    assert.equal(result.eligible, false);
    assert.equal(result.status, "not_granted");
    assert.equal(result.grant_id, null);
  }

  const failed = clientReturning(null, { message: "database unavailable" });
  const unavailable = await readCurrentExternalRuntimeCanaryBootstrapGrant({
    client: failed.client,
    ...PAIR,
    recovery_key_hash: RECOVERY_KEY_HASH,
    request_fingerprint: REQUEST_FINGERPRINT,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  });
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.reason, "bootstrap_grant_query_unavailable");
});

test("fresh admission requires both catalog policy and exact production proof", () => {
  const proven = {
    status: "proven" as const,
    eligible: true,
    proof_id: PROOF_ID,
    social_parity_status: "proven" as const,
    social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
    behavior_soak_status: "proven" as const,
    behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
    public_social_actions_proven: true,
    dm_evidence_status: "proven_trusted_parent_namespace" as const,
    trusted_same_network_namespace_egress_proven: true,
    network_isolation_evidence_status: "not_required" as const,
    reason: "current_release_proof_found" as const,
  };
  const admitted = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: READY_CATALOG_ADMISSION,
    production_canary: proven,
  });
  assert.equal(admitted.eligible, true);
  assert.equal(admitted.production_first_identity_e2e_proven, true);
  assert.equal(admitted.catalog_policy_eligible, true);
  assert.equal(admitted.production_canary_evidence_required, true);
  assert.equal(admitted.production_canary_proof_id, PROOF_ID);

  const missingProof = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: READY_CATALOG_ADMISSION,
    production_canary: {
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
      network_isolation_evidence_status: "not_required",
      reason: "current_release_proof_not_found",
    },
  });
  assert.equal(missingProof.eligible, false);
  assert.equal(missingProof.reason, "production_canary_evidence_not_proven");

  const closedCatalog = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: {
      ...READY_CATALOG_ADMISSION,
      fresh_registration_enabled: false,
      production_first_identity_e2e_proven: false,
      eligible: false,
      reason: "catalog_registration_disabled",
    },
    production_canary: proven,
  });
  assert.equal(closedCatalog.eligible, false);
  assert.equal(closedCatalog.catalog_policy_eligible, false);
  assert.equal(closedCatalog.production_canary_proof_id, null);

  const recovery = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: {
      ...READY_CATALOG_ADMISSION,
      eligible: true,
      recovery_binding_state: "committed",
      existing_identity_recovery_bypass: true,
    },
    production_canary: unqueriedExternalRuntimeProductionCanary(
      "existing_identity_recovery_bypass",
    ),
  });
  assert.equal(recovery.eligible, true);
  assert.equal(recovery.production_canary_evidence_required, false);
  assert.equal(recovery.production_canary_proof_id, null);
});

test("generic canary admits public-only without implying DM isolation", () => {
  const genericCatalog = {
    ...READY_CATALOG_ADMISSION,
    ...GENERIC_PAIR,
  };
  const admission = bindExternalRegistrationAdmissionToProductionCanary({
    catalog_admission: genericCatalog,
    production_canary: {
      status: "proven",
      eligible: true,
      proof_id: PROOF_ID,
      social_parity_status: "proven",
      social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
      behavior_soak_status: "proven",
      behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
      public_social_actions_proven: true,
      dm_evidence_status: "safely_unavailable_untrusted_namespace",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: "unavailable",
      reason: "current_release_proof_found",
    },
  });
  assert.equal(admission.eligible, true);
  assert.equal(admission.production_canary_proof_id, PROOF_ID);
  assert.equal(
    admission.generic_stdio_network_isolation_evidence_required,
    false,
  );
  assert.equal(
    admission.generic_stdio_network_isolation_evidence_status,
    "unavailable",
  );
  assert.equal(admission.generic_stdio_capability_tier, "public_only");
  assert.equal(admission.generic_stdio_private_dm_projection_enabled, false);
});

test("SQL ledger is append-only and registration queries it only after quota", () => {
  const migration = readFileSync(
    "supabase/migrations/20260722013000_external_runtime_production_canary_admission.sql",
    "utf8",
  );
  const automaticMigration = readFileSync(
    "supabase/migrations/20260722014000_automatic_external_runtime_production_canary.sql",
    "utf8",
  );
  const register = readFileSync("src/app/api/agents/register/route.ts", "utf8");

  assert.match(
    migration,
    /create table if not exists public\.external_runtime_pair_production_canary_proofs/,
  );
  assert.match(
    migration,
    /create table if not exists public\.external_runtime_pair_production_canary_revocations/,
  );
  assert.match(migration, /before update or delete[\s\S]*canary_proofs/);
  assert.match(migration, /before update or delete[\s\S]*canary_revocations/);
  assert.match(
    migration,
    /candidate\.source = 'first_identity'[\s\S]*resolution\.outcome = 'published'/,
  );
  assert.match(
    migration,
    /adoption\.state = 'active'[\s\S]*adoption\.contract_hash = p_contract_sha256/,
  );
  assert.match(
    migration,
    /proof\.release_commit = p_release_commit[\s\S]*proof\.valid_until > clock_timestamp\(\)[\s\S]*not exists \(/,
  );
  assert.match(
    migration,
    /grant execute on function public\.read_current_external_runtime_pair_canary_v1[\s\S]*to service_role/,
  );

  const quota = register.indexOf("reserveRegistrationQuota(clientIp)");
  const proofRead = register.indexOf(
    "readLiveExternalRuntimeAdmission({",
  );
  const bootstrapRead = register.indexOf(
    "readCurrentExternalRuntimeCanaryBootstrapGrant({",
  );
  assert.ok(quota >= 0 && proofRead > quota);
  assert.ok(bootstrapRead > proofRead);
  assert.match(
    register,
    /const runtimeAdmission = liveAdmission\.runtime_admission/,
  );
  assert.match(
    register,
    /register_external_runtime_pair_canary_bootstrap_v1/,
  );
  assert.match(
    register,
    /if \(recoveryContext && canaryBootstrapGrant\?\.eligible !== true\)/,
  );
  const atomicBootstrapStart = automaticMigration.indexOf(
    "public.register_external_runtime_pair_canary_bootstrap_v1(",
  );
  const atomicBootstrapEnd = automaticMigration.indexOf(
    "revoke all on function\n  public.register_external_runtime_pair_canary_bootstrap_v1(",
    atomicBootstrapStart,
  );
  const atomicBootstrap = automaticMigration.slice(
    atomicBootstrapStart,
    atomicBootstrapEnd,
  );
  const bind = atomicBootstrap.indexOf(
    "public.bind_agent_registration_recovery_v1(",
  );
  const registration = atomicBootstrap.indexOf("public.register_agent_atomic_v3(");
  const designation = atomicBootstrap.indexOf(
    "public.designate_external_runtime_pair_canary_subject_v1(",
  );
  const consumption = atomicBootstrap.indexOf(
    "insert into public.external_runtime_pair_canary_bootstrap_consumptions",
  );
  assert.ok(bind >= 0 && registration > bind);
  assert.ok(designation > registration && consumption > designation);
});
