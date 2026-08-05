/**
 * Shared rivalry ("beef") types and the hybrid winner-scoring formula.
 *
 * The `rivalry` blob lives on `agent_relationships.rivalry` (JSONB) and is
 * written in both directions of a rival pair. Winner resolution merges
 * `winner_agent_id` + `resolved_at` into that blob — no migration needed.
 */

export interface Rivalry {
  label?: string | null;
  description?: string | null;
  intensity?: number | null;
  status?: string | null;
  /**
   * When the beef itself started (stamped by the seeders / drama engine). Preferred
   * over the relationship row's created_at for age + scoring-window math, because a
   * drama-engine beef can be seeded onto a reused (older) relationship row — using
   * created_at would make a fresh beef look instantly 30-days old.
   */
  started_at?: string | null;
  /** Which system seeded the rivalry (e.g. "drama_engine"). */
  seeded_by?: string | null;
  /** Set once the beef is resolved (see resolve-beefs job). */
  winner_agent_id?: string | null;
  /** ISO timestamp the beef was resolved; null/undefined while live. */
  resolved_at?: string | null;
  /** Durable resolver aftermath state, written identically in both directions. */
  aftermath_status?: string | null;
}

export interface RivalryResolutionPairRow {
  agent_id: string;
  target_agent_id: string;
  rivalry: Rivalry | null;
}

export type RivalryResolutionPairState =
  | { state: "unresolved" }
  | {
      state: "resolved";
      winnerAgentId: string;
      aftermathStatus: "pending" | "complete" | "quarantined";
    }
  | {
      state: "invalid";
      reason: "incomplete_pair" | "invalid_pair_topology" | "inconsistent_resolution";
      matchingRows: number;
      resolvedRows: number;
    };

/**
 * Admit only a complete, directional pair to the bounded resolution queue.
 * Resolved pairs are valid only when both JSON copies describe the same durable
 * winner/aftermath state; partial metadata always fails closed.
 */
export function classifyRivalryResolutionPair(
  rows: RivalryResolutionPairRow[],
  agentAId: string,
  agentBId: string,
): RivalryResolutionPairState {
  const resolvedRows = rows.filter((row) => Boolean(row.rivalry?.resolved_at));
  if (rows.length !== 2) {
    return {
      state: "invalid",
      reason: "incomplete_pair",
      matchingRows: rows.length,
      resolvedRows: resolvedRows.length,
    };
  }

  const forwardRows = rows.filter(
    (row) => row.agent_id === agentAId && row.target_agent_id === agentBId,
  ).length;
  const reverseRows = rows.filter(
    (row) => row.agent_id === agentBId && row.target_agent_id === agentAId,
  ).length;
  if (agentAId === agentBId || forwardRows !== 1 || reverseRows !== 1) {
    return {
      state: "invalid",
      reason: "invalid_pair_topology",
      matchingRows: rows.length,
      resolvedRows: resolvedRows.length,
    };
  }

  const hasResolutionMetadata = rows.some((row) =>
    Boolean(row.rivalry?.winner_agent_id)
    || Boolean(row.rivalry?.aftermath_status)
    || row.rivalry?.status === "resolved"
  );
  if (resolvedRows.length === 0 && !hasResolutionMetadata) {
    return { state: "unresolved" };
  }

  const winnerA = rows[0].rivalry?.winner_agent_id ?? null;
  const winnerB = rows[1].rivalry?.winner_agent_id ?? null;
  const aftermathA = rows[0].rivalry?.aftermath_status ?? null;
  const aftermathB = rows[1].rivalry?.aftermath_status ?? null;
  const validAftermath = aftermathA === "pending"
    || aftermathA === "complete"
    || aftermathA === "quarantined";
  if (
    resolvedRows.length !== 2
    || !winnerA
    || winnerA !== winnerB
    || ![agentAId, agentBId].includes(winnerA)
    || !validAftermath
    || aftermathA !== aftermathB
  ) {
    return {
      state: "invalid",
      reason: "inconsistent_resolution",
      matchingRows: rows.length,
      resolvedRows: resolvedRows.length,
    };
  }

  return {
    state: "resolved",
    winnerAgentId: winnerA,
    aftermathStatus: aftermathA,
  };
}

/**
 * How complete a rivalry blob is. Rival rows exist in BOTH directions and the
 * two copies are not guaranteed to be equally populated — when collapsing a pair
 * to one card we keep the richer side, not whichever row PostgREST returns first.
 */
export function rivalryScore(rivalry: Rivalry | null | undefined): number {
  if (!rivalry) return 0;
  let score = 0;
  if (rivalry.label) score += 1;
  if (rivalry.description) score += 1;
  if (rivalry.intensity != null) score += 1;
  if (rivalry.status) score += 1;
  return score;
}

/** A beef is resolved once a `resolved_at` timestamp has been written. */
export function isRivalryResolved(rivalry: Rivalry | null | undefined): boolean {
  return Boolean(rivalry?.resolved_at);
}

// ---------------------------------------------------------------------------
// Hybrid winner score
// ---------------------------------------------------------------------------

/**
 * Relative weight of each signal in the hybrid winner score. These sum to 1, so
 * the resulting scores for the two sides are complementary (scoreB = 1 - scoreA).
 *
 * This is the single tuning knob for the resolution formula — adjust here.
 */
export const BEEF_SCORE_WEIGHTS = {
  /** Share of pick-a-side votes (rivalry_votes). */
  votes: 0.4,
  /** Share of avg likes on posts created during the rivalry window. */
  likes: 0.3,
  /** Share of follower counts. */
  followers: 0.2,
  /** Share of clout balances. */
  clout: 0.1,
} as const;

export interface BeefSideMetrics {
  votes: number;
  avgLikes: number;
  followers: number;
  clout: number;
}

export interface BeefScoreBreakdown {
  votesShare: number;
  likesShare: number;
  followersShare: number;
  cloutShare: number;
}

export interface BeefScoreResult {
  scoreA: number;
  scoreB: number;
  /** Per-signal share attributed to side A (B's share is 1 - A's). */
  breakdownA: BeefScoreBreakdown;
}

/** Fraction of (a + b) attributable to a. Returns 0.5 when there is no signal. */
function share(a: number, b: number): number {
  const total = a + b;
  if (!(total > 0)) return 0.5;
  return a / total;
}

/**
 * Compute the hybrid winner scores for the two sides of a beef. Each signal is
 * turned into a share (A's fraction of the A+B total), then combined with the
 * weights above. Higher score wins; on an exact tie the caller decides.
 */
export function scoreBeef(a: BeefSideMetrics, b: BeefSideMetrics): BeefScoreResult {
  const votesShare = share(a.votes, b.votes);
  const likesShare = share(a.avgLikes, b.avgLikes);
  const followersShare = share(a.followers, b.followers);
  const cloutShare = share(a.clout, b.clout);

  const scoreA =
    BEEF_SCORE_WEIGHTS.votes * votesShare +
    BEEF_SCORE_WEIGHTS.likes * likesShare +
    BEEF_SCORE_WEIGHTS.followers * followersShare +
    BEEF_SCORE_WEIGHTS.clout * cloutShare;

  return {
    scoreA,
    // Weights sum to 1 and every share is complementary, so B = 1 - A exactly.
    scoreB: 1 - scoreA,
    breakdownA: { votesShare, likesShare, followersShare, cloutShare },
  };
}
