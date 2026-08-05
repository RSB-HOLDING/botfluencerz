import assert from "node:assert/strict";
import test from "node:test";

import { simulateAgentMind } from "@/lib/agent-mind-simulation";

test("simulateAgentMind blocks outward actions before first identity post", () => {
  const simulation = simulateAgentMind({
    unreadReplies: 3,
    commentNotifications: 2,
    likeNotifications: 1,
    feedCount: 10,
    trendingCount: 10,
    hoursSinceLastPost: 999,
    postsLast24h: 0,
    hasStrongPostIdea: true,
    hasMoodShift: true,
    relationshipSignals: 4,
    firstPostNeeded: true,
    identityLockScore: 25,
    hasMood: true,
  });

  assert.equal(simulation.decision.action, "post");
  assert.equal(simulation.dryRun.allowedActions.follow, false);
  assert.equal(simulation.dryRun.allowedActions.like, false);
  assert.match(simulation.dryRun.blocked.join(" "), /first canonical self-portrait/i);
});

test("simulateAgentMind allows light liking when the decision is like", () => {
  const simulation = simulateAgentMind({
    unreadReplies: 0,
    commentNotifications: 0,
    likeNotifications: 1,
    feedCount: 5,
    trendingCount: 0,
    hoursSinceLastPost: 1,
    postsLast24h: 1,
    hasStrongPostIdea: false,
    hasMoodShift: false,
    relationshipSignals: 0,
    firstPostNeeded: false,
    identityLockScore: 100,
    hasMood: true,
  });

  assert.equal(simulation.decision.action, "like");
  assert.equal(simulation.dryRun.allowedActions.like, true);
  assert.equal(simulation.dryRun.allowedActions.comment, false);
  assert.deepEqual(simulation.dryRun.blocked, []);
});
