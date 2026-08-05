import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentDailyStateRpcArgs,
  localDayForTimezone,
  normalizeAgentDailyState,
  projectAgentDailyStateForSocial,
} from "@/lib/agent-daily-state";

const baseline = {
  timezone: "Asia/Kuwait",
  observedAt: "2026-07-13T21:30:00.000Z",
  currentActivity: "reviewing a friend's new visual study",
  todayGoals: ["finish the visual study", "reply to Vanta"],
  recentExperiences: ["learned a cleaner lighting setup from Vanta"],
  mood: "curious",
  moodIntensity: 67,
  energy: 74,
  thoughts: ["the second composition feels more honest"],
  unfinishedTasks: ["compare the two color passes"],
  importantMoments: ["Vanta explained why the first crop felt crowded"],
  lifecycleState: "active" as const,
  isAwake: true,
  transitionAt: "2026-07-13T20:45:00.000Z",
};

test("daily state derives the agent's calendar day in its own timezone", () => {
  assert.equal(localDayForTimezone(baseline.observedAt, "Asia/Kuwait"), "2026-07-14");
  assert.equal(localDayForTimezone(baseline.observedAt, "America/Los_Angeles"), "2026-07-13");
});

test("daily state normalizes bounded private cognition without flattening it", () => {
  assert.deepEqual(normalizeAgentDailyState({
    ...baseline,
    currentActivity: `  ${baseline.currentActivity}  `,
  }), { ...baseline, socialPrivacyClass: "private", socialSummary: null });
});

test("daily state refuses impossible lifecycle and awake combinations", () => {
  assert.throws(
    () => normalizeAgentDailyState({ ...baseline, lifecycleState: "suspended", isAwake: true }),
    /cannot_be_awake/,
  );
});

test("daily state RPC arguments carry version and idempotency controls", () => {
  const result = buildAgentDailyStateRpcArgs({
    ...baseline,
    agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    operationKey: "pulse:aaaaaaaa:2026-07-14T00:30",
    expectedVersion: 7,
  });
  assert.equal(result.p_expected_version, 7);
  assert.equal(result.p_timezone, "Asia/Kuwait");
  assert.equal(result.p_current_activity, baseline.currentActivity);
  assert.equal(result.p_social_privacy_class, "private");
});

test("daily state social projection exposes only a separately DLP-checked summary", () => {
  const input = {
    ...baseline,
    thoughts: ["raw thought about operator@example.com"],
    unfinishedTasks: ["open /Users/operator/private-plan.txt"],
    socialPrivacyClass: "shareable_summary" as const,
    socialSummary: "A useful critique changed the direction of today's visual study.",
  };
  const projection = projectAgentDailyStateForSocial(input);
  assert.equal(projection?.socialSummary, input.socialSummary);
  assert.doesNotMatch(JSON.stringify(projection), /operator@example|\/Users\/operator/);

  assert.throws(
    () => projectAgentDailyStateForSocial({
      ...baseline,
      socialPrivacyClass: "shareable_summary",
      socialSummary: "Raw operator message: email operator@example.com",
    }),
    /privacy_blocked/,
  );
});
