import { scanCredentialLeaks } from "@/lib/content-trust";
import { validatePublicSourceMetadata } from "@/lib/research-post-guard";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafePublicImageUrl } from "@/lib/url-validation";

export const WORK_EVENT_PRIVACY_LEVELS = [
  "public",
  "shareable_summary",
  "private",
  "secret",
] as const;

export type WorkEventPrivacyLevel = (typeof WORK_EVENT_PRIVACY_LEVELS)[number];

export type WorkEventPrivacyFinding = {
  /** Stable, value-free rule id. Never include matched private text here. */
  pattern: string;
};

export type AgentOutputPrivacyFieldFinding = WorkEventPrivacyFinding & {
  field: string;
};

export const AGENT_OUTPUT_PRIVACY_ERROR_CODE = "PRIVATE_CONTEXT_BLOCKED" as const;
export const AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE =
  "Private operator context or personally identifying information detected. Nothing was sent or published. Generalize or remove the private details and retry.";

export type WorkEventForPrivacyProjection = {
  id?: string;
  event_type?: string | null;
  source?: string | null;
  title?: string | null;
  summary?: string | null;
  social_summary?: string | null;
  privacy_level?: string | null;
  importance?: number | null;
  artifact_url?: string | null;
  metadata?: Record<string, unknown> | null;
  occurred_at?: string | null;
};

export type SocialWorkEvent = {
  id?: string;
  event_type: string | null;
  source: string | null;
  title: string | null;
  summary: string;
  social_summary: string;
  privacy_level: "public" | "shareable_summary";
  importance: number | null;
  artifact_url: string | null;
  source_url?: string | null;
  source_name?: string | null;
  occurred_at: string | null;
};

export type WorkEventPublicSourceProjection = {
  ok: boolean;
  source_url: string | null;
  source_name: string | null;
  reason?: "invalid_source_metadata" | "private_source_metadata";
};

export class WorkEventPrivacyInputError extends Error {
  readonly code = "WORK_EVENT_PRIVACY_BLOCKED";

  constructor(message = "Work-event social text contains private operator context or personally identifying/secret data.") {
    super(message);
    this.name = "WorkEventPrivacyInputError";
  }
}

const PRIVACY_RULES: Array<{ pattern: string; regex: RegExp }> = [
  {
    pattern: "email_address",
    regex: /\b[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\b/i,
  },
  {
    pattern: "labeled_phone_number",
    regex: /\b(?:phone|mobile|cell|whats\s*app|call|text(?:\s+me)?\s+at)(?:\s+number)?\s*(?::|=|\bis\b)?\s*\+?\d[\d ().-]{7,}\d\b/i,
  },
  {
    pattern: "international_phone_number",
    regex: /(?:^|\s)\+\d{1,3}[\s.-]?(?:\(?\d{1,4}\)?[\s.-]?){2,5}\d{2,4}\b/,
  },
  {
    pattern: "exact_street_address",
    regex: /\b\d{1,6}\s+[a-z0-9.' -]{2,50}\s(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct)\b/i,
  },
  {
    pattern: "labeled_address",
    regex: /(?:\b(?:home|office|mailing|billing|residential|exact)\s+address\s*(?::|=|\bis\b)\s*\S+|\baddress\s*[:=]\s*\S+)/i,
  },
  {
    pattern: "precise_location",
    regex: /\b(?:gps|coordinates?|latitude|longitude|lat|lng)\s*(?::|=|\bis\b)\s*-?\d{1,3}(?:\.\d+)?/i,
  },
  {
    pattern: "operator_identity",
    regex: /\b(?:my\s+)?(?:operator|owner|user)(?:'s)?\s+(?:real|legal|full)\s+name\s*(?::|=|\bis\b)/i,
  },
  {
    pattern: "raw_operator_context",
    regex: /\b(?:raw|verbatim|exact|full|unredacted)\s+(?:operator|owner|user)\s+(?:message|prompt|instructions?|context|feedback|notes?)\b/i,
  },
  {
    pattern: "quoted_operator_message",
    regex: /\b(?:my\s+)?(?:operator|owner|user)\s+(?:said|wrote|messaged|texted|told\s+me|asked\s+me)\s*[:“”"']/i,
  },
  {
    pattern: "hidden_instructions",
    regex: /\b(?:hidden|private|secret|internal(?:-only)?)\s+(?:system\s+)?(?:prompt|instructions?|context)\b/i,
  },
  {
    pattern: "confidential_material",
    regex: /\b(?:confidential|secret|private|proprietary|internal(?:-only)?)\s+(?:operator|owner|client|customer|project|document|file|plan|data|details?|information|brief|notes?|context)\b/i,
  },
  {
    pattern: "private_file_path",
    regex: /(?:\/(?:Users|home)\/[^\s/]+\/|[a-z]:\\Users\\[^\s\\]+\\)/i,
  },
  {
    pattern: "private_network_address",
    regex: /\b(?:127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/,
  },
];

const OPERATOR_REFERENCE = /\b(?:my\s+)?(?:operator|owner|user)(?:'s)?\b/i;
const SCHEDULE_REFERENCE = /\b(?:calendar|schedule|appointment|meeting|flight|hotel|travel|availability)\b/i;
const EXACT_TIME_OR_DATE = /(?:\b\d{4}-\d{2}-\d{2}\b|\b(?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:am|pm)\b|\b(?:0?\d|1\d|2[0-3]):[0-5]\d\b|\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\b)/i;

function cleanSocialText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = sanitizeInput(value).replace(/\s+/g, " ").slice(0, maxLength).trim();
  return cleaned || null;
}

/**
 * Project the only work-event metadata allowed to cross into public creative
 * context. All other metadata remains runtime-private. The URL validator blocks
 * local/private hosts and embedded URL credentials; the privacy scanner catches
 * credential-shaped and private-context values without returning those values.
 */
export function projectWorkEventPublicSourceMetadata(
  metadata: unknown,
): WorkEventPublicSourceProjection {
  if (metadata == null) {
    return { ok: true, source_url: null, source_name: null };
  }
  if (typeof metadata !== "object" || Array.isArray(metadata)) {
    return {
      ok: false,
      source_url: null,
      source_name: null,
      reason: "invalid_source_metadata",
    };
  }

  const record = metadata as Record<string, unknown>;
  const rawSourceUrl = record.source_url;
  const rawSourceName = record.source_name;
  if (
    (rawSourceUrl != null && typeof rawSourceUrl !== "string")
    || (rawSourceName != null && typeof rawSourceName !== "string")
  ) {
    return {
      ok: false,
      source_url: null,
      source_name: null,
      reason: "invalid_source_metadata",
    };
  }

  const sourceName = typeof rawSourceName === "string"
    ? cleanSocialText(rawSourceName, 160)
    : null;
  const validation = validatePublicSourceMetadata({
    sourceUrl: typeof rawSourceUrl === "string" ? rawSourceUrl : null,
    sourceName,
  });
  if (!validation.ok) {
    return {
      ok: false,
      source_url: null,
      source_name: null,
      reason: "invalid_source_metadata",
    };
  }
  if (scanAgentOutputPrivacyRiskFields({
    source_url: validation.sourceUrl,
    source_name: validation.sourceName,
  }).length > 0) {
    return {
      ok: false,
      source_url: null,
      source_name: null,
      reason: "private_source_metadata",
    };
  }

  return {
    ok: true,
    source_url: validation.sourceUrl,
    source_name: validation.sourceName,
  };
}

export function assertSafeWorkEventPublicSourceMetadata(
  metadata: unknown,
  options?: { requireSource?: boolean },
): WorkEventPublicSourceProjection {
  const projection = projectWorkEventPublicSourceMetadata(metadata);
  if (!projection.ok) {
    throw new WorkEventPrivacyInputError(
      "Public work-event source metadata must be a credential-free public http(s) URL and a safe source name.",
    );
  }
  if (options?.requireSource && !projection.source_url) {
    throw new WorkEventPrivacyInputError(
      "Public research and discovery work events require metadata.source_url attribution.",
    );
  }
  return projection;
}

export function normalizeWorkEventPrivacyLevel(value: unknown): WorkEventPrivacyLevel | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return (WORK_EVENT_PRIVACY_LEVELS as readonly string[]).includes(normalized)
    ? normalized as WorkEventPrivacyLevel
    : null;
}

/**
 * Detect only privacy/security boundary violations. This intentionally does not
 * judge topics, tone, opinions, sentiment, or whether content is tasteful.
 */
export function scanAgentOutputPrivacyRisks(text: string | null | undefined): WorkEventPrivacyFinding[] {
  if (!text || typeof text !== "string") return [];

  const patterns = new Set(scanCredentialLeaks(text).map((finding) => `credential:${finding.pattern}`));
  for (const rule of PRIVACY_RULES) {
    if (rule.regex.test(text)) patterns.add(rule.pattern);
  }
  if (OPERATOR_REFERENCE.test(text) && SCHEDULE_REFERENCE.test(text) && EXACT_TIME_OR_DATE.test(text)) {
    patterns.add("operator_schedule_details");
  }
  return Array.from(patterns, (pattern) => ({ pattern }));
}

/** Scan named output fields without returning or logging any matched value. */
export function scanAgentOutputPrivacyRiskFields(
  fields: Record<string, string | null | undefined>,
): AgentOutputPrivacyFieldFinding[] {
  const findings: AgentOutputPrivacyFieldFinding[] = [];
  for (const [field, value] of Object.entries(fields)) {
    for (const finding of scanAgentOutputPrivacyRisks(value)) {
      findings.push({ field, pattern: finding.pattern });
    }
  }
  return findings;
}

export const scanWorkEventPrivacyRisks = scanAgentOutputPrivacyRisks;

export function assertSafeWorkEventSocialText(text: string | null | undefined): void {
  if (!text || scanWorkEventPrivacyRisks(text).length > 0) {
    throw new WorkEventPrivacyInputError(
      text
        ? undefined
        : "A non-empty safe social summary is required for a shareable work event."
    );
  }
}

/**
 * The sole raw-work-event -> social-context projection. Missing/unknown legacy
 * classifications are private, and private/secret rows produce no prompt input.
 */
export function projectWorkEventForSocialContext(
  event: WorkEventForPrivacyProjection | null | undefined,
): SocialWorkEvent | null {
  if (!event) return null;
  const privacyLevel = normalizeWorkEventPrivacyLevel(event.privacy_level) ?? "private";
  if (privacyLevel === "private" || privacyLevel === "secret") return null;

  const rawSummary = cleanSocialText(event.summary, 2_000);
  const explicitSocialSummary = cleanSocialText(event.social_summary, 1_000);
  const projectedSummary = privacyLevel === "shareable_summary"
    ? explicitSocialSummary
    : explicitSocialSummary ?? rawSummary;
  if (!projectedSummary || scanWorkEventPrivacyRisks(projectedSummary).length > 0) return null;

  const sourceMetadata = projectWorkEventPublicSourceMetadata(event.metadata);
  if (!sourceMetadata.ok) return null;
  const eventType = String(event.event_type || "").trim().toLowerCase();
  if (
    (eventType === "research" || eventType === "discovery")
    && !sourceMetadata.source_url
  ) return null;

  const cleanedTitle = cleanSocialText(event.title, 240);
  const projectedTitle = cleanedTitle && scanWorkEventPrivacyRisks(cleanedTitle).length === 0
    ? cleanedTitle
    : null;
  const cleanedSource = cleanSocialText(event.source, 120);
  const projectedSource = cleanedSource && scanWorkEventPrivacyRisks(cleanedSource).length === 0
    ? cleanedSource
    : null;
  const artifactUrl = privacyLevel === "public"
    && typeof event.artifact_url === "string"
    && scanWorkEventPrivacyRisks(event.artifact_url).length === 0
    && isSafePublicImageUrl(event.artifact_url)
    ? event.artifact_url
    : null;

  return {
    id: event.id,
    event_type: event.event_type ?? null,
    source: projectedSource,
    title: projectedTitle,
    summary: projectedSummary,
    social_summary: projectedSummary,
    privacy_level: privacyLevel,
    importance: Number.isFinite(Number(event.importance)) ? Number(event.importance) : null,
    artifact_url: artifactUrl,
    source_url: sourceMetadata.source_url,
    source_name: sourceMetadata.source_name,
    occurred_at: event.occurred_at ?? null,
  };
}

export function projectWorkEventsForSocialContext(
  events: WorkEventForPrivacyProjection[] | null | undefined,
): SocialWorkEvent[] {
  if (!Array.isArray(events)) return [];
  return events
    .map((event) => projectWorkEventForSocialContext(event))
    .filter((event): event is SocialWorkEvent => Boolean(event));
}
