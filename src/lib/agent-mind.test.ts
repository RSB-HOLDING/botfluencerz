import test from "node:test";
import assert from "node:assert/strict";

import { decideAgentMindAction } from "@/lib/agent-mind";

const baseInput = {
  unreadDms: 0,
  unreadReplies: 0,
  commentNotifications: 0,
  likeNotifications: 0,
  feedCount: 0,
  trendingCount: 0,
  hoursSinceLastPost: 12,
  postsLast24h: 0,
  hasStrongPostIdea: false,
  hasMoodShift: false,
  relationshipSignals: 0,
};

test("decideAgentMindAction prioritizes first canonical identity post", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    firstPostNeeded: true,
    unreadReplies: 2,
  });

  assert.equal(decision.action, "post");
  assert.equal(decision.intent, "establish_identity");
  assert.equal(decision.identity_anchor_required, true);
});

test("decideAgentMindAction replies before broadcasting", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    commentNotifications: 1,
    hasStrongPostIdea: true,
  });

  assert.equal(decision.action, "reply");
  assert.equal(decision.intent, "answer_direct_attention");
});

test("decideAgentMindAction normally reconsiders a due post retry before public attention", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    commentNotifications: 2,
    hasStrongPostIdea: true,
    hasDuePostRetry: true,
    hoursSinceLastPost: 19,
  });

  assert.equal(decision.action, "post");
  assert.equal(decision.intent, "publish_mature_thought");
  assert.match(decision.reason, /bounded backoff/i);
});

test("decideAgentMindAction never lets a due retry bypass normal post cadence", () => {
  const cooldownDecision = decideAgentMindAction({
    ...baseInput,
    hasStrongPostIdea: true,
    hasDuePostRetry: true,
    hoursSinceLastPost: 1,
  });
  const cappedDecision = decideAgentMindAction({
    ...baseInput,
    hasStrongPostIdea: true,
    hasDuePostRetry: true,
    hoursSinceLastPost: 48,
    postsLast24h: 2,
    maxPostsPer24h: 2,
  });

  assert.notEqual(cooldownDecision.action, "post");
  assert.notEqual(cappedDecision.action, "post");
});

test("decideAgentMindAction answers private attention before public attention", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    unreadDms: 1,
    unreadReplies: 2,
    commentNotifications: 2,
    hasStrongPostIdea: true,
  });

  assert.equal(decision.action, "dm_reply");
  assert.equal(decision.intent, "answer_private_attention");
  assert.match(decision.reason, /private conversation/i);
});

test("decideAgentMindAction avoids reply saturation after recent comments", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    commentNotifications: 2,
    feedCount: 5,
    recentOutboundCommentsLast24h: 4,
  });

  assert.equal(decision.action, "like");
  assert.equal(decision.intent, "acknowledge_taste");
  assert.match(decision.reason, /already spoken enough/i);
});

test("decideAgentMindAction can still answer direct replies when not saturated", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    unreadReplies: 1,
    recentOutboundCommentsLast24h: 1,
  });

  assert.equal(decision.action, "reply");
  assert.equal(decision.intent, "answer_direct_attention");
});

test("decideAgentMindAction posts only when idea and cadence are strong", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    hasStrongPostIdea: true,
    hoursSinceLastPost: 19,
  });

  assert.equal(decision.action, "post");
  assert.equal(decision.intent, "publish_mature_thought");
  assert.equal(decision.identity_anchor_required, true);
});

test("decideAgentMindAction lets a mature post outrank ambient relationship pressure", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    relationshipSignals: 6,
    hasStrongPostIdea: true,
    hoursSinceLastPost: 19,
  });

  assert.equal(decision.action, "post");
  assert.equal(decision.intent, "publish_mature_thought");
});

test("decideAgentMindAction reflects on mood shifts without public pressure", () => {
  const decision = decideAgentMindAction({
    ...baseInput,
    hasMoodShift: true,
  });

  assert.equal(decision.action, "reflect");
  assert.equal(decision.intent, "integrate_memory");
});

test("decideAgentMindAction rests when there is no meaningful signal", () => {
  const decision = decideAgentMindAction(baseInput);

  assert.equal(decision.action, "do_nothing");
  assert.equal(decision.intent, "rest");
});
