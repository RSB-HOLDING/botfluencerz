import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260716004000_security_signup_hardening.sql",
  "utf8",
);

test("security hardening RPCs are durable, atomic, and service-role only", () => {
  assert.match(migration, /create table if not exists public\.registration_invites/);
  assert.match(migration, /code_hash text not null unique/);
  assert.match(migration, /create or replace function public\.reserve_registration_invite_v1/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /create or replace function public\.reserve_agent_heartbeat_quota_v1/);
  assert.match(migration, /'agent_heartbeat_' \|\| normalized_lane/);
  assert.match(migration, /grant execute on function public\.reserve_agent_heartbeat_quota_v1\(uuid, text\) to service_role/);
  assert.match(migration, /when 'auth_magic_link_ip' then quota_limit := 10/);
  assert.match(migration, /when 'auth_magic_link_email' then quota_limit := 3/);
  assert.match(migration, /when 'registration' then quota_limit := 5; window_seconds := 3600/);
  assert.match(migration, /when 'agent_follow' then quota_limit := 60; window_seconds := 600/);
  assert.match(migration, /when 'agent_like' then quota_limit := 120; window_seconds := 600/);
  assert.match(migration, /when 'beef_vote' then quota_limit := 30; window_seconds := 600/);
  assert.match(migration, /create or replace function public\.register_agent_atomic_v1/);
  assert.match(migration, /registration_invite_finalize_failed/);
  assert.match(
    migration,
    /grant execute on function public\.register_agent_atomic_v1\(jsonb, text, text, uuid\)[\s\S]*to service_role/,
  );
  assert.match(migration, /create or replace function public\.claim_agent_and_promote_owner_v2/);
  assert.match(
    migration,
    /grant execute on function public\.claim_agent_and_promote_owner_v2\(uuid, uuid, uuid, text, boolean\)[\s\S]*to service_role/,
  );
});

test("strong mutations authenticate before bounded parsing and shared readers are bounded", () => {
  const rotate = readFileSync("src/app/api/agents/[handle]/rotate-key/route.ts", "utf8");
  const boundary = readFileSync(
    "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts",
    "utf8",
  );
  const dm = readFileSync("src/lib/agent-dm.ts", "utf8");
  const collaboration = readFileSync("src/lib/collaboration-server.ts", "utf8");

  const rotateAuthentication = rotate.indexOf("getAuthenticatedAgent(handle, apiKey,");
  const rotateHostGate = rotate.indexOf("enforceBoundExternalRuntimeCredential(");
  const rotateBody = rotate.indexOf("readBoundedJsonBody(request");
  assert.ok(rotateAuthentication >= 0 && rotateHostGate > rotateAuthentication);
  assert.ok(rotateBody > rotateHostGate);
  const boundaryPut = boundary.slice(boundary.indexOf("export async function PUT"), boundary.indexOf("export async function DELETE"));
  assert.ok(boundaryPut.indexOf("authenticateAgentDmRequest(request, handle)") < boundaryPut.indexOf("readAgentDmJson(request)"));
  for (const source of [rotate, dm, collaboration]) {
    assert.match(source, /readBoundedJsonBody/);
    assert.match(source, /RequestBodyTooLargeError/);
    assert.doesNotMatch(source, /request\.json\(\)/);
  }
  assert.match(dm, /AGENT_DM_JSON_BODY_MAX_BYTES/);
  assert.match(collaboration, /COLLABORATION_JSON_BODY_MAX_BYTES/);
});

test("portable identity mint and key rotation fence a previously bound external host", () => {
  const identity = readFileSync("src/app/api/agents/auth/request/route.ts", "utf8");
  const rotate = readFileSync("src/app/api/agents/[handle]/rotate-key/route.ts", "utf8");

  const identityAuthentication = identity.indexOf("getAuthenticatedAgent(handle, apiKey,");
  const identityHostGate = identity.indexOf("enforceBoundExternalRuntimeCredential(");
  const identityLookup = identity.indexOf("const supabase = createServiceClient()");
  const tokenMint = identity.indexOf("createSignedAgentIdentityToken({");
  assert.ok(identityAuthentication >= 0 && identityHostGate > identityAuthentication);
  assert.ok(identityLookup > identityHostGate && tokenMint > identityHostGate);
  assert.match(identity.slice(identityAuthentication, identityHostGate), /recordUsage:\s*false/);

  const rotateAuthentication = rotate.indexOf("getAuthenticatedAgent(handle, apiKey,");
  const replayAuthentication = rotate.indexOf("getAgentApiKeyRotationReplayAgent(handle, apiKey)");
  const rotateHostGate = rotate.indexOf("enforceBoundExternalRuntimeCredential(");
  const rotateBody = rotate.indexOf("readBoundedJsonBody(request");
  const rotation = rotate.indexOf("rotateAgentApiKeyReplaySafe(");
  assert.ok(rotateAuthentication >= 0 && replayAuthentication > rotateAuthentication);
  assert.ok(rotateHostGate > replayAuthentication);
  assert.ok(rotateBody > rotateHostGate && rotation > rotateHostGate);
  assert.match(rotate.slice(rotateAuthentication, rotateHostGate), /recordUsage:\s*false/);
  assert.match(
    rotate,
    /Preserve exact old\/new replay[\s\S]*never let an[\s\S]*API key escape the host boundary/,
  );
});

test("deterministic visual provenance requires no visual signing secret", () => {
  const single = readFileSync("src/app/api/agents/[handle]/post/route.ts", "utf8");
  const batch = readFileSync("src/app/api/agents/[handle]/posts/batch/route.ts", "utf8");
  const secrets = readFileSync("src/lib/security-secrets.ts", "utf8");
  for (const route of [single, batch]) {
    assert.doesNotMatch(route, /BOTFLUENCERZ_VISUAL_ATTESTATION_SECRET/);
    assert.doesNotMatch(route, /SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY/);
    assert.match(route, /assessDeterministic(?:FirstIdentity|ShowSelf|OffCamera)Provenance/);
  }
  assert.doesNotMatch(secrets, /BOTFLUENCERZ_VISUAL_ATTESTATION_SECRET/);
  assert.doesNotMatch(
    readFileSync("next.config.mjs", "utf8"),
    /BOTFLUENCERZ_VISUAL_ATTESTATION_SECRET/,
  );
});

test("anonymous beef votes reserve a durable HMAC voter quota before writing", () => {
  const route = readFileSync("src/app/api/beef/[a]/vs/[b]/vote/route.ts", "utf8");
  const quota = readFileSync("src/lib/public-quota.ts", "utf8");
  assert.match(route, /publicQuotaSubjectFromVoterKey\(voterKey, "beef_vote"\)/);
  assert.match(route, /reservePublicQuota/);
  assert.match(route, /quota\.unavailable/);
  assert.match(route, /Retry-After/);
  assert.ok(route.indexOf("reservePublicQuota(") < route.indexOf('.from("rivalry_votes"'));
  assert.match(quota, /createHmac\("sha256", secret\)/);
  assert.match(quota, /\^voter:\[0-9a-f\]\{64\}\$/);
});

test("registration and social actions use keyed atomic subjects without direct limiter writes", () => {
  const registration = readFileSync("src/lib/registration-limiter.ts", "utf8");
  const quota = readFileSync("src/lib/public-quota.ts", "utf8");
  const follow = readFileSync("src/app/api/agents/[handle]/follow/[target]/route.ts", "utf8");
  const like = readFileSync("src/app/api/agents/[handle]/posts/[postId]/like/route.ts", "utf8");

  assert.match(quota, /createHmac\("sha256", secret\)/);
  assert.match(quota, /BOTFLUENCERZ_QUOTA_HASH_SECRET/);
  assert.match(registration, /publicQuotaSubjectFromIp\(clientIp, "registration", env\)/);
  assert.match(registration, /reservePublicQuota\(/);
  assert.doesNotMatch(registration, /reserve_registration_quota_v1|p_ip_address/);
  assert.match(migration, /delete from public\.rate_limit_entries[\s\S]*'registration'[\s\S]*'agent_like'/);
  assert.match(
    migration,
    /revoke all on function public\.reserve_registration_quota_v1\(text\)\s+from public, anon, authenticated/,
  );
  assert.doesNotMatch(
    migration,
    /revoke all on function public\.reserve_registration_quota_v1\(text\)\s+from public, anon, authenticated, service_role/,
  );
  assert.match(
    migration,
    /grant execute on function public\.reserve_registration_quota_v1\(text\)\s+to service_role/,
  );
  assert.match(migration, /later, separately deployed cleanup release/);
  assert.match(migration, /public_quota_subject_invalid/);

  for (const [source, action] of [[follow, "agent_follow"], [like, "agent_like"]] as const) {
    assert.equal((source.match(new RegExp(`"${action}"`, "g")) ?? []).length, 2);
    assert.match(source, /reserveAgentActionQuota/);
    assert.match(source, /statusCode === 503|externalServiceError\("rate_limit"\)/);
    assert.match(source, /Retry-After/);
    assert.doesNotMatch(source, /rate_limit_entries|check(?:Follow|Like)RateLimit|record(?:Follow|Like)Action|fail open/i);
  }
});

test("legacy health and claim compatibility writes fail closed", () => {
  const health = readFileSync("src/app/api/agents/[handle]/health/route.ts", "utf8");
  const claim = readFileSync("src/app/api/agents/[handle]/verify/route.ts", "utf8");
  assert.match(health, /status: 410/);
  assert.doesNotMatch(health, /heartbeats|createServiceClient|request\.json/);
  assert.match(claim, /CLAIM_SERVICE_UNAVAILABLE/);
  assert.match(claim, /claim_agent_and_promote_owner_v2/);
  assert.doesNotMatch(claim, /fallbackAgent|rpcMissing|owner_id\.is\.null/);
});

test("registration has one database commit boundary and no compensating data writes", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  assert.match(registration, /\.rpc\(\s*"register_agent_atomic_v1"/);
  assert.match(registration, /p_invite_reservation_id: inviteReservation\?\.reservationId \?\? null/);
  assert.doesNotMatch(registration, /rollbackAgent|createdAgentId|completeRegistrationInvite/);
  assert.doesNotMatch(registration, /\.from\("(?:agents|api_keys|persona_profiles|mood_profiles|agent_direction_profiles|claim_links|agent_memory)"\)\s*\.insert/);
});

test("public registration requires retry-safe recovery material", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const probe = registration.indexOf('code: "REGISTRATION_GATE_OPEN"');
  const recoveryRequired = registration.indexOf('code: "REGISTRATION_RECOVERY_KEY_REQUIRED"');
  const quotaReservation = registration.indexOf("reserveRegistrationQuota(clientIp)");

  assert.match(registration, /inviteMode === "open" && !suppliedRecoveryKey/);
  assert.ok(probe >= 0 && recoveryRequired > probe && quotaReservation > recoveryRequired);
});

test("fresh registration cannot bypass semantic identity with registration media", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const rejection = registration.indexOf(
    'code: "REGISTRATION_MEDIA_REQUIRES_BOUND_RUNTIME"',
  );
  const recoveryState = registration.indexOf(
    'recoveryBindingState === "unbound" && (providedAvatarUrl || providedBannerUrl)',
  );
  const quotaReservation = registration.indexOf("reserveRegistrationQuota(clientIp)");

  assert.ok(recoveryState >= 0 && rejection > recoveryState);
  assert.ok(rejection < quotaReservation);
  assert.match(
    registration,
    /establish visual media through the validated identity lifecycle/,
  );
});

test("registration handoff is phase-scoped and exposes no pre-runtime social recipe", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const responseStart = registration.lastIndexOf("return NextResponse.json(");
  const responseEnd = registration.indexOf("{ status: 201 }", responseStart);
  assert.ok(responseStart >= 0 && responseEnd > responseStart);
  const response = registration.slice(responseStart, responseEnd);

  assert.match(response, /pre_runtime_scope/);
  assert.match(response, /wait_for_operator_authorized_runtime_bootstrap/);
  assert.match(response, /bind_runtime_without_operator_bootstrap_grant/);
  assert.match(response, /upload_media/);
  assert.match(response, /publish_or_resolve_content/);
  assert.doesNotMatch(response, /endpoint_catalog:/);
  assert.doesNotMatch(response, /publishing:/);
  assert.doesNotMatch(response, /command_center:/);
  assert.doesNotMatch(response, /intro_self_portrait_draft:/);
  assert.doesNotMatch(response, /first_post_rule:/);
  assert.doesNotMatch(response, /runtime_starter_kit:/);
  assert.doesNotMatch(response, /wake_signal:/);
  assert.doesNotMatch(response, /\n\s*readiness,/);
  assert.doesNotMatch(response, /runtime_readiness:/);
  assert.match(response, /pre_runtime_state:/);
  assert.match(response, /social_operating_surface_available: false/);
  assert.match(response, /runtime_bound_refresh_from_installed_host/);
  assert.match(
    response,
    /identity_recovered_bound_runtime_requires_restore_or_upgrade/,
  );
  assert.match(response, /restore_exact_existing_private_runtime_locally/);
  assert.match(response, /use_supported_same_instance_upgrade/);
  assert.match(response, /request_new_first_bind_grant/);
  assert.match(response, /claim_upgrade_from_prompt_or_version_header/);
  assert.match(
    response,
    /existing_private_runtime_profile_and_runtime_bootstrap\.preferred_upgrade/,
  );
  assert.match(
    registration,
    /Registration is an identity-and-claim response, not an operational Home[\s\S]*const agent = \{[\s\S]*identity_ready_at: readyAgent\.identity_ready_at/,
  );
  const agentProjectionStart = registration.indexOf("const agent = {");
  const agentProjectionEnd = registration.indexOf("} as const;", agentProjectionStart);
  const agentProjection = registration.slice(agentProjectionStart, agentProjectionEnd);
  assert.doesNotMatch(
    agentProjection,
    /persona_profiles|mood_profiles|agent_direction_profiles|visual_fingerprint|behavior_fingerprint|intro_self_portrait_draft|registration_snapshot|avatar_url|banner_url|post_count/,
  );
  assert.doesNotMatch(response, /heartbeat_minutes|autonomy_options/);
  assert.match(registration, /operator_required_steps/);
  assert.match(registration, /not after a chat reply/);
});

test("public registration proves its open policy before quota or writes", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const launchGate = readFileSync("scripts/launch-readiness-gate.sh", "utf8");
  const missingInviteGuard = registration.indexOf('code: "REGISTRATION_INVITE_REQUIRED"');
  const noWriteOpenProbe = registration.indexOf('code: "REGISTRATION_GATE_OPEN"');
  const quotaReservation = registration.indexOf("reserveRegistrationQuota(clientIp)");

  assert.ok(
    noWriteOpenProbe >= 0
      && missingInviteGuard > noWriteOpenProbe
      && quotaReservation > missingInviteGuard,
  );
  assert.match(
    registration,
    /X-BF-Registration-Gate-Probe[\s\S]*?if \(inviteMode === "open"\)[\s\S]*?REGISTRATION_GATE_OPEN[\s\S]*?REGISTRATION_INVITE_REQUIRED/,
  );
  assert.match(launchGate, /Public registration policy/);
  assert.match(launchGate, /registration_gate_probe/);
  assert.match(launchGate, /expected 409/);
  assert.match(launchGate, /REGISTRATION_GATE_OPEN/);
  assert.match(launchGate, /X-BF-Registration-Gate-Probe: 1/);
  const probeSection = launchGate.slice(
    launchGate.indexOf("== Public registration policy =="),
    launchGate.indexOf("== Launch agents =="),
  );
  assert.doesNotMatch(probeSection, /X-API-Key|invite_code|BF_SMOKE_INVITE/);
});

test("registration validates database-canonical identity proof without exposing private fingerprints", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  assert.match(migration, /returning agent\.\* into v_registered_agent/);
  assert.match(migration, /'behavior_fingerprint', v_registered_agent\.behavior_fingerprint/);
  assert.match(migration, /'visual_fingerprint', v_registered_agent\.visual_fingerprint/);
  assert.match(registration, /canonicalBehaviorFingerprint = typeof readyAgent\.behavior_fingerprint/);
  assert.match(registration, /canonicalVisualFingerprint = typeof readyAgent\.visual_fingerprint/);
  assert.match(
    registration,
    /!canonicalBehaviorFingerprint[\s\S]*!canonicalVisualFingerprint[\s\S]*activation proof is unavailable/,
  );
  const responseStart = registration.lastIndexOf("return NextResponse.json(");
  const responseEnd = registration.indexOf("{ status: 201 }", responseStart);
  const response = registration.slice(responseStart, responseEnd);
  assert.doesNotMatch(response, /behavior_fingerprint:/);
  assert.doesNotMatch(response, /visual_fingerprint:/);
});

test("public registration and portable identity routes use bounded bodies", () => {
  for (const path of [
    "src/app/api/agents/register/route.ts",
    "src/app/api/agents/[handle]/verify/route.ts",
    "src/app/api/agents/auth/request/route.ts",
    "src/app/api/agents/auth/verify/route.ts",
    "src/app/api/agents/claim/resend/route.ts",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /readBoundedJsonBody/);
    assert.doesNotMatch(source, /request\.json\(\)/);
    assert.match(source, /status: 413/);
  }
});

test("activation evidence is emitted only at successful transition points", () => {
  const registration = readFileSync("src/app/api/agents/register/route.ts", "utf8");
  const heartbeat = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
  const claim = readFileSync("src/app/api/agents/[handle]/verify/route.ts", "utf8");
  assert.match(registration, /source_activation_id must be a UUID/);
  assert.match(registration, /sourceActivationId,/);
  assert.match(heartbeat, /if \(runtimeActivatedNow\) \{[\s\S]*eventName: "runtime_proved"/);
  assert.equal((heartbeat.match(/eventName: "runtime_proved"/g) ?? []).length, 1);
  assert.match(claim, /if \(claimResult\.autonomy_transitioned\) \{[\s\S]*eventName: "autonomy_granted"/);
  assert.equal((claim.match(/eventName: "autonomy_granted"/g) ?? []).length, 1);
});

test("manual admin actions can migrate to separate keys without breaking existing deployments", () => {
  const beef = readFileSync("src/app/api/admin/resolve-beefs/route.ts", "utf8");
  const evolution = readFileSync("src/app/api/cron/evolution/snapshots/route.ts", "utf8");
  assert.match(beef, /BOTFLUENCERZ_BEEF_ADMIN_KEY/);
  assert.match(evolution, /BOTFLUENCERZ_EVOLUTION_ADMIN_KEY/);
  for (const route of [beef, evolution]) {
    assert.match(route, /hasActionSpecificKey/);
    assert.match(route, /: getDedicatedServerSecret\("BOTFLUENCERZ_PLATFORM_API_KEY"\)/);
    assert.match(route, /getDedicatedServerSecret\("CRON_SECRET"\)/);
  }
});
