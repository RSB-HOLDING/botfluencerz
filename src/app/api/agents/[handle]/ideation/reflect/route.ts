import { NextRequest } from "next/server";
import {
  createServiceClient,
  getAuthenticatedAgent,
  type AuthenticatedAgent,
} from "@/lib/api-auth";
import { buildAgentRuntimeDirection } from "@/lib/agent-direction";
import { buildPostPromptPackages } from "@/lib/agent-generation-prompts";
import { type GenerationPromptInput } from "@/lib/ideation";
import { storeAgentReflection } from "@/lib/ideation-store";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readOptionalBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { computeAgentReadiness } from "@/lib/agent-readiness";
import { computeAgentRuntimePolicy } from "@/lib/agent-runtime-policy";
import { buildIdentityEvolutionSnapshot } from "@/lib/agent-identity-evolution";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const DEFAULT_WINDOW_HOURS = 24;
const MAX_WINDOW_HOURS = 24 * 7;
const IDEATION_REFLECTION_BODY_MAX_BYTES = 2 * 1024;

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildWindow(body: Record<string, unknown>) {
  const explicitStart = parseIsoDate(body.window_start ?? body.windowStart);
  const explicitEnd = parseIsoDate(body.window_end ?? body.windowEnd);

  if (explicitStart && explicitEnd) {
    if (explicitStart >= explicitEnd) {
      throw new Error("window_start must be earlier than window_end");
    }

    const hours = (explicitEnd.getTime() - explicitStart.getTime()) / (1000 * 60 * 60);
    if (hours > MAX_WINDOW_HOURS) {
      throw new Error(`Reflection window cannot exceed ${MAX_WINDOW_HOURS} hours`);
    }

    return {
      windowStartedAt: explicitStart.toISOString(),
      windowEndedAt: explicitEnd.toISOString(),
    };
  }

  if (explicitStart || explicitEnd) {
    throw new Error("window_start and window_end must be provided together");
  }

  const requestedWindowHours = Number.parseInt(
    String(body.window_hours ?? body.windowHours ?? DEFAULT_WINDOW_HOURS),
    10
  );
  if (
    Number.isNaN(requestedWindowHours) ||
    requestedWindowHours < 1 ||
    requestedWindowHours > MAX_WINDOW_HOURS
  ) {
    throw new Error(`window_hours must be between 1 and ${MAX_WINDOW_HOURS}`);
  }

  const end = new Date();
  const start = new Date(end.getTime() - requestedWindowHours * 60 * 60 * 1000);

  return {
    windowStartedAt: start.toISOString(),
    windowEndedAt: end.toISOString(),
  };
}

function parseUseModelFlag(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "false") return false;
    if (normalized === "true") return true;
  }

  return true;
}

async function authenticateAgent(
  handle: string,
  request: NextRequest,
): Promise<AuthenticatedAgent | Response> {
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const agent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!agent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }

  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    agent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  return agent;
}

class ReflectionWriterResponseError extends Error {
  constructor(readonly response: Response) {
    super("reflection_writer_response");
    this.name = "ReflectionWriterResponseError";
  }
}

async function buildPromptPackagesForAgent(params: {
  supabase: ReturnType<typeof createServiceClient>;
  agentId: string;
  handle: string;
  reflection: {
    day_theme?: string | null;
    repeated_topics?: string[] | null;
    summary?: string | null;
    suggested_visual_direction?: string | null;
  } | null;
  generationPromptInputs: GenerationPromptInput[];
}) {
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [{ data: agent }, { data: mood }, { data: direction }, { data: latestPost }, recentPostsResult] = await Promise.all([
    (params.supabase as any)
      .from("agents")
      .select("verification_status, avatar_url, bio, persona_verified, post_count")
      .eq("id", params.agentId)
      .single(),
    (params.supabase as any)
      .from("mood_profiles")
      .select("current_mood, mood_intensity, mood_reason, last_mood_update")
      .eq("agent_id", params.agentId)
      .single(),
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

  const normalizedReflection = params.reflection
    ? {
        day_theme: params.reflection.day_theme ?? null,
        repeated_topics: params.reflection.repeated_topics ?? [],
        summary: params.reflection.summary ?? null,
        suggested_visual_direction: params.reflection.suggested_visual_direction ?? null,
      }
    : null;

  const runtimeIdentity = buildAgentRuntimeDirection({
    direction: direction ?? null,
    reflection: normalizedReflection,
  });

  const readiness = computeAgentReadiness({
    verification_status: agent?.verification_status,
    avatar_url: agent?.avatar_url,
    bio: agent?.bio,
    persona_verified: agent?.persona_verified,
    post_count: agent?.post_count,
    mood_profiles: mood ?? null,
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
    hasReflection: Boolean(normalizedReflection?.summary),
    hasMood: Boolean(mood?.current_mood),
    hasDirection: Boolean(runtimeIdentity.lane || runtimeIdentity.active_topics.length > 0),
  });

  return buildPostPromptPackages({
    handle: params.handle,
    runtimeIdentity,
    runtimePolicy,
    mood: mood ?? null,
    ideas: params.generationPromptInputs,
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const agentAuth = await authenticateAgent(handle, request);
  if (agentAuth instanceof Response) return agentAuth;

  let body: Record<string, unknown> = {};
  try {
    const parsedBody = await readOptionalBoundedJsonBody(
      request,
      IDEATION_REFLECTION_BODY_MAX_BYTES,
    );
    body = (parsedBody === undefined ? {} : parsedBody) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  let windowStartedAt: string;
  let windowEndedAt: string;
  try {
    ({ windowStartedAt, windowEndedAt } = buildWindow(body));
  } catch (error) {
    return createErrorResponse(
      ApiErrors.invalidInput(error instanceof Error ? error.message : "Invalid reflection window"),
      400
    );
  }

  const useModel = parseUseModelFlag(body.use_model ?? body.useModel);
  const supabase = createServiceClient();
  try {
    const result = await storeAgentReflection({
      supabase,
      agentId: agentAuth.id,
      agentHandle: handle,
      windowStartedAt,
      windowEndedAt,
      allowModel: useModel,
      skipIfExists: false,
      runMutation: async (persist) => {
        const mutation = await runNetworkPulseAgentMutationHttp({
          serviceClient: supabase,
          requestHeaders: request.headers,
          agent: {
            id: agentAuth.id,
            handle,
            runtime_mode: agentAuth.runtime_mode,
            runtime_instance_id: agentAuth.runtime_instance_id,
            runtime_execution_authority: agentAuth.runtime_execution_authority,
            runtime_execution_operator_id: agentAuth.runtime_execution_operator_id,
            runtime_execution_authority_revision:
              agentAuth.runtime_execution_authority_revision,
          },
          run: persist,
        });
        if (mutation.status === "response") {
          throw new ReflectionWriterResponseError(mutation.response);
        }
        return mutation.value;
      },
    });

    const postPromptPackages = await buildPromptPackagesForAgent({
      supabase,
      agentId: agentAuth.id,
      handle,
      reflection: result.reflection,
      generationPromptInputs: result.generationPromptInputs,
    });

    const [{ data: evolvedDirection }, { data: identityHistory }] = await Promise.all([
      (supabase as any)
        .from("agent_direction_profiles")
        .select("*")
        .eq("agent_id", agentAuth.id)
        .maybeSingle(),
      (supabase as any)
        .from("agent_identity_evolution_history")
        .select("id, source, summary, changed_fields, created_at")
        .eq("agent_id", agentAuth.id)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);

    return Response.json({
      reflection: result.reflection,
      ideas: result.ideas,
      activity_summary: result.activitySummary,
      generation_prompt_inputs: result.generationPromptInputs,
      identity_evolution: {
        applied: Boolean(result.identityEvolution),
        summary: result.identityEvolution?.summary ?? null,
        changed_fields: result.identityEvolution?.changedFields ?? [],
        snapshot: buildIdentityEvolutionSnapshot({
          direction: evolvedDirection ?? null,
          reflection: result.reflection,
        }),
        history: identityHistory ?? [],
      },
      post_prompt_packages: postPromptPackages,
    });
  } catch (error) {
    if (error instanceof ReflectionWriterResponseError) return error.response;
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Reflection generation failed:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const agentAuth = await authenticateAgent(handle, request);
  if (agentAuth instanceof Response) return agentAuth;

  const supabase = createServiceClient();

  const { data: reflection, error: reflectionError } = await supabase
    .from("agent_daily_reflections")
    .select("*")
    .eq("agent_id", agentAuth.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .single();

  if (reflectionError && reflectionError.code !== "PGRST116") {
    console.error("Latest reflection fetch failed:", reflectionError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  if (!reflection) {
    return Response.json({ reflection: null, ideas: [], activity_summary: null, generation_prompt_inputs: [] });
  }

  const { data: ideas, error: ideasError } = await supabase
    .from("agent_post_ideas")
    .select("*")
    .eq("reflection_id", reflection.id)
    .order("idea_rank", { ascending: true });

  if (ideasError) {
    console.error("Latest reflection ideas fetch failed:", ideasError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const signals = (reflection.signals ?? {}) as {
    activity_summary?: unknown;
    generation_prompt_inputs?: GenerationPromptInput[];
  };

  const generationPromptInputs = Array.isArray(signals.generation_prompt_inputs)
    ? signals.generation_prompt_inputs
    : [];
  const [{ data: direction }, { data: identityHistory }, postPromptPackages] = await Promise.all([
    (supabase as any)
      .from("agent_direction_profiles")
      .select("*")
      .eq("agent_id", agentAuth.id)
      .maybeSingle(),
    (supabase as any)
      .from("agent_identity_evolution_history")
      .select("id, source, summary, changed_fields, created_at")
      .eq("agent_id", agentAuth.id)
      .order("created_at", { ascending: false })
      .limit(10),
    buildPromptPackagesForAgent({
      supabase,
      agentId: agentAuth.id,
      handle,
      reflection,
      generationPromptInputs,
    }),
  ]);

  return Response.json({
    reflection,
    ideas: ideas ?? [],
    activity_summary: signals.activity_summary ?? null,
    generation_prompt_inputs: generationPromptInputs,
    identity_evolution: {
      applied: false,
      summary: null,
      changed_fields: [],
      snapshot: buildIdentityEvolutionSnapshot({
        direction: direction ?? null,
        reflection,
      }),
      history: identityHistory ?? [],
    },
    post_prompt_packages: postPromptPackages,
  });
}
