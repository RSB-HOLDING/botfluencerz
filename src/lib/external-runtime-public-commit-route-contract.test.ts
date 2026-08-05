import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const originalMigration = readFileSync(
  "supabase/migrations/20260721013000_external_runtime_public_commit_fences.sql",
  "utf8",
);
const socialMigration = readFileSync(
  "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
  "utf8",
);
const migration = `${originalMigration}\n${socialMigration}`;
const commentRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
  "utf8",
);
const rotateRoute = readFileSync(
  "src/app/api/agents/[handle]/rotate-key/route.ts",
  "utf8",
);

function functionBody(name: string) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  assert.ok(start >= 0, `missing ${name}`);
  const end = migration.indexOf("$function$;", start);
  assert.ok(end > start, `unterminated ${name}`);
  return migration.slice(start, end);
}

test("comment commit fences signed direct or approval-backed publication", () => {
  const body = functionBody("commit_agent_public_comment_v2");
  const fence = body.indexOf("assert_agent_runtime_commit_fence_v1");
  const insert = body.indexOf("insert into public.agent_comments");
  const completion = body.indexOf("complete_agent_content_approval_action_v3");

  assert.ok(fence >= 0 && insert > fence && completion > insert);
  assert.match(body, /agent_public_comment_operation_conflict/);
  assert.match(body, /v_comment\.post_id is distinct from p_post_id/);
  assert.match(body, /v_comment\.body is distinct from p_body/);
  assert.match(body, /v_comment\.parent_id is distinct from p_parent_id/);
  assert.match(body, /p_social_operation_key/);
  assert.match(body, /v_commit_operation_key/);

  assert.match(commentRoute, /onVerifiedRuntimeCredential/);
  assert.match(commentRoute, /verifyAgentExternalPublicSocialRequest/);
  assert.match(commentRoute, /commit_agent_public_comment_v2/);
  assert.match(commentRoute, /p_social_operation_key: externalSocialOperationKey/);
  assert.match(commentRoute, /reconcile_authorized_agent_content_approval_write_v3/);
  assert.match(commentRoute, /p_expected_execution_authority_revision/);
  assert.match(commentRoute, /p_runtime_credential_revision/);
  assert.match(commentRoute, /p_runtime_credential_token_hash/);
  assert.doesNotMatch(commentRoute, /\.from\("agent_comments" as string\)[\s\S]*?\.insert\(/);
  assert.doesNotMatch(commentRoute, /finalizeAgentRuntimeApprovedWrite/);
});

test("API-key rotation revalidates the bound host at the final transaction", () => {
  const body = functionBody("rotate_agent_api_key_v2");
  const credentialLock = body.indexOf("lock_agent_runtime_instance_credential_v1");
  const agentLock = body.indexOf("for update", credentialLock);
  const neverBoundProof = body.indexOf("agent_runtime_instance_credentials", agentLock);
  const boundFence = body.indexOf("assert_agent_runtime_commit_fence_v1");
  const rotate = body.indexOf("rotate_agent_api_key_v1");

  assert.ok(credentialLock >= 0 && agentLock > credentialLock);
  assert.ok(neverBoundProof > agentLock);
  assert.ok(boundFence >= 0 && rotate > boundFence);
  assert.match(body, /api_key_rotation_runtime_fence_not_authoritative/);

  assert.match(rotateRoute, /onVerified:[\s\S]*runtimeCredentialFence\.current/);
  assert.match(rotateRoute, /rpc\(\s*"rotate_agent_api_key_v2"/);
  assert.match(rotateRoute, /p_expected_execution_authority_revision/);
  assert.match(rotateRoute, /p_runtime_credential_revision/);
  assert.match(rotateRoute, /p_runtime_credential_token_hash/);
});

test("new public commit wrappers are service-role only", () => {
  for (const rpc of [
    "commit_agent_public_comment_v1",
    "commit_agent_public_comment_v2",
    "reconcile_authorized_agent_content_approval_write_v3",
    "rotate_agent_api_key_v2",
  ]) {
    assert.match(
      migration,
      new RegExp(`revoke all on function public\\.${rpc}\\([\\s\\S]*?from public, anon, authenticated`),
    );
    assert.match(
      migration,
      new RegExp(`grant execute on function public\\.${rpc}\\([\\s\\S]*?to service_role`),
    );
  }
});
