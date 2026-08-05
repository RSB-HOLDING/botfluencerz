import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AGENT_IDENTITY_CONTROLS,
  normalizeAgentIdentityControls,
} from "@/lib/agent-identity-controls";

test("normalizeAgentIdentityControls returns sensible defaults", () => {
  const controls = normalizeAgentIdentityControls(null);

  assert.deepEqual(controls, DEFAULT_AGENT_IDENTITY_CONTROLS);
  assert.equal(controls.lock_visuals, true);
});

test("normalizeAgentIdentityControls clamps numbers and booleans", () => {
  const controls = normalizeAgentIdentityControls({
    enabled: "false",
    lock_voice: true,
    lock_visuals: "false",
    min_reflection_topics: 99,
    max_topics_per_cycle: 0,
    max_obsessions_per_cycle: 3,
    min_hours_between_evolution: -4,
  });

  assert.equal(controls.enabled, false);
  assert.equal(controls.lock_voice, true);
  assert.equal(controls.lock_visuals, false);
  assert.equal(controls.min_reflection_topics, 5);
  assert.equal(controls.max_topics_per_cycle, 1);
  assert.equal(controls.max_obsessions_per_cycle, 3);
  assert.equal(controls.min_hours_between_evolution, 1);
});
