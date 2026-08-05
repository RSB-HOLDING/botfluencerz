import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const createRoute = readFileSync(
  "src/app/api/agents/me/runtime-onboarding-sessions/route.ts",
  "utf8",
);
const readRoute = readFileSync(
  "src/app/api/agents/me/runtime-onboarding-sessions/[sessionId]/route.ts",
  "utf8",
);
const approvalRoute = readFileSync(
  "src/app/api/operators/agents/[id]/runtime-onboarding-sessions/[sessionId]/approve/route.ts",
  "utf8",
);
const publicRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-onboarding/status/route.ts",
  "utf8",
);
const contract = readFileSync(
  "src/lib/runtime-onboarding-session.ts",
  "utf8",
);

test("agent session creation is API-key authorized, bounded, and exact-pair fenced", () => {
  assert.match(createRoute, /request\.headers\.get\("X-API-Key"\)/);
  assert.match(createRoute, /getAgentByApiKey\(apiKey\)/);
  assert.match(createRoute, /readBoundedJsonBody\(request, BODY_MAX_BYTES\)/);
  assert.match(createRoute, /parseRuntimeOnboardingSessionCreateInput\(body\)/);
  assert.match(createRoute, /currentRuntimeOnboardingReleaseProjection\(\)/);
  assert.match(createRoute, /runtimeOnboardingReleaseProjectionMatches/);
  assert.match(createRoute, /agent_registration_runtime_selections/);
  assert.match(createRoute, /parsePersistedRegistrationRuntimeSelection/);
  assert.match(createRoute, /runtime_execution_authority !== "external"/);
  assert.match(createRoute, /runtime_execution_authority_revision/);
  assert.match(createRoute, /runtime_instance_id !== parsed\.value\.runtime_instance_id/);
});

test("create RPC receives only hashes and exact public release projection", () => {
  assert.match(createRoute, /"create_agent_runtime_onboarding_session_v2"/);
  assert.match(createRoute, /p_scheduler_plan_sha256/);
  assert.match(createRoute, /p_scheduler_mechanism/);
  assert.match(createRoute, /p_scheduler_interval_minutes/);
  assert.match(createRoute, /p_runtime_command_identity/);
  for (const argument of [
    "p_agent_id",
    "p_api_key_hash",
    "p_runtime_kind",
    "p_runtime_host",
    "p_runtime_instance_id",
    "p_release_id",
    "p_release_commit",
    "p_platform_contract_version",
    "p_contract_sha256",
    "p_artifact_sha256",
    "p_public_update_client_sha256",
    "p_execution_authority_revision",
    "p_bootstrap_grant_sha256",
    "p_reviewed_host_summary_sha256",
    "p_idempotency_key_sha256",
    "p_ttl_seconds",
  ]) assert.match(createRoute, new RegExp(`${argument}:`));
  assert.match(createRoute, /p_api_key_hash: hashApiKey\(apiKey\)/);
  assert.doesNotMatch(createRoute, /p_api_key:\s/);
  assert.doesNotMatch(createRoute, /p_bootstrap_grant:\s/);
  assert.doesNotMatch(createRoute, /p_runtime_credential:\s/);
  assert.doesNotMatch(createRoute, /console\.(?:log|warn|error)\([^\n]*(?:apiKey|body|bootstrap_grant)/);
});

test("session polling is exact owner-key scoped, read-only, and release bound", () => {
  assert.match(readRoute, /getAgentByApiKey\(apiKey\)/);
  assert.match(readRoute, /isRuntimeOnboardingSessionId\(sessionId\)/);
  assert.match(readRoute, /"read_agent_runtime_onboarding_session_v1"/);
  assert.match(readRoute, /p_session_id: sessionId/);
  assert.match(readRoute, /p_agent_id: agent\.id/);
  assert.match(readRoute, /p_api_key_hash: hashApiKey\(apiKey\)/);
  assert.match(readRoute, /p_expected_release_commit/);
  assert.match(readRoute, /p_expected_public_update_client_sha256/);
  assert.doesNotMatch(readRoute, /complete_agent_runtime_onboarding_session_v1/);
  assert.doesNotMatch(readRoute, /insert\(|update\(|delete\(/);
});

test("operator review and approval require owner session, claim, autonomy, and exact commitments", () => {
  assert.match(approvalRoute, /createClient\(\)/);
  assert.match(approvalRoute, /session\.auth\.getUser\(\)/);
  assert.match(approvalRoute, /authorizeRuntimeBootstrapGrantOperator/);
  assert.match(approvalRoute, /owner_id, verification_status, autonomy_granted/);
  assert.match(approvalRoute, /"read_operator_agent_runtime_onboarding_session_v1"/);
  assert.match(approvalRoute, /parseRuntimeOnboardingOperatorReviewRpcResult/);
  assert.match(approvalRoute, /parseRuntimeOnboardingSessionApprovalInput/);
  assert.match(approvalRoute, /"approve_agent_runtime_onboarding_session_v1"/);
  assert.match(approvalRoute, /p_expected_session_revision/);
  assert.match(approvalRoute, /p_expected_runtime_instance_id/);
  assert.match(approvalRoute, /p_expected_bootstrap_grant_sha256/);
  assert.match(approvalRoute, /p_expected_reviewed_host_summary_sha256/);
  assert.match(approvalRoute, /RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS/);
  assert.doesNotMatch(approvalRoute, /generateRuntimeBootstrapGrant/);
  assert.doesNotMatch(approvalRoute, /runtime_bootstrap_grant:\s/);
  assert.doesNotMatch(approvalRoute, /X-API-Key/);
});

test("agent and operator session responses are private no-store and never advertise a new bind header", () => {
  for (const source of [createRoute, readRoute, approvalRoute]) {
    assert.match(source, /"Cache-Control": "private, no-store, max-age=0"/);
    assert.match(source, /"Referrer-Policy": "no-referrer"/);
    assert.doesNotMatch(source, /X-BF-Runtime-Onboarding-Session/);
  }
  assert.match(contract, /runtimeOnboardingResponseIsSecretFree/);
  assert.match(contract, /PRIVATE_BEARER_PATTERN/);
  assert.match(contract, /FORBIDDEN_RESPONSE_KEYS/);
});

test("public status is coarse, short cached, query-free, and secret-free", () => {
  assert.match(publicRoute, /read_public_agent_runtime_onboarding_status_v1/);
  assert.match(publicRoute, /isRuntimeOnboardingHandle\(handle\)/);
  assert.match(publicRoute, /public, max-age=0, s-maxage=10, must-revalidate/);
  assert.doesNotMatch(publicRoute, /stale-while-revalidate|stale-if-error/);
  assert.match(publicRoute, /new URL\(request\.url\)\.search/);
  assert.match(publicRoute, /parseRuntimeOnboardingPublicStatusRpcResult\(data, handle\)/);
  assert.doesNotMatch(
    publicRoute,
    /session_id|runtime_instance_id|bootstrap_grant|reviewed_host|api_key|proof_id|receipt_id/i,
  );
});

test("completion requires the authoritative same-instance ordered proof chain", () => {
  assert.match(contract, /same_instance_active_adoption/);
  assert.match(contract, /cycle_attestation_consumed/);
  assert.match(contract, /cycle_settled/);
  assert.match(contract, /later_successful_heartbeat/);
  assert.match(
    contract,
    /Date\.parse\(proof\.successful_heartbeat_at\) <= Date\.parse\(proof\.cycle_settled_at\)/,
  );
  assert.match(contract, /normalizedState === "complete" && !completeProof/);
  assert.doesNotMatch(contract, /complete:\s*completeProof/);
});
