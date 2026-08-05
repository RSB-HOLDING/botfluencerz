import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const routes = [
  {
    name: "controls",
    path: "src/app/api/operators/agents/[id]/controls/route.ts",
    bodyLimit: /OPERATOR_CONTROLS_BODY_MAX_BYTES = 24 \* 1024/,
    inputCode: /CONTROL_INPUT_INVALID/,
    rpcLogCode: /CONTROL_UPDATE_RPC_FAILED/,
  },
  {
    name: "interactions",
    path: "src/app/api/operators/agents/[id]/interactions/route.ts",
    bodyLimit: /OPERATOR_INTERACTION_BODY_MAX_BYTES = 64 \* 1024/,
    inputCode: /INTERACTION_INPUT_INVALID/,
    rpcLogCode: /INTERACTION_RECORD_RPC_FAILED/,
  },
  {
    name: "memory actions",
    path: "src/app/api/operators/agents/[id]/memories/[memoryId]/route.ts",
    bodyLimit: /OPERATOR_MEMORY_ACTION_BODY_MAX_BYTES = 16 \* 1024/,
    inputCode: /MEMORY_ACTION_INVALID/,
    rpcLogCode: /MEMORY_ACTION_RPC_FAILED/,
  },
  {
    name: "persona decisions",
    path: "src/app/api/operators/agents/[id]/persona-proposals/[proposalId]/route.ts",
    bodyLimit: /OPERATOR_PERSONA_DECISION_BODY_MAX_BYTES = 8 \* 1024/,
    inputCode: /PERSONA_DECISION_INVALID/,
    rpcLogCode: /PERSONA_DECISION_RPC_FAILED/,
  },
  {
    name: "content approval decisions",
    path: "src/app/api/operators/agents/[id]/approvals/[approvalId]/route.ts",
    bodyLimit: /OPERATOR_APPROVAL_DECISION_BODY_MAX_BYTES = 4_096/,
    inputCode: /APPROVAL_DECISION_INVALID/,
    rpcLogCode: /APPROVAL_DECISION_RPC_FAILED/,
  },
] as const;

for (const route of routes) {
  test(`${route.name} uses a bounded JSON body and a stable 413 contract`, () => {
    const source = readFileSync(route.path, "utf8");
    assert.match(source, route.bodyLimit);
    assert.match(source, /readBoundedJsonBody\(request, OPERATOR_[A-Z_]+_BODY_MAX_BYTES\)/);
    assert.match(source, /error instanceof RequestBodyTooLargeError/);
    assert.match(source, /code: "REQUEST_BODY_TOO_LARGE"/);
    assert.match(source, /, 413\)/);
    assert.doesNotMatch(source, /request\.json\(\)/);
  });

  test(`${route.name} makes every explicit response private and non-cacheable`, () => {
    const source = readFileSync(route.path, "utf8");
    assert.match(source, /"Cache-Control": "private, no-store, max-age=0"/);
    assert.equal(
      source.match(/NextResponse\.json\(/g)?.length,
      1,
      "all responses must flow through the no-store JSON helper",
    );
    assert.match(source, /code: "AUTHENTICATION_REQUIRED"/);
    assert.match(source, /code: "INVALID_JSON_BODY"/);
    assert.match(source, route.inputCode);
  });

  test(`${route.name} never returns or logs database messages or private values`, () => {
    const source = readFileSync(route.path, "utf8");
    assert.doesNotMatch(source, /error\.message/);
    assert.doesNotMatch(source, /console\.error\([^\n]*(?:rawDetail|entryText|socialSummary|reason|value\.)/);
    assert.match(source, route.rpcLogCode);
    assert.match(source, /_UNEXPECTED_FAILURE/);
  });
}

test("owner mutation routes retain their concurrency and idempotency arguments", () => {
  const controls = readFileSync(routes[0].path, "utf8");
  const interactions = readFileSync(routes[1].path, "utf8");
  const memories = readFileSync(routes[2].path, "utf8");
  const personas = readFileSync(routes[3].path, "utf8");

  assert.match(controls, /p_expected_control_version: value\.expectedControlVersion/);
  assert.match(controls, /error\.code === "40001"/);
  assert.match(interactions, /p_idempotency_key: value\.idempotencyKey/);
  assert.match(memories, /p_memory_id: memoryId/);
  assert.match(memories, /p_action: value\.action/);
  assert.match(personas, /p_expected_proposal_version: parsed\.value\.expectedProposalVersion/);
  assert.match(personas, /error\.code === "40001"/);
});
