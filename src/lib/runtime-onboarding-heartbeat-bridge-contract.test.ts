import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const heartbeat = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);
const onboardingMigration = readFileSync(
  "supabase/migrations/20260722018000_runtime_onboarding_sessions.sql",
  "utf8",
);

test("registration-only heartbeat checks resumable onboarding before legacy admission", () => {
  const sessionAdmission = heartbeat.indexOf(
    '"admit_agent_runtime_onboarding_bind_v1"',
  );
  const legacyAdmission = heartbeat.indexOf(
    '"admit_agent_runtime_bootstrap_bind_v1"',
  );
  assert.ok(sessionAdmission >= 0);
  assert.ok(legacyAdmission > sessionAdmission);
  assert.match(heartbeat, /parseRuntimeOnboardingBindAdmissionRpcResult/);
  assert.match(heartbeat, /if \(onboardingAdmission\.found\)/);
  assert.match(heartbeat, /\} else \{\n\s+\/\/ Compatibility applies only when/);
  assert.match(heartbeat, /same per-agent lock as session creation/);
  assert.match(
    heartbeat,
    /found:false from the first lookup is deliberately not sufficient/,
  );
  for (const argument of [
    "p_agent_id",
    "p_api_key_hash",
    "p_bootstrap_grant_sha256",
    "p_expected_release_id",
    "p_expected_release_commit",
    "p_expected_platform_contract_version",
    "p_expected_contract_sha256",
    "p_expected_artifact_sha256",
    "p_expected_public_update_client_sha256",
    "p_runtime_instance_id",
    "p_runtime_credential_sha256",
    "p_runtime_mode",
    "p_scheduler_interval_minutes",
  ]) {
    assert.match(heartbeat, new RegExp(`${argument}:`));
  }
  assert.match(heartbeat, /p_api_key_hash: hashApiKey\(apiKey\)/);
  assert.doesNotMatch(heartbeat, /p_api_key:\s/);
  assert.doesNotMatch(heartbeat, /p_bootstrap_grant:\s/);
  assert.doesNotMatch(heartbeat, /X-BF-Runtime-Onboarding-Session/);
});

test("database authority fence serializes session admission, legacy admission, and final bind", () => {
  assert.match(
    onboardingMigration,
    /rename to admit_agent_runtime_bootstrap_bind_legacy_core_v1/,
  );
  assert.match(
    onboardingMigration,
    /create or replace function public\.current_agent_runtime_onboarding_session_id_v1/,
  );
  assert.match(
    onboardingMigration,
    /create or replace function public\.admit_agent_runtime_bootstrap_bind_v1[\s\S]*?hashtextextended\('runtime-onboarding:' \|\| p_agent_id::text, 0\)[\s\S]*?current_agent_runtime_onboarding_session_id_v1\(p_agent_id\)/,
  );
  assert.match(
    onboardingMigration,
    /create or replace function public\.bind_agent_runtime_instance_credential_v3[\s\S]*?hashtextextended\('runtime-onboarding:' \|\| p_agent_id::text, 0\)[\s\S]*?runtime_onboarding_session_requires_session_bind/,
  );
  assert.match(
    onboardingMigration,
    /create or replace function public\.admit_agent_runtime_onboarding_bind_v1[\s\S]*?v_current_session_id := public\.current_agent_runtime_onboarding_session_id_v1[\s\S]*?'found', true,[\s\S]*?'reason', 'grant_invalid'/,
  );
  assert.match(
    onboardingMigration,
    /v_result := public\.admit_agent_runtime_bootstrap_bind_legacy_core_v1/,
  );
  assert.match(heartbeat, /runtime_onboarding_session_requires_session_bind/);
  assert.match(heartbeat, /code: "RUNTIME_ONBOARDING_SESSION_REQUIRED"/);
  assert.match(heartbeat, /resume its exact reviewed bind path/);
});

test("completion proof requires a selected candidate with exact authoritative settlement", () => {
  const requiredCyclePattern =
    /cycle\.disposition = 'consider_candidate'[\s\S]*?cycle\.selected_candidate_id is not null[\s\S]*?resolution\.candidate_id = candidate\.id[\s\S]*?resolution\.agent_id = cycle\.agent_id[\s\S]*?resolution\.runtime_instance_id = cycle\.runtime_instance_id[\s\S]*?resolution\.outcome in \('published', 'healthy_no_action'\)[\s\S]*?resolution\.resolved_at >= cycle\.issued_at/g;
  assert.equal([...onboardingMigration.matchAll(requiredCyclePattern)].length, 2);
  assert.match(onboardingMigration, /later\.id <> v_cycle\.id/);
  assert.match(
    onboardingMigration,
    /later\.consumed_at > greatest\(v_cycle\.consumed_at, v_adoption\.active_at\)/,
  );
});

test("matched onboarding consumes the session and preserves the legacy bind response", () => {
  assert.match(
    heartbeat,
    /runtimeOnboardingBindAdmission\?\.found === true/,
  );
  assert.match(heartbeat, /"consume_agent_runtime_onboarding_session_v1"/);
  assert.match(heartbeat, /parseRuntimeOnboardingSessionRpcResult/);
  assert.match(heartbeat, /runtimeOnboardingReleaseProjectionMatches/);
  assert.match(heartbeat, /buildRuntimeCredentialBindResponse\(\{/);
  assert.match(heartbeat, /replayed: consumed\.replayed/);
  assert.match(heartbeat, /runtimeKind: consumed\.session\.runtime\.kind/);
  assert.match(heartbeat, /runtimeHost: consumed\.session\.runtime\.host/);
  assert.doesNotMatch(
    heartbeat,
    /buildRuntimeCredentialBindResponse\([\s\S]{0,900}(?:session_id|bootstrap_grant_sha256|runtime_credential_sha256)/,
  );
});

test("onboarding completion observes only an already committed parsed cycle", () => {
  const cycleParse = heartbeat.indexOf(
    "atomicExternalRuntimeCycle = parseAtomicExternalRuntimeCycle",
  );
  const completion = heartbeat.indexOf(
    '"complete_current_agent_runtime_onboarding_session_v1"',
  );
  const canary = heartbeat.indexOf(
    "recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle",
    completion,
  );
  assert.ok(cycleParse >= 0);
  assert.ok(completion > cycleParse);
  assert.ok(canary > completion);
  const observationBlock = heartbeat.slice(completion, canary);
  assert.match(heartbeat, /parseRuntimeOnboardingCurrentCompletionRpcResult/);
  assert.match(
    heartbeat,
    /onboardingCompletion\.error[\s\S]{0,300}parseRuntimeOnboardingCurrentCompletionRpcResult/,
  );
  assert.match(
    heartbeat,
    /best-effort append-only observation:[\s\S]{0,180}must never/,
  );
  for (const argument of [
    "p_agent_id",
    "p_api_key_hash",
    "p_expected_release_id",
    "p_expected_release_commit",
    "p_expected_platform_contract_version",
    "p_expected_contract_sha256",
    "p_expected_artifact_sha256",
    "p_expected_public_update_client_sha256",
    "p_runtime_instance_id",
  ]) {
    assert.match(observationBlock, new RegExp(`${argument}:`));
  }
  assert.doesNotMatch(
    observationBlock,
    /return NextResponse|releaseHeartbeatReservation/,
  );
  assert.doesNotMatch(
    heartbeat,
    /console\.error\([^\n]*(?:apiKey|bootstrapGrantHash|presentedCredential|onboardingCompletion\.data)/,
  );
});
