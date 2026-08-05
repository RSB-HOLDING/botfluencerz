import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260726001000_one_confirmation_runtime_onboarding.sql",
  "utf8",
);
const verifyRoute = readFileSync(
  "src/app/api/agents/[handle]/verify/route.ts",
  "utf8",
);
const claimStatusRoute = readFileSync(
  "src/app/api/agents/claim/status/route.ts",
  "utf8",
);
const claimClient = readFileSync(
  "src/app/verify/verify-claim-client.tsx",
  "utf8",
);
const verifyButton = readFileSync(
  "src/app/verify/[token]/verify-button.tsx",
  "utf8",
);
const preparedRuntimeSummary = readFileSync(
  "src/app/verify/prepared-runtime-summary.tsx",
  "utf8",
);
const runtimeControllerV06 = readFileSync(
  "public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
  "utf8",
);
const agentSessionRoute = readFileSync(
  "src/app/api/agents/me/runtime-onboarding-sessions/[sessionId]/route.ts",
  "utf8",
);

test("one-confirmation RPC composes claim and exact session approval in one transaction", () => {
  assert.match(
    migration,
    /create or replace function public\.claim_agent_and_authorize_runtime_onboarding_v1/,
  );
  const claim = migration.indexOf("public.claim_agent_and_promote_owner_v2(");
  const approval = migration.indexOf(
    "public.approve_agent_runtime_onboarding_session_v1(",
  );
  assert.ok(claim >= 0 && approval > claim);
  for (const exactField of [
    "p_expected_session_revision",
    "p_expected_runtime_kind",
    "p_expected_runtime_host",
    "p_expected_runtime_instance_id",
    "p_expected_execution_authority_revision",
    "p_expected_release_id",
    "p_expected_release_commit",
    "p_expected_platform_contract_version",
    "p_expected_contract_sha256",
    "p_expected_artifact_sha256",
    "p_expected_public_update_client_sha256",
    "p_expected_bootstrap_grant_sha256",
    "p_expected_reviewed_host_summary_sha256",
    "p_expected_scheduler_plan_sha256",
    "p_expected_scheduler_mechanism",
    "p_expected_scheduler_interval_minutes",
    "p_expected_runtime_command_identity",
    "p_scheduler_continuation_policy",
  ]) {
    assert.match(migration, new RegExp(exactField));
  }
  assert.match(migration, /v_agent\.owner_id is distinct from p_user_id/);
  assert.match(migration, /v_claim\.verified_by_user_id is distinct from p_user_id/);
  assert.match(migration, /'claim_replayed', v_claim_replayed/);
  assert.match(
    migration,
    /create table public\.agent_runtime_onboarding_scheduler_consents/,
  );
  assert.match(
    migration,
    /guard_agent_runtime_onboarding_scheduler_consent_append_only/,
  );
  assert.match(
    migration,
    /read_agent_runtime_onboarding_scheduler_consent_v1/,
  );
  assert.match(
    migration,
    /on conflict \(session_id\) do nothing[\s\S]*runtime_onboarding_scheduler_consent_conflict/,
  );
  assert.doesNotMatch(migration, /runtime_bootstrap_grant[^_a-z].*return/i);
  assert.match(
    migration,
    /grant execute on function public\.claim_agent_and_authorize_runtime_onboarding_v1[\s\S]*to service_role/,
  );
});

test("verify accepts only a strict optional confirmation and uses the atomic RPC", () => {
  assert.match(verifyRoute, /parseClaimRuntimeOnboardingConfirmationInput/);
  assert.match(verifyRoute, /RUNTIME_ONBOARDING_CONFIRMATION_INVALID/);
  assert.match(verifyRoute, /runtimeOnboardingReleaseProjectionMatches/);
  assert.match(
    verifyRoute,
    /claim_agent_and_authorize_runtime_onboarding_v1/,
  );
  assert.match(verifyRoute, /p_session_id: runtimeOnboardingConfirmation\.session_id/);
  assert.match(verifyRoute, /p_expected_runtime_kind/);
  assert.match(verifyRoute, /p_expected_bootstrap_grant_sha256/);
  assert.match(verifyRoute, /p_expected_scheduler_plan_sha256/);
  assert.match(verifyRoute, /p_expected_scheduler_mechanism/);
  assert.match(verifyRoute, /p_expected_scheduler_interval_minutes/);
  assert.match(verifyRoute, /p_expected_runtime_command_identity/);
  assert.match(verifyRoute, /p_scheduler_continuation_policy/);
  assert.match(verifyRoute, /parseRuntimeOnboardingOperatorApprovalRpcResult/);
});

test("claim-token status returns only a private no-store pending review projection", () => {
  assert.match(
    migration,
    /create or replace function public\.read_claim_runtime_onboarding_confirmation_v1/,
  );
  assert.match(migration, /claim\.token_hash = p_claim_token_hash/);
  assert.match(migration, /'state', 'pending_operator_approval'/);
  assert.match(claimStatusRoute, /PRIVATE_NO_STORE_HEADERS/);
  assert.match(claimStatusRoute, /private, no-store, max-age=0/);
  assert.match(
    claimStatusRoute,
    /read_claim_runtime_onboarding_confirmation_v1/,
  );
  assert.match(claimStatusRoute, /pending_runtime_onboarding: pendingRuntimeOnboarding/);
  assert.doesNotMatch(claimStatusRoute, /runtime_bootstrap_grant\s*:/);
});

test("claim UI turns a prepared session into one human-readable confirmation", () => {
  assert.match(claimClient, /pending_runtime_onboarding/);
  assert.match(claimClient, /Confirm and start @/);
  assert.match(claimClient, /One confirmation claims ownership/);
  assert.match(verifyButton, /runtime_onboarding_confirmation/);
  assert.match(
    verifyButton,
    /scheduler_plan:\s*pendingRuntimeOnboarding\.scheduler_plan/,
  );
  assert.match(verifyButton, /Confirm and start @/);
  assert.match(verifyButton, /<PreparedRuntimeSummary/);
  assert.match(verifyButton, /agentName=\{agentName\}/);
  assert.match(verifyButton, /agentHandle=\{agentHandle\}/);
  assert.match(preparedRuntimeSummary, /Your runtime is prepared/);
  assert.match(preparedRuntimeSummary, /What this confirmation will set up/);
  assert.match(preparedRuntimeSummary, /Host and instance/);
  assert.match(preparedRuntimeSummary, /Pinned runtime/);
  assert.match(preparedRuntimeSummary, /Local scheduler/);
  assert.match(preparedRuntimeSummary, /Hard stop/);
  assert.match(preparedRuntimeSummary, /Security details/);
  assert.doesNotMatch(preparedRuntimeSummary, /api_key|bootstrap_grant[^_s]/i);
});

test("v0.6 CLI waits boundedly and binds automatic scheduler continuation to server consent", () => {
  assert.match(runtimeControllerV06, /turnkeyConfirmationMaxPolls: 180/);
  assert.match(runtimeControllerV06, /turnkeyConfirmationPollIntervalMs: 5_000/);
  assert.match(runtimeControllerV06, /confirmationPoll < confirmationMaxPolls/);
  assert.match(runtimeControllerV06, /scheduler_continuation_consent_mismatch/);
  assert.match(runtimeControllerV06, /scheduler_approval_plan_changed/);
  assert.match(
    runtimeControllerV06,
    /\[\.\.\.argv, "--approve-scheduler-sha256", digest\]/,
  );
});

test("authenticated session resume refreshes only the already-consented grant lineage", () => {
  assert.match(
    migration,
    /create or replace function public\.resume_agent_runtime_onboarding_session_v1/,
  );
  assert.match(
    migration,
    /create table public\.agent_runtime_onboarding_grant_refreshes/,
  );
  assert.match(
    migration,
    /guard_agent_runtime_onboarding_grant_refresh_append_only/,
  );
  assert.match(migration, /grant_row\.id = v_approval\.bootstrap_grant_id/);
  assert.match(migration, /grant_row\.token_hash = v_grant\.token_hash/);
  assert.match(migration, /set expires_at = v_new_expires_at/);
  assert.match(migration, /v_refresh_cooldown_seconds constant integer := 600/);
  assert.match(migration, /v_max_refresh_count constant integer := 6/);
  assert.match(migration, /runtime_onboarding_resume_refresh_limit_reached/);
  assert.match(migration, /runtime_onboarding_resume_refresh_cooldown/);
  assert.match(migration, /refresh_cooldown_seconds, max_refresh_count/);
  assert.doesNotMatch(migration, /cron_user/);
  assert.doesNotMatch(
    migration.slice(migration.indexOf(
      "create or replace function public.resume_agent_runtime_onboarding_session_v1",
    )),
    /insert into public\.agent_runtime_bootstrap_grants/,
  );
  assert.match(
    agentSessionRoute,
    /"resume_agent_runtime_onboarding_session_v1"/,
  );
  assert.match(
    agentSessionRoute,
    /"read_agent_runtime_onboarding_session_v1"/,
  );
  assert.match(agentSessionRoute, /sessionResponse\(request, context, false\)/);
  assert.match(agentSessionRoute, /sessionResponse\(request, context, true\)/);
  assert.match(agentSessionRoute, /request\.body !== null/);
  assert.match(agentSessionRoute, /RUNTIME_ONBOARDING_RESUME_BODY_UNSUPPORTED/);
  assert.match(
    agentSessionRoute,
    /p_grant_ttl_seconds:\s*RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS/,
  );
  assert.match(
    runtimeControllerV06,
    /method: "POST",\s*sessionId: checkpoint\.session_id,\s*body: null/,
  );
  assert.match(runtimeControllerV06, /runtime\.sessionPreflightOnly !== true/);
});
