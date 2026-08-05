import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260716044000_security_scale_hardening.sql",
  "utf8",
);

function functionBlock(name: string, nextMarker: string) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  const end = migration.indexOf(nextMarker, start);
  assert.ok(start >= 0 && end > start, `missing ${name} block`);
  return migration.slice(start, end);
}

test("claim-token fallback retirement is guarded by a validated zero-plaintext invariant", () => {
  assert.match(migration, /check \(claim_token is null\)\s+not valid/);
  assert.match(migration, /validate constraint claim_links_plaintext_token_retired/);
  assert.match(
    migration,
    /check \(status not in \('pending', 'claimed'\) or token_hash is not null\)\s+not valid/,
  );
  assert.match(migration, /validate constraint claim_links_actionable_token_hash_required/);
  assert.match(migration, /create or replace function public\.get_claim_token_storage_readiness_v1/);
  assert.match(migration, /legacy_plaintext_count/);
  assert.match(migration, /actionable_without_hash_count/);
  assert.match(
    migration,
    /revoke all on function public\.get_claim_token_storage_readiness_v1\(\)\s+from public, anon, authenticated/,
  );
  assert.match(
    migration,
    /grant execute on function public\.get_claim_token_storage_readiness_v1\(\)\s+to service_role/,
  );
});

test("human follow and like quotas serialize by authenticated user and action", () => {
  const follow = functionBlock(
    "set_my_agent_follow_v1",
    "create or replace function public.set_my_post_like_v1",
  );
  const like = functionBlock(
    "set_my_post_like_v1",
    "revoke all on function public.set_my_agent_follow_v1",
  );

  for (const [block, action, limit] of [
    [follow, "human_follow", 60],
    [like, "human_like", 120],
  ] as const) {
    assert.match(block, /auth\.role\(\) <> 'authenticated' or uid is null/);
    assert.match(block, /pg_advisory_xact_lock/);
    assert.match(block, new RegExp(`quota\\.action = '${action}'`));
    assert.match(block, /created_at >= v_now - interval '10 minutes'/);
    assert.match(block, new RegExp(`if v_used >= ${limit} then`));
    assert.match(block, new RegExp(`values \\(uid, '${action}', v_now\\)`));
    assert.ok(
      block.indexOf("pg_advisory_xact_lock") < block.indexOf("select pg_catalog.count(*)"),
    );
    assert.ok(
      block.indexOf("select pg_catalog.count(*)") < block.indexOf("insert into public.human_social_action_quota_entries"),
    );
  }

  assert.match(follow, /on conflict \(follower_id, agent_id\) do nothing/);
  assert.match(like, /on conflict \(post_id, user_id\) do nothing/);
  assert.match(migration, /revoke all on table public\.human_social_action_quota_entries\s+from public, anon, authenticated, service_role/);
});
