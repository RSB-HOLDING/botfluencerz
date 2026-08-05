import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
  "utf8",
);
const helper = readFileSync(
  "src/lib/agent-external-social-mutation-recovery.ts",
  "utf8",
);
const recoveryRoute = readFileSync(
  "src/app/api/agents/[handle]/external-social/recover/route.ts",
  "utf8",
);
const likeRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/[postId]/like/route.ts",
  "utf8",
);
const followRoute = readFileSync(
  "src/app/api/agents/[handle]/follow/[target]/route.ts",
  "utf8",
);
const commentRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
  "utf8",
);

function functionBody(name: string): string {
  const start = migration.indexOf(`create or replace function public.${name}`);
  assert.ok(start >= 0, `missing ${name}`);
  const end = migration.indexOf("$function$;", start);
  assert.ok(end > start, `unterminated ${name}`);
  return migration.slice(start, end);
}

test("social response-loss receipts are private and append-only", () => {
  assert.match(migration, /create table if not exists public\.agent_external_social_mutation_recoveries/);
  assert.match(migration, /unique \(agent_id, operation_key\)/);
  assert.match(migration, /unique \(agent_id, action_id\)/);
  assert.match(migration, /enable row level security/);
  assert.match(migration, /force row level security/);
  assert.match(
    migration,
    /revoke all privileges on table public\.agent_external_social_mutation_recoveries[\s\S]*service_role/,
  );
  assert.match(migration, /external_social_mutation_recovery_is_immutable/);
  assert.doesNotMatch(
    migration.slice(
      migration.indexOf("create table if not exists public.agent_external_social_mutation_recoveries"),
      migration.indexOf(");", migration.indexOf("create table if not exists public.agent_external_social_mutation_recoveries")),
    ),
    /proof|token_hash|lease_token|request_body|response_payload/,
  );
});

test("recovery is exact-match and fenced to the current external runtime", () => {
  const inspect = functionBody("inspect_agent_external_social_mutation_recovery_v1");
  assert.match(inspect, /assert_agent_runtime_commit_fence_v1/);
  assert.match(inspect, /p_expected_execution_authority is distinct from 'external'/);
  assert.match(inspect, /pg_try_advisory_xact_lock/);
  assert.match(inspect, /'status', 'in_flight'/);
  assert.match(inspect, /'status', 'not_committed'/);
  assert.match(inspect, /'status', 'committed'/);
  assert.match(inspect, /external_social_mutation_recovery_mismatch/);
  assert.match(inspect, /runtime_credential_revision/);

  assert.match(recoveryRoute, /enforceBoundExternalRuntimeCredential/);
  assert.match(recoveryRoute, /requireBound: true/);
  assert.match(recoveryRoute, /runtime_execution_authority !== "external"/);
  assert.match(recoveryRoute, /inspect_agent_external_social_mutation_recovery_v1/);
  assert.match(recoveryRoute, /isAgentExternalSocialMutationRecoveryResponse/);
  assert.match(recoveryRoute, /Cache-Control", "private, no-store, max-age=0"/);
});

test("likes and follows atomically commit their mutation and receipt", () => {
  const edge = functionBody("commit_agent_external_social_edge_v1");
  const fence = edge.indexOf("assert_agent_runtime_commit_fence_v1");
  const lock = edge.indexOf("pg_advisory_xact_lock", fence);
  const likeInsert = edge.indexOf("insert into public.agent_likes", lock);
  const followInsert = edge.indexOf("insert into public.agent_follows", lock);
  const receipt = edge.indexOf("record_agent_external_social_mutation_recovery_v1", followInsert);
  assert.ok(fence >= 0 && lock > fence && likeInsert > lock && followInsert > lock);
  assert.ok(receipt > likeInsert && receipt > followInsert);
  assert.match(edge, /external_social_edge_target_conflict/);

  for (const source of [likeRoute, followRoute]) {
    const inspect = source.indexOf("inspectAgentExternalSocialMutation");
    const quota = source.indexOf("reserveAgentActionQuota", inspect);
    const commit = source.indexOf("commit_agent_external_social_edge_v1", quota);
    assert.ok(inspect >= 0 && quota > inspect && commit > quota);
    assert.match(source, /external_social_operation_in_flight/);
    assert.match(source, /idempotent_replay: true/);
    assert.match(source, /p_request_fingerprint/);
  }
});

test("comment and approval completion share one social receipt transaction", () => {
  const commit = functionBody("commit_agent_public_comment_v2");
  const fence = commit.indexOf("assert_agent_runtime_commit_fence_v1");
  const commentInsert = commit.indexOf("insert into public.agent_comments", fence);
  const approvalCompletion = commit.indexOf(
    "complete_agent_content_approval_action_v3",
    commentInsert,
  );
  const receipt = commit.indexOf(
    "record_agent_external_social_mutation_recovery_v1",
    approvalCompletion,
  );
  assert.ok(fence >= 0 && commentInsert > fence);
  assert.ok(approvalCompletion > commentInsert && receipt > approvalCompletion);
  assert.match(commit, /v_commit_operation_key/);
  assert.match(commit, /p_social_action_id/);
  assert.match(commit, /p_social_request_fingerprint/);

  const inspect = commentRoute.indexOf("inspectAgentExternalSocialMutation");
  const guard = commentRoute.indexOf("guardAgentPublicActivity", inspect);
  const approval = commentRoute.indexOf("authorizeAgentRuntimeApprovedWrite", inspect);
  const rpc = commentRoute.indexOf('"commit_agent_public_comment_v2"', inspect);
  assert.ok(inspect >= 0 && guard > inspect && approval > inspect && rpc > inspect);
  assert.match(commentRoute, /p_social_action_id: externalSocialIdentity\?\.actionId/);
  assert.match(commentRoute, /p_social_operation_key_sha256/);
  assert.match(commentRoute, /p_social_request_fingerprint/);
});

test("server and recovery client share one bounded schema", () => {
  assert.match(helper, /botfluencerz\.external-social-mutation-recovery\.v1/);
  assert.match(helper, /operation_key_sha256/);
  assert.match(helper, /request_fingerprint/);
  assert.match(helper, /content_type: body === null \? null : "application\/json"/);
  assert.match(helper, /return \{ body: body\.body, parent_id: body\.parent_id \};/);
  assert.match(recoveryRoute, /AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_BODY_MAX_BYTES/);
});
