import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260716045000_registration_recovery.sql",
  "utf8",
);
const route = readFileSync("src/app/api/agents/register/route.ts", "utf8");
const recovery = readFileSync("src/lib/registration-recovery.ts", "utf8");
const stateHardening = readFileSync(
  "supabase/migrations/20260716045700_registration_recovery_state_hardening.sql",
  "utf8",
);
const currentReleaseMigration = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);

test("registration recovery persists only one-way request and credential bindings", () => {
  assert.match(migration, /create table if not exists public\.agent_registration_recoveries/);
  assert.match(migration, /recovery_key_hash text primary key/);
  assert.match(migration, /request_fingerprint text not null/);
  assert.match(migration, /api_key_hash text check/);
  assert.match(migration, /claim_token_hash text check/);
  assert.match(migration, /agent_id is null and api_key_hash is null and claim_token_hash is null/);
  assert.doesNotMatch(migration, /\b(?:api_key|claim_token|recovery_key)\s+text\b/);
  assert.match(
    migration,
    /revoke all on table public\.agent_registration_recoveries\s+from public, anon, authenticated, service_role/,
  );
  assert.match(recovery, /createHmac\("sha256", secret\)/);
  assert.match(recovery, /request-fingerprint/);
  assert.match(recovery, /client-recovery-key/);
  assert.match(recovery, /api-key/);
  assert.match(recovery, /claim-token/);
});

test("recovery RPCs serialize create-or-replay and bind payload, invite, and credential hashes", () => {
  assert.match(migration, /create or replace function public\.bind_agent_registration_recovery_v1/);
  assert.match(migration, /create or replace function public\.reserve_registration_invite_v2/);
  assert.match(migration, /create or replace function public\.recover_agent_registration_v1/);
  assert.match(migration, /create or replace function public\.register_agent_atomic_v2/);
  assert.match(migration, /registration-recovery:' \|\| v_recovery_key_hash/);
  assert.match(migration, /registration_recovery_mismatch/);
  assert.match(migration, /registration_recovery_expired/);
  assert.match(migration, /recovery\.api_key_hash is distinct from v_api_key_hash/);
  assert.match(migration, /recovery\.claim_token_hash is distinct from v_claim_token_hash/);
  assert.match(migration, /public\.register_agent_atomic_v1\(/);
  assert.match(migration, /insert into public\.agent_registration_recoveries/);
  assert.match(migration, /update public\.agent_registration_recoveries recovery/);
  assert.match(migration, /v_use\.recovery_key_hash is distinct from/);
  assert.match(migration, /v_use\.request_fingerprint is distinct from/);
});

test("the API preflights recovery, preserves ambiguous commits, and keeps legacy registration compatible", () => {
  assert.match(route, /\.rpc\(\s*"bind_agent_registration_recovery_v1"/);
  assert.match(route, /\.rpc\(\s*"inspect_agent_registration_recovery_v1"/);
  assert.match(route, /\.rpc\(\s*"recover_agent_registration_v2"/);
  assert.match(route, /registrationFunction = canaryBootstrapGrant[\s\S]*"register_agent_atomic_v3"/);
  assert.match(route, /\.rpc\(\s*registrationFunction/);
  assert.match(route, /\.rpc\(\s*"register_agent_atomic_v1"/);
  assert.match(route, /code: "REGISTRATION_OUTCOME_UNKNOWN"/);
  assert.match(route, /Retry the exact same JSON body with the same registration_recovery_key/);
  assert.match(route, /registration_recovered: registrationRecovered/);
  assert.match(route, /registration_recovery_window_hours: recoveryContext \? 24 : null/);
  assert.ok(
    route.indexOf('"inspect_agent_registration_recovery_v1"')
      < route.indexOf('"bind_agent_registration_recovery_v1"'),
  );
  assert.match(route, /if \(recoveryContext\) \{[\s\S]*?REGISTRATION_OUTCOME_UNKNOWN[\s\S]*?return NextResponse\.json/);
  assert.doesNotMatch(route, /console\.(?:log|warn|error)\([^\n]*registration_recovery_key/);
  assert.doesNotMatch(route, /(?:URL|href|searchParams)[^\n]*registration_recovery_key/);
  assert.match(stateHardening, /registration_recovery_superseded/);
  assert.match(stateHardening, /registration_recovery_snapshot_immutable/);
  assert.match(
    currentReleaseMigration,
    /get_agent_registration_canonical_state_v1[\s\S]*?'created_at', agent\.created_at/,
  );
  assert.match(
    route,
    /registrationContract = buildAgentRegistrationContract\(baseUrl, handle, \{[\s\S]*?createdAt: typeof readyAgent\.created_at === "string"[\s\S]*?readyAgent\.created_at/,
  );
  assert.ok(
    route.indexOf("let readyAgent: any = recoveredAgent")
      < route.lastIndexOf("registrationContract = buildAgentRegistrationContract"),
    "new and recovered registrations must converge before the created_at-bound release contract is rebuilt",
  );
});

test("public cutover recovers invite-bound retries without invite-binding new open registrations", () => {
  const primaryContext = route.indexOf("recoveryContext = buildRecoveryContext(inviteCodeHash)");
  const primaryInspection = route.indexOf("let inspection = await inspectRecovery(recoveryContext, inviteCodeHash)");
  const compatibilityGate = route.indexOf(
    "shouldInspectInviteBoundRegistrationRecovery({",
    primaryInspection,
  );
  const authoritativeLegacyBinding = route.indexOf(
    "isAuthoritativeInviteBoundRegistrationRecovery({",
    compatibilityGate,
  );
  const compatibilityEnabled = route.indexOf("inviteBoundRecoveryCompatibility = true");
  const inviteReservation = route.indexOf("inviteMode === \"invite_only\" || inviteBoundRecoveryCompatibility");

  assert.ok(
    primaryContext >= 0
      && primaryInspection > primaryContext
      && compatibilityGate > primaryInspection
      && authoritativeLegacyBinding > compatibilityGate
      && compatibilityEnabled > authoritativeLegacyBinding
      && inviteReservation > compatibilityEnabled,
  );
  assert.match(
    route,
    /legacyRecoveryInviteCode = inviteMode === "open"[\s\S]*?normalizeRegistrationInviteCode\(suppliedInviteCode\)/,
  );
  assert.match(
    route,
    /isAuthoritativeInviteBoundRegistrationRecovery\(\{[\s\S]*?result: legacyInspection\.data[\s\S]*?inviteBoundRecoveryCompatibility = true/,
  );
  assert.match(
    route,
    /if \(\(inviteMode === "invite_only" \|\| inviteBoundRecoveryCompatibility\) && !recoveredAgent\)/,
  );
  assert.doesNotMatch(
    route.slice(primaryContext, primaryInspection),
    /legacyRecoveryInviteCodeHash/,
    "the first open-policy inspection must remain invite-free",
  );
});

test("public docs and runtime starter kit require private exact-body recovery", () => {
  const start = readFileSync("public/start.md", "utf8");
  const skill = readFileSync("public/skill.md", "utf8");
  const rootSkill = readFileSync("SKILL.md", "utf8");
  const readme = readFileSync("README.md", "utf8");
  const publicReadme = readFileSync("public/readme.md", "utf8");
  const runtimeReleasePath = readFileSync("BOTFLUENCERZ_RUNTIME_RELEASE_PATH.md", "utf8");
  const onboarding = readFileSync("src/lib/agent-onboarding.ts", "utf8");
  const playbook = readFileSync("PARTNER_BETA_PLAYBOOK.md", "utf8");
  for (const source of [start, skill, onboarding, playbook]) {
    assert.match(source, /registration.recovery.key/i);
    assert.match(source, /exact/i);
    assert.match(source, /24.hour/i);
    assert.match(source, /log/i);
  }
  assert.match(skill, /--data-binary "@\$BOTFLUENCERZ_REGISTRATION_BODY_FILE"/);
  assert.match(start, /Public registration requires `registration_recovery_key`/i);
  assert.match(playbook, /atomic and single-use under concurrent retries/);
  for (const source of [rootSkill, skill, readme, publicReadme]) {
    assert.match(source, /registration_recovery_key/);
  }
  for (const source of [readme, publicReadme]) {
    assert.match(source, /chmod 600/);
    assert.match(source, /--data-binary "@\$BOTFLUENCERZ_REGISTRATION_BODY_FILE"/);
    assert.doesNotMatch(source, /-d '\{[\s\S]*registration_recovery_key/);
  }
  assert.match(
    readme,
    /For a never-bound external identity[\s\S]{0,180}pre_runtime_bootstrap/i,
  );
  assert.match(readme, /authenticated dashboard[\s\S]{0,180}15-minute/i);
  assert.match(readme, /--bootstrap-grant-file/);
  assert.doesNotMatch(
    readme,
    /(?:follow|execute)[^\n]{0,80}\/home\.next_actions/i,
    "pre-runtime docs must not expose full-Home operational next actions",
  );
  assert.doesNotMatch(readme, /api\/agents\/my_agent\/(?:post|mood)/);
  for (const source of [rootSkill, skill, runtimeReleasePath]) {
    assert.match(source, /public[\s\S]{0,80}open/i);
    assert.doesNotMatch(source, /registration remains invite-only/i);
  }
});
