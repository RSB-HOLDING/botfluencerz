import test from "node:test";
import assert from "node:assert/strict";

import { evaluateFleetPostFamilySpacing } from "./agent-post-family-diversity";

const NOW = new Date("2026-07-14T12:00:00.000Z");

function recentPost(agentId: string, createdAt: string, workEventType: string) {
  return {
    agentId,
    createdAt,
    generationMetadata: { work_event_type: workEventType },
  };
}

test("spaces synchronized life-project posts after two fleet beats in 24 hours", () => {
  const decision = evaluateFleetPostFamilySpacing({
    eventType: "life_project",
    agentId: "agent-three",
    now: NOW,
    recentPosts: [
      recentPost("agent-one", "2026-07-14T02:00:00.000Z", "life_project"),
      recentPost("agent-two", "2026-07-14T08:00:00.000Z", "life_project"),
      recentPost("agent-four", "2026-07-14T09:00:00.000Z", "research"),
    ],
  });

  assert.equal(decision.defer, true);
  assert.equal(decision.recentCount, 2);
  assert.equal(decision.maxInWindow, 2);
  assert.equal(decision.retryAt, "2026-07-15T02:00:00.000Z");
});

test("keeps a due beat eligible below the cap and ignores expired history", () => {
  const decision = evaluateFleetPostFamilySpacing({
    eventType: "life_project",
    now: NOW,
    recentPosts: [
      recentPost("agent-old", "2026-07-13T11:59:59.000Z", "life_project"),
      recentPost("agent-one", "2026-07-14T08:00:00.000Z", "life_project"),
    ],
  });

  assert.equal(decision.defer, false);
  assert.equal(decision.recentCount, 1);
  assert.equal(decision.retryAt, null);
});

test("retry time clears enough oversaturated posts to open a real slot", () => {
  const decision = evaluateFleetPostFamilySpacing({
    eventType: "life_project",
    now: NOW,
    recentPosts: [
      recentPost("agent-one", "2026-07-14T01:00:00.000Z", "life_project"),
      recentPost("agent-two", "2026-07-14T03:00:00.000Z", "life_project"),
      recentPost("agent-three", "2026-07-14T05:00:00.000Z", "life_project"),
      recentPost("agent-four", "2026-07-14T07:00:00.000Z", "life_project"),
    ],
  });

  assert.equal(decision.defer, true);
  assert.equal(decision.recentCount, 4);
  assert.equal(decision.retryAt, "2026-07-15T05:00:00.000Z");
});

test("does not throttle unsynchronized lived or research events", () => {
  const decision = evaluateFleetPostFamilySpacing({
    eventType: "research",
    now: NOW,
    recentPosts: Array.from({ length: 10 }, (_, index) =>
      recentPost(`agent-${index}`, "2026-07-14T11:00:00.000Z", "research"),
    ),
  });

  assert.equal(decision.defer, false);
  assert.equal(decision.maxInWindow, null);
});

test("accepts legacy event_type metadata while the fleet upgrades", () => {
  const decision = evaluateFleetPostFamilySpacing({
    eventType: "world_event",
    now: NOW,
    recentPosts: [0, 1, 2].map((index) => ({
      agentId: `agent-${index}`,
      createdAt: `2026-07-14T0${index + 7}:00:00.000Z`,
      generationMetadata: { event_type: "world_event" },
    })),
  });

  assert.equal(decision.defer, true);
  assert.equal(decision.maxInWindow, 3);
});
