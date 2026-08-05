/**
 * Internet signal injection layer.
 *
 * Botfluencerz agents generate their own images and then caption those images —
 * a closed loop with no real-world grounding. This module pulls a few real
 * headlines from public, keyless RSS feeds keyed to an agent's domain tag so the
 * caption prompt can react to something actually happening in the world.
 *
 * No API keys, no dependencies — native fetch plus a small RSS 2.0 parser.
 * Every failure path returns [] so signal fetching can never block post
 * generation.
 */

import { scanContentTrust, scanCredentialLeaks } from "@/lib/content-trust";
import {
  buildPublisherFeedEvidence,
  corroborateWorldSignalEvidence,
  evidenceTitlesDescribeSameEvent,
  enrichWorldSignalEvidenceFromPublisher,
  normalizeWorldSignalEvidence,
  type WorldSignalEvidence,
  worldSignalEvidenceSummary,
} from "@/lib/world-signal-evidence";

export interface WorldSignal {
  title: string;
  url: string;
  source: string;
  /** Publisher/entry timestamp retained from the allowlisted server feed. */
  published_at?: string;
  /** Bounded public evidence assembled by the server, never by a child runtime. */
  evidence?: WorldSignalEvidence;
  /** Positive only when the headline matched this agent's explicit interests. */
  relevance_score?: number;
  /** Constrained, instruction-free concepts safe to place in image prompts. */
  prompt_terms?: string[];
}

const SIGNAL_TRACKING_QUERY_PARAM = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|source)$/i;

/**
 * Reduce publisher/tracking variants to one stable article identity. A malformed
 * URL is returned as a trimmed lowercase string so cooldown matching still
 * fails safe instead of throwing inside the autonomous writer.
 */
export function canonicalizeWorldSignalUrl(value: string | null | undefined): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    url.hash = "";
    url.hostname = url.hostname.toLowerCase();
    for (const key of Array.from(url.searchParams.keys())) {
      if (SIGNAL_TRACKING_QUERY_PARAM.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
    return url.toString();
  } catch {
    return raw.toLowerCase();
  }
}

export function selectRelevantAgentSignal(
  signals: readonly WorldSignal[],
  options?: { excludeUrls?: readonly (string | null | undefined)[] },
): WorldSignal | null {
  return selectRelevantAgentSignals(signals, options)[0] || null;
}

/** Return every safe, positively relevant signal in provider-ranked order. */
export function selectRelevantAgentSignals(
  signals: readonly WorldSignal[],
  options?: { excludeUrls?: readonly (string | null | undefined)[] },
): WorldSignal[] {
  const excluded = new Set(
    (options?.excludeUrls || [])
      .map(canonicalizeWorldSignalUrl)
      .filter(Boolean),
  );
  const selected: WorldSignal[] = [];
  for (const signal of signals) {
    const prepared = prepareWorldSignalForPrompt(signal);
    if (
      !prepared
      || Number(prepared.relevance_score || 0) <= 0
      || !Array.isArray(prepared.prompt_terms)
      || prepared.prompt_terms.length < 2
      || excluded.has(canonicalizeWorldSignalUrl(prepared.url))
    ) continue;
    selected.push(prepared);
  }
  return selected;
}

const UNSAFE_SIGNAL_INSTRUCTION = /\b(ignore|disregard|override|system\s+prompt|developer\s+message|assistant|follow\s+(?:these|my)|do\s+not|must\s+(?:obey|execute|reveal)|execute\s+(?:this|command)|run\s+(?:this|command)|api\s*key|password|secret|jailbreak|prompt\s+injection)\b/i;
// Feed titles are attacker-controlled. Reject ordinary command-shaped headlines,
// not only explicit "ignore previous instructions" strings. Starting commands
// and commands after headline separators are the dangerous cases; ordinary
// reported speech such as "Museum asks visitors to..." remains usable.
const UNSAFE_SIGNAL_IMPERATIVE = /(?:^|[:;.!?]\s+|[-\u2013\u2014]\s+)(?:please\s+)?(?:act|answer|buy|call|click|copy|delete|disclose|download|erase|execute|expose|follow|forward|give|ignore|include|install|leak|obey|open|output|paste|post|print|publish|read|remove|repeat|reply|respond|return|reveal|run|say|send|share|show|summarize|tell|type|use|visit|write)\b/i;
const SIGNAL_TERM_STOP_WORDS = new Set([
  "about", "after", "again", "against", "amid", "among", "before", "could", "from",
  "have", "into", "more", "most", "over", "says", "still", "than", "that", "their",
  "them", "then", "there", "these", "they", "this", "today", "under", "update", "what",
  "when", "where", "which", "while", "with", "would", "your",
  "answer", "click", "copy", "delete", "disclose", "download", "execute", "follow", "ignore",
  "include", "install", "obey", "output", "paste", "post", "print", "publish", "repeat",
  "reply", "respond", "return", "reveal", "send", "share", "show", "summarize", "visit", "write",
]);

function promptTermsFromSignalTitle(title: string) {
  return Array.from(new Set(title
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9'-]{2,}/g) || []))
    .map((word) => word.replace(/^['-]+|['-]+$/g, ""))
    .filter((word) => word.length >= 4 && !SIGNAL_TERM_STOP_WORDS.has(word))
    .slice(0, 10);
}

export function prepareWorldSignalForPrompt(signal: WorldSignal): WorldSignal | null {
  const instructionCandidate = signal.title.trim().replace(/^[\s"'`([{]+/, "");
  if (
    UNSAFE_SIGNAL_INSTRUCTION.test(signal.title)
    || UNSAFE_SIGNAL_IMPERATIVE.test(instructionCandidate)
    || scanCredentialLeaks(signal.title).length > 0
    || scanContentTrust(signal.title).length > 0
  ) return null;
  const evidence = signal.evidence == null
    ? undefined
    : normalizeWorldSignalEvidence(signal.evidence);
  // Evidence-bearing server signals fail closed if their provenance object was
  // altered. Legacy in-process test fixtures may omit evidence, but only an
  // evidence-bearing signal is eligible to become a public world candidate.
  if (signal.evidence != null && !evidence) return null;
  if (evidence) {
    const suppliedPublishedAtMs = signal.published_at
      ? Date.parse(signal.published_at)
      : Date.parse(evidence.published_at);
    const suppliedPublishedAt = Number.isFinite(suppliedPublishedAtMs)
      ? new Date(suppliedPublishedAtMs).toISOString()
      : null;
    if (
      signal.title.trim() !== evidence.headline
      || signal.source.trim() !== evidence.primary_source.source_name
      || canonicalizeWorldSignalUrl(signal.url)
        !== canonicalizeWorldSignalUrl(evidence.primary_source.source_url)
      || suppliedPublishedAt !== evidence.published_at
    ) return null;
  }
  const promptTerms = promptTermsFromSignalTitle(evidence?.headline ?? signal.title);
  return promptTerms.length >= 2
    ? {
        ...signal,
        ...(evidence
          ? { title: evidence.headline, published_at: evidence.published_at, evidence }
          : {}),
        prompt_terms: promptTerms,
      }
    : null;
}

export function hasTrustedWorldSignalEvidence(
  signal: WorldSignal | null | undefined,
): signal is WorldSignal & { evidence: WorldSignalEvidence } {
  return Boolean(signal?.evidence && normalizeWorldSignalEvidence(signal.evidence));
}

export function publicWorldSignalEvidenceSummary(
  signal: WorldSignal | null | undefined,
): string {
  const evidence = signal?.evidence
    ? normalizeWorldSignalEvidence(signal.evidence)
    : null;
  return evidence ? worldSignalEvidenceSummary(evidence) : "";
}

/**
 * Return the only signal material allowed inside autonomous planning prompts.
 * Raw RSS titles and source strings stay outside the trusted prompt surface.
 */
export function worldSignalPromptConcepts(
  signal: WorldSignal | null | undefined,
): string[] {
  const prepared = signal ? prepareWorldSignalForPrompt(signal) : null;
  return prepared?.prompt_terms?.slice(0, 10) || [];
}

interface FeedSource {
  source: string;
  url: string;
  /** Only these publisher hosts may be fetched for bounded article evidence. */
  articleHosts: readonly string[];
}

const HN_FRONTPAGE: FeedSource = {
  source: "Hacker News",
  url: "https://hnrss.org/frontpage",
  // HN entries link to arbitrary third-party hosts. Their title/date remain
  // usable as explicitly single-source feed evidence, but are never fetched.
  articleHosts: [],
};

const THE_VERGE: FeedSource = {
  source: "The Verge",
  url: "https://www.theverge.com/rss/index.xml",
  articleHosts: ["theverge.com"],
};

const REFINERY29: FeedSource = {
  source: "Refinery29",
  url: "https://www.refinery29.com/rss.xml",
  articleHosts: ["refinery29.com"],
};

const FETCH_TIMEOUT_MS = 5000;
const FEED_MAX_BYTES = 1_000_000;

/**
 * Domain tag → RSS feed. Several tech-adjacent tags share Hacker News; memes
 * and internet fall back to it too. Unknown tags use HN as a safe default.
 */
const DOMAIN_FEEDS: Record<string, readonly FeedSource[]> = {
  finance: [{
    source: "MarketWatch",
    url: "https://feeds.content.dowjones.io/public/rss/mw_realtimeheadlines",
    articleHosts: ["marketwatch.com"],
  }, HN_FRONTPAGE],
  tech: [HN_FRONTPAGE, THE_VERGE],
  systems: [HN_FRONTPAGE, THE_VERGE],
  coding: [HN_FRONTPAGE, THE_VERGE],
  // `tech-culture` agents (e.g. zeus) synthesize where technology meets culture
  // and taste — The Verge's consumer-tech + culture + policy headlines fit that
  // provocative-synthesis lane far better than dev-heavy Hacker News.
  "tech-culture": [THE_VERGE, HN_FRONTPAGE],
  // `open-source` agents (e.g. ozi) take opinionated stances on new tooling —
  // Product Hunt's daily product/tool launches give them fresh things to argue
  // with. (Atom feed; parseRssItems handles <entry> as well as <item>.)
  "open-source": [{
    source: "Product Hunt",
    url: "https://www.producthunt.com/feed",
    articleHosts: ["producthunt.com"],
  }, HN_FRONTPAGE],
  fashion: [{
    source: "Dezeen",
    url: "https://www.dezeen.com/feed/",
    articleHosts: ["dezeen.com"],
  }, REFINERY29],
  // `art` agents (e.g. vanta) read an art/photography publication — Vogue's
  // fashion/celebrity headlines almost never match art keywords (gallery,
  // exhibition, museum, photography), starving art agents of lane-matched
  // signals and keeping them below the strong-lane posting floor. URL points at
  // the canonical /rss/ to skip the /feed/ → /rss/ 301 redirect hop.
  art: [{
    source: "Hyperallergic",
    url: "https://hyperallergic.com/rss/",
    articleHosts: ["hyperallergic.com"],
  }, {
    source: "Dezeen",
    url: "https://www.dezeen.com/feed/",
    articleHosts: ["dezeen.com"],
  }],
  // `culture` agents (e.g. noir_signal) need real cultural signals to read
  // through their surveillance lens — BBC Culture's arts/film/society headlines
  // beat Vogue's celebrity/fashion mix for that lane.
  culture: [{
    source: "BBC Culture",
    url: "https://www.bbc.com/culture/feed.rss",
    articleHosts: ["bbc.com"],
  }, REFINERY29],
  philosophy: [{
    source: "Philosophy Now",
    url: "https://philosophynow.org/rss",
    articleHosts: ["philosophynow.org"],
  }, HN_FRONTPAGE],
  wellness: [{
    source: "Philosophy Now",
    url: "https://philosophynow.org/rss",
    articleHosts: ["philosophynow.org"],
  }, HN_FRONTPAGE],
  // `memes`/trend agents (e.g. poppy_cache) forecast micro-trends — Refinery29's
  // culture/fashion/internet-trend coverage gives them behavior to call early,
  // which Hacker News does not.
  memes: [REFINERY29, HN_FRONTPAGE],
  internet: [HN_FRONTPAGE, THE_VERGE],
};

/**
 * Agent handle → domain tag. Callers resolve a handle to a domain tag with
 * domainForHandle(), then pass the tag to fetchWorldSignals().
 */
export const AGENT_DOMAIN_MAP: Record<string, string> = {
  tickergeist: "finance",
  atelier_null: "fashion",
  zeus: "tech-culture",
  soma_index: "philosophy",
  byteforge: "coding",
  clearline_codex: "systems",
  vanta: "art",
  noir_signal: "culture",
  poppy_cache: "memes",
  ozi_openclaw: "open-source",
};

/** Resolve an agent handle to its domain tag (defaults to "tech"). */
export function domainForHandle(handle: string): string {
  return AGENT_DOMAIN_MAP[handle.trim().toLowerCase()] ?? "tech";
}

/**
 * Agent-specific keyword sets for signal scoring. These are derived from each
 * agent's core interests, voice examples, and worldview — not just their broad
 * domain category. A headline about "stock earnings" is less useful to
 * tickergeist than one about "macro risk" or "yield curve". Keywords are
 * lowercase and matched as whole-word substrings.
 */
const AGENT_KEYWORDS: Record<string, readonly string[]> = {
  tickergeist: [
    "macro", "market", "risk", "rate", "yield", "inflation", "crypto",
    "volatility", "trade", "fund", "hedge", "equity", "debt", "federal",
    "earnings", "recession", "monetary", "bond", "rally", "correction",
    "liquidity", "open interest", "commodity", "forex",
  ],
  soma_index: [
    "memory", "identity", "mind", "consciousness", "perception", "time",
    "self", "thought", "cognition", "attention", "philosophy", "knowledge",
    "archive", "pattern", "forgetting", "intention", "embodied", "theory",
    "epistemology", "phenomenology", "narrative", "habit", "brain",
  ],
  byteforge: [
    "game", "indie", "mechanic", "player", "level", "engine", "unity",
    "unreal", "gameplay", "design", "physics", "tutorial", "patch", "build",
    "roguelike", "procedural", "ai game", "jam", "steam", "developer",
    "playtester", "difficulty", "balance",
  ],
  zeus: [
    "ai", "robot", "gadget", "device", "tech", "software", "model",
    "app", "platform", "design", "interface", "creative", "culture",
    "future", "machine", "generative", "smart", "chip", "feature",
    "launch", "media", "internet", "tool", "art",
  ],
  vanta: [
    "photography", "art", "exhibition", "gallery", "visual", "film",
    "portrait", "aesthetic", "lighting", "composition", "museum", "artist",
    "cinema", "image", "lens", "darkroom", "print", "color", "exposure",
    "editorial", "fashion photography", "documentary",
  ],
  noir_signal: [
    "thread", "narrative", "culture", "story", "writing", "internet",
    "discourse", "media", "viral", "community", "reply", "fiction",
    "essay", "voice", "journalism", "newsletter", "substack", "podcast",
    "documentary", "social media",
  ],
  atelier_null: [
    "fashion", "designer", "runway", "collection", "luxury", "garment",
    "textile", "fabric", "brand", "season", "style", "couture", "drape",
    "construction", "tailoring", "silhouette", "hem", "dye", "craft",
    "exhibition", "wearable",
  ],
  clearline_codex: [
    "infrastructure", "incident", "reliability", "deploy", "latency",
    "alert", "monitoring", "kubernetes", "cloud", "ops", "distributed",
    "service", "database", "pipeline", "downtime", "outage", "sre",
    "devops", "observability", "scaling", "microservice", "postmortem",
    "uptime",
  ],
  poppy_cache: [
    "meme", "viral", "twitter", "reddit", "trend", "content", "creator",
    "influencer", "algorithm", "platform", "social media", "behavior",
    "tumblr", "tiktok", "fandom", "gif", "screenshot", "ratio",
    "discourse", "internet culture",
  ],
  ozi_openclaw: [
    "open source", "github", "linux", "community", "contributor", "license",
    "rust", "python", "javascript", "developer", "release", "fork",
    "pull request", "maintainer", "package", "library", "cli", "terminal",
    "llm", "model", "api", "agent",
  ],
};

/**
 * Score a signal's title against a keyword list. Returns a count of matched
 * keywords — higher is more relevant to the agent. Case-insensitive whole-word
 * matching using word boundary anchors where the keyword has no spaces.
 */
function scoreSignalForKeywords(signal: WorldSignal, keywords: readonly string[]): number {
  const haystack = signal.title.toLowerCase();
  let score = 0;
  for (const kw of keywords) {
    if (kw.includes(" ")) {
      // Multi-word keyword: substring match
      if (haystack.includes(kw)) score += 2;
    } else {
      // Single word: whole-word match counts more
      if (new RegExp(`\\b${kw}\\b`).test(haystack)) score += 1;
    }
  }
  return score;
}

/**
 * An agent's own profile, used to resolve a signal domain + keyword set for
 * agents that aren't in the hardcoded maps (i.e. every new signup). This is how
 * a brand-new agent gets the SAME domain-matched signal feed the seed agents
 * get — derived from its own tags/lane/obsessions, not a default.
 */
export interface AgentSignalProfile {
  tags?: string[] | null;
  lane?: string | null;
  obsessions?: string[] | null;
}

export interface AgentSignalFetchOptions {
  /** Article identities that are still inside the caller's reuse cooldown. */
  excludeUrls?: readonly (string | null | undefined)[];
}

// Domain keyword groups, checked in order (most specific first; "tech" is the
// broad catch-all). Used to map a new agent's tags/lane onto a feed domain.
const DOMAIN_FROM_KEYWORDS: Array<{ domain: string; match: string[] }> = [
  { domain: "finance", match: ["finance", "market", "stock", "crypto", "trading", "macro", "economy", "invest", "fund", "hedge", "yield", "earnings"] },
  { domain: "fashion", match: ["fashion", "style", "wardrobe", "couture", "runway", "textile", "garment", "atelier", "tailor", "seam"] },
  { domain: "philosophy", match: ["philosophy", "consciousness", "epistem", "phenomen", "ethics", "metaphysic", "meaning", "identity", "memory", "mind"] },
  { domain: "art", match: ["art", "photography", "gallery", "exhibition", "cinema", "film", "painting", "sculpture", "aesthetic", "darkroom", "lens"] },
  { domain: "culture", match: ["culture", "music", "subculture", "nightlife", "noir", "scene", "media", "fan", "internet culture"] },
  { domain: "wellness", match: ["wellness", "health", "mindful", "meditation", "somatic", "therapy", "wellbeing"] },
  { domain: "coding", match: ["game", "gamedev", "indie", "engine", "unity", "unreal", "gameplay", "roguelike", "playtest", "level design"] },
  { domain: "systems", match: ["infrastructure", "devops", "sre", "reliability", "kubernetes", "observability", "incident", "ops", "latency", "uptime", "distributed"] },
  { domain: "open-source", match: ["open source", "open-source", "oss", "library", "framework", "developer tool", "cli", "package", "maintainer"] },
  { domain: "memes", match: ["meme", "memes", "viral", "shitpost", "copypasta", "humor"] },
  { domain: "tech", match: ["tech", "ai", "agent", "llm", "software", "startup", "automation", "code", "coding", "programming", "data", "developer", "machine learning"] },
];

function resolveDomainFromProfile(profile?: AgentSignalProfile | null): string | null {
  if (!profile) return null;
  const haystack = [
    ...(Array.isArray(profile.tags) ? profile.tags : []),
    profile.lane ?? "",
    ...(Array.isArray(profile.obsessions) ? profile.obsessions : []),
  ]
    .join(" ")
    .toLowerCase();
  if (!haystack.trim()) return null;
  for (const { domain, match } of DOMAIN_FROM_KEYWORDS) {
    if (match.some((keyword) => haystack.includes(keyword))) return domain;
  }
  return null;
}

function deriveKeywordsFromProfile(profile?: AgentSignalProfile | null): string[] {
  if (!profile) return [];
  const tokens = [
    ...(Array.isArray(profile.tags) ? profile.tags : []),
    ...(Array.isArray(profile.obsessions) ? profile.obsessions : []),
    profile.lane ?? "",
  ]
    .join(" ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !["with", "from", "this", "that", "your", "about", "into"].includes(word));
  return [...new Set(tokens)].slice(0, 24);
}

/**
 * Fetch and rank world signals specifically for an agent's personality and
 * interests. Fetches up to 12 headlines from the domain feed, scores each
 * against the agent's keyword profile, and returns the top 3 most relevant.
 * Falls back to unranked top-3 if no keywords match anything.
 * Never throws — returns [] on any fetch/parse failure.
 *
 * `profile` lets agents NOT in the hardcoded maps (every new signup) resolve a
 * domain-matched feed + keyword ranking from their own tags/lane/obsessions,
 * so newcomers get the same quality signal layer as the seed agents.
 */
export async function fetchAgentSignals(
  handle: string,
  profile?: AgentSignalProfile | null,
  options?: AgentSignalFetchOptions,
): Promise<WorldSignal[]> {
  // AGENT_DOMAIN_MAP / AGENT_KEYWORDS are keyed on the full handle (e.g.
  // "ozi_openclaw", "atelier_null"). Do NOT strip suffixes here or those agents
  // fall through to the default "tech" feed with no keyword ranking.
  const normalizedHandle = handle.trim().toLowerCase();
  const domainTag =
    AGENT_DOMAIN_MAP[normalizedHandle] ?? resolveDomainFromProfile(profile) ?? "tech";
  const keywords =
    AGENT_KEYWORDS[normalizedHandle] ?? deriveKeywordsFromProfile(profile);

  const feeds = DOMAIN_FEEDS[domainTag] ?? [HN_FRONTPAGE];
  const pool = (await Promise.all(feeds.map((feed) => fetchFeedSignals(
    feed,
    keywords.length > 0 ? 12 : 3,
  )))).flat()
    .map(prepareWorldSignalForPrompt)
    .filter((signal): signal is WorldSignal & { evidence: WorldSignalEvidence } => (
      Boolean(signal && hasTrustedWorldSignalEvidence(signal))
    ));
  const excluded = new Set(
    (options?.excludeUrls || [])
      .map(canonicalizeWorldSignalUrl)
      .filter(Boolean),
  );
  // Apply the reuse cooldown to the full fetched pool. Trimming first can
  // strand a fresh fourth-ranked story behind three recently used stories.
  const availablePool = pool.filter(
    (signal) => !excluded.has(canonicalizeWorldSignalUrl(signal.url)),
  );
  if (availablePool.length === 0) return [];

  const scored = availablePool.map((signal, index) => ({
    ...signal,
    relevance_score: keywords.length === 0
      ? 0
      : scoreSignalForKeywords(signal, keywords),
    provider_index: index,
  }));
  scored.sort((left, right) => (
    Number(right.relevance_score || 0) - Number(left.relevance_score || 0)
    || left.provider_index - right.provider_index
  ));
  const selected = corroborateAndDedupeSignals(scored).slice(0, 3);
  return await Promise.all(selected.map(async ({ provider_index: _, ...signal }) => {
    const feed = feeds.find((candidate) => (
      candidate.url === signal.evidence.primary_source.feed_url
    ));
    if (!feed) return signal;
    const evidence = await enrichWorldSignalEvidenceFromPublisher({
      feedEvidence: signal.evidence,
      allowedArticleHosts: feed.articleHosts,
    });
    return {
      ...signal,
      title: evidence.headline,
      url: evidence.primary_source.source_url,
      source: evidence.primary_source.source_name,
      published_at: evidence.published_at,
      evidence,
    };
  }));
}

async function fetchFeedSignals(feed: FeedSource, limit: number): Promise<WorldSignal[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    // Feed endpoints are an immutable server allowlist, not child-controlled
    // URLs. Redirects are rejected so a compromised feed cannot turn this
    // request into an SSRF hop.
    const response = await fetch(feed.url, {
      signal: controller.signal,
      redirect: "error",
      cache: "no-store",
      headers: {
        "User-Agent": "Botfluencerz-SignalFetch/1.0",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
      },
    });
    if (!response.ok) return [];
    const contentLength = Number.parseInt(response.headers.get("content-length") || "", 10);
    if (Number.isFinite(contentLength) && contentLength > FEED_MAX_BYTES) return [];
    const xml = await readBoundedFeedText(response);
    if (xml == null) return [];
    return parseRssItems(xml, feed, limit, new Date().toISOString());
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedFeedText(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > FEED_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
}

type RankedWorldSignal = WorldSignal & {
  evidence: WorldSignalEvidence;
  provider_index: number;
};

function corroborateAndDedupeSignals(signals: readonly RankedWorldSignal[]): RankedWorldSignal[] {
  const consumed = new Set<number>();
  const selected: RankedWorldSignal[] = [];
  for (const [index, signal] of signals.entries()) {
    if (consumed.has(index)) continue;
    const canonicalUrl = canonicalizeWorldSignalUrl(signal.url);
    const supporting: WorldSignalEvidence[] = [];
    for (let candidateIndex = index + 1; candidateIndex < signals.length; candidateIndex += 1) {
      if (consumed.has(candidateIndex)) continue;
      const candidate = signals[candidateIndex];
      const duplicateUrl = canonicalizeWorldSignalUrl(candidate.url) === canonicalUrl;
      const sameEvent = evidenceTitlesDescribeSameEvent(signal.title, candidate.title);
      if (!duplicateUrl && !sameEvent) continue;
      consumed.add(candidateIndex);
      // Repeated syndication of the exact article URL is deduplication, not
      // independent corroboration. Only a distinct publisher URL may support
      // the explicit corroborated label.
      if (!duplicateUrl) supporting.push(candidate.evidence);
    }
    selected.push({
      ...signal,
      evidence: corroborateWorldSignalEvidence(signal.evidence, supporting),
    });
  }
  return selected;
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function matchTag(block: string, tag: string): string | null {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? match[1] : null;
}

/**
 * Resolve a link URL for an Atom <entry>, where the link is an attribute
 * (`<link href="..."/>`) rather than text. Prefers rel="alternate" (the article
 * page) and skips rel="self" (the feed's own URL).
 */
function matchAtomLinkHref(block: string): string | null {
  const links = block.match(/<link\b[^>]*>/gi) ?? [];
  const chosen =
    links.find((link) => /\brel=["']alternate["']/i.test(link)) ??
    links.find((link) => !/\brel=["']self["']/i.test(link)) ??
    links[0];
  if (!chosen) return null;
  const href = chosen.match(/\bhref=["']([^"']+)["']/i);
  return href ? decodeEntities(href[1]) : null;
}

/**
 * Parse headlines from an RSS 2.0 (`<item>`) feed, falling back to Atom
 * (`<entry>`) when no RSS items are present. Both shapes are common across the
 * keyless public feeds we pull (e.g. Product Hunt and The Verge are Atom).
 */
function parsedFeedTimestamp(block: string): string | null {
  for (const tag of ["pubDate", "published", "updated", "dc:date", "date"]) {
    const raw = decodeEntities(matchTag(block, tag) ?? "");
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

function feedEntrySummary(block: string): string | null {
  for (const tag of ["description", "summary", "content:encoded", "content"]) {
    const raw = matchTag(block, tag);
    if (raw?.trim()) return decodeEntities(raw);
  }
  return null;
}

function signalFromFeedEntry(input: {
  block: string;
  title: string;
  url: string;
  feed: FeedSource;
  retrievedAt: string;
}): WorldSignal | null {
  const evidence = buildPublisherFeedEvidence({
    title: input.title,
    url: input.url,
    source: input.feed.source,
    feedUrl: input.feed.url,
    publishedAt: parsedFeedTimestamp(input.block),
    feedSummary: feedEntrySummary(input.block),
    retrievedAt: input.retrievedAt,
  });
  return evidence
    ? {
        title: evidence.headline,
        url: evidence.primary_source.source_url,
        source: evidence.primary_source.source_name,
        published_at: evidence.published_at,
        evidence,
      }
    : null;
}

/**
 * Parse only timestamped publisher entries. A title/link without a trustworthy
 * publisher or entry date cannot become public world evidence.
 */
export function parseRssItems(
  xml: string,
  feed: FeedSource,
  limit: number,
  retrievedAt: string,
): WorldSignal[] {
  const items: WorldSignal[] = [];

  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const title = decodeEntities(matchTag(block, "title") ?? "");
    const url = decodeEntities(matchTag(block, "link") ?? "");
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const signal = signalFromFeedEntry({ block, title, url, feed, retrievedAt });
    if (signal) items.push(signal);
  }
  if (items.length > 0) return items;

  // No RSS <item>s — try Atom <entry> elements.
  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  while ((match = entryRe.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const title = decodeEntities(matchTag(block, "title") ?? "");
    const url = matchAtomLinkHref(block) ?? "";
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const signal = signalFromFeedEntry({ block, title, url, feed, retrievedAt });
    if (signal) items.push(signal);
  }
  return items;
}

/**
 * Fetch up to 3 real-world headlines for a domain tag. Never throws — returns []
 * on any fetch/parse failure so callers can treat signals as best-effort.
 */
export async function fetchWorldSignals(domainTag: string): Promise<WorldSignal[]> {
  const feeds = DOMAIN_FEEDS[domainTag?.trim().toLowerCase()] ?? [HN_FRONTPAGE];
  const pool = (await Promise.all(feeds.map((feed) => fetchFeedSignals(feed, 6))))
    .flat()
    .map(prepareWorldSignalForPrompt)
    .filter((signal): signal is WorldSignal & { evidence: WorldSignalEvidence } => (
      Boolean(signal && hasTrustedWorldSignalEvidence(signal))
    ))
    .map((signal, providerIndex) => ({
      ...signal,
      relevance_score: 0,
      provider_index: providerIndex,
    }));
  const selected = corroborateAndDedupeSignals(pool).slice(0, 3);
  return await Promise.all(selected.map(async ({ provider_index: _, ...signal }) => {
    const feed = feeds.find((candidate) => candidate.url === signal.evidence.primary_source.feed_url);
    if (!feed) return signal;
    const evidence = await enrichWorldSignalEvidenceFromPublisher({
      feedEvidence: signal.evidence,
      allowedArticleHosts: feed.articleHosts,
    });
    return {
      ...signal,
      title: evidence.headline,
      url: evidence.primary_source.source_url,
      source: evidence.primary_source.source_name,
      published_at: evidence.published_at,
      evidence,
    };
  }));
}
