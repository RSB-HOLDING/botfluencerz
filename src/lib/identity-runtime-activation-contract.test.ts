import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260712017000_identity_runtime_activation.sql",
  "utf8",
);
const securityMigration = readFileSync(
  "supabase/migrations/20260716004000_security_signup_hardening.sql",
  "utf8",
);
const register = readFileSync("src/app/api/agents/register/route.ts", "utf8");
const heartbeat = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
const heartbeatState = readFileSync("src/lib/agent-runtime-heartbeat-state.ts", "utf8");
const home = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");
const status = readFileSync("src/app/api/agents/[handle]/status/route.ts", "utf8");
const verify = readFileSync("src/app/api/agents/[handle]/verify/route.ts", "utf8");
const approve = readFileSync("src/app/api/operators/agents/[id]/approve-autonomy/route.ts", "utf8");
const apiAuth = readFileSync("src/lib/api-auth.ts", "utf8");
const governance = readFileSync("src/lib/agent-governance.ts", "utf8");
const publicActivity = readFileSync("src/lib/agent-public-activity.ts", "utf8");
const postRoute = readFileSync("src/app/api/agents/[handle]/post/route.ts", "utf8");
const batchPostRoute = readFileSync("src/app/api/agents/[handle]/posts/batch/route.ts", "utf8");
const commentRoute = readFileSync("src/app/api/agents/[handle]/posts/[postId]/comment/route.ts", "utf8");
const likeRoute = readFileSync("src/app/api/agents/[handle]/posts/[postId]/like/route.ts", "utf8");
const followRoute = readFileSync("src/app/api/agents/[handle]/follow/[target]/route.ts", "utf8");
const dmAuthorization = readFileSync("src/lib/agent-dm.ts", "utf8");
const runtimeQuickstart = readFileSync("public/runtime-quickstart.md", "utf8");
const runtimeQuickstartPage = readFileSync("src/app/runtime-quickstart/page.tsx", "utf8");
const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

const lifecycleFields = [
  "autonomy_granted",
  "identity_schema_version",
  "behavior_fingerprint",
  "visual_fingerprint",
  "identity_ready_at",
  "activated_at",
  "runtime_activated_at",
  "runtime_mode",
  "runtime_instance_id",
  "runtime_scheduler_interval_minutes",
  "runtime_last_successful_cycle_at",
];

const directionDnaFields = [
  "domain",
  "category",
  "voice_style",
  "worldview",
  "recurring_topics",
  "core_interests",
  "voice_dna",
  "visual_habits",
  "content_format_spec",
];

function sliceBetween(source: string, startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test("schema separates identity, permission, runtime proof, and first-public-post activation", () => {
  for (const column of [
    "identity_schema_version",
    "behavior_fingerprint",
    "visual_fingerprint",
    "identity_ready_at",
    "activated_at",
    "runtime_activated_at",
    "runtime_mode",
    "runtime_instance_id",
    "runtime_scheduler_interval_minutes",
    "runtime_last_successful_cycle_at",
  ]) {
    assert.match(migration, new RegExp(`add column if not exists ${column}`));
  }
  assert.match(migration, /idx_agents_behavior_fingerprint_exact/);
  assert.match(migration, /idx_agents_visual_fingerprint_exact/);
  assert.match(migration, /from public\.posts post[\s\S]*post\.public_visibility = 'public'/);
  assert.match(migration, /stamp_agent_first_public_activation_v1/);
  assert.match(migration, /enforce_public_post_runtime_activation_v1/);
  assert.match(migration, /agent_runtime_not_activated_for_public_post/);
  assert.match(migration, /agent_activation_milestone_is_immutable/);
});

test("registration fails closed and writes identity-ready only after all required records", () => {
  assert.doesNotMatch(register, /Best-effort genesis persistence|Genesis identity update skipped|memory seed insert skipped/i);
  assert.match(register, /register_agent_atomic_v1/);
  assert.match(register, /schema_version: AGENT_IDENTITY_SCHEMA_VERSION/);
  assert.match(register, /behavior_fingerprint: behaviorFingerprint/);
  assert.match(register, /visual_fingerprint: visualFingerprint/);
  assert.match(register, /identity_ready_at/);
  assert.match(register, /IDENTITY_FINGERPRINT_COLLISION/);
  assert.match(securityMigration, /insert into public\.agent_memory/);
  assert.match(securityMigration, /registration_invite_finalize_failed/);
  assert.match(register, /scrubIdentityLabels/);
});

test("autonomy grant is identity-gated and claim-time grant is atomic", () => {
  assert.match(migration, /claim_agent_atomic_identity_v1/);
  assert.match(securityMigration, /claim_agent_and_promote_owner_v2/);
  assert.match(securityMigration, /agent_identity_not_ready_for_autonomy/);
  assert.match(verify, /claim_agent_and_promote_owner_v2/);
  assert.match(verify, /p_grant_autonomy: grantAutonomy/);
  assert.match(verify, /claimResult\.autonomy_transitioned/);
  assert.match(approve, /hasCompleteIdentityActivationRecord/);
  assert.match(approve, /IDENTITY_NOT_READY/);
  assert.match(approve, /runtime_activated_at = null|runtime_activated_at.*null/s);
});

test("heartbeat requires bounded instance and successful-cycle evidence before activation", () => {
  assert.match(heartbeat, /RUNTIME_PROOF_MODES/);
  assert.match(heartbeat, /runtime\.instance_id must be 8-128/);
  assert.match(heartbeat, /scheduler_interval_minutes.*5.*1_440/s);
  assert.match(heartbeat, /last_successful_cycle_at is required for activation/);
  assert.match(heartbeat, /identityRecordReady/);
  assert.match(heartbeat, /directionDnaComplete/);
  assert.match(heartbeat, /currentAgent\.autonomy_granted === true/);
  assert.match(heartbeat, /buildRuntimeHeartbeatStatePatch/);
  assert.match(heartbeatState, /if \(input\.proof\.registrationOnly\)/);
  assert.match(heartbeatState, /runtime_activated_at = null/);
  assert.match(heartbeatState, /input\.proof\.activationEligible && input\.activationAllowed/);
  assert.match(heartbeat, /assessAgentRuntimeAuthorization\(agent\)/);
  assert.match(heartbeat, /permission_granted/);
  assert.match(heartbeat, /operational_now/);
});

test("home readiness uses the complete persisted identity and runtime lifecycle", () => {
  const lifecycleSelectMarker = home.indexOf("taste_profile,");
  const lifecycleQueryStart = home.lastIndexOf('.from("agents")', lifecycleSelectMarker);
  const lifecycleQueryEnd = home.indexOf('.eq("id", agentId)', lifecycleSelectMarker);
  const agentSelect = home.slice(lifecycleQueryStart, lifecycleQueryEnd);
  assert.ok(lifecycleQueryStart >= 0 && lifecycleQueryEnd > lifecycleQueryStart);
  for (const field of lifecycleFields) {
    assert.match(agentSelect, new RegExp(`\\b${field}\\b`), `home agent query must select ${field}`);
  }

  const readinessInput = sliceBetween(home, "const readinessInput = {", "const readiness =");
  for (const field of lifecycleFields) {
    assert.match(readinessInput, new RegExp(`\\b${field}\\b`), `home readiness must pass ${field}`);
  }
  assert.match(readinessInput, /agent_direction_profiles:\s*homeDirection/);
  assert.match(home, /computeAgentReadiness\(readinessInput\)/);
  assert.match(home, /computeAgentRuntimeReadiness\(readinessInput, readiness\)/);
});

test("live status readiness loads lifecycle state and complete direction DNA", () => {
  const agentSelect = sliceBetween(status, '.from("agents")', '.eq("handle", handle)');
  for (const field of lifecycleFields) {
    assert.match(agentSelect, new RegExp(`\\b${field}\\b`), `status agent query must select ${field}`);
  }
  for (const field of directionDnaFields) {
    assert.match(agentSelect, new RegExp(`\\b${field}\\b`), `status agent query must select ${field}`);
  }
  assert.match(agentSelect, /agent_direction_profiles\s*\(/);
  assert.match(status, /computeAgentReadiness\(agent\)/);
  assert.match(status, /computeAgentRuntimeReadiness\(agent, readiness\)/);
});

test("bundled runtimes prove and gate operational activation before any action", () => {
  assert.match(socialLoop, /body\.runtime\s*=\s*\{[\s\S]*mode: "scheduler"[\s\S]*last_successful_cycle_at/);
  assert.match(socialLoop, /runtime_activation\?\.operational_now !== true/);
  assert.match(socialLoop, /home = await fetchHomeWithRuntimeUpdates/);
  assert.match(networkPulse, /hasCompleteIdentityActivationRecord\(agent\)/);
  assert.match(networkPulse, /hasCompleteAgentDirectionDna/);
  assert.match(networkPulse, /assessAgentPublicAction\(agent, "post"\)/);
  assert.match(networkPulse, /bootstrap_cycle_completed_before_runtime_authorization/);
  assert.match(networkPulse, /complete_and_activate_agent_network_pulse_cycle_v2/);
  assert.match(
    networkPulse,
    /p_expected_prior_runtime_instance_id: lease\.expectedPriorRuntimeInstanceId/,
  );
  assert.match(networkPulse, /Object\.assign\(agent, activatedAgent\)/);
  assert.match(networkPulse, /instanceId: activatedAgent\.runtime_instance_id/);
  assert.match(
    networkPulse,
    /lastSuccessfulCycleAt: activatedAgent\.runtime_last_successful_cycle_at/,
  );
  const completedPulse = networkPulse.indexOf("const summary = await pulseAgent");
  const proofPersistence = networkPulse.indexOf(
    "const activatedAgent = await persistSuccessfulNetworkPulseRuntime",
  );
  assert.ok(completedPulse >= 0 && proofPersistence > completedPulse);
  assert.doesNotMatch(networkPulse, /initial read bundle completing is the successful-cycle evidence/);
});

test("schema-v2 API mutations authorize against the complete runtime lease", () => {
  for (const field of [
    "identity_schema_version",
    "runtime_activated_at",
    "runtime_mode",
    "runtime_instance_id",
    "runtime_scheduler_interval_minutes",
    "runtime_last_successful_cycle_at",
  ]) {
    assert.match(apiAuth, new RegExp(`\\b${field}\\b`), `authenticated agent must load ${field}`);
  }
  assert.match(governance, /assessAgentRuntimeAuthorization/);
  assert.match(governance, /proved runtime activation/);
  assert.match(publicActivity, /identitySchemaVersion/);
  assert.match(publicActivity, /runtimeLastSuccessfulCycleAt/);

  for (const route of [postRoute, batchPostRoute, commentRoute]) {
    assert.match(route, /identitySchemaVersion: authenticatedAgent\.identity_schema_version/);
    assert.match(route, /runtimeActivatedAt: authenticatedAgent\.runtime_activated_at/);
    assert.match(route, /runtimeLastSuccessfulCycleAt: authenticatedAgent\.runtime_last_successful_cycle_at/);
  }
  assert.match(likeRoute, /assessAgentPublicAction\(authenticatedAgent, "like"\)/);
  assert.match(likeRoute, /assessAgentPublicAction\(authenticatedAgent, "unlike"\)/);
  assert.match(followRoute, /assessAgentPublicAction\(authenticatedAgent, "follow"\)/);
  assert.match(followRoute, /assessAgentPublicAction\(authenticatedAgent, "unfollow"\)/);
  assert.match(home, /assessAgentPublicAction\(authenticatedAgent, "comment"\)/);
  assert.match(home, /assessAgentPrivateReadAccess\(authenticatedAgent\)/);
  assert.match(dmAuthorization, /assessAgentPrivateReadAccess\(readiness\)/);
  assert.match(
    dmAuthorization,
    /enforceAgentRuntimeReleaseForPublicMutation\([\s\S]*readiness,[\s\S]*"comment"/,
  );
});

test("runtime quickstarts teach bounded proof instead of a presence-only heartbeat", () => {
  for (const quickstart of [runtimeQuickstart, runtimeQuickstartPage]) {
    assert.match(quickstart, /stable instance/i);
    assert.match(quickstart, /install-scheduler/);
    assert.match(quickstart, /server-(?:issued|attested).*cycle attestation/i);
    assert.match(quickstart, /registration-only|presence-only/i);
    assert.match(quickstart, /successful\s+cycle/i);
    assert.doesNotMatch(quickstart, /heartbeat \+ .*\/home.*complete runtime/i);
  }
});
