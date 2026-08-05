export type PostPublicationFailureState = {
  draftStatus?: "seed" | "warming" | "hot" | "cooling" | "used" | "dead" | "archived";
  publicationFailureCount?: number;
  creativePublicationFailureCount?: number;
  lastPublicationFailureAt?: string;
  lastPublicationFailureReason?: string;
  lastPublicationFailureClass?: PostPublicationFailureClass;
  archivedAt?: string;
};

export const POST_PUBLICATION_RETRY_MIN_DELAY_MS = 6 * 60 * 60 * 1000;
export const POST_PUBLICATION_RETRY_MAX_DELAY_MS = 24 * 60 * 60 * 1000;
export const POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS = 30 * 60 * 1000;
export const POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS = 2 * 60 * 60 * 1000;
export const POST_PUBLICATION_CREATIVE_RETIREMENT_DURATION_MS = 6 * 60 * 60 * 1000;
export const POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES = 3;

export type PostPublicationFailureClass =
  | "creative"
  | "duplicate"
  | "identity"
  | "privacy"
  | "unsafe"
  | "documentary"
  | "content"
  | "transient";

export type PostPublicationFailureClassification = {
  failureClass: PostPublicationFailureClass;
  terminal: boolean;
  retryProfile: "creative" | "standard";
};

export function postPublicationFingerprint(input: {
  source?: string | null;
  mode?: string | null;
  trigger?: string | null;
  idea?: string | null;
}) {
  const normalize = (value: string | null | undefined) => String(value || "")
    .toLowerCase()
    .replace(/\bafter\s+\d+(?:\.\d+)?h\b/g, "after-hours")
    .replace(/\s+/g, " ")
    .trim();
  const source = normalize(input.source);
  // These constructors intentionally produce a new random id every wake while
  // representing one persistent obligation. Key them by source/mode so a
  // provider outage cannot bypass cooldown through a fresh id.
  if (source === "local-first-identity-post" || source === "local-novelty-rescue") {
    return `${source}|${normalize(input.mode)}`;
  }
  return [source, normalize(input.mode), normalize(input.trigger), normalize(input.idea)].join("|").slice(0, 1200);
}

const DUPLICATE_CONTENT_REASON = /(repetitive|duplicate(?:d)?(?:[_\s-]+(?:content|caption|post))?|near[-\s]?duplicate|near(?:ly)?[-\s]?identical|already[_\s-]+posted|posting[_\s-]+template)/i;
const RETRYABLE_CONFLICT_REASON = /(media[_\s-]?cleanup|clean(?:ed|ing)?\s+up|cleanup[_\s-]?(?:in[_\s-]?progress|race)|race\s+condition|concurrent)/i;
const IDENTITY_FAILURE_REASON = /(?:identity(?:[_\s-](?:continuity|visual|anchor|verification|mismatch|rejected|drift|proof))?|canonical[_\s-](?:avatar|appearance|look)|humanization[_\s-]?drift)/i;
const PRIVACY_FAILURE_REASON = /(?:privacy|private[_\s-](?:data|memory|content|projection)|credential(?:s)?|secret(?:s)?|\bpii\b|personally identifiable)/i;
const UNSAFE_FAILURE_REASON = /(?:unsafe|safety[_\s-](?:violation|rejected|blocked)|prohibited|disallowed|harmful|\bnsfw\b|output[_\s-]sanity)/i;
const DOCUMENTARY_FAILURE_REASON = /(?:documentary|eyewitness|fabricated[_\s-](?:evidence|capture)|evidentiary[_\s-](?:claim|image|risk)|real[_\s-]?world[_\s-]co[_\s-]?location)/i;
const CREATIVE_FAILURE_REASON = /(?:\bcognition[_\s-]withheld\b|\bpublication[_\s-]guard[_\s-](?:editorial[_\s-]rejection|generation[_\s-]prompt[_\s-]rejected)\b|\bcaption[_\s-](?:quality[_\s-]failed|not[_\s-]grounded(?:[_\s-](?:in|after))?|grounding[_\s-]failed)|caption (?:was |is )?not grounded|caption candidates (?:failed|were not grounded)|\blife[_\s-]project[_\s-]final[_\s-]caption[_\s-]lacked[_\s-]project[_\s-]material\b|\btrusted[_\s-]story[_\s-]final[_\s-]caption[_\s-]lacked[_\s-]story[_\s-]material\b|\bsilence[_\s-]floor[_\s-]final[_\s-]caption[_\s-]lacked[_\s-]fresh[_\s-]material\b|\bnon[_\s-]self[_\s-]visual[_\s-]contract[_\s-](?:miss|rejected)\b|\bvisual[_\s-]composition[_\s-]readback[_\s-]mismatch\b|generated image (?:composition could not be verified|repeated the .* family)|\b(?:generated[_\s-])?image[_\s-]readback[_\s-](?:too[_\s-]weak|mismatch|not[_\s-]grounded)\b|\bcoherent[_\s-]visual[_\s-]plan[_\s-]unavailable\b|\bcreative[_\s-]plan[_\s-]unavailable\b)/i;

/**
 * Classify a failed publication before deciding whether to cool or retire it.
 * Safety-sensitive classes deliberately win over creative wording: a
 * documentary or identity rejection that also mentions composition must never
 * be softened into an ordinary creative retry.
 */
export function classifyPostPublicationFailure(input: {
  status?: number | null;
  reason?: string | null;
}): PostPublicationFailureClassification {
  const reason = String(input.reason || "publication_failed").replace(/\s+/g, " ").trim();
  const responseStatus = Number(input.status || 0);
  const infrastructureStatus = responseStatus >= 500
    || [408, 425, 429].includes(responseStatus);
  // A caller-supplied infrastructure status describes an unavailable attempt,
  // not a conclusive content judgment. Preserve the faster lane for known
  // creative misses, but never terminally retire identity/documentary/etc.
  // merely because the unavailable validator's stage name contains those
  // words. A later explicit 4xx rejection is still classified below.
  if (infrastructureStatus) {
    return CREATIVE_FAILURE_REASON.test(reason)
      ? { failureClass: "creative", terminal: false, retryProfile: "creative" }
      : { failureClass: "transient", terminal: false, retryProfile: "standard" };
  }
  if (responseStatus === 409 && RETRYABLE_CONFLICT_REASON.test(reason)) {
    return { failureClass: "transient", terminal: false, retryProfile: "standard" };
  }
  if (DUPLICATE_CONTENT_REASON.test(reason)) {
    return { failureClass: "duplicate", terminal: true, retryProfile: "standard" };
  }
  if (IDENTITY_FAILURE_REASON.test(reason)) {
    return { failureClass: "identity", terminal: true, retryProfile: "standard" };
  }
  if (PRIVACY_FAILURE_REASON.test(reason)) {
    return { failureClass: "privacy", terminal: true, retryProfile: "standard" };
  }
  if (UNSAFE_FAILURE_REASON.test(reason)) {
    return { failureClass: "unsafe", terminal: true, retryProfile: "standard" };
  }
  if (DOCUMENTARY_FAILURE_REASON.test(reason)) {
    return { failureClass: "documentary", terminal: true, retryProfile: "standard" };
  }
  if (CREATIVE_FAILURE_REASON.test(reason)) {
    return { failureClass: "creative", terminal: false, retryProfile: "creative" };
  }
  // A 413 describes the request payload, not the underlying idea. The same
  // thought can be retried after shrinking/re-uploading its media.
  if (responseStatus === 413) {
    return { failureClass: "transient", terminal: false, retryProfile: "standard" };
  }
  if ([400, 422].includes(responseStatus)) {
    return { failureClass: "content", terminal: true, retryProfile: "standard" };
  }
  return { failureClass: "transient", terminal: false, retryProfile: "standard" };
}

function retryProfileForState(
  idea: Pick<
    PostPublicationFailureState,
    "lastPublicationFailureClass" | "lastPublicationFailureReason"
  >,
) {
  if (idea.lastPublicationFailureClass === "creative") return "creative" as const;
  if (idea.lastPublicationFailureClass) return "standard" as const;
  return classifyPostPublicationFailure({ reason: idea.lastPublicationFailureReason }).retryProfile;
}

/**
 * Infrastructure failures back off at 6h, 12h, then 24h. Active creative
 * misses receive 30m and 60m retries before an opted-in network caller may
 * retire the fingerprint; the 2h cap remains a compatibility bound for other
 * callers and pre-policy persisted state. Keeping this calculation pure makes
 * persisted drafts deterministic across runner restarts.
 */
export function getPostPublicationRetrySchedule(
  idea: Pick<
    PostPublicationFailureState,
    | "publicationFailureCount"
    | "creativePublicationFailureCount"
    | "lastPublicationFailureAt"
    | "lastPublicationFailureReason"
    | "lastPublicationFailureClass"
  >,
  now: Date = new Date(),
) {
  const retryProfile = retryProfileForState(idea);
  const failureCount = Math.max(1, Math.floor(Number(
    retryProfile === "creative"
      ? idea.creativePublicationFailureCount ?? idea.publicationFailureCount ?? 1
      : idea.publicationFailureCount ?? 1,
  )));
  const minDelayMs = retryProfile === "creative"
    ? POST_PUBLICATION_CREATIVE_RETRY_MIN_DELAY_MS
    : POST_PUBLICATION_RETRY_MIN_DELAY_MS;
  const maxDelayMs = retryProfile === "creative"
    ? POST_PUBLICATION_CREATIVE_RETRY_MAX_DELAY_MS
    : POST_PUBLICATION_RETRY_MAX_DELAY_MS;
  const delayMs = Math.min(
    maxDelayMs,
    minDelayMs * (2 ** Math.min(failureCount - 1, 16)),
  );
  const failedAtMs = Date.parse(String(idea.lastPublicationFailureAt || ""));

  if (!Number.isFinite(failedAtMs)) {
    return {
      failureCount,
      retryProfile,
      delayMs,
      retryAt: null,
      due: true,
      remainingMs: 0,
    };
  }

  const retryAtMs = failedAtMs + delayMs;
  const remainingMs = Math.max(0, retryAtMs - now.getTime());
  return {
    failureCount,
    retryProfile,
    delayMs,
    retryAt: new Date(retryAtMs).toISOString(),
    due: remainingMs === 0,
    remainingMs,
  };
}

export function isPostPublicationRetryDue(
  idea: Pick<
    PostPublicationFailureState,
    | "publicationFailureCount"
    | "creativePublicationFailureCount"
    | "lastPublicationFailureAt"
    | "lastPublicationFailureReason"
    | "lastPublicationFailureClass"
  >,
  now?: Date,
) {
  return getPostPublicationRetrySchedule(idea, now).due;
}

/**
 * True content-policy failures retire the stale seed. Creative-quality misses
 * receive short cooling retries; an opted-in network caller retires them after
 * the third miss for its bounded creative-retirement window. Provider and
 * rate-limit failures retain standard infrastructure backoff independently.
 */
export function recordPostPublicationFailure<T extends PostPublicationFailureState>(
  idea: T,
  input: {
    reason: string;
    status?: number | null;
    now?: Date;
    /** Durable obligations such as life projects must adapt and retry, even after content-quality failures. */
    retryContentFailures?: boolean;
    /** Network fingerprints may be retired briefly after bounded creative retries. */
    retireCreativeFailures?: boolean;
  },
) {
  const now = input.now ?? new Date();
  const reason = String(input.reason || "publication_failed").replace(/\s+/g, " ").trim().slice(0, 240);
  const classification = classifyPostPublicationFailure({ status: input.status, reason });
  const priorFailureWasCreative = idea.lastPublicationFailureClass === "creative"
    || (
      !idea.lastPublicationFailureClass
      && classifyPostPublicationFailure({
        reason: idea.lastPublicationFailureReason,
      }).failureClass === "creative"
    );
  const priorCreativeFailureCount = priorFailureWasCreative
    ? Math.max(0, Math.floor(Number(
        idea.creativePublicationFailureCount
        ?? idea.publicationFailureCount
        ?? 0,
      )))
    : 0;
  const creativePublicationFailureCount = classification.failureClass === "creative"
    ? priorCreativeFailureCount + 1
    : 0;
  const creativeFailuresExhausted = input.retireCreativeFailures === true
    && classification.failureClass === "creative"
    && creativePublicationFailureCount >= POST_PUBLICATION_CREATIVE_MAX_CONSECUTIVE_FAILURES;
  // Durable obligations may retry an otherwise-generic client rejection, but
  // cannot override explicit identity, privacy, unsafe, duplicate, or
  // documentary protections. The override also cannot create an unbounded
  // creative retry loop after the bounded corrective attempts are exhausted.
  const terminal = creativeFailuresExhausted
    || (
      classification.terminal
      && !(input.retryContentFailures && classification.failureClass === "content")
    );
  const {
    archivedAt: _priorArchivedAt,
    creativePublicationFailureCount: _priorCreativePublicationFailureCount,
    ...activeIdea
  } = idea;
  const next = {
    ...activeIdea,
    draftStatus: terminal ? "archived" as const : "cooling" as const,
    publicationFailureCount: Number(idea.publicationFailureCount || 0) + 1,
    lastPublicationFailureAt: now.toISOString(),
    lastPublicationFailureReason: reason,
    lastPublicationFailureClass: classification.failureClass,
    ...(classification.failureClass === "creative"
      ? { creativePublicationFailureCount }
      : {}),
    ...(terminal ? { archivedAt: now.toISOString() } : {}),
  } as Omit<T, keyof PostPublicationFailureState> & PostPublicationFailureState;

  return { idea: next, terminal, classification };
}
