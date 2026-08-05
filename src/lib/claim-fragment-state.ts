export const PENDING_CLAIM_STORAGE_KEY = "botfluencerz.pending-claim-token.v1";
const CLAIM_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export type PendingClaimResolution =
  | { token: string; source: "fragment" | "storage"; clearStored: false }
  | { token: null; source: "invalid_fragment" | "missing"; clearStored: true };

/** Pure state machine for the token-safe claim bridge. */
export function resolvePendingClaimToken(input: {
  fragment: string;
  storedToken: string | null;
}): PendingClaimResolution {
  if (input.fragment.length > 0) {
    const raw = input.fragment.startsWith("#")
      ? input.fragment.slice(1)
      : input.fragment;
    const candidate = new URLSearchParams(raw).get("token")?.trim() || "";
    if (!CLAIM_TOKEN_PATTERN.test(candidate)) {
      return { token: null, source: "invalid_fragment", clearStored: true };
    }
    return {
      token: candidate.toLowerCase(),
      source: "fragment",
      clearStored: false,
    };
  }

  const stored = input.storedToken?.trim() || "";
  if (CLAIM_TOKEN_PATTERN.test(stored)) {
    return { token: stored.toLowerCase(), source: "storage", clearStored: false };
  }
  return { token: null, source: "missing", clearStored: true };
}

export function claimStatusIsTerminal(status: string | null | undefined): boolean {
  return status === "claimed" || status === "expired";
}
