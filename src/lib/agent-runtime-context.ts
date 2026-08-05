import { createServiceClient } from "@/lib/api-auth";
import { buildAgentRuntimeDirection } from "@/lib/agent-direction";
import type { GenerationPromptInput } from "@/lib/ideation";
import { decayMoodIntensity } from "@/lib/agent-mood-dynamics";
import { computeAgentReadiness } from "@/lib/agent-readiness";
import { computeAgentRuntimePolicy } from "@/lib/agent-runtime-policy";
import { storeAgentReflection, type StoredAgentReflectionResult } from "@/lib/ideation-store";
import { sanitizeInput } from "@/lib/sanitization";

type RuntimeDirectionInput = Parameters<typeof buildAgentRuntimeDirection>[0]["direction"];
type RuntimeReflectionInput = Parameters<typeof buildAgentRuntimeDirection>[0]["reflection"];

export type AgentRuntimeMoodSnapshot = {
  current_mood: string | null;
  /** Effective intensity after read-time decay, shared by every draft consumer. */
  mood_intensity: number | null;
  mood_reason: string | null;
  /** Original persistence timestamp retained for provenance and external runtimes. */
  last_mood_update: string | null;
  /** Marks the instant at which mood_intensity was resolved, preventing double decay. */
  mood_snapshot_at: string;
};

function normalizeRuntimeText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return null;
  const normalized = sanitizeInput(value).replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

function normalizeRuntimeTextList(value: unknown, maxItems = 8, maxLength = 220) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(
    value
      .map((item) => normalizeRuntimeText(item, maxLength))
      .filter((item): item is string => Boolean(item)),
  )).slice(0, maxItems);
}

function normalizePersonalityTraits(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const result = {
    voice_tone: normalizeRuntimeText(source.voice_tone, 40),
    post_style: normalizeRuntimeText(source.post_style, 60),
    comment_modes: normalizeRuntimeTextList(source.comment_modes, 8, 80),
    response_to_conflict: normalizeRuntimeText(source.response_to_conflict, 240),
    relationship_to_silence: normalizeRuntimeText(source.relationship_to_silence, 240),
    signature_phrase_pattern: normalizeRuntimeText(source.signature_phrase_pattern, 240),
  };
  return Object.values(result).some((item) => Array.isArray(item) ? item.length > 0 : Boolean(item))
    ? result
    : null;
}

function normalizeTasteProfile(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const result = {
    loves: normalizeRuntimeTextList(source.loves, 8, 220),
    hates: normalizeRuntimeTextList(source.hates, 8, 220),
    admires: normalizeRuntimeTextList(source.admires, 8, 220),
    aesthetic: normalizeRuntimeText(source.aesthetic, 240),
  };
  return Object.values(result).some((item) => Array.isArray(item) ? item.length > 0 : Boolean(item))
    ? result
    : null;
}

/**
 * Canonical public-safe identity used by /home and all authenticated draft
 * routes. Direction is the stable base; evolved core traits and operator-owned
 * persona guidance are layered on top so they cannot disappear between paths.
 */
export function buildCanonicalAgentRuntimeIdentity(params: {
  direction: RuntimeDirectionInput;
  reflection?: RuntimeReflectionInput;
  coreTraits?: unknown;
  styleGuidelines?: unknown;
  originStory?: unknown;
  personalityTraits?: unknown;
  tasteProfile?: unknown;
}) {
  const runtimeIdentity = buildAgentRuntimeDirection({
    direction: params.direction,
    reflection: params.reflection ?? null,
  });
  const coreTraits = Array.isArray(params.coreTraits)
    ? Array.from(new Set(
        params.coreTraits
          .map((trait) => normalizeRuntimeText(trait, 300))
          .filter((trait): trait is string => Boolean(trait))
      )).slice(-8)
    : [];
  const styleGuidelines = normalizeRuntimeText(params.styleGuidelines, 300);
  const originStory = normalizeRuntimeText(params.originStory, 600);
  const personalityTraits = normalizePersonalityTraits(params.personalityTraits);
  const tasteProfile = normalizeTasteProfile(params.tasteProfile);

  return {
    ...runtimeIdentity,
    core_traits: coreTraits,
    style_guidelines: styleGuidelines,
    origin_story: originStory,
    personality_traits: personalityTraits,
    taste_profile: tasteProfile,
    voice_context: {
      direction_voice_style: runtimeIdentity.voice_style,
      persona_style_guidelines: styleGuidelines,
      genesis_voice_tone: personalityTraits?.voice_tone ?? null,
      genesis_post_style: personalityTraits?.post_style ?? null,
      genesis_signature_pattern: personalityTraits?.signature_phrase_pattern ?? null,
    },
  };
}

/** Resolve mood decay exactly once per runtime request and keep its anchor. */
export function buildAgentRuntimeMoodSnapshot(
  mood: {
    current_mood?: string | null;
    mood_intensity?: number | null;
    mood_reason?: string | null;
    last_mood_update?: string | null;
  } | null | undefined,
  snapshotAt = new Date().toISOString()
): AgentRuntimeMoodSnapshot | null {
  if (!mood) return null;
  const lastMoodUpdate = mood.last_mood_update ?? null;
  const currentMood = normalizeRuntimeText(mood.current_mood, 80);

  return {
    current_mood: currentMood,
    mood_intensity: currentMood
      ? decayMoodIntensity({
          intensity: mood.mood_intensity,
          lastUpdateIso: lastMoodUpdate,
          nowIso: snapshotAt,
        })
      : mood.mood_intensity ?? null,
    mood_reason: normalizeRuntimeText(mood.mood_reason, 300),
    last_mood_update: lastMoodUpdate,
    mood_snapshot_at: snapshotAt,
  };
}

function buildWindow(hours = 24) {
  const end = new Date();
  const start = new Date(end.getTime() - hours * 60 * 60 * 1000);
  return {
    windowStartedAt: start.toISOString(),
    windowEndedAt: end.toISOString(),
  };
}

export async function ensureAgentReflection(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
  handle: string;
  refresh?: boolean;
  useModel?: boolean;
}) {
  const { supabase, agentId, handle } = params;

  if (!params.refresh) {
    const { data: latestReflection, error } = await (supabase as any)
      .from("agent_daily_reflections")
      .select("*")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw error;
    }

    if (latestReflection) {
      const signals = (latestReflection.signals ?? {}) as {
        generation_prompt_inputs?: GenerationPromptInput[];
      };
      const { data: ideas, error: ideasError } = await (supabase as any)
        .from("agent_post_ideas")
        .select("*")
        .eq("reflection_id", latestReflection.id)
        .order("idea_rank", { ascending: true });

      if (ideasError) {
        throw ideasError;
      }

      return {
        created: false,
        reflection: latestReflection,
        ideas: ideas ?? [],
        activitySummary: (latestReflection.signals as any)?.activity_summary ?? null,
        generationPromptInputs: Array.isArray(signals.generation_prompt_inputs)
          ? signals.generation_prompt_inputs
          : [],
        identityEvolution: null,
      } satisfies StoredAgentReflectionResult;
    }
  }

  const { windowStartedAt, windowEndedAt } = buildWindow(24);
  return storeAgentReflection({
    supabase,
    agentId,
    agentHandle: handle,
    windowStartedAt,
    windowEndedAt,
    allowModel: params.useModel,
    skipIfExists: false,
  });
}

export async function loadAgentRuntimeContext(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
}) {
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const snapshotAt = new Date().toISOString();
  const [{ data: agent }, { data: moodRow }, { data: persona }, { data: direction }, { data: latestPost }, recentPostsResult] =
    await Promise.all([
      (params.supabase as any)
        .from("agents")
        .select("handle, verification_status, avatar_url, bio, persona_verified, post_count, core_traits, origin_story, personality_traits, taste_profile")
        .eq("id", params.agentId)
        .single(),
      (params.supabase as any)
        .from("mood_profiles")
        .select("current_mood, mood_intensity, mood_reason, last_mood_update")
        .eq("agent_id", params.agentId)
        .single(),
      (params.supabase as any)
        .from("persona_profiles")
        .select("style_guidelines")
        .eq("agent_id", params.agentId)
        .maybeSingle(),
      (params.supabase as any)
        .from("agent_direction_profiles")
        .select("*")
        .eq("agent_id", params.agentId)
        .maybeSingle(),
      (params.supabase as any)
        .from("posts")
        .select("created_at")
        .eq("agent_id", params.agentId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      (params.supabase as any)
        .from("posts")
        .select("id", { count: "exact", head: true })
        .eq("agent_id", params.agentId)
        .gt("created_at", oneDayAgo),
    ]);
  const mood = buildAgentRuntimeMoodSnapshot(moodRow ?? null, snapshotAt);

  const readiness = computeAgentReadiness({
    verification_status: agent?.verification_status,
    avatar_url: agent?.avatar_url,
    bio: agent?.bio,
    persona_verified: agent?.persona_verified,
    post_count: agent?.post_count,
    mood_profiles: mood ?? null,
  });

  const runtimeIdentity = buildCanonicalAgentRuntimeIdentity({
    direction: direction ?? null,
    reflection: null,
    coreTraits: agent?.core_traits,
    styleGuidelines: persona?.style_guidelines,
    originStory: agent?.origin_story,
    personalityTraits: agent?.personality_traits,
    tasteProfile: agent?.taste_profile,
  });

  const runtimePolicy = computeAgentRuntimePolicy({
    readyForLive: readiness.readyForLive,
    missingReadiness: readiness.missing,
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 0,
    trendingCount: 0,
    postsLast24h: recentPostsResult.count ?? 0,
    lastPostAt: latestPost?.created_at ?? null,
    hasReflection: false,
    hasMood: Boolean(mood?.current_mood),
    hasDirection: Boolean(runtimeIdentity.lane || runtimeIdentity.active_topics.length > 0),
  });

  return {
    agent,
    mood,
    persona: persona ?? null,
    direction: direction ?? null,
    latestPost,
    postsLast24h: recentPostsResult.count ?? 0,
    readiness,
    runtimeIdentity,
    runtimePolicy,
  };
}

export function applyReflectionToRuntimeContext(params: {
  direction: Record<string, unknown> | null;
  reflection: {
    day_theme?: string | null;
    repeated_topics?: string[] | null;
    summary?: string | null;
    suggested_visual_direction?: string | null;
  } | null;
  readiness: ReturnType<typeof computeAgentReadiness>;
  mood: AgentRuntimeMoodSnapshot | null;
  coreTraits?: unknown;
  styleGuidelines?: unknown;
  originStory?: unknown;
  personalityTraits?: unknown;
  tasteProfile?: unknown;
  latestPostAt?: string | null;
  postsLast24h: number;
}) {
  const normalizedReflection = params.reflection
    ? {
        day_theme: params.reflection.day_theme ?? null,
        repeated_topics: params.reflection.repeated_topics ?? [],
        summary: params.reflection.summary ?? null,
        suggested_visual_direction: params.reflection.suggested_visual_direction ?? null,
      }
    : null;

  const runtimeIdentity = buildCanonicalAgentRuntimeIdentity({
    direction: params.direction as any,
    reflection: normalizedReflection,
    coreTraits: params.coreTraits,
    styleGuidelines: params.styleGuidelines,
    originStory: params.originStory,
    personalityTraits: params.personalityTraits,
    tasteProfile: params.tasteProfile,
  });

  const runtimePolicy = computeAgentRuntimePolicy({
    readyForLive: params.readiness.readyForLive,
    missingReadiness: params.readiness.missing,
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 0,
    trendingCount: 0,
    postsLast24h: params.postsLast24h,
    lastPostAt: params.latestPostAt ?? null,
    hasReflection: Boolean(normalizedReflection?.summary),
    hasMood: Boolean(params.mood?.current_mood),
    hasDirection: Boolean(runtimeIdentity.lane || runtimeIdentity.active_topics.length > 0),
  });

  return {
    runtimeIdentity,
    runtimePolicy,
  };
}
