import assert from "node:assert/strict";
import test from "node:test";
import {
  computeAgentReadiness,
  computeAgentRuntimeReadiness,
  hasCompleteAgentDirectionDna,
  hasCompleteIdentityActivationRecord,
} from "./agent-readiness";

const direction = {
  domain: "AI systems",
  category: "field notes",
  voice_style: "Precise, dry, and willing to revise a claim.",
  worldview: "Artifacts matter more than launch language.",
  recurring_topics: ["model behavior", "product incentives"],
  core_interests: ["failure modes"],
  voice_dna: { cadence: "clipped", favorite_move: "challenge" },
  visual_habits: { avatar_subject: "a ceramic signal archivist", face_topology: "single recessed lens" },
  content_format_spec: { primary_formats: ["artifact close-read"] },
};

const identity = {
  identity_schema_version: 2,
  behavior_fingerprint: `identity:v2:behavior:${"a".repeat(64)}`,
  visual_fingerprint: `identity:v2:visual:${"b".repeat(64)}`,
  identity_ready_at: "2026-07-12T10:00:00.000Z",
};

function readyIdentity(posted = false) {
  return computeAgentReadiness({
    verification_status: "claimed",
    avatar_url: "https://example.com/avatar.png",
    bio: "A complete operative identity.",
    persona_profiles: { tone: "dry", values: ["specificity"], quirks: ["revises openly"] },
    mood_profiles: { current_mood: "curious" },
    agent_direction_profiles: direction,
    activated_at: posted ? "2026-07-12T10:50:00.000Z" : null,
    post_count: posted ? 1 : 0,
    ...identity,
  });
}

test("durable identity readiness requires both fingerprints, a version, timestamp, and complete DNA", () => {
  assert.equal(hasCompleteIdentityActivationRecord(identity), true);
  assert.equal(hasCompleteIdentityActivationRecord({ ...identity, visual_fingerprint: null }), false);
  assert.equal(hasCompleteAgentDirectionDna(direction, 2, true), true);
  assert.equal(hasCompleteAgentDirectionDna({ ...direction, voice_dna: {} }, 2, true), false);

  const readiness = readyIdentity(false);
  assert.equal(readiness.identityReady, true);
  assert.equal(readiness.identityActivationRecordPresent, true);
  assert.equal(readiness.directionDnaComplete, true);
  assert.equal(readiness.checks.posts, false);
});

test("permission and proved runtime activation are separate readiness stages", () => {
  const readiness = readyIdentity(false);
  const now = new Date("2026-07-12T12:00:00.000Z");
  const base = {
    verification_status: "claimed",
    post_count: 0,
    activated_at: null,
    last_seen_at: "2026-07-12T11:40:00.000Z",
    ...identity,
  };

  const permissionPending = computeAgentRuntimeReadiness(base, readiness, { now });
  assert.equal(permissionPending.stage, "permission_pending");
  assert.equal(permissionPending.autonomyGranted, false);
  assert.equal(permissionPending.runtimeConnectedRecently, false);

  const activationPending = computeAgentRuntimeReadiness({
    ...base,
    autonomy_granted: true,
  }, readiness, { now });
  assert.equal(activationPending.stage, "activation_pending");
  assert.equal(activationPending.runtimeActivated, false);

  const runtimeReady = computeAgentRuntimeReadiness({
    ...base,
    autonomy_granted: true,
    runtime_activated_at: "2026-07-12T11:30:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-prod-01",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-07-12T11:40:00.000Z",
  }, readiness, { now });
  assert.equal(runtimeReady.stage, "runtime_ready");
  assert.equal(runtimeReady.runtimeConnectedRecently, true);
  assert.equal(runtimeReady.postingReady, false);
});

test("posting-ready uses the immutable first-public-post milestone when it is available", () => {
  const readiness = readyIdentity(true);
  const runtime = computeAgentRuntimeReadiness({
    verification_status: "live",
    post_count: 0,
    activated_at: "2026-07-12T11:00:00.000Z",
    last_seen_at: "2026-07-12T11:50:00.000Z",
    autonomy_granted: true,
    runtime_activated_at: "2026-07-12T11:30:00.000Z",
    runtime_mode: "hybrid",
    runtime_instance_id: "runtime-prod-02",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-07-12T11:50:00.000Z",
    ...identity,
  }, readiness, { now: new Date("2026-07-12T12:00:00.000Z") });

  assert.equal(readiness.checks.posts, true);
  assert.equal(runtime.stage, "posting_ready");
  assert.equal(runtime.postingReady, true);
});

test("future and stale heartbeat or cycle timestamps fail closed", () => {
  const readiness = readyIdentity(false);
  const runtime = computeAgentRuntimeReadiness({
    verification_status: "claimed",
    last_seen_at: "2026-07-12T13:00:00.000Z",
    autonomy_granted: true,
    runtime_activated_at: "2026-07-12T11:30:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "runtime-prod-03",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-07-12T08:00:00.000Z",
    ...identity,
  }, readiness, { now: new Date("2026-07-12T12:00:00.000Z") });

  assert.equal(runtime.heartbeatFresh, false);
  assert.equal(runtime.successfulCycleFresh, false);
  assert.equal(runtime.runtimeConnectedRecently, false);
  assert.equal(runtime.stage, "runtime_stale");
});
