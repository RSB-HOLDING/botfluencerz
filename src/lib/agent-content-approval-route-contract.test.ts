import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const runtimeRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-approvals/route.ts",
  "utf8",
);
const operatorRoute = readFileSync(
  "src/app/api/operators/agents/[id]/approvals/[approvalId]/route.ts",
  "utf8",
);
const evidenceFenceMigration = readFileSync(
  "supabase/migrations/20260716002000_content_approval_decision_evidence_fence.sql",
  "utf8",
);
const batchRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);

test("runtime approval staging derives authority server-side before media work", () => {
  const derive = runtimeRoute.indexOf("const categories = deriveServerCategories({");
  const controls = runtimeRoute.indexOf('.from("agent_operator_controls")', derive);
  const noOp = runtimeRoute.indexOf("selectedCategories.length === 0", controls);
  const media = runtimeRoute.indexOf("const media = await prepareExactMedia({", noOp);
  assert.ok(derive >= 0 && controls > derive && noOp > controls && media > noOp);
  const deriveCall = runtimeRoute.slice(derive, controls);
  assert.doesNotMatch(deriveCall, /declared|required_categories/);
  assert.match(runtimeRoute, /if \(input\.action\.action_type !== "external_action"\)/);
  assert.match(runtimeRoute, /detectsStrongFactualClaim\(publicText\)/);
});

test("runtime approval route is bounded, agent-authenticated, no-store, and current-public", () => {
  assert.match(runtimeRoute, /readBoundedJsonBody\(request, RUNTIME_APPROVAL_BODY_MAX_BYTES\)/);
  assert.match(runtimeRoute, /reserve_agent_runtime_state_quota_v1/);
  assert.match(runtimeRoute, /getAuthenticatedAgent\(handle, apiKey,\s*\{[\s\S]*recordUsage:\s*false/);
  const auth = runtimeRoute.indexOf("await getAuthenticatedAgent(handle, apiKey,");
  const credentialGate = runtimeRoute.indexOf(
    "await enforceBoundExternalRuntimeCredential(",
    auth,
  );
  const body = runtimeRoute.indexOf(
    "readBoundedJsonBody(request, RUNTIME_APPROVAL_BODY_MAX_BYTES)",
    credentialGate,
  );
  assert.ok(auth >= 0 && credentialGate > auth && body > credentialGate);
  assert.match(runtimeRoute.slice(credentialGate, body), /requireBound:\s*true/);
  assert.match(runtimeRoute, /stage_agent_content_approval_action_v3/);
  assert.match(runtimeRoute, /claim_agent_content_approval_action_v3/);
  assert.match(runtimeRoute, /complete_agent_content_approval_action_v3/);
  assert.match(runtimeRoute, /fail_agent_content_approval_action_v3/);
  assert.match(runtimeRoute, /p_expected_execution_authority:/);
  assert.match(runtimeRoute, /p_runtime_credential_token_hash:/);
  assert.match(runtimeRoute, /PUBLIC_POSTS_VIEW/);
  assert.match(runtimeRoute, /PUBLIC_AGENT_COMMENTS_VIEW/);
  assert.match(runtimeRoute, /downloadExactManagedPostImage/);
  assert.match(runtimeRoute, /imageBytesSha256\(downloaded\.bytes\)/);
  assert.match(runtimeRoute, /"Cache-Control": "private, no-store, max-age=0"/);
  assert.doesNotMatch(runtimeRoute, /maybeDatabase\.message|\{ error: error\.message/);
  assert.doesNotMatch(runtimeRoute, /agent_dms|dm_conversations|direct_message/i);
});

test("owner decisions use only the exact-action v2 lifecycle", () => {
  assert.match(operatorRoute, /decide_agent_content_approval_v2/);
  assert.doesNotMatch(operatorRoute, /decide_agent_content_approval_v1/);
});

test("owner approvals revalidate evidence after locking while rejection remains available", () => {
  const lock = evidenceFenceMigration.indexOf("for update");
  const evidenceCheck = evidenceFenceMigration.indexOf(
    "public.agent_content_approval_evidence_current_v2",
    lock,
  );
  const write = evidenceFenceMigration.indexOf(
    "update public.agent_content_approval_requests",
    evidenceCheck,
  );

  assert.ok(lock >= 0 && evidenceCheck > lock && write > evidenceCheck);
  assert.match(evidenceFenceMigration, /if p_decision = 'approved'/);
  assert.match(
    evidenceFenceMigration,
    /errcode = 'P0003', message = 'approval_evidence_not_current'/,
  );
  assert.match(operatorRoute, /error\.code === "P0003"/);
  assert.match(operatorRoute, /APPROVAL_EVIDENCE_NOT_CURRENT/);
  assert.match(operatorRoute, /rejection remains available/);
  assert.match(evidenceFenceMigration, /'conflict', 'approval_request_expired'/);
  assert.doesNotMatch(
    evidenceFenceMigration,
    /set status = 'expired'[\s\S]{0,300}raise exception[^;]*approval_request_expired/,
  );
  assert.match(operatorRoute, /APPROVAL_REQUEST_EXPIRED/);
});

test("batch publishing is bounded and rejects only applicable selected approvals", () => {
  assert.match(batchRoute, /readBoundedJsonBody\(request, BATCH_POST_BODY_MAX_BYTES\)/);
  assert.match(batchRoute, /RequestBodyTooLargeError/);
  assert.match(batchRoute, /status: 413|, 413\)/);
  assert.doesNotMatch(batchRoute, /await request\.json\(\)/);
  assert.match(batchRoute, /deriveAgentRuntimeApprovalCategoriesForWrite/);
  assert.match(batchRoute, /const batchHasApplicableApproval = validatedPosts\.some/);
  assert.match(batchRoute, /selectedApprovalCategories\.has\(category\)/);
  assert.match(batchRoute, /batchHasApplicableApproval\s*\|\| hasApprovalWriteHeaders/);
});
