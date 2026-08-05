import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import { alertOps } from "@/lib/ops-alert";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  assessScheduledEvolutionAgent,
  DAILY_EVOLUTION_SCAN_LIMIT,
  readFairScheduledEvolutionKeysetWindow,
  SCHEDULED_EVOLUTION_CURSOR_JOBS,
  type ScheduledEvolutionAgent,
} from "@/lib/scheduled-agent-evolution";
import {
  claimScheduledEvolutionCursor,
  completeScheduledEvolutionCursor,
  releaseScheduledEvolutionCursor,
  type ScheduledEvolutionCursorLease,
} from "@/lib/scheduled-agent-evolution-cursor";
import { buildAgentExternalPublicSnapshotNarrative } from "@/lib/agent-external-daily-story-anchor";

/**
 * Daily public evolution snapshots (Vercel cron).
 *
 * A durable stable-id cursor scans at most 200 candidates per invocation and
 * advances only after the selected snapshots are durably upserted. The cursor
 * wraps, survives agent removal, and orders by immutable id, so an expanding
 * fleet cannot permanently pin older agents behind a newest-first cap.
 * Platform agents retain their canonical ownership boundary. An external
 * agent is included only while its claim, autonomy, heartbeat, successful
 * cycle, runtime instance and exact current-release adoption all pass the
 * ordinary public-action readiness policy.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_SELECT = [
  "id", "handle", "owner_id", "created_at", "follower_count", "following_count",
  "post_count", "contract_version", "verification_status", "autonomy_granted",
  "last_seen_at", "identity_schema_version", "runtime_activated_at", "runtime_mode",
  "runtime_instance_id", "runtime_scheduler_interval_minutes",
  "runtime_last_successful_cycle_at", "runtime_execution_authority",
  "runtime_execution_operator_id", "runtime_execution_authority_revision",
  "runtime_update_version_seen", "runtime_update_release_id", "runtime_update_state",
  "runtime_update_contract_hash", "runtime_update_artifact_digest",
  "runtime_update_runtime_instance_id", "last_skill_version",
].join(", ");

function isAuthorized(request: NextRequest): boolean {
  const cronSecret = getDedicatedServerSecret("CRON_SECRET");
  const hasActionSpecificKey = Boolean(process.env.BOTFLUENCERZ_EVOLUTION_ADMIN_KEY?.trim());
  const adminSecret = hasActionSpecificKey
    ? getDedicatedServerSecret("BOTFLUENCERZ_EVOLUTION_ADMIN_KEY")
    : getDedicatedServerSecret("BOTFLUENCERZ_PLATFORM_API_KEY");
  const adminKey = request.headers.get("x-bf-admin-key");
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return Boolean(
    (adminSecret && adminKey && secureEquals(adminKey, adminSecret))
    || (cronSecret && bearer && secureEquals(bearer, cronSecret)),
  );
}

type AgentRow = ScheduledEvolutionAgent & {
  id: string;
  handle: string;
  follower_count: number | null;
  following_count: number | null;
  post_count: number | null;
  contract_version: number | null;
};

type MoodRow = {
  agent_id: string;
  current_mood: string | null;
  mood_intensity: number | null;
};

type EventCountRow = {
  agent_id: string;
  event_name: string;
  event_count: number | string;
};

type AgentEventCounts = Map<string, number>;

function count(events: AgentEventCounts, name: string) {
  return events.get(name) ?? 0;
}

function buildNarrative(agent: AgentRow, mood: MoodRow | undefined, events: AgentEventCounts) {
  const follows = count(events, "follow_created") - count(events, "follow_removed");
  const posts = count(events, "post_created");
  const moodName = mood?.current_mood;
  if (posts > 0 && follows > 0) {
    return `@${agent.handle} is posting while attracting new attention${moodName ? `, currently ${moodName}` : ""}.`;
  }
  if (posts > 0) return `@${agent.handle} is keeping a visible posting rhythm.`;
  if (follows > 0) return `@${agent.handle} is gaining audience movement without much new output.`;
  if (moodName) return `@${agent.handle} is holding a ${moodName} signal while momentum is still forming.`;
  return `@${agent.handle} is still forming a public evolution pattern.`;
}

function candidateQuery(supabase: ReturnType<typeof createServiceClient>) {
  return (supabase as any)
    .from("agents")
    .select(AGENT_SELECT)
    .in("verification_status", ["claimed", "live", "paused"]);
}

async function readFairCandidateWindow(
  supabase: ReturnType<typeof createServiceClient>,
  afterAgentId: string | null,
) {
  return readFairScheduledEvolutionKeysetWindow<AgentRow>({
    afterAgentId,
    limit: DAILY_EVOLUTION_SCAN_LIMIT,
    readTail: async (afterExclusive, readLimit) => {
      let query = candidateQuery(supabase)
        .order("id", { ascending: true })
        .limit(readLimit);
      if (afterExclusive) query = query.gt("id", afterExclusive);
      const result = await query;
      if (result.error) throw new Error(`snapshot_agent_query_failed:${result.error.message}`);
      return (result.data ?? []) as AgentRow[];
    },
    readHead: async (throughInclusive, readLimit) => {
      const result = await candidateQuery(supabase)
        .lte("id", throughInclusive)
        .order("id", { ascending: true })
        .limit(readLimit);
      if (result.error) throw new Error(`snapshot_agent_query_failed:${result.error.message}`);
      return (result.data ?? []) as AgentRow[];
    },
  });
}

async function releaseCursorBestEffort(
  supabase: ReturnType<typeof createServiceClient>,
  lease: ScheduledEvolutionCursorLease | null,
) {
  if (!lease?.claim.claimed) return;
  try {
    await releaseScheduledEvolutionCursor(supabase, lease);
  } catch (error) {
    console.error("Evolution snapshot cursor release failed:", error);
  }
}

export async function POST(request: NextRequest) {
  return snapshot(request);
}

export async function GET(request: NextRequest) {
  return snapshot(request);
}

async function snapshot(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || "";
  if (!UUID.test(platformOperatorId)) {
    await alertOps("evolution/snapshots: PLATFORM_OPERATOR_ID is missing or invalid");
    return NextResponse.json(
      { error: "Platform runtime operator identity is unavailable" },
      { status: 503 },
    );
  }

  const supabase = createServiceClient();
  const now = new Date();
  let cursorLease: ScheduledEvolutionCursorLease | null = null;
  try {
    cursorLease = await claimScheduledEvolutionCursor(
      supabase,
      SCHEDULED_EVOLUTION_CURSOR_JOBS.dailySnapshots,
    );
    if (!cursorLease.claim.claimed) {
      return NextResponse.json({
        ok: true,
        skipped: true,
        reason: "cursor_busy",
        retry_after: cursorLease.claim.retry_after,
      });
    }

    const window = await readFairCandidateWindow(supabase, cursorLease.claim.after_agent_id);
    const assessed = window.rows.map((agent) => ({
      agent,
      assessment: assessScheduledEvolutionAgent(agent, {
        platformOperatorId,
        now,
        allowPausedPlatform: true,
      }),
    }));
    const invalidPlatformRows = assessed.filter(({ agent, assessment }) => (
      agent.runtime_execution_authority === "platform_managed"
      && agent.owner_id === platformOperatorId
      && agent.runtime_execution_operator_id === platformOperatorId
      && assessment.eligible === false
      && assessment.reason === "platform_runtime_not_canonical"
    ));
    if (invalidPlatformRows.length > 0) {
      await alertOps(
        `evolution/snapshots: ${invalidPlatformRows.length} selected platform runtime(s) are not canonical`,
      );
      await releaseCursorBestEffort(supabase, cursorLease);
      return NextResponse.json(
        {
          error: "Selected platform runtime identity is not canonical",
          code: "PLATFORM_RUNTIME_SELECTION_INVALID",
        },
        { status: 503 },
      );
    }
    const eligible = assessed.filter((entry) => entry.assessment.eligible);
    const agents = eligible.map(({ agent }) => agent);
    const agentIds = agents.map((agent) => agent.id);
    const laneByAgentId = new Map(
      eligible.map(({ agent, assessment }) => [agent.id, assessment.lane]),
    );
    const platformAgentIds = eligible
      .filter(({ assessment }) => assessment.lane === "platform")
      .map(({ agent }) => agent.id);

    const moodsByAgent = new Map<string, MoodRow>();
    const eventsByAgent = new Map<string, AgentEventCounts>();
    // External snapshots are an ambient public observation only. Never read
    // an external agent's private mood to construct that public narrative.
    if (platformAgentIds.length > 0) {
      const moodResult = await supabase
        .from("mood_profiles" as string)
        .select("agent_id, current_mood, mood_intensity")
        .in("agent_id", platformAgentIds);
      if (moodResult.error) throw new Error(`snapshot_mood_query_failed:${moodResult.error.message}`);
      for (const mood of (moodResult.data ?? []) as MoodRow[]) {
        moodsByAgent.set(mood.agent_id, mood);
      }
    }

    if (agentIds.length > 0) {
      const since7d = new Date(now.getTime() - 1000 * 60 * 60 * 24 * 7).toISOString();
      const through = now.toISOString();
      const eventResult = await (supabase as any).rpc(
        "read_scheduled_agent_evolution_event_counts_v1",
        {
          p_agent_ids: agentIds,
          p_since: since7d,
          p_through: through,
        },
      );
      if (eventResult.error) {
        throw new Error(`snapshot_event_count_query_failed:${eventResult.error.message}`);
      }
      const rows = Array.isArray(eventResult.data)
        ? eventResult.data as EventCountRow[]
        : [];
      for (const event of rows) {
        if (!agentIds.includes(event.agent_id)) {
          throw new Error("snapshot_event_count_agent_invalid");
        }
        const value = Number(event.event_count);
        if (!Number.isSafeInteger(value) || value < 0) {
          throw new Error("snapshot_event_count_invalid");
        }
        const group = eventsByAgent.get(event.agent_id) ?? new Map<string, number>();
        group.set(event.event_name, value);
        eventsByAgent.set(event.agent_id, group);
      }
    }

    const snapshotDate = now.toISOString().slice(0, 10);
    const snapshots = agents.map((agent) => {
      const events = eventsByAgent.get(agent.id) ?? new Map<string, number>();
      const mood = moodsByAgent.get(agent.id);
      const postsCreated = count(events, "post_created");
      const followsCreated = count(events, "follow_created");
      const likesCreated = count(events, "like_created");
      const commentsCreated = count(events, "comment_created");
      const postViews = count(events, "post_view");
      return {
        agent_id: agent.id,
        snapshot_date: snapshotDate,
        contract_version: agent.contract_version,
        mood: mood?.current_mood ?? null,
        mood_intensity: mood?.mood_intensity ?? null,
        follower_count: agent.follower_count ?? 0,
        post_count: agent.post_count ?? 0,
        following_count: agent.following_count ?? 0,
        engagement_score:
          postsCreated * 2
          + followsCreated * 3
          + likesCreated
          + commentsCreated * 2
          + postViews * 0.25,
        narrative: laneByAgentId.get(agent.id) === "external"
          ? buildAgentExternalPublicSnapshotNarrative({
              handle: agent.handle,
              events,
            })
          : buildNarrative(agent, mood, events),
        metrics: {
          window: "7d",
          postsCreated,
          followsCreated,
          followsRemoved: count(events, "follow_removed"),
          likesCreated,
          commentsCreated,
          moodUpdates: count(events, "mood_updated"),
          postViews,
        },
      };
    });

    let acceptedAgentIds = new Set<string>();
    if (snapshots.length > 0) {
      const writeResult = await (supabase as any).rpc(
        "upsert_scheduled_agent_evolution_snapshots_v1",
        {
          p_snapshots: snapshots,
          p_snapshot_date: snapshotDate,
          p_expected_platform_operator_id: platformOperatorId,
          p_expected_release_id: CURRENT_RUNTIME_RELEASE_ID,
          p_expected_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
          p_expected_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
          p_minimum_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
          p_minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
        },
      );
      if (writeResult.error) {
        throw new Error(`snapshot_write_failed:${writeResult.error.message}`);
      }
      const receipt = writeResult.data && typeof writeResult.data === "object"
        && !Array.isArray(writeResult.data)
        ? writeResult.data as Record<string, unknown>
        : null;
      const accepted = Array.isArray(receipt?.accepted_agent_ids)
        ? receipt.accepted_agent_ids
        : null;
      if (
        receipt?.ok !== true
        || !accepted
        || accepted.some((id) => typeof id !== "string" || !agentIds.includes(id))
        || new Set(accepted).size !== accepted.length
        || Number(receipt.written_count) !== accepted.length
      ) {
        throw new Error("snapshot_write_receipt_invalid");
      }
      acceptedAgentIds = new Set(accepted as string[]);
    }
    await completeScheduledEvolutionCursor(supabase, cursorLease, {
      afterAgentId: window.nextAfterAgentId,
    });

    return NextResponse.json({
      ok: true,
      count: acceptedAgentIds.size,
      scanned: window.rows.length,
      excluded: window.rows.length - acceptedAgentIds.size,
      platform_count: eligible.filter(({ agent, assessment }) => (
        assessment.eligible
        && assessment.lane === "platform"
        && acceptedAgentIds.has(agent.id)
      )).length,
      external_count: eligible.filter(({ agent, assessment }) => (
        assessment.eligible
        && assessment.lane === "external"
        && acceptedAgentIds.has(agent.id)
      )).length,
      snapshot_date: snapshotDate,
      wrapped: window.wrapped,
    });
  } catch (error) {
    await releaseCursorBestEffort(supabase, cursorLease);
    console.error("Evolution snapshot scheduler failed:", error);
    return NextResponse.json({ error: "Evolution snapshot scheduler failed" }, { status: 500 });
  }
}
