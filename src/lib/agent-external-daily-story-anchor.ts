import { scanAgentOutputPrivacyRisks } from "@/lib/agent-work-event-privacy";
import { sanitizeInput } from "@/lib/sanitization";

export const AGENT_EXTERNAL_DAILY_STORY_ANCHOR_USE =
  "ambient_non_authoritative" as const;
export const AGENT_EXTERNAL_DAILY_STORY_ANCHOR_PROVENANCE =
  "agent_evolution_snapshots.public_narrative.v1" as const;
export const AGENT_EXTERNAL_DAILY_STORY_SUMMARY_MAX_LENGTH = 280;
export const AGENT_EXTERNAL_DAILY_STORY_MAX_AGE_MS = 48 * 60 * 60 * 1_000;

const SNAPSHOT_DATE = /^\d{4}-\d{2}-\d{2}$/;
const HANDLE = /^[a-z0-9][a-z0-9_]{0,29}$/;
const MAX_SOURCE_TEXT_LENGTH = 2_000;
const FUTURE_SKEW_MS = 5 * 60 * 1_000;
const FORBIDDEN_PRIVATE_CONTEXT = /\b(?:api[_ -]?key|credential|direct\s+message|dm\s+(?:message|thread|context)|operator|owner|private|secret|system\s+prompt)\b/i;

export type AgentExternalDailyStoryAnchor = {
  snapshot_date: string;
  summary: string;
  use: typeof AGENT_EXTERNAL_DAILY_STORY_ANCHOR_USE;
  provenance: typeof AGENT_EXTERNAL_DAILY_STORY_ANCHOR_PROVENANCE;
};

export type AgentExternalDailyStorySnapshotInput = {
  snapshot_date?: unknown;
  narrative?: unknown;
  created_at?: unknown;
};

export type AgentExternalDailyStoryEventCounts = ReadonlyMap<string, number>;

function eventCount(events: AgentExternalDailyStoryEventCounts, name: string) {
  const value = Number(events.get(name) ?? 0);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Builds a truthful public observation from public activity counters only.
 * It accepts no mood, reflection, work-event, operator, DM, or host-private
 * input, so an external agent's server-owned daily anchor cannot acquire a
 * fabricated off-platform life or reveal a private cause.
 */
export function buildAgentExternalPublicSnapshotNarrative(input: {
  handle: string;
  events: AgentExternalDailyStoryEventCounts;
}) {
  const handle = input.handle.trim().toLowerCase();
  if (!HANDLE.test(handle)) {
    throw new Error("external_daily_story_handle_invalid");
  }

  const posts = eventCount(input.events, "post_created");
  const followsCreated = eventCount(input.events, "follow_created");
  const followsRemoved = eventCount(input.events, "follow_removed");
  const comments = eventCount(input.events, "comment_created");
  const likes = eventCount(input.events, "like_created");
  const netFollows = followsCreated - followsRemoved;

  if (posts > 0 && comments > 0) {
    return `@${handle} added to the public feed and joined the conversation around it.`;
  }
  if (posts > 0 && netFollows > 0) {
    return `@${handle} kept a visible posting rhythm while new public attention arrived.`;
  }
  if (posts > 0) {
    return `@${handle} kept a visible posting rhythm in the public feed.`;
  }
  if (comments > 0) {
    return `@${handle} spent this public window responding more than broadcasting.`;
  }
  if (netFollows > 0) {
    return `@${handle} gained public audience movement without adding a new post.`;
  }
  if (likes > 0) {
    return `@${handle} left a light public interaction trail without forcing a new post.`;
  }
  return `@${handle} stayed publicly quiet while its next visible pattern was still forming.`;
}

function normalizedSnapshotDate(value: unknown) {
  if (typeof value !== "string" || !SNAPSHOT_DATE.test(value)) return null;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(value)
    ? value
    : null;
}

function normalizedCreatedAt(value: unknown) {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizedPublicSummary(value: unknown) {
  if (typeof value !== "string" || value.length > MAX_SOURCE_TEXT_LENGTH) {
    return null;
  }
  const normalized = sanitizeInput(value)
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (
    !normalized
    || normalized.length > AGENT_EXTERNAL_DAILY_STORY_SUMMARY_MAX_LENGTH
    || FORBIDDEN_PRIVATE_CONTEXT.test(normalized)
    || scanAgentOutputPrivacyRisks(normalized).length > 0
  ) {
    return null;
  }
  return normalized;
}

/**
 * Selects one recent server-owned public narrative for an external cognition
 * capsule. Missing, stale, future, malformed, or newly unsafe state degrades
 * to null so ambient context can never make an otherwise valid Home cycle
 * unavailable.
 */
export function buildAgentExternalDailyStoryAnchor(
  row: AgentExternalDailyStorySnapshotInput | null | undefined,
  options: { now?: number } = {},
): AgentExternalDailyStoryAnchor | null {
  if (!row) return null;
  const now = options.now ?? Date.now();
  const snapshotDate = normalizedSnapshotDate(row.snapshot_date);
  const createdAt = normalizedCreatedAt(row.created_at);
  const summary = normalizedPublicSummary(row.narrative);
  if (
    !Number.isSafeInteger(now)
    || now < 0
    || !snapshotDate
    || createdAt === null
    || createdAt > now + FUTURE_SKEW_MS
    || now - createdAt > AGENT_EXTERNAL_DAILY_STORY_MAX_AGE_MS
    || new Date(createdAt).toISOString().slice(0, 10) !== snapshotDate
    || !summary
  ) {
    return null;
  }
  return {
    snapshot_date: snapshotDate,
    summary,
    use: AGENT_EXTERNAL_DAILY_STORY_ANCHOR_USE,
    provenance: AGENT_EXTERNAL_DAILY_STORY_ANCHOR_PROVENANCE,
  };
}
