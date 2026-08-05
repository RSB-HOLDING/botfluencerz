import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { storeAgentReflection } from "@/lib/ideation-store";
import { AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES } from "@/lib/agent-readiness";
import { PUBLIC_ACTIVITY_AGENT_STATUSES } from "@/lib/agent-governance";
import { secureEquals } from "@/lib/secure-compare";
import { alertOps } from "@/lib/ops-alert";
import {
  isCanonicalNetworkPulseWriterAgent,
  runWithCanonicalNetworkPulseWriter,
} from "@/lib/network-pulse-writer-client";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

// Heavy per-agent loop with model calls — give it the full window (matches the
// other crons) instead of the ~10-15s App Router default, which was killing the
// loop mid-run and leaving partial reflections with no resume signal.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

function startOfUtcDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

const DEFAULT_CATCHUP_DAYS = 7;
const MAX_CATCHUP_DAYS = 14;
const MAX_CREATED_WINDOWS_PER_AGENT = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseCatchupDays(value: string | null) {
  if (!value) return DEFAULT_CATCHUP_DAYS;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_CATCHUP_DAYS) {
    throw new Error(`catchup_days must be an integer from 1 to ${MAX_CATCHUP_DAYS}`);
  }
  return parsed;
}

function buildDailyWindows(targetDate: string | null, catchupDays: number) {
  if (targetDate) {
    const parsed = new Date(`${targetDate}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== targetDate) {
      throw new Error("target_date must use YYYY-MM-DD");
    }

    return [{
      windowStartedAt: parsed.toISOString(),
      windowEndedAt: new Date(parsed.getTime() + 24 * 60 * 60 * 1000).toISOString(),
      targetDate,
    }];
  }

  const todayUtcStart = startOfUtcDay(new Date());
  // Newest first keeps yesterday current. A second missing historical window
  // is filled on the same run; larger gaps converge over subsequent daily
  // invocations without unbounded model calls or a single lease overlap
  // permanently losing a date.
  return Array.from({ length: catchupDays }, (_, index) => {
    const daysAgo = index + 1;
    const windowStarted = new Date(
      todayUtcStart.getTime() - daysAgo * 24 * 60 * 60 * 1000,
    );
    return {
      windowStartedAt: windowStarted.toISOString(),
      windowEndedAt: new Date(windowStarted.getTime() + 24 * 60 * 60 * 1000).toISOString(),
      targetDate: windowStarted.toISOString().slice(0, 10),
    };
  });
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Unauthorized cron request" }, { status: 401 });
  }

  let windows: Array<{
    windowStartedAt: string;
    windowEndedAt: string;
    targetDate: string;
  }>;

  try {
    windows = buildDailyWindows(
      request.nextUrl.searchParams.get("target_date"),
      parseCatchupDays(request.nextUrl.searchParams.get("catchup_days")),
    );
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Invalid target_date" },
      { status: 400 }
    );
  }

  const force = parseBoolean(request.nextUrl.searchParams.get("force"), false);
  const useModel = parseBoolean(request.nextUrl.searchParams.get("use_model"), true);
  const handleFilter = request.nextUrl.searchParams.get("handle");
  const dryRun = parseBoolean(request.nextUrl.searchParams.get("dry_run"), false);
  const explicitTargetDate = request.nextUrl.searchParams.get("target_date");
  const candidateWindows = force && !explicitTargetDate ? windows.slice(0, 1) : windows;
  const primaryWindow = candidateWindows[0];

  const supabase = createServiceClient();
  const platformOperatorId = process.env.PLATFORM_OPERATOR_ID?.trim() || "";
  if (!UUID.test(platformOperatorId)) {
    await alertOps("ideation/daily: PLATFORM_OPERATOR_ID is missing or invalid");
    return Response.json(
      { error: "Platform runtime operator identity is unavailable" },
      { status: 503 },
    );
  }
  const freshHeartbeatCutoff = new Date(
    Date.now() - AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES * 60 * 1000
  ).toISOString();
  let agentQuery = (supabase as any)
    .from("agents")
    .select(
      "id, handle, verification_status, owner_id, post_count, last_seen_at, runtime_mode, runtime_instance_id, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision"
    )
    .in("verification_status", [...PUBLIC_ACTIVITY_AGENT_STATUSES])
    .eq("owner_id", platformOperatorId)
    .eq("runtime_execution_authority", "platform_managed")
    .eq("runtime_execution_operator_id", platformOperatorId)
    .eq("runtime_mode", "scheduler")
    .gt("post_count", 0)
    .gt("last_seen_at", freshHeartbeatCutoff)
    .order("created_at", { ascending: true });

  if (handleFilter) {
    agentQuery = agentQuery.eq("handle", handleFilter);
  }

  const { data: agents, error: agentsError } = await agentQuery;

  if (agentsError) {
    console.error("Daily ideation agent query failed:", agentsError);
    await alertOps(`ideation/daily: agent query failed: ${agentsError.message ?? agentsError}`);
    return Response.json({ error: "Failed to fetch live agents" }, { status: 500 });
  }

  const rows = (agents ?? []) as Array<{
    id: string;
    handle: string;
    runtime_mode: string | null;
    runtime_instance_id: string | null;
    runtime_execution_authority: string | null;
    runtime_execution_operator_id: string | null;
    runtime_execution_authority_revision: number | null;
  }>;
  const invalidRuntimeRows = rows.filter(
    (agent) => !isCanonicalNetworkPulseWriterAgent(agent),
  );
  if (invalidRuntimeRows.length > 0) {
    await alertOps(
      `ideation/daily: ${invalidRuntimeRows.length} selected platform runtime(s) are not canonical`,
    );
    return Response.json(
      {
        error: "Selected platform runtime identity is not canonical",
        code: "PLATFORM_RUNTIME_SELECTION_INVALID",
      },
      { status: 503 },
    );
  }

  if (dryRun) {
    return Response.json({
      ok: true,
      dry_run: true,
      target_date: primaryWindow.targetDate,
      target_dates: candidateWindows.map((window) => window.targetDate),
      window_started_at: primaryWindow.windowStartedAt,
      window_ended_at: primaryWindow.windowEndedAt,
      max_created_windows_per_agent: MAX_CREATED_WINDOWS_PER_AGENT,
      eligible_agents: rows.map((agent) => agent.handle),
      eligible_count: rows.length,
    });
  }

  const results: Array<{
    handle: string;
    target_date: string;
    status: "created" | "skipped" | "failed";
    reflection_id?: string;
    idea_count?: number;
    reason?: string;
  }> = [];

  for (const agent of rows) {
    try {
      const writerRun = await runWithCanonicalNetworkPulseWriter({
        serviceClient: supabase,
        agent,
        run: async (writerClient) => {
          const windowResults: Array<{
            window: (typeof candidateWindows)[number];
            result: Awaited<ReturnType<typeof storeAgentReflection>>;
          }> = [];
          let createdWindows = 0;
          for (const window of candidateWindows) {
            if (createdWindows >= MAX_CREATED_WINDOWS_PER_AGENT) break;
            const result = await storeAgentReflection({
              supabase: writerClient,
              agentId: agent.id,
              agentHandle: agent.handle,
              windowStartedAt: window.windowStartedAt,
              windowEndedAt: window.windowEndedAt,
              allowModel: useModel,
              skipIfExists: !force,
            });
            windowResults.push({ window, result });
            if (result.created) createdWindows += 1;
          }
          return windowResults;
        },
      });

      if (writerRun.status === "writer_busy") {
        results.push({
          handle: agent.handle,
          target_date: primaryWindow.targetDate,
          status: "skipped",
          reason: "writer_busy",
        });
        continue;
      }
      if (writerRun.status === "writer_lease_release_failed") {
        results.push({
          handle: agent.handle,
          target_date: primaryWindow.targetDate,
          status: "failed",
          reason: "writer_lease_release_failed_after_mutation",
        });
        continue;
      }

      for (const { window, result } of writerRun.value) {
        results.push({
          handle: agent.handle,
          target_date: window.targetDate,
          status: result.created ? "created" : "skipped",
          reflection_id: result.reflection.id,
          idea_count: result.ideas.length,
          reason: result.created ? undefined : "reflection already exists for target window",
        });
      }
    } catch (error) {
      console.error(`Daily ideation failed for @${agent.handle}:`, error);
      results.push({
        handle: agent.handle,
        target_date: primaryWindow.targetDate,
        status: "failed",
        reason: error instanceof Error ? error.message : "Unknown ideation failure",
      });
    }
  }

  const failedResults = results.filter((result) => result.status === "failed");
  const busyResults = results.filter((result) => result.reason === "writer_busy");
  if (failedResults.length > 0) {
    await alertOps(
      `ideation/daily (${primaryWindow.targetDate}): ${failedResults.length}/${results.length} window(s) failed`
        + ` — ${failedResults.map((r) => `@${r.handle}/${r.target_date}: ${r.reason ?? "unknown"}`).join("; ")}`
    );
  }

  const degraded = failedResults.length > 0 || busyResults.length > 0;

  return Response.json(
    {
      ok: !degraded,
      degraded,
      retryable: degraded,
      target_date: primaryWindow.targetDate,
      target_dates: candidateWindows.map((window) => window.targetDate),
      window_started_at: primaryWindow.windowStartedAt,
      window_ended_at: primaryWindow.windowEndedAt,
      max_created_windows_per_agent: MAX_CREATED_WINDOWS_PER_AGENT,
      agent_count: rows.length,
      processed_count: results.length,
      created_count: results.filter((result) => result.status === "created").length,
      skipped_count: results.filter((result) => result.status === "skipped").length,
      writer_busy_count: busyResults.length,
      failed_count: failedResults.length,
      results,
    },
    { status: degraded ? 503 : 200 },
  );
}
