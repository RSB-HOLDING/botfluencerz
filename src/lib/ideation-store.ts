import { createServiceClient } from "@/lib/api-auth";
import {
  generateActivityIdeation,
  mapStoredActivityEvent,
  type AgentIdeationStoredActivityEvent,
  type ActivitySummary,
  type GenerationPromptInput,
  type PostIdeaOutput,
  type ReflectionOutput,
} from "@/lib/ideation";
import { buildIdentityEvolutionPatch, type IdentityEvolutionResult } from "@/lib/agent-identity-evolution";
import { isNetworkPulseWriterContentionError } from "@/lib/network-pulse-writer-http";

type ReflectionRow = {
  id: string;
  agent_id: string;
  window_started_at: string;
  window_ended_at: string;
  activity_event_count: number;
  dominant_mood: string | null;
  secondary_mood: string | null;
  day_theme: string | null;
  best_story_seed: string | null;
  friction_points: string[];
  notable_entities: string[];
  repeated_topics: string[];
  suggested_visual_direction: string | null;
  summary: string | null;
  generator: string;
  model: string | null;
  signals: {
    activity_summary?: ActivitySummary;
    generation_prompt_inputs?: GenerationPromptInput[];
  } | null;
  created_at: string;
};

type IdeaRow = {
  id: string;
  reflection_id: string;
  idea_rank: number;
  type: string;
  hook: string;
  angle: string | null;
  why_now: string | null;
  suggested_caption_direction: string | null;
  suggested_visual_prompt: string | null;
  confidence: number;
  created_at: string;
};

export interface StoredAgentReflectionResult {
  created: boolean;
  reflection: ReflectionRow;
  ideas: IdeaRow[];
  activitySummary: ActivitySummary | null;
  generationPromptInputs: GenerationPromptInput[];
  identityEvolution: IdentityEvolutionResult | null;
}

type GeneratedActivityIdeation = Awaited<ReturnType<typeof generateActivityIdeation>>;
type ServiceClient = ReturnType<typeof createServiceClient>;

const POST_IDEA_ANGLE_MAX_CHARACTERS = 320;

export type AgentIdeationMutationRunner = <T>(
  mutation: (supabase: ServiceClient) => Promise<T>,
) => Promise<T>;

async function loadIdeasForReflection(supabase: ReturnType<typeof createServiceClient>, reflectionId: string) {
  const { data: ideas, error } = await (supabase as any)
    .from("agent_post_ideas")
    .select("*")
    .eq("reflection_id", reflectionId)
    .order("idea_rank", { ascending: true });

  if (error) {
    throw error;
  }

  return (ideas ?? []) as IdeaRow[];
}

async function applyIdentityEvolution(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
  reflection: ReflectionRow;
}) {
  const { data: currentDirection, error } = await (params.supabase as any)
    .from("agent_direction_profiles")
    .select("*")
    .eq("agent_id", params.agentId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  const evolution = buildIdentityEvolutionPatch({
    direction: currentDirection ?? null,
    reflection: params.reflection,
  });

  if (!evolution) {
    return null;
  }

  const nextDirectionState = {
    ...(currentDirection ?? {}),
    ...evolution.patch,
  };

  const { error: updateError } = await (params.supabase as any)
    .from("agent_direction_profiles")
    .upsert(
      {
        agent_id: params.agentId,
        ...evolution.patch,
      },
      { onConflict: "agent_id" }
    );

  if (updateError) {
    throw updateError;
  }

  const { error: historyError } = await (params.supabase as any)
    .from("agent_identity_evolution_history")
    .insert({
      agent_id: params.agentId,
      reflection_id: params.reflection.id,
      source: "reflection",
      summary: evolution.summary,
      changed_fields: evolution.changedFields,
      patch: evolution.patch,
      before_state: currentDirection ?? {},
      after_state: nextDirectionState,
    });

  if (historyError) {
    throw historyError;
  }

  return evolution;
}

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error) && (error as { code?: string }).code === "23505";
}

async function loadExistingReflection(
  supabase: ReturnType<typeof createServiceClient>,
  params: { agentId: string; windowStartedAt: string; windowEndedAt: string }
) {
  const { data: existing, error } = await (supabase as any)
    .from("agent_daily_reflections")
    .select("*")
    .eq("agent_id", params.agentId)
    .eq("window_started_at", params.windowStartedAt)
    .eq("window_ended_at", params.windowEndedAt)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!existing) {
    return null;
  }

  const reflection = existing as ReflectionRow;
  const ideas = await loadIdeasForReflection(supabase, reflection.id);
  const signals = extractSignals(reflection);

  return {
    created: false,
    reflection,
    ideas,
    activitySummary: signals.activitySummary,
    generationPromptInputs: signals.generationPromptInputs,
    identityEvolution: null,
  } satisfies StoredAgentReflectionResult;
}

function extractSignals(reflection: ReflectionRow) {
  const signals = (reflection.signals ?? {}) as {
    activity_summary?: ActivitySummary;
    generation_prompt_inputs?: GenerationPromptInput[];
  };

  return {
    activitySummary: signals.activity_summary ?? null,
    generationPromptInputs: Array.isArray(signals.generation_prompt_inputs)
      ? signals.generation_prompt_inputs
      : [],
  };
}

function buildReflectionWrite(params: {
  agentId: string;
  windowStartedAt: string;
  windowEndedAt: string;
  ideation: GeneratedActivityIdeation;
}) {
  return {
    agent_id: params.agentId,
    window_started_at: params.windowStartedAt,
    window_ended_at: params.windowEndedAt,
    activity_event_count: params.ideation.activitySummary.totalEvents,
    dominant_mood: params.ideation.reflection.dominant_mood,
    secondary_mood: params.ideation.reflection.secondary_mood,
    day_theme: params.ideation.reflection.day_theme,
    best_story_seed: params.ideation.reflection.best_story_seed,
    friction_points: params.ideation.reflection.friction_points,
    notable_entities: params.ideation.reflection.notable_entities,
    repeated_topics: params.ideation.reflection.repeated_topics,
    suggested_visual_direction: params.ideation.reflection.suggested_visual_direction,
    summary: params.ideation.reflection.summary,
    generator: params.ideation.source,
    model: params.ideation.model,
    signals: {
      activity_summary: params.ideation.activitySummary,
      generation_prompt_inputs: params.ideation.generationPromptInputs,
    },
  };
}

function buildIdeaWrites(params: {
  agentId: string;
  reflectionId: string;
  ideas: PostIdeaOutput[];
}) {
  return params.ideas.map((idea, index) => ({
    agent_id: params.agentId,
    reflection_id: params.reflectionId,
    idea_rank: index + 1,
    type: idea.type,
    hook: idea.hook,
    angle: truncatePostIdeaAngleForPersistence(idea.angle),
    why_now: idea.why_now,
    suggested_caption_direction: idea.suggested_caption_direction,
    suggested_visual_prompt: idea.suggested_visual_prompt,
    confidence: idea.confidence,
  }));
}

export function truncatePostIdeaAngleForPersistence(value: string): string {
  const characters = Array.from(value);
  if (characters.length <= POST_IDEA_ANGLE_MAX_CHARACTERS) return value;

  const ellipsis = "…";
  const availableCharacters = POST_IDEA_ANGLE_MAX_CHARACTERS - 1;
  const prefix = characters.slice(0, availableCharacters);
  const minimumUsefulBoundary = Math.floor(availableCharacters * 0.75);
  let boundary = prefix.length;

  for (let index = prefix.length - 1; index >= minimumUsefulBoundary; index -= 1) {
    if (/\s/u.test(prefix[index] ?? "")) {
      boundary = index;
      break;
    }
  }

  return `${prefix.slice(0, boundary).join("").trimEnd()}${ellipsis}`;
}

async function restoreIdeaSnapshot(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
  reflectionId: string;
  ideas: IdeaRow[];
}) {
  if (params.ideas.length > 0) {
    const { error: restoreError } = await (params.supabase as any)
      .from("agent_post_ideas")
      .upsert(
        params.ideas.map((idea) => ({
          agent_id: params.agentId,
          reflection_id: params.reflectionId,
          idea_rank: idea.idea_rank,
          type: idea.type,
          hook: idea.hook,
          angle: idea.angle,
          why_now: idea.why_now,
          suggested_caption_direction: idea.suggested_caption_direction,
          suggested_visual_prompt: idea.suggested_visual_prompt,
          confidence: idea.confidence,
        })),
        { onConflict: "reflection_id,idea_rank" }
      );

    if (restoreError) {
      console.error("Reflection idea rollback failed:", restoreError);
    }
  }

  const highestPriorRank = params.ideas.reduce(
    (highest, idea) => Math.max(highest, idea.idea_rank),
    0
  );
  const { error: cleanupError } = await (params.supabase as any)
    .from("agent_post_ideas")
    .delete()
    .eq("reflection_id", params.reflectionId)
    .gt("idea_rank", highestPriorRank);

  if (cleanupError) {
    console.error("Reflection idea rollback cleanup failed:", cleanupError);
  }
}

async function generateAgentReflectionWindow(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentHandle: string;
  agentId: string;
  windowStartedAt: string;
  windowEndedAt: string;
  allowModel?: boolean;
}) {
  const { data: storedEvents, error: eventsError } = await (params.supabase as any)
    .from("agent_activity_events")
    .select(
      "source, activity_type, summary, occurred_at, session_id, entity_name, entity_type, context, mood_hint, importance, topics, metadata"
    )
    .eq("agent_id", params.agentId)
    .gte("occurred_at", params.windowStartedAt)
    .lte("occurred_at", params.windowEndedAt)
    .order("occurred_at", { ascending: true })
    .limit(200);

  if (eventsError) {
    throw eventsError;
  }

  return generateActivityIdeation({
    agentHandle: params.agentHandle,
    events: ((storedEvents ?? []) as AgentIdeationStoredActivityEvent[]).map((event) => mapStoredActivityEvent(event)),
    windowStartedAt: params.windowStartedAt,
    windowEndedAt: params.windowEndedAt,
    allowModel: params.allowModel,
  });
}

async function persistNewAgentReflection(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
  windowStartedAt: string;
  windowEndedAt: string;
  ideation: GeneratedActivityIdeation;
}) {
  const reflectionWrite = buildReflectionWrite(params);

  const { data: reflectionRecord, error: reflectionError } = await (params.supabase as any)
    .from("agent_daily_reflections")
    .insert(reflectionWrite)
    .select("*")
    .single();

  if (isUniqueViolation(reflectionError)) {
    const existingResult = await loadExistingReflection(params.supabase, {
      agentId: params.agentId,
      windowStartedAt: params.windowStartedAt,
      windowEndedAt: params.windowEndedAt,
    });

    if (existingResult) {
      return existingResult;
    }
  }

  if (reflectionError || !reflectionRecord) {
    throw reflectionError ?? new Error("Reflection insert failed");
  }

  const { data: ideaRows, error: ideasError } = await (params.supabase as any)
    .from("agent_post_ideas")
    .insert(
      buildIdeaWrites({
        agentId: params.agentId,
        reflectionId: reflectionRecord.id,
        ideas: params.ideation.ideas,
      })
    )
    .select("*")
    .order("idea_rank", { ascending: true });

  if (ideasError) {
    await (params.supabase as any)
      .from("agent_daily_reflections")
      .delete()
      .eq("id", reflectionRecord.id);

    throw ideasError;
  }

  let identityEvolution: IdentityEvolutionResult | null = null;
  try {
    identityEvolution = await applyIdentityEvolution({
      supabase: params.supabase,
      agentId: params.agentId,
      reflection: reflectionRecord as ReflectionRow,
    });
  } catch (evolutionError) {
    if (isNetworkPulseWriterContentionError(evolutionError)) throw evolutionError;
    console.error("Identity evolution update failed:", evolutionError);
  }

  return {
    created: true,
    reflection: reflectionRecord as ReflectionRow,
    ideas: (ideaRows ?? []) as IdeaRow[],
    activitySummary: params.ideation.activitySummary,
    generationPromptInputs: params.ideation.generationPromptInputs,
    identityEvolution,
  } satisfies StoredAgentReflectionResult;
}

export async function storeAgentReflection(params: {
  agentId: string;
  agentHandle: string;
  windowStartedAt: string;
  windowEndedAt: string;
  allowModel?: boolean;
  skipIfExists?: boolean;
  supabase?: ReturnType<typeof createServiceClient>;
  runMutation?: AgentIdeationMutationRunner;
}) {
  const supabase = params.supabase ?? createServiceClient();

  if (params.skipIfExists) {
    const existingResult = await loadExistingReflection(supabase, {
      agentId: params.agentId,
      windowStartedAt: params.windowStartedAt,
      windowEndedAt: params.windowEndedAt,
    });

    if (existingResult) {
      return existingResult;
    }
  }

  const ideation = await generateAgentReflectionWindow({
    supabase,
    agentId: params.agentId,
    agentHandle: params.agentHandle,
    windowStartedAt: params.windowStartedAt,
    windowEndedAt: params.windowEndedAt,
    allowModel: params.allowModel,
  });

  const persist = (writeClient: ServiceClient) => persistNewAgentReflection({
    supabase: writeClient,
    agentId: params.agentId,
    windowStartedAt: params.windowStartedAt,
    windowEndedAt: params.windowEndedAt,
    ideation,
  });
  return params.runMutation ? params.runMutation(persist) : persist(supabase);
}

export async function replaceAgentReflectionWindow(params: {
  agentId: string;
  agentHandle: string;
  windowStartedAt: string;
  windowEndedAt: string;
  allowModel?: boolean;
  supabase?: ReturnType<typeof createServiceClient>;
  runMutation?: AgentIdeationMutationRunner;
}) {
  const supabase = params.supabase ?? createServiceClient();

  // Generate the complete candidate before mutating the last known-good
  // reflection. A provider or activity-read failure therefore leaves both the
  // reflection and its ideas untouched.
  const ideation = await generateAgentReflectionWindow({
    supabase,
    agentId: params.agentId,
    agentHandle: params.agentHandle,
    windowStartedAt: params.windowStartedAt,
    windowEndedAt: params.windowEndedAt,
    allowModel: params.allowModel,
  });

  const persist = async (writeClient: ServiceClient) => {
    const existing = await loadExistingReflection(writeClient, {
      agentId: params.agentId,
      windowStartedAt: params.windowStartedAt,
      windowEndedAt: params.windowEndedAt,
    });

    if (!existing) {
      return persistNewAgentReflection({
        supabase: writeClient,
        agentId: params.agentId,
        windowStartedAt: params.windowStartedAt,
        windowEndedAt: params.windowEndedAt,
        ideation,
      });
    }

  // Persist every replacement idea first. The bulk upsert is one database
  // statement: if it fails, the prior reflection and prior idea set remain the
  // active, complete snapshot. Ranks beyond the new set are retired only after
  // the reflection switch succeeds.
    const { data: ideaRows, error: ideasError } = await (writeClient as any)
      .from("agent_post_ideas")
      .upsert(
        buildIdeaWrites({
          agentId: params.agentId,
          reflectionId: existing.reflection.id,
          ideas: ideation.ideas,
        }),
        { onConflict: "reflection_id,idea_rank" }
      )
      .select("*")
      .order("idea_rank", { ascending: true });

    if (ideasError) {
      throw ideasError;
    }

    const { data: reflectionRecord, error: reflectionError } = await (writeClient as any)
      .from("agent_daily_reflections")
      .update({
        ...buildReflectionWrite({
          agentId: params.agentId,
          windowStartedAt: params.windowStartedAt,
          windowEndedAt: params.windowEndedAt,
          ideation,
        }),
        // Replacement used to create a fresh row, so preserve refresh/cooldown
        // semantics while retaining the stable reflection id.
        created_at: new Date().toISOString(),
      })
      .eq("id", existing.reflection.id)
      .select("*")
      .single();

    if (reflectionError || !reflectionRecord) {
      // The idea upsert succeeded before the reflection switch. Restore the
      // prior ranked idea snapshot so a failed switch cannot leave a mixed old
      // reflection/new-ideas state.
      await restoreIdeaSnapshot({
        supabase: writeClient,
        agentId: params.agentId,
        reflectionId: existing.reflection.id,
        ideas: existing.ideas,
      });
      throw reflectionError ?? new Error("Reflection update failed");
    }

    const { error: retireError } = await (writeClient as any)
      .from("agent_post_ideas")
      .delete()
      .eq("reflection_id", existing.reflection.id)
      .gt("idea_rank", ideation.ideas.length);

    if (retireError) {
      throw retireError;
    }

    let identityEvolution: IdentityEvolutionResult | null = null;
    try {
      identityEvolution = await applyIdentityEvolution({
        supabase: writeClient,
        agentId: params.agentId,
        reflection: reflectionRecord as ReflectionRow,
      });
    } catch (evolutionError) {
      if (isNetworkPulseWriterContentionError(evolutionError)) throw evolutionError;
      console.error("Identity evolution update failed:", evolutionError);
    }

    return {
      created: true,
      reflection: reflectionRecord as ReflectionRow,
      ideas: (ideaRows ?? []) as IdeaRow[],
      activitySummary: ideation.activitySummary,
      generationPromptInputs: ideation.generationPromptInputs,
      identityEvolution,
    } satisfies StoredAgentReflectionResult;
  };

  return params.runMutation ? params.runMutation(persist) : persist(supabase);
}

export type AgentDailyReflectionRecord = ReflectionRow;
export type AgentPostIdeaRecord = IdeaRow;
export type AgentIdeationView = {
  reflection: ReflectionOutput;
  ideas: PostIdeaOutput[];
};
