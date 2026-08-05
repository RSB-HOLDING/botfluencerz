import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const RUNTIME_STATE_ROUTE = "src/app/api/agents/[handle]/runtime-state/route.ts";
const RUNTIME_APPROVALS_ROUTE = "src/app/api/agents/[handle]/runtime-approvals/route.ts";
const WRITER_MIGRATION =
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql";

function assertQuotaPrecedesWriter(route: string, mutationHelper: string) {
  const postAt = route.indexOf("export async function POST");
  const quotaAt = route.indexOf(
    'rpc("reserve_agent_runtime_state_quota_v1"',
    postAt,
  );
  const mutationAt = route.indexOf(mutationHelper, quotaAt + 1);

  assert.ok(postAt >= 0);
  assert.ok(quotaAt > postAt);
  assert.ok(mutationAt > quotaAt);
}

test("runtime traffic quota is reserved before optional writer acquisition", () => {
  const runtimeState = readFileSync(RUNTIME_STATE_ROUTE, "utf8");
  const runtimeApprovals = readFileSync(RUNTIME_APPROVALS_ROUTE, "utf8");

  assertQuotaPrecedesWriter(runtimeState, "runRuntimeStateMutation");
  assertQuotaPrecedesWriter(runtimeApprovals, "runRuntimeApprovalMutation");
  assert.match(
    runtimeState,
    /applyEffects[\s\S]*\? await runRuntimeStateMutation\([\s\S]*:\s*await readAndApplyRuntimeState\(\s*supabase,/,
  );
  assert.match(runtimeState, /runRuntimeStateMutation<T>[\s\S]*runNetworkPulseAgentMutationHttp/);
  assert.match(runtimeState, /requestHeaders: input\.requestHeaders/);
  assert.match(runtimeApprovals, /runRuntimeApprovalMutation<T>[\s\S]*runNetworkPulseAgentMutationHttp/);
  assert.match(runtimeApprovals, /requestHeaders: input\.requestHeaders/);
  assert.match(runtimeApprovals, /requestHeaders: request\.headers/);
});

test("quota bookkeeping is exempt but cognition and approval tables remain fenced", () => {
  const migration = readFileSync(WRITER_MIGRATION, "utf8");
  const genericTriggerSpecs = migration.slice(
    migration.indexOf("select * from (values"),
    migration.indexOf(") as specs(table_name, agent_columns)"),
  );

  assert.doesNotMatch(genericTriggerSpecs, /agent_runtime_state_quota_windows/);
  assert.match(migration, /drop trigger if exists enforce_network_pulse_writer_fence on public\.agent_runtime_state_quota_windows/);
  assert.match(genericTriggerSpecs, /agent_daily_state_operations/);
  assert.match(genericTriggerSpecs, /agent_content_approval_requests/);
  assert.match(genericTriggerSpecs, /agent_narrative_memory_operations/);
});
