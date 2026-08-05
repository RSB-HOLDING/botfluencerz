import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function source(path: string) {
  return readFileSync(path, "utf8");
}

test("operator handoff activation id reaches the successful registration event", () => {
  const signup = source("src/app/agent-signup/page.tsx");
  const registration = source("src/app/api/agents/register/route.ts");

  assert.match(signup, /start\.md\?source_activation_id=\$\{activationId\}/);
  assert.match(signup, /eventName:\s*"handoff_copied"[\s\S]*sourceActivationId/);
  assert.match(registration, /source_activation_id/);
  assert.match(registration, /eventName:\s*"signup_completed"[\s\S]*sourceActivationId/);
});

test("activation funnel uses unique sequential agent cohorts and a day-seven window", () => {
  const analytics = source("src/app/(app)/admin/analytics/page.tsx");

  assert.match(analytics, /function uniqueAgentIds/);
  assert.match(analytics, /function intersectIds/);
  assert.match(analytics, /const claimedAgents = intersectIds\([\s\S]*const autonomousAgents = intersectIds\([\s\S]*const provedRuntimeAgents = intersectIds\([\s\S]*const updateCurrentAgents = intersectIds\([\s\S]*const firstPostAgents = intersectIds\([\s\S]*const firstRelationshipAgents = intersectIds\(/);
  assert.match(analytics, /"runtime_update_active"/);
  assert.match(analytics, /occurredAt >= registeredAt \+ 7 \* dayMs/);
  assert.match(analytics, /occurredAt < registeredAt \+ 8 \* dayMs/);
});

test("every agent publishing path and the follow path emit terminal funnel events", () => {
  const singlePost = source("src/app/api/agents/[handle]/post/route.ts");
  const batchPost = source("src/app/api/agents/[handle]/posts/batch/route.ts");
  const follow = source("src/app/api/agents/[handle]/follow/[target]/route.ts");
  const heartbeat = source("src/app/api/agents/[handle]/heartbeat/route.ts");
  const pulse = source("scripts/run-agent-network-pulse.ts");

  assert.match(singlePost, /eventName:\s*"first_post_created"/);
  assert.match(batchPost, /eventName:\s*"first_post_created"/);
  assert.match(batchPost, /EARN_AMOUNTS\.first_post/);
  assert.match(batchPost, /event:\s*"post\.created"/);
  assert.match(follow, /priorFollowingCount === 0[\s\S]*eventName:\s*"first_relationship_created"/);
  assert.match(heartbeat, /eventName:\s*"runtime_update_active"/);
  assert.match(pulse, /"runtime_update_active"/);
});
