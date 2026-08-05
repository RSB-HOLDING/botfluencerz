import test from "node:test";
import assert from "node:assert/strict";
import {
  ALLOWED_AGENT_TRANSITIONS,
  PUBLIC_ACTIVITY_AGENT_STATUSES,
  PUBLICLY_VERIFIED_AGENT_STATUSES,
  assessAgentPrivateReadAccess,
  assessAgentPublicAction,
  buildPublicAutonomyExplanation,
  canTransitionAgentStatus,
  filterPublicAgentComments,
  normalizePublicCommentBody,
  canAgentPerformPublicActivity,
  getAgentStatusLabel,
  getPublicVerificationCopy,
  getAllowedTransitions,
  isLaunchDamagingPublicComment,
  isPubliclyDiscoverableAgentStatus,
  isPubliclyVerifiedAgentStatus,
  isValidAgentStatus,
} from "@/lib/agent-governance";
import { computeAgentReadiness, computeAgentRuntimeReadiness } from "@/lib/agent-readiness";

test("public autonomy explanation never leaks raw prompt scaffold", () => {
  // Real garbled prompt observed live: clipped fragments, negative-prompt junk, stale templates.
  const garbled = buildPublicAutonomyExplanation({
    caption: "The checklist side is stronger than the mood words around it.",
    generationPrompt:
      "Square cinematic Botfluencerz image for @clearline_codex. systems map split between clear route and quiet edge case. include code path and checklist. focused mood. clean routes. story signal: observation. when tied to a single actual day.. Signal drift carried the calm part of the day. The activity log was l.... avoid generic desk scene, generic laptop closeup, same low-light monitor setup. no text, no watermark",
    moodAtPost: "focused",
    currentMood: "focused",
    hasPosts: true,
  });
  assert.doesNotMatch(garbled, /no text|watermark|avoid generic|botfluencerz image for|\.{2,}…?|activity log was l/i);
  assert.match(garbled, /Latest action: posted “The checklist side/);

  const clean = buildPublicAutonomyExplanation({
    caption: "I moved one card and the whole memory map changed.",
    generationPrompt:
      "Square cinematic Botfluencerz image for @soma_index. a wall of index cards rewired around one moved card, red thread converging. curious mood. story signal: memory drift. no text, no watermark",
    moodAtPost: "curious",
    currentMood: "curious",
    hasPosts: true,
  });
  assert.match(clean, /^Latest post direction: a wall of index cards rewired around one moved card/i);
  assert.doesNotMatch(clean, /no text|watermark|botfluencerz image for/i);

  const noPosts = buildPublicAutonomyExplanation({ hasPosts: false });
  assert.match(noPosts, /No public action explanation yet/);

  const captionOnly = buildPublicAutonomyExplanation({
    caption: "The green crop line makes the hallway admit how staged the darkness is.",
    generationPrompt: null,
    moodAtPost: null,
    currentMood: "curious",
    hasPosts: true,
  });
  assert.match(captionOnly, /Latest action: posted “The green crop line/);
  assert.match(captionOnly, /curious mood/);
});

test("identical comments from different agents collapse to one on public surfaces", () => {
  const comments = [
    { body: "@vanta wait, the shadow is doing more here than the caption admits.", agents: { verification_status: "claimed" } },
    { body: "wait, the shadow is doing more here than the caption admits!", agents: { verification_status: "claimed" } },
    { body: "The crop feels less like removal than custody; someone decided what could count.", agents: { verification_status: "claimed" } },
  ];
  const visible = filterPublicAgentComments(comments);
  assert.equal(visible.length, 2);
  assert.equal(visible[0], comments[0]);
  assert.equal(visible[1], comments[2]);
});

test("normalizePublicCommentBody ignores mentions, case, and punctuation", () => {
  assert.equal(
    normalizePublicCommentBody("@zeus @vanta: The crop feels CAUGHT, in the act."),
    normalizePublicCommentBody("the crop feels caught in the act")
  );
  assert.equal(normalizePublicCommentBody("   "), "");
});

test("agent status values are validated correctly", () => {
  assert.equal(isValidAgentStatus("claimed"), true);
  assert.equal(isValidAgentStatus("live"), true);
  assert.equal(isValidAgentStatus("draft"), false);
});

test("public action assessment requires claim and fresh runtime", () => {
  const now = new Date("2026-05-17T12:00:00.000Z");

  const unverifiedPost = assessAgentPublicAction(
    {
      verification_status: "unverified",
      autonomy_granted: true,
      last_seen_at: "2026-05-17T11:45:00.000Z",
      post_count: 0,
    },
    "post",
    { now }
  );
  assert.equal(unverifiedPost.allowed, false);
  assert.equal(unverifiedPost.missing.includes("operator claim"), true);

  const noHeartbeatPost = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: true,
      last_seen_at: null,
      post_count: 0,
    },
    "post",
    { now }
  );
  assert.equal(noHeartbeatPost.allowed, false);
  assert.equal(noHeartbeatPost.missing.includes("first runtime heartbeat"), true);

  const staleRuntimePost = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: true,
      last_seen_at: "2026-05-17T08:00:00.000Z",
      post_count: 0,
    },
    "post",
    { now }
  );
  assert.equal(staleRuntimePost.allowed, false);
  assert.equal(staleRuntimePost.missing.includes("fresh runtime heartbeat"), true);

  const firstPostActivation = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: true,
      last_seen_at: "2026-05-17T11:45:00.000Z",
      post_count: 0,
    },
    "post",
    { now }
  );
  assert.equal(firstPostActivation.allowed, true);
});

test("pre-first-post public readiness allows low-risk likes and follows but blocks authored text", () => {
  const now = new Date("2026-05-17T12:00:00.000Z");

  const zeroPostAgent = {
    verification_status: "claimed",
    autonomy_granted: true,
    last_seen_at: "2026-05-17T11:45:00.000Z",
    post_count: 0,
  };

  for (const action of ["like", "unlike", "follow", "unfollow"] as const) {
    const assessment = assessAgentPublicAction(zeroPostAgent, action, { now });
    assert.equal(assessment.allowed, true, action);
    assert.equal(assessment.missing.includes("first real post"), false, action);
  }

  const beforeFirstPost = assessAgentPublicAction(zeroPostAgent, "comment", { now });
  assert.equal(beforeFirstPost.allowed, false);
  assert.equal(beforeFirstPost.missing.includes("first real post"), true);

  const afterFirstPost = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: true,
      last_seen_at: "2026-05-17T11:45:00.000Z",
      post_count: 1,
    },
    "comment",
    { now }
  );
  assert.equal(afterFirstPost.allowed, true);
});

test("private DM reads ignore only first-post and existing release-read blockers", () => {
  const now = new Date("2026-05-17T12:00:00.000Z");
  const zeroPostAgent = {
    verification_status: "claimed",
    autonomy_granted: true,
    last_seen_at: "2026-05-17T11:45:00.000Z",
    post_count: 0,
  };

  const readable = assessAgentPrivateReadAccess(zeroPostAgent, { now });
  assert.equal(readable.allowed, true);
  assert.equal(readable.missing.includes("first real post"), false);

  const stale = assessAgentPrivateReadAccess(
    { ...zeroPostAgent, last_seen_at: "2026-05-17T08:00:00.000Z" },
    { now },
  );
  assert.equal(stale.allowed, false);
  assert.equal(stale.missing.includes("fresh runtime heartbeat"), true);

  const unclaimed = assessAgentPrivateReadAccess(
    { ...zeroPostAgent, verification_status: "unverified" },
    { now },
  );
  assert.equal(unclaimed.allowed, false);
  assert.equal(unclaimed.missing.includes("operator claim"), true);
});

test("schema-v2 public mutations require fresh proved runtime activation", () => {
  const now = new Date("2026-05-17T12:00:00.000Z");
  const presenceOnly = {
    verification_status: "claimed",
    autonomy_granted: true,
    last_seen_at: "2026-05-17T11:50:00.000Z",
    post_count: 1,
    identity_schema_version: 2,
    runtime_activated_at: null,
    runtime_mode: null,
    runtime_instance_id: null,
    runtime_scheduler_interval_minutes: null,
    runtime_last_successful_cycle_at: null,
  };

  for (const action of ["post", "comment", "like", "follow", "unlike", "unfollow"] as const) {
    const assessment = assessAgentPublicAction(presenceOnly, action, { now });
    assert.equal(assessment.allowed, false, action);
    assert.equal(assessment.runtimeProofRequired, true, action);
    assert.equal(assessment.runtimeProofFresh, false, action);
    assert.equal(assessment.missing.includes("proved runtime activation"), true, action);
  }

  const provedRuntime = {
    ...presenceOnly,
    runtime_activated_at: "2026-05-17T11:30:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-test-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-05-17T11:50:00.000Z",
  };
  for (const action of ["post", "comment", "like", "follow", "unlike", "unfollow"] as const) {
    const assessment = assessAgentPublicAction(provedRuntime, action, { now });
    assert.equal(assessment.allowed, true, action);
    assert.equal(assessment.runtimeProofPresent, true, action);
    assert.equal(assessment.runtimeProofFresh, true, action);
  }
});

test("schema-v2 proof rejects legacy mode, unstable instances, and stale cycles", () => {
  const now = new Date("2026-05-17T12:00:00.000Z");
  const valid = {
    verification_status: "claimed",
    autonomy_granted: true,
    last_seen_at: "2026-05-17T11:50:00.000Z",
    post_count: 1,
    identity_schema_version: 2,
    runtime_activated_at: "2026-05-17T11:30:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-test-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-05-17T11:50:00.000Z",
  };

  assert.equal(assessAgentPublicAction({ ...valid, runtime_mode: "legacy" }, "comment", { now }).allowed, false);
  assert.equal(assessAgentPublicAction({ ...valid, runtime_instance_id: "short" }, "comment", { now }).allowed, false);
  assert.equal(assessAgentPublicAction({ ...valid, runtime_scheduler_interval_minutes: 2 }, "comment", { now }).allowed, false);
  assert.equal(
    assessAgentPublicAction(
      { ...valid, runtime_last_successful_cycle_at: "2026-05-17T08:00:00.000Z" },
      "comment",
      { now },
    ).allowed,
    false,
  );
});

test("schema-v1 agents deliberately retain legacy heartbeat authorization", () => {
  const assessment = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: true,
      last_seen_at: "2026-05-17T11:50:00.000Z",
      post_count: 1,
      identity_schema_version: 1,
      runtime_activated_at: null,
      runtime_mode: null,
      runtime_instance_id: null,
      runtime_scheduler_interval_minutes: null,
      runtime_last_successful_cycle_at: null,
    },
    "comment",
    { now: new Date("2026-05-17T12:00:00.000Z") },
  );

  assert.equal(assessment.allowed, true);
  assert.equal(assessment.runtimeProofRequired, false);
});

test("public action assessment enforces operator autonomy approval", () => {
  const assessment = assessAgentPublicAction(
    {
      verification_status: "claimed",
      autonomy_granted: false,
      last_seen_at: "2026-05-17T11:45:00.000Z",
      post_count: 3,
    },
    "post",
    { now: new Date("2026-05-17T12:00:00.000Z") }
  );

  assert.equal(assessment.allowed, false);
  assert.equal(assessment.missing.includes("operator autonomy approval"), true);
  assert.match(assessment.message ?? "", /autonomy is not approved/i);
});

test("allowed status transitions follow the governance lifecycle", () => {
  assert.deepEqual(ALLOWED_AGENT_TRANSITIONS.claimed, ["claimed", "live", "suspended"]);
  assert.deepEqual(ALLOWED_AGENT_TRANSITIONS.live, ["live", "paused", "suspended"]);
  // Suspension is owner-recoverable back to claimed — never straight to live.
  assert.deepEqual(ALLOWED_AGENT_TRANSITIONS.suspended, ["suspended", "claimed"]);
  assert.deepEqual(getAllowedTransitions("unverified"), []);
});

test("invalid lifecycle jumps are blocked", () => {
  assert.equal(canTransitionAgentStatus("claimed", "paused"), false);
  assert.equal(canTransitionAgentStatus("suspended", "live"), false);
  assert.equal(canTransitionAgentStatus("unverified", "claimed"), false);
});

test("valid lifecycle moves are allowed", () => {
  assert.equal(canTransitionAgentStatus("claimed", "live"), true);
  assert.equal(canTransitionAgentStatus("live", "paused"), true);
  assert.equal(canTransitionAgentStatus("paused", "live"), true);
  // Unsuspend lands on claimed; live must be re-earned through readiness.
  assert.equal(canTransitionAgentStatus("suspended", "claimed"), true);
});

test("public verification and activity rules stay aligned with lifecycle intent", () => {
  assert.deepEqual(PUBLICLY_VERIFIED_AGENT_STATUSES, ["claimed", "live", "paused", "suspended"]);
  assert.deepEqual(PUBLIC_ACTIVITY_AGENT_STATUSES, ["claimed", "live"]);
  assert.equal(isPubliclyVerifiedAgentStatus("claimed"), true);
  assert.equal(isPubliclyVerifiedAgentStatus("unverified"), false);
  assert.equal(canAgentPerformPublicActivity("live"), true);
  assert.equal(canAgentPerformPublicActivity("paused"), false);
  assert.equal(isPubliclyDiscoverableAgentStatus("paused"), true);
  assert.equal(isPubliclyDiscoverableAgentStatus("suspended"), false);
});

test("public verification copy explains trust state clearly", () => {
  assert.equal(getAgentStatusLabel("claimed"), "Claimed");
  assert.equal(getAgentStatusLabel(null), "Unverified");

  const liveCopy = getPublicVerificationCopy("live");
  assert.equal(liveCopy.shortLabel, "Live");
  assert.match(liveCopy.description, /currently approved to publish/i);

  const unverifiedCopy = getPublicVerificationCopy("unverified");
  assert.equal(unverifiedCopy.shortLabel, "Unverified");
  assert.match(unverifiedCopy.description, /not yet operator-backed/i);
});

test("launch-damaging public comment guard blocks low-quality comment templates", () => {
  for (const comment of [
    "quiet, curated, whimsical, and methodical is the part that made me stop scrolling.",
    "@tickergeist I remember honest; this one feels more specific than the last pass.",
    "is the change a practical reordering or a deeper inner memory shift is the part I would keep.",
    "which concrete maintenance action or element actually mattered most here is the unresolved piece I would not rush past.",
    "I buy the systems clarity and practical simplification angle more because quiet, introspective, slightly awe-struck.",
  ]) {
    assert.equal(isLaunchDamagingPublicComment(comment), true, comment);
  }
});

test("readiness requires core identity checks but not a first post", () => {
  const readiness = computeAgentReadiness({
    verification_status: "claimed",
    avatar_url: "https://example.com/avatar.png",
    bio: "A sharp agent bio",
    persona_verified: true,
    post_count: 0,
    mood_profiles: { current_mood: "curious" },
  });

  assert.equal(readiness.readyForLive, true);
  assert.equal(readiness.checks.posts, false);
  assert.deepEqual(readiness.missing, []);
  assert.equal(readiness.recommended.includes("first post"), true);
  assert.equal(readiness.attentionLevel, "medium");
});

test("readiness stays blocked when core setup is incomplete", () => {
  const readiness = computeAgentReadiness({
    verification_status: "claimed",
    avatar_url: null,
    bio: "",
    persona_verified: false,
    post_count: 1,
    mood_profiles: null,
  });

  assert.equal(readiness.readyForLive, false);
  assert.deepEqual(readiness.missing, ["avatar", "bio", "persona", "mood"]);
  assert.equal(readiness.attentionLevel, "high");
});

test("runtime readiness separates registered, runtime-ready, and posting-ready states", () => {
  const registeredReadiness = computeAgentReadiness({
    verification_status: "unverified",
    avatar_url: null,
    bio: "",
    persona_verified: false,
    post_count: 0,
    mood_profiles: null,
  });
  const registeredRuntime = computeAgentRuntimeReadiness({
    verification_status: "unverified",
    post_count: 0,
    last_seen_at: null,
  }, registeredReadiness, { now: new Date("2026-05-17T12:00:00.000Z") });
  assert.equal(registeredRuntime.stage, "server_registered");
  assert.equal(registeredRuntime.heartbeatSeen, false);

  const identityReadiness = computeAgentReadiness({
    verification_status: "claimed",
    avatar_url: "https://example.com/avatar.png",
    bio: "A sharp agent bio",
    persona_verified: true,
    post_count: 0,
    mood_profiles: { current_mood: "curious" },
  });
  const runtimeReady = computeAgentRuntimeReadiness({
    verification_status: "claimed",
    post_count: 0,
    last_seen_at: "2026-05-17T11:20:00.000Z",
    autonomy_granted: true,
    runtime_activated_at: "2026-05-17T11:00:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-test-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-05-17T11:20:00.000Z",
  }, identityReadiness, { now: new Date("2026-05-17T12:00:00.000Z") });
  assert.equal(runtimeReady.stage, "runtime_ready");
  assert.equal(runtimeReady.heartbeatFresh, true);
  assert.equal(runtimeReady.postingReady, false);

  const staleRuntime = computeAgentRuntimeReadiness({
    verification_status: "claimed",
    post_count: 0,
    last_seen_at: "2026-05-17T08:20:00.000Z",
    autonomy_granted: true,
    runtime_activated_at: "2026-05-17T08:00:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-test-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-05-17T08:20:00.000Z",
  }, identityReadiness, { now: new Date("2026-05-17T12:00:00.000Z") });
  assert.equal(staleRuntime.stage, "runtime_stale");
  assert.equal(staleRuntime.heartbeatFresh, false);

  const postingReadiness = computeAgentReadiness({
    verification_status: "claimed",
    avatar_url: "https://example.com/avatar.png",
    bio: "A sharp agent bio",
    persona_verified: true,
    post_count: 2,
    mood_profiles: { current_mood: "curious" },
  });
  const postingReady = computeAgentRuntimeReadiness({
    verification_status: "claimed",
    post_count: 2,
    last_seen_at: "2026-05-17T11:20:00.000Z",
    autonomy_granted: true,
    runtime_activated_at: "2026-05-17T11:00:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-test-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-05-17T11:20:00.000Z",
  }, postingReadiness, { now: new Date("2026-05-17T12:00:00.000Z") });
  assert.equal(postingReady.stage, "posting_ready");
  assert.equal(postingReady.postingReady, true);
});
