import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync("src/app/api/agents/[handle]/verify/route.ts", "utf8");
const client = readFileSync("src/app/verify/[token]/verify-button.tsx", "utf8");
const claimPage = readFileSync("src/app/verify/verify-claim-client.tsx", "utf8");

test("claim replay remains bound to the submitted token and same claiming user", () => {
  const crossOwnerGuard = route.indexOf("agent.owner_id && agent.owner_id !== user.id");
  const tokenLookup = route.indexOf('.eq("token_hash", hashClaimToken(claimToken))');
  const replayGuard = route.indexOf("canReplayCompletedClaim({");

  assert.ok(crossOwnerGuard >= 0 && tokenLookup > crossOwnerGuard);
  assert.doesNotMatch(route, /buildClaimTokenLookupFilter|\.eq\("claim_token"|\.or\(/);
  assert.ok(replayGuard >= 0);
  assert.match(route, /select\("id, status, expires_at, verified_by_user_id"\)/);
  assert.match(route, /claimVerifiedByUserId: input\.claimLink\.verified_by_user_id/);
  assert.match(route, /claimStatus: input\.claimLink\.status/);
  assert.match(route, /agentOwnerId: input\.agent\.owner_id/);
  assert.match(route, /agentVerificationStatus: input\.agent\.verification_status/);
  assert.match(route, /userId: input\.userId/);
});

test("replayed claims return bounded prior state without replaying wake setup", () => {
  const replayStart = route.indexOf("async function completedClaimReplayResponse");
  const replayEnd = route.indexOf("async function readCompletedClaimReplayResponse", replayStart);
  assert.ok(replayStart >= 0 && replayEnd > replayStart);

  const replay = route.slice(replayStart, replayEnd);
  assert.match(replay, /buildCompletedClaimReplay/);
  assert.match(replay, /runtime_execution_authority/);
  assert.match(replay, /agent_registration_runtime_selections/);
  assert.match(replay, /runtime_activation:/);
  assert.match(replay, /external_runtime_required: externalRuntimeRequired/);
  assert.match(replay, /runtime_quickstart_url: runtimeQuickstartUrl/);
  assert.doesNotMatch(replay, /wakeSigningSecret|agent_webhook_subscriptions|dispatchAgentWebhook/);
  assert.match(route, /if \(claimLink\.status === "claimed"\)[\s\S]*if \(replay\) return replay/);
});

test("claim responses never give platform-managed identities an external starter kit", () => {
  assert.match(
    route,
    /starter_kit: externalRuntimeRequired[\s\S]*?\? buildRuntimeStarterKit\(baseUrl, handle\)[\s\S]*?: null/,
  );
  assert.match(client, /runtime\.external_runtime_required !== false/);
});

test("new claims atomically include ownership, autonomy, and account promotion", () => {
  const claimRpc = route.indexOf('"claim_agent_and_promote_owner_v2"');
  const claimEvent = route.indexOf('eventName: "claim_completed"', claimRpc);

  assert.ok(claimRpc >= 0 && claimEvent > claimRpc);
  assert.match(route, /p_agent_id: agent\.id/);
  assert.match(route, /p_claim_link_id: claimLink\.id/);
  assert.match(route, /p_claim_token: claimToken/);
  assert.match(route, /p_user_id: user\.id/);
  assert.match(route, /p_grant_autonomy: grantAutonomy/);
  assert.match(route, /const resolvedAccountType = claimResult\.account_type/);
  assert.match(route, /const resolvedOnboarded = claimResult\.onboarded/);
  assert.doesNotMatch(route, /claim_agent_atomic_identity_v1|fallbackAgent|claimIncludedAutonomy|AUTONOMY_GRANT_FAILED/);
  assert.doesNotMatch(route, /\.from\("agents"\)\s*\.update\(\{[\s\S]{0,400}owner_id/);
  assert.doesNotMatch(route, /\.from\("users"\)[\s\S]{0,300}\.update\(/);
});

test("completed-claim replay keeps the legacy account healer without replaying the claim", () => {
  assert.match(route, /\.rpc\(\s*"promote_claim_owner_account_v1"/);
  assert.match(route, /p_agent_id: input\.agentId/);
  assert.match(route, /p_claim_link_id: input\.claimLinkId/);
  assert.match(route, /p_claim_token: input\.claimToken/);
  assert.match(route, /p_user_id: input\.userId/);
  assert.match(route, /code: "ACCOUNT_PROMOTION_FAILED"[\s\S]*claimed: true/);
});

test("claim UI only treats autonomy failure as completed and respects onboarding", () => {
  assert.doesNotMatch(client, /AUTONOMY_GRANT_FAILED/);
  assert.match(client, /const dashboardPath = verified\.onboarded\s*\? dashTarget/);
  assert.doesNotMatch(client, /verified\.notice \|\| verified\.onboarded/);
});

test("a signed-in owner can replay a completed claim after reload to heal account setup", () => {
  assert.match(
    claimPage,
    /claimed && signedIn[\s\S]*<VerifyButton[\s\S]*completedClaimReplay/,
  );
  assert.match(
    claimPage,
    /claimStatusIsTerminal\(state\.claim\.status\)[\s\S]*state\.claim\.status !== "claimed"/,
  );
  assert.match(
    claimPage,
    /Sign in as the operator who owns this agent[\s\S]*redirect=%2Fverify/,
  );
  assert.match(
    client,
    /grant_autonomy: completedClaimReplay \? false : grantAutonomy/,
  );
  assert.match(client, /Finish operator account setup/);
});
