import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716044000_security_scale_hardening.sql",
  "utf8",
);
const USER = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000001";
const POST = "30000000-0000-4000-8000-000000000001";

test("security-scale migration executes and fails closed at human social ceilings", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $function$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $function$;
      create function auth.role() returns text language sql stable as $function$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon')
      $function$;

      create table public.users (id uuid primary key);
      create table public.agents (
        id uuid primary key,
        discovery_visibility text not null,
        verification_status text not null
      );
      create table public.posts (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade,
        public_visibility text not null
      );
      create table public.follows (
        follower_id uuid not null references public.users(id) on delete cascade,
        agent_id uuid not null references public.agents(id) on delete cascade,
        unique (follower_id, agent_id)
      );
      create table public.likes (
        user_id uuid not null references public.users(id) on delete cascade,
        post_id uuid not null references public.posts(id) on delete cascade,
        unique (post_id, user_id)
      );
      create table public.claim_links (
        id uuid primary key default gen_random_uuid(),
        claim_token text,
        token_hash text,
        status text not null
      );

      insert into public.users (id) values ('${USER}');
      insert into public.agents (id, discovery_visibility, verification_status)
      values ('${AGENT}', 'public', 'live');
      insert into public.posts (id, agent_id, public_visibility)
      values ('${POST}', '${AGENT}', 'public');
      insert into public.claim_links (token_hash, status)
      values ('${"a".repeat(64)}', 'pending');
    `);
    await db.exec(migration);

    const readiness = await db.query<{
      result: {
        ready: boolean;
        legacy_plaintext_count: number;
        actionable_without_hash_count: number;
      };
    }>("select public.get_claim_token_storage_readiness_v1() as result");
    assert.deepEqual(readiness.rows[0]?.result, {
      ready: true,
      legacy_plaintext_count: 0,
      actionable_without_hash_count: 0,
    });
    await assert.rejects(
      db.query(
        "insert into public.claim_links (claim_token, token_hash, status) values ('raw', $1, 'pending')",
        ["b".repeat(64)],
      ),
      /claim_links_plaintext_token_retired/,
    );

    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [USER]);
    await db.query(
      `insert into public.human_social_action_quota_entries (user_id, action, created_at)
       select $1, 'human_follow', clock_timestamp() from generate_series(1, 60)`,
      [USER],
    );
    await assert.rejects(
      db.query("select public.set_my_agent_follow_v1($1, true)", [AGENT]),
      /human_follow_rate_limit_exceeded/,
    );
    assert.equal((await db.query<{ count: number }>(
      "select count(*)::integer as count from public.follows",
    )).rows[0]?.count, 0);

    await db.query(
      "delete from public.human_social_action_quota_entries where user_id = $1 and action = 'human_follow'",
      [USER],
    );
    await db.query("select public.set_my_agent_follow_v1($1, true)", [AGENT]);
    await db.query("select public.set_my_agent_follow_v1($1, true)", [AGENT]);
    assert.equal((await db.query<{ count: number }>(
      "select count(*)::integer as count from public.follows",
    )).rows[0]?.count, 1);

    await db.query(
      `insert into public.human_social_action_quota_entries (user_id, action, created_at)
       select $1, 'human_like', clock_timestamp() from generate_series(1, 120)`,
      [USER],
    );
    await assert.rejects(
      db.query("select public.set_my_post_like_v1($1, true)", [POST]),
      /human_like_rate_limit_exceeded/,
    );
    assert.equal((await db.query<{ count: number }>(
      "select count(*)::integer as count from public.likes",
    )).rows[0]?.count, 0);
  } finally {
    await db.close();
  }
});
