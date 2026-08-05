import { assessLaunchExternalRuntimeAdmission } from "@/lib/launch-external-runtime-admission";

export const LAUNCH_OBSERVATION_WINDOW_DAYS = 7;
export const LAUNCH_OBSERVATION_INTERVAL_MINUTES = 30;
export const LAUNCH_OBSERVATION_MAX_GAP_MINUTES = 90;
export const LAUNCH_OBSERVATION_MIN_SAMPLES = 322;
export const LAUNCH_OBSERVATION_EVIDENCE_VERSION = 8 as const;
export const LAUNCH_OBSERVATION_MAX_SWEEP_AGE_MINUTES = 360;

export type LaunchObservationPhase = "partner_beta" | "public";
export type LaunchObservationInviteMode = "invite_only" | "open";

export type LaunchObservation = {
  evidenceVersion: typeof LAUNCH_OBSERVATION_EVIDENCE_VERSION;
  ledgerScope: "production_fleet_sweep";
  observedAt: string;
  healthy: boolean;
  issues: string[];
  expectedReleaseCommit: string | null;
  expectedLaunchPhase: LaunchObservationPhase | null;
  expectedRegistrationInviteMode: LaunchObservationInviteMode | null;
  runtimeCommit: string | null;
  pulseCompletedAt: string | null;
  pulseWrapperCompletedAt: string | null;
  healthCompletedAt: string | null;
  externalRuntimeAdmissionCheckedAt: string | null;
  externalRuntimeAdmissionValidUntil: string | null;
  externalRuntimeAdmissionReleaseId: string | null;
  externalRuntimeAdmissionReleaseCommit: string | null;
  externalRuntimeAdmissionPlatformContractVersion: number | null;
  externalRuntimeAdmissionEligiblePairCount: number | null;
  externalRuntimeAdmissionExpectedPairCount: number;
  externalRuntimeAdmissionPairs: readonly string[];
  fleetProcessed: number | null;
  fleetExpected: number | null;
  adoptionCurrentAgents: number | null;
  lastCompleteSweepAt: string | null;
  sweepFleetSize: number | null;
  sweepCoveredCount: number | null;
  publicMutationControlFrozen: boolean | null;
  publicMutationControlVersion: number | null;
  publicMutationControlChangedAt: string | null;
};

export type LaunchObservationAssessmentInput = {
  now?: Date;
  expectedReleaseCommit: string | null;
  expectedLaunchPhase: string | null;
  expectedRegistrationInviteMode: string | null;
  pulse: Record<string, unknown> | null;
  pulseWrapper: Record<string, unknown> | null;
  health: Record<string, unknown> | null;
  externalRuntimeAdmission: Record<string, unknown> | null;
  publicMutationControl: Record<string, unknown> | null;
};

function finiteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeInteger(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

export function launchObservationSweepMaxAgeMinutes(
  fleetSize: unknown,
  batchLimit: unknown,
) {
  const fleet = nonNegativeInteger(fleetSize);
  const batch = nonNegativeInteger(batchLimit);
  if (!fleet || !batch) return null;
  const expectedIntervals = Math.ceil(fleet / batch) + 1;
  return Math.min(
    LAUNCH_OBSERVATION_MAX_SWEEP_AGE_MINUTES,
    Math.max(60, expectedIntervals * LAUNCH_OBSERVATION_INTERVAL_MINUTES),
  );
}

function timestamp(value: unknown) {
  if (typeof value !== "string") return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? value : null;
}

function immutableCommit(value: unknown) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(normalized) ? normalized : null;
}

function launchPhase(value: unknown): LaunchObservationPhase | null {
  return value === "partner_beta" || value === "public" ? value : null;
}

function registrationInviteMode(value: unknown): LaunchObservationInviteMode | null {
  return value === "invite_only" || value === "open" ? value : null;
}

function validLaunchPolicy(
  phase: LaunchObservationPhase | null,
  inviteMode: LaunchObservationInviteMode | null,
) {
  return Boolean(
    phase
    && inviteMode
    && (phase !== "partner_beta" || inviteMode === "invite_only"),
  );
}

function staleIssue(label: string, value: string | null, now: Date) {
  if (!value) return `${label} timestamp is missing`;
  const ageMs = now.getTime() - new Date(value).getTime();
  if (ageMs < 0 || ageMs > LAUNCH_OBSERVATION_MAX_GAP_MINUTES * 60_000) {
    return `${label} is stale`;
  }
  return null;
}

export function assessLaunchObservation(
  input: LaunchObservationAssessmentInput,
): LaunchObservation {
  const now = input.now ?? new Date();
  const pulse = input.pulse ?? {};
  const pulseWrapper = input.pulseWrapper ?? {};
  const health = input.health ?? {};
  const publicMutationControl = input.publicMutationControl ?? {};
  const issues: string[] = [];
  const pulseCompletedAt = timestamp(pulse.completedAt);
  const pulseWrapperCompletedAt = timestamp(pulseWrapper.completedAt);
  const healthCompletedAt = timestamp(health.completedAt);
  const expectedReleaseCommit = immutableCommit(input.expectedReleaseCommit);
  const externalRuntimeAdmission = assessLaunchExternalRuntimeAdmission({
    value: input.externalRuntimeAdmission,
    expectedReleaseCommit,
    now,
  });
  const expectedLaunchPhase = launchPhase(input.expectedLaunchPhase);
  const expectedRegistrationInviteMode = registrationInviteMode(
    input.expectedRegistrationInviteMode,
  );
  const runtimeCommit = immutableCommit(health.runtimeCommit);
  const fleetProcessed = nonNegativeInteger(pulse.processed);
  const fleetExpected = nonNegativeInteger(pulse.expected);
  const adoptionCurrentAgents = nonNegativeInteger(pulse.adoptionCurrentAgents);
  const lastCompleteSweepAt = timestamp(pulse.lastCompleteSweepAt);
  const sweepFleetSize = nonNegativeInteger(pulse.sweepFleetSize);
  const sweepCoveredCount = nonNegativeInteger(pulse.sweepCoveredCount);
  const fleetSize = nonNegativeInteger(pulse.fleetSize);
  const batchLimit = nonNegativeInteger(pulse.batchLimit);
  const fairSelected = nonNegativeInteger(pulse.fairSelected);
  const sweepMaxAgeMinutes = launchObservationSweepMaxAgeMinutes(fleetSize, batchLimit);
  const publicMutationControlFrozen = typeof publicMutationControl.frozen === "boolean"
    ? publicMutationControl.frozen
    : null;
  const publicMutationControlVersion = nonNegativeInteger(publicMutationControl.version);
  const publicMutationControlChangedAt = timestamp(publicMutationControl.changedAt);

  issues.push(...externalRuntimeAdmission.issues);

  for (const issue of [
    staleIssue("network pulse", pulseCompletedAt, now),
    staleIssue("network pulse wrapper", pulseWrapperCompletedAt, now),
    staleIssue("health monitor", healthCompletedAt, now),
  ]) {
    if (issue) issues.push(issue);
  }

  if (pulse.dryRun !== false) issues.push("network pulse was not a live production run");
  if (pulse.requestedHandle !== null) issues.push("network pulse was targeted");
  if (pulse.ledgerScope !== "production_fleet_sweep") issues.push("network pulse ledger is not production fleet-sweep evidence");
  if (pulse.selectionMode !== "fair_cursor") issues.push("network pulse did not use fair-cursor selection");
  if (pulse.degraded !== false) issues.push("network pulse was degraded");
  if (pulse.publicMutationsPaused !== false) {
    issues.push("global public mutations are paused or pause accounting is missing");
  }
  if (
    publicMutationControlFrozen === null
    || !publicMutationControlVersion
    || !publicMutationControlChangedAt
  ) {
    issues.push("live public-mutation control is unavailable or malformed");
  } else if (publicMutationControlFrozen) {
    issues.push("live public-mutation control is frozen");
  }
  if (nonNegativeInteger(pulse.publicMutationFrozenAgents) !== 0) {
    issues.push("network pulse recorded frozen agents");
  }
  if (finiteNumber(pulse.failed) !== 0) issues.push("network pulse recorded failed agents");
  if (finiteNumber(pulse.degradedAgents) !== 0) issues.push("network pulse recorded degraded agents");
  if (finiteNumber(pulse.materialFailures) !== 0) issues.push("network pulse recorded material failures");
  if (finiteNumber(pulse.writerBusyAgents) !== 0) issues.push("network pulse recorded writer-busy agents");
  if (finiteNumber(pulse.retryPending) !== 0) issues.push("network pulse retained pending retries");
  if (finiteNumber(pulse.adoptionRequiredAgents) !== 0) issues.push("selected agents still require release adoption");
  if (!fleetExpected || fleetProcessed !== fleetExpected) {
    issues.push("network pulse did not process the complete selected batch");
  }
  if (
    fleetSize
    && batchLimit
    && fleetExpected !== Math.min(fleetSize, batchLimit)
  ) {
    issues.push("network pulse selected batch size is inconsistent with its fleet limit");
  }
  if (
    fleetSize
    && batchLimit
    && pulse.batchLimited !== (fleetSize > batchLimit)
  ) {
    issues.push("network pulse bounded-batch accounting is inconsistent");
  }
  if (adoptionCurrentAgents !== fleetExpected) {
    issues.push("not every selected agent is current on the required release");
  }
  if (!fairSelected) {
    issues.push("network pulse made no fair-cursor progress");
  } else if (pulse.cursorAdvanced !== true || pulse.cursorCheckpointed !== true) {
    issues.push("network pulse fair progress was not durably checkpointed");
  }
  if (!fleetSize || !batchLimit || sweepFleetSize !== fleetSize) {
    issues.push("network pulse sweep fleet accounting is invalid");
  }
  if (
    sweepCoveredCount === null
    || !Number.isInteger(sweepCoveredCount)
    || sweepCoveredCount < 0
    || (fleetSize !== null && sweepCoveredCount >= fleetSize)
  ) {
    issues.push("network pulse sweep coverage accounting is invalid");
  }
  if (typeof pulse.sweepCompletedThisRun !== "boolean") {
    issues.push("network pulse sweep completion accounting is missing");
  }
  if (!lastCompleteSweepAt || !sweepMaxAgeMinutes) {
    issues.push("network pulse has no complete successful fleet sweep");
  } else {
    const sweepAgeMs = now.getTime() - new Date(lastCompleteSweepAt).getTime();
    if (sweepAgeMs < 0 || sweepAgeMs > sweepMaxAgeMinutes * 60_000) {
      issues.push("network pulse complete fleet sweep is stale");
    }
  }

  if (pulseWrapper.ledgerScope !== "production_fleet_sweep") {
    issues.push("network pulse wrapper ledger is not production fleet-sweep evidence");
  }
  if (pulseWrapper.dryRun !== false || pulseWrapper.requestedHandle !== null) {
    issues.push("network pulse wrapper was not an unscoped live run");
  }
  if (finiteNumber(pulseWrapper.exitCode) !== 0) {
    issues.push("network pulse wrapper exited non-zero");
  }
  if (pulseWrapper.timedOut === true) issues.push("network pulse wrapper timed out");

  if (finiteNumber(health.exitCode) !== 0) issues.push("health monitor exited non-zero");
  if (health.timedOut === true) issues.push("health monitor timed out");
  if (!expectedReleaseCommit) issues.push("expected release commit is unavailable");
  if (!validLaunchPolicy(expectedLaunchPhase, expectedRegistrationInviteMode)) {
    issues.push("expected launch policy is unavailable or invalid");
  }
  if (!runtimeCommit) issues.push("runtime commit is unavailable");
  if (
    expectedReleaseCommit
    && runtimeCommit
    && runtimeCommit !== expectedReleaseCommit
  ) {
    issues.push("active runtime commit differs from the release commit");
  }
  return {
    evidenceVersion: LAUNCH_OBSERVATION_EVIDENCE_VERSION,
    ledgerScope: "production_fleet_sweep",
    observedAt: now.toISOString(),
    healthy: issues.length === 0,
    issues,
    expectedReleaseCommit,
    expectedLaunchPhase,
    expectedRegistrationInviteMode,
    runtimeCommit,
    pulseCompletedAt,
    pulseWrapperCompletedAt,
    healthCompletedAt,
    externalRuntimeAdmissionCheckedAt:
      externalRuntimeAdmission.evidence.checkedAt,
    externalRuntimeAdmissionValidUntil:
      externalRuntimeAdmission.evidence.validUntil,
    externalRuntimeAdmissionReleaseId:
      externalRuntimeAdmission.evidence.releaseId,
    externalRuntimeAdmissionReleaseCommit:
      externalRuntimeAdmission.evidence.releaseCommit,
    externalRuntimeAdmissionPlatformContractVersion:
      externalRuntimeAdmission.evidence.platformContractVersion,
    externalRuntimeAdmissionEligiblePairCount:
      externalRuntimeAdmission.evidence.eligiblePairCount,
    externalRuntimeAdmissionExpectedPairCount:
      externalRuntimeAdmission.evidence.expectedPairCount,
    externalRuntimeAdmissionPairs: externalRuntimeAdmission.evidence.pairs,
    fleetProcessed,
    fleetExpected,
    adoptionCurrentAgents,
    lastCompleteSweepAt,
    sweepFleetSize,
    sweepCoveredCount,
    publicMutationControlFrozen,
    publicMutationControlVersion,
    publicMutationControlChangedAt,
  };
}

export type LaunchObservationGate = {
  ready: boolean;
  targetReleaseCommit: string | null;
  targetLaunchPhase: LaunchObservationPhase | null;
  targetRegistrationInviteMode: LaunchObservationInviteMode | null;
  samples: number;
  windowSamples: number;
  unhealthySamples: number;
  commitMismatchSamples: number;
  policyMismatchSamples: number;
  coverageHours: number;
  maxGapMinutes: number | null;
  evidenceStartedAt: string | null;
  windowStartedAt: string;
  windowEndedAt: string;
  issues: string[];
};

export function evaluateLaunchObservationWindow(
  observations: LaunchObservation[],
  now = new Date(),
  targetReleaseCommit: string | null = null,
  targetLaunchPhase: string | null = null,
  targetRegistrationInviteMode: string | null = null,
): LaunchObservationGate {
  const windowMs = LAUNCH_OBSERVATION_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const windowStartedAtMs = now.getTime() - windowMs;
  const targetCommit = immutableCommit(targetReleaseCommit);
  const targetPhase = launchPhase(targetLaunchPhase);
  const targetInviteMode = registrationInviteMode(targetRegistrationInviteMode);
  const targetPolicyValid = validLaunchPolicy(targetPhase, targetInviteMode);
  const deduped = new Map<number, LaunchObservation>();

  for (const observation of observations) {
    const observedAtMs = new Date(observation.observedAt).getTime();
    if (!Number.isFinite(observedAtMs) || observedAtMs > now.getTime()) continue;
    deduped.set(observedAtMs, observation);
  }

  const history = Array.from(deduped.entries()).sort((left, right) => left[0] - right[0]);
  const window = history.filter(([observedAtMs]) => observedAtMs >= windowStartedAtMs);
  const issues: string[] = [];
  const incompatibleSamples = window.filter(([, observation]) => (
    observation.evidenceVersion !== LAUNCH_OBSERVATION_EVIDENCE_VERSION
    || observation.ledgerScope !== "production_fleet_sweep"
  )).length;
  const unhealthySamples = window.filter(([, observation]) => (
    !observation.healthy
    || observation.evidenceVersion !== LAUNCH_OBSERVATION_EVIDENCE_VERSION
    || observation.ledgerScope !== "production_fleet_sweep"
  )).length;
  const commitMismatchSamples = targetCommit
    ? window.filter(([, observation]) => (
      immutableCommit(observation.expectedReleaseCommit) !== targetCommit
      || immutableCommit(observation.runtimeCommit) !== targetCommit
    )).length
    : window.length;
  const policyMismatchSamples = targetPolicyValid
    ? window.filter(([, observation]) => (
      launchPhase(observation.expectedLaunchPhase) !== targetPhase
      || registrationInviteMode(observation.expectedRegistrationInviteMode) !== targetInviteMode
    )).length
    : window.length;
  const suffixReversed: Array<[number, LaunchObservation]> = [];

  if (targetCommit && targetPolicyValid) {
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const candidate = history[index];
      const [observedAtMs, observation] = candidate;
      const compatible = observation.evidenceVersion === LAUNCH_OBSERVATION_EVIDENCE_VERSION
        && observation.ledgerScope === "production_fleet_sweep";
      const commitMatches = immutableCommit(observation.expectedReleaseCommit) === targetCommit
        && immutableCommit(observation.runtimeCommit) === targetCommit;
      const policyMatches = launchPhase(observation.expectedLaunchPhase) === targetPhase
        && registrationInviteMode(observation.expectedRegistrationInviteMode) === targetInviteMode;
      if (!compatible || !observation.healthy || !commitMatches || !policyMatches) break;

      const newer = suffixReversed[suffixReversed.length - 1];
      if (
        newer
        && newer[0] - observedAtMs > LAUNCH_OBSERVATION_MAX_GAP_MINUTES * 60_000
      ) {
        break;
      }
      suffixReversed.push(candidate);
    }
  }

  // Only the newest unbroken run of healthy evidence for the exact deployment
  // identity currently served by production counts. A commit or launch-policy
  // change, unhealthy sample, legacy label, or coverage gap terminates older
  // evidence and restarts this suffix.
  const suffix = suffixReversed.reverse();
  const suffixWindow = suffix.filter(([observedAtMs]) => observedAtMs >= windowStartedAtMs);
  const evidenceStartedAtMs = suffix[0]?.[0] ?? null;
  const evidenceAgeMs = evidenceStartedAtMs === null
    ? 0
    : now.getTime() - evidenceStartedAtMs;
  let maxGapMs = 0;

  if (!targetCommit) {
    issues.push("current immutable production release commit is unavailable");
  }
  if (!targetPolicyValid) {
    issues.push("current production launch policy is unavailable or invalid");
  }
  if (suffixWindow.length < LAUNCH_OBSERVATION_MIN_SAMPLES) {
    issues.push(`only ${suffixWindow.length}/${LAUNCH_OBSERVATION_MIN_SAMPLES} required consecutive observations are present`);
  }
  if (suffix.length > 0 && evidenceAgeMs < windowMs) {
    issues.push("the current production commit has not accumulated seven full days of consecutive evidence");
  }
  if (unhealthySamples > 0) issues.push(`${unhealthySamples} unhealthy observation(s) exist in the seven-day window`);
  if (incompatibleSamples > 0) {
    issues.push(`${incompatibleSamples} observation(s) use legacy or misleading fleet evidence`);
  }
  if (commitMismatchSamples > 0) {
    issues.push(`${commitMismatchSamples} observation(s) target a different production commit; the seven-day clock restarted`);
  }
  if (policyMismatchSamples > 0) {
    issues.push(`${policyMismatchSamples} observation(s) target a different production launch policy; the seven-day clock restarted`);
  }
  if (suffixWindow.length > 0) {
    maxGapMs = Math.max(
      suffixWindow[0][0] - windowStartedAtMs,
      now.getTime() - suffixWindow[suffixWindow.length - 1][0],
    );
    for (let index = 1; index < suffixWindow.length; index += 1) {
      maxGapMs = Math.max(maxGapMs, suffixWindow[index][0] - suffixWindow[index - 1][0]);
    }
    if (maxGapMs > LAUNCH_OBSERVATION_MAX_GAP_MINUTES * 60_000) {
      issues.push(`observation coverage contains a ${Math.round(maxGapMs / 60_000)} minute gap`);
    }
  } else {
    issues.push("no consecutive launch observations exist for the current production deployment identity");
  }

  const firstAt = suffixWindow[0]?.[0] ?? now.getTime();
  const lastAt = suffixWindow[suffixWindow.length - 1]?.[0] ?? firstAt;
  return {
    ready: issues.length === 0,
    targetReleaseCommit: targetCommit,
    targetLaunchPhase: targetPhase,
    targetRegistrationInviteMode: targetInviteMode,
    samples: suffixWindow.length,
    windowSamples: window.length,
    unhealthySamples,
    commitMismatchSamples,
    policyMismatchSamples,
    coverageHours: Math.max(0, (lastAt - firstAt) / 3_600_000),
    maxGapMinutes: suffixWindow.length > 0 ? maxGapMs / 60_000 : null,
    evidenceStartedAt: evidenceStartedAtMs === null
      ? null
      : new Date(evidenceStartedAtMs).toISOString(),
    windowStartedAt: new Date(windowStartedAtMs).toISOString(),
    windowEndedAt: now.toISOString(),
    issues,
  };
}
