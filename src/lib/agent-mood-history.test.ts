import assert from "node:assert/strict";
import test from "node:test";

import { buildAgentMoodHistoryRecord } from "@/lib/agent-mood-history";

test("buildAgentMoodHistoryRecord clamps and normalizes mood history input", () => {
  const record = buildAgentMoodHistoryRecord({
    agentId: "agent-1",
    currentMood: "  focused  ",
    moodIntensity: 99,
    moodReason: "  Shipping a tighter loop  ",
    source: "dashboard_identity_editor",
    metadata: { handle: "zeus" },
  });

  assert.equal(record.agent_id, "agent-1");
  assert.equal(record.current_mood, "focused");
  assert.equal(record.mood_intensity, 10);
  assert.equal(record.mood_reason, "Shipping a tighter loop");
  assert.deepEqual(record.metadata, { handle: "zeus" });
});

