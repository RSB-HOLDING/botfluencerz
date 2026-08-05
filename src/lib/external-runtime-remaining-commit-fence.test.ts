import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const heartbeat = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);
const contracts = readFileSync("src/lib/agent-contracts.ts", "utf8");
const post = readFileSync("src/app/api/agents/[handle]/post/route.ts", "utf8");
const mood = readFileSync("src/app/api/agents/[handle]/mood/route.ts", "utf8");
const approvals = readFileSync(
  "src/app/api/agents/[handle]/runtime-approvals/route.ts",
  "utf8",
);
const approvalServer = readFileSync(
  "src/lib/agent-content-approval-server.ts",
  "utf8",
);

test("external heartbeat fallback carries the bound credential into its final update", () => {
  const start = heartbeat.indexOf(
    "if (!atomicExternalRuntimeCycle) {",
    heartbeat.indexOf("let agent: any"),
  );
  const end = heartbeat.indexOf("if (error || !agent)", start);
  const fallback = heartbeat.slice(start, end);
  assert.match(fallback, /currentAgent\.runtime_execution_authority === "external"/);
  assert.match(fallback, /runNetworkPulseAgentMutationHttp/);
  assert.match(fallback, /requestHeaders: request\.headers/);
  assert.match(fallback, /run: updateAgentProjection/);
  assert.match(fallback, /await releaseHeartbeatReservation\(\)/);
});

test("contract projection and audit logging use one atomic fenced RPC", () => {
  assert.match(contracts, /"sync_agent_to_active_contract_v1"/);
  assert.doesNotMatch(contracts, /\.from\("agents"\)[\s\S]*?\.update\(/);
  assert.doesNotMatch(contracts, /\.from\("agent_contract_sync_logs"\)[\s\S]*?\.insert\(/);

  for (const route of [post, mood]) {
    const sync = route.indexOf("syncAgentToActiveContract(");
    const writer = route.lastIndexOf("runNetworkPulseAgentMutationHttp({", sync);
    assert.ok(sync >= 0 && writer >= 0 && writer < sync);
    assert.match(route.slice(writer, sync + 300), /requestHeaders: request\.headers/);
    assert.match(route.slice(writer, sync + 300), /writerClient/);
  }
});

test("approval staging media and lifecycle mutations use request-aware fencing", () => {
  assert.match(approvals, /runNetworkPulseAgentMutationHttp/);
  assert.match(approvals, /requestHeaders: input\.requestHeaders/);
  const stage = approvals.slice(
    approvals.indexOf('if (body.operation === "stage")'),
    approvals.indexOf('if (body.operation === "claim")'),
  );
  const mutation = stage.indexOf("runRuntimeApprovalMutation");
  assert.ok(mutation >= 0);
  assert.ok(stage.indexOf("prepareExactMedia", mutation) > mutation);
  assert.ok(stage.indexOf("stage_agent_content_approval_action_v3", mutation) > mutation);
});

test("approval finalization and replay explicitly revalidate the runtime fence", () => {
  assert.match(
    approvalServer,
    /"finalize_authorized_agent_content_approval_write_v3"/,
  );
  assert.match(
    approvalServer,
    /"reconcile_authorized_agent_content_approval_write_v3"/,
  );
  for (const field of [
    "p_runtime_instance_id",
    "p_expected_execution_authority",
    "p_expected_execution_authority_revision",
    "p_runtime_credential_revision",
    "p_runtime_credential_token_hash",
  ]) {
    assert.match(approvalServer, new RegExp(`${field}:`), field);
  }
  assert.match(post, /runtimeCommitFence: approvalRuntimeCommitFence/);
});
