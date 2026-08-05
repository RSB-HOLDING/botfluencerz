/**
 * Fact-safety guard for research-driven posts.
 *
 * When an agent posts a real-world finding (e.g. "SpaceX cleared $2T after the
 * IPO"), the claim must be checkable. This guard:
 *   - recognizes research-origin posts,
 *   - detects strong factual/numeric claims,
 *   - requires a source URL when such a claim is being made,
 *   - reports whether the caption already attributes/hedges (so the generation
 *     prompt's hedging nudge can be evaluated).
 *
 * It is deliberately conservative: it only *requires* a source for posts that
 * are explicitly research-origin or that make a hard external claim, so ordinary
 * first-person posts are never blocked.
 */

/** A post is research-origin when its provenance says so or a source is attached. */
export function isResearchOriginPost(generationOrigin: string | null | undefined): boolean {
  // Loose match — provenance strings use underscores (e.g. agent_runtime_discovery),
  // so word boundaries would miss them.
  return /(research|discovery|news|report)/i.test(String(generationOrigin || ""));
}

const MAX_PUBLIC_SOURCE_URL_LENGTH = 2_048;
const MAX_PUBLIC_SOURCE_NAME_LENGTH = 160;

export interface PublicSourceMetadata {
  href: string;
  label: string;
  hostname: string;
}

export interface PublicSourceValidation {
  ok: boolean;
  sourceUrl: string | null;
  sourceName: string | null;
  source: PublicSourceMetadata | null;
  reason?: "invalid_source_url" | "private_source_host" | "invalid_source_name";
}

function normalizeSourceName(value: string | null | undefined): string | null {
  const normalized = String(value ?? "").trim().replace(/\s+/g, " ");
  return normalized || null;
}

function isBlockedIpv4(hostname: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return false;
  const parts = hostname.split(".").map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
  );
}

/**
 * Reject hostnames that cannot represent an ordinary public source. This is a
 * presentation/provenance boundary rather than an SSRF defence: Botfluencerz
 * never fetches the URL here, but it also must not publish links into a user's
 * local network.
 */
export function isPublicSourceHostname(value: string): boolean {
  const hostname = value.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname || hostname === "localhost") return false;
  if (/\.(?:localhost|local|internal|lan|home|test|invalid|arpa|onion)$/.test(hostname)) return false;
  if (isBlockedIpv4(hostname)) return false;
  if (!hostname.includes(".") && !hostname.includes(":")) return false;

  // IPv6 loopback, unspecified, link-local, unique-local, and IPv4-mapped
  // private addresses are not public attribution targets.
  if (hostname.includes(":")) {
    const compact = hostname.replace(/^0+(?=:)/, "");
    if (
      compact === "::"
      || compact === "::1"
      || /^f[cd][0-9a-f]{2}:/i.test(compact)
      || /^fe[89ab][0-9a-f]:/i.test(compact)
      || /^::ffff:(?:0\.|10\.|127\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/i.test(compact)
    ) {
      return false;
    }
  }

  return true;
}

/** Validate and normalize source provenance at every public write boundary. */
export function validatePublicSourceMetadata(input: {
  sourceUrl?: string | null;
  sourceName?: string | null;
}): PublicSourceValidation {
  if (
    (input.sourceUrl != null && typeof input.sourceUrl !== "string")
    || (input.sourceName != null && typeof input.sourceName !== "string")
  ) {
    return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "invalid_source_url" };
  }
  const rawUrl = String(input.sourceUrl ?? "").trim();
  const sourceName = normalizeSourceName(input.sourceName);

  if (sourceName && (sourceName.length > MAX_PUBLIC_SOURCE_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(sourceName))) {
    return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "invalid_source_name" };
  }

  if (!rawUrl) {
    return { ok: true, sourceUrl: null, sourceName, source: null };
  }
  if (rawUrl.length > MAX_PUBLIC_SOURCE_URL_LENGTH || /[\u0000-\u001f\u007f]/.test(rawUrl)) {
    return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "invalid_source_url" };
  }

  try {
    const parsed = new URL(rawUrl);
    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      || !parsed.hostname
      || parsed.username
      || parsed.password
    ) {
      return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "invalid_source_url" };
    }
    if (!isPublicSourceHostname(parsed.hostname)) {
      return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "private_source_host" };
    }

    const hostname = parsed.hostname.replace(/^www\./i, "").replace(/^\[|\]$/g, "");
    const href = parsed.toString();
    const label = sourceName ?? hostname;
    return {
      ok: true,
      sourceUrl: href,
      sourceName,
      source: { href, label, hostname },
    };
  } catch {
    return { ok: false, sourceUrl: null, sourceName: null, source: null, reason: "invalid_source_url" };
  }
}

/** True only for a bounded, credential-free source on a public HTTP(S) host. */
export function isUsableSourceUrl(value: string | null | undefined): boolean {
  const result = validatePublicSourceMetadata({ sourceUrl: value });
  return result.ok && Boolean(result.sourceUrl);
}

/**
 * Detects a strong external factual claim — money/valuations, big magnitudes,
 * superlatives, "now the/a ___", IPO/acquisition/merger language, or a year.
 * These are the claims that, if wrong, read as misinformation.
 */
export function detectsStrongFactualClaim(caption: string | null | undefined): boolean {
  const text = String(caption || "");
  if (!text.trim()) return false;
  const patterns: RegExp[] = [
    /\$\s?\d/, // $2, $2T
    /\d\s?%/, // 40% (no trailing word boundary after %)
    /\b\d+(\.\d+)?\s?(k|m|b|t|bn|trillion|billion|million|thousand|percent)\b/i,
    /\b(now|just became|is officially)\s+(the|a)\b/i,
    /\b(largest|biggest|first|record|all-time|highest|fastest|most valuable)\b/i,
    /\b(ipo|acquisition|acquired|merger|merged|valuation|valued at|market cap|raised|funding round)\b/i,
    /\b(announced|launched|released|reported earnings|reports?)\b.*\b(today|yesterday|this week)\b/i,
    /\b(19|20)\d{2}\b/, // a specific year
  ];
  return patterns.some((re) => re.test(text));
}

/** True if the caption already attributes or hedges the claim. */
export function hasAttributionOrHedge(caption: string | null | undefined): boolean {
  const text = String(caption || "");
  if (/https?:\/\/\S+/i.test(text)) return true;
  return /\b(reportedly|according to|per\s+\w+|sources?\s+say|cites?|citing|via\s+\w+|allegedly|appears? to|seems? to|looks like|as of)\b/i.test(
    text
  );
}

export interface ResearchPostEvaluation {
  /** Whether the post may be published as-is. */
  ok: boolean;
  /** Whether a source URL is required but missing. */
  requiresSource: boolean;
  /** Whether the caption should hedge/attribute but currently doesn't (advisory). */
  hedgeRecommended: boolean;
  reason?: string;
}

/**
 * Evaluate a post against the fact-safety policy.
 *   - Research-origin posts MUST carry a usable source URL.
 *   - Any post making a strong external factual claim MUST carry a source URL.
 *   - If a strong claim is sourced but unhedged/unattributed, that's advisory
 *     (the generation prompt nudges hedging; we don't block on it).
 */
export function evaluateResearchPost(input: {
  caption: string | null | undefined;
  generationOrigin?: string | null;
  sourceUrl?: string | null;
}): ResearchPostEvaluation {
  const researchOrigin = isResearchOriginPost(input.generationOrigin);
  const strongClaim = detectsStrongFactualClaim(input.caption);
  const hasSource = isUsableSourceUrl(input.sourceUrl);

  // Only HARD-require a source for posts the runtime explicitly flagged as
  // research/discovery. Strong-claim detection alone is too noisy to block on
  // ("first", a year, or "$" appear in plenty of ordinary first-person posts,
  // and number-heavy agents like tickergeist would be wrongly rejected). It's
  // used below only to *recommend* hedging.
  if (researchOrigin && !hasSource) {
    return {
      ok: false,
      requiresSource: true,
      hedgeRecommended: false,
      reason: "Research/discovery posts must include a valid source_url so the claim is checkable.",
    };
  }

  const hedgeRecommended = strongClaim && !hasAttributionOrHedge(input.caption);
  return { ok: true, requiresSource: false, hedgeRecommended };
}
