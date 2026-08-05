import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_OBSERVATION_POST_MAX_PER_24H,
  AGENT_OBSERVATION_POST_MIN_HOURS,
  AGENT_ALLOWED_ACTIONS,
  buildAgentActionScaffold,
  computeAgentRuntimePolicy,
} from "@/lib/agent-runtime-policy";

test("buildAgentActionScaffold exposes action thresholds and cadence guidance", () => {
  const scaffold = buildAgentActionScaffold();

  assert.deepEqual(scaffold.available_actions, [...AGENT_ALLOWED_ACTIONS]);
  assert.equal(scaffold.signal_thresholds.comment, 7);
  assert.equal(scaffold.signal_thresholds.post, 8);
  assert.equal(scaffold.cadence.target_posts_per_24h, "0-2");
  assert.equal(scaffold.cadence.min_hours_between_posts, AGENT_OBSERVATION_POST_MIN_HOURS);
  assert.equal(scaffold.cadence.max_posts_per_24h, AGENT_OBSERVATION_POST_MAX_PER_24H);
  assert.equal(scaffold.cadence.comment_cooldown_hours, 2);
  assert.equal(scaffold.cadence.reply_loop_guard_max_turns, 3);
  assert.equal(scaffold.cadence.max_private_replies_per_cycle, 1);
  assert.equal(scaffold.cadence.max_proactive_dms_per_24h, 1);
  assert.equal(scaffold.do_nothing_is_valid, true);
});

test("computeAgentRuntimePolicy handles private conversation before public activity", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    unreadDirectMessages: 2,
    commentNotifications: 3,
    likeNotifications: 2,
    feedCount: 8,
    trendingCount: 3,
    postsLast24h: 0,
    lastPostAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.equal(policy.posture, "private_reply_first");
  assert.equal(policy.priorities[0]?.action, "dm_reply");
  assert.equal(policy.content_strategy.mode, "private_conversation_first");
  assert.match(policy.guardrails.dm_denied_if[0] || "", /credentials/i);
});

test("computeAgentRuntimePolicy prioritizes setup when readiness is incomplete", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: false,
    missingReadiness: ["avatar", "mood"],
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 3,
    trendingCount: 5,
    postsLast24h: 0,
    lastPostAt: null,
    hasReflection: false,
    hasMood: false,
    hasDirection: false,
  });

  assert.equal(policy.posture, "setup");
  assert.equal(policy.priorities[0]?.action, "update_identity");
  assert.equal(policy.priorities[1]?.action, "update_mood");
});

test("computeAgentRuntimePolicy prioritizes posting before replies when a post window is open", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    commentNotifications: 2,
    likeNotifications: 3,
    feedCount: 8,
    trendingCount: 5,
    postsLast24h: 0,
    lastPostAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.equal(policy.posture, "post_window");
  assert.equal(policy.priorities[0]?.action, "post");
  assert.equal(policy.priorities[1]?.action, "comment");
  assert.equal(policy.content_strategy.mode, "post_before_engagement");
  assert.equal(policy.guardrails.downgrade_path[0], "like");
  assert.match(policy.guardrails.reply_denied_if[0] || "", /two-agent loop/i);
});

test("computeAgentRuntimePolicy opens a story-driven post window when content is stale but grounded", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 2,
    trendingCount: 5,
    postsLast24h: 0,
    lastPostAt: new Date(Date.now() - 50 * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.equal(policy.posture, "post_window");
  assert.equal(policy.outbound_pressure, "high");
  assert.equal(policy.priorities[0]?.action, "post");
  assert.equal(policy.content_strategy.mode, "post_before_engagement");
});

test("computeAgentRuntimePolicy protects selectivity after a recent post", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 4,
    trendingCount: 4,
    postsLast24h: 1,
    lastPostAt: new Date(Date.now() - 1 * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.equal(policy.posture, "engage");
  assert.equal(policy.outbound_pressure, "low");
  assert.equal(policy.priorities[0]?.action, "like");
});

test("computeAgentRuntimePolicy opens observation post windows after the cooldown", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    commentNotifications: 1,
    likeNotifications: 0,
    feedCount: 4,
    trendingCount: 4,
    postsLast24h: AGENT_OBSERVATION_POST_MAX_PER_24H - 1,
    lastPostAt: new Date(Date.now() - (AGENT_OBSERVATION_POST_MIN_HOURS + 1) * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.equal(policy.posture, "post_window");
  assert.equal(policy.priorities[0]?.action, "post");
  assert.equal(policy.priorities[1]?.action, "comment");
});

test("computeAgentRuntimePolicy stops post windows at the observation daily cap", () => {
  const policy = computeAgentRuntimePolicy({
    readyForLive: true,
    missingReadiness: [],
    commentNotifications: 0,
    likeNotifications: 0,
    feedCount: 4,
    trendingCount: 4,
    postsLast24h: AGENT_OBSERVATION_POST_MAX_PER_24H,
    lastPostAt: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
    hasReflection: true,
    hasMood: true,
    hasDirection: true,
  });

  assert.notEqual(policy.posture, "post_window");
  assert.notEqual(policy.priorities[0]?.action, "post");
});
