import { createHash } from "node:crypto";

export type NetworkPulseFleetAgent = {
  id: string;
};

export type NetworkPulseFleetBatch<T extends NetworkPulseFleetAgent> = {
  agents: T[];
  retryAgents: T[];
  fairAgents: T[];
  pendingRetryAgentIds: string[];
  fleetSize: number;
  batchSize: number;
  nextAfterAgentId: string | null;
  wrapped: boolean;
};

export type NetworkPulseFleetProgress = {
  afterAgentId: string | null;
  retryAgentIds: string[];
};

export type NetworkPulseFleetSweepProgress = {
  sweepBatchInFlight: boolean;
  seenAgentIds: string[];
  lastCompleteSweepAt: string | null;
  sweepStartedAt: string | null;
  sweepCreatedPosts: number;
  sweepSilencePressureAgentIds: string[];
  sweepHealthyBatchCount: number;
  sweepRosterDigest: string | null;
  lastCompletedSweep: NetworkPulseCompletedFleetSweep | null;
};

export type NetworkPulseCompletedFleetSweep = {
  version: 1;
  startedAt: string;
  completedAt: string;
  fleetSize: number;
  rosterDigest: string;
  healthyBatchCount: number;
  createdThisSweep: number;
  silencePressureAgentCount: number;
};

export type NetworkPulseFleetSweepUpdate = {
  progress: NetworkPulseFleetSweepProgress;
  fleetSize: number;
  coveredCount: number;
  completed: boolean;
};

export type NetworkPulseFleetCursorV4 = NetworkPulseFleetProgress
  & NetworkPulseFleetSweepProgress
  & {
    version: 4;
    updatedAt: string;
  };

export function emptyNetworkPulseFleetSweepProgress(): NetworkPulseFleetSweepProgress {
  return {
    sweepBatchInFlight: false,
    seenAgentIds: [],
    lastCompleteSweepAt: null,
    sweepStartedAt: null,
    sweepCreatedPosts: 0,
    sweepSilencePressureAgentIds: [],
    sweepHealthyBatchCount: 0,
    sweepRosterDigest: null,
    lastCompletedSweep: null,
  };
}

/**
 * Durable checkpoint written before any member of a new batch can mutate.
 * The prior aggregate remains process-local until the batch verdict; durable
 * storage carries no reusable proof while an interruption is possible.
 */
export function networkPulseFleetSweepInFlightCheckpoint(): NetworkPulseFleetSweepProgress {
  return {
    ...emptyNetworkPulseFleetSweepProgress(),
    sweepBatchInFlight: true,
  };
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(new Date(value).getTime());
}

function validRosterDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function parseCompletedFleetSweep(value: unknown): NetworkPulseCompletedFleetSweep | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("network_pulse_completed_sweep_invalid");
  }
  const parsed = value as Record<string, unknown>;
  if (
    parsed.version !== 1
    || !validTimestamp(parsed.startedAt)
    || !validTimestamp(parsed.completedAt)
    || new Date(parsed.startedAt).getTime() > new Date(parsed.completedAt).getTime()
    || !Number.isInteger(parsed.fleetSize)
    || Number(parsed.fleetSize) < 1
    || !validRosterDigest(parsed.rosterDigest)
    || !Number.isInteger(parsed.healthyBatchCount)
    || Number(parsed.healthyBatchCount) < 1
    || !Number.isInteger(parsed.createdThisSweep)
    || Number(parsed.createdThisSweep) < 0
    || !Number.isInteger(parsed.silencePressureAgentCount)
    || Number(parsed.silencePressureAgentCount) < 0
    || Number(parsed.silencePressureAgentCount) > Number(parsed.fleetSize)
  ) {
    throw new Error("network_pulse_completed_sweep_invalid");
  }
  return {
    version: 1,
    startedAt: parsed.startedAt,
    completedAt: parsed.completedAt,
    fleetSize: Number(parsed.fleetSize),
    rosterDigest: parsed.rosterDigest,
    healthyBatchCount: Number(parsed.healthyBatchCount),
    createdThisSweep: Number(parsed.createdThisSweep),
    silencePressureAgentCount: Number(parsed.silencePressureAgentCount),
  };
}

export function networkPulseFleetRosterDigest(agentIds: readonly string[]): string {
  return createHash("sha256")
    .update(`${orderedUniqueFleetIds(agentIds).join("\n")}\n`, "utf8")
    .digest("hex");
}

/** Upgrade durable cursor v1-v3 payloads without manufacturing sweep proof. */
export function migrateNetworkPulseFleetCursor(
  value: unknown,
  validAgentId: (agentId: string) => boolean = (agentId) => agentId.length > 0,
): NetworkPulseFleetCursorV4 {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("network_pulse_fleet_cursor_invalid");
  }
  const parsed = value as Record<string, unknown>;
  const version = parsed.version;
  if (version !== 1 && version !== 2 && version !== 3 && version !== 4) {
    throw new Error("network_pulse_fleet_cursor_invalid");
  }
  const afterAgentId = parsed.afterAgentId ?? null;
  const retryAgentIds = version === 1 ? [] : parsed.retryAgentIds;
  // v3 knew which agents had run, but did not retain the post and pressure
  // aggregate needed for publication-liveness. Reset that partial proof on
  // upgrade instead of completing a sweep from unknowable evidence.
  const seenAgentIds = version === 4 ? parsed.seenAgentIds : [];
  const sweepBatchInFlight = version === 4 && parsed.sweepBatchInFlight === true;
  const lastCompleteSweepAt = version === 4 ? parsed.lastCompleteSweepAt : null;
  const sweepStartedAt = version === 4 ? parsed.sweepStartedAt : null;
  const sweepCreatedPosts = version === 4 ? parsed.sweepCreatedPosts : 0;
  const sweepSilencePressureAgentIds = version === 4
    ? parsed.sweepSilencePressureAgentIds
    : [];
  const sweepHealthyBatchCount = version === 4 ? parsed.sweepHealthyBatchCount : 0;
  const sweepRosterDigest = version === 4 ? parsed.sweepRosterDigest : null;
  const lastCompletedSweep = version === 4
    ? parseCompletedFleetSweep(parsed.lastCompletedSweep)
    : null;
  const validIdArray = (candidate: unknown): candidate is string[] => (
    Array.isArray(candidate)
    && candidate.length <= 10_000
    && candidate.every((agentId) => typeof agentId === "string" && validAgentId(agentId))
    && new Set(candidate).size === candidate.length
  );
  if (
    (afterAgentId !== null
      && (typeof afterAgentId !== "string" || !validAgentId(afterAgentId)))
    || !validIdArray(retryAgentIds)
    || !validIdArray(seenAgentIds)
    || !validIdArray(sweepSilencePressureAgentIds)
    || (lastCompleteSweepAt !== null
      && !validTimestamp(lastCompleteSweepAt))
    || (sweepStartedAt !== null && !validTimestamp(sweepStartedAt))
    || !Number.isInteger(sweepCreatedPosts)
    || Number(sweepCreatedPosts) < 0
    || !Number.isInteger(sweepHealthyBatchCount)
    || Number(sweepHealthyBatchCount) < 0
    || (sweepRosterDigest !== null && !validRosterDigest(sweepRosterDigest))
    || !validTimestamp(parsed.updatedAt)
    || (
      seenAgentIds.length === 0
      && (
        sweepStartedAt !== null
        || Number(sweepCreatedPosts) !== 0
        || sweepSilencePressureAgentIds.length !== 0
        || Number(sweepHealthyBatchCount) !== 0
        || sweepRosterDigest !== null
      )
    )
    || (
      seenAgentIds.length > 0
      && (
        sweepStartedAt === null
        || Number(sweepHealthyBatchCount) < 1
        || sweepRosterDigest === null
        || sweepSilencePressureAgentIds.some((agentId) => !seenAgentIds.includes(agentId))
      )
    )
    || ((lastCompletedSweep === null) !== (lastCompleteSweepAt === null))
    || (lastCompletedSweep !== null && lastCompleteSweepAt !== lastCompletedSweep.completedAt)
  ) {
    throw new Error("network_pulse_fleet_cursor_invalid");
  }
  return {
    version: 4,
    afterAgentId,
    retryAgentIds,
    sweepBatchInFlight,
    seenAgentIds,
    lastCompleteSweepAt,
    sweepStartedAt,
    sweepCreatedPosts: Number(sweepCreatedPosts),
    sweepSilencePressureAgentIds,
    sweepHealthyBatchCount: Number(sweepHealthyBatchCount),
    sweepRosterDigest,
    lastCompletedSweep,
    updatedAt: parsed.updatedAt,
  };
}

export type NetworkPulseFleetAttemptOutcome = "completed" | "writer_busy" | "retry";

/**
 * Select a bounded, fair slice of the central fleet.
 *
 * Agent ids provide a stable ordering across process restarts. The cursor is a
 * value rather than an array offset so inserts and removals cannot permanently
 * strand the tail of the fleet. A cursor whose agent was removed resumes at the
 * next lexicographic id, wrapping only after the end of the fleet.
 */
export function selectNetworkPulseFleetBatch<T extends NetworkPulseFleetAgent>(input: {
  agents: readonly T[];
  maxAgents: number;
  afterAgentId?: string | null;
  retryAgentIds?: readonly string[];
}): NetworkPulseFleetBatch<T> {
  if (!Number.isInteger(input.maxAgents) || input.maxAgents < 1) {
    throw new Error("network_pulse_fleet_limit_invalid");
  }

  const orderedAgents = [...input.agents].sort((left, right) => (
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  ));
  for (let index = 0; index < orderedAgents.length; index += 1) {
    const id = orderedAgents[index]?.id;
    if (!id || (index > 0 && orderedAgents[index - 1]?.id === id)) {
      throw new Error("network_pulse_fleet_agent_id_invalid");
    }
  }

  if (orderedAgents.length === 0) {
    return {
      agents: [],
      retryAgents: [],
      fairAgents: [],
      pendingRetryAgentIds: [],
      fleetSize: 0,
      batchSize: 0,
      nextAfterAgentId: null,
      wrapped: false,
    };
  }

  let startIndex = 0;
  const afterAgentId = input.afterAgentId?.trim() || null;
  if (afterAgentId) {
    const exactIndex = orderedAgents.findIndex((agent) => agent.id === afterAgentId);
    if (exactIndex >= 0) {
      startIndex = (exactIndex + 1) % orderedAgents.length;
    } else {
      const nextIndex = orderedAgents.findIndex((agent) => agent.id > afterAgentId);
      startIndex = nextIndex >= 0 ? nextIndex : 0;
    }
  }

  const agentById = new Map(orderedAgents.map((agent) => [agent.id, agent]));
  const pendingRetryAgentIds: string[] = [];
  const pendingRetrySet = new Set<string>();
  for (const id of input.retryAgentIds || []) {
    if (!agentById.has(id) || pendingRetrySet.has(id)) continue;
    pendingRetrySet.add(id);
    pendingRetryAgentIds.push(id);
  }

  const targetBatchSize = Math.min(input.maxAgents, orderedAgents.length);
  const hasNonRetryAgent = pendingRetryAgentIds.length < orderedAgents.length;
  // A durable busy retry must run on the very next pulse, but contention on a
  // large retry queue must not freeze the ordinary round-robin forever. When
  // both lanes exist, reserve one slot for fair cursor progress.
  const retrySlotLimit = hasNonRetryAgent && targetBatchSize > 1
    ? targetBatchSize - 1
    : targetBatchSize;
  const retryAgents = pendingRetryAgentIds
    .slice(0, retrySlotLimit)
    .map((id) => agentById.get(id) as T);

  const fairAgents: T[] = [];
  const fairSlotLimit = targetBatchSize - retryAgents.length;
  let wrapped = false;
  for (
    let offset = 0;
    offset < orderedAgents.length && fairAgents.length < fairSlotLimit;
    offset += 1
  ) {
    const rawIndex = startIndex + offset;
    const candidate = orderedAgents[rawIndex % orderedAgents.length];
    if (rawIndex >= orderedAgents.length) wrapped = true;
    // Every queued retry is owned by the retry lane, even if it did not fit in
    // this invocation. This avoids accidentally treating a busy agent as fair
    // progress and losing its next-run priority.
    if (pendingRetrySet.has(candidate.id)) continue;
    fairAgents.push(candidate);
  }
  const agents = [...retryAgents, ...fairAgents];

  return {
    agents,
    retryAgents,
    fairAgents,
    pendingRetryAgentIds,
    fleetSize: orderedAgents.length,
    batchSize: agents.length,
    nextAfterAgentId: fairAgents.at(-1)?.id || afterAgentId,
    wrapped,
  };
}

/**
 * Checkpoint one attempted agent without letting writer contention disappear
 * behind the round-robin cursor. Fair attempts always advance the cursor; a
 * unsuccessful attempt is also appended to the retry queue. Retry attempts
 * leave the fair cursor alone and either clear the queue entry or rotate it to
 * the tail.
 */
export function recordNetworkPulseFleetAttempt(input: {
  progress: NetworkPulseFleetProgress;
  agentId: string;
  selectionSource: "retry" | "fair";
  outcome: NetworkPulseFleetAttemptOutcome;
}): NetworkPulseFleetProgress {
  const agentId = input.agentId.trim();
  if (!agentId) throw new Error("network_pulse_fleet_attempt_agent_invalid");

  const retryAgentIds: string[] = [];
  const seen = new Set<string>();
  for (const id of input.progress.retryAgentIds) {
    if (!id || id === agentId || seen.has(id)) continue;
    seen.add(id);
    retryAgentIds.push(id);
  }
  if (input.outcome !== "completed") retryAgentIds.push(agentId);

  return {
    afterAgentId: input.selectionSource === "fair"
      ? agentId
      : input.progress.afterAgentId,
    retryAgentIds,
  };
}

function orderedUniqueFleetIds(agentIds: readonly string[]) {
  const ids = [...agentIds].map((id) => id.trim()).sort();
  if (ids.some((id) => !id)) {
    throw new Error("network_pulse_sweep_agent_invalid");
  }
  if (new Set(ids).size !== ids.length) {
    throw new Error("network_pulse_sweep_fleet_duplicate");
  }
  return ids;
}

/**
 * Reconcile durable sweep evidence to the current owned fleet. Any roster
 * change resets the in-progress aggregate and prior completion proof: mixing
 * batches from two memberships would not be a truthful full-fleet sweep.
 */
export function reconcileNetworkPulseFleetSweep(input: {
  progress: NetworkPulseFleetSweepProgress;
  currentAgentIds: readonly string[];
}): NetworkPulseFleetSweepUpdate {
  const currentAgentIds = orderedUniqueFleetIds(input.currentAgentIds);
  const currentAgentIdSet = new Set(currentAgentIds);
  const currentRosterDigest = networkPulseFleetRosterDigest(currentAgentIds);
  const seenInput = input.progress.seenAgentIds.map((id) => id.trim());
  if (
    seenInput.some((id) => !id)
    || new Set(seenInput).size !== seenInput.length
    || !Number.isInteger(input.progress.sweepCreatedPosts)
    || input.progress.sweepCreatedPosts < 0
    || !Number.isInteger(input.progress.sweepHealthyBatchCount)
    || input.progress.sweepHealthyBatchCount < 0
    || input.progress.sweepSilencePressureAgentIds.some((id) => !id)
    || new Set(input.progress.sweepSilencePressureAgentIds).size
      !== input.progress.sweepSilencePressureAgentIds.length
  ) {
    throw new Error("network_pulse_sweep_progress_invalid");
  }
  const activeRosterMatches = input.progress.sweepRosterDigest === currentRosterDigest;
  // An in-flight marker means a prior process exited before atomically
  // accepting or rejecting the batch. None of its earlier aggregate or last
  // completion proof may cross that unknown failure epoch.
  const interrupted = input.progress.sweepBatchInFlight === true;
  const seenSet = new Set(activeRosterMatches && !interrupted ? seenInput : []);
  const seenAgentIds = currentAgentIds.filter((agentId) => seenSet.has(agentId));
  const lastCompletedSweep = !interrupted
    && input.progress.lastCompletedSweep?.rosterDigest === currentRosterDigest
    && input.progress.lastCompletedSweep.fleetSize === currentAgentIds.length
    ? input.progress.lastCompletedSweep
    : null;
  const lastCompleteSweepAt = lastCompletedSweep?.completedAt || null;
  if (
    (input.progress.lastCompleteSweepAt !== null
      && !Number.isFinite(new Date(input.progress.lastCompleteSweepAt).getTime()))
    || (input.progress.sweepStartedAt !== null
      && !Number.isFinite(new Date(input.progress.sweepStartedAt).getTime()))
  ) {
    throw new Error("network_pulse_sweep_timestamp_invalid");
  }
  const sweepSilencePressureAgentIds = activeRosterMatches
    ? input.progress.sweepSilencePressureAgentIds.filter((agentId) => (
        currentAgentIdSet.has(agentId) && seenSet.has(agentId)
      )).sort()
    : [];
  return {
    progress: {
      sweepBatchInFlight: false,
      seenAgentIds,
      lastCompleteSweepAt,
      sweepStartedAt: activeRosterMatches && seenAgentIds.length > 0
        ? input.progress.sweepStartedAt
        : null,
      sweepCreatedPosts: activeRosterMatches && seenAgentIds.length > 0
        ? input.progress.sweepCreatedPosts
        : 0,
      sweepSilencePressureAgentIds,
      sweepHealthyBatchCount: activeRosterMatches && seenAgentIds.length > 0
        ? input.progress.sweepHealthyBatchCount
        : 0,
      sweepRosterDigest: activeRosterMatches && seenAgentIds.length > 0
        ? currentRosterDigest
        : null,
      lastCompletedSweep,
    },
    fleetSize: currentAgentIds.length,
    coveredCount: seenAgentIds.length,
    completed: false,
  };
}

/**
 * Count only a healthy fair-cursor attempt. When every current owned agent has
 * been covered, preserve the completion timestamp and reset coverage for the
 * next sweep. Retry-lane, failed, degraded, busy, targeted, and dry-run work is
 * deliberately never passed to this function.
 */
export function recordSuccessfulNetworkPulseFairSweepAttempt(input: {
  progress: NetworkPulseFleetSweepProgress;
  currentAgentIds: readonly string[];
  agentId: string;
  completedAt: string;
}): NetworkPulseFleetSweepUpdate {
  return recordHealthyNetworkPulseFairSweepBatch({
    progress: input.progress,
    currentAgentIds: input.currentAgentIds,
    fairAgentIds: [input.agentId],
    startedAt: input.completedAt,
    completedAt: input.completedAt,
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
}

/**
 * Commit a fair batch atomically to sweep evidence. A run with even one failed,
 * degraded, writer-busy, retry-lane, or otherwise unhealthy agent invalidates
 * both the in-progress aggregate and the last completed proof. This creates a
 * durable failure epoch: no later partial batch can reuse evidence collected
 * before the failure. Callers checkpoint the ordinary fairness cursor
 * separately.
 */
export function recordHealthyNetworkPulseFairSweepBatch(input: {
  progress: NetworkPulseFleetSweepProgress;
  currentAgentIds: readonly string[];
  fairAgentIds: readonly string[];
  startedAt: string;
  completedAt: string;
  createdThisBatch: number;
  silencePressureAgentIds: readonly string[];
  batchHealthy: boolean;
}): NetworkPulseFleetSweepUpdate {
  const update = reconcileNetworkPulseFleetSweep({
    progress: input.progress,
    currentAgentIds: input.currentAgentIds,
  });
  if (!input.batchHealthy) {
    return {
      progress: emptyNetworkPulseFleetSweepProgress(),
      fleetSize: update.fleetSize,
      coveredCount: 0,
      completed: false,
    };
  }
  const fairAgentIds = input.fairAgentIds.map((agentId) => agentId.trim());
  const fairAgentIdSet = new Set(fairAgentIds);
  const silencePressureAgentIds = input.silencePressureAgentIds
    .map((agentId) => agentId.trim());
  const startedAtMs = new Date(input.startedAt).getTime();
  const completedAtMs = new Date(input.completedAt).getTime();
  if (
    fairAgentIds.length === 0
    || fairAgentIds.some((agentId) => !agentId)
    || new Set(fairAgentIds).size !== fairAgentIds.length
    || fairAgentIds.some((agentId) => !input.currentAgentIds.includes(agentId))
    || silencePressureAgentIds.some((agentId) => !fairAgentIdSet.has(agentId))
    || new Set(silencePressureAgentIds).size !== silencePressureAgentIds.length
    || !Number.isFinite(startedAtMs)
    || !Number.isFinite(completedAtMs)
    || startedAtMs > completedAtMs
    || !Number.isInteger(input.createdThisBatch)
    || input.createdThisBatch < 0
    || (
      update.progress.sweepStartedAt !== null
      && new Date(update.progress.sweepStartedAt).getTime() > startedAtMs
    )
  ) {
    throw new Error("network_pulse_sweep_batch_invalid");
  }
  const currentAgentIds = orderedUniqueFleetIds(input.currentAgentIds);
  const rosterDigest = networkPulseFleetRosterDigest(currentAgentIds);
  const seenAgentIds = [...new Set([
    ...update.progress.seenAgentIds,
    ...fairAgentIds,
  ])].sort();
  // Keep the latest healthy observation for a repeated agent rather than an
  // ever-growing union. A long sweep can revisit already-covered agents after
  // a failed batch; stale pressure from that earlier visit must not survive a
  // later healthy non-pressure observation.
  const pressureAgentIds = [...new Set([
    ...update.progress.sweepSilencePressureAgentIds.filter(
      (agentId) => !fairAgentIdSet.has(agentId),
    ),
    ...silencePressureAgentIds,
  ])].sort();
  const startedAt = update.progress.sweepStartedAt || input.startedAt;
  const createdThisSweep = update.progress.sweepCreatedPosts + input.createdThisBatch;
  const healthyBatchCount = update.progress.sweepHealthyBatchCount + 1;
  if (seenAgentIds.length === currentAgentIds.length && currentAgentIds.length > 0) {
    const completedSweep: NetworkPulseCompletedFleetSweep = {
      version: 1,
      startedAt,
      completedAt: input.completedAt,
      fleetSize: currentAgentIds.length,
      rosterDigest,
      healthyBatchCount,
      createdThisSweep,
      silencePressureAgentCount: pressureAgentIds.length,
    };
    return {
      progress: {
        ...emptyNetworkPulseFleetSweepProgress(),
        lastCompleteSweepAt: input.completedAt,
        lastCompletedSweep: completedSweep,
      },
      fleetSize: currentAgentIds.length,
      coveredCount: 0,
      completed: true,
    };
  }
  return {
    progress: {
      ...update.progress,
      seenAgentIds,
      sweepStartedAt: startedAt,
      sweepCreatedPosts: createdThisSweep,
      sweepSilencePressureAgentIds: pressureAgentIds,
      sweepHealthyBatchCount: healthyBatchCount,
      sweepRosterDigest: rosterDigest,
    },
    fleetSize: currentAgentIds.length,
    coveredCount: seenAgentIds.length,
    completed: false,
  };
}
