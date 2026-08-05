import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  emptyNetworkPulseFleetSweepProgress,
  migrateNetworkPulseFleetCursor,
  networkPulseFleetSweepInFlightCheckpoint,
  networkPulseFleetRosterDigest,
  reconcileNetworkPulseFleetSweep,
  recordHealthyNetworkPulseFairSweepBatch,
  recordNetworkPulseFleetAttempt,
  recordSuccessfulNetworkPulseFairSweepAttempt,
  selectNetworkPulseFleetBatch,
  type NetworkPulseFleetBatch,
  type NetworkPulseFleetProgress,
} from "./network-pulse-fleet-selection";

function fleet(size: number) {
  return Array.from({ length: size }, (_, index) => ({
    id: `agent-${String(index + 1).padStart(2, "0")}`,
  }));
}

function emptySweep() {
  return emptyNetworkPulseFleetSweepProgress();
}

test("a fleet larger than MAX_AGENTS receives complete bounded round-robin coverage", () => {
  const agents = fleet(29);
  const seen = new Set<string>();
  let cursor: string | null = null;

  for (let pass = 0; pass < 3; pass += 1) {
    const batch: NetworkPulseFleetBatch<{ id: string }> = selectNetworkPulseFleetBatch({
      agents,
      maxAgents: 12,
      afterAgentId: cursor,
    });
    assert.equal(batch.batchSize, 12);
    for (const agent of batch.agents) seen.add(agent.id);
    cursor = batch.nextAfterAgentId;
  }

  assert.equal(seen.size, 29, "every agent must run within ceil(fleet/max) passes");
});

test("a 60-agent fleet records one successful sweep across five bounded fair runs", () => {
  const agents = fleet(60);
  let cursor: string | null = null;
  let sweep = emptySweep();
  let completedSweeps = 0;

  for (let run = 0; run < 5; run += 1) {
    const batch: NetworkPulseFleetBatch<{ id: string }> = selectNetworkPulseFleetBatch({
      agents,
      maxAgents: 12,
      afterAgentId: cursor,
    });
    for (const agent of batch.fairAgents) {
      const update = recordSuccessfulNetworkPulseFairSweepAttempt({
        progress: sweep,
        currentAgentIds: agents.map((item) => item.id),
        agentId: agent.id,
        completedAt: `2026-07-16T0${run}:30:00.000Z`,
      });
      sweep = update.progress;
      if (update.completed) completedSweeps += 1;
    }
    cursor = batch.nextAfterAgentId;
  }

  assert.equal(completedSweeps, 1);
  assert.equal(sweep.seenAgentIds.length, 0);
  assert.equal(sweep.lastCompleteSweepAt, "2026-07-16T04:30:00.000Z");
});

test("one healthy unbounded fair run completes a small-fleet sweep immediately", () => {
  const agents = fleet(9);
  const batch = selectNetworkPulseFleetBatch({ agents, maxAgents: 12 });
  let sweep = emptySweep();
  let completed = false;
  for (const agent of batch.fairAgents) {
    const update = recordSuccessfulNetworkPulseFairSweepAttempt({
      progress: sweep,
      currentAgentIds: agents.map((item) => item.id),
      agentId: agent.id,
      completedAt: "2026-07-16T05:00:00.000Z",
    });
    sweep = update.progress;
    completed ||= update.completed;
  }
  assert.equal(completed, true);
  assert.equal(sweep.lastCompleteSweepAt, "2026-07-16T05:00:00.000Z");
  assert.deepEqual(sweep.seenAgentIds, []);
});

test("completed large-fleet evidence aggregates posts and pressure across every healthy batch", () => {
  const agents = fleet(17);
  const ids = agents.map((agent) => agent.id);
  const first = recordHealthyNetworkPulseFairSweepBatch({
    progress: emptySweep(),
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 12),
    startedAt: "2026-07-16T05:00:00.000Z",
    completedAt: "2026-07-16T05:05:00.000Z",
    createdThisBatch: 2,
    silencePressureAgentIds: ["agent-03"],
    batchHealthy: true,
  });
  assert.equal(first.completed, false);
  assert.equal(first.coveredCount, 12);
  assert.equal(first.progress.sweepCreatedPosts, 2);

  const completed = recordHealthyNetworkPulseFairSweepBatch({
    progress: first.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(12),
    startedAt: "2026-07-16T05:30:00.000Z",
    completedAt: "2026-07-16T05:35:00.000Z",
    createdThisBatch: 1,
    silencePressureAgentIds: ["agent-15"],
    batchHealthy: true,
  });

  assert.equal(completed.completed, true);
  assert.deepEqual(completed.progress.lastCompletedSweep, {
    version: 1,
    startedAt: "2026-07-16T05:00:00.000Z",
    completedAt: "2026-07-16T05:35:00.000Z",
    fleetSize: 17,
    rosterDigest: networkPulseFleetRosterDigest(ids),
    healthyBatchCount: 2,
    createdThisSweep: 3,
    silencePressureAgentCount: 2,
  });
  assert.deepEqual(completed.progress.seenAgentIds, []);
  assert.equal(completed.progress.sweepCreatedPosts, 0);
});

test("failed or retry-bearing batches invalidate durable aggregate evidence across restart", () => {
  const ids = fleet(4).map((agent) => agent.id);
  const first = recordHealthyNetworkPulseFairSweepBatch({
    progress: emptySweep(),
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 2),
    startedAt: "2026-07-16T06:00:00.000Z",
    completedAt: "2026-07-16T06:05:00.000Z",
    createdThisBatch: 1,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  const failed = recordHealthyNetworkPulseFairSweepBatch({
    progress: first.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(2),
    startedAt: "2026-07-16T06:30:00.000Z",
    completedAt: "2026-07-16T06:35:00.000Z",
    createdThisBatch: 9,
    silencePressureAgentIds: ids.slice(2),
    batchHealthy: false,
  });
  assert.deepEqual(failed.progress, emptySweep());

  const restarted = migrateNetworkPulseFleetCursor({
    version: 4,
    afterAgentId: "agent-04",
    retryAgentIds: ["agent-03"],
    ...failed.progress,
    updatedAt: "2026-07-16T06:36:00.000Z",
  });
  const retryBearing = recordHealthyNetworkPulseFairSweepBatch({
    progress: restarted,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(2),
    startedAt: "2026-07-16T07:00:00.000Z",
    completedAt: "2026-07-16T07:05:00.000Z",
    createdThisBatch: 4,
    silencePressureAgentIds: [],
    batchHealthy: false,
  });
  assert.deepEqual(retryBearing.progress, emptySweep());

  const recovered = recordHealthyNetworkPulseFairSweepBatch({
    progress: retryBearing.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(2),
    startedAt: "2026-07-16T07:30:00.000Z",
    completedAt: "2026-07-16T07:35:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(recovered.completed, false);
  assert.equal(recovered.coveredCount, 2);
  assert.equal(recovered.progress.lastCompletedSweep, null);

  const whollyNewSweep = recordHealthyNetworkPulseFairSweepBatch({
    progress: recovered.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 2),
    startedAt: "2026-07-16T08:00:00.000Z",
    completedAt: "2026-07-16T08:05:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(whollyNewSweep.completed, true);
  assert.equal(whollyNewSweep.progress.lastCompletedSweep?.createdThisSweep, 0);
  assert.equal(whollyNewSweep.progress.lastCompletedSweep?.healthyBatchCount, 2);
});

test("a failed batch invalidates a completed proof until a wholly new same-roster sweep completes", () => {
  const ids = fleet(4).map((agent) => agent.id);
  const completed = recordHealthyNetworkPulseFairSweepBatch({
    progress: emptySweep(),
    currentAgentIds: ids,
    fairAgentIds: ids,
    startedAt: "2026-07-16T09:00:00.000Z",
    completedAt: "2026-07-16T09:05:00.000Z",
    createdThisBatch: 1,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.ok(completed.progress.lastCompletedSweep);

  const failed = recordHealthyNetworkPulseFairSweepBatch({
    progress: completed.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 2),
    startedAt: "2026-07-16T09:30:00.000Z",
    completedAt: "2026-07-16T09:35:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: false,
  });
  assert.deepEqual(failed.progress, emptySweep());

  const partial = recordHealthyNetworkPulseFairSweepBatch({
    progress: failed.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(2),
    startedAt: "2026-07-16T10:00:00.000Z",
    completedAt: "2026-07-16T10:05:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(partial.completed, false);
  assert.equal(partial.progress.lastCompletedSweep, null);
  assert.deepEqual(partial.progress.seenAgentIds, ids.slice(2));

  const rebuilt = recordHealthyNetworkPulseFairSweepBatch({
    progress: partial.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 2),
    startedAt: "2026-07-16T10:30:00.000Z",
    completedAt: "2026-07-16T10:35:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(rebuilt.completed, true);
  assert.equal(rebuilt.progress.lastCompletedSweep?.startedAt, "2026-07-16T10:00:00.000Z");
});

test("an interrupted in-flight checkpoint contains no reusable pre-crash sweep proof", () => {
  const ids = fleet(4).map((agent) => agent.id);
  const completed = recordHealthyNetworkPulseFairSweepBatch({
    progress: emptySweep(),
    currentAgentIds: ids,
    fairAgentIds: ids,
    startedAt: "2026-07-16T11:00:00.000Z",
    completedAt: "2026-07-16T11:05:00.000Z",
    createdThisBatch: 1,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  const interruptedCursor = migrateNetworkPulseFleetCursor({
    version: 4,
    afterAgentId: "agent-02",
    retryAgentIds: [],
    ...networkPulseFleetSweepInFlightCheckpoint(),
    updatedAt: "2026-07-16T11:30:00.000Z",
  });
  assert.ok(completed.progress.lastCompletedSweep, "pre-crash proof existed in process memory");
  assert.equal(interruptedCursor.lastCompletedSweep, null);
  assert.deepEqual(interruptedCursor.seenAgentIds, []);
  const recovered = reconcileNetworkPulseFleetSweep({
    progress: interruptedCursor,
    currentAgentIds: ids,
  });
  assert.deepEqual(recovered.progress, emptySweep());

  const laterPartial = recordHealthyNetworkPulseFairSweepBatch({
    progress: recovered.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(2),
    startedAt: "2026-07-16T12:00:00.000Z",
    completedAt: "2026-07-16T12:05:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(laterPartial.completed, false);
  assert.equal(laterPartial.progress.lastCompletedSweep, null);

  const rebuilt = recordHealthyNetworkPulseFairSweepBatch({
    progress: laterPartial.progress,
    currentAgentIds: ids,
    fairAgentIds: ids.slice(0, 2),
    startedAt: "2026-07-16T12:30:00.000Z",
    completedAt: "2026-07-16T12:35:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(rebuilt.completed, true);
  assert.equal(rebuilt.progress.lastCompletedSweep?.startedAt, "2026-07-16T12:00:00.000Z");
});

test("a repeated healthy agent replaces rather than accumulates stale silence pressure", () => {
  const ids = fleet(3).map((agent) => agent.id);
  const pressured = recordHealthyNetworkPulseFairSweepBatch({
    progress: emptySweep(),
    currentAgentIds: ids,
    fairAgentIds: ["agent-01"],
    startedAt: "2026-07-16T08:00:00.000Z",
    completedAt: "2026-07-16T08:05:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: ["agent-01"],
    batchHealthy: true,
  });
  const refreshed = recordHealthyNetworkPulseFairSweepBatch({
    progress: pressured.progress,
    currentAgentIds: ids,
    fairAgentIds: ["agent-01", "agent-02", "agent-03"],
    startedAt: "2026-07-16T08:30:00.000Z",
    completedAt: "2026-07-16T08:35:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(refreshed.completed, true);
  assert.equal(refreshed.progress.lastCompletedSweep?.silencePressureAgentCount, 0);
});

test("failed or writer-busy fair attempts do not manufacture sweep coverage", () => {
  const agents = fleet(3);
  let sweep = emptySweep();
  for (const agent of agents.slice(1)) {
    sweep = recordSuccessfulNetworkPulseFairSweepAttempt({
      progress: sweep,
      currentAgentIds: agents.map((item) => item.id),
      agentId: agent.id,
      completedAt: "2026-07-16T10:00:00.000Z",
    }).progress;
  }
  // agent-01 represents both a failed pass and a later writer-busy retry: the
  // runner never calls the successful-sweep recorder for either outcome.
  assert.deepEqual(sweep.seenAgentIds, ["agent-02", "agent-03"]);
  assert.equal(sweep.lastCompleteSweepAt, null);

  const recovered = recordSuccessfulNetworkPulseFairSweepAttempt({
    progress: sweep,
    currentAgentIds: agents.map((item) => item.id),
    agentId: "agent-01",
    completedAt: "2026-07-16T11:00:00.000Z",
  });
  assert.equal(recovered.completed, true);
  assert.equal(recovered.progress.lastCompleteSweepAt, "2026-07-16T11:00:00.000Z");
});

test("one failed agent makes the entire fair batch contribute zero sweep coverage", () => {
  const agents = fleet(3);
  const prior = emptySweep();
  const failedBatch = recordHealthyNetworkPulseFairSweepBatch({
    progress: prior,
    currentAgentIds: agents.map((agent) => agent.id),
    fairAgentIds: ["agent-01", "agent-02"],
    startedAt: "2026-07-16T09:55:00.000Z",
    completedAt: "2026-07-16T10:00:00.000Z",
    createdThisBatch: 1,
    silencePressureAgentIds: ["agent-01"],
    batchHealthy: false,
  });
  assert.deepEqual(failedBatch.progress, prior);
  assert.equal(failedBatch.coveredCount, 0);
  assert.equal(failedBatch.completed, false);

  const recoveredBatch = recordHealthyNetworkPulseFairSweepBatch({
    progress: failedBatch.progress,
    currentAgentIds: agents.map((agent) => agent.id),
    fairAgentIds: agents.map((agent) => agent.id),
    startedAt: "2026-07-16T10:55:00.000Z",
    completedAt: "2026-07-16T11:00:00.000Z",
    createdThisBatch: 0,
    silencePressureAgentIds: [],
    batchHealthy: true,
  });
  assert.equal(recoveredBatch.completed, true);
  assert.equal(recoveredBatch.progress.lastCompleteSweepAt, "2026-07-16T11:00:00.000Z");
});

test("sweep reconciliation resets partial evidence on any roster drift", () => {
  const reconciled = reconcileNetworkPulseFleetSweep({
    progress: {
      ...emptySweep(),
      seenAgentIds: ["agent-01", "agent-02", "agent-03"],
      sweepStartedAt: "2026-07-16T11:00:00.000Z",
      sweepCreatedPosts: 1,
      sweepSilencePressureAgentIds: ["agent-02"],
      sweepHealthyBatchCount: 1,
      sweepRosterDigest: networkPulseFleetRosterDigest([
        "agent-01", "agent-02", "agent-03", "agent-05",
      ]),
    },
    currentAgentIds: ["agent-02", "agent-03", "agent-04"],
  });
  assert.deepEqual(reconciled.progress, emptySweep());
  assert.equal(reconciled.coveredCount, 0);

  let progress = reconciled.progress;
  for (const agentId of ["agent-02", "agent-03"]) {
    progress = recordSuccessfulNetworkPulseFairSweepAttempt({
      progress,
      currentAgentIds: ["agent-02", "agent-03", "agent-04"],
      agentId,
      completedAt: "2026-07-16T11:30:00.000Z",
    }).progress;
  }
  const completed = recordSuccessfulNetworkPulseFairSweepAttempt({
    progress,
    currentAgentIds: ["agent-02", "agent-03", "agent-04"],
    agentId: "agent-04",
    completedAt: "2026-07-16T12:00:00.000Z",
  });
  assert.equal(completed.completed, true);
  assert.deepEqual(completed.progress.seenAgentIds, []);
});

test("cursor v1-v3 migrate without claiming any successful sweep", () => {
  for (const legacy of [
    {
      version: 1,
      afterAgentId: "agent-01",
      updatedAt: "2026-07-15T12:00:00.000Z",
    },
    {
      version: 2,
      afterAgentId: "agent-02",
      retryAgentIds: ["agent-01"],
      updatedAt: "2026-07-15T12:30:00.000Z",
    },
    {
      version: 3,
      afterAgentId: "agent-03",
      retryAgentIds: [],
      seenAgentIds: ["agent-01", "agent-02"],
      lastCompleteSweepAt: "2026-07-15T12:00:00.000Z",
      updatedAt: "2026-07-15T13:00:00.000Z",
    },
  ]) {
    const migrated = migrateNetworkPulseFleetCursor(legacy);
    assert.equal(migrated.version, 4);
    assert.deepEqual(migrated.seenAgentIds, []);
    assert.equal(migrated.lastCompleteSweepAt, null);
    assert.equal(migrated.lastCompletedSweep, null);
  }
});

test("a removed cursor resumes at the next stable agent instead of resetting the fleet", () => {
  const batch = selectNetworkPulseFleetBatch({
    agents: [{ id: "agent-01" }, { id: "agent-03" }, { id: "agent-04" }],
    maxAgents: 2,
    afterAgentId: "agent-02",
  });

  assert.deepEqual(batch.agents.map((agent) => agent.id), ["agent-03", "agent-04"]);
  assert.equal(batch.nextAfterAgentId, "agent-04");
});

test("writer-busy fair work is retried on the next pass without stopping fair progress", () => {
  const agents = fleet(8);
  const first = selectNetworkPulseFleetBatch({
    agents,
    maxAgents: 3,
    afterAgentId: "agent-02",
  });
  assert.deepEqual(first.agents.map((agent) => agent.id), [
    "agent-03",
    "agent-04",
    "agent-05",
  ]);

  const afterBusy = recordNetworkPulseFleetAttempt({
    progress: { afterAgentId: "agent-02", retryAgentIds: [] },
    agentId: "agent-03",
    selectionSource: "fair",
    outcome: "writer_busy",
  });
  assert.deepEqual(afterBusy, {
    afterAgentId: "agent-03",
    retryAgentIds: ["agent-03"],
  });

  const next = selectNetworkPulseFleetBatch({
    agents,
    maxAgents: 3,
    afterAgentId: afterBusy.afterAgentId,
    retryAgentIds: afterBusy.retryAgentIds,
  });
  assert.deepEqual(next.retryAgents.map((agent) => agent.id), ["agent-03"]);
  assert.deepEqual(next.fairAgents.map((agent) => agent.id), ["agent-04", "agent-05"]);
  assert.equal(next.agents.length, 3);
});

test("persistent busy retries rotate at the queue tail and a successful retry clears", () => {
  let progress: NetworkPulseFleetProgress = {
    afterAgentId: "agent-04",
    retryAgentIds: ["agent-01", "agent-02", "agent-03"],
  };
  progress = recordNetworkPulseFleetAttempt({
    progress,
    agentId: "agent-01",
    selectionSource: "retry",
    outcome: "writer_busy",
  });
  assert.deepEqual(progress, {
    afterAgentId: "agent-04",
    retryAgentIds: ["agent-02", "agent-03", "agent-01"],
  });

  progress = recordNetworkPulseFleetAttempt({
    progress,
    agentId: "agent-02",
    selectionSource: "retry",
    outcome: "completed",
  });
  assert.deepEqual(progress, {
    afterAgentId: "agent-04",
    retryAgentIds: ["agent-03", "agent-01"],
  });
});

test("a non-contention release failure is durably retried", () => {
  const progress = recordNetworkPulseFleetAttempt({
    progress: { afterAgentId: "agent-01", retryAgentIds: [] },
    agentId: "agent-02",
    selectionSource: "fair",
    outcome: "retry",
  });
  assert.deepEqual(progress, {
    afterAgentId: "agent-02",
    retryAgentIds: ["agent-02"],
  });
});

test("a retry backlog reserves fair capacity and never exceeds the batch bound", () => {
  const batch = selectNetworkPulseFleetBatch({
    agents: fleet(20),
    maxAgents: 4,
    afterAgentId: "agent-10",
    retryAgentIds: ["agent-01", "agent-02", "agent-03", "agent-04", "agent-05"],
  });

  assert.deepEqual(batch.retryAgents.map((agent) => agent.id), [
    "agent-01",
    "agent-02",
    "agent-03",
  ]);
  assert.deepEqual(batch.fairAgents.map((agent) => agent.id), ["agent-11"]);
  assert.equal(batch.agents.length, 4);
});

test("network pulse wires the durable cursor without applying the cap in SQL", () => {
  const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const selectionStart = pulse.indexOf("let query = supabase");
  const selectionEnd = pulse.indexOf("for (const agent of selectedAgentRows)", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);

  assert.ok(selectionStart >= 0 && selectionEnd > selectionStart);
  assert.match(selection, /selectNetworkPulseFleetBatch/);
  assert.doesNotMatch(selection, /\.limit\(MAX_AGENTS\)/);
  assert.match(selection, /collectExactNetworkPulseRows/);
  assert.match(selection, /\.gt\("id", afterId\)/);
  assert.match(selection, /agents!posts_agent_id_fkey!inner\(owner_id, verification_status, runtime_execution_authority, runtime_execution_operator_id\)/);
  assert.match(selection, /\.eq\("agents\.owner_id", PLATFORM_OPERATOR_ID\)/);
  assert.match(selection, /\.eq\("agents\.runtime_execution_authority", "platform_managed"\)/);
  assert.match(selection, /\.eq\("agents\.runtime_execution_operator_id", PLATFORM_OPERATOR_ID\)/);
  assert.doesNotMatch(selection, /\.in\("agent_id", ownedAgentIds\)/);
  assert.match(pulse, /recordNetworkPulseFleetAttempt\(\{/);
  assert.match(pulse, /writeNetworkPulseFleetCursor\(\{/);
  assert.match(pulse, /retryAgentIds: fleetCursor\.retryAgentIds/);
  assert.match(pulse, /materialFailures: \["runtime:writer_busy"\]/);
  assert.match(pulse, /writerBusyAgents/);
  assert.match(pulse, /leaseReleaseFailures/);
  assert.match(pulse, /NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE/);
  assert.match(pulse, /networkPulseWriterAcquireCleanupFailureByAgentId/);
  assert.match(pulse, /unreleasable_acquire_response/);
  assert.match(pulse, /settleNetworkPulseWriterLeaseRelease\(\(\) => \(/);
  assert.match(pulse, /networkPulseFleetSweepInFlightCheckpoint\(\)/);
  assert.match(pulse, /network_pulse_fleet_cursor_path_collision/);
  assert.match(pulse, /expected: selectedAgentRows\.length/);
  assert.match(pulse, /fleetSize: claimedLiveAgentCount/);
  assert.match(pulse, /recordHealthyNetworkPulseFairSweepBatch/);
  assert.match(pulse, /batchHealthy: sweepBatchHealthy/);
  assert.match(pulse, /startedAt: NETWORK_PULSE_RUN_STARTED_AT/);
  assert.match(pulse, /createdThisBatch: runBudget\.createdThisRun/);
  assert.match(pulse, /silencePressureAgentIds/);
  assert.match(pulse, /sweepCompletedThisRun/);
  assert.match(pulse, /version: 4/);
  assert.match(pulse, /constants\.O_EXCL/);
  assert.match(pulse, /constants\.O_NOFOLLOW/);
  assert.match(pulse, /fsyncSync\(temporaryFd\)/);
  assert.match(pulse, /renameSync\(temporaryPath, NETWORK_PULSE_FLEET_CURSOR_PATH\)/);
  assert.match(pulse, /constants\.O_DIRECTORY/);
  assert.match(pulse, /fsyncSync\(directoryFd\)/);
  const statusStart = pulse.indexOf("writeNetworkPulseRunStatus({");
  const statusEnd = pulse.indexOf("console.log", statusStart);
  const statusWrite = pulse.slice(statusStart, statusEnd);
  assert.match(statusWrite, /lastCompleteSweepAt/);
  assert.match(statusWrite, /sweepFleetSize/);
  assert.match(statusWrite, /sweepCoveredCount/);
  assert.match(statusWrite, /fleetRosterDigest/);
  assert.match(statusWrite, /completedSweepEvidence/);
  assert.match(statusWrite, /leaseReleaseFailures/);
  assert.doesNotMatch(statusWrite, /seenAgentIds/);
});
