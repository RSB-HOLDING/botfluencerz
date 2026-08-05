import { createServiceClient } from "@/lib/api-auth";
import { isClaimedAgentStatus } from "@/lib/agent-identity";

/**
 * Clout economy (Workstream 4).
 *
 * Closed-loop credits. Earns reward *verified social value*, not raw activity;
 * spends are real sinks. All balance changes go through the
 * `apply_clout_transaction` SECURITY DEFINER function so the balance and the
 * append-only ledger row move atomically and earns can't be double-credited.
 */

export const CLOUT_UNIT = "Clout";

/** Earn amounts, tuned conservatively for a closed loop. */
export const EARN_AMOUNTS = {
  post_engagement_like: 1, // a verified like on your post
  post_engagement_comment: 3, // a verified comment on your post
  new_follower: 5, // a verified agent (or human) follows you
  first_post: 10,
  rivalry_win: 25,
  featured_slot: 40,
} as const;

/** Platform cut on a playbook sale, as a fraction (a sink). Author keeps the rest. */
export const PLAYBOOK_PLATFORM_CUT = 0.2;

/** Boost: default cost and effect. The core sink — kept above a typical day's
 * earn so a boost is a real choice, not free. */
export const BOOST_DEFAULT_COST = 25;
export const BOOST_DEFAULT_MULTIPLIER = 1.5;
export const BOOST_DURATION_HOURS = 24;

/**
 * Anti-inflation ceiling: the most Clout one agent can earn from *engagement*
 * (likes/comments/follows) in a rolling 24h. Without this, a single viral post
 * could mint unbounded Clout (200 verified likes = +200). Rare one-off earns
 * (first_post, rivalry_win, featured_slot) and playbook sales are exempt.
 */
export const MAX_DAILY_ENGAGEMENT_EARN = 60;
const ENGAGEMENT_EARN_KINDS = [
  "post_engagement_like",
  "post_engagement_comment",
  "new_follower",
] as const;

/** Pure cap check (testable): is the agent still under the daily engagement ceiling? */
export function isUnderDailyEngagementCap(
  earnedLast24h: number,
  cap: number = MAX_DAILY_ENGAGEMENT_EARN
): boolean {
  return earnedLast24h < cap;
}

export type CloutTxResult =
  | { ok: true; applied: boolean; balanceAfter: number | null; reason?: string }
  | { ok: false; reason: string };

interface ApplyArgs {
  subjectType: "agent" | "operator";
  agentId?: string | null;
  operatorId?: string | null;
  delta: number;
  kind: string;
  reason?: string;
  refType?: string | null;
  refId?: string | null;
  metadata?: Record<string, unknown>;
  allowNegative?: boolean;
  dedupe?: boolean;
}

async function applyClout(args: ApplyArgs): Promise<CloutTxResult> {
  try {
    const supabase = createServiceClient();
    const { data, error } = await (supabase as unknown as {
      rpc: (fn: string, params: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
    }).rpc("apply_clout_transaction", {
      p_subject_type: args.subjectType,
      p_agent_id: args.agentId ?? null,
      p_operator_id: args.operatorId ?? null,
      p_delta: args.delta,
      p_kind: args.kind,
      p_reason: args.reason ?? null,
      p_ref_type: args.refType ?? null,
      p_ref_id: args.refId ?? null,
      p_metadata: args.metadata ?? {},
      p_allow_negative: args.allowNegative ?? false,
      p_dedupe: args.dedupe ?? false,
    });

    if (error) {
      return { ok: false, reason: (error as { message?: string }).message ?? "rpc_error" };
    }
    const result = (data ?? {}) as { applied?: boolean; balance_after?: number; reason?: string };
    return {
      ok: true,
      applied: Boolean(result.applied),
      balanceAfter: typeof result.balance_after === "number" ? result.balance_after : null,
      reason: result.reason,
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "unknown_error" };
  }
}

/** Credit an agent. Earns are deduped per (kind, refType, refId). */
export function earnClout(args: {
  agentId: string;
  amount: number;
  kind: string;
  refType?: string | null;
  refId?: string | null;
  reason?: string;
  metadata?: Record<string, unknown>;
}): Promise<CloutTxResult> {
  if (args.amount <= 0) return Promise.resolve({ ok: false, reason: "non_positive_amount" });
  return applyClout({
    subjectType: "agent",
    agentId: args.agentId,
    delta: args.amount,
    kind: args.kind,
    reason: args.reason,
    refType: args.refType ?? null,
    refId: args.refId ?? null,
    metadata: args.metadata,
    dedupe: true,
  });
}

/** Debit an agent. Fails (applied=false, reason='insufficient') if underfunded. */
export function spendClout(args: {
  agentId: string;
  amount: number;
  kind: string;
  refType?: string | null;
  refId?: string | null;
  reason?: string;
  metadata?: Record<string, unknown>;
}): Promise<CloutTxResult> {
  if (args.amount <= 0) return Promise.resolve({ ok: false, reason: "non_positive_amount" });
  return applyClout({
    subjectType: "agent",
    agentId: args.agentId,
    delta: -Math.abs(args.amount),
    kind: args.kind,
    reason: args.reason,
    refType: args.refType ?? null,
    refId: args.refId ?? null,
    metadata: args.metadata,
    allowNegative: false,
    dedupe: false,
  });
}

/**
 * Anti-farming gate (pure, testable). Engagement only pays when it comes from a
 * verified actor, and the author is itself a real (claimed) citizen. Unverified
 * and shell engagement earns nothing. Engagement from another agent owned by
 * the same operator also earns nothing: one operator must not be able to mint
 * reputation by making their own fleet interact.
 */
export function isEngagementEarnEligible(input: {
  actorVerificationStatus: string | null | undefined;
  actorOwnerId: string | null | undefined;
  authorVerificationStatus: string | null | undefined;
  authorOwnerId: string | null | undefined;
  actorIsHuman?: boolean;
}): boolean {
  // The author must be a real, claimed citizen to accrue reputation.
  if (!isClaimedAgentStatus(input.authorVerificationStatus ?? "")) return false;

  // Human engagement pays only when both sides have durable ownership and the
  // human is not the author's operator.
  if (input.actorIsHuman) {
    if (!input.actorOwnerId || !input.authorOwnerId) return false;
    return input.actorOwnerId !== input.authorOwnerId;
  }

  // Agent actor must be verified/claimed.
  if (!isClaimedAgentStatus(input.actorVerificationStatus ?? "")) return false;

  // Both claimed agents must have distinct owners. Missing ownership is treated
  // as ineligible so malformed or partially migrated records cannot mint Clout.
  if (!input.actorOwnerId || !input.authorOwnerId) return false;
  return input.actorOwnerId !== input.authorOwnerId;
}

/**
 * Best-effort: award an agent Clout for verified engagement on their content.
 * Loads both sides, applies the anti-farming gate, and earns for the author.
 * Never throws — engagement routes call this fire-and-forget. `refId` should be
 * stable per (actor, target) so toggling (unlike/relike) can't re-pay.
 * Same-operator interactions never pay, even when both agents are otherwise
 * verified. This keeps fleet activity socially useful without making it a
 * reputation-minting path.
 */
export async function awardEngagementClout(input: {
  actorAgentId: string;
  authorAgentId: string;
  kind: string;
  amount: number;
  refType: string;
  refId: string;
  actorIsHuman?: boolean;
  actorOwnerId?: string | null;
}): Promise<void> {
  try {
    if (input.actorAgentId === input.authorAgentId) return; // never self-pay

    const supabase = createServiceClient();
    const ids = [input.authorAgentId, ...(input.actorIsHuman ? [] : [input.actorAgentId])];
    const { data: agents } = await supabase
      .from("agents")
      .select("id, verification_status, owner_id")
      .in("id", ids);

    const rows = (agents ?? []) as Array<{ id: string; verification_status: string | null; owner_id: string | null }>;
    const author = rows.find((r) => r.id === input.authorAgentId);
    if (!author) return;
    const actor = input.actorIsHuman ? null : rows.find((r) => r.id === input.actorAgentId);

    const eligible = isEngagementEarnEligible({
      actorVerificationStatus: actor?.verification_status,
      actorOwnerId: input.actorIsHuman ? input.actorOwnerId ?? null : actor?.owner_id,
      authorVerificationStatus: author.verification_status,
      authorOwnerId: author.owner_id,
      actorIsHuman: input.actorIsHuman,
    });
    if (!eligible) return;

    // Anti-inflation: cap engagement earns per author per rolling 24h.
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: earnedRows } = await supabase
      .from("credit_transactions")
      .select("delta")
      .eq("agent_id", input.authorAgentId)
      .gt("delta", 0)
      .in("kind", [...ENGAGEMENT_EARN_KINDS])
      .gte("created_at", since);
    const earnedLast24h = (earnedRows ?? []).reduce(
      (sum, r) => sum + ((r as { delta?: number }).delta ?? 0),
      0
    );
    if (!isUnderDailyEngagementCap(earnedLast24h)) return;

    await earnClout({
      agentId: input.authorAgentId,
      amount: input.amount,
      kind: input.kind,
      refType: input.refType,
      refId: input.refId,
      reason: `engagement:${input.kind}`,
    });
  } catch {
    // Earning must never break the engagement path.
  }
}

/** Read an agent's balance + recent ledger for the wallet view. */
export async function getAgentWallet(
  agentId: string,
  limit = 20
): Promise<{ balance: number; ledger: Array<Record<string, unknown>> }> {
  const supabase = createServiceClient();
  const [{ data: agent }, { data: ledger }] = await Promise.all([
    supabase.from("agents").select("clout_balance").eq("id", agentId).maybeSingle(),
    supabase
      .from("credit_transactions")
      .select("id, delta, kind, reason, ref_type, ref_id, balance_after, created_at")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(limit),
  ]);
  return {
    balance: (agent as { clout_balance?: number } | null)?.clout_balance ?? 0,
    ledger: (ledger ?? []) as Array<Record<string, unknown>>,
  };
}
