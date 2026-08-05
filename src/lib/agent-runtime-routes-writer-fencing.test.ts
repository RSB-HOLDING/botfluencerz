import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runtimeState = readFileSync(
  "src/app/api/agents/[handle]/runtime-state/route.ts",
  "utf8",
);
const runtimeApprovals = readFileSync(
  "src/app/api/agents/[handle]/runtime-approvals/route.ts",
  "utf8",
);
const writerMigration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);

function between(source: string, startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `missing marker: ${startMarker}`);
  assert.notEqual(end, -1, `missing marker: ${endMarker}`);
  return source.slice(start, end);
}

test("runtime-state mutations use the request-aware writer while pure reads remain lease-free", () => {
  assert.match(runtimeState, /runNetworkPulseAgentMutationHttp/);
  assert.match(runtimeState, /requestHeaders: input\.requestHeaders/);
  assert.match(runtimeState, /requestHeaders: request\.headers/);
  assert.match(runtimeState, /networkPulseWriterContentionResponse/);

  const quota = between(
    runtimeState,
    'const quota = await (supabase as any).rpc("reserve_agent_runtime_state_quota_v1"',
    "  try {",
  );
  assert.doesNotMatch(quota, /runRuntimeStateMutation/);

  const operationMarkers = [
    "apply_persona",
    "read_runtime_state",
    "acknowledge_effects",
    "persist_daily_state",
    "acknowledge_controls",
    "list_knowledge",
    "mark_knowledge_used",
    "store_knowledge",
    "remember_narrative_arc",
    "recent_self_history",
  ];
  const operationBlocks = new Map(operationMarkers.slice(0, -1).map((operation, index) => [
    operation,
    between(
      runtimeState,
      `if (operation === "${operation}")`,
      `if (operation === "${operationMarkers[index + 1]}")`,
    ),
  ]));
  operationBlocks.set(
    "recent_self_history",
    between(runtimeState, 'if (operation === "recent_self_history")', "  } catch (error)"),
  );

  for (const operation of [
    "apply_persona",
    "acknowledge_effects",
    "persist_daily_state",
    "acknowledge_controls",
    "mark_knowledge_used",
    "store_knowledge",
    "remember_narrative_arc",
  ]) {
    assert.match(
      operationBlocks.get(operation) || "",
      /runRuntimeStateMutation/,
      `${operation} must acquire the canonical writer`,
    );
  }

  const stateRead = operationBlocks.get("read_runtime_state") || "";
  assert.match(stateRead, /const applyEffects = body\.apply_effects !== false/);
  assert.match(stateRead, /applyEffects\s*\? await runRuntimeStateMutation/);
  assert.match(stateRead, /: await readAndApplyRuntimeState\([\s\S]*?false/);

  assert.doesNotMatch(operationBlocks.get("list_knowledge") || "", /runRuntimeStateMutation/);
  assert.doesNotMatch(operationBlocks.get("recent_self_history") || "", /runRuntimeStateMutation/);
});

test("runtime-state CAS recovery never mistakes writer-fence loss for convergence", () => {
  for (const rpc of [
    "apply_agent_operator_interaction_effects_v1",
    "acknowledge_agent_operator_interactions_v1",
    "upsert_agent_daily_state_v1",
    "acknowledge_agent_operator_controls_v1",
  ]) {
    const start = runtimeState.indexOf(rpc);
    const fenceCheck = runtimeState.indexOf("isNetworkPulseWriterContentionError", start);
    const convergenceCheck = runtimeState.indexOf("isConvergenceCode", start);
    assert.ok(start >= 0 && fenceCheck > start && convergenceCheck > fenceCheck, rpc);
  }
  const catchBlock = runtimeState.slice(runtimeState.indexOf("  } catch (error)"));
  assert.ok(
    catchBlock.indexOf("networkPulseWriterContentionResponse(error)")
      < catchBlock.indexOf("databaseFailure()"),
  );
});

test("runtime approval lifecycle mutations are fenced without leasing no-op staging", () => {
  assert.match(runtimeApprovals, /runNetworkPulseAgentMutationHttp/);
  assert.match(runtimeApprovals, /requestHeaders: input\.requestHeaders/);
  assert.match(runtimeApprovals, /requestHeaders: request\.headers/);

  const quota = between(
    runtimeApprovals,
    'const quota = await (service as any).rpc("reserve_agent_runtime_state_quota_v1"',
    "  try {",
  );
  assert.doesNotMatch(quota, /runRuntimeApprovalMutation/);

  const stage = between(
    runtimeApprovals,
    'if (body.operation === "stage")',
    'if (body.operation === "claim")',
  );
  const noOp = stage.indexOf("selectedCategories.length === 0");
  const lease = stage.indexOf("runRuntimeApprovalMutation");
  const media = stage.indexOf("prepareExactMedia", lease);
  const stageWrite = stage.indexOf("stage_agent_content_approval_action_v3", media);
  assert.ok(noOp >= 0 && lease > noOp && media > lease && stageWrite > media);

  for (const [operation, nextOperation, rpc] of [
    ["claim", "complete", "claim_agent_content_approval_action_v3"],
    ["complete", "fail", "complete_agent_content_approval_action_v3"],
  ] as const) {
    const block = between(
      runtimeApprovals,
      `if (body.operation === "${operation}")`,
      `if (body.operation === "${nextOperation}")`,
    );
    assert.match(block, /runRuntimeApprovalMutation/);
    assert.ok(block.indexOf(rpc) > block.indexOf("runRuntimeApprovalMutation"));
  }
  const failure = between(
    runtimeApprovals,
    'if (body.operation === "fail")',
    "    return noStore(createErrorResponse",
  );
  assert.match(failure, /runRuntimeApprovalMutation/);
  assert.ok(
    failure.indexOf("fail_agent_content_approval_action_v3")
      > failure.indexOf("runRuntimeApprovalMutation"),
  );

  const catchBlock = runtimeApprovals.slice(runtimeApprovals.lastIndexOf("  } catch (error)"));
  assert.ok(
    catchBlock.indexOf("RuntimeApprovalMutationResponseError")
      < catchBlock.indexOf("networkPulseWriterContentionResponse(error)"),
  );
  assert.ok(
    catchBlock.indexOf("networkPulseWriterContentionResponse(error)")
      < catchBlock.indexOf("rpcStatus(maybeDatabase)"),
  );
  assert.ok(
    catchBlock.indexOf('error.name === "NetworkPulseWriterLeaseError"')
      < catchBlock.indexOf("rpcStatus(maybeDatabase)"),
  );
});

test("runtime traffic quota remains lease-free at both the route and database boundary", () => {
  assert.equal(
    /\('agent_runtime_state_quota_windows',\s*array\['agent_id'\]\)/.test(writerMigration),
    false,
    "quota reservation runs before mutation leases and must not be writer-fenced",
  );
});
