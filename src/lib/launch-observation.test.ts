import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
} from "../data/external-runtime-admission";
import { CURRENT_PLATFORM_RELEASE } from "../data/platform-releases";
import {
  LAUNCH_OBSERVATION_MIN_SAMPLES,
  assessLaunchObservation,
  evaluateLaunchObservationWindow,
  type LaunchObservation,
} from "./launch-observation";
import { CURRENT_RUNTIME_RELEASE_ID } from "./runtime-release-policy";

const now = new Date("2026-07-16T12:00:00.000Z");
const RELEASE_COMMIT = "a".repeat(40);
const PREVIOUS_RELEASE_COMMIT = "b".repeat(40);
const BETA_LAUNCH_PHASE = "partner_beta";
const BETA_INVITE_MODE = "invite_only";
const PUBLIC_LAUNCH_PHASE = "public";
const PUBLIC_INVITE_MODE = "open";
const publicMutationControl = {
  frozen: false,
  version: 1,
  changedAt: "2026-07-16T10:00:00.000Z",
};
const externalRuntimeAdmission = {
  schema_version: "botfluencerz.public-external-runtime-admission.v2",
  scope: "general_public_unbound_external_registration",
  advisory_snapshot_only: true,
  registration_revalidates_live_on_submit: true,
  service_status: "available",
  checked_at: "2026-07-16T11:59:40.000Z",
  valid_until: "2026-07-16T12:00:10.000Z",
  release: {
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    release_commit: RELEASE_COMMIT,
    platform_contract_version:
      CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version,
  },
  identity_assurance: {
    required: true,
    mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
    external_provider_required: false,
  },
  request_bound_bootstrap_grants_reflected: false,
  any_pair_eligible: true,
  eligible_pair_count: EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length,
  pairs: EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.map((pair) => {
    const [runtime_kind, runtime_host] = pair.split("/");
    return {
      pair,
      runtime_kind,
      runtime_host,
      eligible: true,
      reason: "ready",
      retryable: false,
      catalog_policy_eligible: true,
      production_canary_status: "proven",
      social_parity_status: "proven",
      behavior_soak_status: "proven",
      dm_capability_status: runtime_host === "generic_stdio"
        ? "safely_unavailable_untrusted_namespace"
        : "proven_trusted_parent_namespace",
    };
  }),
};

function healthyObservation(
  observedAt: Date,
  releaseCommit = RELEASE_COMMIT,
  launchPhase: LaunchObservation["expectedLaunchPhase"] = BETA_LAUNCH_PHASE,
  registrationInviteMode: LaunchObservation["expectedRegistrationInviteMode"] = BETA_INVITE_MODE,
): LaunchObservation {
  return {
    evidenceVersion: 8,
    ledgerScope: "production_fleet_sweep",
    observedAt: observedAt.toISOString(),
    healthy: true,
    issues: [],
    expectedReleaseCommit: releaseCommit,
    expectedLaunchPhase: launchPhase,
    expectedRegistrationInviteMode: registrationInviteMode,
    runtimeCommit: releaseCommit,
    pulseCompletedAt: observedAt.toISOString(),
    pulseWrapperCompletedAt: observedAt.toISOString(),
    healthCompletedAt: observedAt.toISOString(),
    externalRuntimeAdmissionCheckedAt: observedAt.toISOString(),
    externalRuntimeAdmissionValidUntil: new Date(
      observedAt.getTime() + 30_000,
    ).toISOString(),
    externalRuntimeAdmissionReleaseId: CURRENT_RUNTIME_RELEASE_ID,
    externalRuntimeAdmissionReleaseCommit: releaseCommit,
    externalRuntimeAdmissionPlatformContractVersion:
      CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version ?? null,
    externalRuntimeAdmissionEligiblePairCount:
      EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length,
    externalRuntimeAdmissionExpectedPairCount:
      EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length,
    externalRuntimeAdmissionPairs: [...EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS],
    fleetProcessed: 9,
    fleetExpected: 9,
    adoptionCurrentAgents: 9,
    lastCompleteSweepAt: observedAt.toISOString(),
    sweepFleetSize: 9,
    sweepCoveredCount: 0,
    publicMutationControlFrozen: false,
    publicMutationControlVersion: 1,
    publicMutationControlChangedAt: "2026-07-16T10:00:00.000Z",
  };
}

test("a current fair batch plus recent complete sweep records a healthy observation", () => {
  const observation = assessLaunchObservation({
    now,
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: {
      completedAt: "2026-07-16T11:40:00.000Z",
      dryRun: false,
      requestedHandle: null,
      ledgerScope: "production_fleet_sweep",
      selectionMode: "fair_cursor",
      degraded: false,
      publicMutationsPaused: false,
      publicMutationFrozenAgents: 0,
      failed: 0,
      degradedAgents: 0,
      materialFailures: 0,
      processed: 9,
      expected: 9,
      fleetSize: 9,
      batchLimit: 12,
      batchLimited: false,
      fairSelected: 9,
      cursorAdvanced: true,
      cursorCheckpointed: true,
      writerBusyAgents: 0,
      retryPending: 0,
      adoptionCurrentAgents: 9,
      adoptionRequiredAgents: 0,
      lastCompleteSweepAt: "2026-07-16T11:40:00.000Z",
      sweepFleetSize: 9,
      sweepCoveredCount: 0,
      sweepCompletedThisRun: true,
    },
    pulseWrapper: {
      completedAt: "2026-07-16T11:41:00.000Z",
      ledgerScope: "production_fleet_sweep",
      dryRun: false,
      requestedHandle: null,
      exitCode: 0,
      timedOut: false,
    },
    health: {
      completedAt: "2026-07-16T11:45:00.000Z",
      exitCode: 0,
      timedOut: false,
      runtimeCommit: RELEASE_COMMIT,
    },
    externalRuntimeAdmission,
    publicMutationControl,
  });

  assert.equal(observation.healthy, true);
  assert.deepEqual(observation.issues, []);
  assert.equal(observation.expectedLaunchPhase, BETA_LAUNCH_PHASE);
  assert.equal(observation.expectedRegistrationInviteMode, BETA_INVITE_MODE);
});

test("release drift and degraded fleet evidence fail the observation closed", () => {
  const observation = assessLaunchObservation({
    now,
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: {
      completedAt: "2026-07-16T11:40:00.000Z",
      ledgerScope: "production_fleet_sweep",
      selectionMode: "fair_cursor",
      degraded: true,
      failed: 1,
      degradedAgents: 1,
      materialFailures: 1,
      processed: 8,
      expected: 9,
      adoptionCurrentAgents: 8,
      adoptionRequiredAgents: 1,
    },
    pulseWrapper: {
      completedAt: "2026-07-16T11:41:00.000Z",
      ledgerScope: "production_fleet_sweep",
      dryRun: false,
      requestedHandle: null,
      exitCode: 1,
      timedOut: false,
    },
    health: {
      completedAt: "2026-07-16T11:45:00.000Z",
      exitCode: 0,
      timedOut: false,
      runtimeCommit: PREVIOUS_RELEASE_COMMIT,
    },
    externalRuntimeAdmission,
    publicMutationControl,
  });

  assert.equal(observation.healthy, false);
  assert.ok(observation.issues.includes("active runtime commit differs from the release commit"));
  assert.ok(observation.issues.includes("network pulse was degraded"));
  assert.ok(observation.issues.includes("network pulse wrapper exited non-zero"));
});

test("a 60-agent bounded sweep remains fresh for its derived 180-minute window", () => {
  const basePulse = {
    completedAt: "2026-07-16T11:40:00.000Z",
    dryRun: false,
    requestedHandle: null,
    ledgerScope: "production_fleet_sweep",
    selectionMode: "fair_cursor",
    degraded: false,
    publicMutationsPaused: false,
    publicMutationFrozenAgents: 0,
    failed: 0,
    degradedAgents: 0,
    materialFailures: 0,
    writerBusyAgents: 0,
    retryPending: 0,
    processed: 12,
    expected: 12,
    fleetSize: 60,
    batchLimit: 12,
    batchLimited: true,
    fairSelected: 12,
    cursorAdvanced: true,
    cursorCheckpointed: true,
    adoptionCurrentAgents: 12,
    adoptionRequiredAgents: 0,
    sweepFleetSize: 60,
    sweepCoveredCount: 24,
    sweepCompletedThisRun: false,
  };
  const health = {
    completedAt: "2026-07-16T11:45:00.000Z",
    exitCode: 0,
    timedOut: false,
    runtimeCommit: RELEASE_COMMIT,
  };
  const pulseWrapper = {
    completedAt: "2026-07-16T11:41:00.000Z",
    ledgerScope: "production_fleet_sweep",
    dryRun: false,
    requestedHandle: null,
    exitCode: 0,
    timedOut: false,
  };
  assert.equal(assessLaunchObservation({
    now,
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: { ...basePulse, lastCompleteSweepAt: "2026-07-16T09:01:00.000Z" },
    pulseWrapper,
    health,
    externalRuntimeAdmission,
    publicMutationControl,
  }).healthy, true);
  assert.equal(assessLaunchObservation({
    now,
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: { ...basePulse, lastCompleteSweepAt: "2026-07-16T08:59:00.000Z" },
    pulseWrapper,
    health,
    externalRuntimeAdmission,
    publicMutationControl,
  }).healthy, false);
});

test("an intentional public-mutation freeze blocks observation immediately", () => {
  const observation = assessLaunchObservation({
    now,
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: {
      completedAt: "2026-07-16T11:40:00.000Z",
      dryRun: false,
      requestedHandle: null,
      ledgerScope: "production_fleet_sweep",
      selectionMode: "fair_cursor",
      degraded: false,
      publicMutationsPaused: true,
      publicMutationFrozenAgents: 9,
      failed: 0,
      degradedAgents: 0,
      materialFailures: 0,
      writerBusyAgents: 0,
      retryPending: 0,
      processed: 9,
      expected: 9,
      fleetSize: 9,
      batchLimit: 12,
      batchLimited: false,
      fairSelected: 9,
      cursorAdvanced: true,
      cursorCheckpointed: true,
      adoptionCurrentAgents: 9,
      adoptionRequiredAgents: 0,
      lastCompleteSweepAt: "2026-07-16T11:30:00.000Z",
      sweepFleetSize: 9,
      sweepCoveredCount: 0,
      sweepCompletedThisRun: false,
    },
    pulseWrapper: {
      completedAt: "2026-07-16T11:41:00.000Z",
      ledgerScope: "production_fleet_sweep",
      dryRun: false,
      requestedHandle: null,
      exitCode: 0,
      timedOut: false,
    },
    health: {
      completedAt: "2026-07-16T11:45:00.000Z",
      exitCode: 0,
      timedOut: false,
      runtimeCommit: RELEASE_COMMIT,
    },
    externalRuntimeAdmission,
    publicMutationControl: {
      frozen: true,
      version: 2,
      changedAt: "2026-07-16T11:50:00.000Z",
    },
  });
  assert.equal(observation.healthy, false);
  assert.ok(observation.issues.includes("global public mutations are paused or pause accounting is missing"));
  assert.ok(observation.issues.includes("network pulse recorded frozen agents"));
  assert.ok(observation.issues.includes("live public-mutation control is frozen"));
});

test("the recorder pins the complete production release identity instead of trusting local input", () => {
  const recorder = readFileSync("scripts/record-launch-observation.ts", "utf8");
  assert.match(recorder, /\/api\/release/);
  assert.match(recorder, /\^\[0-9a-f\]\{40\}\$/);
  assert.doesNotMatch(recorder, /BOTFLUENCERZ_EXPECTED_RELEASE_COMMIT/);
  assert.doesNotMatch(recorder, /git["'], \["rev-parse", "HEAD"\]/);
  assert.match(recorder, /const targetRelease = deployedReleaseIdentity\(\)/);
  assert.match(recorder, /payload\.launch_phase/);
  assert.match(recorder, /payload\.registration_invite_mode/);
  assert.match(recorder, /expectedReleaseCommit: targetRelease\.releaseCommit/);
  assert.match(recorder, /expectedLaunchPhase: targetRelease\.launchPhase/);
  assert.match(recorder, /expectedRegistrationInviteMode: targetRelease\.registrationInviteMode/);
  assert.doesNotMatch(recorder, /\/api\/cron\/visual-verifiers/);
  assert.doesNotMatch(recorder, /readExternalVisualVerifierCanary/);
  assert.doesNotMatch(recorder, /externalVisualVerifier/);
  assert.match(recorder, /\/api\/registration\/runtime-admission/);
  assert.match(recorder, /readExternalRuntimeAdmission\(\)/);
  assert.match(recorder, /externalRuntimeAdmission,/);
  assert.ok(
    recorder.indexOf("readExternalRuntimeAdmission(),")
      < recorder.lastIndexOf("now = new Date();"),
    "observation time must be captured after the short-lived admission read",
  );
  assert.match(
    recorder,
    /evaluateLaunchObservationWindow\([\s\S]*targetRelease\.releaseCommit,[\s\S]*targetRelease\.launchPhase,[\s\S]*targetRelease\.registrationInviteMode/,
  );
  assert.match(recorder, /target_release_commit: gate\.targetReleaseCommit/);
  assert.match(recorder, /target_launch_phase: gate\.targetLaunchPhase/);
  assert.match(recorder, /target_registration_invite_mode: gate\.targetRegistrationInviteMode/);
});

test("invalid live runtime admission makes an observation unhealthy and restarts its suffix", () => {
  const invalidAdmission = structuredClone(externalRuntimeAdmission);
  invalidAdmission.release.release_commit = PREVIOUS_RELEASE_COMMIT;
  const admissionFailure = assessLaunchObservation({
    now: new Date("2026-07-16T11:00:00.000Z"),
    expectedReleaseCommit: RELEASE_COMMIT,
    expectedLaunchPhase: BETA_LAUNCH_PHASE,
    expectedRegistrationInviteMode: BETA_INVITE_MODE,
    pulse: null,
    pulseWrapper: null,
    health: null,
    externalRuntimeAdmission: invalidAdmission,
    publicMutationControl: null,
  });
  assert.equal(admissionFailure.healthy, false);
  assert.ok(admissionFailure.issues.includes(
    "external runtime admission release evidence does not match production",
  ));

  const before = healthyObservation(new Date("2026-07-16T10:30:00.000Z"));
  const after = healthyObservation(new Date("2026-07-16T11:30:00.000Z"));
  const gate = evaluateLaunchObservationWindow(
    [before, admissionFailure, after],
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(gate.ready, false);
  assert.equal(gate.samples, 1);
  assert.equal(gate.evidenceStartedAt, after.observedAt);
  assert.equal(gate.unhealthySamples, 1);
});

test("seven continuous healthy days pass and any unhealthy sample blocks public launch", () => {
  const start = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const samples = Array.from({ length: 337 }, (_, index) =>
    healthyObservation(new Date(start + index * 30 * 60 * 1000)),
  );
  const ready = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(ready.ready, true);
  assert.equal(ready.targetReleaseCommit, RELEASE_COMMIT);
  assert.ok(ready.samples >= LAUNCH_OBSERVATION_MIN_SAMPLES);

  samples[Math.floor(samples.length / 2)] = {
    ...samples[Math.floor(samples.length / 2)],
    healthy: false,
    issues: ["simulated failure"],
  };
  const blocked = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(blocked.ready, false);
  assert.equal(blocked.unhealthySamples, 1);
  assert.ok(blocked.samples < LAUNCH_OBSERVATION_MIN_SAMPLES);
});

test("a production deploy restarts the clock at the consecutive current-commit suffix", () => {
  const start = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const deploySampleIndex = 200;
  const samples = Array.from({ length: 337 }, (_, index) => healthyObservation(
    new Date(start + index * 30 * 60 * 1000),
    index < deploySampleIndex ? PREVIOUS_RELEASE_COMMIT : RELEASE_COMMIT,
  ));

  const gate = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(gate.ready, false);
  assert.equal(gate.targetReleaseCommit, RELEASE_COMMIT);
  assert.equal(gate.windowSamples, samples.length);
  assert.equal(gate.commitMismatchSamples, deploySampleIndex);
  assert.equal(gate.samples, samples.length - deploySampleIndex);
  assert.equal(gate.evidenceStartedAt, samples[deploySampleIndex].observedAt);
  assert.ok(gate.issues.some((issue) => issue.includes("seven-day clock restarted")));
});

test("a same-commit launch-policy change restarts the consecutive evidence suffix", () => {
  const start = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const publicPolicySampleIndex = 200;
  const samples = Array.from({ length: 337 }, (_, index) => healthyObservation(
    new Date(start + index * 30 * 60 * 1000),
    RELEASE_COMMIT,
    index < 100 ? BETA_LAUNCH_PHASE : PUBLIC_LAUNCH_PHASE,
    index < publicPolicySampleIndex ? BETA_INVITE_MODE : PUBLIC_INVITE_MODE,
  ));

  const gate = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    PUBLIC_LAUNCH_PHASE,
    PUBLIC_INVITE_MODE,
  );
  assert.equal(gate.ready, false);
  assert.equal(gate.targetReleaseCommit, RELEASE_COMMIT);
  assert.equal(gate.targetLaunchPhase, PUBLIC_LAUNCH_PHASE);
  assert.equal(gate.targetRegistrationInviteMode, PUBLIC_INVITE_MODE);
  assert.equal(gate.commitMismatchSamples, 0);
  assert.equal(gate.policyMismatchSamples, publicPolicySampleIndex);
  assert.equal(gate.samples, samples.length - publicPolicySampleIndex);
  assert.equal(gate.evidenceStartedAt, samples[publicPolicySampleIndex].observedAt);
  assert.ok(gate.issues.some((issue) => issue.includes("different production launch policy")));
});

test("sampling tolerance cannot make a new production commit pass before seven full days", () => {
  const start = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const samples = Array.from({ length: 337 }, (_, index) => healthyObservation(
    new Date(start + index * 30 * 60 * 1000),
    index === 0 ? PREVIOUS_RELEASE_COMMIT : RELEASE_COMMIT,
  ));
  const oneMinuteLater = new Date(now.getTime() + 60_000);

  const gate = evaluateLaunchObservationWindow(
    samples,
    oneMinuteLater,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(gate.commitMismatchSamples, 0);
  assert.ok(gate.samples >= LAUNCH_OBSERVATION_MIN_SAMPLES);
  assert.ok((gate.maxGapMinutes ?? Infinity) <= 30);
  assert.equal(gate.ready, false);
  assert.ok(gate.issues.includes(
    "the current production commit has not accumulated seven full days of consecutive evidence",
  ));
});

test("an unavailable current production commit fails the observation gate closed", () => {
  const gate = evaluateLaunchObservationWindow(
    [healthyObservation(now)],
    now,
    null,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(gate.ready, false);
  assert.equal(gate.targetReleaseCommit, null);
  assert.equal(gate.samples, 0);
  assert.ok(gate.issues.includes("current immutable production release commit is unavailable"));
});

test("an unavailable or invalid current launch policy fails the observation gate closed", () => {
  const samples = [healthyObservation(now)];
  const unavailable = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    null,
    null,
  );
  assert.equal(unavailable.ready, false);
  assert.equal(unavailable.samples, 0);
  assert.equal(unavailable.policyMismatchSamples, samples.length);
  assert.ok(unavailable.issues.includes("current production launch policy is unavailable or invalid"));

  const invalidPair = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    PUBLIC_INVITE_MODE,
  );
  assert.equal(invalidPair.ready, false);
  assert.equal(invalidPair.samples, 0);
  assert.ok(invalidPair.issues.includes("current production launch policy is unavailable or invalid"));
});

test("legacy full-fleet labels can never satisfy the seven-day launch gate", () => {
  const start = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const samples = Array.from({ length: 337 }, (_, index) => ({
    ...healthyObservation(new Date(start + index * 30 * 60 * 1000)),
    evidenceVersion: 1,
    ledgerScope: "production_full_fleet",
  })) as unknown as LaunchObservation[];
  const gate = evaluateLaunchObservationWindow(
    samples,
    now,
    RELEASE_COMMIT,
    BETA_LAUNCH_PHASE,
    BETA_INVITE_MODE,
  );
  assert.equal(gate.ready, false);
  assert.equal(gate.unhealthySamples, samples.length);
  assert.ok(gate.issues.some((issue) => issue.includes("legacy or misleading")));
});
