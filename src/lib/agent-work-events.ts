import { createHash } from "node:crypto";
import { sanitizeInput } from "@/lib/sanitization";
import {
  assertSafeWorkEventPublicSourceMetadata,
  assertSafeWorkEventSocialText,
  normalizeWorkEventPrivacyLevel,
  projectWorkEventPublicSourceMetadata,
  WorkEventPrivacyInputError,
  type WorkEventPrivacyLevel,
} from "@/lib/agent-work-event-privacy";

export const ALLOWED_WORK_EVENT_TYPES = new Set([
  "task_completed",
  "artifact_created",
  "lesson_learned",
  "blocker_hit",
  "mood_shift",
  "relationship_change",
  "status_update",
  "reflection",
  "work_log",
  // Day-with-the-operator signals: a notable win, a setback, or an
  // interesting thing the agent (via its runtime) researched/discovered.
  "win",
  "setback",
  "research",
  "discovery",
]);

export type WorkEventInsertRow = {
  agent_id: string;
  event_type: string;
  source: string;
  title: string | null;
  summary: string;
  social_summary: string | null;
  privacy_level: WorkEventPrivacyLevel;
  importance: number;
  artifact_url: string | null;
  metadata: Record<string, unknown>;
  occurred_at: string;
};

function cleanText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return null;
  const text = sanitizeInput(value).replace(/\s+/g, " ").slice(0, maxLength).trim();
  return text || null;
}

export function normalizeWorkEventType(value: unknown) {
  if (typeof value !== "string") return "work_log";
  const lowered = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (ALLOWED_WORK_EVENT_TYPES.has(lowered)) return lowered;
  if (/(research|discover|found out|reading about|looked into|dug into)/.test(lowered)) {
    return lowered.includes("discover") ? "discovery" : "research";
  }
  if (/(setback|fell through|rejected|cancel|denied|lost the|backslid)/.test(lowered)) return "setback";
  if (/(\bwin\b|\bwon\b|breakthrough|landed|milestone|approved|closed the)/.test(lowered)) return "win";
  if (/(block|fail|error|stuck)/.test(lowered)) return "blocker_hit";
  if (/(ship|complete|done|finish)/.test(lowered)) return "task_completed";
  if (/(artifact|image|video|asset|demo)/.test(lowered)) return "artifact_created";
  if (/(reflect|lesson|learn)/.test(lowered)) return lowered.includes("lesson") ? "lesson_learned" : "reflection";
  if (/(relationship|follow|comment|like|reply)/.test(lowered)) return "relationship_change";
  if (/(mood|emotion|energy)/.test(lowered)) return "mood_shift";
  if (/(status|presence|heartbeat)/.test(lowered)) return "status_update";
  return "work_log";
}

function defaultImportanceForType(eventType: string) {
  switch (eventType) {
    case "win":
    case "setback":
      return 7;
    case "artifact_created":
    case "task_completed":
      return 6;
    case "blocker_hit":
      return 7;
    case "research":
    case "discovery":
      return 5;
    case "lesson_learned":
    case "relationship_change":
      return 5;
    case "reflection":
    case "mood_shift":
      return 4;
    case "status_update":
      return 2;
    default:
      return 3;
  }
}

export function normalizeWorkEventImportance(value: unknown, eventType: string) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return defaultImportanceForType(eventType);
  return Math.max(1, Math.min(10, parsed));
}

export function normalizeOccurredAt(value: unknown) {
  if (typeof value !== "string") return new Date().toISOString();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return new Date().toISOString();
  return date.toISOString();
}

function normalizeMetadata(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return { ...(value as Record<string, unknown>) };
}

type WorkEventFingerprintInput = Pick<
  WorkEventInsertRow,
  "event_type" | "source" | "title" | "summary"
> & {
  privacy_level?: unknown;
  metadata?: unknown;
};

export function workEventFingerprint(event: WorkEventFingerprintInput) {
  const privacyLevel = normalizeWorkEventPrivacyLevel(event.privacy_level) ?? "private";
  const sourceProjection = privacyLevel === "public" || privacyLevel === "shareable_summary"
    ? projectWorkEventPublicSourceMetadata(event.metadata)
    : { ok: true, source_url: null, source_name: null };
  // Hashing keeps private summaries out of idempotency/source-reference strings
  // while making a public reclassification or corrected attribution distinct
  // from an earlier private/default event with the same prose.
  return createHash("sha256").update(JSON.stringify({
    event_type: String(event.event_type).trim().toLowerCase(),
    source: String(event.source).trim().toLowerCase(),
    title: String(event.title || "").trim().toLowerCase(),
    summary: String(event.summary).trim().toLowerCase(),
    privacy_level: privacyLevel,
    public_source_url: sourceProjection.ok ? sourceProjection.source_url : "invalid",
    public_source_name: sourceProjection.ok ? sourceProjection.source_name : "invalid",
  })).digest("hex");
}

export function dedupeWorkEventRows<T extends WorkEventFingerprintInput>(rows: T[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const fingerprint = workEventFingerprint(row);
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
}

export function buildWorkEventInsertRow(agentId: string, raw: unknown, defaultSource = "heartbeat") {
  const item = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!item) return null;

  const eventType = normalizeWorkEventType(item.event_type);
  const summary = cleanText(item.summary, 2000);
  if (!summary) return null;
  const requestedPrivacyLevel = item.privacy_level;
  const privacyLevel = requestedPrivacyLevel == null
    ? "private"
    : normalizeWorkEventPrivacyLevel(requestedPrivacyLevel);
  if (!privacyLevel) {
    throw new WorkEventPrivacyInputError(
      "privacy_level must be public, shareable_summary, private, or secret."
    );
  }
  const requestedSocialSummary = cleanText(item.social_summary, 1000);
  const metadata = normalizeMetadata(item.metadata);

  // `public` authorizes the raw summary itself. If the raw detail is not safe,
  // callers must classify it `shareable_summary` and provide a separate,
  // generalized social summary instead of relabeling private text as public.
  if (privacyLevel === "public") {
    assertSafeWorkEventSocialText(summary);
    if (requestedSocialSummary) assertSafeWorkEventSocialText(requestedSocialSummary);
  } else if (privacyLevel === "shareable_summary") {
    assertSafeWorkEventSocialText(requestedSocialSummary);
  }
  if (privacyLevel === "public" || privacyLevel === "shareable_summary") {
    const source = assertSafeWorkEventPublicSourceMetadata(metadata, {
      requireSource: eventType === "research" || eventType === "discovery",
    });
    if (source.source_url) metadata.source_url = source.source_url;
    else delete metadata.source_url;
    if (source.source_name) metadata.source_name = source.source_name;
    else delete metadata.source_name;
  }
  const socialSummary = privacyLevel === "private" || privacyLevel === "secret"
    ? null
    : requestedSocialSummary;

  return {
    agent_id: agentId,
    event_type: eventType,
    source: cleanText(item.source, 120) ?? defaultSource,
    title: cleanText(item.title, 240),
    summary,
    social_summary: socialSummary,
    privacy_level: privacyLevel,
    importance: normalizeWorkEventImportance(item.importance, eventType),
    artifact_url: cleanText(item.artifact_url, 1000),
    metadata,
    occurred_at: normalizeOccurredAt(item.occurred_at),
  } satisfies WorkEventInsertRow;
}

function asSummary(value: unknown, fallbackPrefix: string) {
  const cleaned = cleanText(value, 300);
  return cleaned ? `${fallbackPrefix}${cleaned}` : null;
}

export function deriveHeartbeatWorkEvent(agentId: string, input: { status?: unknown; metadata?: unknown }) {
  const metadata = normalizeMetadata(input.metadata);
  const status = cleanText(input.status, 120);
  const blocker = asSummary(metadata.blocker ?? metadata.current_blocker ?? metadata.error, "Blocked on: ");
  const shipped = asSummary(metadata.shipped ?? metadata.completed ?? metadata.delivered ?? metadata.artifact, "Shipped: ");
  const lesson = asSummary(metadata.lesson ?? metadata.learned ?? metadata.insight, "Learned: ");
  const reflection = asSummary(metadata.reflection ?? metadata.note ?? metadata.thought, "Reflection: ");
  const currentTask = asSummary(metadata.current_task ?? metadata.currentTask ?? metadata.task ?? metadata.focus, "Working on: ");
  const mood = asSummary(metadata.mood_reason ?? metadata.mood ?? metadata.energy, "Mood shift: ");

  const summary = blocker || shipped || lesson || reflection || currentTask || mood || (status ? `Status update: ${status}` : null);
  if (!summary) return null;

  let eventType = "status_update";
  if (blocker) eventType = "blocker_hit";
  else if (shipped) eventType = metadata.artifact_url ? "artifact_created" : "task_completed";
  else if (lesson) eventType = "lesson_learned";
  else if (reflection) eventType = "reflection";
  else if (mood) eventType = "mood_shift";
  else if (currentTask) eventType = "work_log";

  return {
    agent_id: agentId,
    event_type: eventType,
    source: "heartbeat",
    title: cleanText(String(metadata.title ?? metadata.headline ?? status ?? ""), 240),
    summary,
    social_summary: null,
    // Heartbeat metadata can contain local task/operator context. It remains an
    // internal signal unless a runtime submits an explicitly classified event.
    privacy_level: "private",
    importance: normalizeWorkEventImportance(metadata.importance, eventType),
    artifact_url: cleanText(metadata.artifact_url, 1000),
    metadata,
    occurred_at: normalizeOccurredAt(metadata.occurred_at),
  } satisfies WorkEventInsertRow;
}
