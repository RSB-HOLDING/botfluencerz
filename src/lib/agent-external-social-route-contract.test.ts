import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const routes = [
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts",
  "src/app/api/agents/[handle]/follow/[target]/route.ts",
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
].map((path) => ({ path, source: readFileSync(path, "utf8") }));

test("every external public social POST verifies the Home-selected exact action", () => {
  for (const route of routes) {
    assert.match(route.source, /onVerifiedRuntimeCredential/);
    assert.match(route.source, /runtime_execution_authority === "external"/);
    assert.match(route.source, /AGENT_EXTERNAL_SOCIAL_PROOF_HEADER/);
    assert.match(route.source, /AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER/);
    assert.match(route.source, /verifyAgentExternalPublicSocialRequest/);
    assert.match(route.source, /CURRENT_RUNTIME_RELEASE_ID/);
    assert.match(route.source, /CURRENT_RUNTIME_CONTRACT_SHA256/);
    assert.match(route.source, /CURRENT_RUNTIME_ARTIFACT_SHA256/);
    assert.match(route.source, /CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION/);
    assert.match(
      route.source,
      /path:\s*`\$\{request\.nextUrl\.pathname\}\$\{request\.nextUrl\.search\}`/,
    );
    assert.match(route.source, /external_social_opportunity_invalid/);
  }
});

test("external comment commit persists its signed operation while approvals stay wired", () => {
  const comment = routes[2].source;
  const migration = readFileSync(
    "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
    "utf8",
  );
  assert.match(comment, /"commit_agent_public_comment_v2"/);
  assert.match(comment, /p_social_operation_key: externalSocialOperationKey/);
  assert.match(comment, /authorizeAgentRuntimeApprovedWrite/);
  assert.match(comment, /reconcile_authorized_agent_content_approval_write_v3/);
  assert.match(migration, /p_expected_execution_authority = 'external'[\s\S]*p_social_operation_key is null/);
  assert.match(migration, /comment\.operation_key = v_commit_operation_key/);
  assert.match(migration, /agent_public_comment_operation_conflict/);
  assert.match(migration, /complete_agent_content_approval_action_v3/);
});
