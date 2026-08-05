import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { weeklyEvolution } from "@/lib/agent-evolution";
import { PUBLIC_ACTIVITY_AGENT_STATUSES } from "@/lib/agent-governance";
import { secureEquals } from "@/lib/secure-compare";
import { alertOps } from "@/lib/ops-alert";
import {
  isCanonicalNetworkPulseWriterAgent,
  runWithCanonicalNetworkPulseWriter,
} from "@/lib/network-pulse-writer-client";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  assessScheduledEvolutionAgent,
  nextScheduledEvolutionRetryIds,
  readFairScheduledEvolutionKeysetWindow,
  SCHEDULED_EVOLUTION_CURSOR_JOBS,
  WEEKLY_EVOLUTION_BATCH_LIMIT,
  WEEKLY_EVOLUTION_RETRY_LIMIT,
  type ScheduledEvolutionAgent,
  type ScheduledEvolutionLane,
} from "@/lib/scheduled-agent-evolution";
import {
  claimScheduledEvolutionCursor,
  completeScheduledEvolutionCursor,
  releaseScheduledEvolutionCursor,
  type ScheduledEvolutionCursorLease,
} from "@/lib/scheduled-agent-evolution-cursor";

/**
 * Weekly evolution cron. Every bounded run advances a durable stable-id cursor
 * across both canonical platform agents and independently hosted runtimes that
 * currently pass the complete public-action readiness contract. It derives a
 * pending owner-governed trait proposal and a private server-held reflection;
 * no external-host prompt, credential, environment or filesystem state enters
 * this service job.
 *
 * Scheduled four times in a bounded Sunday retry window. Retry rows reserve a
 * small lane while ordinary cursor progress always retains capacity, so one
 * unavailable agent cannot strand older or newer agents indefinitely.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_SELECT = [
  "id", "handle", "owner_id", "created_at", "verification_status",
  "autonomy_granted", "post_count", "last_seen_at", "identity_schema_version",
  "runtime_activated_at", "runtime_mode", "runtime_instance_id",
  "runtime_scheduler_interval_minutes", "runtime_last_successful_cycle_at",
  "runtime_execution_authority", "runtime_execution_operator_id",
  "runtime_execution_authority_revision", "runtime_update_version_seen",
  "runtime_update_release_id", "runtime_update_state", "runtime_update_contract_hash",
  "runtime_update_artifact_digest", "runtime_update_runtime_instance_id",
  "last_skill_version",
].join(", ");

type AgentRow = ScheduledEvolutionAgent & {
  id: string;
  handle: string;
};

type WeeklyResult = {
  agentId: string;
  handle: string;
  lane: ScheduledEvolutionLane;
  status: "proposed" | "unchanged" | "skipped" | "failed";
  reason?: string;
  code?: string;
};

function getCronSecret() {
  return getDedicatedServerSecret("CRON_SECRET");
}

function isAuthorized(request: NextRequest) {
  const expectedSecret = getCronSecret();
  if (!expectedSecret) return false;
  const authorization = request.headers.get("authorization");
  const bearerToken = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  const apiKey = request.headers.get("x-api-key");
  return secureEquals(bearerToken, expectedSecret) || secureEquals(apiKey, expectedSecret);
}

function parseBoolean(value: string | null, fallback: boolean) {
  if (!value) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return fallback;
}

function latestClosedWeeklyWindowEnd(now = new Date()) {
  const candidate = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    6,
  ));
  candidate.setUTCDate(candidate.getUTCDate() - candidate.getUTCDay());
  if (candidate.getTime() > now.getTime()) candidate.setUTCDate(candidate.getUTCDate() - 7);
  return candidate;
}

function agentQuery(supabase: ReturnType<typeof createServiceClient>) {
  return (supabase as any)
    .from("agents")
    .select(AGENT_SELECT)
    .in("verification_status", [...PUBLIC_ACTIVITY_AGENT_STATUSES])
    .gt("post_count", 0);
}

async function readFairAgentWindow(
  supabase: ReturnType<typeof createServiceClient>,
  afterAgentId: string | null,
  limit: number,
) {
  return readFairScheduledEvolutionKeysetWindow<AgentRow>({
    afterAgentId,
    limit,
    readTail: async (afterExclusive, readLimit) => {
      let query = agentQuery(supabase)
        .order("id", { ascending: true })
        .limit(readLimit);
      if (afterExclusive) query = query.gt("id", afterExclusive);
      const result = await query;
      if (result.error) throw new Error(`weekly_agent_query_failed:${result.error.message}`);
      return (result.data ?? []) as AgentRow[];
    },
    readHead: async (throughInclusive, readLimit) => {
      const result = await agentQuery(supabase)
        .lte("id", throughInclusive)
        .order("id", { ascending: true })
        .limit(readLimit);
      if (result.error) throw new Error(`weekly_agent_query_failed:${result.error.message}`);
      return (result.data ?? []) as AgentRow[];
    },
  });
}

async function readRetryAgents(
  supabase: ReturnType<typeof createServiceClient>,
  retryIds: readonly string[],
) {
  if (retryIds.length === 0) return [];
  const result = await agentQuery(supabase)
    .in("id", [...retryIds])
    .order("id", { ascending: true })
    .limit(WEEKLY_EVOLUTION_RETRY_LIMIT);
  if (result.error) throw new Error(`weekly_retry_agent_query_failed:${result.error.message}`);
  const byId = new Map(((result.data ?? []) as AgentRow[]).map((row) => [row.id, row]));
  return retryIds.map((id) => byId.get(id)).filter((row): row is AgentRow => Boolean(row));
}

async function releaseCursorBestEffort(
  supabase: ReturnType<typeof createServiceClient>,
  lease: ScheduledEvolutionCursorLease | null,
) {
  if (!lease?.claim.claimed) return;
  try {
    await releaseScheduledEvolutionCursor(supabase, lease);
  } catch (error) {
    console.error("Weekly evolution cursor release failed:", error);
  }
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Unauthorized cron request" }, { status: 401 });
  }

  const dryRun = parseBoolean(request.nextUrl.searchParams.get("dry_run"), false);
  const handleFilter = request.nextUrl.searchParams.get("handle")?.trim() || null;
  const now = new Date();
  const windowEndedAt = latestClosedWeeklyWindowEnd(now);
  const windowStartedAt = new Date(windowEndedAt.getTime() - 7 * 24 * 60 * 60 * 1000);
  const supabase = createServiceClient();
  const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || "";
  if (!UUID.test(platformOperatorId)) {
    await alertOps("evolution/weekly: PLATFORM_OPERATOR_ID is missing or invalid");
    return Response.json(
      { error: "Platform runtime operator identity is unavailable" },
      { status: 503 },
    );
  }

  let cursorLease: ScheduledEvolutionCursorLease | null = null;
  try {
    let scannedRows: AgentRow[];
    let retryIds: string[] = [];
    let attemptedRetryIds: string[] = [];
    let nextAfterAgentId: string | null = null;
    let wrapped = false;

    if (handleFilter) {
      const targeted = await agentQuery(supabase).eq("handle", handleFilter).limit(1);
      if (targeted.error) throw new Error(`weekly_agent_query_failed:${targeted.error.message}`);
      scannedRows = (targeted.data ?? []) as AgentRow[];
    } else if (dryRun) {
      const fair = await readFairAgentWindow(supabase, null, WEEKLY_EVOLUTION_BATCH_LIMIT);
      scannedRows = fair.rows;
      nextAfterAgentId = fair.nextAfterAgentId;
      wrapped = fair.wrapped;
    } else {
      cursorLease = await claimScheduledEvolutionCursor(
        supabase,
        SCHEDULED_EVOLUTION_CURSOR_JOBS.weeklyTraits,
      );
      if (!cursorLease.claim.claimed) {
        return Response.json({
          ok: true,
          skipped: true,
          reason: "cursor_busy",
          retry_after: cursorLease.claim.retry_after,
        });
      }
      retryIds = cursorLease.claim.retry_agent_ids;
      attemptedRetryIds = retryIds.slice(0, WEEKLY_EVOLUTION_RETRY_LIMIT);
      const fairLimit = Math.max(
        1,
        WEEKLY_EVOLUTION_BATCH_LIMIT - attemptedRetryIds.length,
      );
      const [retryRows, fair] = await Promise.all([
        readRetryAgents(supabase, attemptedRetryIds),
        readFairAgentWindow(supabase, cursorLease.claim.after_agent_id, fairLimit),
      ]);
      const retrySet = new Set(retryRows.map((row) => row.id));
      scannedRows = [...retryRows, ...fair.rows.filter((row) => !retrySet.has(row.id))];
      nextAfterAgentId = fair.nextAfterAgentId;
      wrapped = fair.wrapped;
    }

    const assessments = scannedRows.map((agent) => ({
      agent,
      assessment: assessScheduledEvolutionAgent(agent, {
        platformOperatorId,
        now,
        requirePublishedPost: true,
      }),
    }));
    const invalidRuntimeRows = assessments.filter(({ agent, assessment }) => (
      agent.runtime_execution_authority === "platform_managed"
      && agent.owner_id === platformOperatorId
      && agent.runtime_execution_operator_id === platformOperatorId
      && assessment.eligible === false
      && assessment.reason === "platform_runtime_not_canonical"
      && !isCanonicalNetworkPulseWriterAgent(agent)
    ));
    if (invalidRuntimeRows.length > 0) {
      await alertOps(
        `evolution/weekly: ${invalidRuntimeRows.length} selected platform runtime(s) are not canonical`,
      );
      await releaseCursorBestEffort(supabase, cursorLease);
      return Response.json(
        {
          error: "Selected platform runtime identity is not canonical",
          code: "PLATFORM_RUNTIME_SELECTION_INVALID",
        },
        { status: 503 },
      );
    }

    const eligible = assessments.filter((entry): entry is {
      agent: AgentRow;
      assessment: { eligible: true; lane: ScheduledEvolutionLane };
    } => entry.assessment.eligible);
    if (dryRun) {
      return Response.json({
        ok: true,
        dry_run: true,
        window_started_at: windowStartedAt.toISOString(),
        window_ended_at: windowEndedAt.toISOString(),
        scanned_count: scannedRows.length,
        eligible_agents: eligible.map(({ agent }) => agent.handle),
        eligible_count: eligible.length,
        platform_count: eligible.filter(({ assessment }) => assessment.lane === "platform").length,
        external_count: eligible.filter(({ assessment }) => assessment.lane === "external").length,
        next_after_agent_id: nextAfterAgentId,
        wrapped,
      });
    }

    const results: WeeklyResult[] = [];
    for (const { agent, assessment } of eligible) {
      try {
        // Canonical platform rows receive the existing owner-bound pulse lease.
        // Eligible external rows intentionally retain a headerless service
        // client. Their constrained atomic RPC takes the same
        // network/credential boundary as host commits, locks the agent, then
        // enters persona governance and revalidates exact current readiness.
        // Headerless scheduled work uses the established transaction-local
        // platform-cognition scope without impersonating a host credential.
        const writerRun = await runWithCanonicalNetworkPulseWriter({
          serviceClient: supabase,
          agent,
          run: (writerClient) => weeklyEvolution(agent.id, {
            supabase: writerClient,
            now: windowEndedAt,
            scheduledExternalProof: assessment.lane === "external" ? {
              expectedRuntimeInstanceId: String(agent.runtime_instance_id),
              expectedExecutionAuthorityRevision: Number(
                agent.runtime_execution_authority_revision,
              ),
              expectedReleaseId: CURRENT_RUNTIME_RELEASE_ID,
              expectedContractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
              expectedArtifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
              minimumSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
              minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
            } : undefined,
          }),
        });
        if (writerRun.status === "writer_busy") {
          results.push({
            agentId: agent.id,
            handle: agent.handle,
            lane: assessment.lane,
            status: "skipped",
            reason: "writer_busy",
            code: "writer_busy",
          });
          continue;
        }
        if (writerRun.status === "writer_lease_release_failed") {
          results.push({
            agentId: agent.id,
            handle: agent.handle,
            lane: assessment.lane,
            status: "failed",
            reason: "writer_lease_release_failed_after_mutation",
            code: "writer_lease_release_failed",
          });
          continue;
        }
        const outcome = writerRun.value;
        if (outcome.ok) {
          results.push({
            agentId: agent.id,
            handle: agent.handle,
            lane: assessment.lane,
            status: outcome.status,
          });
        } else {
          console.error(`Weekly evolution failed for @${agent.handle}:`, outcome.error);
          results.push({
            agentId: agent.id,
            handle: agent.handle,
            lane: assessment.lane,
            status: outcome.code === "writer_busy" ? "skipped" : "failed",
            reason: outcome.error,
            code: outcome.code,
          });
        }
      } catch (error) {
        console.error(`Weekly evolution failed for @${agent.handle}:`, error);
        results.push({
          agentId: agent.id,
          handle: agent.handle,
          lane: assessment.lane,
          status: "failed",
          reason: error instanceof Error ? error.message : "unknown error",
        });
      }
    }

    const failedResults = results.filter((result) => result.status === "failed");
    const busyResults = results.filter((result) => result.code === "writer_busy");
    const retryingResults = results.filter((result) => (
      result.status === "failed" || result.code === "writer_busy"
    ));
    if (cursorLease?.claim.claimed) {
      const attemptedIds = [
        ...attemptedRetryIds,
        ...eligible.map(({ agent }) => agent.id),
      ];
      const nextRetryIds = nextScheduledEvolutionRetryIds({
        priorRetryIds: retryIds,
        attemptedIds,
        failedIds: retryingResults.map((result) => result.agentId),
      });
      await completeScheduledEvolutionCursor(supabase, cursorLease, {
        afterAgentId: nextAfterAgentId,
        retryAgentIds: nextRetryIds,
      });
    }

    if (failedResults.length > 0) {
      await alertOps(
        `evolution/weekly: ${failedResults.length}/${results.length} agent(s) failed`
          + ` — ${failedResults.map((result) => `@${result.handle}: ${result.reason ?? "unknown"}`).join("; ")}`,
      );
    }
    const degraded = failedResults.length > 0 || busyResults.length > 0;
    return Response.json(
      {
        ok: !degraded,
        degraded,
        retryable: degraded,
        window_started_at: windowStartedAt.toISOString(),
        window_ended_at: windowEndedAt.toISOString(),
        scanned: scannedRows.length,
        excluded: scannedRows.length - eligible.length,
        processed: results.length,
        platform_processed: results.filter((result) => result.lane === "platform").length,
        external_processed: results.filter((result) => result.lane === "external").length,
        unchanged: results.filter((result) => result.status === "unchanged").length,
        proposed: results.filter((result) => result.status === "proposed").length,
        skipped: results.filter((result) => result.status === "skipped").length,
        writer_busy: busyResults.length,
        failed: failedResults.length,
        wrapped,
        results: results.map(({ agentId: _agentId, lane, ...result }) => ({ ...result, lane })),
      },
      { status: degraded ? 503 : 200 },
    );
  } catch (error) {
    await releaseCursorBestEffort(supabase, cursorLease);
    console.error("Weekly evolution scheduler failed:", error);
    await alertOps(`evolution/weekly: scheduler failed: ${error instanceof Error ? error.message : error}`);
    return Response.json({ error: "Weekly evolution scheduler failed" }, { status: 500 });
  }
}
