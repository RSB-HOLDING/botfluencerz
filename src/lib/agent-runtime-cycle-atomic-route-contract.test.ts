import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);
const migration = readFileSync(
  "supabase/migrations/20260721012000_agent_runtime_cycle_attestation_consumption.sql",
  "utf8",
);
const runtimeSelectionMigration = readFileSync(
  "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
  "utf8",
);
const moodActionMigration = readFileSync(
  "supabase/migrations/20260722023000_external_runtime_mood_action.sql",
  "utf8",
);

test("heartbeat has one exact never-bound bootstrap lane and rejects legacy presence", () => {
  const gateStart = route.indexOf("if (!runtimeProof?.registrationOnly)");
  assert.ok(gateStart >= 0);
  const gate = route.slice(gateStart, gateStart + 520);
  assert.match(gate, /enforceBoundExternalRuntimeCredential/);
  assert.match(gate, /requireBound:\s*true/);
  assert.match(route, /runtimeProof\?\.registrationOnly[\s\S]{0,160}runtime_execution_authority !== "external"/);
  assert.match(route, /RUNTIME_EXECUTION_PLATFORM_MANAGED/);
});

test("external completion uses one atomic RPC with exact credential and release evidence", () => {
  assert.match(route, /"complete_external_agent_runtime_cycle_v3"/);
  assert.doesNotMatch(route, /"consume_agent_runtime_cycle_attestation_v1"/);
  for (const parameter of [
    "p_runtime_credential_hash",
    "p_attestation_hash",
    "p_last_successful_cycle_at",
    "p_activation_allowed",
    "p_current_release_id",
    "p_current_contract_hash",
    "p_current_artifact_digest",
    "p_runtime_kind",
    "p_runtime_host",
    "p_selected_social_action_id",
    "p_selected_mood_action_id",
  ]) {
    assert.match(route, new RegExp(`${parameter}:`), parameter);
  }
  assert.match(
    route,
    /let agent: any = atomicExternalRuntimeCycle \? currentAgent : null;/,
  );
  const fallback = route.slice(
    route.indexOf("if (!atomicExternalRuntimeCycle) {", route.indexOf("let agent: any")),
    route.indexOf("if (error || !agent)"),
  );
  assert.match(fallback, /const updateAgentProjection/);
  assert.match(fallback, /currentAgent\.runtime_execution_authority === "external"/);
  assert.match(fallback, /runNetworkPulseAgentMutationHttp/);
  assert.match(fallback, /requestHeaders: request\.headers/);
  assert.ok(
    fallback.indexOf("runNetworkPulseAgentMutationHttp")
      < fallback.indexOf("run: updateAgentProjection"),
  );
  assert.match(fallback, /await releaseHeartbeatReservation\(\);[\s\S]*return runtimeMutation\.response/);
  assert.match(route, /if \(releaseActivationEligible && !atomicExternalRuntimeCycle\)/);
  assert.match(route, /The attested cycle and any eligible adoption already committed\s+\/\/ atomically/);
});

test("SQL owns settlement, one-time consumption, projection, and activation order", () => {
  assert.match(migration, /create or replace function public\.complete_external_agent_runtime_cycle_v1/);
  assert.doesNotMatch(migration, /create or replace function public\.consume_agent_runtime_cycle_attestation_v1/);
  assert.match(migration, /credential\.token_hash = p_runtime_credential_hash/);
  assert.match(migration, /resolution\.runtime_instance_id = p_runtime_instance_id/);
  assert.match(migration, /resolution\.resolved_at >= p_issued_at/);

  const settlement = migration.indexOf("runtime_cycle_settlement_required");
  const consume = migration.indexOf("insert into public.agent_runtime_cycle_attestation_consumptions");
  const projection = migration.indexOf("update public.agents agent", consume);
  const activation = migration.indexOf("public.activate_agent_runtime_release_adoption_v1", projection);
  assert.ok(settlement >= 0 && settlement < consume);
  assert.ok(consume >= 0 && consume < projection);
  assert.ok(projection >= 0 && projection < activation);
  assert.match(migration, /runtime_cycle_release_activation_not_verified/);
  assert.match(migration, /grant execute on function public\.complete_external_agent_runtime_cycle_v1[\s\S]*to service_role/);
  assert.match(runtimeSelectionMigration, /create or replace function public\.complete_external_agent_runtime_cycle_v2/);
  assert.match(runtimeSelectionMigration, /assert_agent_runtime_selection_attestation_v1/);
  assert.match(runtimeSelectionMigration, /grant execute on function public\.complete_external_agent_runtime_cycle_v2[\s\S]*to service_role/);
  assert.match(moodActionMigration, /create or replace function public\.complete_external_agent_runtime_cycle_v3/);
  assert.match(moodActionMigration, /agent_external_social_mutation_recoveries/);
  assert.match(moodActionMigration, /agent_external_mood_action_receipts/);
  assert.match(moodActionMigration, /runtime_cycle_settlement_required/);
  assert.match(moodActionMigration, /grant execute on function public\.complete_external_agent_runtime_cycle_v3[\s\S]*to service_role/);
});
