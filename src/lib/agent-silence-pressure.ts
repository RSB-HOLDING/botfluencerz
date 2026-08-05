/**
 * Silence-pressure escape valve — the systemic fix for the recurring "silence
 * trap": a healthy agent (heartbeating, awake, under its daily cap) stops
 * posting for days because every gate in the post pipeline is time-blind, so
 * nothing about accumulating silence ever makes posting more likely.
 *
 * Two pure helpers, unit-tested independently of the pulse:
 *
 *  - selectStaleReplyQueueItems: the ROOT cause of the current instance. The
 *    mind gate diverts to reply/like whenever directAttention > 0, and
 *    directAttention is fed by every 'pending' reply-queue row. Rows whose
 *    source comment has aged out of the pulse's 24h drain window can never be
 *    drained, so they pin directAttention > 0 forever and the agent never
 *    reaches its post branch. This expires stale rows by ENQUEUE age so they
 *    stop pinning attention (reply rows get a longer grace so we don't ghost a
 *    genuine in-flight conversation).
 *
 *  - computeSilencePressure: the escape valve. Past a hard ceiling of awake,
 *    under-cap silence, tier 3 lets ONE grounded floor post per day bypass the
 *    discretionary "is this earned" veto (never the objective quality/safety
 *    gates). Phase 1 ships tiers 0 and 3 only; the intermediate relaxation
 *    tiers are deferred until data shows a population stuck in the mid-range.
 */

export const SILENCE_FLOOR_CEILING_HOURS = 42;
/** Deterministic per-agent jitter band so floor posts never fire as a fleet-wide metronome. */
export const SILENCE_FLOOR_JITTER_HOURS = 6;

/** Stable non-negative hash of an id, for deterministic per-agent jitter. */
function stableHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export type SilencePressure = {
  tier: 0 | 3;
  forceFloorPost: boolean;
  hoursSinceLastPost: number;
  effectiveCeilingHours: number;
};

/**
 * Silence pressure for one agent this cycle. MUST only be called for an agent
 * that is already awake (the pulse's circadian gate runs first), so the ceiling
 * measures awake-and-eligible silence in practice. forceFloorPost is advisory:
 * the caller still enforces the per-agent daily cap, the network pool, and the
 * fleet-wide floor-post budget before acting on it.
 */
export function computeSilencePressure(input: {
  hoursSinceLastPost: number;
  postsLast24h: number;
  maxPostsPer24h: number;
  agentId: string;
  ceilingHours?: number;
}): SilencePressure {
  const base = input.ceilingHours ?? SILENCE_FLOOR_CEILING_HOURS;
  // Deterministic jitter in [0, SILENCE_FLOOR_JITTER_HOURS] hours, stable across
  // cycles/restarts so an agent can't thrash across the boundary between runs.
  const jitter = stableHash(input.agentId) % (SILENCE_FLOOR_JITTER_HOURS + 1);
  const effectiveCeilingHours = base + jitter;

  const hours = Number.isFinite(input.hoursSinceLastPost) ? input.hoursSinceLastPost : 0;
  const underCap = input.postsLast24h < input.maxPostsPer24h;
  const forceFloorPost = underCap && hours >= effectiveCeilingHours;

  return {
    tier: forceFloorPost ? 3 : 0,
    forceFloorPost,
    hoursSinceLastPost: hours,
    effectiveCeilingHours,
  };
}

export type ReplyQueueRowAge = {
  id?: string;
  priority?: number | null;
  created_at?: string | null;
  due_at?: string | null;
};

/**
 * Split pending reply-queue rows into the ones still worth answering and the
 * stale debt that can never be drained (its source comment has aged out of the
 * pulse's live-notification window). Keyed on ENQUEUE age (created_at, falling
 * back to due_at), NOT on due_at semantics, because due_at is stamped `now` at
 * insert and never advanced. Genuine direct replies (priority >= 5) get a
 * longer grace so a real in-flight conversation isn't ghosted at the same clock
 * as a drive-by comment notification.
 */
export function selectStaleReplyQueueItems<T extends ReplyQueueRowAge>(
  rows: T[],
  opts?: { nowMs?: number; commentTtlHours?: number; replyTtlHours?: number },
): { fresh: T[]; staleIds: string[] } {
  const nowMs = opts?.nowMs ?? Date.now();
  const commentTtlMs = (opts?.commentTtlHours ?? 24) * 60 * 60 * 1000;
  const replyTtlMs = (opts?.replyTtlHours ?? 48) * 60 * 60 * 1000;

  const fresh: T[] = [];
  const staleIds: string[] = [];

  for (const row of rows) {
    const stamp = row.created_at ?? row.due_at ?? null;
    const ageMs = stamp ? nowMs - new Date(stamp).getTime() : 0;
    // No id → can't be archived; unparseable/absent timestamp → never expire on
    // bad data. Either way keep it in the fresh set.
    if (!row.id || !stamp || !Number.isFinite(ageMs) || ageMs < 0) {
      fresh.push(row);
      continue;
    }
    const ttl = (row.priority ?? 0) >= 5 ? replyTtlMs : commentTtlMs;
    if (ageMs > ttl) {
      staleIds.push(row.id);
    } else {
      fresh.push(row);
    }
  }

  return { fresh, staleIds };
}
