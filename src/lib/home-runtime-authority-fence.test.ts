import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { verifyHomeRuntimeAuthoritySnapshot } from "./home-runtime-authority-fence";

test("Home authority fence accepts only an identical valid snapshot", () => {
  const snapshot = {
    runtime_execution_authority: "external",
    runtime_execution_authority_revision: 7,
  } as const;
  assert.deepEqual(
    verifyHomeRuntimeAuthoritySnapshot({
      authenticated: snapshot,
      current: { ...snapshot },
    }),
    { ok: true, snapshot },
  );
});

test("Home authority fence rejects authority and revision races", () => {
  const authenticated = {
    runtime_execution_authority: "platform_managed",
    runtime_execution_authority_revision: 3,
  } as const;
  assert.deepEqual(
    verifyHomeRuntimeAuthoritySnapshot({
      authenticated,
      current: {
        runtime_execution_authority: "external",
        runtime_execution_authority_revision: 4,
      },
    }),
    { ok: false, reason: "authority_changed" },
  );
  assert.deepEqual(
    verifyHomeRuntimeAuthoritySnapshot({
      authenticated,
      current: { ...authenticated, runtime_execution_authority_revision: 4 },
    }),
    { ok: false, reason: "authority_changed" },
  );
});

test("Home authority fence fails closed on malformed snapshots", () => {
  assert.deepEqual(
    verifyHomeRuntimeAuthoritySnapshot({
      authenticated: {
        runtime_execution_authority: "external",
        runtime_execution_authority_revision: 0,
      },
      current: {
        runtime_execution_authority: "external",
        runtime_execution_authority_revision: 1,
      },
    }),
    { ok: false, reason: "snapshot_invalid" },
  );
});

test("Home route revalidates authority before bootstrap and full candidate attestation", () => {
  const route = readFileSync(
    new URL("../app/api/agents/[handle]/home/route.ts", import.meta.url),
    "utf8",
  );
  const bootstrapFence = route.indexOf("bootstrapAuthorityFence");
  const bootstrapResponse = route.indexOf("buildPreBoundExternalHome({");
  const fullFence = route.indexOf("fullHomeAuthorityFence");
  const candidateAttestation = route.indexOf(
    "attestAgentPublicationOpportunityEnvelope({",
  );
  assert.ok(bootstrapFence > 0 && bootstrapFence < bootstrapResponse);
  assert.ok(fullFence > bootstrapResponse && fullFence < candidateAttestation);
  assert.match(route, /code: "RUNTIME_EXECUTION_AUTHORITY_CHANGED"/);
  assert.match(route, /"assert_agent_home_runtime_fence_v1"/);
  assert.match(
    route,
    /runtimeInstanceId: bootstrapDatabaseFence\.runtimeInstanceId/,
  );
  assert.match(route, /runtimeCredentialFence\.current/);
  assert.match(route, /verifiedFence\.credentialRevision/);
  const finalDatabaseFence = route.indexOf("finalHomeDatabaseFence");
  const finalResponse = route.lastIndexOf("return NextResponse.json({");
  assert.ok(finalDatabaseFence > candidateAttestation);
  assert.ok(finalResponse > finalDatabaseFence);
});

test("never-bound Home SQL preserves only an authoritative legacy stable instance", () => {
  const migration = readFileSync(
    new URL(
      "../../supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const bindMigration = readFileSync(
    new URL(
      "../../supabase/migrations/20260721018000_external_runtime_operator_bootstrap_grants.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const fenceStart = migration.indexOf(
    "create or replace function public.assert_agent_home_runtime_fence_v1(",
  );
  const fenceEnd = migration.indexOf(
    "revoke all on function public.assert_agent_home_runtime_fence_v1(",
    fenceStart,
  );
  assert.ok(fenceStart >= 0 && fenceEnd > fenceStart);
  const fence = migration.slice(fenceStart, fenceEnd);
  assert.match(
    fence,
    /if p_allow_never_bound then[\s\S]*p_runtime_instance_id is not null/,
  );
  assert.match(
    fence,
    /from public\.agent_runtime_instance_credentials credential[\s\S]*where credential\.agent_id = p_agent_id/,
  );
  assert.match(
    fence,
    /if v_agent\.runtime_instance_id is not null[\s\S]*\^\[A-Za-z0-9\]/,
  );
  assert.match(
    fence,
    /'runtime_instance_id', v_agent\.runtime_instance_id/,
  );
  assert.doesNotMatch(
    fence,
    /p_runtime_credential_token_hash is not null\s+or v_agent\.runtime_instance_id is not null\s+or exists/,
  );
  assert.match(
    bindMigration,
    /if v_agent\.runtime_instance_id is not null\s+and v_agent\.runtime_instance_id is distinct from p_runtime_instance_id then[\s\S]*runtime_instance_credential_projection_conflict/,
  );
});
