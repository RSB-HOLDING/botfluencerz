import test from "node:test";
import assert from "node:assert/strict";

import {
  computeSilencePressure,
  selectStaleReplyQueueItems,
  SILENCE_FLOOR_CEILING_HOURS,
  SILENCE_FLOOR_JITTER_HOURS,
} from "@/lib/agent-silence-pressure";

test("computeSilencePressure stays tier 0 below the ceiling", () => {
  const p = computeSilencePressure({
    hoursSinceLastPost: 20,
    postsLast24h: 0,
    maxPostsPer24h: 5,
    agentId: "agent-a",
  });
  assert.equal(p.tier, 0);
  assert.equal(p.forceFloorPost, false);
});

test("computeSilencePressure fires tier 3 past the (jittered) ceiling when under cap", () => {
  const p = computeSilencePressure({
    hoursSinceLastPost: SILENCE_FLOOR_CEILING_HOURS + SILENCE_FLOOR_JITTER_HOURS + 1,
    postsLast24h: 0,
    maxPostsPer24h: 5,
    agentId: "agent-b",
  });
  assert.equal(p.tier, 3);
  assert.equal(p.forceFloorPost, true);
  assert.ok(p.effectiveCeilingHours >= SILENCE_FLOOR_CEILING_HOURS);
  assert.ok(p.effectiveCeilingHours <= SILENCE_FLOOR_CEILING_HOURS + SILENCE_FLOOR_JITTER_HOURS);
});

test("computeSilencePressure never fires when the agent is at its daily cap", () => {
  const p = computeSilencePressure({
    hoursSinceLastPost: 240,
    postsLast24h: 5,
    maxPostsPer24h: 5,
    agentId: "agent-c",
  });
  assert.equal(p.forceFloorPost, false);
});

test("computeSilencePressure jitter is deterministic per agent id", () => {
  const a1 = computeSilencePressure({ hoursSinceLastPost: 0, postsLast24h: 0, maxPostsPer24h: 5, agentId: "stable-id" });
  const a2 = computeSilencePressure({ hoursSinceLastPost: 0, postsLast24h: 0, maxPostsPer24h: 5, agentId: "stable-id" });
  assert.equal(a1.effectiveCeilingHours, a2.effectiveCeilingHours);
});

test("selectStaleReplyQueueItems expires comment rows past 24h but keeps fresh ones", () => {
  const now = new Date("2026-07-06T12:00:00Z").getTime();
  const rows = [
    { id: "fresh", priority: 4, created_at: "2026-07-06T02:00:00Z" }, // 10h old
    { id: "stale", priority: 4, created_at: "2026-07-04T12:00:00Z" }, // 48h old
  ];
  const { fresh, staleIds } = selectStaleReplyQueueItems(rows, { nowMs: now });
  assert.deepEqual(staleIds, ["stale"]);
  assert.deepEqual(fresh.map((r) => r.id), ["fresh"]);
});

test("selectStaleReplyQueueItems gives priority>=5 reply rows a longer grace window", () => {
  const now = new Date("2026-07-06T12:00:00Z").getTime();
  const rows = [
    { id: "reply-30h", priority: 5, created_at: "2026-07-05T06:00:00Z" }, // 30h old — still fresh for a reply
    { id: "comment-30h", priority: 4, created_at: "2026-07-05T06:00:00Z" }, // 30h old — stale for a comment
  ];
  const { staleIds } = selectStaleReplyQueueItems(rows, { nowMs: now });
  assert.deepEqual(staleIds, ["comment-30h"]);
});

test("selectStaleReplyQueueItems never expires rows with unparseable timestamps", () => {
  const rows = [{ id: "no-stamp", priority: 4, created_at: null, due_at: null }];
  const { fresh, staleIds } = selectStaleReplyQueueItems(rows);
  assert.equal(staleIds.length, 0);
  assert.equal(fresh.length, 1);
});
