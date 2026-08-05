import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const network = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const loop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const runtimeRoute = readFileSync("src/app/api/agents/[handle]/runtime-state/route.ts", "utf8");

test("both runtimes apply private effects before acknowledgment and persist daily state", () => {
  assert.match(network, /read_agent_operator_interactions_private_v1/);
  assert.match(network, /apply_agent_operator_interaction_effects_v1/);
  assert.match(network, /acknowledge_agent_operator_interactions_v1/);
  assert.ok(
    network.indexOf("apply_agent_operator_interaction_effects_v1")
      < network.indexOf("acknowledge_agent_operator_interactions_v1"),
  );
  assert.match(network, /upsert_agent_daily_state_v1/);
  assert.match(network, /project_agent_daily_state_social_v1/);
  assert.match(network, /project_agent_operator_influence_social_v1/);
  assert.doesNotMatch(network, /project_agent_operator_influence_social_v1[\s\S]{0,180}p_after_version:\s*0/);
  assert.match(network, /p_after_version: acknowledgedInteractionVersion/);
  assert.match(runtimeRoute, /p_after_version: acknowledgedVersion/);
  assert.doesNotMatch(runtimeRoute, /project_agent_operator_influence_social_v1[\s\S]{0,180}p_after_version:\s*0/);
  assert.match(network, /safeSocialProjections/);
  assert.match(loop, /safeSocialProjections/);

  // The API-key-only social runtime performs the same transitions through one
  // scoped server boundary; it must never receive service-role RPC authority.
  assert.match(loop, /requestLoopRuntimeOperation/);
  assert.match(loop, /operation: "read_runtime_state"/);
  assert.match(loop, /operation: "acknowledge_effects"/);
  assert.match(loop, /operation: "persist_daily_state"/);
  assert.ok(
    loop.indexOf('operation: "read_runtime_state"')
      < loop.indexOf('operation: "acknowledge_effects"'),
  );
  for (const source of [network, loop]) {
    assert.doesNotMatch(source, /\.raw_detail\b|\["raw_detail"\]|\['raw_detail'\]/);
  }
});

test("both runtimes converge same-agent CAS races only after durable rereads", () => {
  assert.match(network, /isAgentRuntimeConvergenceErrorCode/);
  assert.match(network, /agent_operator_effect_state/);
  assert.match(network, /agent_operator_interaction_runtime_state/);
  assert.match(network, /runtime_acknowledged_version/);
  assert.match(network, /dailyRaceRecovered/);
  assert.match(network, /settledState\?\.state_version/);
  assert.ok(
    network.indexOf("isAgentRuntimeConvergenceErrorCode")
      < network.lastIndexOf("raceConverged"),
  );
  assert.match(loop, /runtime\.effect_race_converged === true/);
  assert.match(loop, /persistedDaily\?\.race_converged === true/);
  assert.match(loop, /effect_state_fingerprint/);
});

test("social-loop rebuilds its private baseline before applying the operator overlay", () => {
  const mainBaseline = loop.indexOf("updatePrivateAgentState(home, state);");
  const reconciliation = loop.indexOf("const loopRuntimeState = await reconcileLoopRuntimeState");
  const reconciliationFunction = loop.indexOf("async function reconcileLoopRuntimeState");
  const baselineAssignment = loop.indexOf(
    "updatePrivateAgentState(input.home, input.state);",
    reconciliationFunction,
  );
  const overlay = loop.indexOf(
    "privateState.energy = Math.round(clamp(privateState.energy + effectState.energy_level - 50",
    baselineAssignment,
  );
  assert.ok(mainBaseline >= 0 && reconciliation > mainBaseline);
  assert.ok(baselineAssignment >= 0);
  assert.ok(overlay > baselineAssignment);
  assert.match(loop, /state\.privateState = next;\s+return next;/);
  assert.match(loop, /summary\.privateStateApplied = Boolean\(state\.privateState\)/);
});

test("network public prompts no longer receive the raw synthetic inner-state string", () => {
  assert.doesNotMatch(network, /dailyInnerStateContext/);
  assert.doesNotMatch(network, /id: `daily-inner-state:/);
  assert.match(network, /safeRuntimeSocialContext/);
  assert.match(network, /source: "runtime_social_projection"/);
});

test("runtime controls are read, fail closed by mode, cap posts, and acknowledge only after cycle proof", () => {
  assert.match(network, /agent_operator_controls/);
  assert.match(loop, /operation: "read_runtime_state"/);
  for (const source of [network, loop]) {
    assert.match(source, /evaluateAgentRuntimeGovernance/);
    assert.match(source, /effectiveDailyPostCeiling/);
  }
  assert.match(network, /acknowledge_agent_operator_controls_v1/);
  assert.match(loop, /operation: "acknowledge_controls"/);
  assert.ok(
    network.indexOf("persistSuccessfulNetworkPulseRuntime")
      < network.lastIndexOf("acknowledgeAppliedOperatorControls"),
  );
  assert.ok(
    loop.indexOf("last_successful_cycle_at: completedAt")
      < loop.indexOf("await acknowledgeLoopOperatorControls"),
  );
  assert.match(loop, /approvalsEnforced: areAgentRuntimeApprovalCategoriesSupported\(controls\)/);
});

test("approved persona changes are the only runtime major-identity application path", () => {
  assert.match(network, /read_approved_agent_persona_changes_v1/);
  assert.match(network, /apply_approved_agent_persona_change_v1/);
  assert.ok(
    network.indexOf("read_approved_agent_persona_changes_v1")
      < network.indexOf("apply_approved_agent_persona_change_v1"),
  );
  assert.match(loop, /applyLoopApprovedPersonaChanges/);
  assert.match(loop, /operation: "apply_persona"/);
  assert.doesNotMatch(loop, /apply_approved_agent_persona_change_v1/);
});

test("network selected-category approvals gate only content that uses the applicable path", () => {
  assert.doesNotMatch(network, /request_agent_content_approval_v1/);
  assert.match(network, /stage_agent_content_approval_action_v3/);
  assert.match(network, /claim_agent_content_approval_action_v3/);
  assert.match(network, /authorizeAgentRuntimeApprovedWrite/);
  assert.match(network, /finalizeAgentRuntimeApprovedWrite/);
  assert.match(network, /deriveAgentRuntimeApprovalCategoriesForWrite/);
  const drainCall = network.indexOf(
    "const approvalDrain = await drainNetworkApprovedAction",
  );
  const privateInbox = network.indexOf(
    "const privateMessageOutcome = dmMutationAllowed",
    drainCall,
  );
  assert.ok(drainCall >= 0 && privateInbox > drainCall);
  assert.ok(network.indexOf("await handleAgentPrivateMessages", privateInbox) > privateInbox);
  assert.match(network, /event\.source === "runtime_social_projection"/);
  assert.match(network, /replySource === "shared"/);
  assert.match(network, /commentSource === "shared"/);
  assert.match(network, /visual_identity_image_sha256/);
  assert.match(network, /sourceKnowledgeIds: usedPublicKnowledgeIds/);
});
