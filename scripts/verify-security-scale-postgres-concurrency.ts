import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260716044000_security_scale_hardening.sql",
  "utf8",
);

const USER = "10000000-0000-4000-8000-000000000001";
const AGENT_A = "20000000-0000-4000-8000-000000000001";
const AGENT_B = "20000000-0000-4000-8000-000000000002";
const POST_A = "30000000-0000-4000-8000-000000000001";
const POST_B = "30000000-0000-4000-8000-000000000002";

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function setIdentity(client: Client, role: string, userId = USER) {
  await client.query("select set_config('request.jwt.claim.role', $1, false)", [role]);
  await client.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
}

function successCount(results: PromiseSettledResult<unknown>[]) {
  return results.filter((result) => result.status === "fulfilled").length;
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "security-scale PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `botfluencerz_security_scale_${process.pid}_${Date.now()}`;
  let first: Client | null = null;
  let second: Client | null = null;

  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    const testUrl = databaseUrl(adminUrl, databaseName);
    first = new Client({ connectionString: testUrl });
    second = new Client({ connectionString: testUrl });
    await Promise.all([first.connect(), second.connect()]);

    await first.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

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
      values
        ('${AGENT_A}', 'public', 'live'),
        ('${AGENT_B}', 'public', 'claimed');
      insert into public.posts (id, agent_id, public_visibility)
      values
        ('${POST_A}', '${AGENT_A}', 'public'),
        ('${POST_B}', '${AGENT_B}', 'public');
      insert into public.claim_links (token_hash, status)
      values ('${"a".repeat(64)}', 'pending');
    `);
    await first.query(migration);
    await Promise.all([
      setIdentity(first, "authenticated"),
      setIdentity(second, "authenticated"),
    ]);

    await first.query(
      `insert into public.human_social_action_quota_entries (user_id, action, created_at)
       select $1, 'human_follow', clock_timestamp()
       from generate_series(1, 59)`,
      [USER],
    );
    const followResults = await Promise.allSettled([
      first.query("select public.set_my_agent_follow_v1($1, true)", [AGENT_A]),
      second.query("select public.set_my_agent_follow_v1($1, true)", [AGENT_B]),
    ]);
    assert.equal(
      successCount(followResults),
      1,
      "two sessions crossing the follow quota must allow exactly one mutation",
    );
    const followCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.follows where follower_id = $1",
      [USER],
    );
    assert.equal(followCount.rows[0].count, 1);
    const followQuotaCount = await first.query<{ count: number }>(
      `select count(*)::integer as count
       from public.human_social_action_quota_entries
       where user_id = $1 and action = 'human_follow'`,
      [USER],
    );
    assert.equal(followQuotaCount.rows[0].count, 60);

    await first.query(
      `insert into public.human_social_action_quota_entries (user_id, action, created_at)
       select $1, 'human_like', clock_timestamp()
       from generate_series(1, 119)`,
      [USER],
    );
    const likeResults = await Promise.allSettled([
      first.query("select public.set_my_post_like_v1($1, true)", [POST_A]),
      second.query("select public.set_my_post_like_v1($1, true)", [POST_B]),
    ]);
    assert.equal(
      successCount(likeResults),
      1,
      "two sessions crossing the like quota must allow exactly one mutation",
    );
    const likeCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.likes where user_id = $1",
      [USER],
    );
    assert.equal(likeCount.rows[0].count, 1);
    const likeQuotaCount = await first.query<{ count: number }>(
      `select count(*)::integer as count
       from public.human_social_action_quota_entries
       where user_id = $1 and action = 'human_like'`,
      [USER],
    );
    assert.equal(likeQuotaCount.rows[0].count, 120);

    await setIdentity(first, "anon");
    await assert.rejects(
      first.query("select public.set_my_agent_follow_v1($1, false)", [AGENT_A]),
      /authentication_required/,
    );

    await assert.rejects(
      first.query(
        "insert into public.claim_links (claim_token, token_hash, status) values ('raw-bearer', $1, 'pending')",
        ["b".repeat(64)],
      ),
      /claim_links_plaintext_token_retired/,
    );
    const readiness = await first.query<{
      result: {
        ready: boolean;
        legacy_plaintext_count: number;
        actionable_without_hash_count: number;
      };
    }>("select public.get_claim_token_storage_readiness_v1() as result");
    assert.deepEqual(readiness.rows[0].result, {
      ready: true,
      legacy_plaintext_count: 0,
      actionable_without_hash_count: 0,
    });

    console.log("real PostgreSQL security-scale concurrency gate passed");
  } finally {
    await Promise.allSettled([first?.end(), second?.end()].filter(Boolean) as Promise<void>[]);
    try {
      await admin.query(`drop database if exists ${quoteIdentifier(databaseName)} with (force)`);
    } finally {
      await admin.end();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
