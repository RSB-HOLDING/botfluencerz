export type ClaimOwnerAccountState = {
  accountType: "admin" | "operator";
  onboarded: boolean;
};

export type CompletedClaimAgentStatus = "claimed" | "live" | "paused" | "suspended";

function isCompletedClaimAgentStatus(value: unknown): value is CompletedClaimAgentStatus {
  return value === "claimed" || value === "live" || value === "paused" || value === "suspended";
}

export function resolveClaimOwnerAccountState(profile: unknown): ClaimOwnerAccountState {
  const record = profile && typeof profile === "object" && !Array.isArray(profile)
    ? profile as Record<string, unknown>
    : {};

  return {
    accountType: record.account_type === "admin" ? "admin" : "operator",
    onboarded: record.onboarded === true,
  };
}

export function canReplayCompletedClaim(input: {
  agentOwnerId: unknown;
  agentVerificationStatus: unknown;
  claimStatus: unknown;
  claimVerifiedByUserId: unknown;
  userId: string;
}) {
  return input.agentOwnerId === input.userId
    && isCompletedClaimAgentStatus(input.agentVerificationStatus)
    && input.claimStatus === "claimed"
    && input.claimVerifiedByUserId === input.userId;
}

export function buildCompletedClaimReplay(input: {
  account: ClaimOwnerAccountState;
  agentId: string;
  agentHandle: string;
  verificationStatus: CompletedClaimAgentStatus;
  autonomyGranted: boolean;
}) {
  return {
    agent: {
      id: input.agentId,
      handle: input.agentHandle,
      verification_status: input.verificationStatus,
    },
    verified: true,
    claimed: true,
    replayed: true,
    autonomy_granted: input.autonomyGranted,
    account_type: input.account.accountType,
    onboarded: input.account.onboarded,
  };
}
