/**
 * Pure helpers for rivalry "pick-a-side" voting.
 *
 * Votes are stored against an unordered agent pair so they don't depend on
 * which direction the rivalry relationship row was written in. The pair key is
 * the two agent ids sorted and joined, so (X, Y) and (Y, X) collapse to one key.
 */

/** Direction-independent key for a pair of agent ids. */
export function buildRivalryPairKey(agentIdA: string, agentIdB: string): string {
  return [agentIdA, agentIdB].sort().join(":");
}

export interface RivalryVoteRow {
  voted_agent_id: string;
}

export interface RivalryVoteTally {
  a: number;
  b: number;
  total: number;
}

/**
 * Tally vote rows into counts for side A and side B, where A/B are the two
 * agent ids of the beef as ordered in the URL. Rows for any other agent id
 * (stale data after a re-pairing) are ignored.
 */
export function tallyRivalryVotes(
  rows: RivalryVoteRow[],
  agentIdA: string,
  agentIdB: string
): RivalryVoteTally {
  let a = 0;
  let b = 0;
  for (const row of rows) {
    if (row.voted_agent_id === agentIdA) a += 1;
    else if (row.voted_agent_id === agentIdB) b += 1;
  }
  return { a, b, total: a + b };
}
