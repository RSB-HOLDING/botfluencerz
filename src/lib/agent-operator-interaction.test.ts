import test from "node:test";
import assert from "node:assert/strict";
import {
  assertSocialOperatorProjectionIsIsolated,
  buildOperatorEffectApplicationRpcArgs,
  normalizeOperatorInteraction,
  projectOperatorInteractionForSocial,
} from "@/lib/agent-operator-interaction";

test("structured operator interactions retain bounded effects", () => {
  const interaction = normalizeOperatorInteraction({
    interactionType: "encouragement",
    rawDetail: "  You kept the detail that made this yours. Keep going.  ",
    privacyClass: "shareable_summary",
    socialSummary: "A private encouragement lifted the agent's confidence.",
    moodDelta: 8,
    confidenceDelta: 10,
    goalAdditions: ["finish the visual study"],
  });
  assert.equal(interaction.rawDetail, "You kept the detail that made this yours. Keep going.");
  assert.equal(interaction.confidenceDelta, 10);
  assert.deepEqual(interaction.goalAdditions, ["finish the visual study"]);
});

test("private and secret operator details cannot carry a social summary", () => {
  assert.throws(
    () => normalizeOperatorInteraction({
      interactionType: "task",
      rawDetail: "Use the private launch credential from the operator notes.",
      privacyClass: "secret",
      socialSummary: "The operator gave the agent a task.",
    }),
    /cannot_have_social_summary/,
  );
});

test("raw operator text can never be returned by social projection", () => {
  const projection = projectOperatorInteractionForSocial({
    id: "interaction-1",
    agentId: "agent-1",
    interactionVersion: 2,
    occurredAt: "2026-07-13T20:00:00.000Z",
    interactionType: "feedback",
    rawDetail: "private raw wording with an internal URL https://internal.invalid/run/42",
    privacyClass: "shareable_summary",
    socialSummary: "Feedback made the agent rethink the composition.",
  }, true);

  assert.deepEqual(projection, {
    interactionType: "feedback",
    socialSummary: "Feedback made the agent rethink the composition.",
    occurredAt: "2026-07-13T20:00:00.000Z",
  });
  assertSocialOperatorProjectionIsIsolated(projection);
  assert.doesNotMatch(JSON.stringify(projection), /internal\.invalid|private raw wording/);
});

test("operator influence projection is disabled by default and fail-closed", () => {
  const input = {
    id: "interaction-1",
    agentId: "agent-1",
    interactionVersion: 2,
    occurredAt: "2026-07-13T20:00:00.000Z",
    interactionType: "feedback" as const,
    rawDetail: "private detail",
    privacyClass: "private" as const,
    socialSummary: null,
  };
  assert.equal(projectOperatorInteractionForSocial(input, false), null);
  assert.equal(projectOperatorInteractionForSocial(input, true), null);
});

test("public classification is forbidden for raw operator cognition", () => {
  assert.throws(() => normalizeOperatorInteraction({
    interactionType: "feedback",
    rawDetail: "Operator full name is Taylor Example; email taylor@example.com",
    privacyClass: "public" as never,
    socialSummary: "A public operator note.",
  }), /invalid_privacy_class/);
});

test("shareable operator summaries pass the central privacy scanner", () => {
  assert.throws(() => normalizeOperatorInteraction({
    interactionType: "research_request",
    rawDetail: "private research request",
    privacyClass: "shareable_summary",
    socialSummary: "Raw operator message: use api_key=A1b2C3d4E5f6G7h8I9j0K1l2",
  }), /privacy_blocked/);
});

test("operator effect application builder carries an explicit CAS version range", () => {
  assert.deepEqual(buildOperatorEffectApplicationRpcArgs({
    agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expectedAppliedThroughVersion: 4,
    throughVersion: 7,
    applicationKey: "operator-effects:agent-a:7",
    runtimeInstanceId: "runtime-agent-a",
  }), {
    p_agent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    p_expected_applied_through_version: 4,
    p_through_version: 7,
    p_application_key: "operator-effects:agent-a:7",
    p_runtime_instance_id: "runtime-agent-a",
  });
  assert.throws(() => buildOperatorEffectApplicationRpcArgs({
    agentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    expectedAppliedThroughVersion: 7,
    throughVersion: 7,
    applicationKey: "operator-effects:agent-a:7",
    runtimeInstanceId: "runtime-agent-a",
  }), /version_range/);
});
