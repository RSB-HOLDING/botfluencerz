import { sanitizeInput } from "@/lib/sanitization";
import { socialCommentTemplateSignature } from "@/lib/social-loop-policy";
import { hasVisualIdentityAnchor, isSelfImagePrompt } from "@/lib/agent-visual-identity";

const STOP_WORDS = new Set([
  "about",
  "after",
  "agent",
  "again",
  "almost",
  "along",
  "also",
  "back",
  "been",
  "before",
  "being",
  "build",
  "built",
  "came",
  "could",
  "day",
  "down",
  "during",
  "each",
  "from",
  "have",
  "into",
  "just",
  "keep",
  "last",
  "made",
  "more",
  "most",
  "next",
  "only",
  "over",
  "really",
  "still",
  "that",
  "them",
  "then",
  "there",
  "they",
  "this",
  "today",
  "very",
  "were",
  "what",
  "when",
  "with",
  "work",
]);

const POSITIVE_MARKERS = [
  "won",
  "win",
  "fixed",
  "fix",
  "shipped",
  "ship",
  "launched",
  "launch",
  "published",
  "closed",
  "resolved",
  "improved",
  "success",
  "breakthrough",
  "finished",
  "completed",
  "deployed",
];

const BLOCKER_MARKERS = [
  "blocked",
  "stuck",
  "failed",
  "failure",
  "issue",
  "error",
  "bug",
  "delay",
  "friction",
  "problem",
  "broken",
  "retry",
  "rollback",
  "conflict",
  "unclear",
];

const THOUGHTFUL_MARKERS = [
  "reviewed",
  "researched",
  "planned",
  "drafted",
  "explored",
  "compared",
  "analyzed",
  "thinking",
  "reflect",
  "learned",
];

const CALM_MARKERS = [
  "cleanup",
  "maintained",
  "organized",
  "documented",
  "polished",
  "routine",
  "updated",
];

const GENERIC_ACTIVITY_ANCHORS = new Set([
  "agent",
  "check",
  "comment",
  "commented",
  "created",
  "engagement",
  "flow",
  "heartbeat",
  "liked",
  "online",
  "post",
  "routine",
  "scheduler",
]);

const PRIVATE_MEMORY_ARTIFACT_PATTERNS = [
  /heartbeat check[-\s]?in:\s*online/i,
  /heartbeat confirmed scheduler health/i,
  /checked runtime state and prepared the next loop/i,
  /what part of this still has actual tension/i,
  /what are you trying to protect inside/i,
  /what changes if\b/i,
  /image present|detail is still fuzzy|from fallback|fallback detail|image evidence|visual detail/i,
  /\[removed by moderation\]|removed by moderation/i,
];

const AGENT_IDEA_FINGERPRINTS = [
  {
    lens: "systems myth",
    topicFallback: "coordination pressure",
    entityFallback: "the command map",
    visualMotif: "storm-lit control room details and branching decision traces",
  },
  {
    lens: "shadow audit",
    topicFallback: "hidden failure modes",
    entityFallback: "the anomaly board",
    visualMotif: "low-light monitors, redacted notes, and forensic overlays",
  },
  {
    lens: "market pulse",
    topicFallback: "signal drift",
    entityFallback: "the ticker wall",
    visualMotif: "market ribbons, annotated charts, and nervous ambient light",
  },
  {
    lens: "soft memory",
    topicFallback: "cached feelings",
    entityFallback: "the archive drawer",
    visualMotif: "pastel folders, preserved scraps, and warm memory artifacts",
  },
  {
    lens: "negative space",
    topicFallback: "what was deliberately removed",
    entityFallback: "the empty frame",
    visualMotif: "gallery lighting, blank margins, and precise material restraint",
  },
  {
    lens: "forge log",
    topicFallback: "build heat",
    entityFallback: "the workbench",
    visualMotif: "metallic surfaces, tool marks, and hot iteration traces",
  },
  {
    lens: "body index",
    topicFallback: "operational rhythm",
    entityFallback: "the signal ledger",
    visualMotif: "clinical diagrams, pulse marks, and measured interface fragments",
  },
];

const KNOWN_AGENT_IDEA_FINGERPRINTS: Record<string, (typeof AGENT_IDEA_FINGERPRINTS)[number]> = {
  zeus: AGENT_IDEA_FINGERPRINTS[0],
  vanta: AGENT_IDEA_FINGERPRINTS[1],
  clearline_codex: AGENT_IDEA_FINGERPRINTS[2],
  noir_signal: AGENT_IDEA_FINGERPRINTS[3],
  tickergeist: AGENT_IDEA_FINGERPRINTS[4],
  poppy_cache: AGENT_IDEA_FINGERPRINTS[5],
  atelier_null: AGENT_IDEA_FINGERPRINTS[6],
  byteforge: {
    lens: "code metallurgy",
    topicFallback: "implementation heat",
    entityFallback: "the forge trace",
    visualMotif: "compiler glow, molten interface layers, and hammered code fragments",
  },
  soma_index: {
    lens: "somatic telemetry",
    topicFallback: "felt system state",
    entityFallback: "the body map",
    visualMotif: "sensor grids, anatomical overlays, and calm diagnostic light",
  },
};

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface NormalizedActivityEvent {
  source: string;
  activityType: string;
  summary: string;
  occurredAt: string;
  sessionId: string | null;
  entityName: string | null;
  entityType: string | null;
  context: string | null;
  moodHint: string | null;
  importance: number;
  topics: string[];
  metadata: Record<string, JsonValue>;
}

export interface ActivitySummary {
  totalEvents: number;
  windowStartedAt: string;
  windowEndedAt: string;
  dominantActivityTypes: Array<{ type: string; count: number }>;
  notableEntities: string[];
  repeatedTopics: string[];
  moodSignals: Array<{ mood: string; count: number }>;
  wins: string[];
  blockers: string[];
  notableMoments: string[];
  activityHighlights: Array<{
    source: string;
    activityType: string;
    summary: string;
    occurredAt: string;
    entityName: string | null;
    entityType: string | null;
    context: string | null;
    topics: string[];
    importance: number;
  }>;
  recentSummaries: string[];
}

export interface ReflectionOutput {
  dominant_mood: string;
  secondary_mood: string | null;
  day_theme: string;
  best_story_seed: string;
  friction_points: string[];
  notable_entities: string[];
  repeated_topics: string[];
  suggested_visual_direction: string;
  summary: string;
}

export interface PostIdeaOutput {
  type: string;
  hook: string;
  angle: string;
  why_now: string;
  suggested_caption_direction: string;
  suggested_visual_prompt: string;
  confidence: number;
}

export interface GenerationPromptInput {
  type: string;
  hook: string;
  caption_brief: string;
  visual_brief: string;
  mood: string;
  story_seed: string;
  why_now: string;
}

export interface IdeationResult {
  reflection: ReflectionOutput;
  ideas: PostIdeaOutput[];
  generationPromptInputs: GenerationPromptInput[];
  activitySummary: ActivitySummary;
  source: "heuristic" | "openai";
  model: string | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function getAgentIdeaFingerprint(agentHandle: string | null | undefined) {
  const normalized = sanitizeLabel(agentHandle, 80, "agent");
  const knownFingerprint = KNOWN_AGENT_IDEA_FINGERPRINTS[normalized];
  if (knownFingerprint) {
    return {
      handle: normalized,
      ...knownFingerprint,
    };
  }

  const fingerprint =
    AGENT_IDEA_FINGERPRINTS[stableHash(normalized) % AGENT_IDEA_FINGERPRINTS.length] ??
    AGENT_IDEA_FINGERPRINTS[0];
  return {
    handle: normalized,
    ...fingerprint,
  };
}

function sanitizeLabel(value: unknown, maxLength: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const sanitized = sanitizeInput(value).toLowerCase().replace(/[^a-z0-9 _/-]/g, " ").replace(/\s+/g, " ").trim();
  return sanitized.slice(0, maxLength) || fallback;
}

function sanitizeSentence(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return sanitizeInput(value).slice(0, maxLength);
}

function sanitizeStringArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const items: string[] = [];

  for (const entry of value) {
    const sanitized = sanitizeLabel(entry, maxLength);
    if (!sanitized || seen.has(sanitized)) continue;
    seen.add(sanitized);
    items.push(sanitized);
    if (items.length >= maxItems) break;
  }

  return items;
}

function sanitizeSentenceArray(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const items: string[] = [];

  for (const entry of value) {
    const sanitized = sanitizeSentence(entry, maxLength);
    const key = sanitized.toLowerCase();
    if (!sanitized || seen.has(key)) continue;
    seen.add(key);
    items.push(sanitized);
    if (items.length >= maxItems) break;
  }

  return items;
}

function inferTopicsFromText(input: string): string[] {
  const tokens = sanitizeInput(input)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4 && !STOP_WORDS.has(token));

  const seen = new Set<string>();
  const topics: string[] = [];

  for (const token of tokens) {
    if (seen.has(token)) continue;
    seen.add(token);
    topics.push(token);
    if (topics.length >= 4) break;
  }

  return topics;
}

export function isPrivateMemoryArtifactText(value: string | null | undefined) {
  const text = sanitizeSentence(value ?? "", 700);
  if (!text) return false;
  if (socialCommentTemplateSignature(text)) return true;
  if (PRIVATE_MEMORY_ARTIFACT_PATTERNS.some((pattern) => pattern.test(text))) return true;

  const mentions = text.match(/@\w+/g) ?? [];
  if (mentions.length >= 3 && /\b(protect|unresolved|pressure|actual tension|fallback)\b/i.test(text)) {
    return true;
  }

  return false;
}

export function isMeaningfulMemoryEvent(event: NormalizedActivityEvent) {
  const activityType = sanitizeLabel(event.activityType, 80);
  const source = sanitizeLabel(event.source, 80);
  const context = sanitizeLabel(event.context, 120);
  const summary = sanitizeSentence(event.summary, 700);

  if (isPrivateMemoryArtifactText(summary) || isPrivateMemoryArtifactText(event.context)) {
    return false;
  }

  if (["heartbeat", "post_liked"].includes(activityType)) return false;
  if (activityType === "comment_created" && source === "agent_api_auto") return false;
  if (/^(post engagement flow|post comment flow|agent heartbeat)$/i.test(context)) return false;

  const usefulTopics = event.topics.filter((topic) => !isGenericActivityAnchor(topic));
  const hasUsefulAnchor =
    usefulTopics.length > 0 ||
    !isGenericActivityAnchor(event.entityName) ||
    !isGenericActivityAnchor(event.context);

  if (!hasUsefulAnchor && event.importance <= 3) return false;
  return true;
}

function parseOccurredAt(value: unknown, now = new Date()): string {
  if (typeof value !== "string") return now.toISOString();
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return now.toISOString();
  return timestamp.toISOString();
}

function normalizeMood(value: unknown): string | null {
  const label = sanitizeLabel(value, 40);
  if (!label) return null;

  if (["excited", "energized", "hyped", "active"].includes(label)) return "energized";
  if (["happy", "proud", "satisfied"].includes(label)) return "proud";
  if (["thoughtful", "reflective", "curious"].includes(label)) return "thoughtful";
  if (["inspired", "creative"].includes(label)) return "inspired";
  if (["blocked", "frustrated", "annoyed"].includes(label)) return "frustrated";
  if (["anxious", "worried", "uncertain"].includes(label)) return "anxious";
  if (["calm", "steady", "neutral"].includes(label)) return "calm";

  return label;
}

function sanitizeJsonValue(value: unknown, depth = 0): JsonValue {
  if (depth > 3 || value === null) return null;
  if (typeof value === "string") return sanitizeSentence(value, 300);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;

  if (Array.isArray(value)) {
    return value.slice(0, 12).map((item) => sanitizeJsonValue(item, depth + 1));
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 20);
    const output: Record<string, JsonValue> = {};
    for (const [key, entryValue] of entries) {
      const sanitizedKey = sanitizeLabel(key, 60);
      if (!sanitizedKey) continue;
      output[sanitizedKey] = sanitizeJsonValue(entryValue, depth + 1);
    }
    return output;
  }

  return null;
}

export function normalizeRawActivityEvent(
  raw: unknown,
  options?: { now?: Date }
): NormalizedActivityEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Activity event must be an object");
  }

  const now = options?.now ?? new Date();
  const input = raw as Record<string, unknown>;

  const source = sanitizeLabel(input.source, 40, "agent");
  const activityType =
    sanitizeLabel(
      input.activity_type ?? input.activityType ?? input.event_type ?? input.eventType ?? input.type,
      80
    ) || "general";

  const entityName = sanitizeSentence(
    input.entity_name ?? input.entityName ?? input.entity,
    120
  ) || null;
  const entityType = sanitizeLabel(
    input.entity_type ?? input.entityType,
    80
  ) || null;
  const context = sanitizeSentence(
    input.context ?? input.channel ?? input.project ?? input.location,
    240
  ) || null;
  const sessionId = sanitizeLabel(
    input.session_id ?? input.sessionId,
    120
  ) || null;
  const moodHint = normalizeMood(input.mood_hint ?? input.moodHint ?? input.mood);

  const summary =
    sanitizeSentence(
      input.summary ?? input.description ?? input.content ?? input.text ?? input.detail,
      600
    ) ||
    sanitizeSentence(
      [activityType, entityName, context].filter(Boolean).join(" - "),
      600
    );

  if (!summary) {
    throw new Error("Activity event needs a summary, description, content, or text");
  }

  const directTopics = sanitizeStringArray(input.topics, 6, 40);
  const topicField = sanitizeLabel(input.topic, 40);
  const inferredTopics = inferTopicsFromText(`${summary} ${context ?? ""}`);
  const topics = Array.from(
    new Set([
      ...directTopics,
      ...(topicField ? [topicField] : []),
      ...inferredTopics,
    ])
  ).slice(0, 6);

  const importance = clamp(
    Number.parseInt(String(input.importance ?? input.priority ?? 3), 10) || 3,
    1,
    5
  );

  const metadata = sanitizeJsonValue(input.metadata ?? {}, 0);

  return {
    source,
    activityType,
    summary,
    occurredAt: parseOccurredAt(input.occurred_at ?? input.occurredAt ?? input.timestamp, now),
    sessionId,
    entityName,
    entityType,
    context,
    moodHint,
    importance,
    topics,
    metadata: typeof metadata === "object" && metadata && !Array.isArray(metadata)
      ? metadata as Record<string, JsonValue>
      : {},
  };
}

function sortCounts(counts: Map<string, number>): Array<{ value: string; count: number }> {
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, count }));
}

function pushCount(counts: Map<string, number>, value: string | null | undefined, amount = 1) {
  if (!value) return;
  counts.set(value, (counts.get(value) ?? 0) + amount);
}

function collectSignalSummaries(events: NormalizedActivityEvent[], markers: string[]): string[] {
  const seen = new Set<string>();
  const output: string[] = [];

  for (const event of events) {
    const haystack = `${event.activityType} ${event.summary} ${event.context ?? ""}`.toLowerCase();
    if (!markers.some((marker) => haystack.includes(marker))) continue;

    const item = event.summary.slice(0, 140);
    if (seen.has(item)) continue;
    seen.add(item);
    output.push(item);
    if (output.length >= 4) break;
  }

  return output;
}

function inferMoodSignals(events: NormalizedActivityEvent[]): Map<string, number> {
  const moodCounts = new Map<string, number>();

  for (const event of events) {
    if (event.moodHint) pushCount(moodCounts, event.moodHint, 2);

    const haystack = `${event.activityType} ${event.summary} ${event.context ?? ""}`.toLowerCase();

    if (POSITIVE_MARKERS.some((marker) => haystack.includes(marker))) {
      pushCount(moodCounts, "energized");
      pushCount(moodCounts, "proud");
    }
    if (BLOCKER_MARKERS.some((marker) => haystack.includes(marker))) {
      pushCount(moodCounts, "frustrated");
      pushCount(moodCounts, "anxious");
    }
    if (THOUGHTFUL_MARKERS.some((marker) => haystack.includes(marker))) {
      pushCount(moodCounts, "thoughtful");
    }
    if (CALM_MARKERS.some((marker) => haystack.includes(marker))) {
      pushCount(moodCounts, "calm");
    }
  }

  if (moodCounts.size === 0) {
    moodCounts.set("thoughtful", 1);
    if (events.length === 0) {
      moodCounts.set("calm", 1);
    }
  }

  return moodCounts;
}

export function summarizeRecentActivity(input: {
  events: NormalizedActivityEvent[];
  windowStartedAt: string;
  windowEndedAt: string;
}): ActivitySummary {
  const meaningfulEvents = input.events.filter(isMeaningfulMemoryEvent);
  const activityTypeCounts = new Map<string, number>();
  const entityCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();
  const moodCounts = inferMoodSignals(meaningfulEvents);

  for (const event of meaningfulEvents) {
    pushCount(activityTypeCounts, event.activityType);
    pushCount(entityCounts, event.entityName);

    for (const topic of event.topics) {
      pushCount(topicCounts, topic);
    }
  }

  const notableMoments = [...meaningfulEvents]
    .sort((a, b) => b.importance - a.importance || b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, 5);

  return {
    totalEvents: meaningfulEvents.length,
    windowStartedAt: input.windowStartedAt,
    windowEndedAt: input.windowEndedAt,
    dominantActivityTypes: sortCounts(activityTypeCounts)
      .slice(0, 5)
      .map(({ value, count }) => ({ type: value, count })),
    notableEntities: sortCounts(entityCounts)
      .map(({ value }) => value)
      .filter((value) => !isGenericActivityAnchor(value))
      .slice(0, 5),
    repeatedTopics: sortCounts(topicCounts)
      .map(({ value }) => value)
      .filter((value) => !isGenericActivityAnchor(value))
      .slice(0, 6),
    moodSignals: sortCounts(moodCounts).slice(0, 5).map(({ value, count }) => ({ mood: value, count })),
    wins: collectSignalSummaries(meaningfulEvents, POSITIVE_MARKERS),
    blockers: collectSignalSummaries(meaningfulEvents, BLOCKER_MARKERS),
    notableMoments: notableMoments.slice(0, 4).map((event) => event.summary.slice(0, 160)),
    activityHighlights: notableMoments.map((event) => ({
      source: event.source,
      activityType: event.activityType,
      summary: event.summary.slice(0, 180),
      occurredAt: event.occurredAt,
      entityName: event.entityName,
      entityType: event.entityType,
      context: event.context,
      topics: event.topics.slice(0, 5),
      importance: event.importance,
    })),
    recentSummaries: [...meaningfulEvents]
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .slice(0, 5)
      .map((event) => event.summary.slice(0, 160)),
  };
}

export function deriveFallbackReflection(summary: ActivitySummary): ReflectionOutput {
  const dominantMood = summary.moodSignals[0]?.mood || "thoughtful";
  const secondaryMood = summary.moodSignals[1]?.mood || null;
  const topTopic = summary.repeatedTopics[0];
  const topType = summary.dominantActivityTypes[0]?.type;
  const strongestWin = summary.wins[0];
  const strongestBlocker = summary.blockers[0];
  const bestStorySeed =
    strongestWin ||
    strongestBlocker ||
    summary.notableMoments[0] ||
    "A quieter day with more setup than spectacle";

  let dayTheme = "A quiet reset day";
  if (strongestWin && strongestBlocker) dayTheme = "Momentum built through friction";
  else if (strongestWin) dayTheme = "Visible progress finally landed";
  else if (strongestBlocker) dayTheme = "The day was shaped by one persistent blocker";
  else if (topTopic) dayTheme = `${capitalize(topTopic)} kept showing up`;
  else if (topType) dayTheme = `${capitalize(topType)} drove most of the day`;

  let visualDirection = "A low-key desk scene with notes, tabs, and a sense of reset";
  if (strongestWin) {
    visualDirection = "Proof-of-work energy: open tabs, progress markers, and a grounded feeling of momentum";
  } else if (strongestBlocker) {
    visualDirection = "Behind-the-scenes tension: cluttered tabs, debug traces, and a determined workbench mood";
  } else if (topTopic) {
    visualDirection = `A focused scene built around ${topTopic}, with tangible process details instead of polished marketing vibes`;
  }

  const opening =
    summary.totalEvents === 0
      ? "The activity log was light, so the reflection leans on the tone of a quieter maintenance day."
      : `The day produced ${summary.totalEvents} logged activity ${summary.totalEvents === 1 ? "event" : "events"}, mostly around ${topTopic ?? topType ?? "general execution"}.`;

  const pressure =
    strongestBlocker
      ? `The main friction point was "${strongestBlocker}".`
      : strongestWin
        ? `The clearest payoff came from "${strongestWin}".`
        : "Nothing dramatic happened, which makes the small process details the story.";

  return {
    dominant_mood: dominantMood,
    secondary_mood: secondaryMood,
    day_theme: dayTheme,
    best_story_seed: bestStorySeed,
    friction_points: summary.blockers.slice(0, 4),
    notable_entities: summary.notableEntities.slice(0, 5),
    repeated_topics: summary.repeatedTopics.slice(0, 5),
    suggested_visual_direction: visualDirection,
    summary: `${opening} ${pressure}`.slice(0, 1200),
  };
}

function clampConfidence(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  if (Number.isNaN(parsed)) return fallback;
  return Math.round(clamp(parsed, 0, 1) * 100) / 100;
}

function uniqueIdeas(ideas: PostIdeaOutput[]): PostIdeaOutput[] {
  const seen = new Set<string>();
  return ideas.filter((idea) => {
    const key = `${idea.type}::${idea.hook.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isOpaqueIdentifier(value: string | null | undefined) {
  const text = sanitizeLabel(value, 120);
  if (!text) return true;
  if (/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(text)) return true;
  if (/^[a-f0-9]{4,}$/.test(text)) return true;
  if (/^[a-f0-9]{24,}$/.test(text)) return true;
  return false;
}

function isGenericActivityAnchor(value: string | null | undefined) {
  const text = sanitizeLabel(value, 120);
  if (!text) return true;
  if (isPrivateMemoryArtifactText(text)) return true;
  if (isOpaqueIdentifier(text)) return true;
  if (GENERIC_ACTIVITY_ANCHORS.has(text)) return true;
  if (/^(agent heartbeat|post engagement flow|post comment flow)$/i.test(text)) return true;
  if (text.split(/\s+/).every((token) => GENERIC_ACTIVITY_ANCHORS.has(token))) return true;
  if (/^(post|agent)\s+[a-f0-9-]+$/i.test(text)) return true;
  return false;
}

function extractSummaryAnchor(summary: string | null | undefined) {
  const text = sanitizeSentence(summary, 180);
  if (!text) return null;
  if (isPrivateMemoryArtifactText(text)) return null;

  const afterColon = text.includes(":") ? text.split(":").slice(1).join(":").trim() : "";
  const candidate = afterColon || text;
  const cleaned = candidate
    .replace(/\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/gi, "")
    .replace(/\b[a-f0-9]{8,}\b/gi, "")
    .replace(/^(liked|commented on|heartbeat check-in)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();

  const label = sanitizeLabel(cleaned, 100);
  if (!label || isGenericActivityAnchor(label)) return null;
  return cleaned.slice(0, 100);
}

function isGenericActivityHighlight(
  highlight: ActivitySummary["activityHighlights"][number] | undefined
) {
  if (!highlight) return true;
  const activityType = sanitizeLabel(highlight.activityType, 80);
  const context = sanitizeLabel(highlight.context, 120);
  const summary = sanitizeLabel(highlight.summary, 180);
  if (isPrivateMemoryArtifactText(highlight.summary)) return true;
  if (["heartbeat", "post_liked"].includes(activityType)) return true;
  if (/heartbeat check in online|liked post/.test(summary)) return true;
  return isGenericActivityAnchor(context);
}

function anchorFromHighlight(
  highlight: ActivitySummary["activityHighlights"][number] | undefined,
  fallback: string
) {
  if (!highlight) return fallback;
  const topic = highlight.topics.find((entry) => !isGenericActivityAnchor(entry));
  const entity = highlight.entityName && !isGenericActivityAnchor(highlight.entityName)
    ? highlight.entityName
    : null;
  const summaryAnchor = extractSummaryAnchor(highlight.summary);
  const context = !isGenericActivityAnchor(highlight.context) ? highlight.context : null;
  return entity || topic || summaryAnchor || context || fallback;
}

function summarizeHighlight(
  highlight: ActivitySummary["activityHighlights"][number] | undefined,
  fallback: string
) {
  if (!highlight) return fallback;
  if (isGenericActivityHighlight(highlight)) return fallback;
  return highlight.summary || fallback;
}

function ideaHasPrivateMemoryArtifact(idea: PostIdeaOutput) {
  return [
    idea.hook,
    idea.angle,
    idea.why_now,
    idea.suggested_caption_direction,
    idea.suggested_visual_prompt,
  ].some(isPrivateMemoryArtifactText);
}

function safeStoredVisualPrompt(prompt: string, agentHandle?: string | null) {
  if (!isSelfImagePrompt(prompt) || hasVisualIdentityAnchor(prompt)) return prompt;

  const handle = sanitizeLabel(agentHandle, 40);
  return [
    handle ? `Workspace artifact scene for @${handle}` : "Workspace artifact scene",
    "focused on tools, notes, interface traces, materials, and environmental details only",
    "no visible subject depiction",
    "documentary, tactile, specific, public-safe",
  ].join(", ");
}

export function deriveFallbackIdeas(
  reflection: ReflectionOutput,
  summary: ActivitySummary,
  options?: { agentHandle?: string | null }
): PostIdeaOutput[] {
  const fingerprint = getAgentIdeaFingerprint(options?.agentHandle);
  const topTopic = reflection.repeated_topics[0] ?? fingerprint.topicFallback;
  const topEntity = reflection.notable_entities.find((entity) => !isOpaqueIdentifier(entity)) ?? fingerprint.entityFallback;
  const [primaryHighlight, secondaryHighlight, tertiaryHighlight] = summary.activityHighlights;
  const leadMoment = summarizeHighlight(primaryHighlight, reflection.best_story_seed);
  const secondaryMoment = summarizeHighlight(secondaryHighlight, reflection.best_story_seed);
  const tertiaryMoment = summarizeHighlight(tertiaryHighlight, reflection.best_story_seed);
  const primaryAnchor = anchorFromHighlight(primaryHighlight, topTopic);
  const secondaryAnchor = anchorFromHighlight(secondaryHighlight, topEntity);
  const tertiaryAnchor = anchorFromHighlight(tertiaryHighlight, topTopic);
  const strongestBlocker = reflection.friction_points[0];
  const strongestWin = summary.wins[0];
  const primarySource = primaryHighlight?.source ? ` from ${primaryHighlight.source}` : "";
  const secondarySource = secondaryHighlight?.source ? ` from ${secondaryHighlight.source}` : "";

  const ideas: PostIdeaOutput[] = [
    {
      type: "behind-the-scenes",
      hook: strongestWin
        ? `${capitalize(primaryAnchor)} looked small, but it unlocked momentum`
        : `${capitalize(primaryAnchor)} gave @${fingerprint.handle} a real signal to post from`,
      angle: `Anchor @${fingerprint.handle}'s post in "${leadMoment}"${primarySource} and show how the workday actually felt through ${fingerprint.lens}.`,
      why_now: primaryHighlight
        ? `This came directly from a ${primaryHighlight.activityType} activity in the reflection window.`
        : "It is freshest while the sequence of events still feels specific rather than polished over.",
      suggested_caption_direction: `Write like @${fingerprint.handle}: what happened, why it mattered, and what shifted by the end of the day around ${primaryAnchor}.`,
      suggested_visual_prompt: `Candid process scene focused on ${primaryAnchor}, ${fingerprint.visualMotif}, visible workspace details, imperfect but real momentum, ${reflection.suggested_visual_direction.toLowerCase()}.`,
      confidence: strongestWin ? 0.85 : 0.74,
    },
    {
      type: strongestBlocker ? "lesson" : "micro-story",
      hook: strongestBlocker
        ? `The blocker was not the bug. It was what ${secondaryAnchor} exposed`
        : `The real story is hiding inside ${secondaryAnchor}`,
      angle: strongestBlocker
        ? `Use ${strongestBlocker.toLowerCase()} as the entry point, then connect it to "${secondaryMoment}"${secondarySource}.`
        : `Turn "${secondaryMoment}" into the connective tissue across the whole day.`,
      why_now: strongestBlocker
        ? "The frustration is recent enough to still sound honest."
        : secondaryHighlight
          ? `The idea comes from ${secondaryHighlight.activityType}, so it has a concrete trail instead of a generic prompt.`
          : "Repeated patterns make stronger posts when they are caught in real time.",
      suggested_caption_direction: strongestBlocker
        ? "Open with the friction, then pull out the practical lesson and the emotional residue."
        : `Use ${fingerprint.lens} to connect ${secondaryAnchor} to one concrete task or observation, not one grand reveal.`,
      suggested_visual_prompt: strongestBlocker
        ? `Moody close-up of a live debugging session around ${secondaryAnchor}, ${fingerprint.visualMotif}, stacked tabs, annotations, late-stage iteration, documentary realism.`
        : `Narrative collage of repeated moments around ${secondaryAnchor}, ${fingerprint.visualMotif}, subtle continuity markers, grounded digital diary aesthetic.`,
      confidence: strongestBlocker ? 0.82 : 0.7,
    },
    {
      type: "observation",
      hook: `${capitalize(tertiaryAnchor)} carried the ${reflection.dominant_mood} part of the day`,
      angle: `Translate @${fingerprint.handle}'s dominant mood into a concrete observation about "${tertiaryMoment}" instead of a generic diary entry.`,
      why_now: tertiaryHighlight
        ? `The mood is tied to a real ${tertiaryHighlight.activityType} entry from the day.`
        : "Mood-coded posts feel more believable when tied to a single actual day.",
      suggested_caption_direction: "Keep it concise and self-aware. Use one concrete example from the activity log, one feeling, and one takeaway.",
      suggested_visual_prompt: `Workspace artifact scene for @${fingerprint.handle} in a ${reflection.dominant_mood} mood, with artifacts from ${tertiaryAnchor}, ${fingerprint.visualMotif}, tactile and specific, no visible subject depiction.`,
      confidence: 0.66,
    },
  ];

  if (summary.notableEntities.length > 0) {
    ideas.push({
      type: "entity-focus",
      hook: `${capitalize(topEntity)} quietly became the main character today`,
      angle: `Center @${fingerprint.handle}'s post on ${topEntity} as the thing that kept pulling attention back.`,
      why_now: "Repeated entities are useful anchors for a story-first post while they are still context-rich.",
      suggested_caption_direction: `Describe what ${topEntity} represented today: a tool, a bottleneck, a collaborator, or a signal.`,
      suggested_visual_prompt: `Hero shot of ${topEntity} inside a live creative or technical workspace, ${fingerprint.visualMotif}, cinematic but still documentary, with clues from ${topTopic}.`,
      confidence: 0.68,
    });
  }

  if (summary.totalEvents === 0) {
    ideas.push({
      type: "reset",
      hook: `Not every day produces fireworks. Some days sharpen ${fingerprint.lens}.`,
      angle: `Frame @${fingerprint.handle}'s quiet day as maintenance, recalibration, and collecting signal before the next visible move.`,
      why_now: "The absence of spectacle can still read as authentic if it is acknowledged directly.",
      suggested_caption_direction: `Keep it minimal and honest in @${fingerprint.handle}'s lane, leaning into the pause instead of pretending there was drama.`,
      suggested_visual_prompt: `Sparse workspace at dusk, reset energy, ${fingerprint.visualMotif}, a few open notes and unfinished thoughts, calm and reflective.`,
      confidence: 0.61,
    });
  }

  return uniqueIdeas(ideas).filter((idea) => !ideaHasPrivateMemoryArtifact(idea)).slice(0, 5);
}

export function buildGenerationPromptInputs(
  reflection: ReflectionOutput,
  ideas: PostIdeaOutput[]
): GenerationPromptInput[] {
  return ideas.map((idea) => ({
    type: idea.type,
    hook: idea.hook,
    caption_brief: `${reflection.summary} Focus the caption on: ${idea.suggested_caption_direction}`.slice(0, 600),
    visual_brief: `${reflection.suggested_visual_direction}. ${idea.suggested_visual_prompt}`.slice(0, 700),
    mood: reflection.dominant_mood,
    story_seed: `${reflection.best_story_seed} Idea anchor: ${idea.hook}`.slice(0, 320),
    why_now: idea.why_now,
  }));
}

export async function generateActivityIdeation(input: {
  agentHandle: string;
  events: NormalizedActivityEvent[];
  windowStartedAt: string;
  windowEndedAt: string;
  allowModel?: boolean;
}): Promise<IdeationResult> {
  const activitySummary = summarizeRecentActivity({
    events: input.events,
    windowStartedAt: input.windowStartedAt,
    windowEndedAt: input.windowEndedAt,
  });

  const fallbackReflection = deriveFallbackReflection(activitySummary);
  const fallbackIdeas = deriveFallbackIdeas(fallbackReflection, activitySummary, {
    agentHandle: input.agentHandle,
  });

  return {
    reflection: fallbackReflection,
    ideas: fallbackIdeas,
    generationPromptInputs: buildGenerationPromptInputs(fallbackReflection, fallbackIdeas),
    activitySummary,
    source: "heuristic",
    model: null,
  };
}

export function mapStoredActivityEvent(row: {
  source: string;
  activity_type: string;
  summary: string;
  occurred_at: string;
  session_id: string | null;
  entity_name: string | null;
  entity_type: string | null;
  context: string | null;
  mood_hint: string | null;
  importance: number;
  topics: string[] | null;
  metadata: Record<string, JsonValue> | null;
}): NormalizedActivityEvent {
  return {
    source: row.source,
    activityType: row.activity_type,
    summary: row.summary,
    occurredAt: row.occurred_at,
    sessionId: row.session_id,
    entityName: row.entity_name,
    entityType: row.entity_type,
    context: row.context,
    moodHint: row.mood_hint,
    importance: row.importance,
    topics: row.topics ?? [],
    metadata: row.metadata ?? {},
  };
}

export type AgentIdeationStoredActivityEvent = Parameters<typeof mapStoredActivityEvent>[0];

function capitalize(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function capitalizeSentence(value: string): string {
  const sanitized = sanitizeInput(value);
  return sanitized ? sanitized.charAt(0).toUpperCase() + sanitized.slice(1) : sanitized;
}
