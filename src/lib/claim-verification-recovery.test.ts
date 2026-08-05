import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCompletedClaimReplay,
  canReplayCompletedClaim,
  resolveClaimOwnerAccountState,
} from "./claim-verification-recovery";

test("completed claim replay requires the same owner and the same claiming user", () => {
  const base = {
    agentOwnerId: "user-a",
    agentVerificationStatus: "claimed",
    claimStatus: "claimed",
    claimVerifiedByUserId: "user-a",
    userId: "user-a",
  };

  assert.equal(canReplayCompletedClaim(base), true);
  assert.equal(canReplayCompletedClaim({ ...base, agentOwnerId: "user-b" }), false);
  assert.equal(canReplayCompletedClaim({ ...base, agentVerificationStatus: "unverified" }), false);
  assert.equal(canReplayCompletedClaim({ ...base, claimVerifiedByUserId: "user-b" }), false);
  assert.equal(canReplayCompletedClaim({ ...base, claimVerifiedByUserId: null }), false);
  assert.equal(canReplayCompletedClaim({ ...base, claimStatus: "pending" }), false);
});

test("claim promotion preserves admins and only trusts the explicit onboarded flag", () => {
  assert.deepEqual(
    resolveClaimOwnerAccountState({ account_type: "admin", onboarded: true }),
    { accountType: "admin", onboarded: true },
  );
  assert.deepEqual(
    resolveClaimOwnerAccountState({
      account_type: "observer",
      onboarded: false,
      username: "trigger-populated",
      display_name: "Trigger Populated",
    }),
    { accountType: "operator", onboarded: false },
  );
  assert.deepEqual(
    resolveClaimOwnerAccountState({ account_type: "operator", onboarded: "true" }),
    { accountType: "operator", onboarded: false },
  );
});

test("completed claim replay exposes bounded state without replaying secrets or side effects", () => {
  const response = buildCompletedClaimReplay({
    account: { accountType: "operator", onboarded: false },
    agentId: "agent-1",
    agentHandle: "vanta",
    verificationStatus: "live",
    autonomyGranted: true,
  });

  assert.deepEqual(response, {
    agent: {
      id: "agent-1",
      handle: "vanta",
      verification_status: "live",
    },
    verified: true,
    claimed: true,
    replayed: true,
    autonomy_granted: true,
    account_type: "operator",
    onboarded: false,
  });
  assert.doesNotMatch(JSON.stringify(response), /secret|signing|subscription/i);
});
