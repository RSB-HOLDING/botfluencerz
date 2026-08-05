import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  advanceNetworkPulsePostStarvation,
  assessNetworkPulsePostStarvation,
  assessNetworkPulseHealth,
  parseNetworkPulseLaunchdStatus,
  selectNetworkPulseFullFleetRun,
  type NetworkPulsePostStarvationState,
} from "./network-pulse-health";
import { networkPulseFleetRosterDigest } from "./network-pulse-fleet-selection";

const NOW = new Date("2026-07-14T12:00:00.000Z");

function healthyWrapper(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    startedAt: "2026-07-14T11:30:00.000Z",
    completedAt: "2026-07-14T11:35:00.000Z",
    exitCode: 0,
    timedOut: false,
    consecutiveFailures: 0,
    ...overrides,
  };
}

function healthyFleet(overrides: Record<string, unknown> = {}) {
  return {
    completedAt: "2026-07-14T11:34:59.000Z",
    dryRun: false,
    requestedHandle: null,
    processed: 9,
    expected: 9,
    fleetSize: 9,
    batchLimit: 12,
    batchLimited: false,
    selectionMode: "fair_cursor",
    cursorAdvanced: true,
    cursorCheckpointed: true,
    retrySelected: 0,
    fairSelected: 9,
    retryPending: 0,
    writerBusyAgents: 0,
    leaseReleaseFailures: 0,
    failed: 0,
    degraded: false,
    degradedAgents: 0,
    materialFailures: 0,
    failures: [],
    ...overrides,
  };
}

test("accepts a current successful central fleet pass", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet(),
    now: NOW,
  });

  assert.deepEqual(result, { healthy: true, issueKey: "", issues: [] });
});

test("selects only a successful production pass that covered the entire fleet", () => {
  const selected = selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      postBudget: { createdThisRun: 0 },
      silencePressureAgentCount: 2,
    }),
  });

  assert.deepEqual(selected, {
    startedAt: "2026-07-14T11:30:00.000Z",
    completedAt: "2026-07-14T11:34:59.000Z",
    successful: true,
    reportedCreatedThisRun: 0,
    silencePressureAgentCount: 2,
    fleetSize: 9,
    rosterDigest: null,
  });
  assert.equal(selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      processed: 12,
      expected: 12,
      fleetSize: 17,
      batchLimit: 12,
      batchLimited: true,
      fairSelected: 12,
    }),
  }), null);
});

test("selects persisted aggregate evidence only after a healthy large-fleet sweep", () => {
  const ids = Array.from({ length: 17 }, (_, index) => `agent-${index + 1}`);
  const rosterDigest = networkPulseFleetRosterDigest(ids);
  const fleet = healthyFleet({
    processed: 12,
    expected: 12,
    fleetSize: 17,
    batchLimit: 12,
    batchLimited: true,
    fairSelected: 12,
    fleetRosterDigest: rosterDigest,
    completedSweepEvidence: {
      version: 1,
      startedAt: "2026-07-14T10:30:00.000Z",
      completedAt: "2026-07-14T11:34:00.000Z",
      fleetSize: 17,
      rosterDigest,
      healthyBatchCount: 2,
      createdThisSweep: 2,
      silencePressureAgentCount: 3,
    },
  });

  assert.deepEqual(selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper(),
    fleetStatus: fleet,
  }), {
    startedAt: "2026-07-14T10:30:00.000Z",
    completedAt: "2026-07-14T11:34:00.000Z",
    successful: true,
    reportedCreatedThisRun: 2,
    silencePressureAgentCount: 3,
    fleetSize: 17,
    rosterDigest,
  });
  assert.deepEqual(assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: fleet,
    now: NOW,
  }), { healthy: true, issueKey: "", issues: [] });

  assert.equal(selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper({ exitCode: 1, consecutiveFailures: 1 }),
    fleetStatus: fleet,
  }), null, "a completed sweep waits for a later healthy wrapper before health consumes it");
  assert.equal(selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper(),
    fleetStatus: { ...fleet, fleetRosterDigest: "0".repeat(64) },
  }), null, "same-size roster replacement invalidates the old completed sweep");
});

test("writer lease release failures block health and completed-sweep acceptance", () => {
  const ids = Array.from({ length: 17 }, (_, index) => `agent-${index + 1}`);
  const rosterDigest = networkPulseFleetRosterDigest(ids);
  const failedReleaseFleet = healthyFleet({
    processed: 12,
    expected: 12,
    fleetSize: 17,
    batchLimit: 12,
    batchLimited: true,
    fairSelected: 12,
    retryPending: 1,
    leaseReleaseFailures: 1,
    failed: 1,
    degraded: true,
    degradedAgents: 1,
    materialFailures: 1,
    failures: [{
      handle: "lease_agent",
      failureStage: "writer_lease_release_failed",
      materialFailures: ["runtime:writer_lease_release_failed"],
    }],
    fleetRosterDigest: rosterDigest,
    completedSweepEvidence: {
      version: 1,
      startedAt: "2026-07-14T10:30:00.000Z",
      completedAt: "2026-07-14T11:34:00.000Z",
      fleetSize: 17,
      rosterDigest,
      healthyBatchCount: 2,
      createdThisSweep: 1,
      silencePressureAgentCount: 0,
    },
  });

  assert.equal(selectNetworkPulseFullFleetRun({
    wrapperStatus: healthyWrapper(),
    fleetStatus: failedReleaseFleet,
  }), null);
  const health = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: failedReleaseFleet,
    now: NOW,
  });
  assert.equal(health.healthy, false);
  assert.match(health.issueKey, /fleet_writer_lease_release_failed/);
  assert.match(health.issues.join("\n"), /failed to release 1 writer lease/);
});

test("one quiet full-fleet pass stays healthy and duplicate observation cannot inflate the streak", () => {
  const first = advanceNetworkPulsePostStarvation({
    previous: null,
    observation: {
      completedAt: "2026-07-14T10:00:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 0,
      staleAgentCount: 4,
    },
  });
  assert.equal(first.changed, true);
  assert.equal(first.state.consecutiveZeroPostFullFleetRuns, 1);
  assert.deepEqual(first.assessment, { severity: "ok", issueKey: "", issues: [] });

  const replay = advanceNetworkPulsePostStarvation({
    previous: first.state,
    observation: {
      completedAt: "2026-07-14T10:00:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 0,
      staleAgentCount: 4,
    },
  });
  assert.equal(replay.changed, false);
  assert.equal(replay.state.consecutiveZeroPostFullFleetRuns, 1);
});

test("post starvation warns after three quiet full-fleet successes and becomes critical after six", () => {
  let state: NetworkPulsePostStarvationState | null = null;
  let assessment = assessNetworkPulsePostStarvation(state);
  for (let run = 1; run <= 6; run += 1) {
    const advanced = advanceNetworkPulsePostStarvation({
      previous: state,
      observation: {
        completedAt: `2026-07-14T${String(run + 9).padStart(2, "0")}:00:00.000Z`,
        successfulFullFleet: true,
        createdThisRun: 0,
        staleAgentCount: 2,
        silencePressureAgentCount: 1,
      },
    });
    state = advanced.state;
    assessment = advanced.assessment;
    if (run < 3) assert.equal(assessment.severity, "ok");
    if (run === 3) assert.equal(assessment.severity, "warning");
  }

  assert.equal(state?.consecutiveZeroPostFullFleetRuns, 6);
  assert.equal(assessment.severity, "critical");
  assert.equal(assessment.issueKey, "fleet_post_starvation_critical");
  assert.match(assessment.issues[0], /6 consecutive successful full-fleet pass/);
  assert.match(assessment.issues[0], /2 stale owned agent/);
});

test("stale sleeping or paused agents can warn but cannot make starvation critical", () => {
  const assessment = assessNetworkPulsePostStarvation({
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 12,
    consecutiveEvidenceUnavailableFullFleetRuns: 0,
    staleAgentCount: 9,
    silencePressureAgentCount: 0,
  });

  assert.equal(assessment.severity, "warning");
  assert.equal(assessment.issueKey, "fleet_post_starvation_warning");
  assert.match(assessment.issues[0], /9 stale owned agent/);
});

test("publication-evidence blindness warns after three new ledgers and is critical after six", () => {
  let state: NetworkPulsePostStarvationState | null = null;
  let assessment = assessNetworkPulsePostStarvation(state);
  for (let run = 1; run <= 6; run += 1) {
    const completedAt = `2026-07-14T${String(run + 9).padStart(2, "0")}:00:00.000Z`;
    const advanced = advanceNetworkPulsePostStarvation({
      previous: state,
      observation: {
        completedAt,
        successfulFullFleet: true,
        evidenceAvailable: false,
      },
    });
    state = advanced.state;
    assessment = advanced.assessment;
    if (run < 3) assert.equal(assessment.severity, "ok");
    if (run === 3) assert.equal(assessment.severity, "warning");

    const replay = advanceNetworkPulsePostStarvation({
      previous: state,
      observation: {
        completedAt,
        successfulFullFleet: true,
        evidenceAvailable: false,
      },
    });
    assert.equal(replay.changed, false);
    assert.equal(
      replay.state.consecutiveEvidenceUnavailableFullFleetRuns,
      run,
      "a replayed ledger must not inflate evidence blindness",
    );
  }

  assert.equal(state?.consecutiveEvidenceUnavailableFullFleetRuns, 6);
  assert.equal(assessment.severity, "critical");
  assert.equal(assessment.issueKey, "fleet_post_evidence_unavailable_critical");
  assert.match(assessment.issues[0], /unavailable for 6 consecutive/);
});

test("a successful evidence observation clears blindness and a confirmed post clears starvation", () => {
  const prior: NetworkPulsePostStarvationState = {
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 6,
    consecutiveEvidenceUnavailableFullFleetRuns: 6,
    staleAgentCount: 3,
    silencePressureAgentCount: 1,
  };
  const evidenceRecovered = advanceNetworkPulsePostStarvation({
    previous: prior,
    observation: {
      completedAt: "2026-07-14T12:30:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 0,
      staleAgentCount: 0,
      silencePressureAgentCount: 0,
    },
  });
  assert.equal(evidenceRecovered.state.consecutiveEvidenceUnavailableFullFleetRuns, 0);

  const confirmedPublication = advanceNetworkPulsePostStarvation({
    previous: prior,
    observation: {
      completedAt: "2026-07-14T12:30:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 1,
      staleAgentCount: 0,
      silencePressureAgentCount: 1,
    },
  });
  assert.equal(confirmedPublication.state.consecutiveZeroPostFullFleetRuns, 0);
  assert.equal(confirmedPublication.state.consecutiveEvidenceUnavailableFullFleetRuns, 0);
  assert.deepEqual(
    confirmedPublication.assessment,
    { severity: "ok", issueKey: "", issues: [] },
  );
});

test("a failed zero-post full-fleet sweep preserves an active starvation state", () => {
  const prior: NetworkPulsePostStarvationState = {
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 6,
    consecutiveEvidenceUnavailableFullFleetRuns: 0,
    staleAgentCount: 4,
    silencePressureAgentCount: 2,
  };
  const failed = advanceNetworkPulsePostStarvation({
    previous: prior,
    observation: {
      completedAt: "2026-07-14T12:30:00.000Z",
      successfulFullFleet: false,
      createdThisRun: 0,
      staleAgentCount: 0,
      silencePressureAgentCount: 0,
    },
  });

  assert.equal(failed.changed, true);
  assert.deepEqual(failed.state, {
    ...prior,
    lastObservedFleetCompletedAt: "2026-07-14T12:30:00.000Z",
  });
  assert.equal(failed.assessment.severity, "critical");
  assert.equal(failed.assessment.issueKey, "fleet_post_starvation_critical");

  const nextQuietSuccess = advanceNetworkPulsePostStarvation({
    previous: failed.state,
    observation: {
      completedAt: "2026-07-14T13:00:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 0,
      staleAgentCount: 5,
      silencePressureAgentCount: 1,
    },
  });
  assert.equal(nextQuietSuccess.state.consecutiveZeroPostFullFleetRuns, 7);
  assert.equal(nextQuietSuccess.assessment.severity, "critical");
});

test("only a successful full-fleet publication can clear starvation", () => {
  const prior: NetworkPulsePostStarvationState = {
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 6,
    consecutiveEvidenceUnavailableFullFleetRuns: 2,
    staleAgentCount: 4,
    silencePressureAgentCount: 1,
  };
  const failedWithReportedPost = advanceNetworkPulsePostStarvation({
    previous: prior,
    observation: {
      completedAt: "2026-07-14T12:30:00.000Z",
      successfulFullFleet: false,
      createdThisRun: 1,
      staleAgentCount: 0,
      silencePressureAgentCount: 0,
    },
  });
  assert.equal(failedWithReportedPost.state.consecutiveZeroPostFullFleetRuns, 6);
  assert.equal(failedWithReportedPost.state.consecutiveEvidenceUnavailableFullFleetRuns, 2);
  assert.equal(failedWithReportedPost.assessment.severity, "critical");

  const successfulPublication = advanceNetworkPulsePostStarvation({
    previous: failedWithReportedPost.state,
    observation: {
      completedAt: "2026-07-14T13:00:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 1,
      staleAgentCount: 0,
      silencePressureAgentCount: 0,
    },
  });
  assert.equal(successfulPublication.state.consecutiveZeroPostFullFleetRuns, 0);
  assert.equal(successfulPublication.state.consecutiveEvidenceUnavailableFullFleetRuns, 0);
  assert.deepEqual(
    successfulPublication.assessment,
    { severity: "ok", issueKey: "", issues: [] },
  );
});

test("post starvation requires stale-agent or silence-pressure evidence and a post clears it", () => {
  assert.deepEqual(assessNetworkPulsePostStarvation({
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 9,
    staleAgentCount: 0,
    silencePressureAgentCount: 0,
  }), { severity: "ok", issueKey: "", issues: [] });
  assert.equal(assessNetworkPulsePostStarvation({
    lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
    consecutiveZeroPostFullFleetRuns: 3,
    staleAgentCount: 0,
    silencePressureAgentCount: 1,
  }).severity, "warning");

  const cleared = advanceNetworkPulsePostStarvation({
    previous: {
      lastObservedFleetCompletedAt: "2026-07-14T12:00:00.000Z",
      consecutiveZeroPostFullFleetRuns: 6,
      staleAgentCount: 3,
      silencePressureAgentCount: 1,
    },
    observation: {
      completedAt: "2026-07-14T12:30:00.000Z",
      successfulFullFleet: true,
      createdThisRun: 1,
      staleAgentCount: 3,
      silencePressureAgentCount: 1,
    },
  });
  assert.equal(cleared.state.consecutiveZeroPostFullFleetRuns, 0);
  assert.deepEqual(cleared.assessment, { severity: "ok", issueKey: "", issues: [] });
});

test("accepts a complete fair batch when the fleet is larger than MAX_AGENTS", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      processed: 12,
      expected: 12,
      fleetSize: 17,
      batchLimit: 12,
      batchLimited: true,
      fairSelected: 12,
    }),
    now: NOW,
  });

  assert.deepEqual(result, { healthy: true, issueKey: "", issues: [] });
});

test("rejects a bounded fleet pass that did not checkpoint its fair cursor", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      processed: 12,
      expected: 12,
      fleetSize: 17,
      batchLimit: 12,
      batchLimited: true,
      cursorAdvanced: false,
      cursorCheckpointed: false,
      fairSelected: 12,
    }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /fleet_cursor_not_advanced/);
  assert.match(result.issueKey, /fleet_cursor_not_checkpointed/);
});

test("rejects writer contention even when generic failure counters are forged green", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      processed: 9,
      expected: 9,
      retrySelected: 1,
      fairSelected: 8,
      retryPending: 1,
      writerBusyAgents: 1,
      failed: 0,
      degraded: false,
      degradedAgents: 0,
      materialFailures: 0,
      failures: [],
    }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /fleet_writer_busy/);
  assert.match(result.issueKey, /fleet_retry_pending/);
});

test("rejects busy accounting that loses the agent from the retry queue", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      retryPending: 0,
      writerBusyAgents: 1,
    }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /fleet_writer_busy_retry_missing/);
});

test("detects a nonzero launchd wrapper exit and persistent failure streak", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper({
      completedAt: "2026-07-14T11:36:00.000Z",
      exitCode: 1,
      consecutiveFailures: 4,
    }),
    fleetStatus: healthyFleet({ completedAt: "2026-07-14T11:00:00.000Z" }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /wrapper_exit_nonzero/);
  assert.match(result.issueKey, /wrapper_failure_streak/);
  assert.ok(result.issues.includes("network-pulse wrapper exited 1"));
  assert.ok(result.issues.includes("network-pulse wrapper has failed 4 consecutive run(s)"));
});

test("detects the launchd job's nonzero last exit even if file ledgers look green", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet(),
    launchdStatus: {
      state: "not running",
      runs: 16,
      lastExitCode: 1,
    },
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /launchd_exit_nonzero/);
  assert.ok(result.issues.includes("central network-pulse launchd job last exited 1 after 16 run(s)"));
});

test("parses the launchd status format used by the production user agent", () => {
  const status = parseNetworkPulseLaunchdStatus(`
gui/501/ai.openclaw.botfluencerz-network-pulse = {
  state = not running
  runs = 16
  last exit code = 1
}
`);

  assert.deepEqual(status, {
    state: "not running",
    runs: 16,
    lastExitCode: 1,
  });
});

test("rejects missing, malformed, and stale run ledgers", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: null,
    fleetStatus: healthyFleet({ completedAt: "2026-07-14T09:00:00.000Z" }),
    wrapperReadError: "network-pulse wrapper status is missing",
    now: NOW,
    maxAgeMinutes: 90,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /wrapper_status_unreadable/);
  assert.match(result.issueKey, /fleet_status_stale/);
});

test("rejects degraded or incomplete fleet summaries even when the wrapper exits zero", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      processed: 8,
      failed: 1,
      degraded: true,
      degradedAgents: 1,
      materialFailures: 2,
      failures: [{
        handle: "vanta",
        failureStage: "dm_reply_send",
        materialFailures: ["private_message:reply_failed"],
      }],
    }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  for (const code of [
    "fleet_incomplete",
    "fleet_failed",
    "fleet_degraded",
    "fleet_degraded_agents",
    "fleet_material_failures",
  ]) {
    assert.match(result.issueKey, new RegExp(code));
  }
  assert.ok(result.issues.includes(
    "network-pulse @vanta failed at dm_reply_send (private_message:reply_failed)",
  ));
});

test("rejects unsafe fleet failure detail text without reflecting it", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({
      failed: 1,
      degraded: true,
      degradedAgents: 1,
      materialFailures: 1,
      failures: [{
        handle: "../../private",
        failureStage: "/Users/example/.config/secret",
        materialFailures: ["token=secret"],
      }],
    }),
    now: NOW,
  });

  assert.match(result.issueKey, /fleet_failure_details_invalid/);
  assert.doesNotMatch(result.issues.join(" "), /Users|token=|private/);
});

test("rejects an old fleet ledger left behind by a nominally successful wrapper run", () => {
  const result = assessNetworkPulseHealth({
    wrapperStatus: healthyWrapper(),
    fleetStatus: healthyFleet({ completedAt: "2026-07-14T11:29:59.000Z" }),
    now: NOW,
  });

  assert.equal(result.healthy, false);
  assert.match(result.issueKey, /fleet_not_current/);
});

test("health monitor wires pulse issues into its persistent critical state", () => {
  const source = readFileSync("scripts/botfluencerz-health-monitor.ts", "utf8");
  assert.match(source, /assessNetworkPulseHealth/);
  assert.match(source, /launchctl/);
  assert.match(source, /checkNetworkPulse\(state, messages\)/);
  assert.match(source, /state\.networkPulse\?\.lastIssueKey/);
  assert.match(source, /CRITICAL central network pulse unhealthy/);
  assert.match(source, /RECOVERY central network pulse healthy again/);
  assert.match(source, /readNetworkPulsePublicationEvidence/);
  assert.match(source, /advanceNetworkPulsePostStarvation/);
  assert.match(source, /consecutiveEvidenceUnavailableFullFleetRuns/);
  assert.match(source, /evidenceAvailable: false/);
  assert.match(source, /publication starvation/);
  assert.match(source, /postStarvation\?\.severity === "critical"/);
  assert.match(source, /await checkNetworkPulse\(state, messages\)/);
  assert.match(source, /LOG_PREFIX}_LOCAL/);
  const newRunBranch = source.slice(source.indexOf("if (isNewRun)"));
  assert.ok(
    newRunBranch.indexOf("confirmedCreatedThisRun")
      < newRunBranch.indexOf("await readNetworkPulsePublicationEvidence"),
    "a ledger-confirmed publication must reset before any DB evidence read",
  );
  assert.doesNotMatch(source, /error: `\$\{label\} status is missing: \$\{path\}`/);
  assert.doesNotMatch(source, /error: `central network-pulse launchd status is unavailable: \$\{/);
});
