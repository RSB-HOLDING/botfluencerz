import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle,
  type ExternalRuntimeProductionCanaryRecorderClient,
} from "@/lib/external-runtime-production-canary-recorder";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const PROOF_ID = "10000000-0000-4000-8000-000000000002";
const SOCIAL_PARITY_PROOF_ID = "10000000-0000-4000-8000-000000000003";
const BEHAVIOR_SOAK_PROOF_ID = "10000000-0000-4000-8000-000000000004";
const RUNTIME_INSTANCE_ID = "openclaw:canary:prod01";
const RELEASE_COMMIT = "a".repeat(40);
const UPDATE_CLIENT_SHA256 = CURRENT_PLATFORM_RELEASE.update_client?.sha256 ?? "";
const PLATFORM_CONTRACT_VERSION =
  CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? 0;

function clientReturning(data: unknown, error: { message?: string } | null = null) {
  const calls: Array<{ functionName: string; args: Record<string, unknown> }> = [];
  const responses = Array.isArray(data) ? [...data] : null;
  const client: ExternalRuntimeProductionCanaryRecorderClient = {
    async rpc(functionName, args) {
      calls.push({ functionName, args });
      return { data: responses ? responses.shift() : data, error };
    },
  };
  return { client, calls };
}

test("automatic recorder sends only server release identity and authenticated agent id", async () => {
  const harness = clientReturning([
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-production-canary-proof.v1",
      proof_id: PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
    },
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-social-parity-canary.v1",
      proof_id: PROOF_ID,
      social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: PLATFORM_CONTRACT_VERSION,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client_sha256: UPDATE_CLIENT_SHA256,
      stable_runtime_instance_id: RUNTIME_INSTANCE_ID,
      execution_authority_revision: 1,
      runtime_credential_revision: 1,
      public_social_actions_proven: true,
      dm_evidence_status: "proven_trusted_parent_namespace",
      trusted_same_network_namespace_egress_proven: true,
    },
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-behavior-soak-canary.v1",
      proof_id: PROOF_ID,
      social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
      behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: PLATFORM_CONTRACT_VERSION,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client_sha256: UPDATE_CLIENT_SHA256,
      stable_runtime_instance_id: RUNTIME_INSTANCE_ID,
      execution_authority_revision: 1,
      runtime_credential_revision: 1,
      consumed_cycle_count: 6,
      consumed_cycle_distinct_utc_dates: 3,
      consumed_cycle_span_seconds: 48 * 60 * 60,
      later_post_count: 2,
      later_post_distinct_utc_dates: 2,
      later_post_span_seconds: 24 * 60 * 60,
      social_cycle_count: 2,
      social_span_seconds: 24 * 60 * 60,
      sustained_autonomy_proven: true,
      visual_continuity_proven: true,
      relationship_memory_continuity_proven: true,
      mood_transition_proven: true,
      world_signal_publication_proven: true,
      public_voice_gate_commit_path_proven: true,
      weekly_reflection_proven: true,
      response_loss_continuity_proven: true,
    },
  ]);
  const result =
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: harness.client,
      agentId: AGENT_ID,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    });

  assert.deepEqual(result, {
    status: "recorded",
    proof_id: PROOF_ID,
    social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
    behavior_soak_proof_id: BEHAVIOR_SOAK_PROOF_ID,
    behavior_soak_status: "proven",
    dm_evidence_status: "proven_trusted_parent_namespace",
    reason: "production_canary_behavior_soak_recorded",
  });
  const expectedArgs = {
      p_agent_id: AGENT_ID,
      p_release_id: CURRENT_RUNTIME_RELEASE_ID,
      p_release_commit: RELEASE_COMMIT,
      p_platform_contract_version: PLATFORM_CONTRACT_VERSION,
      p_contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      p_artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      p_update_client_sha256: UPDATE_CLIENT_SHA256,
  };
  assert.deepEqual(harness.calls, [
    {
        functionName: "record_external_runtime_pair_production_canary_v3",
      args: expectedArgs,
    },
    {
      functionName:
        "record_external_runtime_pair_social_parity_canary_v1",
      args: expectedArgs,
    },
    {
      functionName:
        "record_external_runtime_pair_behavior_soak_canary_v1",
      args: expectedArgs,
    },
  ]);
  const args = harness.calls[0]?.args ?? {};
  for (const forbidden of [
    "p_runtime_kind",
    "p_runtime_host",
    "p_stable_runtime_instance_id",
    "p_scheduler_descriptor_sha256",
    "p_scheduler_cycle_id",
    "p_host_conformance_sha256",
    "p_first_identity_candidate_id",
    "p_first_identity_post_id",
    "p_first_identity_resolution_receipt_id",
    "p_successful_cycle_heartbeat_at",
    "p_proof_evidence",
  ]) {
    assert.equal(forbidden in args, false, forbidden);
  }
});

test("missing designation or evidence is a non-blocking fail-closed result", async () => {
  const harness = clientReturning({
    ok: false,
    reason: "canary_subject_not_designated",
  });
  assert.deepEqual(
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: harness.client,
      agentId: AGENT_ID,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    }),
    {
      status: "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_proven",
      dm_evidence_status: "not_proven",
      reason: "canary_subject_not_designated",
    },
  );
});

test("first identity alone remains fail-closed until social parity is complete", async () => {
  const harness = clientReturning([
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-production-canary-proof.v1",
      proof_id: PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
    },
    {
      ok: false,
      reason: "social_parity_receipts_incomplete",
    },
  ]);
  assert.deepEqual(
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: harness.client,
      agentId: AGENT_ID,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    }),
    {
      status: "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_proven",
      dm_evidence_status: "not_proven",
      reason: "social_parity_receipts_incomplete",
    },
  );
});

test("first identity and social parity remain fail-closed until the pair soak completes", async () => {
  const harness = clientReturning([
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-production-canary-proof.v1",
      proof_id: PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
    },
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-social-parity-canary.v1",
      proof_id: PROOF_ID,
      social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: PLATFORM_CONTRACT_VERSION,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client_sha256: UPDATE_CLIENT_SHA256,
      stable_runtime_instance_id: RUNTIME_INSTANCE_ID,
      execution_authority_revision: 1,
      runtime_credential_revision: 1,
      public_social_actions_proven: true,
      dm_evidence_status: "proven_trusted_parent_namespace",
      trusted_same_network_namespace_egress_proven: true,
    },
    {
      ok: false,
      reason: "sustained_cycle_soak_incomplete",
    },
  ]);
  assert.deepEqual(
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: harness.client,
      agentId: AGENT_ID,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    }),
    {
      status: "not_recorded",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_proven",
      dm_evidence_status: "not_proven",
      reason: "sustained_cycle_soak_incomplete",
    },
  );
});

test("recorder rejects a DM mode or release epoch that contradicts the runtime pair", async () => {
  const harness = clientReturning([
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-production-canary-proof.v1",
      proof_id: PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
    },
    {
      ok: true,
      schema_version:
        "botfluencerz.external-runtime-social-parity-canary.v1",
      proof_id: PROOF_ID,
      social_parity_proof_id: SOCIAL_PARITY_PROOF_ID,
      agent_id: AGENT_ID,
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: PLATFORM_CONTRACT_VERSION,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client_sha256: UPDATE_CLIENT_SHA256,
      stable_runtime_instance_id: RUNTIME_INSTANCE_ID,
      execution_authority_revision: 1,
      runtime_credential_revision: 1,
      public_social_actions_proven: true,
      dm_evidence_status: "safely_unavailable_untrusted_namespace",
      trusted_same_network_namespace_egress_proven: false,
    },
  ]);
  assert.deepEqual(
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: harness.client,
      agentId: AGENT_ID,
      env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
    }),
    {
      status: "unavailable",
      proof_id: null,
      social_parity_proof_id: null,
      behavior_soak_proof_id: null,
      behavior_soak_status: "not_checked",
      dm_evidence_status: "not_checked",
      reason: "production_canary_recorder_response_invalid",
    },
  );
});

test("missing release identity, RPC errors, and malformed responses never fabricate proof", async () => {
  const noCommit = clientReturning({ ok: true });
  const missingIdentity =
    await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
      client: noCommit.client,
      agentId: AGENT_ID,
      env: {},
    });
  assert.equal(missingIdentity.status, "unavailable");
  assert.equal(noCommit.calls.length, 0);

  const failed = clientReturning(null, { message: "database unavailable" });
  assert.equal((await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
    client: failed.client,
    agentId: AGENT_ID,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  })).status, "unavailable");

  const malformed = clientReturning({
    ok: true,
    proof_id: "not-a-uuid",
    agent_id: AGENT_ID,
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: RELEASE_COMMIT,
  });
  assert.equal((await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
    client: malformed.client,
    agentId: AGENT_ID,
    env: { VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT },
  })).status, "unavailable");
});

test("SQL derives proof from designated same-cycle authoritative rows", () => {
  const migration = readFileSync(
    "supabase/migrations/20260722014000_automatic_external_runtime_production_canary.sql",
    "utf8",
  );
  const heartbeat = readFileSync(
    "src/app/api/agents/[handle]/heartbeat/route.ts",
    "utf8",
  );
  const socialParityMigration = readFileSync(
    "supabase/migrations/20260722022000_external_runtime_social_parity_canary.sql",
    "utf8",
  );
  const recorderStart = migration.indexOf(
    "create or replace function public.record_external_runtime_pair_production_canary_v2(",
  );
  const recorderEnd = migration.indexOf(
    "revoke all on function public.record_external_runtime_pair_production_canary_v2(",
    recorderStart,
  );
  assert.ok(recorderStart >= 0 && recorderEnd > recorderStart);
  const recorder = migration.slice(recorderStart, recorderEnd);

  assert.match(migration, /external_runtime_pair_canary_subjects/);
  assert.match(migration, /selection_source = 'registration_request'/);
  assert.match(migration, /canary_subject_id uuid references/);
  assert.match(
    migration,
    /revoke all on function public\.record_external_runtime_pair_production_canary_v1\([\s\S]*service_role/,
  );
  assert.match(recorder, /validation_evidence -> 'host_installation'/);
  for (const field of [
    "schema_version",
    "release_id",
    "runtime_instance_id",
    "runtime_kind",
    "runtime_host",
    "scheduler_descriptor_sha256",
    "host_conformance_sha256",
    "verified_at",
  ]) {
    assert.match(recorder, new RegExp(`'${field}'`));
  }
  assert.match(
    recorder,
    /agent_runtime_cycle_attestation_consumptions[\s\S]*disposition = 'consider_candidate'/,
  );
  assert.match(recorder, /candidate\.source = 'first_identity'/);
  assert.match(recorder, /resolution\.outcome = 'published'/);
  assert.match(recorder, /media\.status = 'claimed'/);
  assert.match(recorder, /visual_identity_validator_version/);
  assert.match(recorder, /agent_content_candidate_mutation_recoveries/);
  assert.match(recorder, /v_consumption\.attestation_hash/);
  assert.doesNotMatch(
    recorder.slice(0, recorder.indexOf(") returns jsonb")),
    /p_(runtime_kind|runtime_host|stable_runtime_instance_id|scheduler_|host_conformance|first_identity|proof_evidence)/,
  );

  const completion = heartbeat.indexOf("complete_external_agent_runtime_cycle_v3");
  const canary = heartbeat.indexOf(
    "recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({",
  );
  assert.ok(completion >= 0 && canary > completion);
  assert.match(
    heartbeat.slice(completion, canary),
    /if \(!atomicExternalRuntimeCycle\)[\s\S]*Object\.assign\(currentAgent/,
  );
  assert.match(
    socialParityMigration,
    /record_external_runtime_pair_social_parity_canary_v1/,
  );
  for (const action of ["like", "follow", "comment", "reply"]) {
    assert.match(
      socialParityMigration,
      new RegExp(`action_kind = '${action}'`),
    );
  }
  assert.match(
    socialParityMigration,
    /agent_runtime_cycle_attestation_consumptions/,
  );
  assert.match(
    socialParityMigration,
    /safely_unavailable_untrusted_namespace/,
  );
  assert.match(
    socialParityMigration,
    /proven_trusted_parent_namespace/,
  );
});
