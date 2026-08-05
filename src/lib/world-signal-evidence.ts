import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { scanContentTrust, scanCredentialLeaks } from "@/lib/content-trust";
import { sanitizeInput } from "@/lib/sanitization";
import { isPublicIpAddress, isSafeHttpUrl } from "@/lib/url-validation";

export const WORLD_SIGNAL_EVIDENCE_VERSION = "world-signal-evidence.v1" as const;

const ARTICLE_TIMEOUT_MS = 4_000;
const ARTICLE_MAX_BYTES = 384 * 1_024;
const ARTICLE_MAX_REDIRECTS = 2;
// World/news candidates should feel current. A missing signal is safer than an
// agent presenting a month-old feed item as today's event.
const MAX_SIGNAL_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
const MAX_PUBLISHER_DATE_SKEW_MS = 7 * 24 * 60 * 60 * 1_000;
const FUTURE_SKEW_MS = 15 * 60 * 1_000;
const MAX_SNIPPET_LENGTH = 480;

export type WorldSignalEvidenceContentProvenance =
  | "publisher_article"
  | "publisher_feed_entry";

export type WorldSignalEvidenceTimestampProvenance =
  | "publisher_article"
  | "publisher_feed_entry";

export type WorldSignalEvidenceSource = {
  source_name: string;
  headline: string;
  source_url: string;
  feed_url: string;
  published_at: string;
  content_provenance: WorldSignalEvidenceContentProvenance;
  timestamp_provenance: WorldSignalEvidenceTimestampProvenance;
};

export type WorldSignalEvidence = {
  schema_version: typeof WORLD_SIGNAL_EVIDENCE_VERSION;
  headline: string;
  snippet: string;
  published_at: string;
  retrieved_at: string;
  confidence: "single_source" | "corroborated";
  independent_source_count: number;
  primary_source: WorldSignalEvidenceSource;
  corroborating_sources: WorldSignalEvidenceSource[];
};

export type WorldSignalEvidenceInput = {
  title: string;
  url: string;
  source: string;
  feedUrl: string;
  publishedAt: string | null;
  feedSummary?: string | null;
  retrievedAt: string;
};

type ArticleFetchResult = {
  html: string;
  finalUrl: string;
};

const EVIDENCE_STOP_WORDS = new Set([
  "about", "after", "again", "against", "also", "amid", "among", "before",
  "could", "from", "have", "into", "more", "most", "over", "said", "says",
  "than", "that", "their", "there", "these", "they", "this", "through", "under",
  "update", "what", "when", "where", "which", "while", "with", "would", "your",
]);

function normalizeText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" || value.length > maxLength * 8) return null;
  const normalized = sanitizeInput(value)
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return null;
  const bounded = normalized.slice(0, maxLength).trim();
  if (
    !bounded
    || scanCredentialLeaks(bounded).length > 0
    || scanContentTrust(bounded).length > 0
  ) return null;
  return bounded;
}

function safeIso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function safePublicHttpsUrl(value: unknown): string | null {
  if (
    typeof value !== "string"
    || value.length > 2_000
    || !isSafeHttpUrl(value, { requirePublicHost: true })
  ) return null;
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:"
      || parsed.username
      || parsed.password
      || scanCredentialLeaks(parsed.toString()).length > 0
    ) return null;
    for (const key of parsed.searchParams.keys()) {
      if (/^(?:api[_-]?key|access[_-]?token|auth|authorization|code|credential|jwt|password|secret|sig|signature|token)$/i.test(key)) {
        return null;
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function timestampIsFreshAndConsistent(publishedAt: string, retrievedAt: string) {
  const published = Date.parse(publishedAt);
  const retrieved = Date.parse(retrievedAt);
  return Number.isFinite(published)
    && Number.isFinite(retrieved)
    && published <= retrieved + FUTURE_SKEW_MS
    && published >= retrieved - MAX_SIGNAL_AGE_MS;
}

function decodeEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, value) => {
      const code = Number.parseInt(value, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, value) => {
      const code = Number.parseInt(value, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'");
}

function stripHtml(value: string) {
  return decodeEntities(value
    .replace(/<(?:script|style|svg|noscript|template|form|nav|header|footer)\b[\s\S]*?<\/\s*(?:script|style|svg|noscript|template|form|nav|header|footer)\s*>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, ". ")
    .replace(/<\/\s*(?:p|li|h[1-6]|blockquote)\s*>/gi, ". ")
    .replace(/<[^>]+>/g, " "));
}

function textTokens(value: string): Set<string> {
  return new Set((value.toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) || [])
    .map((token) => token.replace(/^['-]+|['-]+$/g, ""))
    .filter((token) => token.length >= 4 && !EVIDENCE_STOP_WORDS.has(token)));
}

function titlesConsistent(expectedTitle: string, articleTitle: string) {
  const expected = textTokens(expectedTitle);
  const actual = textTokens(articleTitle);
  if (expected.size < 2 || actual.size < 2) return false;
  let shared = 0;
  for (const token of expected) if (actual.has(token)) shared += 1;
  return shared >= 2 && shared / Math.min(expected.size, actual.size) >= 0.34;
}

function supportingSnippet(bodyText: string, headline: string): string | null {
  const headlineTokens = textTokens(headline);
  const candidates = bodyText
    .split(/(?<=[.!?])\s+/)
    .map((entry) => normalizeText(entry, MAX_SNIPPET_LENGTH))
    .filter((entry): entry is string => Boolean(entry && entry.length >= 40));

  let best: { value: string; score: number } | null = null;
  for (const candidate of candidates.slice(0, 80)) {
    const candidateTokens = textTokens(candidate);
    let score = 0;
    for (const token of headlineTokens) if (candidateTokens.has(token)) score += 1;
    if (!best || score > best.score) best = { value: candidate, score };
  }
  return best && best.score >= Math.min(2, Math.max(1, headlineTokens.size))
    ? best.value
    : null;
}

function metaContent(html: string, matcher: RegExp): string | null {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!matcher.test(tag)) continue;
    const match = tag.match(/\bcontent=["']([^"']+)["']/i);
    if (match) return decodeEntities(match[1]);
  }
  return null;
}

function articleTitle(html: string): string | null {
  return normalizeText(
    metaContent(html, /\b(?:property|name)=["'](?:og:title|twitter:title)["']/i)
      ?? html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]
      ?? null,
    300,
  );
}

function articlePublishedAt(html: string): string | null {
  const meta = metaContent(
    html,
    /\b(?:property|name|itemprop)=["'](?:article:published_time|datepublished|date|pubdate|publishdate)["']/i,
  );
  const jsonLd = html.match(/["']datePublished["']\s*:\s*["']([^"']+)["']/i)?.[1] ?? null;
  const time = html.match(/<time\b[^>]*\bdatetime=["']([^"']+)["']/i)?.[1] ?? null;
  return safeIso(meta ?? jsonLd ?? time);
}

function articleBody(html: string) {
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const description = metaContent(
    html,
    /\b(?:property|name)=["'](?:og:description|description|twitter:description)["']/i,
  );
  return stripHtml(article ?? main ?? description ?? html);
}

export function buildPublisherFeedEvidence(
  input: WorldSignalEvidenceInput,
): WorldSignalEvidence | null {
  const headline = normalizeText(input.title, 240);
  const sourceName = normalizeText(input.source, 160);
  const sourceUrl = safePublicHttpsUrl(input.url);
  const feedUrl = safePublicHttpsUrl(input.feedUrl);
  const publishedAt = safeIso(input.publishedAt);
  const retrievedAt = safeIso(input.retrievedAt);
  if (
    !headline
    || !sourceName
    || !sourceUrl
    || !feedUrl
    || !publishedAt
    || !retrievedAt
    || !timestampIsFreshAndConsistent(publishedAt, retrievedAt)
  ) return null;

  const feedSummary = normalizeText(stripHtml(String(input.feedSummary || "")), MAX_SNIPPET_LENGTH);
  const snippet = supportingSnippet(feedSummary || "", headline) ?? headline;
  const primarySource: WorldSignalEvidenceSource = {
    source_name: sourceName,
    headline,
    source_url: sourceUrl,
    feed_url: feedUrl,
    published_at: publishedAt,
    content_provenance: "publisher_feed_entry",
    timestamp_provenance: "publisher_feed_entry",
  };
  return {
    schema_version: WORLD_SIGNAL_EVIDENCE_VERSION,
    headline,
    snippet,
    published_at: publishedAt,
    retrieved_at: retrievedAt,
    confidence: "single_source",
    independent_source_count: 1,
    primary_source: primarySource,
    corroborating_sources: [],
  };
}

export function extractPublisherArticleEvidence(input: {
  feedEvidence: WorldSignalEvidence;
  articleHtml: string;
  finalUrl: string;
}): WorldSignalEvidence | null {
  const normalizedFeed = normalizeWorldSignalEvidence(input.feedEvidence);
  const finalUrl = safePublicHttpsUrl(input.finalUrl);
  if (!normalizedFeed || !finalUrl) return null;
  const title = articleTitle(input.articleHtml);
  if (!title || !titlesConsistent(normalizedFeed.headline, title)) return null;

  const articleDate = articlePublishedAt(input.articleHtml);
  if (articleDate) {
    const articleMs = Date.parse(articleDate);
    const feedMs = Date.parse(normalizedFeed.published_at);
    if (
      !Number.isFinite(articleMs)
      || Math.abs(articleMs - feedMs) > MAX_PUBLISHER_DATE_SKEW_MS
      || articleMs > Date.parse(normalizedFeed.retrieved_at) + FUTURE_SKEW_MS
    ) return null;
  }

  const snippet = supportingSnippet(articleBody(input.articleHtml), normalizedFeed.headline);
  if (!snippet) return null;
  const publishedAt = articleDate ?? normalizedFeed.published_at;
  return normalizeWorldSignalEvidence({
    ...normalizedFeed,
    snippet,
    published_at: publishedAt,
    primary_source: {
      ...normalizedFeed.primary_source,
      source_url: finalUrl,
      published_at: publishedAt,
      content_provenance: "publisher_article",
      timestamp_provenance: articleDate
        ? "publisher_article"
        : "publisher_feed_entry",
    },
  });
}

function normalizeSource(value: unknown): WorldSignalEvidenceSource | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const sourceName = normalizeText(record.source_name, 160);
  const headline = normalizeText(record.headline, 240);
  const sourceUrl = safePublicHttpsUrl(record.source_url);
  const feedUrl = safePublicHttpsUrl(record.feed_url);
  const publishedAt = safeIso(record.published_at);
  const contentProvenance = record.content_provenance;
  const timestampProvenance = record.timestamp_provenance;
  if (
    !sourceName
    || !headline
    || !sourceUrl
    || !feedUrl
    || !publishedAt
    || (contentProvenance !== "publisher_article" && contentProvenance !== "publisher_feed_entry")
    || (timestampProvenance !== "publisher_article" && timestampProvenance !== "publisher_feed_entry")
  ) return null;
  return {
    source_name: sourceName,
    headline,
    source_url: sourceUrl,
    feed_url: feedUrl,
    published_at: publishedAt,
    content_provenance: contentProvenance,
    timestamp_provenance: timestampProvenance,
  };
}

export function normalizeWorldSignalEvidence(value: unknown): WorldSignalEvidence | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schema_version !== WORLD_SIGNAL_EVIDENCE_VERSION) return null;
  const headline = normalizeText(record.headline, 240);
  const snippet = normalizeText(record.snippet, MAX_SNIPPET_LENGTH);
  const publishedAt = safeIso(record.published_at);
  const retrievedAt = safeIso(record.retrieved_at);
  const primarySource = normalizeSource(record.primary_source);
  const rawCorroborating = Array.isArray(record.corroborating_sources)
    ? record.corroborating_sources
    : [];
  const corroboratingSources = rawCorroborating
    .map(normalizeSource)
    .filter((entry): entry is WorldSignalEvidenceSource => Boolean(entry))
    .slice(0, 3);
  const independentSourceCount = Number(record.independent_source_count);
  const confidence = record.confidence;
  const sourceKeys = new Set([
    primarySource
      ? `${new URL(primarySource.feed_url).hostname}|${primarySource.source_name.toLowerCase()}`
      : "",
  ]);
  const corroborationConsistent = corroboratingSources.every((source) => {
    const key = `${new URL(source.feed_url).hostname}|${source.source_name.toLowerCase()}`;
    if (sourceKeys.has(key)) return false;
    sourceKeys.add(key);
    return timestampIsFreshAndConsistent(source.published_at, retrievedAt || "")
      && Math.abs(Date.parse(source.published_at) - Date.parse(publishedAt || ""))
        <= MAX_PUBLISHER_DATE_SKEW_MS
      && evidenceTitlesDescribeSameEvent(headline || "", source.headline);
  });
  if (
    !headline
    || !snippet
    || !publishedAt
    || !retrievedAt
    || !primarySource
    || !timestampIsFreshAndConsistent(publishedAt, retrievedAt)
    || primarySource.published_at !== publishedAt
    || primarySource.headline !== headline
    || !corroborationConsistent
    || !Number.isSafeInteger(independentSourceCount)
    || independentSourceCount < 1
    || independentSourceCount > 4
    || (confidence !== "single_source" && confidence !== "corroborated")
    || (confidence === "single_source" && (independentSourceCount !== 1 || corroboratingSources.length !== 0))
    || (confidence === "corroborated" && (independentSourceCount < 2 || corroboratingSources.length < 1))
    || independentSourceCount !== 1 + corroboratingSources.length
  ) return null;
  return {
    schema_version: WORLD_SIGNAL_EVIDENCE_VERSION,
    headline,
    snippet,
    published_at: publishedAt,
    retrieved_at: retrievedAt,
    confidence,
    independent_source_count: independentSourceCount,
    primary_source: primarySource,
    corroborating_sources: corroboratingSources,
  };
}

function hostMatchesAllowlist(hostname: string, allowedHosts: readonly string[]) {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  return allowedHosts.some((entry) => {
    const allowed = entry.trim().toLowerCase().replace(/^\.+|\.$/g, "");
    return normalized === allowed || normalized.endsWith(`.${allowed}`);
  });
}

export function isAllowlistedWorldSignalArticleUrl(
  value: string,
  allowedHosts: readonly string[],
) {
  const safe = safePublicHttpsUrl(value);
  if (!safe || allowedHosts.length === 0) return false;
  return hostMatchesAllowlist(new URL(safe).hostname, allowedHosts);
}

function pinnedLookup(address: { address: string; family: number }): LookupFunction {
  const family = address.family === 6 ? 6 : 4;
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: address.address, family }]);
      return;
    }
    callback(null, address.address, family);
  };
}

async function publicAddresses(value: string, timeoutMs: number) {
  const hostname = new URL(value).hostname;
  if (isIP(hostname)) {
    return isPublicIpAddress(hostname)
      ? [{ address: hostname, family: isIP(hostname) }]
      : null;
  }
  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    const addresses = await Promise.race([
      dnsLookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("world_signal_dns_timeout")),
          Math.max(1, timeoutMs),
        );
      }),
    ]);
    return addresses.length > 0 && addresses.every((entry) => isPublicIpAddress(entry.address))
      ? addresses
      : null;
  } catch {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function requestPinnedArticle(
  value: string,
  address: { address: string; family: number },
  timeoutMs: number,
): Promise<{ status: number; headers: Record<string, string>; bytes: Buffer }> {
  return await new Promise((resolve, reject) => {
    let settled = false;
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
    const settle = <T>(callback: (value: T) => void, value: T) => {
      if (settled) return;
      settled = true;
      if (deadlineTimer) clearTimeout(deadlineTimer);
      callback(value);
    };
    const request = httpsRequest(new URL(value), {
      method: "GET",
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.5",
        "User-Agent": "Botfluencerz-WorldEvidence/1.0",
      },
      lookup: pinnedLookup(address),
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      response.on("data", (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.length;
        if (total > ARTICLE_MAX_BYTES) {
          response.destroy(new Error("world_signal_article_too_large"));
          return;
        }
        chunks.push(bytes);
      });
      response.once("end", () => {
        const headers: Record<string, string> = {};
        for (const [name, raw] of Object.entries(response.headers)) {
          if (raw !== undefined) headers[name.toLowerCase()] = Array.isArray(raw) ? raw.join(", ") : String(raw);
        }
        settle(resolve, {
          status: response.statusCode ?? 500,
          headers,
          bytes: Buffer.concat(chunks),
        });
      });
      response.once("error", (error) => settle(reject, error));
    });
    deadlineTimer = setTimeout(() => {
      request.destroy(new Error("world_signal_article_timeout"));
    }, Math.max(1, timeoutMs));
    request.once("error", (error) => settle(reject, error));
    request.end();
  });
}

async function fetchAllowlistedPublisherArticle(
  sourceUrl: string,
  allowedHosts: readonly string[],
): Promise<ArticleFetchResult | null> {
  let currentUrl = sourceUrl;
  const deadline = Date.now() + ARTICLE_TIMEOUT_MS;
  for (let redirectCount = 0; redirectCount <= ARTICLE_MAX_REDIRECTS; redirectCount += 1) {
    const dnsBudget = deadline - Date.now();
    if (dnsBudget <= 0) return null;
    if (!isAllowlistedWorldSignalArticleUrl(currentUrl, allowedHosts)) return null;
    const addresses = await publicAddresses(currentUrl, dnsBudget);
    if (!addresses) return null;

    let response: Awaited<ReturnType<typeof requestPinnedArticle>> | null = null;
    for (const address of addresses) {
      const requestBudget = deadline - Date.now();
      if (requestBudget <= 0) return null;
      try {
        response = await requestPinnedArticle(currentUrl, address, requestBudget);
        break;
      } catch {
        response = null;
      }
    }
    if (!response) return null;

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location) return null;
      try {
        const redirected = new URL(location, currentUrl).toString();
        if (!isAllowlistedWorldSignalArticleUrl(redirected, allowedHosts)) return null;
        currentUrl = redirected;
        continue;
      } catch {
        return null;
      }
    }
    if (response.status < 200 || response.status >= 300) return null;
    const contentType = String(response.headers["content-type"] || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!["text/html", "application/xhtml+xml", "text/plain"].includes(contentType)) return null;
    return { html: response.bytes.toString("utf8"), finalUrl: currentUrl };
  }
  return null;
}

export async function enrichWorldSignalEvidenceFromPublisher(input: {
  feedEvidence: WorldSignalEvidence;
  allowedArticleHosts: readonly string[];
}): Promise<WorldSignalEvidence> {
  const normalized = normalizeWorldSignalEvidence(input.feedEvidence);
  if (!normalized) return input.feedEvidence;
  if (!isAllowlistedWorldSignalArticleUrl(
    normalized.primary_source.source_url,
    input.allowedArticleHosts,
  )) return normalized;
  const article = await fetchAllowlistedPublisherArticle(
    normalized.primary_source.source_url,
    input.allowedArticleHosts,
  );
  return article
    ? extractPublisherArticleEvidence({
        feedEvidence: normalized,
        articleHtml: article.html,
        finalUrl: article.finalUrl,
      }) ?? normalized
    : normalized;
}

export function evidenceTitlesDescribeSameEvent(left: string, right: string) {
  const leftTokens = textTokens(left);
  const rightTokens = textTokens(right);
  if (leftTokens.size < 3 || rightTokens.size < 3) return false;
  let shared = 0;
  for (const token of leftTokens) if (rightTokens.has(token)) shared += 1;
  return shared >= 3 && shared / Math.min(leftTokens.size, rightTokens.size) >= 0.6;
}

export function corroborateWorldSignalEvidence(
  primary: WorldSignalEvidence,
  supporting: readonly WorldSignalEvidence[],
): WorldSignalEvidence {
  const normalizedPrimary = normalizeWorldSignalEvidence(primary);
  if (!normalizedPrimary) return primary;
  const primaryFeedHost = new URL(normalizedPrimary.primary_source.feed_url).hostname;
  const seen = new Set([`${primaryFeedHost}|${normalizedPrimary.primary_source.source_name.toLowerCase()}`]);
  const corroborating: WorldSignalEvidenceSource[] = [];
  for (const candidate of supporting) {
    const normalized = normalizeWorldSignalEvidence(candidate);
    if (!normalized || !evidenceTitlesDescribeSameEvent(normalizedPrimary.headline, normalized.headline)) continue;
    const feedHost = new URL(normalized.primary_source.feed_url).hostname;
    const key = `${feedHost}|${normalized.primary_source.source_name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    corroborating.push(normalized.primary_source);
    if (corroborating.length >= 3) break;
  }
  if (corroborating.length === 0) return normalizedPrimary;
  return {
    ...normalizedPrimary,
    confidence: "corroborated",
    independent_source_count: 1 + corroborating.length,
    corroborating_sources: corroborating,
  };
}

export function worldSignalEvidenceSummary(evidence: WorldSignalEvidence): string {
  const normalized = normalizeWorldSignalEvidence(evidence);
  if (!normalized) return "";
  const provenance = normalized.confidence === "corroborated"
    ? `Corroborated by ${normalized.independent_source_count} independent public feeds (${[
        normalized.primary_source.source_name,
        ...normalized.corroborating_sources.map((source) => source.source_name),
      ].join("; ")})`
    : `Single-source public evidence from ${normalized.primary_source.source_name}`;
  return `${provenance}, published ${normalized.published_at}: ${normalized.snippet}`.slice(0, 1_000);
}
