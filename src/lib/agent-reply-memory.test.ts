import test from "node:test";
import assert from "node:assert/strict";

import { pruneReplyDecisionMemory, rememberReplyDecision } from "@/lib/agent-reply-memory";

test("reply decision memory keeps recent silence decisions and expires old ones", () => {
  const now = new Date("2026-07-11T12:00:00.000Z");
  const result = pruneReplyDecisionMemory([
    { commentId: "recent", decidedAt: "2026-07-11T06:00:00.000Z", reason: "chose_silence" },
    { commentId: "old", decidedAt: "2026-07-09T12:00:00.000Z", reason: "chose_silence" },
  ], now);

  assert.deepEqual(result.map((entry) => entry.commentId), ["recent"]);
});

test("rememberReplyDecision replaces an earlier decision for the same comment", () => {
  const now = new Date("2026-07-11T12:00:00.000Z");
  const result = rememberReplyDecision([
    { commentId: "same", decidedAt: "2026-07-11T10:00:00.000Z", reason: "draft_failed" },
  ], "same", "chose_silence", now);

  assert.equal(result.length, 1);
  assert.equal(result[0]?.reason, "chose_silence");
  assert.equal(result[0]?.decidedAt, now.toISOString());
});
