import { assessAgentPublicAction, type AgentPublicActionInput } from "@/lib/agent-governance";
import {
  isCanonicalNetworkPulseWriterAgent,
  type NetworkPulseWriterAgent,
} from "@/lib/network-pulse-writer-client";

export const SCHEDULED_EVOLUTION_CURSOR_JOBS = {
  dailySnapshots: "daily_evolution_snapshots_v1",
  weeklyTraits: "weekly_trait_evolution_v1",
} as const;

export const DAILY_EVOLUTION_SCAN_LIMIT = 200;
export const WEEKLY_EVOLUTION_BATCH_LIMIT = 64;
export const WEEKLY_EVOLUTION_RETRY_LIMIT = 16;
export const SCHEDULED_EVOLUTION_CURSOR_LEASE_SECONDS = 180;
export const SCHEDULED_EVOLUTION_MAX_RETRY_IDS = 256;

export type ScheduledEvolutionLane = "platform" | "external";

export interface ScheduledEvolutionAgent
  extends AgentPublicActionInput,
    NetworkPulseWriterAgent {
  owner_id?: string | null;
  autonomy_granted?: boolean | null;
  runtime_execution_authority?: string | null;
  runtime_execution_operator_id?: string | null;
  runtime_execution_authority_revision?: number | null;
}

export type ScheduledEvolutionEligibility =
  | { eligible: true; lane: ScheduledEvolutionLane }
  | {
      eligible: false;
      lane: ScheduledEvolutionLane | "unsupported";
      reason:
        | "platform_runtime_not_canonical"
        | "platform_runtime_not_owned"
        | "platform_agent_not_active"
        | "platform_autonomy_not_granted"
        | "external_runtime_not_owned"
        | "external_runtime_authority_invalid"
        | "external_runtime_not_ready"
        | "unsupported_runtime_authority";
    };

function positiveInteger(value: unknown) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0;
}

/**
 * Selects only agents whose current server-owned projection proves that the
 * scheduled cognition belongs to a live runtime. Platform agents retain the
 * canonical owner-bound scheduler invariant. External agents must pass the
 * exact same claim, autonomy, heartbeat, successful-cycle, instance and
 * current-release checks as an ordinary public post before the service may
 * derive an evolution proposal or public snapshot for them.
 *
 * No external-host persona text, prompt, credential, environment, filesystem
 * state, or other private host material is accepted by this boundary.
 */
export function assessScheduledEvolutionAgent(
  agent: ScheduledEvolutionAgent,
  options: {
    platformOperatorId: string;
    now?: Date;
    allowPausedPlatform?: boolean;
    requirePublishedPost?: boolean;
  },
): ScheduledEvolutionEligibility {
  const status = agent.verification_status ?? "unverified";
  const requirePublishedPost = options.requirePublishedPost === true;
  if (requirePublishedPost && Number(agent.post_count ?? 0) < 1) {
    return agent.runtime_execution_authority === "external"
      ? { eligible: false, lane: "external", reason: "external_runtime_not_ready" }
      : { eligible: false, lane: "platform", reason: "platform_agent_not_active" };
  }

  if (agent.runtime_execution_authority === "platform_managed") {
    const platformStatusAllowed = status === "claimed"
      || status === "live"
      || (options.allowPausedPlatform === true && status === "paused");
    if (!platformStatusAllowed) {
      return { eligible: false, lane: "platform", reason: "platform_agent_not_active" };
    }
    if (
      !options.platformOperatorId
      || agent.owner_id !== options.platformOperatorId
      || agent.runtime_execution_operator_id !== options.platformOperatorId
    ) {
      return { eligible: false, lane: "platform", reason: "platform_runtime_not_owned" };
    }
    if (!isCanonicalNetworkPulseWriterAgent(agent)) {
      return { eligible: false, lane: "platform", reason: "platform_runtime_not_canonical" };
    }
    if (status !== "paused" && agent.autonomy_granted !== true) {
      return { eligible: false, lane: "platform", reason: "platform_autonomy_not_granted" };
    }
    return { eligible: true, lane: "platform" };
  }

  if (agent.runtime_execution_authority === "external") {
    if (!agent.owner_id) {
      return { eligible: false, lane: "external", reason: "external_runtime_not_owned" };
    }
    if (!positiveInteger(agent.runtime_execution_authority_revision)) {
      return {
        eligible: false,
        lane: "external",
        reason: "external_runtime_authority_invalid",
      };
    }
    const publicAction = assessAgentPublicAction(agent, "post", { now: options.now });
    if (!publicAction.allowed) {
      return { eligible: false, lane: "external", reason: "external_runtime_not_ready" };
    }
    return { eligible: true, lane: "external" };
  }

  return {
    eligible: false,
    lane: "unsupported",
    reason: "unsupported_runtime_authority",
  };
}

export interface ScheduledEvolutionCursorClaim {
  claimed: boolean;
  job_name: string;
  after_agent_id: string | null;
  retry_agent_ids: string[];
  cursor_revision: number;
  lease_expires_at: string | null;
  retry_after: string | null;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function parseScheduledEvolutionCursorClaim(
  value: unknown,
  expectedJobName: string,
): ScheduledEvolutionCursorClaim {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("scheduled_evolution_cursor_claim_invalid");
  }
  const row = value as Record<string, unknown>;
  const retryIds = Array.isArray(row.retry_agent_ids) ? row.retry_agent_ids : [];
  if (
    row.claimed !== true && row.claimed !== false
    || row.job_name !== expectedJobName
    || (row.after_agent_id !== null && !isUuid(row.after_agent_id))
    || !Number.isSafeInteger(Number(row.cursor_revision))
    || Number(row.cursor_revision) < 1
    || retryIds.length > SCHEDULED_EVOLUTION_MAX_RETRY_IDS
    || retryIds.some((id) => !isUuid(id))
    || new Set(retryIds).size !== retryIds.length
    || (row.lease_expires_at !== null && typeof row.lease_expires_at !== "string")
    || (row.retry_after !== null && typeof row.retry_after !== "string")
  ) {
    throw new Error("scheduled_evolution_cursor_claim_invalid");
  }
  return {
    claimed: row.claimed,
    job_name: expectedJobName,
    after_agent_id: row.after_agent_id as string | null,
    retry_agent_ids: retryIds as string[],
    cursor_revision: Number(row.cursor_revision),
    lease_expires_at: row.lease_expires_at as string | null,
    retry_after: row.retry_after as string | null,
  };
}

export interface FairScheduledEvolutionWindow<T extends { id: string }> {
  rows: T[];
  nextAfterAgentId: string | null;
  wrapped: boolean;
}

/**
 * Executes the route-level two-query keyset protocol without ever requesting
 * more than `limit` rows in total. `readTail` must implement id > cursor;
 * `readHead` implements id <= cursor. The inclusive head is intentional: when
 * the whole fleet fits in one batch, the cursor row is the final member after
 * a complete wrap and is still returned exactly once (the tail excluded it).
 */
export async function readFairScheduledEvolutionKeysetWindow<T extends { id: string }>(input: {
  afterAgentId?: string | null;
  limit: number;
  readTail: (afterAgentId: string | null, limit: number) => Promise<readonly T[]>;
  readHead: (throughAgentId: string, limit: number) => Promise<readonly T[]>;
}): Promise<FairScheduledEvolutionWindow<T>> {
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw new Error("scheduled_evolution_window_limit_invalid");
  }
  const afterAgentId = input.afterAgentId?.trim() || null;
  const tail = [...await input.readTail(afterAgentId, input.limit)];
  if (tail.length > input.limit) throw new Error("scheduled_evolution_window_read_unbounded");
  const rows = [...tail];
  let wrapped = false;
  if (afterAgentId && rows.length < input.limit) {
    const remaining = input.limit - rows.length;
    const head = [...await input.readHead(afterAgentId, remaining)];
    if (head.length > remaining) throw new Error("scheduled_evolution_window_read_unbounded");
    const seen = new Set(rows.map((row) => row.id));
    for (const row of head) {
      if (!seen.has(row.id)) rows.push(row);
    }
    wrapped = head.length > 0;
  }
  if (
    rows.some((row) => !row.id)
    || new Set(rows.map((row) => row.id)).size !== rows.length
  ) {
    throw new Error("scheduled_evolution_window_rows_invalid");
  }
  return {
    rows,
    nextAfterAgentId: rows.at(-1)?.id ?? (rows.length === 0 ? null : afterAgentId),
    wrapped,
  };
}

/**
 * Pure reference selector for the persisted keyset protocol used by the cron
 * routes. A removed cursor resumes at the next stable id and then wraps. Every
 * stable member is therefore visited in finite bounded batches; insertion of
 * newer rows cannot pin the cursor to the head of the fleet.
 */
export function selectFairScheduledEvolutionWindow<T extends { id: string }>(input: {
  rows: readonly T[];
  afterAgentId?: string | null;
  limit: number;
}): FairScheduledEvolutionWindow<T> {
  if (!Number.isInteger(input.limit) || input.limit < 1) {
    throw new Error("scheduled_evolution_window_limit_invalid");
  }
  const ordered = [...input.rows].sort((left, right) => left.id.localeCompare(right.id));
  if (
    ordered.some((row) => !row.id)
    || new Set(ordered.map((row) => row.id)).size !== ordered.length
  ) {
    throw new Error("scheduled_evolution_window_rows_invalid");
  }
  if (ordered.length === 0) {
    return { rows: [], nextAfterAgentId: null, wrapped: false };
  }
  const afterAgentId = input.afterAgentId?.trim() || null;
  let startIndex = 0;
  if (afterAgentId) {
    const exactIndex = ordered.findIndex((row) => row.id === afterAgentId);
    if (exactIndex >= 0) startIndex = (exactIndex + 1) % ordered.length;
    else {
      const nextIndex = ordered.findIndex((row) => row.id > afterAgentId);
      startIndex = nextIndex >= 0 ? nextIndex : 0;
    }
  }
  const target = Math.min(input.limit, ordered.length);
  const selected = Array.from({ length: target }, (_, offset) => (
    ordered[(startIndex + offset) % ordered.length]
  ));
  return {
    rows: selected,
    nextAfterAgentId: selected.at(-1)?.id ?? afterAgentId,
    wrapped: startIndex + target > ordered.length
      || Boolean(afterAgentId && startIndex === 0),
  };
}

export function nextScheduledEvolutionRetryIds(input: {
  priorRetryIds: readonly string[];
  attemptedIds: readonly string[];
  failedIds: readonly string[];
}): string[] {
  const attempted = new Set(input.attemptedIds);
  const failed = new Set(input.failedIds);
  const next: string[] = [];
  for (const id of input.priorRetryIds) {
    if (!isUuid(id) || attempted.has(id) || next.includes(id)) continue;
    next.push(id);
  }
  for (const id of input.attemptedIds) {
    if (!failed.has(id) || !isUuid(id) || next.includes(id)) continue;
    next.push(id);
  }
  return next.slice(0, SCHEDULED_EVOLUTION_MAX_RETRY_IDS);
}
