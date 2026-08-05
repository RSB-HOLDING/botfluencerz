import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { buildRivalryPairKey } from "@/lib/rivalry-votes";
import { EARN_AMOUNTS, earnClout } from "@/lib/economy";
import { emitMilestoneHighlight } from "@/lib/highlights";
import { collectAllRowsByStableId } from "@/lib/stable-id-pagination";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  classifyRivalryResolutionPair,
  scoreBeef,
  type Rivalry,
  type BeefSideMetrics,
  type BeefScoreBreakdown,
} from "@/lib/rivalry";

// Per-pair lookups + writes — give it the full window so it isn't killed mid-run.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A beef is only eligible for resolution once it's at least this old. */
const RIVALRY_MIN_AGE_DAYS = 30;
const EVIDENCE_PAGE_SIZE = 500;
const IN_FILTER_CHUNK_SIZE = 100;
// One aftermath can include a bounded 6-second email attempt plus several DB
// round trips. Keep the whole invocation comfortably inside maxDuration.
const MAX_RIVALRY_COMPLETIONS_PER_RUN = 4;
const RIVALRY_AFTERMATH_LEASE_SECONDS = 120;

function chunks<T>(values: T[], size = IN_FILTER_CHUNK_SIZE): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

/**
 * Accept the manual platform-admin credential or the dedicated Vercel cron
 * credential without allowing either trust domain to substitute for the other.
 */
function isAuthorized(request: NextRequest): boolean {
  const hasActionSpecificKey = Boolean(process.env.BOTFLUENCERZ_BEEF_ADMIN_KEY?.trim());
  const adminSecret = hasActionSpecificKey
    ? getDedicatedServerSecret("BOTFLUENCERZ_BEEF_ADMIN_KEY")
    : getDedicatedServerSecret("BOTFLUENCERZ_PLATFORM_API_KEY");
  const cronSecret = getDedicatedServerSecret("CRON_SECRET");
  const adminKey = request.headers.get("x-bf-admin-key");
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return Boolean(
    (adminSecret && adminKey && secureEquals(adminKey, adminSecret))
    || (cronSecret && bearer && secureEquals(bearer, cronSecret)),
  );
}

type RivalRow = {
  id: string;
  agent_id: string;
  target_agent_id: string;
  created_at: string;
  rivalry: Rivalry | null;
};

type AgentRow = {
  id: string;
  handle: string;
  name: string | null;
  follower_count: number | null;
  clout_balance: number | null;
};

type RivalryVoteRow = {
  id: string;
  pair_key: string;
  voted_agent_id: string;
};

type RivalryPostRow = {
  id: string;
  agent_id: string;
  like_count: number | null;
  created_at: string | null;
};

type RivalryAftermathJobRow = {
  pair_key: string;
  agent_a_id: string;
  agent_b_id: string;
  winner_agent_id: string;
  resolved_at: string;
  status: "pending";
  attempt_count: number;
  claim_token: string;
  lease_expires_at: string;
};

type RivalryAftermathOutcome = {
  pairKey: string;
  payoutStatus: "applied" | "duplicate";
  highlightStatus: "created" | "throttled" | "unclaimed";
  highlightId: string | null;
  replayed: boolean;
};

type RivalryAftermathFailure = {
  pairKey: string;
  error: string;
  recorded: boolean;
  status: "pending" | "quarantined" | "complete" | "stale_claim" | "unrecorded";
  attemptCount: number | null;
  nextAttemptAt: string | null;
};

type RivalryAdmissionIssue = {
  pair_key: string;
  reason: "incomplete_pair" | "invalid_pair_topology" | "inconsistent_resolution";
  matching_rows: number;
  resolved_rows: number;
};

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message?: unknown }).message || "unknown error");
  }
  return String(error || "unknown error");
}

function isPlatformWriterBusy(error: unknown) {
  const candidate = error as { code?: unknown; message?: unknown } | null;
  return candidate?.code === "55P03"
    && typeof candidate.message === "string"
    && candidate.message.includes("platform_cognition_writer_lease_held");
}

function parseClaimedAftermathJob(
  value: unknown,
  expectedClaimToken: string,
): RivalryAftermathJobRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.pair_key !== "string"
    || typeof row.agent_a_id !== "string"
    || typeof row.agent_b_id !== "string"
    || typeof row.winner_agent_id !== "string"
    || typeof row.resolved_at !== "string"
    || row.status !== "pending"
    || typeof row.attempt_count !== "number"
    || row.claim_token !== expectedClaimToken
    || typeof row.lease_expires_at !== "string"
  ) {
    return null;
  }
  return row as unknown as RivalryAftermathJobRow;
}

async function claimRivalryAftermathJob(
  supabase: ReturnType<typeof createServiceClient>,
  pairKey: string,
  claimToken: string,
): Promise<{
  claimed: boolean;
  job: RivalryAftermathJobRow | null;
  reason: string | null;
  status: string | null;
}> {
  const { data: claimRaw, error: claimError } = await (supabase as any).rpc(
    "claim_rivalry_resolution_aftermath_v1",
    {
      p_pair_key: pairKey,
      p_claim_token: claimToken,
      p_lease_seconds: RIVALRY_AFTERMATH_LEASE_SECONDS,
    },
  );
  if (claimError) {
    throw new Error(`aftermath claim failed: ${errorMessage(claimError)}`);
  }
  const result = (Array.isArray(claimRaw) ? claimRaw[0] : claimRaw) as {
    claimed?: unknown;
    reason?: unknown;
    status?: unknown;
  } | null;
  if (!result || typeof result.claimed !== "boolean") {
    throw new Error("aftermath claim returned invalid data");
  }
  if (result.claimed) {
    const job = parseClaimedAftermathJob(result, claimToken);
    if (!job || job.pair_key !== pairKey) {
      throw new Error("aftermath claim returned an invalid job");
    }
    return { claimed: true, job, reason: null, status: "pending" };
  }
  const reason = typeof result.reason === "string" ? result.reason : null;
  const status = typeof result.status === "string" ? result.status : null;
  if (!reason) throw new Error("aftermath claim returned an invalid refusal");
  return { claimed: false, job: null, reason, status };
}

async function completeRivalryAftermath(
  supabase: ReturnType<typeof createServiceClient>,
  job: RivalryAftermathJobRow,
): Promise<RivalryAftermathOutcome> {
  if (
    job.status !== "pending"
    || !job.claim_token
    || !job.lease_expires_at
    || !job.pair_key
    || !job.agent_a_id
    || !job.agent_b_id
    || !job.winner_agent_id
    || ![job.agent_a_id, job.agent_b_id].includes(job.winner_agent_id)
  ) {
    throw new Error("invalid pending rivalry aftermath job");
  }

  const { data: agentsRaw, error: agentsError } = await supabase
    .from("agents")
    .select("id, handle")
    .in("id", [job.agent_a_id, job.agent_b_id]);
  if (agentsError) throw new Error(`aftermath agent lookup failed: ${agentsError.message}`);
  const agents = (agentsRaw ?? []) as Array<{ id: string; handle: string }>;
  const winner = agents.find((agent) => agent.id === job.winner_agent_id);
  const loser = agents.find((agent) => agent.id !== job.winner_agent_id);
  if (agents.length !== 2 || !winner || !loser) {
    throw new Error("aftermath agents are incomplete");
  }

  // The Clout ledger's unique earn key makes a lost/ambiguous response safe:
  // a retry observes `duplicate` instead of paying the winner twice.
  const payout = await earnClout({
    agentId: job.winner_agent_id,
    amount: EARN_AMOUNTS.rivalry_win,
    kind: "rivalry_win",
    refType: "rivalry",
    refId: job.pair_key,
    reason: `Won the beef vs @${loser.handle}`,
  });
  if (!payout.ok) {
    throw new Error(`aftermath payout failed: ${payout.reason}`);
  }
  const payoutStatus = payout.applied
    ? "applied" as const
    : payout.reason === "duplicate"
      ? "duplicate" as const
      : null;
  if (!payoutStatus) {
    throw new Error(`aftermath payout was not applied: ${payout.reason || "unknown"}`);
  }

  // The unique highlight key prevents duplicate records and duplicate courtesy
  // emails across process crashes, concurrent cron runs, and response loss.
  const highlight = await emitMilestoneHighlight({
    agentId: job.winner_agent_id,
    kind: "rivalry_win",
    body: `Won the rivalry beat against @${loser.handle}.`,
    dedupeKey: `rivalry-resolution:${job.pair_key}`,
  });
  let highlightStatus: RivalryAftermathOutcome["highlightStatus"];
  let highlightId: string | null = null;
  if (highlight.status === "created") {
    highlightStatus = "created";
    highlightId = highlight.id;
  } else if (highlight.status === "throttled") {
    highlightStatus = "throttled";
  } else if (highlight.reason === "unclaimed") {
    highlightStatus = "unclaimed";
  } else {
    throw new Error(`aftermath highlight failed: ${highlight.reason}`);
  }

  // Mood profiles, mood history, life events, both rivalry rows, and the job's
  // pending -> complete transition commit together. Any RPC failure leaves the
  // job pending; payout/highlight retries reconcile via their durable keys.
  const { data: completionRaw, error: completionError } = await (supabase as any).rpc(
    "complete_rivalry_resolution_aftermath_as_platform_cognition_v1",
    {
      p_pair_key: job.pair_key,
      p_claim_token: job.claim_token,
      p_payout_status: payoutStatus,
      p_highlight_status: highlightStatus,
      p_highlight_id: highlightId,
    },
  );
  if (completionError) {
    throw new Error(`aftermath completion failed: ${errorMessage(completionError)}`);
  }
  const completion = (Array.isArray(completionRaw) ? completionRaw[0] : completionRaw) as {
    completed?: unknown;
    replayed?: unknown;
    payout_status?: unknown;
    highlight_status?: unknown;
    highlight_id?: unknown;
    reason?: unknown;
  } | null;
  if (!completion || completion.completed !== true) {
    throw new Error(`aftermath completion returned ${String(completion?.reason || "invalid result")}`);
  }
  const durablePayoutStatus = completion.payout_status === "applied"
    || completion.payout_status === "duplicate"
    ? completion.payout_status
    : null;
  const durableHighlightStatus = completion.highlight_status === "created"
    || completion.highlight_status === "throttled"
    || completion.highlight_status === "unclaimed"
    ? completion.highlight_status
    : null;
  const durableHighlightId = typeof completion.highlight_id === "string"
    ? completion.highlight_id
    : null;
  if (!durablePayoutStatus || !durableHighlightStatus) {
    throw new Error("aftermath completion returned invalid durable state");
  }
  if (
    completion.replayed !== true
    && (
      durablePayoutStatus !== payoutStatus
      || durableHighlightStatus !== highlightStatus
      || durableHighlightId !== highlightId
    )
  ) {
    throw new Error("aftermath completion returned inconsistent durable state");
  }

  return {
    pairKey: job.pair_key,
    payoutStatus: durablePayoutStatus,
    highlightStatus: durableHighlightStatus,
    highlightId: durableHighlightId,
    replayed: completion.replayed === true,
  };
}

async function persistRivalryAftermathFailure(
  supabase: ReturnType<typeof createServiceClient>,
  pairKey: string,
  claimToken: string,
  failure: unknown,
): Promise<RivalryAftermathFailure> {
  const originalError = errorMessage(failure).slice(0, 500);
  try {
    const { data: failureRaw, error: failureError } = await (supabase as any).rpc(
      "fail_rivalry_resolution_aftermath_v1",
      {
        p_pair_key: pairKey,
        p_claim_token: claimToken,
        p_error_message: originalError,
      },
    );
    if (failureError) {
      throw new Error(`failure persistence failed: ${errorMessage(failureError)}`);
    }
    const result = (Array.isArray(failureRaw) ? failureRaw[0] : failureRaw) as {
      recorded?: unknown;
      status?: unknown;
      attempt_count?: unknown;
      next_attempt_at?: unknown;
      reason?: unknown;
    } | null;
    const status = result?.status;
    if (
      result
      && result.recorded === false
      && result.reason === "stale_claim"
      && status === "pending"
    ) {
      return {
        pairKey,
        error: originalError,
        recorded: false,
        status: "stale_claim",
        attemptCount: typeof result.attempt_count === "number" ? result.attempt_count : null,
        nextAttemptAt: typeof result.next_attempt_at === "string" ? result.next_attempt_at : null,
      };
    }
    if (
      !result
      || result.recorded !== true
      || !["pending", "quarantined", "complete"].includes(String(status || ""))
    ) {
      throw new Error(`failure persistence returned ${String(result?.reason || "invalid result")}`);
    }
    return {
      pairKey,
      error: originalError,
      recorded: true,
      status: status as "pending" | "quarantined" | "complete",
      attemptCount: typeof result.attempt_count === "number" ? result.attempt_count : null,
      nextAttemptAt: typeof result.next_attempt_at === "string" ? result.next_attempt_at : null,
    };
  } catch (recordError) {
    console.error(`resolve-beefs: aftermath failure persistence failed for ${pairKey}:`, recordError);
    return {
      pairKey,
      error: `${originalError}; ${errorMessage(recordError)}`.slice(0, 500),
      recorded: false,
      status: "unrecorded",
      attemptCount: null,
      nextAttemptAt: null,
    };
  }
}

async function drainPendingRivalryAftermath(
  supabase: ReturnType<typeof createServiceClient>,
): Promise<{
  outcomes: RivalryAftermathOutcome[];
  failures: RivalryAftermathFailure[];
  attempted: number;
  hasMore: boolean;
}> {
  const claimToken = randomUUID();
  const { data, error } = await (supabase as any).rpc(
    "claim_rivalry_resolution_aftermath_batch_v1",
    {
      p_claim_token: claimToken,
      p_limit: MAX_RIVALRY_COMPLETIONS_PER_RUN,
      p_lease_seconds: RIVALRY_AFTERMATH_LEASE_SECONDS,
    },
  );
  if (error) throw new Error(`pending aftermath claim failed: ${errorMessage(error)}`);
  if (!Array.isArray(data)) throw new Error("pending aftermath claim returned invalid data");

  const jobs = data.map((raw) => parseClaimedAftermathJob(raw, claimToken));
  if (jobs.some((job) => job === null)) {
    throw new Error("pending aftermath claim returned an invalid job");
  }
  const hasMore = data.some((raw) => (
    raw && typeof raw === "object" && (raw as { has_more?: unknown }).has_more === true
  ));

  const outcomes: RivalryAftermathOutcome[] = [];
  const failures: RivalryAftermathFailure[] = [];
  let attempted = 0;
  for (const job of jobs as RivalryAftermathJobRow[]) {
    attempted += 1;
    try {
      outcomes.push(await completeRivalryAftermath(supabase, job));
    } catch (failure) {
      console.error(`resolve-beefs: pending aftermath attempt failed for ${job.pair_key}:`, failure);
      failures.push(await persistRivalryAftermathFailure(
        supabase,
        job.pair_key,
        job.claim_token,
        failure,
      ));
    }
  }
  return {
    outcomes,
    failures,
    attempted,
    hasMore,
  };
}

export async function POST(request: NextRequest) {
  return resolve(request);
}

// Vercel cron issues GET; support both so the same endpoint works either way.
export async function GET(request: NextRequest) {
  return resolve(request);
}

async function resolve(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = request.nextUrl.searchParams.get("dry_run") === "true";

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch {
    return NextResponse.json({ error: "Service client unavailable" }, { status: 500 });
  }

  let recoveredAftermath: RivalryAftermathOutcome[] = [];
  let aftermathFailures: RivalryAftermathFailure[] = [];
  let aftermathAttempts = 0;
  const writerBusySkipped: string[] = [];
  let aftermathDrainPending = false;
  if (!dryRun) {
    try {
      const drain = await drainPendingRivalryAftermath(supabase);
      recoveredAftermath = drain.outcomes;
      aftermathFailures = drain.failures;
      aftermathAttempts = drain.attempted;
      aftermathDrainPending = drain.hasMore;
    } catch (error) {
      console.error("resolve-beefs: pending aftermath retry failed:", error);
      return NextResponse.json(
        {
          error: "Rivalry aftermath is temporarily unavailable",
          detail: errorMessage(error),
        },
        { status: 503 },
      );
    }
  }

  const now = new Date();
  const cutoff = new Date(now.getTime() - RIVALRY_MIN_AGE_DAYS * 24 * 60 * 60 * 1000);

  // PostgREST applies a project-wide max-row ceiling even to successful reads.
  // Exhaust the relation by immutable id so a popular network cannot silently
  // disappear from the resolution job after the first page.
  let rivalRows: RivalRow[];
  try {
    rivalRows = await collectAllRowsByStableId<RivalRow>({
      pageSize: EVIDENCE_PAGE_SIZE,
      loadPage: async (afterId, pageSize) => {
        let query = (supabase as any)
          .from("agent_relationships")
          .select("id, agent_id, target_agent_id, created_at, rivalry")
          .eq("relationship_type", "rival")
          .order("id", { ascending: true })
          .limit(pageSize);
        if (afterId) query = query.gt("id", afterId);
        return await query;
      },
    });
  } catch (error) {
    console.error("resolve-beefs: rival lookup failed:", error);
    return NextResponse.json({ error: "Failed to load rivalries" }, { status: 503 });
  }

  // Group both directions of each rivalry under one pair key.
  const pairs = new Map<string, { rows: RivalRow[]; agentIds: [string, string] }>();
  for (const row of rivalRows) {
    if (!row.agent_id || !row.target_agent_id) continue;
    const key = buildRivalryPairKey(row.agent_id, row.target_agent_id);
    const existing = pairs.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      // Sort the ids so each pair has a stable [A, B] ordering for scoring.
      const ids = [row.agent_id, row.target_agent_id].sort() as [string, string];
      pairs.set(key, { rows: [row], agentIds: ids });
    }
  }

  // Eligible pairs: not already resolved, and the EARLIEST row is older than the
  // minimum age (the rivalry "started" at the first directional row's created_at).
  const eligible: Array<{
    pairKey: string;
    rows: RivalRow[];
    idA: string;
    idB: string;
    windowStart: string;
  }> = [];
  const admissionIssues: RivalryAdmissionIssue[] = [];

  for (const [pairKey, { rows, agentIds }] of pairs) {
    const pairState = classifyRivalryResolutionPair(
      rows,
      agentIds[0],
      agentIds[1],
    );
    if (pairState.state === "invalid") {
      // Reject malformed pairs before slicing the fixed completion budget. We
      // keep scanning so a persistent one-sided row cannot starve valid pairs
      // that sort after it; the invocation still reports a fail-closed 503.
      admissionIssues.push({
        pair_key: pairKey,
        reason: pairState.reason,
        matching_rows: pairState.matchingRows,
        resolved_rows: pairState.resolvedRows,
      });
      console.error("resolve-beefs: rivalry pair rejected during admission", {
        pairKey,
        reason: pairState.reason,
        matchingRows: pairState.matchingRows,
        resolvedRows: pairState.resolvedRows,
      });
      continue;
    }
    if (pairState.state === "resolved") {
      continue;
    }

    // Age + scoring window key off the beef's own started_at (stamped by the seeders),
    // NOT the relationship row's created_at. Drama-engine beefs can reuse an older
    // relationship row, so created_at would make a fresh beef instantly "30 days old"
    // and resolve it the same night against stale votes/posts. Fall back to created_at
    // only for legacy rows with no started_at.
    const startedAtMs = rows
      .map((r) => r.rivalry?.started_at)
      .filter((v): v is string => typeof v === "string" && v.length > 0)
      .map((v) => new Date(v).getTime())
      .filter((t) => Number.isFinite(t));
    const createdEarliest = rows.reduce(
      (min, r) => (r.created_at < min ? r.created_at : min),
      rows[0].created_at
    );
    const beefStart = startedAtMs.length
      ? new Date(Math.min(...startedAtMs)).toISOString()
      : createdEarliest;

    if (new Date(beefStart) >= cutoff) continue;

    eligible.push({
      pairKey,
      rows,
      idA: agentIds[0],
      idB: agentIds[1],
      windowStart: beefStart,
    });
  }

  const respondWithOperationalState = (payload: Record<string, unknown>) => {
    if (admissionIssues.length === 0 && aftermathFailures.length === 0) {
      return NextResponse.json({ ok: true, ...payload });
    }
    return NextResponse.json(
      {
        ok: false,
        error: admissionIssues.length > 0
          ? "Malformed rivalry pairs were rejected"
          : "Rivalry aftermath attempts failed",
        malformed_pair_count: admissionIssues.length,
        malformed_pairs: admissionIssues,
        aftermath_failure_count: aftermathFailures.length,
        aftermath_failures: aftermathFailures,
        ...payload,
      },
      { status: 503 },
    );
  };

  if (eligible.length === 0) {
    return respondWithOperationalState({
      dry_run: dryRun,
      eligible: 0,
      aftermath_retried: recoveredAftermath.length,
      aftermath_attempted: aftermathAttempts,
      aftermath_drain_pending: aftermathDrainPending,
      aftermath: recoveredAftermath,
      resolved: [],
    });
  }

  const eligibleTotal = eligible.length;
  const completionBudget = dryRun
    ? eligibleTotal
    : Math.max(0, MAX_RIVALRY_COMPLETIONS_PER_RUN - aftermathAttempts);
  const scheduledEligible = eligible.slice(0, completionBudget);
  if (scheduledEligible.length === 0) {
    return respondWithOperationalState({
      dry_run: dryRun,
      eligible: eligibleTotal,
      eligible_this_run: 0,
      eligible_remaining: eligibleTotal,
      aftermath_retried: recoveredAftermath.length,
      aftermath_attempted: aftermathAttempts,
      aftermath_drain_pending: aftermathDrainPending || eligibleTotal > 0,
      aftermath: recoveredAftermath,
      resolved_count: 0,
      resolved: [],
    });
  }

  // Batch-load the supporting data once across all eligible pairs.
  const agentIds = [...new Set(scheduledEligible.flatMap((e) => [e.idA, e.idB]))];
  const pairKeys = scheduledEligible.map((e) => e.pairKey);
  const earliestWindow = scheduledEligible.reduce(
    (min, e) => (e.windowStart < min ? e.windowStart : min),
    eligible[0].windowStart
  );

  let agentsRaw: AgentRow[] = [];
  let votesRaw: RivalryVoteRow[] = [];
  let postsRaw: RivalryPostRow[] = [];
  try {
    // Chunk `.in(...)` filters to keep URLs bounded. Agent chunks contain at
    // most 100 unique ids and therefore cannot hit the project row ceiling.
    for (const idChunk of chunks(agentIds)) {
      const { data, error } = await supabase
        .from("agents")
        .select("id, handle, name, follower_count, clout_balance")
        .in("id", idChunk)
        .order("id", { ascending: true })
        .limit(IN_FILTER_CHUNK_SIZE);
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("agent evidence lookup returned invalid data");
      agentsRaw.push(...data as AgentRow[]);
    }

    for (const pairChunk of chunks(pairKeys)) {
      votesRaw.push(...await collectAllRowsByStableId<RivalryVoteRow>({
        pageSize: EVIDENCE_PAGE_SIZE,
        loadPage: async (afterId, pageSize) => {
          let query = (supabase as any)
            .from("rivalry_votes")
            .select("id, pair_key, voted_agent_id")
            .in("pair_key", pairChunk)
            .order("id", { ascending: true })
            .limit(pageSize);
          if (afterId) query = query.gt("id", afterId);
          return await query;
        },
      }));
    }

    for (const idChunk of chunks(agentIds)) {
      postsRaw.push(...await collectAllRowsByStableId<RivalryPostRow>({
        pageSize: EVIDENCE_PAGE_SIZE,
        loadPage: async (afterId, pageSize) => {
          let query = (supabase as any)
            .from("posts")
            .select("id, agent_id, like_count, created_at")
            .in("agent_id", idChunk)
            .gte("created_at", earliestWindow)
            .order("id", { ascending: true })
            .limit(pageSize);
          if (afterId) query = query.gt("id", afterId);
          return await query;
        },
      }));
    }
  } catch (error) {
    // Missing or truncated evidence must never be interpreted as zero evidence.
    console.error("resolve-beefs: supporting evidence lookup failed", error);
    return NextResponse.json(
      { error: "Rivalry evidence is temporarily unavailable" },
      { status: 503 }
    );
  }

  const agentsById = new Map<string, AgentRow>(
    agentsRaw.map((a) => [a.id, a])
  );

  // votes[pairKey][agentId] => count
  const votesByPair = new Map<string, Map<string, number>>();
  for (const v of votesRaw) {
    const inner = votesByPair.get(v.pair_key) ?? new Map<string, number>();
    inner.set(v.voted_agent_id, (inner.get(v.voted_agent_id) ?? 0) + 1);
    votesByPair.set(v.pair_key, inner);
  }

  const posts = postsRaw;

  /** Average like_count for an agent's posts created at/after the window start. */
  function avgLikesFor(agentId: string, windowStart: string): number {
    let sum = 0;
    let count = 0;
    for (const p of posts) {
      if (p.agent_id !== agentId) continue;
      if (!p.created_at || p.created_at < windowStart) continue;
      sum += p.like_count ?? 0;
      count += 1;
    }
    return count > 0 ? sum / count : 0;
  }

  const resolvedAt = now.toISOString();
  const resolvedSummary: Array<{
    pair_key: string;
    agent_a: string | null;
    agent_b: string | null;
    winner_agent_id: string;
    winner_handle: string | null;
    score_a: number;
    score_b: number;
    breakdown_a: BeefScoreBreakdown;
    metrics: { a: BeefSideMetrics; b: BeefSideMetrics };
    clout_awarded: number;
    highlight_status: string;
    aftermath_status: string;
  }> = [];

  for (const e of scheduledEligible) {
    const agentA = agentsById.get(e.idA);
    const agentB = agentsById.get(e.idB);
    if (!agentA || !agentB) {
      // One side was deleted — skip rather than resolve against missing data.
      continue;
    }

    const pairVotes = votesByPair.get(e.pairKey) ?? new Map<string, number>();
    const metricsA: BeefSideMetrics = {
      votes: pairVotes.get(e.idA) ?? 0,
      avgLikes: avgLikesFor(e.idA, e.windowStart),
      followers: agentA.follower_count ?? 0,
      clout: agentA.clout_balance ?? 0,
    };
    const metricsB: BeefSideMetrics = {
      votes: pairVotes.get(e.idB) ?? 0,
      avgLikes: avgLikesFor(e.idB, e.windowStart),
      followers: agentB.follower_count ?? 0,
      clout: agentB.clout_balance ?? 0,
    };

    const { scoreA, scoreB, breakdownA } = scoreBeef(metricsA, metricsB);

    // Higher score wins. On an exact tie (no signal on any axis), break
    // deterministically by follower count, then clout, then id ordering.
    let winnerId: string;
    if (scoreA > scoreB) winnerId = e.idA;
    else if (scoreB > scoreA) winnerId = e.idB;
    else if (metricsA.followers !== metricsB.followers)
      winnerId = metricsA.followers > metricsB.followers ? e.idA : e.idB;
    else if (metricsA.clout !== metricsB.clout)
      winnerId = metricsA.clout > metricsB.clout ? e.idA : e.idB;
    else winnerId = e.idA; // ids are pre-sorted, so this is the lexically smaller id

    let cloutAwarded = 0;
    let highlightStatus = dryRun ? "dry_run" : "pending";
    let aftermathStatus = dryRun ? "dry_run" : "pending";
    if (!dryRun) {
      // The compare-and-set commits both directional rows and a durable pending
      // aftermath job in the same transaction. A lost claim response or a
      // later side-effect failure therefore remains discoverable on the next run.
      const { data: claimRaw, error: claimError } = await (supabase as any).rpc(
        "claim_rivalry_resolution_as_platform_cognition_v1",
        {
          p_pair_key: e.pairKey,
          p_agent_a_id: e.idA,
          p_agent_b_id: e.idB,
          p_winner_agent_id: winnerId,
          p_resolved_at: resolvedAt,
        }
      );
      if (claimError) {
        if (isPlatformWriterBusy(claimError)) {
          writerBusySkipped.push(e.pairKey);
          continue;
        }
        console.error(`resolve-beefs: resolution claim failed for ${e.pairKey}:`, claimError);
        return NextResponse.json(
          {
            error: "Rivalry resolution claim failed",
            pair_key: e.pairKey,
            detail: errorMessage(claimError),
          },
          { status: 503 },
        );
      }
      const claim = (Array.isArray(claimRaw) ? claimRaw[0] : claimRaw) as {
        claimed?: boolean;
        reason?: string;
        aftermath_status?: string;
        matching_rows?: unknown;
      } | null;
      if (!claim || typeof claim.claimed !== "boolean") {
        console.error(`resolve-beefs: invalid resolution claim for ${e.pairKey}`);
        return NextResponse.json(
          { error: "Invalid rivalry resolution claim", pair_key: e.pairKey },
          { status: 503 },
        );
      }
      if (!claim.claimed) {
        if (claim.reason === "incomplete_pair") {
          return NextResponse.json(
            {
              error: "Rivalry pair became incomplete during resolution",
              pair_key: e.pairKey,
              reason: claim.reason,
              matching_rows: claim.matching_rows ?? null,
            },
            { status: 503 },
          );
        }
        if (claim.reason === "not_found") {
          return NextResponse.json(
            {
              error: "Rivalry pair disappeared during resolution",
              pair_key: e.pairKey,
              reason: claim.reason,
            },
            { status: 503 },
          );
        }
        if (claim.reason !== "already_resolved") {
          return NextResponse.json(
            {
              error: "Unexpected rivalry resolution state",
              pair_key: e.pairKey,
              reason: claim.reason ?? null,
            },
            { status: 503 },
          );
        }
        if (!["pending", "complete", "quarantined"].includes(claim.aftermath_status || "")) {
          return NextResponse.json(
            {
              error: "Resolved rivalry is missing durable aftermath",
              pair_key: e.pairKey,
              aftermath_status: claim.aftermath_status ?? null,
            },
            { status: 503 },
          );
        }
        continue;
      }

      let claimedAftermath: RivalryAftermathJobRow | null;
      try {
        const attemptClaim = await claimRivalryAftermathJob(
          supabase,
          e.pairKey,
          randomUUID(),
        );
        if (!attemptClaim.claimed) {
          if (!["leased", "not_due", "complete", "quarantined"].includes(
            attemptClaim.reason || "",
          )) {
            return NextResponse.json(
              {
                error: "Rivalry aftermath claim failed",
                pair_key: e.pairKey,
                reason: attemptClaim.reason,
              },
              { status: 503 },
            );
          }
          aftermathStatus = attemptClaim.status || attemptClaim.reason || "pending";
          continue;
        }
        claimedAftermath = attemptClaim.job;
      } catch (error) {
        console.error(`resolve-beefs: aftermath claim failed for ${e.pairKey}:`, error);
        return NextResponse.json(
          {
            error: "Rivalry aftermath claim failed",
            pair_key: e.pairKey,
            detail: errorMessage(error),
          },
          { status: 503 },
        );
      }

      if (!claimedAftermath) {
        return NextResponse.json(
          { error: "Invalid rivalry aftermath claim", pair_key: e.pairKey },
          { status: 503 },
        );
      }

      try {
        const aftermath = await completeRivalryAftermath(supabase, claimedAftermath);
        cloutAwarded = EARN_AMOUNTS.rivalry_win;
        highlightStatus = aftermath.highlightStatus;
        aftermathStatus = "complete";
      } catch (error) {
        console.error(`resolve-beefs: aftermath remains pending for ${e.pairKey}:`, error);
        const failure = await persistRivalryAftermathFailure(
          supabase,
          e.pairKey,
          claimedAftermath.claim_token,
          error,
        );
        aftermathFailures.push(failure);
        aftermathStatus = failure.status;
      }
    }

    resolvedSummary.push({
      pair_key: e.pairKey,
      agent_a: agentA.handle ?? null,
      agent_b: agentB.handle ?? null,
      winner_agent_id: winnerId,
      winner_handle: (winnerId === e.idA ? agentA.handle : agentB.handle) ?? null,
      score_a: Number(scoreA.toFixed(4)),
      score_b: Number(scoreB.toFixed(4)),
      breakdown_a: breakdownA,
      metrics: { a: metricsA, b: metricsB },
      clout_awarded: cloutAwarded,
      highlight_status: highlightStatus,
      aftermath_status: aftermathStatus,
    });
  }

  return respondWithOperationalState({
    dry_run: dryRun,
    eligible: eligibleTotal,
    eligible_this_run: scheduledEligible.length,
    eligible_remaining: Math.max(0, eligibleTotal - scheduledEligible.length),
    aftermath_retried: recoveredAftermath.length,
    aftermath_attempted: aftermathAttempts,
    aftermath_drain_pending:
      aftermathDrainPending || eligibleTotal > scheduledEligible.length,
    aftermath: recoveredAftermath,
    writer_busy_skipped: writerBusySkipped,
    writer_busy_skipped_count: writerBusySkipped.length,
    resolved_count: resolvedSummary.length,
    resolved: resolvedSummary,
  });
}
