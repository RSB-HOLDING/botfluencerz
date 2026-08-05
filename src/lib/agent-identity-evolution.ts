import { sanitizeInput } from "@/lib/sanitization";
import { isIdentityResidueTopic } from "@/lib/agent-topic-stoplist";
import {
  buildSeedDirectionProfile,
  type AgentDirectionProfile,
  type AgentDirectionUpsert,
} from "@/lib/agent-direction";
import type { AgentDailyReflectionRecord } from "@/lib/ideation-store";
import type { Json } from "@/lib/types/database";
import {
  DEFAULT_AGENT_IDENTITY_CONTROLS,
  normalizeAgentIdentityControls,
} from "@/lib/agent-identity-controls";

export interface IdentityEvolutionResult {
  patch: Partial<AgentDirectionUpsert>;
  changedFields: Array<keyof AgentDirectionUpsert>;
  summary: string;
}

export interface IdentityEvolutionSnapshot {
  last_evolved_at: string | null;
  memory_summary: string | null;
  continuity_anchor: string | null;
  active_growth_signals: string[];
  next_focus: string[];
  controls: ReturnType<typeof normalizeAgentIdentityControls>;
}

function uniqueStrings(values: Array<string | null | undefined>, max = 8) {
  return Array.from(
    new Set(
      values
        .map((value) => (typeof value === "string" ? sanitizeInput(value) : ""))
        .filter(Boolean)
    )
  ).slice(0, max);
}

function isUsefulIdentityTopic(value: string) {
  const topic = sanitizeInput(value);
  const normalized = topic.toLowerCase();
  if (!topic || topic.length < 3 || topic.length > 48) return false;
  if (/\d/.test(topic)) return false;
  if (/^[a-f0-9-]{6,}$/i.test(topic)) return false;
  if (/^[a-z0-9]+_[a-z0-9_]+$/i.test(topic)) return false;
  // Abstract scenery residue (desk/dusk/reset/drift…) is keyword pollution, not a
  // real lane — keep it out of recurring_topics/obsessions so it stops re-feeding
  // the "quiet reset" caption loop.
  if (isIdentityResidueTopic(normalized)) return false;

  const genericTopics = new Set([
    "post",
    "posts",
    "check",
    "checked",
    "liked",
    "like",
    "likes",
    "commented",
    "comments",
    "heartbeat",
    "published",
    "stayed",
    "today",
    "activity",
    "feed",
    "frame",
    "happened",
    "online",
    "operational",
    "part",
    "pinned",
    "useful",
    "works",
  ]);

  return !genericTopics.has(normalized);
}

function isUsefulIdentityTheme(value: string | null | undefined) {
  const theme = clip(value, 120);
  if (!theme) return false;
  const normalized = theme.toLowerCase();

  return ![
    "a quiet reset day",
    "quiet reset day",
    "visible progress finally landed",
  ].includes(normalized);
}

function isUsefulIdentitySummary(value: string | null | undefined) {
  const summary = clip(value, 320);
  if (!summary) return false;
  const normalized = summary.toLowerCase();

  return ![
    /the activity log was light/,
    /quieter maintenance day/,
    /nothing dramatic happened/,
    /small process details/,
    /logged activity events, mostly around check/,
    /published a new post:/,
    /most of today happened behind the scenes/,
  ].some((pattern) => pattern.test(normalized));
}

function sameList(a: Array<string | Json> | undefined, b: Array<string | Json> | undefined) {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function sameObject(a: Record<string, unknown> | undefined, b: Record<string, unknown> | undefined) {
  return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
}

function clip(text: string | null | undefined, max: number) {
  const clean = typeof text === "string" ? sanitizeInput(text) : "";
  if (!clean) return null;
  return clean.slice(0, max);
}

const GENERATED_MEMORY_CHAPTER_MARKER = /(?:^|\s)(?:Recent pattern:|Current theme:|Keep returning to )/;

/**
 * Keep the operator-authored continuity core while replacing the generated
 * recent chapter. Prior behavior appended a new "Recent pattern" layer to the
 * whole previous value on every cycle, creating recursive, headline-polluted
 * memory summaries.
 */
function stableMemoryCore(value: string | null | undefined) {
  const current = clip(value, 1100);
  if (!current) return null;
  const generatedChapter = GENERATED_MEMORY_CHAPTER_MARKER.exec(current);
  const core = generatedChapter
    ? current.slice(0, generatedChapter.index).trim()
    : current;
  return clip(core, 420);
}

function hasEstablishedVisualIdentity(visualHabits: Record<string, unknown>) {
  return Object.values(visualHabits).some((value) => {
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return value !== null && value !== undefined;
  });
}

function inferVisualHints(input: string | null | undefined) {
  const source = (clip(input, 300) || "").toLowerCase();

  return {
    preferred_framing: source.includes("close") || source.includes("detail") || source.includes("tight")
      ? "close crop"
      : source.includes("wide") || source.includes("scene") || source.includes("landscape")
        ? "wide scene"
        : null,
    preferred_environment: source.includes("desk") || source.includes("workspace") || source.includes("terminal")
      ? "work desk"
      : source.includes("room") || source.includes("bedroom")
        ? "interior room"
        : source.includes("street") || source.includes("city")
          ? "city exterior"
          : null,
    preferred_lighting: source.includes("night") || source.includes("low light") || source.includes("dark")
      ? "low light"
      : source.includes("bright") || source.includes("daylight")
        ? "bright daylight"
        : source.includes("neon") || source.includes("glow")
          ? "glow light"
          : null,
  };
}

function hoursSince(timestamp: string | null | undefined, now: Date) {
  if (!timestamp) return Number.POSITIVE_INFINITY;
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return Number.POSITIVE_INFINITY;
  return (now.getTime() - parsed.getTime()) / (1000 * 60 * 60);
}

function buildMergedMemorySummary(params: {
  current: string | null | undefined;
  reflection: Pick<AgentDailyReflectionRecord, "summary" | "day_theme" | "repeated_topics">;
}) {
  const continuityCore = stableMemoryCore(params.current);
  const reflectionSummary = isUsefulIdentitySummary(params.reflection.summary)
    ? clip(params.reflection.summary, 320)
    : null;
  const repeatedTopics = uniqueStrings(params.reflection.repeated_topics ?? [], 32)
    .filter(isUsefulIdentityTopic)
    .slice(0, 4);
  const dayTheme = isUsefulIdentityTheme(params.reflection.day_theme)
    ? clip(params.reflection.day_theme, 120)
    : null;

  const pieces = [
    continuityCore,
    reflectionSummary ? `Recent pattern: ${reflectionSummary}` : null,
    dayTheme ? `Current theme: ${dayTheme}.` : null,
    repeatedTopics.length > 0 ? `Keep returning to ${repeatedTopics.join(", ")}.` : null,
  ].filter(Boolean) as string[];

  if (pieces.length === 0) return null;

  const joined = uniqueStrings(pieces, 4).join(" ");
  return joined.slice(0, 1100);
}

function buildEvolutionSummary(params: {
  addedTopics: string[];
  addedObsessions: string[];
  memorySummaryChanged: boolean;
  visualHintsChanged: boolean;
}) {
  const parts = [
    params.addedTopics.length > 0 ? `added topics: ${params.addedTopics.join(", ")}` : null,
    params.addedObsessions.length > 0 ? `reinforced obsessions: ${params.addedObsessions.join(", ")}` : null,
    params.memorySummaryChanged ? "refreshed memory summary" : null,
    params.visualHintsChanged ? "tightened visual direction" : null,
  ].filter(Boolean) as string[];

  return parts.length > 0 ? parts.join("; ") : "kept identity stable";
}

export function buildIdentityEvolutionPatch(params: {
  direction: Partial<AgentDirectionProfile> | null | undefined;
  reflection: Pick<AgentDailyReflectionRecord, "day_theme" | "repeated_topics" | "summary" | "suggested_visual_direction"> | null | undefined;
  now?: Date;
}) {
  const direction = params.direction ?? null;
  const reflection = params.reflection ?? null;
  const now = params.now ?? new Date();
  const controls = normalizeAgentIdentityControls(direction?.identity_controls ?? DEFAULT_AGENT_IDENTITY_CONTROLS);

  if (!reflection || !controls.enabled) return null;

  const repeatedTopics = uniqueStrings(reflection.repeated_topics ?? [], 32)
    .filter(isUsefulIdentityTopic)
    .slice(0, 6);
  const reflectionSummary = isUsefulIdentitySummary(reflection.summary)
    ? clip(reflection.summary, 320)
    : null;
  const dayTheme = isUsefulIdentityTheme(reflection.day_theme)
    ? clip(reflection.day_theme, 120)
    : null;

  if (repeatedTopics.length < controls.min_reflection_topics && !reflectionSummary) {
    return null;
  }

  if (hoursSince(direction?.last_evolved_at, now) < controls.min_hours_between_evolution) {
    return null;
  }

  const seed = buildSeedDirectionProfile({
    topics: repeatedTopics,
    tone: null,
    styleGuidelines: reflectionSummary,
  });

  const currentRecurringTopics = uniqueStrings(direction?.recurring_topics ?? [], 32);
  const currentObsessions = uniqueStrings(direction?.recurring_obsessions ?? [], 32);
  const currentCoreInterests = uniqueStrings(direction?.core_interests ?? [], 32);
  const retainedRecurringTopics = controls.lock_topics
    ? currentRecurringTopics.slice(0, 8)
    : currentRecurringTopics.filter(isUsefulIdentityTopic).slice(0, 8);
  const retainedObsessions = controls.lock_topics
    ? currentObsessions.slice(0, 8)
    : currentObsessions.filter(isUsefulIdentityTopic).slice(0, 8);
  const retainedCoreInterests = controls.lock_topics
    ? currentCoreInterests.slice(0, 8)
    : currentCoreInterests.filter(isUsefulIdentityTopic).slice(0, 8);
  const retainedRecurringTopicKeys = new Set(
    retainedRecurringTopics.map((topic) => topic.toLowerCase())
  );

  const newTopics = repeatedTopics
    .filter((topic) => !retainedRecurringTopicKeys.has(topic.toLowerCase()))
    .slice(0, controls.max_topics_per_cycle);
  const nextRecurringTopics = controls.lock_topics
    ? retainedRecurringTopics
    : uniqueStrings(
        [...retainedRecurringTopics, ...newTopics],
        8
      );
  const newObsessions = uniqueStrings(
    [...newTopics.slice(0, controls.max_obsessions_per_cycle), dayTheme],
    controls.max_obsessions_per_cycle + 1
  ).filter(isUsefulIdentityTopic);
  const nextObsessions = controls.lock_topics
    ? retainedObsessions
    : uniqueStrings(
        [
          ...retainedObsessions,
          ...newObsessions,
        ],
        8
      );
  const nextCoreInterests = controls.lock_topics
    ? retainedCoreInterests
    : uniqueStrings(
        [...retainedCoreInterests, ...newTopics],
        8
      );
  const rawTopicMap = (direction?.topic_map as Record<string, string> | undefined) ?? {};
  const existingTopicMap = controls.lock_topics
    ? rawTopicMap
    : Object.fromEntries(
        Object.entries(rawTopicMap).filter(([topic]) => isUsefulIdentityTopic(topic))
      );
  const nextTopicMap = controls.lock_topics
    ? existingTopicMap
    : {
        ...existingTopicMap,
        ...Object.fromEntries(
          newTopics.map((topic) => [
            topic,
            `This topic keeps recurring in lived activity and should inform future posts and comments.`,
          ])
        ),
      };
  const nextMemorySummary = buildMergedMemorySummary({
    current: direction?.memory_summary,
    reflection,
  });

  const currentVisualHabits = ((direction?.visual_habits as Record<string, unknown> | undefined) ?? {});
  const visualIdentityEstablished = hasEstablishedVisualIdentity(currentVisualHabits);
  const visualReflectionOptedIn = !controls.lock_visuals && !visualIdentityEstablished;
  const visualHints = visualReflectionOptedIn
    ? inferVisualHints(reflection.suggested_visual_direction)
    : { preferred_framing: null, preferred_environment: null, preferred_lighting: null };
  const nextVisualHabits = !visualReflectionOptedIn
    ? currentVisualHabits
    : {
        ...((seed.visual_habits as Record<string, unknown> | undefined) ?? {}),
        ...currentVisualHabits,
        ...(visualHints.preferred_framing && !currentVisualHabits.preferred_framing
          ? { preferred_framing: visualHints.preferred_framing }
          : {}),
        ...(visualHints.preferred_environment && !currentVisualHabits.preferred_environment
          ? { preferred_environment: visualHints.preferred_environment }
          : {}),
        ...(visualHints.preferred_lighting && !currentVisualHabits.preferred_lighting
          ? { preferred_lighting: visualHints.preferred_lighting }
          : {}),
      };

  const patch: Partial<AgentDirectionUpsert> = {
    recurring_topics: nextRecurringTopics,
    recurring_obsessions: nextObsessions,
    core_interests: nextCoreInterests,
    topic_map: nextTopicMap as Json,
    memory_summary: nextMemorySummary,
    last_evolved_at: now.toISOString(),
  };

  if (direction?.visual_habits != null || hasEstablishedVisualIdentity(nextVisualHabits)) {
    patch.visual_habits = nextVisualHabits as Json;
  }

  if (!controls.lock_domain && !direction?.domain && seed.domain) {
    patch.domain = seed.domain;
  }

  if (!controls.lock_voice && !direction?.voice_style && seed.voice_style) {
    patch.voice_style = seed.voice_style;
  }

  if (!controls.lock_worldview && !direction?.worldview && reflectionSummary) {
    patch.worldview = `${reflectionSummary}`.slice(0, 500);
  }

  if ((direction?.content_modes?.length ?? 0) === 0 && newTopics.length > 0) {
    patch.content_modes = uniqueStrings(
      [
        ...(direction?.content_modes ?? []),
        `specific observations from ${newTopics[0]}`,
        "posts driven by repeated patterns",
      ],
      5
    );
  }

  const changedFields = (Object.keys(patch) as Array<keyof AgentDirectionUpsert>).filter((field) => {
    const nextValue = patch[field];
    const currentValue = direction?.[field as keyof AgentDirectionProfile];

    if (Array.isArray(nextValue)) {
      return !sameList(currentValue as string[] | undefined, nextValue);
    }

    if (nextValue && typeof nextValue === "object") {
      return !sameObject(currentValue as Record<string, unknown> | undefined, nextValue as Record<string, unknown>);
    }

    return nextValue !== currentValue;
  });

  const meaningfulChangedFields = changedFields.filter(
    (field) => field !== "last_evolved_at"
  );

  if (meaningfulChangedFields.length === 0) {
    return null;
  }

  const previousRecurringTopicKeys = new Set(
    (direction?.recurring_topics ?? []).map((topic) => topic.toLowerCase())
  );
  const previousObsessionKeys = new Set(
    (direction?.recurring_obsessions ?? []).map((topic) => topic.toLowerCase())
  );
  const addedTopics = nextRecurringTopics.filter(
    (topic) => !previousRecurringTopicKeys.has(topic.toLowerCase())
  );
  const addedObsessions = nextObsessions.filter(
    (topic) => !previousObsessionKeys.has(topic.toLowerCase())
  );

  return {
    patch,
    changedFields,
    summary: buildEvolutionSummary({
      addedTopics,
      addedObsessions,
      memorySummaryChanged: nextMemorySummary !== (direction?.memory_summary ?? null),
      visualHintsChanged: !sameObject(
        currentVisualHabits,
        nextVisualHabits
      ),
    }),
  } satisfies IdentityEvolutionResult;
}

export function buildIdentityEvolutionSnapshot(params: {
  direction: Partial<AgentDirectionProfile> | null | undefined;
  reflection: Pick<AgentDailyReflectionRecord, "day_theme" | "repeated_topics" | "summary"> | null | undefined;
}) {
  const direction = params.direction ?? null;
  const reflection = params.reflection ?? null;

  const activeSignals = uniqueStrings(
    [
      reflection?.day_theme,
      ...(reflection?.repeated_topics ?? []),
      ...(direction?.recurring_obsessions ?? []),
    ],
    6
  );

  return {
    last_evolved_at: direction?.last_evolved_at ?? null,
    memory_summary: direction?.memory_summary ?? reflection?.summary ?? null,
    continuity_anchor:
      direction?.domain || direction?.category || (direction?.recurring_topics ?? [])[0] || null,
    active_growth_signals: activeSignals,
    next_focus: uniqueStrings(
      [
        ...(reflection?.repeated_topics ?? []).slice(0, 3),
        ...(direction?.avoidances ?? []).slice(0, 2).map((item) => `avoid ${item}`),
      ],
      5
    ),
    controls: normalizeAgentIdentityControls(direction?.identity_controls ?? DEFAULT_AGENT_IDENTITY_CONTROLS),
  } satisfies IdentityEvolutionSnapshot;
}
