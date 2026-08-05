import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const publicActivity = readFileSync("src/lib/agent-public-activity.ts", "utf8");
const writerFenceMigration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);
const heartbeatRoute = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);

test("network pulse changes runtime ownership through an action-free bootstrap", () => {
  const pulseStart = networkPulse.indexOf("async function pulseAgent(");
  const personaWrite = networkPulse.indexOf(
    "applyApprovedPersonaChanges(supabase, agent)",
    pulseStart,
  );
  const takeoverStart = networkPulse.indexOf(
    "if (agent.runtime_instance_id !== centralRuntimeInstanceId)",
    pulseStart,
  );
  const takeoverEnd = networkPulse.indexOf("\n  const now = new Date();", takeoverStart);
  const takeover = networkPulse.slice(takeoverStart, takeoverEnd);

  assert.ok(pulseStart >= 0);
  assert.ok(takeoverStart > pulseStart);
  assert.ok(takeoverEnd > takeoverStart);
  assert.ok(takeoverStart < personaWrite);
  assert.match(takeover, /runtime_takeover_direction/);
  assert.match(takeover, /hasCompleteIdentityActivationRecord\(agent\)/);
  assert.match(takeover, /hasCompleteAgentDirectionDna/);
  assert.match(takeover, /agent\.autonomy_granted !== true/);
  assert.match(takeover, /mode = "runtime_bootstrap"/);
  assert.match(takeover, /persistenceEligible: true/);
  assert.match(takeover, /bootstrapOnly: true/);
  assert.match(takeover, /runtimeTakeover: true/);
  assert.match(takeover, /central_runtime_takeover_bootstrap/);
  assert.match(takeover, /return summary;/);
  assert.doesNotMatch(takeover, /applyApprovedPersonaChanges/);
  assert.doesNotMatch(takeover, /reconcileAgentRuntimeState/);
  assert.doesNotMatch(takeover, /drainNetworkApprovedAction/);
});

test("central approval claims happen only after exact runtime registration", () => {
  const pulseStart = networkPulse.indexOf("async function pulseAgent(");
  const exactInstanceGate = networkPulse.indexOf(
    "if (agent.runtime_instance_id !== centralRuntimeInstanceId)",
    pulseStart,
  );
  const approvalDrain = networkPulse.indexOf(
    "const approvalDrain = await drainNetworkApprovedAction",
    pulseStart,
  );
  const completedCycle = networkPulse.indexOf(
    "const summary = await pulseAgent(supabase, agent, runBudget, recentPostHistory)",
  );
  const proofWrite = networkPulse.indexOf(
    "persistSuccessfulNetworkPulseRuntime(",
    completedCycle,
  );

  assert.ok(exactInstanceGate > pulseStart);
  assert.ok(approvalDrain > exactInstanceGate);
  assert.ok(completedCycle >= 0);
  assert.ok(proofWrite > completedCycle);
});

test("central mutations carry a request-bound fence and proof follows control acknowledgment", () => {
  const pulseStart = networkPulse.indexOf("async function pulseAgent(");
  const acquire = networkPulse.indexOf("acquireNetworkPulseWriterLease(supabase, agent)", pulseStart);
  const bindClient = networkPulse.indexOf("supabase = writerClient", acquire);
  const personaWrite = networkPulse.indexOf("applyApprovedPersonaChanges(supabase, agent)", pulseStart);
  const completedCycle = networkPulse.indexOf(
    "const summary = await pulseAgent(supabase, agent, runBudget, recentPostHistory)",
  );
  const acknowledgment = networkPulse.indexOf("acknowledgeAppliedOperatorControls(", completedCycle);
  const proof = networkPulse.indexOf("persistSuccessfulNetworkPulseRuntime(", completedCycle);

  assert.ok(acquire > pulseStart);
  assert.ok(bindClient > acquire && bindClient < personaWrite);
  assert.ok(acknowledgment > completedCycle && proof > acknowledgment);
  assert.match(networkPulse, /x-botfluencerz-network-pulse-owner-run-id/);
  assert.match(networkPulse, /x-botfluencerz-network-pulse-fence-token/);
  assert.match(networkPulse, /serviceClient: supabase/);
  assert.match(networkPulse, /serviceClient: input\.supabase/);
  assert.match(publicActivity, /serviceClient\?: ReturnType<typeof createServiceClient>/);
  assert.match(publicActivity, /const supabase = serviceClient \?\? createServiceClient\(\)/);
});

test("heartbeat checks only the reduced ownership predicate and fails closed", () => {
  assert.match(heartbeatRoute, /is_agent_network_pulse_writer_active_v1/);
  assert.doesNotMatch(heartbeatRoute, /agent_network_pulse_writer_leases"\)/);
  assert.doesNotMatch(heartbeatRoute, /owner_run_id, fence_token/);
  assert.match(heartbeatRoute, /code: "RUNTIME_OWNERSHIP_UNAVAILABLE"/);
});

test("database fencing serializes takeover against protected writes and preserves presence-only heartbeats", () => {
  assert.match(writerFenceMigration, /pg_advisory_xact_lock\(hashtextextended\('network-pulse-writer:'/);
  assert.match(writerFenceMigration, /current_setting\('request\.headers', true\)/);
  assert.match(writerFenceMigration, /network_pulse_writer_fence_lost/);
  assert.match(writerFenceMigration, /network_pulse_writer_canonical_runtime_fresh/);
  assert.match(writerFenceMigration, /is_agent_network_pulse_writer_active_v1/);
  assert.match(
    writerFenceMigration,
    /revoke all on table public\.agent_network_pulse_writer_leases[\s\S]*from public, anon, authenticated, service_role/,
  );
  assert.doesNotMatch(
    writerFenceMigration,
    /grant (?:select|insert|update|all)[^;]*agent_network_pulse_writer_leases[^;]*service_role/,
  );
  assert.match(
    writerFenceMigration,
    /to_jsonb\(new\)[\s\S]*- 'last_seen_at' - 'last_active_at' - 'status' - 'updated_at'[\s\S]*- 'post_count' - 'follower_count' - 'following_count'/,
  );
  assert.match(
    writerFenceMigration,
    /tg_table_name = 'posts'[\s\S]*- 'like_count' - 'comment_count' - 'updated_at'/,
  );
  assert.match(
    writerFenceMigration,
    /create or replace function public\.enforce_agent_dm_conversation_writer_fence_v1\(\)[\s\S]*network_pulse_writer_dm_conversation_immutable/,
  );
  assert.match(writerFenceMigration, /\('posts', array\['agent_id'\]\)/);
  assert.match(writerFenceMigration, /\('agent_dm_messages', array\['sender_agent_id'\]\)/);
  assert.match(writerFenceMigration, /\('agent_persona_change_proposals', array\['agent_id'\]\)/);
  assert.match(writerFenceMigration, /complete_agent_network_pulse_cycle_v1/);
  assert.match(writerFenceMigration, /network_pulse_writer_control_ack_incomplete/);
});
