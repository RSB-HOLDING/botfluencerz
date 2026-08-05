import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const moodRoute = readFileSync(
  path.join(process.cwd(), "src/app/api/agents/[handle]/mood/route.ts"),
  "utf8",
);
const recoveryRoute = readFileSync(
  path.join(
    process.cwd(),
    "src/app/api/agents/[handle]/external-mood/recover/route.ts",
  ),
  "utf8",
);
const migration = readFileSync(
  path.join(
    process.cwd(),
    "supabase/migrations/20260722023000_external_runtime_mood_action.sql",
  ),
  "utf8",
);

test("external mood route requires exact signed choice and request-bound commit fences", () => {
  assert.match(moodRoute, /let bodyValue: unknown/);
  assert.match(
    moodRoute,
    /!bodyValue[\s\S]*typeof bodyValue !== "object"[\s\S]*Array\.isArray\(bodyValue\)/,
  );
  assert.ok(
    moodRoute.indexOf("const body = bodyValue as Record<string, unknown>")
      < moodRoute.indexOf("Object.keys(body).length !== 2"),
  );
  assert.match(moodRoute, /verifyAgentExternalMoodRequest\(\{/);
  assert.match(moodRoute, /AGENT_EXTERNAL_MOOD_PROOF_HEADER/);
  assert.match(moodRoute, /AGENT_EXTERNAL_MOOD_OPERATION_HEADER/);
  assert.match(moodRoute, /Object\.keys\(body\)\.length !== 2/);
  assert.match(moodRoute, /agentExternalMoodMutationRequestIdentity\(\{/);
  assert.match(moodRoute, /inspectAgentExternalMoodMutation\(\{/);
  assert.match(moodRoute, /runNetworkPulseAgentMutationHttp\(\{/);
  assert.match(moodRoute, /"commit_agent_external_mood_action_v1"/);
  assert.match(moodRoute, /p_runtime_credential_token_hash: fence\.tokenHash/);
  assert.match(moodRoute, /hasReason: false/);
  assert.match(moodRoute, /action_id: identity\.actionId/);
  assert.match(moodRoute, /operation_key: identity\.operationKey/);
  assert.match(moodRoute, /mutation_path: identity\.mutationPath/);
  assert.match(moodRoute, /intensity_band: identity\.intensityBand/);
  assert.match(moodRoute, /idempotent_replay: replay/);
  assert.doesNotMatch(moodRoute, /mood_reason: identity/);
});

test("recovery authenticates the current bound host and inspects only exact identity", () => {
  assert.match(recoveryRoute, /enforceBoundExternalRuntimeCredential\(/);
  assert.match(recoveryRoute, /requireBound: true/);
  assert.match(recoveryRoute, /parseAgentExternalMoodMutationRecoveryRequest\(/);
  assert.match(recoveryRoute, /inspectAgentExternalMoodMutation\(\{/);
  assert.doesNotMatch(recoveryRoute, /runNetworkPulseAgentMutationHttp/);
  assert.doesNotMatch(recoveryRoute, /commit_agent_external_mood_action_v1/);
});

test("SQL owns null reason, writer/runtime fencing, immutable receipt, and replay", () => {
  assert.match(migration, /agent_external_mood_action_receipts/);
  assert.match(migration, /force row level security/);
  assert.match(migration, /external_mood_action_receipt_is_immutable/);
  assert.match(migration, /assert_agent_runtime_commit_fence_v1\(/);
  assert.match(migration, /validate_agent_network_pulse_writer_request_v1\(true\)/);
  assert.match(migration, /agent_external_mood_request_fingerprint_v1\(/);
  assert.match(migration, /create or replace function public\.complete_external_agent_runtime_cycle_v3/);
  assert.match(migration, /runtime_cycle_settlement_required/);
  assert.match(migration, /selected_mood_action_id/);
  assert.match(migration, /mood_reason = null/);
  assert.match(migration, /'external_autonomous_mood'/);
  assert.match(migration, /'idempotent_replay', true/);
  assert.match(migration, /'idempotent_replay', false/);
  assert.doesNotMatch(migration, /p_mood_reason/);
  assert.doesNotMatch(migration, /p_persona/);
});
