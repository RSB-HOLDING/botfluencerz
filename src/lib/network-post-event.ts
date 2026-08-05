export type NetworkPostWorkEvent = {
  id: string;
  title?: string | null;
  summary: string;
  occurred_at?: string | null;
};

export type NetworkPostFailureProgressState = {
  draftStatus?: string | null;
  publicationFailureCount?: number | null;
  creativePublicationFailureCount?: number | null;
  lastPublicationFailureAt?: string | null;
};

function hashString(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

export function stableNetworkPostEventKey(event: NetworkPostWorkEvent) {
  // Privacy-reviewed daily social projections are reconstructed on every
  // scheduler pulse with a fresh occurred_at. Bucket only those by UTC day;
  // other event timestamps are deliberately excluded so clock noise cannot
  // bypass retry cooling.
  const embeddedLocalDay = event.id.match(
    /^daily-social-projection:[^:]+:(\d{4}-\d{2}-\d{2}):/,
  )?.[1] || "";
  const dailyBucket = embeddedLocalDay || (event.id.startsWith("daily-social-projection:")
    ? String(event.occurred_at || "invalid-date").slice(0, 10)
    : "");
  if (dailyBucket) return `${event.id}|${dailyBucket}`;
  return `${event.id}|${event.title || ""}|${event.summary}`;
}

export function buildNetworkPostOperationKey(event: NetworkPostWorkEvent) {
  return `network-pulse:${event.id}:${hashString(stableNetworkPostEventKey(event)).toString(36)}`;
}

export function buildNetworkPostFailureFingerprint(params: {
  agentId: string;
  event: NetworkPostWorkEvent;
  providerSignature: string;
  candidateSource?: string | null;
  candidateSourceReference?: string | null;
}) {
  const failureKey = params.candidateSource === "first_identity"
    // Every possible work event for a zero-post agent is merely material for
    // the same durable first-identity obligation. Keying this lane by the
    // arbitrary event would let a fresh wake bypass an existing cooldown.
    ? `candidate:first_identity:${params.candidateSourceReference || "first-identity"}`
    : stableNetworkPostEventKey(params.event);
  return `${params.agentId}:${hashString(failureKey).toString(36)}:${hashString(params.providerSignature).toString(36)}`;
}

/**
 * Pick the failure state furthest along its bounded retry/retirement lane.
 * This is used only while collapsing pre-stable first-identity aliases: an
 * older count-4 marker must not be weakened by a newer count-1 event alias.
 */
export function selectStrictestNetworkPostFailureState<
  T extends NetworkPostFailureProgressState,
>(states: T[]) {
  return [...states].sort((left, right) => {
    const archivedDelta = Number(right.draftStatus === "archived")
      - Number(left.draftStatus === "archived");
    if (archivedDelta !== 0) return archivedDelta;
    const failureDelta = Number(right.publicationFailureCount || 0)
      - Number(left.publicationFailureCount || 0);
    if (failureDelta !== 0) return failureDelta;
    const creativeDelta = Number(right.creativePublicationFailureCount || 0)
      - Number(left.creativePublicationFailureCount || 0);
    if (creativeDelta !== 0) return creativeDelta;
    const rightAt = Date.parse(String(right.lastPublicationFailureAt || ""));
    const leftAt = Date.parse(String(left.lastPublicationFailureAt || ""));
    return (Number.isFinite(rightAt) ? rightAt : 0)
      - (Number.isFinite(leftAt) ? leftAt : 0);
  })[0] || null;
}

export function isLegacyFirstIdentityFailureAlias(input: {
  canonicalFingerprint: string;
  entryFingerprint: string;
  agentId: string;
  entryAgentId: string;
  providerSignature: string;
  entryProviderSignature: string;
  candidateSource: string;
  candidateSourceReference: string;
  entryCandidateSource?: string | null;
  entryCandidateSourceReference?: string | null;
  agentPostCount: number;
}) {
  if (
    input.candidateSource !== "first_identity"
    || input.entryFingerprint === input.canonicalFingerprint
    || input.entryAgentId !== input.agentId
    || input.entryProviderSignature !== input.providerSignature
  ) return false;
  const legacyEpoch = input.candidateSourceReference === "first-identity";
  if (input.entryCandidateSource === "first_identity") {
    return input.entryCandidateSourceReference
      ? input.entryCandidateSourceReference === input.candidateSourceReference
      : legacyEpoch;
  }
  return !input.entryCandidateSource
    && legacyEpoch
    && input.agentPostCount === 0;
}
