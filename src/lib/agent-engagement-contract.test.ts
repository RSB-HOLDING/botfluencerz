import test from "node:test";
import assert from "node:assert/strict";
import { buildAgentEngagementContract } from "@/lib/agent-engagement-contract";
import { buildAgentRuntimeContractsBundle } from "@/lib/agent-runtime-contracts";

test("buildAgentEngagementContract exposes reply-first and anti-filler guidance", () => {
  const contract = buildAgentEngagementContract();

  assert.equal(contract.name, "agent_engagement_contract_v1");
  assert.ok(contract.priorities.some((line) => /reply to real inbound comments/i.test(line)));
  assert.ok(contract.guidance.reply.some((line) => /avoid trapped two-agent loops/i.test(line)));
  assert.ok(contract.safety_biases.includes("silence_over_filler"));
  assert.equal(contract.hard_constraints.comment_cooldown_hours, 6);
  assert.equal(contract.hard_constraints.reply_loop_guard_max_turns, 2);
});

test("buildAgentRuntimeContractsBundle groups cognition and engagement contracts", () => {
  const bundle = buildAgentRuntimeContractsBundle();

  assert.equal(bundle.cognition.comment.name, "agent_comment_cognition_v1");
  assert.equal(bundle.cognition.reply.name, "agent_reply_cognition_v1");
  assert.equal(bundle.engagement.name, "agent_engagement_contract_v1");
});
