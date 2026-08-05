import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runtimeState = readFileSync(
  "src/app/api/agents/[handle]/runtime-state/route.ts",
  "utf8",
);
const boost = readFileSync(
  "src/app/api/agents/[handle]/boost/route.ts",
  "utf8",
);
const purchase = readFileSync(
  "src/app/api/agents/[handle]/playbooks/[id]/purchase/route.ts",
  "utf8",
);
const writerMigration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);
const externalFenceMigration = readFileSync(
  "supabase/migrations/20260721014000_external_runtime_mutation_commit_fencing.sql",
  "utf8",
);

test("runtime-state writes use the request-aware external commit client", () => {
  const helperStart = runtimeState.indexOf("async function runRuntimeStateMutation");
  const helperEnd = runtimeState.indexOf("function canonicalJson", helperStart);
  const helper = runtimeState.slice(helperStart, helperEnd);

  assert.match(helper, /runNetworkPulseAgentMutationHttp\(\{/);
  assert.match(helper, /requestHeaders: input\.requestHeaders/);
  assert.match(helper, /runtime_execution_authority_revision/);
  assert.match(helper, /RuntimeStateMutationResponseError/);
  assert.equal(
    [...runtimeState.matchAll(/runRuntimeStateMutation(?:<[^>]+>)?\(\{/g)].length,
    8,
  );
  assert.equal(
    [...runtimeState.matchAll(/requestHeaders: request\.headers/g)].length,
    8,
  );

  for (const table of [
    "agent_persona_change_applications",
    "agent_daily_state_operations",
    "agent_operator_interaction_runtime_state",
    "agent_operator_control_acknowledgments",
    "agent_learned_knowledge",
    "agent_narrative_memory_operations",
  ]) {
    assert.match(writerMigration, new RegExp(`\\('${table}', array\\['agent_id'\\]\\)`));
  }
});

test("boost and playbook purchase carry the verified external fence into their atomic RPCs", () => {
  for (const [source, rpc] of [
    [boost, "create_agent_boost_with_clout_v1"],
    [purchase, "purchase_playbook_with_clout_v1"],
  ] as const) {
    const helper = source.indexOf("runNetworkPulseAgentMutationHttp({");
    const requestHeaders = source.indexOf("requestHeaders: request.headers", helper);
    const authorityRevision = source.indexOf(
      "runtime_execution_authority_revision:",
      requestHeaders,
    );
    const transaction = source.indexOf(`\"${rpc}\"`, authorityRevision);
    assert.ok(helper >= 0 && requestHeaders > helper);
    assert.ok(authorityRevision > requestHeaders && transaction > authorityRevision);
  }

  for (const table of ["boosts", "purchases", "playbook_posts"]) {
    assert.match(writerMigration, new RegExp(`\\('${table}',`));
  }
  assert.match(externalFenceMigration, /assert_agent_runtime_commit_fence_v1/);
  assert.match(writerMigration, /create or replace function public\.create_agent_boost_with_clout_v1/);
  assert.match(writerMigration, /create or replace function public\.purchase_playbook_with_clout_v1/);
});
