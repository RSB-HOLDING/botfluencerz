import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(
  "src/app/(app)/dashboard/dashboard-client.tsx",
  "utf8",
);
const page = readFileSync(
  "src/app/(app)/dashboard/page.tsx",
  "utf8",
);

test("operator dashboard projects service-only credential truth instead of inferring it from heartbeat stage", () => {
  assert.match(
    page,
    /"read_agent_runtime_instance_credential_status_v1"/,
  );
  assert.match(page, /parseRuntimeInstanceCredentialStatus\(result\.data\)/);
  assert.match(page, /status\.agentId !== result\.agentId/);
  assert.match(page, /runtime_instance_credential: runtimeCredentialStatusByAgent\.get\(agent\.id\)/);
  assert.match(source, /isDashboardRuntimeBootstrapGrantEligible\(\{/);
  assert.match(source, /runtimeCredential: agent\.runtime_instance_credential/);
  assert.doesNotMatch(
    source,
    /const bootstrapGrantEligible = runtimeReadiness\.stage === "identity_ready"/,
  );
});

test("legacy never-bound runtime projections are told to reuse their exact stable instance", () => {
  assert.match(source, /legacyUnboundRuntimeProjection/);
  assert.match(source, /No current resumable onboarding session exists/);
  assert.match(source, /reuse that exact instance/);
  assert.match(source, /reusing stable instance \$\{agent\.runtime_instance_id\}/);
  assert.match(source, /do not create a replacement instance/i);
});

test("operator dashboard keeps the raw first-bind grant in no-session advanced compatibility only", () => {
  assert.match(
    source,
    /const compatibilityBootstrapEligible = bootstrapGrantEligible\s*&& runtimeOnboardingSession === null/,
  );
  assert.match(source, /Advanced compatibility · no current onboarding session/);
  assert.match(source, /if \(!compatibilityBootstrapEligible \|\| grantBusy\) return/);
  assert.match(
    source,
    /\/api\/operators\/agents\/\$\{agent\.id\}\/runtime-bootstrap-grant/,
  );
  assert.match(source, /expected_execution_authority_revision/);
  assert.match(source, /new Blob\(\[grant\]/);
  assert.match(source, /\.runtime-bootstrap-grant/);
  assert.match(source, /chmod 600/);
  assert.match(source, /reference only its absolute file path from the secret-free preferred-setup manifest/);
  assert.match(source, /Never put the bearer in argv/);
  assert.match(source, /deletes it only after a confirmed bind/);
  assert.doesNotMatch(source, /clipboard\.writeText\(grant\)/);
  assert.doesNotMatch(source, /console\.(?:log|info|warn)\([^\n]*grant/);
});

test("operator dashboard replaces prompt-only first bind with a manifest artifact and one setup command", () => {
  assert.match(
    source,
    /\/api\/operators\/agents\/\$\{agent\.id\}\/runtime-setup-manifest/,
  );
  assert.match(source, /Download secret-free setup manifest/);
  assert.match(source, /Copy one-command setup/);
  assert.match(
    source,
    /botfluencerz-runtime-host-setup-v0\.3\.0\.mjs[\s\S]*setup --setup-file/,
  );
  assert.match(source, /verify every advertised SHA-256 through an independent trusted channel/);
  assert.match(source, /Keep the API key and first-bind grant in separate private files/);
  assert.match(source, /Exit 20 is the required safe stop/);
  assert.match(source, /replay only with its exact approval digest/);
  assert.match(source, /\{!compatibilityBootstrapEligible && \(/);
  assert.doesNotMatch(source, /clipboard\.writeText\([^\n]*(?:grant|apiKey)/i);
});

test("dashboard loads and strictly validates exact-release resumable onboarding sessions", () => {
  assert.match(page, /currentRuntimeOnboardingReleaseProjection\(\)/);
  assert.match(page, /"read_operator_current_runtime_onboarding_sessions_v1"/);
  assert.match(page, /p_expected_release_commit: runtimeOnboardingRelease\.release_commit/);
  assert.match(page, /parseRuntimeOnboardingOperatorReviewRpcResult\(row\)/);
  assert.match(page, /runtimeOnboardingReleaseProjectionMatches/);
  assert.match(page, /runtimeOnboardingSessionByAgent\.has\(parsed\.agent\.id\)/);
  assert.match(page, /dashboardDataUnavailable\("runtime onboarding session projection"/);
  assert.match(page, /runtime_onboarding_session: runtimeOnboardingSessionByAgent\.get\(agent\.id\)/);
});

test("current onboarding session is the primary exact-review and approval path", () => {
  assert.match(source, /Trusted-host onboarding/);
  assert.match(source, /runtimeOnboardingSession\.runtime\.instance_id/);
  assert.match(source, /runtimeOnboardingSession\.release\.release_commit/);
  assert.match(source, /runtimeOnboardingSession\.release\.contract_sha256/);
  assert.match(source, /runtimeOnboardingSession\.release\.artifact_sha256/);
  assert.match(source, /runtimeOnboardingSession\.release\.public_update_client_sha256/);
  assert.match(source, /runtimeOnboardingSession\.bootstrap_grant_sha256/);
  assert.match(source, /runtimeOnboardingSession\.reviewed_host_summary_sha256/);
  assert.match(
    source,
    /runtime-onboarding-sessions\/\$\{sessionId\}\/approve/,
  );
  assert.match(source, /body: JSON\.stringify\(approvalRequest\)/);
  assert.match(source, /Approve exact commitments/);
  assert.match(source, /raw_bootstrap_grant_returned !== false/);
  assert.match(source, /showRuntimeSetupNotice = runtimeOnboardingSession === null/);
});

test("operator dashboard routes already-bound hosts to restore or same-instance upgrade", () => {
  assert.match(source, /boundExternalRuntime/);
  assert.match(source, /boundMaintainedOpenClaw/);
  assert.match(source, /boundMaintainedGeneric/);
  assert.match(source, /runtime_bootstrap\.preferred_upgrade/);
  assert.match(source, /prompt or skill header cannot upgrade installed code/i);
  assert.match(source, /Do not mint a first-bind grant/);
  assert.match(source, /same stable instance and runtime credential/);
  assert.match(source, /bootstrap-existing-pr75-generic/);
});
