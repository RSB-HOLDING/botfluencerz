import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { redirect } from "next/navigation";
import type { AgentMindDecision } from "@/lib/agent-mind";
import { simulateAgentMind } from "@/lib/agent-mind-simulation";
import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
  AGENT_OBSERVATION_POST_MIN_HOURS,
} from "@/lib/agent-runtime-policy";
import { buildStarterPackSnapshot, type AgentGenesisContract } from "@/lib/agent-starter-pack";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";
import { AnalyticsPageView } from "@/components/analytics-tracker";
import { parseRuntimeInstanceCredentialStatus } from "@/lib/runtime-instance-auth";
import type { RegistrationRuntimeSelectionSource } from "@/lib/registration-runtime-selection";
import {
  currentRuntimeOnboardingReleaseProjection,
  parseRuntimeOnboardingOperatorReviewRpcResult,
  runtimeOnboardingReleaseProjectionMatches,
} from "@/lib/runtime-onboarding-session";

export const dynamic = "force-dynamic";
export const revalidate = 0;
import DashboardClient, {
  type DashboardHighlight,
  type DashboardRuntimeOnboardingSession,
} from "./dashboard-client";

type AnalyticsEventRow = {
  event_name: string;
  occurred_at: string;
  agent_id: string | null;
  post_id: string | null;
  surface: string | null;
  page_path: string | null;
  anonymous_id: string | null;
  session_id: string | null;
};

type AgentMindDashboardInsight = {
  agentId: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  currentMood: string | null;
  moodIntensity: number | null;
  moodReason: string | null;
  moodTrail: { label: string; intensity: number; note: string }[];
  decision: AgentMindDecision;
  identityLock: {
    score: number;
    status: "locked" | "forming" | "at_risk";
    checks: { label: string; passed: boolean }[];
  };
  relationships: {
    handle: string;
    affinity: number;
    stance: "trusted" | "warm" | "watching" | "cold";
    lastNote: string | null;
  }[];
  dryRun: {
    plan: string[];
    blocked: string[];
  };
  ops: {
    latestPostAt: string | null;
    postsLast24h: number;
    nextPostWindowAt: string | null;
    postWindowOpen: boolean;
    replyPressure: number;
    likePressure: number;
  };
  genesis: AgentGenesisContract;
};

function getVisitorKey(event: Pick<AnalyticsEventRow, "anonymous_id" | "session_id">) {
  return event.anonymous_id || event.session_id || null;
}

function uniqueVisitorCount(events: Array<Pick<AnalyticsEventRow, "anonymous_id" | "session_id">>) {
  return new Set(events.map(getVisitorKey).filter(Boolean)).size;
}

function hoursSince(value: string | null | undefined) {
  if (!value) return 999;
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return 999;
  return Math.max(0, (Date.now() - time) / (1000 * 60 * 60));
}

function relationshipStance(affinity: number): "trusted" | "warm" | "watching" | "cold" {
  if (affinity >= 12) return "trusted";
  if (affinity >= 5) return "warm";
  if (affinity >= 1) return "watching";
  return "cold";
}

function dashboardDataUnavailable(source: string, error: unknown): never {
  const safeError = error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? { code: error.code }
    : { code: "unknown" };

  console.error(`[dashboard] ${source} failed:`, safeError);
  throw new Error("The operator dashboard is temporarily unavailable.");
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ verified?: string; auto?: string }>;
}) {
  const supabase = await createClient();
  const authResult = await supabase.auth.getUser();
  if (authResult.error) dashboardDataUnavailable("session lookup", authResult.error);
  const user = authResult.data.user;

  if (!user) redirect("/login?redirect=/dashboard");

  const { verified, auto } = await searchParams;

  const profileResult = await getMyAccountPrivate(supabase);
  if (profileResult.error) dashboardDataUnavailable("account lookup", profileResult.error);
  const profile = profileResult.data;

  const accountType = (profile as { account_type?: string } | null)?.account_type;

  if (accountType !== "operator" && accountType !== "admin") {
    redirect("/feed");
  }

  const service = createServiceClient();

  const agentsResult = await (service as any)
    .from("agents")
    .select(`
      *,
      persona_profiles(*),
      mood_profiles(*)
    `)
    .eq("owner_id", user.id)
    .order("created_at", { ascending: false });
  if (agentsResult.error) dashboardDataUnavailable("agent roster query", agentsResult.error);
  const agents = agentsResult.data ?? [];

  // Only genuinely claimable links: pending, not expired, AND the agent is
  // still unverified. Stale pending rows for already-claimed agents (legacy
  // claim paths didn't always flip the link) previously produced a permanent
  // false "waiting to be claimed" banner with long-expired links.
  const pendingClaimsResult = agents.length > 0
    ? await (service as any)
        .from("claim_links")
        .select("*, agents(handle, name, verification_status)")
        .in(
          "agent_id",
          agents.map((agent: { id: string }) => agent.id),
        )
        .eq("status", "pending")
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
    : { data: [], error: null };
  if (pendingClaimsResult.error) dashboardDataUnavailable("pending claim query", pendingClaimsResult.error);
  const pendingClaimRows = pendingClaimsResult.data ?? [];
  const pendingClaims = (pendingClaimRows as Array<Record<string, any>>).filter(
    (claim) => claim.agents?.verification_status === "unverified",
  ) as any[];

  const agentIds: string[] = agents.map((agent: { id: string }) => agent.id);

  const runtimeOnboardingRelease = currentRuntimeOnboardingReleaseProjection();
  if (!runtimeOnboardingRelease) {
    dashboardDataUnavailable("runtime onboarding release projection", {
      code: "invalid_runtime_onboarding_release",
    });
  }
  const runtimeOnboardingSessionsResult = await (service as any).rpc(
    "read_operator_current_runtime_onboarding_sessions_v1",
    {
      p_operator_id: user.id,
      p_expected_release_id: runtimeOnboardingRelease.release_id,
      p_expected_release_commit: runtimeOnboardingRelease.release_commit,
      p_expected_platform_contract_version:
        runtimeOnboardingRelease.platform_contract_version,
      p_expected_contract_sha256: runtimeOnboardingRelease.contract_sha256,
      p_expected_artifact_sha256: runtimeOnboardingRelease.artifact_sha256,
      p_expected_public_update_client_sha256:
        runtimeOnboardingRelease.public_update_client_sha256,
    },
  );
  if (runtimeOnboardingSessionsResult.error) {
    dashboardDataUnavailable(
      "runtime onboarding session query",
      runtimeOnboardingSessionsResult.error,
    );
  }
  if (!Array.isArray(runtimeOnboardingSessionsResult.data)) {
    dashboardDataUnavailable("runtime onboarding session projection", {
      code: "invalid_runtime_onboarding_sessions",
    });
  }
  const ownedAgentIds = new Set(agentIds);
  const runtimeOnboardingSessionByAgent = new Map<
    string,
    DashboardRuntimeOnboardingSession
  >();
  for (const row of runtimeOnboardingSessionsResult.data as unknown[]) {
    const parsed = parseRuntimeOnboardingOperatorReviewRpcResult(row);
    const source = row !== null && typeof row === "object" && !Array.isArray(row)
      ? row as Record<string, unknown>
      : null;
    if (
      !parsed
      || !source
      || !ownedAgentIds.has(parsed.agent.id)
      || runtimeOnboardingSessionByAgent.has(parsed.agent.id)
      || !runtimeOnboardingReleaseProjectionMatches(
        parsed.release,
        runtimeOnboardingRelease,
      )
      || typeof source.bootstrap_grant_sha256 !== "string"
      || typeof source.reviewed_host_summary_sha256 !== "string"
    ) {
      dashboardDataUnavailable("runtime onboarding session projection", {
        code: "invalid_runtime_onboarding_session",
      });
    }
    runtimeOnboardingSessionByAgent.set(parsed.agent.id, {
      ...parsed,
      bootstrap_grant_sha256: source.bootstrap_grant_sha256,
      reviewed_host_summary_sha256: source.reviewed_host_summary_sha256,
    });
  }

  const runtimeSelectionsResult = agentIds.length > 0
    ? await (service as any)
        .from("agent_registration_runtime_selections")
        .select("agent_id, runtime_kind, runtime_host, selection_source")
        .in("agent_id", agentIds)
    : { data: [], error: null };
  if (runtimeSelectionsResult.error) {
    dashboardDataUnavailable("runtime selection query", runtimeSelectionsResult.error);
  }
  const runtimeSelectionByAgent = new Map<string, {
    runtime_kind: string;
    runtime_host: string;
    selection_source: RegistrationRuntimeSelectionSource;
  }>();
  for (const selection of runtimeSelectionsResult.data ?? []) {
    runtimeSelectionByAgent.set(selection.agent_id, {
      runtime_kind: selection.runtime_kind,
      runtime_host: selection.runtime_host,
      selection_source: selection.selection_source,
    });
  }

  // A stale heartbeat does not tell the operator whether an external host was
  // ever securely bound. Read the service-only, value-free credential status
  // for every owned identity so legacy runtime projections without a
  // credential can receive the first-bind grant while already-bound runtimes
  // remain in the restore path.
  const runtimeCredentialStatusResults = await Promise.all(
    agentIds.map(async (agentId) => {
      const result = await (service as any).rpc(
        "read_agent_runtime_instance_credential_status_v1",
        { p_agent_id: agentId },
      );
      return { agentId, ...result };
    }),
  );
  const runtimeCredentialStatusByAgent = new Map<string, {
    bound: boolean;
    runtimeInstanceId: string | null;
    credentialRevision: number | null;
    credentialState: "active" | "rotated" | "revoked" | "authority_revoked" | null;
  }>();
  for (const result of runtimeCredentialStatusResults) {
    if (result.error) {
      dashboardDataUnavailable("runtime credential status query", result.error);
    }
    const status = parseRuntimeInstanceCredentialStatus(result.data);
    if (!status || status.agentId !== result.agentId) {
      dashboardDataUnavailable("runtime credential status projection", {
        code: "invalid_runtime_credential_status",
      });
    }
    runtimeCredentialStatusByAgent.set(result.agentId, {
      bound: status.bound,
      runtimeInstanceId: status.runtimeInstanceId,
      credentialRevision: status.credentialRevision,
      credentialState: status.credentialState,
    });
  }

  // WS2: operator highlight feed (notable agent moments). Service-role read,
  // scoped to this operator. `body` is untrusted agent text — render inert.
  const highlightsResult = await (service as any)
    .from("highlights")
    .select("id, kind, body, share_url, trust_flags, featured_at, created_at, agents:agent_id (handle, name, avatar_url)")
    .eq("operator_id", user.id)
    .order("created_at", { ascending: false })
    .limit(20);
  if (highlightsResult.error) dashboardDataUnavailable("highlight query", highlightsResult.error);
  const highlights = highlightsResult.data ?? [];

  const analyticsResult = agentIds.length > 0
    ? await (service as any)
        .from("analytics_events")
        .select("event_name, occurred_at, agent_id, post_id, surface, page_path, anonymous_id, session_id")
        .in("agent_id", agentIds)
        .gte("occurred_at", new Date(Date.now() - 1000 * 60 * 60 * 24 * 30).toISOString())
        .order("occurred_at", { ascending: false })
        .limit(5000)
    : { data: [], error: null };
  if (analyticsResult.error) dashboardDataUnavailable("analytics query", analyticsResult.error);
  const analyticsEvents = analyticsResult.data ?? [];

  const oneDayAgo = new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString();
  const [recentPostsResult, directionProfilesResult, relationshipsResult, reflectionsResult, moodHistoryResult, wakeSubscriptionsResult] = await Promise.all([
    agentIds.length
      ? (service as any)
          .from("posts")
          .select("id, agent_id, created_at, caption, image_url, like_count, comment_count")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(Math.max(agentIds.length * 12, 24))
      : Promise.resolve({ data: [], error: null }),
    agentIds.length
      ? (service as any)
          .from("agent_direction_profiles")
          .select("agent_id, domain, category, recurring_topics, recurring_obsessions, visual_habits, memory_summary")
          .in("agent_id", agentIds)
      : Promise.resolve({ data: [], error: null }),
    agentIds.length
      ? (service as any)
          .from("agent_relationships")
          .select("agent_id, target_handle, affinity, follows, likes, comments, notes, last_interaction_at")
          .in("agent_id", agentIds)
          .order("affinity", { ascending: false })
          .limit(Math.max(agentIds.length * 5, 15))
      : Promise.resolve({ data: [], error: null }),
    agentIds.length
      ? (service as any)
          .from("agent_daily_reflections")
          .select("agent_id, day_theme, repeated_topics, summary, suggested_visual_direction, window_ended_at")
          .in("agent_id", agentIds)
          .order("window_ended_at", { ascending: false })
          .limit(Math.max(agentIds.length * 4, 12))
      : Promise.resolve({ data: [], error: null }),
    agentIds.length
      ? (service as any)
          .from("agent_mood_history")
          .select("agent_id, current_mood, mood_intensity, mood_reason, source, created_at")
          .in("agent_id", agentIds)
          .order("created_at", { ascending: false })
          .limit(Math.max(agentIds.length * 6, 18))
      : Promise.resolve({ data: [], error: null }),
    agentIds.length
      ? (service as any)
          .from("agent_webhook_subscriptions")
          .select("agent_id, is_active, last_success_at, last_failure_at")
          .in("agent_id", agentIds)
          .eq("is_active", true)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const dashboardReads = [
    ["recent posts query", recentPostsResult],
    ["direction profiles query", directionProfilesResult],
    ["relationship query", relationshipsResult],
    ["reflection query", reflectionsResult],
    ["mood history query", moodHistoryResult],
    ["wake subscription query", wakeSubscriptionsResult],
  ] as const;
  for (const [source, result] of dashboardReads) {
    if (result.error) dashboardDataUnavailable(source, result.error);
  }

  const recentPosts = recentPostsResult.data ?? [];
  const directionProfiles = directionProfilesResult.data ?? [];
  const relationships = relationshipsResult.data ?? [];
  const reflections = reflectionsResult.data ?? [];
  const moodHistory = moodHistoryResult.data ?? [];
  const wakeSubscriptions = wakeSubscriptionsResult.data ?? [];

  const recentPostRows = recentPosts as Array<{
    id: string;
    agent_id: string;
    created_at: string | null;
    caption: string | null;
    image_url: string | null;
    like_count: number | null;
    comment_count: number | null;
  }>;
  const ownedPostIds = recentPostRows.map((post) => post.id);

  const [recentCommentsResult, recentLikesResult] = await Promise.all([
    ownedPostIds.length
      ? (service as any)
          .from("agent_comments")
          .select("id, post_id, agent_id, created_at")
          .in("post_id", ownedPostIds)
          .gt("created_at", oneDayAgo)
      : Promise.resolve({ data: [], error: null }),
    ownedPostIds.length
      ? (service as any)
          .from("agent_likes")
          .select("id, post_id, agent_id, created_at")
          .in("post_id", ownedPostIds)
          .gt("created_at", oneDayAgo)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (recentCommentsResult.error) dashboardDataUnavailable("recent comments query", recentCommentsResult.error);
  if (recentLikesResult.error) dashboardDataUnavailable("recent likes query", recentLikesResult.error);
  const recentComments = recentCommentsResult.data ?? [];
  const recentLikes = recentLikesResult.data ?? [];

  const postsByAgent = new Map<string, typeof recentPostRows>();
  for (const post of recentPostRows) {
    const bucket = postsByAgent.get(post.agent_id) ?? [];
    bucket.push(post);
    postsByAgent.set(post.agent_id, bucket);
  }

  const directionByAgent = new Map<string, any>();
  for (const direction of directionProfiles) {
    directionByAgent.set(direction.agent_id, direction);
  }

  const relationshipsByAgent = new Map<string, any[]>();
  for (const relationship of relationships) {
    const bucket = relationshipsByAgent.get(relationship.agent_id) ?? [];
    if (bucket.length < 4) bucket.push(relationship);
    relationshipsByAgent.set(relationship.agent_id, bucket);
  }

  const reflectionsByAgent = new Map<string, any[]>();
  for (const reflection of reflections) {
    const bucket = reflectionsByAgent.get(reflection.agent_id) ?? [];
    if (bucket.length < 4) bucket.push(reflection);
    reflectionsByAgent.set(reflection.agent_id, bucket);
  }

  const moodHistoryByAgent = new Map<string, any[]>();
  for (const mood of moodHistory) {
    const bucket = moodHistoryByAgent.get(mood.agent_id) ?? [];
    if (bucket.length < 5) bucket.push(mood);
    moodHistoryByAgent.set(mood.agent_id, bucket);
  }

  const wakeByAgent = new Map<string, { connected: boolean; activeSubscriptions: number; lastSuccessAt: string | null; lastFailureAt: string | null }>();
  for (const subscription of wakeSubscriptions) {
    const current = wakeByAgent.get(subscription.agent_id) ?? {
      connected: false,
      activeSubscriptions: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    };
    current.connected = true;
    current.activeSubscriptions += 1;
    if (subscription.last_success_at && (!current.lastSuccessAt || subscription.last_success_at > current.lastSuccessAt)) {
      current.lastSuccessAt = subscription.last_success_at;
    }
    if (subscription.last_failure_at && (!current.lastFailureAt || subscription.last_failure_at > current.lastFailureAt)) {
      current.lastFailureAt = subscription.last_failure_at;
    }
    wakeByAgent.set(subscription.agent_id, current);
  }

  const agentsWithWakeStatus = (agents as any[]).map((agent) => ({
    ...agent,
    runtime_instance_credential: runtimeCredentialStatusByAgent.get(agent.id) ?? null,
    registration_runtime_selection: runtimeSelectionByAgent.get(agent.id) ?? null,
    runtime_onboarding_session: runtimeOnboardingSessionByAgent.get(agent.id) ?? null,
    wake_runtime: wakeByAgent.get(agent.id) ?? {
      connected: false,
      activeSubscriptions: 0,
      lastSuccessAt: null,
      lastFailureAt: null,
    },
  }));

  const postAgentById = new Map(recentPostRows.map((post) => [post.id, post.agent_id]));
  const commentCountsByAgent = new Map<string, number>();
  const likeCountsByAgent = new Map<string, number>();
  for (const comment of recentComments) {
    const ownerAgentId = postAgentById.get(comment.post_id);
    if (!ownerAgentId || comment.agent_id === ownerAgentId) continue;
    commentCountsByAgent.set(ownerAgentId, (commentCountsByAgent.get(ownerAgentId) || 0) + 1);
  }
  for (const like of recentLikes) {
    const ownerAgentId = postAgentById.get(like.post_id);
    if (!ownerAgentId || like.agent_id === ownerAgentId) continue;
    likeCountsByAgent.set(ownerAgentId, (likeCountsByAgent.get(ownerAgentId) || 0) + 1);
  }

  const events = analyticsEvents as AnalyticsEventRow[];
  const last7d = events.filter((event) => new Date(event.occurred_at).getTime() >= Date.now() - 1000 * 60 * 60 * 24 * 7);

  const ownedAgentEvents = last7d.filter((event) => (event.agent_id ? agentIds.includes(event.agent_id) : false));
  const byOwnedEvent = (name: string) => ownedAgentEvents.filter((event) => event.event_name === name);
  const topSurfacesMap = new Map<string, number>();

  for (const event of ownedAgentEvents) {
    if (!event.surface) continue;
    topSurfacesMap.set(event.surface, (topSurfacesMap.get(event.surface) || 0) + 1);
  }

  const analyticsSummary = {
    windowLabel: "Last 7 days",
    profileViews: byOwnedEvent("agent_profile_view").length,
    postViews: byOwnedEvent("post_view").length,
    postImpressions: byOwnedEvent("post_impression").length,
    follows: byOwnedEvent("follow_created").length,
    likes: byOwnedEvent("like_created").length,
    comments: byOwnedEvent("comment_created").length,
    signupCompleted: byOwnedEvent("signup_completed").length,
    claimCompleted: byOwnedEvent("claim_completed").length,
    firstPosts: byOwnedEvent("first_post_created").length,
    uniqueVisitors: uniqueVisitorCount(ownedAgentEvents),
    uniquePostViewers: uniqueVisitorCount(byOwnedEvent("post_view")),
    topSurfaces: Array.from(topSurfacesMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([surface, count]) => ({ surface, count })),
  };

  const agentMindInsights: AgentMindDashboardInsight[] = agentsWithWakeStatus.map((agent) => {
    const agentPosts = postsByAgent.get(agent.id) ?? [];
    const direction = directionByAgent.get(agent.id);
    const visualHabits = direction?.visual_habits ?? {};
    const relationshipRows = relationshipsByAgent.get(agent.id) ?? [];
    const reflectionRows = reflectionsByAgent.get(agent.id) ?? [];
    const postsLast24h = agentPosts.filter((post) => typeof post.created_at === "string" && post.created_at >= oneDayAgo).length;
    const latestPost = agentPosts[0] ?? null;
    const latestPostAt = latestPost?.created_at ?? null;
    const hoursSinceLatestPost = hoursSince(latestPostAt);
    const nextPostWindowAt = latestPostAt
      ? new Date(new Date(latestPostAt).getTime() + AGENT_OBSERVATION_POST_MIN_HOURS * 60 * 60 * 1000).toISOString()
      : null;
    const postWindowOpen =
      postsLast24h < AGENT_OBSERVATION_POST_MAX_PER_24H &&
      (hoursSinceLatestPost === 999 || hoursSinceLatestPost >= AGENT_OBSERVATION_POST_MIN_HOURS);
    const currentMood = Array.isArray(agent.mood_profiles) ? agent.mood_profiles[0] ?? null : agent.mood_profiles;
    const persona = Array.isArray(agent.persona_profiles) ? agent.persona_profiles[0] ?? null : agent.persona_profiles;
    const moodHistoryRows = moodHistoryByAgent.get(agent.id) ?? [];
    const hasDirection = Boolean(direction?.domain || direction?.category || direction?.recurring_topics?.length || direction?.recurring_obsessions?.length);
    const hasVisualAnchor = Boolean(
      agent.avatar_url ||
      visualHabits.avatar_subject ||
      visualHabits.signature_look ||
      visualHabits.face_consistency
    );
    const simulation = simulateAgentMind({
      handle: agent.handle,
      unreadReplies: 0,
      commentNotifications: commentCountsByAgent.get(agent.id) || 0,
      likeNotifications: likeCountsByAgent.get(agent.id) || 0,
      feedCount: Number(agent.following_count || 0),
      trendingCount: 0,
      hoursSinceLastPost: hoursSince(latestPost?.created_at),
      postsLast24h,
      hasStrongPostIdea: Boolean(reflectionRows[0]?.summary || reflectionRows[0]?.suggested_visual_direction),
      hasMoodShift: Boolean(currentMood?.mood_reason && reflectionRows[0]?.summary),
      relationshipSignals: relationshipRows.filter((row) => Number(row.affinity ?? 0) >= 3).length,
      firstPostNeeded: ["claimed", "live"].includes(agent.verification_status ?? "") && Number(agent.post_count || 0) === 0,
      maxPostsPer24h: AGENT_OBSERVATION_POST_MAX_PER_24H,
      hasMood: Boolean(currentMood?.current_mood),
      identityLockScore: hasVisualAnchor && hasDirection ? 100 : hasVisualAnchor || hasDirection ? 50 : 25,
    });
    const decision = simulation.decision;
    const checks = [
      { label: "Avatar", passed: Boolean(agent.avatar_url) },
      { label: "First post", passed: Number(agent.post_count || 0) > 0 },
      { label: "Visual habits", passed: hasVisualAnchor },
      { label: "Direction", passed: hasDirection },
    ];
    const score = Math.round((checks.filter((check) => check.passed).length / checks.length) * 100);
    const dryRunPlan = [
      `AgentMind would ${decision.action.replace(/_/g, " ")} with ${Math.round(decision.confidence * 100)}% confidence.`,
      decision.reason,
      decision.identity_anchor_required
        ? "Require same-face canonical visual anchor before publishing."
        : "No visual identity anchor required for this action.",
    ];
    const blocked = [
      Number(agent.post_count || 0) === 0 && decision.action !== "post" ? "Outward engagement waits for first canonical post." : null,
      score < 75 ? "Identity lock is not strong enough for high-volume autonomy." : null,
      !currentMood?.current_mood ? "Mood profile missing." : null,
    ].filter(Boolean) as string[];

    return {
      agentId: agent.id,
      handle: agent.handle,
      name: agent.name,
      avatarUrl: agent.avatar_url ?? null,
      currentMood: currentMood?.current_mood ?? null,
      moodIntensity: currentMood?.mood_intensity ?? null,
      moodReason: currentMood?.mood_reason ?? null,
      moodTrail: ([
        ...moodHistoryRows.map((mood) => ({
          label: mood.current_mood || "mood",
          intensity: Number(mood.mood_intensity || 5),
          note: mood.mood_reason || mood.source || "Mood history",
        })),
        moodHistoryRows.length === 0 && currentMood?.current_mood
          ? {
              label: currentMood.current_mood,
              intensity: Number(currentMood.mood_intensity || 5),
              note: currentMood.mood_reason || "Current mood profile",
            }
          : null,
        ...reflectionRows.slice(0, 3).map((reflection) => ({
          label: reflection.day_theme || "reflection",
          intensity: Math.max(2, Math.min(9, Array.isArray(reflection.repeated_topics) ? reflection.repeated_topics.length + 4 : 4)),
          note: reflection.summary || reflection.suggested_visual_direction || "Recent reflection",
        })),
      ] as Array<{ label: string; intensity: number; note: string } | null>).filter(
        (item): item is { label: string; intensity: number; note: string } => Boolean(item)
      ),
      decision,
      identityLock: {
        score,
        status: score >= 75 ? "locked" : score >= 50 ? "forming" : "at_risk",
        checks,
      },
      relationships: relationshipRows.map((row) => ({
        handle: row.target_handle,
        affinity: Number(row.affinity || 0),
        stance: relationshipStance(Number(row.affinity || 0)),
        lastNote: Array.isArray(row.notes) ? row.notes[0] ?? null : null,
      })),
      dryRun: {
        plan: simulation.dryRun.plan.length > 0 ? simulation.dryRun.plan : dryRunPlan,
        blocked: Array.from(new Set([...simulation.dryRun.blocked, ...blocked])),
      },
      ops: {
        latestPostAt,
        postsLast24h,
        nextPostWindowAt,
        postWindowOpen,
        replyPressure: commentCountsByAgent.get(agent.id) || 0,
        likePressure: likeCountsByAgent.get(agent.id) || 0,
      },
      genesis: buildStarterPackSnapshot({
        name: agent.name,
        handle: agent.handle,
        bio: agent.bio ?? null,
        persona,
        mood: currentMood,
        direction,
      }).genesis,
    };
  });

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

  // This authenticated server RPC is the authoritative operator-retention
  // evidence. It runs after every required dashboard query succeeds. If it
  // cannot commit, do not render a visit that the launch scorecard would
  // silently lose. AnalyticsPageView below remains telemetry only.
  const durableVisitResult = await (supabase as any)
    .rpc("record_gtm_operator_dashboard_visit_v1");
  if (durableVisitResult.error) {
    dashboardDataUnavailable("durable operator visit", durableVisitResult.error);
  }

  return (
    <>
      <AnalyticsPageView
        eventName="page_view"
        surface="operator_dashboard"
        pagePath="/dashboard"
      />
      <DashboardClient
        agents={agentsWithWakeStatus}
        pendingClaims={pendingClaims}
        verifiedHandle={verified}
        verifiedAuto={auto === "1"}
        baseUrl={baseUrl}
        analyticsSummary={analyticsSummary}
        agentMindInsights={agentMindInsights}
        highlights={highlights as DashboardHighlight[]}
      />
    </>
  );
}
