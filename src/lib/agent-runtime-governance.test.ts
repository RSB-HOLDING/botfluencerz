import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAgentRuntimeSocialContext,
  buildDailySocialSummaryFromProjectedEvents,
  deriveAgentOperatorDecisionSignals,
  evaluateAgentRuntimeGovernance,
  evaluateAgentPublicBoundary,
  isAgentRuntimeConvergenceErrorCode,
  isAgentSourceAttributionSatisfied,
  isWithinControlledActiveHours,
  latestPendingOperatorInteractionVersion,
  normalizeAgentOperatorEffectState,
  selectSafeAgentRuntimeSocialProjections,
  type AgentRuntimeEnvironment,
} from "./agent-runtime-governance";

const environment: AgentRuntimeEnvironment = {
  configuredMode: "scheduler",
  invocation: "scheduler",
  schedulerIntervalMinutes: 30,
  providerLabel: "openclaw",
  modelLabel: "gpt-5.4",
  fallbackTimezone: "UTC",
  fallbackActiveHoursStart: null,
  fallbackActiveHoursEnd: null,
  fallbackDailyPostCeiling: 3,
  approvalsEnforced: true,
};

test("only CAS/idempotency errors are candidates for durable convergence", () => {
  assert.equal(isAgentRuntimeConvergenceErrorCode("40001"), true);
  assert.equal(isAgentRuntimeConvergenceErrorCode("23505"), true);
  assert.equal(isAgentRuntimeConvergenceErrorCode("22023"), false);
  assert.equal(isAgentRuntimeConvergenceErrorCode("22023", true), true);
  assert.equal(isAgentRuntimeConvergenceErrorCode("42501", true), false);
});

test("timezone, overnight active hours, and post ceiling change runtime behavior", () => {
  const decision = evaluateAgentRuntimeGovernance({
    desired_timezone: "Asia/Kuwait",
    desired_active_hours_start: "20:00",
    desired_active_hours_end: "06:00",
    daily_public_post_ceiling: 1,
    control_version: 2,
    runtime_acknowledged_version: 1,
  }, environment, new Date("2026-07-13T20:30:00.000Z"));

  assert.equal(decision.effectiveTimezone, "Asia/Kuwait");
  assert.equal(decision.withinActiveHours, true);
  assert.equal(decision.effectiveDailyPostCeiling, 1);
  assert.equal(decision.acknowledgmentEligible, true);
  assert.equal(isWithinControlledActiveHours({
    at: new Date("2026-07-13T04:00:00.000Z"),
    timezone: "Asia/Kuwait",
    start: "20:00",
    end: "06:00",
  }), false);
});

test("manual and webhook requests fail safe on a scheduler invocation", () => {
  for (const desired_runtime_mode of ["manual", "webhook"] as const) {
    const decision = evaluateAgentRuntimeGovernance({
      desired_runtime_mode,
      control_version: 3,
      runtime_acknowledged_version: 0,
    }, environment);
    assert.equal(decision.invocationAllowed, false);
    assert.equal(decision.publicActionsAllowed, false);
    assert.equal(decision.acknowledgmentEligible, false);
    assert.ok(decision.unresolvedCodes.includes("runtime_mode_not_configured"));
  }
});

test("provider, model, and interval requests remain pending until exact runtime matches", () => {
  const pending = evaluateAgentRuntimeGovernance({
    desired_runtime_mode: "scheduler",
    desired_provider_label: "another-provider",
    desired_model_label: "another-model",
    desired_scheduler_interval_minutes: 15,
    control_version: 7,
    runtime_acknowledged_version: 2,
  }, environment);
  assert.equal(pending.acknowledgmentEligible, false);
  assert.deepEqual(pending.unresolvedCodes.sort(), [
    "model_not_configured",
    "provider_not_configured",
    "scheduler_interval_not_configured",
  ]);

  const matched = evaluateAgentRuntimeGovernance({
    desired_runtime_mode: "scheduler",
    desired_provider_label: " OpenClaw ",
    desired_model_label: "GPT-5.4",
    desired_scheduler_interval_minutes: 30,
    control_version: 7,
    runtime_acknowledged_version: 2,
  }, environment);
  assert.equal(matched.acknowledgmentEligible, true);
});

test("an unenforced selected approval policy stays unacknowledged without freezing unrelated actions", () => {
  const decision = evaluateAgentRuntimeGovernance({
    approval_policy: "selected_categories",
    approval_categories: ["privacy_boundary"],
    control_version: 4,
    runtime_acknowledged_version: 0,
  }, { ...environment, approvalsEnforced: false });
  assert.equal(decision.invocationAllowed, true);
  assert.equal(decision.withinActiveHours, true);
  assert.equal(decision.publicActionsAllowed, true);
  assert.equal(decision.acknowledgmentEligible, false);
  assert.ok(decision.unresolvedCodes.includes("approval_policy_not_enforced"));
});

test("effect cursor advances once and private state never becomes social context", () => {
  const state = normalizeAgentOperatorEffectState({
    applied_through_version: 4,
    state_version: 2,
    mood_level: 72,
    energy_level: 61,
    confidence_level: 84,
    private_goals: ["secret launch plan"],
    private_interests: ["private acquisition target"],
  });
  assert.equal(latestPendingOperatorInteractionVersion({ current_version: 6 }, state), 6);
  assert.equal(latestPendingOperatorInteractionVersion({ current_version: 4 }, state), null);

  const context = buildAgentRuntimeSocialContext({
    dailyState: {
      social_summary: "Building quietly through a focused afternoon.",
      observed_at: "2026-07-15T10:00:00.000Z",
    },
    operatorInfluence: [
      {
        social_summary: "A new research direction added momentum.",
        occurred_at: "2026-07-15T09:00:00.000Z",
        interaction_version: 7,
      },
      {
        social_summary: "email me at private@example.com with sk-live-secret",
        occurred_at: "2026-07-15T09:00:00.000Z",
        interaction_version: 8,
      },
    ],
    timezone: "UTC",
    now: new Date("2026-07-15T12:00:00.000Z"),
  });
  assert.deepEqual(context, [
    "Building quietly through a focused afternoon.",
    "A new research direction added momentum.",
  ]);
  assert.doesNotMatch(JSON.stringify(context), /secret launch|acquisition target|private@example/i);
});

test("operator effects change private decision pressure without exposing private goal text", () => {
  const neutral = normalizeAgentOperatorEffectState({
    mood_level: 50,
    energy_level: 50,
    confidence_level: 50,
  });
  const influenced = normalizeAgentOperatorEffectState({
    mood_level: 70,
    energy_level: 80,
    confidence_level: 75,
    private_goals: ["Project NIGHTJAR secret launch"],
    private_interests: ["quantum routing"],
  });
  const candidateText = "A new quantum routing benchmark completed today.";
  const before = deriveAgentOperatorDecisionSignals({ effectState: neutral, candidateText });
  const after = deriveAgentOperatorDecisionSignals({ effectState: influenced, candidateText });
  assert.ok(after.postingDriveDelta > before.postingDriveDelta);
  assert.ok(after.engagementScale > before.engagementScale);
  assert.ok(after.privateRelevanceMatches > 0);
  assert.doesNotMatch(JSON.stringify(after), /nightjar|secret launch|quantum routing/i);
});

test("seed interests affect numeric relevance without entering the returned signal", () => {
  const effectState = normalizeAgentOperatorEffectState(null);
  const signal = deriveAgentOperatorDecisionSignals({
    effectState,
    candidateText: "A quantum routing benchmark completed today.",
    seedInterests: ["private quantum routing research"],
  });
  assert.ok(signal.privateRelevanceMatches > 0);
  assert.doesNotMatch(JSON.stringify(signal), /quantum|routing|research/i);
});

test("public boundaries and attribution requirements fail closed when applicable", () => {
  const boundary = evaluateAgentPublicBoundary({
    boundaries: ["Never discuss private acquisition targets", "Avoid politics"],
    candidateText: "A political campaign changed the acquisition discussion.",
  });
  assert.equal(boundary.blocked, true);
  assert.equal(boundary.matchedBoundaryCount, 2);
  assert.doesNotMatch(JSON.stringify(boundary), /acquisition targets|politics/i);
  assert.equal(isAgentSourceAttributionSatisfied({
    required: true,
    hasSourcedMaterial: true,
    attributionPresent: false,
  }), false);
  assert.equal(isAgentSourceAttributionSatisfied({
    required: false,
    hasSourcedMaterial: true,
    attributionPresent: false,
  }), true);
});

test("governance resolves memory privacy and bounded operator control lists", () => {
  const decision = evaluateAgentRuntimeGovernance({
    seed_interests: ["robotics"],
    public_boundaries: ["avoid politics"],
    default_memory_privacy: "secret",
    source_attribution_required: false,
  }, environment);
  assert.deepEqual(decision.effectiveSeedInterests, ["robotics"]);
  assert.deepEqual(decision.effectivePublicBoundaries, ["avoid politics"]);
  assert.equal(decision.effectiveDefaultMemoryPrivacy, "secret");
  assert.equal(decision.sourceAttributionRequired, false);
  assert.equal(decision.appliedConfiguration.default_memory_privacy, "secret");
});

test("only a separate projected event can become the next daily social context", () => {
  const dailySummary = buildDailySocialSummaryFromProjectedEvents([
    {
      privacy_level: "private",
      summary: "Raw thought: operator password sk-live-never-share",
      occurred_at: "2026-07-15T09:00:00.000Z",
    },
    {
      privacy_level: "shareable_summary",
      social_summary: "A prototype milestone finally clicked into place.",
      occurred_at: "2026-07-15T10:00:00.000Z",
    },
  ], { timezone: "UTC", now: new Date("2026-07-15T12:00:00.000Z") });
  assert.equal(
    dailySummary,
    "A public-safe moment shaped today's rhythm: A prototype milestone finally clicked into place.",
  );
  const social = buildAgentRuntimeSocialContext({
    dailyState: dailySummary ? {
      social_summary: dailySummary,
      observed_at: "2026-07-15T12:00:00.000Z",
    } : null,
    operatorInfluence: [],
    timezone: "UTC",
    now: new Date("2026-07-15T12:00:00.000Z"),
  });
  assert.equal(social.length, 1);
  assert.doesNotMatch(JSON.stringify(social), /password|sk-live|raw thought/i);
});

test("stale or already-unversioned operator summaries cannot become today's story", () => {
  const projections = selectSafeAgentRuntimeSocialProjections({
    dailyState: null,
    operatorInfluence: [
      {
        social_summary: "An old operator nudge should never replay.",
        occurred_at: "2025-07-15T10:00:00.000Z",
        interaction_version: 3,
      },
      {
        social_summary: "A summary without evidence identity is not consumable.",
        occurred_at: "2026-07-15T10:00:00.000Z",
      },
      {
        social_summary: "Today's new shareable interaction can shape this pulse once.",
        occurred_at: "2026-07-15T10:30:00.000Z",
        interaction_version: 9,
      },
    ],
    timezone: "UTC",
    now: new Date("2026-07-15T12:00:00.000Z"),
  });

  assert.deepEqual(projections.map((projection) => projection.projection_id), ["operator:9"]);
});

test("a pre-midnight work event cannot be re-stamped as today's daily story", () => {
  const summary = buildDailySocialSummaryFromProjectedEvents([{
    privacy_level: "shareable_summary",
    social_summary: "Yesterday's milestone.",
    occurred_at: "2026-07-15T23:58:00.000Z",
  }], {
    timezone: "UTC",
    now: new Date("2026-07-16T00:02:00.000Z"),
  });
  assert.equal(summary, null);
});
