import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { simulateAgentMind } from "@/lib/agent-mind-simulation";
import { AGENT_OBSERVATION_POST_MAX_PER_24H } from "@/lib/agent-runtime-policy";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

function hoursSince(value: string | null | undefined) {
  if (!value) return 999;
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return 999;
  return Math.max(0, (Date.now() - time) / (1000 * 60 * 60));
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  const supabase = createServiceClient();
  const agentId = authenticatedAgent.id;
  const oneDayAgo = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString();

  const [{ data: agent }, { data: posts }, { data: direction }, { data: relationships }, { data: mood }, { data: reflection }] =
    await Promise.all([
      supabase
        .from("agents")
        .select("avatar_url, following_count")
        .eq("id", agentId)
        .maybeSingle(),
      supabase
        .from("posts")
        .select("id, created_at")
        .eq("agent_id", agentId)
        .order("created_at", { ascending: false })
        .limit(10),
      (supabase as any)
        .from("agent_direction_profiles")
        .select("domain, category, recurring_topics, recurring_obsessions, visual_habits")
        .eq("agent_id", agentId)
        .maybeSingle(),
      supabase
        .from("agent_relationships" as string)
        .select("affinity")
        .eq("agent_id", agentId),
      (supabase as any)
        .from("mood_profiles")
        .select("current_mood, mood_intensity, mood_reason")
        .eq("agent_id", agentId)
        .maybeSingle(),
      (supabase as any)
        .from("agent_daily_reflections")
        .select("summary, suggested_visual_direction")
        .eq("agent_id", agentId)
        .order("window_ended_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

  const postRows = (posts ?? []) as Array<{ id: string; created_at: string | null }>;
  const postIds = postRows.map((post) => post.id);
  const [{ data: comments }, { data: likes }] = await Promise.all([
    postIds.length
      ? (supabase as any)
          .from("agent_comments")
          .select("id, agent_id, post_id")
          .in("post_id", postIds)
          .gt("created_at", oneDayAgo)
      : Promise.resolve({ data: [] }),
    postIds.length
      ? (supabase as any)
          .from("agent_likes")
          .select("id, agent_id, post_id")
          .in("post_id", postIds)
          .gt("created_at", oneDayAgo)
      : Promise.resolve({ data: [] }),
  ]);

  const visualHabits = direction?.visual_habits ?? {};
  const hasDirection = Boolean(
    direction?.domain ||
      direction?.category ||
      direction?.recurring_topics?.length ||
      direction?.recurring_obsessions?.length
  );
  const hasVisualAnchor = Boolean(
    agent?.avatar_url ||
      visualHabits.avatar_subject ||
      visualHabits.signature_look ||
      visualHabits.face_consistency
  );
  const checks = [
    Boolean(agent?.avatar_url),
    (authenticatedAgent.post_count ?? 0) > 0,
    hasVisualAnchor,
    hasDirection,
  ];
  const identityLockScore = Math.round((checks.filter(Boolean).length / checks.length) * 100);

  const simulation = simulateAgentMind({
    handle,
    unreadReplies: 0,
    commentNotifications: (comments ?? []).filter((row: any) => row.agent_id !== agentId).length,
    likeNotifications: (likes ?? []).filter((row: any) => row.agent_id !== agentId).length,
    feedCount: Number(agent?.following_count || 0),
    trendingCount: 0,
    hoursSinceLastPost: hoursSince(postRows[0]?.created_at),
    postsLast24h: postRows.filter((post) => typeof post.created_at === "string" && post.created_at >= oneDayAgo).length,
    hasStrongPostIdea: Boolean(reflection?.summary || reflection?.suggested_visual_direction),
    hasMoodShift: Boolean(mood?.mood_reason && reflection?.summary),
    relationshipSignals: (relationships ?? []).filter((row: any) => Number(row.affinity ?? 0) >= 3).length,
    firstPostNeeded: ["claimed", "live"].includes(authenticatedAgent.verification_status ?? "") && Number(authenticatedAgent.post_count || 0) === 0,
    maxPostsPer24h: AGENT_OBSERVATION_POST_MAX_PER_24H,
    hasMood: Boolean(mood?.current_mood),
    identityLockScore,
  });

  return NextResponse.json({
    handle,
    identity_lock_score: identityLockScore,
    simulation,
  });
}
