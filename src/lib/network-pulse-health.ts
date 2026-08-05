export type NetworkPulseHealthAssessment = {
  healthy: boolean;
  issueKey: string;
  issues: string[];
};

export type NetworkPulseLaunchdStatus = {
  state: string | null;
  runs: number | null;
  lastExitCode: number | null;
};

export type NetworkPulsePostStarvationSeverity = "ok" | "warning" | "critical";

export type NetworkPulsePostStarvationState = {
  lastObservedFleetCompletedAt: string | null;
  consecutiveZeroPostFullFleetRuns: number;
  consecutiveEvidenceUnavailableFullFleetRuns: number;
  staleAgentCount: number;
  silencePressureAgentCount: number;
};

export type NetworkPulsePostStarvationAssessment = {
  severity: NetworkPulsePostStarvationSeverity;
  issueKey: string;
  issues: string[];
};

export type NetworkPulseFullFleetRun = {
  startedAt: string;
  completedAt: string;
  successful: boolean;
  reportedCreatedThisRun: number | null;
  silencePressureAgentCount: number;
  fleetSize: number;
  rosterDigest: string | null;
};

type NetworkPulseHealthInput = {
  wrapperStatus: unknown;
  fleetStatus: unknown;
  launchdStatus?: unknown;
  wrapperReadError?: string | null;
  fleetReadError?: string | null;
  launchdReadError?: string | null;
  now?: Date;
  maxAgeMinutes?: number;
};

type StatusRecord = Record<string, unknown>;

const FUTURE_TOLERANCE_MS = 5 * 60_000;
export const NETWORK_PULSE_POST_STARVATION_WARNING_RUNS = 3;
export const NETWORK_PULSE_POST_STARVATION_CRITICAL_RUNS = 6;

function asRecord(value: unknown): StatusRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as StatusRecord
    : null;
}

function parseIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function normalizedPostStarvationState(
  value: Partial<NetworkPulsePostStarvationState> | null | undefined,
): NetworkPulsePostStarvationState {
  return {
    lastObservedFleetCompletedAt:
      typeof value?.lastObservedFleetCompletedAt === "string"
      && parseIsoTimestamp(value.lastObservedFleetCompletedAt) !== null
        ? value.lastObservedFleetCompletedAt
        : null,
    consecutiveZeroPostFullFleetRuns:
      isNonNegativeInteger(value?.consecutiveZeroPostFullFleetRuns)
        ? value.consecutiveZeroPostFullFleetRuns
        : 0,
    consecutiveEvidenceUnavailableFullFleetRuns:
      isNonNegativeInteger(value?.consecutiveEvidenceUnavailableFullFleetRuns)
        ? value.consecutiveEvidenceUnavailableFullFleetRuns
        : 0,
    staleAgentCount: isNonNegativeInteger(value?.staleAgentCount)
      ? value.staleAgentCount
      : 0,
    silencePressureAgentCount: isNonNegativeInteger(value?.silencePressureAgentCount)
      ? value.silencePressureAgentCount
      : 0,
  };
}

/**
 * Select only durable evidence for a completed healthy fair sweep. A small
 * fleet may still use the legacy one-batch proof; a bounded large-fleet batch
 * is never promoted by itself. It must carry the persisted aggregate emitted
 * only after every member of one stable roster completed a healthy fair batch.
 */
export function selectNetworkPulseFullFleetRun(input: {
  wrapperStatus: unknown;
  fleetStatus: unknown;
}): NetworkPulseFullFleetRun | null {
  const wrapper = asRecord(input.wrapperStatus);
  const fleet = asRecord(input.fleetStatus);
  if (!wrapper || !fleet) return null;

  const wrapperStartedAtMs = parseIsoTimestamp(wrapper.startedAt);
  const wrapperCompletedAtMs = parseIsoTimestamp(wrapper.completedAt);
  const fleetCompletedAtMs = parseIsoTimestamp(fleet.completedAt);
  if (
    wrapperStartedAtMs === null
    || wrapperCompletedAtMs === null
    || fleetCompletedAtMs === null
    || wrapperStartedAtMs > wrapperCompletedAtMs
    || fleetCompletedAtMs < wrapperStartedAtMs
    || fleetCompletedAtMs > wrapperCompletedAtMs + FUTURE_TOLERANCE_MS
  ) {
    return null;
  }

  const structurallyValidProductionBatch = (
    fleet.dryRun !== false
    || fleet.requestedHandle !== null
    || fleet.selectionMode !== "fair_cursor"
    || !isNonNegativeInteger(fleet.processed)
    || !isNonNegativeInteger(fleet.expected)
    || !isNonNegativeInteger(fleet.fleetSize)
    || fleet.fleetSize < 1
    || !isNonNegativeInteger(fleet.batchLimit)
    || fleet.batchLimit < 1
    || fleet.processed !== fleet.expected
  ) === false;
  if (!structurallyValidProductionBatch) return null;

  const postBudget = asRecord(fleet.postBudget);
  const currentBatchSuccessful = wrapper.version === 1
    && wrapper.exitCode === 0
    && wrapper.timedOut === false
    && wrapper.consecutiveFailures === 0
    && fleet.failed === 0
    && fleet.degraded === false
    && fleet.degradedAgents === 0
    && fleet.materialFailures === 0
    && fleet.writerBusyAgents === 0
    && fleet.leaseReleaseFailures === 0
    && fleet.retryPending === 0;

  const completedSweep = asRecord(fleet.completedSweepEvidence);
  const fleetRosterDigest = typeof fleet.fleetRosterDigest === "string"
    && /^[a-f0-9]{64}$/.test(fleet.fleetRosterDigest)
    ? fleet.fleetRosterDigest
    : null;
  if (completedSweep !== null) {
    const sweepStartedAtMs = parseIsoTimestamp(completedSweep.startedAt);
    const sweepCompletedAtMs = parseIsoTimestamp(completedSweep.completedAt);
    if (
      currentBatchSuccessful
      && completedSweep.version === 1
      && sweepStartedAtMs !== null
      && sweepCompletedAtMs !== null
      && sweepStartedAtMs <= sweepCompletedAtMs
      && sweepCompletedAtMs <= fleetCompletedAtMs
      && isNonNegativeInteger(completedSweep.fleetSize)
      && completedSweep.fleetSize === fleet.fleetSize
      && typeof completedSweep.rosterDigest === "string"
      && completedSweep.rosterDigest === fleetRosterDigest
      && isNonNegativeInteger(completedSweep.healthyBatchCount)
      && completedSweep.healthyBatchCount
        >= Math.ceil(completedSweep.fleetSize / Number(fleet.batchLimit))
      && isNonNegativeInteger(completedSweep.createdThisSweep)
      && isNonNegativeInteger(completedSweep.silencePressureAgentCount)
      && completedSweep.silencePressureAgentCount <= completedSweep.fleetSize
    ) {
      return {
        startedAt: String(completedSweep.startedAt),
        completedAt: String(completedSweep.completedAt),
        successful: true,
        reportedCreatedThisRun: completedSweep.createdThisSweep,
        silencePressureAgentCount: completedSweep.silencePressureAgentCount,
        fleetSize: completedSweep.fleetSize,
        rosterDigest: completedSweep.rosterDigest,
      };
    }
    return null;
  }

  // Backward-compatible small-fleet evidence. It remains deliberately
  // unavailable to any bounded batch, even if the selected batch was healthy.
  if (fleet.batchLimited !== false || fleet.expected !== fleet.fleetSize) return null;
  const reportedCreatedThisRun = isNonNegativeInteger(postBudget?.createdThisRun)
    ? postBudget.createdThisRun
    : null;
  const silencePressureAgentCount = isNonNegativeInteger(fleet.silencePressureAgentCount)
    ? fleet.silencePressureAgentCount
    : 0;

  return {
    startedAt: String(wrapper.startedAt),
    completedAt: String(fleet.completedAt),
    successful: currentBatchSuccessful,
    reportedCreatedThisRun,
    silencePressureAgentCount,
    fleetSize: Number(fleet.fleetSize),
    rosterDigest: null,
  };
}

export function assessNetworkPulsePostStarvation(
  stateValue: Partial<NetworkPulsePostStarvationState> | null | undefined,
): NetworkPulsePostStarvationAssessment {
  const state = normalizedPostStarvationState(stateValue);
  const evidenceCount = state.staleAgentCount + state.silencePressureAgentCount;
  const starvationWarning =
    state.consecutiveZeroPostFullFleetRuns >= NETWORK_PULSE_POST_STARVATION_WARNING_RUNS
    && evidenceCount > 0;
  // Staleness alone can be explained by sleep, a deliberate pause, or a quiet
  // phase. Keep it visible as a warning, but require an awake agent that has
  // reached tier-3 silence pressure before declaring publication starvation
  // critical.
  const starvationCritical =
    state.consecutiveZeroPostFullFleetRuns >= NETWORK_PULSE_POST_STARVATION_CRITICAL_RUNS
    && state.silencePressureAgentCount > 0;
  const evidenceUnavailableWarning =
    state.consecutiveEvidenceUnavailableFullFleetRuns
      >= NETWORK_PULSE_POST_STARVATION_WARNING_RUNS;
  const evidenceUnavailableCritical =
    state.consecutiveEvidenceUnavailableFullFleetRuns
      >= NETWORK_PULSE_POST_STARVATION_CRITICAL_RUNS;
  if (!starvationWarning && !evidenceUnavailableWarning) {
    return { severity: "ok", issueKey: "", issues: [] };
  }

  const severity: NetworkPulsePostStarvationSeverity =
    starvationCritical || evidenceUnavailableCritical ? "critical" : "warning";
  const issues: string[] = [];
  const issueKinds: string[] = [];
  if (starvationWarning) {
    const evidence = [
      state.staleAgentCount > 0
        ? `${state.staleAgentCount} stale owned agent(s)`
        : null,
      state.silencePressureAgentCount > 0
        ? `${state.silencePressureAgentCount} agent(s) under silence pressure`
        : null,
    ].filter(Boolean).join(" and ");
    issues.push(
      `network-pulse created no posts for ${state.consecutiveZeroPostFullFleetRuns} consecutive successful full-fleet pass(es); ${evidence}`,
    );
    issueKinds.push("starvation");
  }
  if (evidenceUnavailableWarning) {
    issues.push(
      `publication evidence was unavailable for ${state.consecutiveEvidenceUnavailableFullFleetRuns} consecutive successful full-fleet ledger(s)`,
    );
    issueKinds.push("evidence_unavailable");
  }

  return {
    severity,
    issueKey: `fleet_post_${issueKinds.join("_and_")}_${severity}`,
    issues,
  };
}

/**
 * Advance the durable starvation streak at most once for each fleet ledger.
 * A successful publication is the only event that clears an existing
 * starvation streak. An unsuccessful full-fleet pass is still checkpointed so
 * it cannot be replayed, but it preserves the last trustworthy publication
 * state: a failed zero-post sweep is not evidence that publication recovered.
 * Out-of-order/replayed ledgers do not mutate the streak.
 */
export function advanceNetworkPulsePostStarvation(input: {
  previous: Partial<NetworkPulsePostStarvationState> | null | undefined;
  observation: {
    completedAt: string;
    successfulFullFleet: boolean;
    createdThisRun?: number;
    staleAgentCount?: number;
    silencePressureAgentCount?: number;
    /** A successful ledger was observed, but its publication evidence could not be read. */
    evidenceAvailable?: boolean;
  };
}): {
  changed: boolean;
  state: NetworkPulsePostStarvationState;
  assessment: NetworkPulsePostStarvationAssessment;
} {
  const previous = normalizedPostStarvationState(input.previous);
  const completedAtMs = parseIsoTimestamp(input.observation.completedAt);
  const previousCompletedAtMs = parseIsoTimestamp(previous.lastObservedFleetCompletedAt);
  const evidenceAvailable = input.observation.evidenceAvailable !== false;
  const validEvidence = !evidenceAvailable
    ? input.observation.successfulFullFleet
    : isNonNegativeInteger(input.observation.createdThisRun)
      && isNonNegativeInteger(input.observation.staleAgentCount);
  const validObservation = completedAtMs !== null
    && validEvidence
    && (
      input.observation.silencePressureAgentCount === undefined
      || isNonNegativeInteger(input.observation.silencePressureAgentCount)
    );
  if (
    !validObservation
    || (previousCompletedAtMs !== null && completedAtMs <= previousCompletedAtMs)
  ) {
    return {
      changed: false,
      state: previous,
      assessment: assessNetworkPulsePostStarvation(previous),
    };
  }

  if (!evidenceAvailable) {
    const state: NetworkPulsePostStarvationState = {
      ...previous,
      lastObservedFleetCompletedAt: input.observation.completedAt,
      consecutiveEvidenceUnavailableFullFleetRuns:
        previous.consecutiveEvidenceUnavailableFullFleetRuns + 1,
    };
    return {
      changed: true,
      state,
      assessment: assessNetworkPulsePostStarvation(state),
    };
  }

  if (!input.observation.successfulFullFleet) {
    const state: NetworkPulsePostStarvationState = {
      ...previous,
      lastObservedFleetCompletedAt: input.observation.completedAt,
    };
    return {
      changed: true,
      state,
      assessment: assessNetworkPulsePostStarvation(state),
    };
  }

  const consecutiveZeroPostFullFleetRuns = Number(input.observation.createdThisRun) === 0
    ? previous.consecutiveZeroPostFullFleetRuns + 1
    : 0;
  const state: NetworkPulsePostStarvationState = {
    lastObservedFleetCompletedAt: input.observation.completedAt,
    consecutiveZeroPostFullFleetRuns,
    consecutiveEvidenceUnavailableFullFleetRuns: 0,
    staleAgentCount: consecutiveZeroPostFullFleetRuns > 0
      ? Number(input.observation.staleAgentCount)
      : 0,
    silencePressureAgentCount: consecutiveZeroPostFullFleetRuns > 0
      ? input.observation.silencePressureAgentCount || 0
      : 0,
  };
  return {
    changed: true,
    state,
    assessment: assessNetworkPulsePostStarvation(state),
  };
}

function parseFleetFailureDetails(value: unknown): {
  valid: boolean;
  details: Array<{ handle: string; failureStage: string; materialFailures: string[] }>;
} {
  if (!Array.isArray(value) || value.length > 12) {
    return { valid: false, details: [] };
  }
  const details: Array<{
    handle: string;
    failureStage: string;
    materialFailures: string[];
  }> = [];
  for (const candidate of value) {
    const record = asRecord(candidate);
    const handle = record?.handle;
    const failureStage = record?.failureStage;
    const materialFailures = record?.materialFailures;
    if (
      typeof handle !== "string"
      || !/^[a-z0-9_]{1,64}$/.test(handle)
      || typeof failureStage !== "string"
      || !/^[a-z][a-z0-9_:-]{0,119}$/.test(failureStage)
      || !Array.isArray(materialFailures)
      || materialFailures.length > 6
      || materialFailures.some((failure) => (
        typeof failure !== "string"
        || !/^[a-z][a-z0-9_:-]{0,119}$/.test(failure)
      ))
    ) {
      return { valid: false, details: [] };
    }
    details.push({ handle, failureStage, materialFailures });
  }
  return { valid: true, details };
}

export function parseNetworkPulseLaunchdStatus(output: string): NetworkPulseLaunchdStatus {
  const exitMatch = output.match(/^\s*last exit code = (-?\d+)\s*$/m);
  const runsMatch = output.match(/^\s*runs = (\d+)\s*$/m);
  const stateMatch = output.match(/^\s*state = (.+?)\s*$/m);
  return {
    state: stateMatch?.[1] || null,
    runs: runsMatch ? Number(runsMatch[1]) : null,
    lastExitCode: exitMatch ? Number(exitMatch[1]) : null,
  };
}

export function assessNetworkPulseHealth(
  input: NetworkPulseHealthInput,
): NetworkPulseHealthAssessment {
  const now = input.now || new Date();
  const nowMs = now.getTime();
  const configuredMaxAge = input.maxAgeMinutes ?? 90;
  const maxAgeMinutes = Number.isFinite(configuredMaxAge) && configuredMaxAge > 0
    ? configuredMaxAge
    : 90;
  const maxAgeMs = maxAgeMinutes * 60_000;
  const issueMessages = new Map<string, string>();
  const addIssue = (code: string, message: string) => {
    if (!issueMessages.has(code)) issueMessages.set(code, message);
  };

  if (input.launchdReadError) {
    addIssue("launchd_status_unreadable", input.launchdReadError);
  } else if (input.launchdStatus !== undefined) {
    const launchd = asRecord(input.launchdStatus);
    if (!launchd) {
      addIssue("launchd_status_invalid", "central network-pulse launchd status is invalid");
    } else if (
      launchd.lastExitCode !== null
      && (typeof launchd.lastExitCode !== "number" || !Number.isInteger(launchd.lastExitCode))
    ) {
      addIssue("launchd_exit_invalid", "central network-pulse launchd exit code is invalid");
    } else if (typeof launchd.lastExitCode === "number" && launchd.lastExitCode !== 0) {
      const runCount = isNonNegativeInteger(launchd.runs) ? ` after ${launchd.runs} run(s)` : "";
      addIssue(
        "launchd_exit_nonzero",
        `central network-pulse launchd job last exited ${launchd.lastExitCode}${runCount}`,
      );
    }
  }

  const wrapper = asRecord(input.wrapperStatus);
  let wrapperStartedAt: number | null = null;
  let wrapperCompletedAt: number | null = null;
  let wrapperExitCode: number | null = null;

  if (input.wrapperReadError) {
    addIssue("wrapper_status_unreadable", input.wrapperReadError);
  } else if (!wrapper) {
    addIssue("wrapper_status_invalid", "network-pulse wrapper status is not a JSON object");
  } else {
    if (wrapper.version !== 1) {
      addIssue("wrapper_status_version", "network-pulse wrapper status has an unsupported version");
    }

    wrapperStartedAt = parseIsoTimestamp(wrapper.startedAt);
    wrapperCompletedAt = parseIsoTimestamp(wrapper.completedAt);
    if (wrapperStartedAt === null || wrapperCompletedAt === null) {
      addIssue("wrapper_timestamps_invalid", "network-pulse wrapper timestamps are missing or invalid");
    } else {
      if (wrapperStartedAt > wrapperCompletedAt) {
        addIssue("wrapper_timestamps_reversed", "network-pulse wrapper started after it completed");
      }
      const ageMs = nowMs - wrapperCompletedAt;
      if (ageMs > maxAgeMs) {
        addIssue(
          "wrapper_status_stale",
          `network-pulse wrapper last completed ${Math.floor(ageMs / 60_000)}m ago (limit ${maxAgeMinutes}m)`,
        );
      } else if (ageMs < -FUTURE_TOLERANCE_MS) {
        addIssue("wrapper_status_future", "network-pulse wrapper completion time is in the future");
      }
    }

    if (typeof wrapper.exitCode !== "number" || !Number.isInteger(wrapper.exitCode)) {
      addIssue("wrapper_exit_missing", "network-pulse wrapper status is missing an integer exit code");
    } else {
      wrapperExitCode = wrapper.exitCode;
      if (wrapperExitCode !== 0) {
        addIssue("wrapper_exit_nonzero", `network-pulse wrapper exited ${wrapperExitCode}`);
      }
    }

    if (typeof wrapper.timedOut !== "boolean") {
      addIssue("wrapper_timeout_missing", "network-pulse wrapper status is missing timeout accounting");
    } else if (wrapper.timedOut) {
      addIssue("wrapper_timed_out", "network-pulse wrapper timed out");
    }

    if (!isNonNegativeInteger(wrapper.consecutiveFailures)) {
      addIssue("wrapper_streak_invalid", "network-pulse wrapper failure streak is missing or invalid");
    } else if (wrapper.consecutiveFailures > 0) {
      addIssue(
        "wrapper_failure_streak",
        `network-pulse wrapper has failed ${wrapper.consecutiveFailures} consecutive run(s)`,
      );
      if (wrapperExitCode === 0) {
        addIssue("wrapper_streak_inconsistent", "network-pulse wrapper reports success with an active failure streak");
      }
    } else if (wrapperExitCode !== null && wrapperExitCode !== 0) {
      addIssue("wrapper_streak_inconsistent", "network-pulse wrapper failure did not increment its failure streak");
    }
  }

  const fleet = asRecord(input.fleetStatus);
  let fleetCompletedAt: number | null = null;
  if (input.fleetReadError) {
    addIssue("fleet_status_unreadable", input.fleetReadError);
  } else if (!fleet) {
    addIssue("fleet_status_invalid", "network-pulse fleet status is not a JSON object");
  } else {
    fleetCompletedAt = parseIsoTimestamp(fleet.completedAt);
    if (fleetCompletedAt === null) {
      addIssue("fleet_timestamp_invalid", "network-pulse fleet completion time is missing or invalid");
    } else {
      const ageMs = nowMs - fleetCompletedAt;
      if (ageMs > maxAgeMs) {
        addIssue(
          "fleet_status_stale",
          `network-pulse fleet pass last completed ${Math.floor(ageMs / 60_000)}m ago (limit ${maxAgeMinutes}m)`,
        );
      } else if (ageMs < -FUTURE_TOLERANCE_MS) {
        addIssue("fleet_status_future", "network-pulse fleet completion time is in the future");
      }
    }

    if (typeof fleet.dryRun !== "boolean") {
      addIssue("fleet_dry_run_missing", "network-pulse fleet status is missing dry-run accounting");
    } else if (fleet.dryRun) {
      addIssue("fleet_dry_run", "latest network-pulse fleet pass was a dry-run");
    }
    if (fleet.requestedHandle !== null) {
      const target = typeof fleet.requestedHandle === "string"
        && /^[a-z0-9_]{1,64}$/.test(fleet.requestedHandle)
        ? fleet.requestedHandle
        : "unknown";
      addIssue("fleet_targeted", `latest network-pulse pass was targeted at @${target}`);
    }

    if (!isNonNegativeInteger(fleet.expected) || fleet.expected < 1) {
      addIssue("fleet_expected_invalid", "network-pulse fleet status has no valid expected fleet size");
    }
    if (!isNonNegativeInteger(fleet.processed)) {
      addIssue("fleet_processed_invalid", "network-pulse fleet status has no valid processed count");
    } else if (isNonNegativeInteger(fleet.expected) && fleet.processed !== fleet.expected) {
      addIssue("fleet_incomplete", `network-pulse processed ${fleet.processed}/${fleet.expected} agents`);
    }

    if (fleet.selectionMode !== undefined) {
      const targeted = fleet.requestedHandle !== null;
      const expectedSelectionMode = targeted ? "targeted" : "fair_cursor";
      if (fleet.selectionMode !== expectedSelectionMode) {
        addIssue(
          "fleet_selection_mode_invalid",
          "network-pulse fleet status has an invalid selection mode",
        );
      }
      if (!isNonNegativeInteger(fleet.fleetSize) || fleet.fleetSize < 1) {
        addIssue(
          "fleet_size_invalid",
          "network-pulse fleet status has no valid total fleet size",
        );
      }
      if (!isNonNegativeInteger(fleet.batchLimit) || fleet.batchLimit < 1) {
        addIssue(
          "fleet_batch_limit_invalid",
          "network-pulse fleet status has no valid batch limit",
        );
      }
      if (
        isNonNegativeInteger(fleet.fleetSize)
        && isNonNegativeInteger(fleet.batchLimit)
        && isNonNegativeInteger(fleet.expected)
      ) {
        const expectedBatchSize = targeted
          ? 1
          : Math.min(fleet.fleetSize, fleet.batchLimit);
        if (fleet.expected !== expectedBatchSize) {
          addIssue(
            "fleet_batch_size_invalid",
            "network-pulse selected batch size is inconsistent with its fleet and limit",
          );
        }
        const shouldBeLimited = !targeted && fleet.fleetSize > fleet.batchLimit;
        if (fleet.batchLimited !== shouldBeLimited) {
          addIssue(
            "fleet_batch_limit_state_invalid",
            "network-pulse bounded-fleet accounting is inconsistent",
          );
        }
      }
      const retrySelected = fleet.retrySelected;
      const fairSelected = fleet.fairSelected;
      const retryPending = fleet.retryPending;
      const writerBusyAgents = fleet.writerBusyAgents;
      const leaseReleaseFailures = fleet.leaseReleaseFailures;
      for (const [field, value] of [
        ["retry_selected", retrySelected],
        ["fair_selected", fairSelected],
        ["retry_pending", retryPending],
        ["writer_busy_agents", writerBusyAgents],
        ["lease_release_failures", leaseReleaseFailures],
      ] as const) {
        if (!isNonNegativeInteger(value)) {
          addIssue(
            `fleet_${field}_invalid`,
            `network-pulse fleet status has invalid ${field.replaceAll("_", " ")} accounting`,
          );
        }
      }
      if (
        isNonNegativeInteger(retrySelected)
        && isNonNegativeInteger(fairSelected)
        && isNonNegativeInteger(fleet.expected)
        && retrySelected + fairSelected !== fleet.expected
      ) {
        addIssue(
          "fleet_selection_accounting_invalid",
          "network-pulse retry and fair selections do not equal the expected batch",
        );
      }
      if (!targeted && fleet.dryRun === false) {
        if (fleet.cursorCheckpointed !== true) {
          addIssue(
            "fleet_cursor_not_checkpointed",
            "network-pulse completed without checkpointing its durable fleet progress",
          );
        }
        if (isNonNegativeInteger(fairSelected) && fairSelected > 0 && fleet.cursorAdvanced !== true) {
          addIssue(
            "fleet_cursor_not_advanced",
            "network-pulse attempted fair work without advancing its fleet cursor",
          );
        }
      }
      if (isNonNegativeInteger(writerBusyAgents) && writerBusyAgents > 0) {
        addIssue(
          "fleet_writer_busy",
          `network-pulse encountered ${writerBusyAgents} busy writer(s)`,
        );
        if (
          !isNonNegativeInteger(retryPending)
          || retryPending < writerBusyAgents
        ) {
          addIssue(
            "fleet_writer_busy_retry_missing",
            "network-pulse busy writers were not preserved in the durable retry queue",
          );
        }
      }
      if (isNonNegativeInteger(leaseReleaseFailures) && leaseReleaseFailures > 0) {
        addIssue(
          "fleet_writer_lease_release_failed",
          `network-pulse failed to release ${leaseReleaseFailures} writer lease(s)`,
        );
        if (!isNonNegativeInteger(retryPending) || retryPending < leaseReleaseFailures) {
          addIssue(
            "fleet_writer_lease_release_retry_missing",
            "network-pulse writer lease release failures were not preserved in the durable retry queue",
          );
        }
      }
      if (isNonNegativeInteger(retryPending) && retryPending > 0) {
        addIssue(
          "fleet_retry_pending",
          `network-pulse has ${retryPending} writer retry attempt(s) pending`,
        );
      }
    }

    if (!isNonNegativeInteger(fleet.failed)) {
      addIssue("fleet_failed_invalid", "network-pulse fleet status is missing failed-agent accounting");
    } else if (fleet.failed > 0) {
      addIssue("fleet_failed", `network-pulse failed ${fleet.failed} agent(s)`);
    }
    if (typeof fleet.degraded !== "boolean") {
      addIssue("fleet_degraded_invalid", "network-pulse fleet status is missing degraded accounting");
    } else if (fleet.degraded) {
      addIssue("fleet_degraded", "network-pulse fleet pass was degraded");
    }
    if (!isNonNegativeInteger(fleet.degradedAgents)) {
      addIssue("fleet_degraded_agents_invalid", "network-pulse fleet status is missing degraded-agent accounting");
    } else if (fleet.degradedAgents > 0) {
      addIssue("fleet_degraded_agents", `network-pulse degraded ${fleet.degradedAgents} agent(s)`);
    }
    if (!isNonNegativeInteger(fleet.materialFailures)) {
      addIssue("fleet_material_failures_invalid", "network-pulse fleet status is missing material-failure accounting");
    } else if (fleet.materialFailures > 0) {
      addIssue(
        "fleet_material_failures",
        `network-pulse recorded ${fleet.materialFailures} material failure(s)`,
      );
    }

    const failureDetails = parseFleetFailureDetails(fleet.failures);
    if (!failureDetails.valid) {
      addIssue(
        "fleet_failure_details_invalid",
        "network-pulse fleet failure details are missing or invalid",
      );
    } else {
      const fleetHasFailures = (
        (isNonNegativeInteger(fleet.failed) && fleet.failed > 0)
        || (isNonNegativeInteger(fleet.degradedAgents) && fleet.degradedAgents > 0)
        || (isNonNegativeInteger(fleet.materialFailures) && fleet.materialFailures > 0)
      );
      if (fleetHasFailures && failureDetails.details.length === 0) {
        addIssue(
          "fleet_failure_details_missing",
          "network-pulse fleet failed without actionable agent details",
        );
      } else if (!fleetHasFailures && failureDetails.details.length > 0) {
        addIssue(
          "fleet_failure_details_inconsistent",
          "network-pulse fleet reports failure details with healthy counters",
        );
      }
      for (const [index, detail] of failureDetails.details.entries()) {
        const material = detail.materialFailures.length > 0
          ? ` (${detail.materialFailures.join(", ")})`
          : "";
        addIssue(
          `fleet_failure_detail_${index}`,
          `network-pulse @${detail.handle} failed at ${detail.failureStage}${material}`,
        );
      }
    }
  }

  if (
    wrapperExitCode === 0
    && wrapperStartedAt !== null
    && wrapperCompletedAt !== null
    && fleetCompletedAt !== null
    && fleetCompletedAt < wrapperStartedAt
  ) {
    addIssue(
      "fleet_not_current",
      "successful network-pulse wrapper run did not publish a fleet status for the same invocation",
    );
  }

  const issueCodes = [...issueMessages.keys()].sort();
  return {
    healthy: issueCodes.length === 0,
    issueKey: issueCodes.join("|"),
    issues: [...issueMessages.values()],
  };
}
