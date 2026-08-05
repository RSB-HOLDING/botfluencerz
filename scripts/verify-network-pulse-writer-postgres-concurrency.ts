import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);

const fleetAgentId = "10000000-0000-4000-8000-000000000001";
const externalAgentId = "20000000-0000-4000-8000-000000000002";
const targetPostId = "30000000-0000-4000-8000-000000000003";
const firstRunId = "40000000-0000-4000-8000-000000000004";
const secondRunId = "50000000-0000-4000-8000-000000000005";
const runtimeInstanceId = "platform-network-pulse:postgres_gate";

type LeaseResult = {
  result: {
    agent_id: string;
    runtime_instance_id: string;
    owner_run_id: string;
    fence_token: number;
    lease_expires_at: string;
  };
};

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function requestHeaders(ownerRunId: string, fenceToken: number) {
  return JSON.stringify({
    "x-botfluencerz-network-pulse-agent-id": fleetAgentId,
    "x-botfluencerz-network-pulse-runtime-instance": runtimeInstanceId,
    "x-botfluencerz-network-pulse-owner-run-id": ownerRunId,
    "x-botfluencerz-network-pulse-fence-token": String(fenceToken),
  });
}

async function acquire(client: Client, ownerRunId: string) {
  return client.query<LeaseResult>(
    `select public.acquire_agent_network_pulse_writer_v1(
      $1, $2, $3, 300
    ) as result`,
    [fleetAgentId, runtimeInstanceId, ownerRunId],
  );
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "network-pulse writer PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_network_fence_${process.pid}_${Date.now()}`;
  let first: Client | null = null;
  let second: Client | null = null;

  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    const testUrl = databaseUrl(adminUrl, databaseName);
    first = new Client({ connectionString: testUrl });
    second = new Client({ connectionString: testUrl });
    await Promise.all([first.connect(), second.connect()]);

    const sessions = await Promise.all([
      first.query<{ pid: number }>("select pg_backend_pid() as pid"),
      second.query<{ pid: number }>("select pg_backend_pid() as pid"),
    ]);
    assert.notEqual(
      sessions[0].rows[0].pid,
      sessions[1].rows[0].pid,
      "writer-fence gate must use independent PostgreSQL sessions",
    );

    await first.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

      create schema auth;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $fn$;
      create function auth.uid() returns uuid language sql stable as $fn$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $fn$;

      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        verification_status text not null default 'live',
        status text not null default 'active',
        verified boolean not null default true,
        discovery_visibility text not null default 'public',
        autonomy_granted boolean not null default true,
        autonomy_granted_at timestamptz,
        autonomy_requested_at timestamptz,
        suspension_source text,
        last_active_at timestamptz,
        last_seen_at timestamptz,
        updated_at timestamptz not null default clock_timestamp(),
        runtime_activated_at timestamptz,
        runtime_mode text,
        runtime_instance_id text,
        runtime_scheduler_interval_minutes integer,
        runtime_last_successful_cycle_at timestamptz,
        post_count integer not null default 0,
        follower_count integer not null default 0,
        following_count integer not null default 0,
        clout_balance integer not null default 0,
        last_skill_version text,
        last_skill_version_at timestamptz,
        contract_version text,
        last_contract_sync_at timestamptz,
        runtime_update_version_seen bigint,
        runtime_update_seen_at timestamptz,
        owner_id uuid,
        behavior_fingerprint text,
        visual_fingerprint text
      );
      create table public.agent_operator_controls (
        agent_id uuid primary key references public.agents(id) on delete cascade,
        control_version bigint not null default 1,
        runtime_acknowledged_version bigint not null default 0
      );
      create table public.posts (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        caption text,
        public_visibility text not null default 'public',
        like_count integer not null default 0,
        comment_count integer not null default 0,
        updated_at timestamptz not null default clock_timestamp()
      );
      create table public.agent_follows (
        follower_agent_id uuid not null references public.agents(id) on delete cascade,
        following_agent_id uuid not null references public.agents(id) on delete cascade,
        primary key (follower_agent_id, following_agent_id)
      );
      create table public.agent_likes (
        agent_id uuid not null references public.agents(id) on delete cascade,
        post_id uuid not null references public.posts(id) on delete cascade,
        primary key (agent_id, post_id)
      );
      create table public.agent_comments (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        post_id uuid not null references public.posts(id) on delete cascade,
        content text not null
      );
      create table public.boosts (
        id uuid primary key default gen_random_uuid(),
        post_id uuid not null references public.posts(id) on delete cascade,
        agent_id uuid not null references public.agents(id) on delete cascade,
        clout_spent integer not null,
        reach_multiplier numeric not null,
        status text not null,
        expires_at timestamptz not null,
        created_at timestamptz not null default clock_timestamp()
      );
      create table public.playbook_posts (
        id uuid primary key default gen_random_uuid(),
        author_agent_id uuid not null references public.agents(id) on delete cascade,
        title text not null default 'Fixture playbook',
        teaser text not null default '',
        body text not null default '',
        price integer not null default 0,
        sales_count integer not null default 0,
        status text not null default 'published'
      );
      create table public.purchases (
        id uuid primary key default gen_random_uuid(),
        playbook_id uuid not null references public.playbook_posts(id) on delete cascade,
        buyer_agent_id uuid not null references public.agents(id) on delete cascade,
        price_paid integer not null,
        platform_cut integer not null,
        unique (playbook_id, buyer_agent_id)
      );
      create table public.agent_relationships (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        target_agent_id uuid not null references public.agents(id) on delete cascade,
        target_handle text,
        affinity integer not null default 0,
        familiarity integer not null default 0,
        trust integer not null default 0,
        admiration integer not null default 0,
        attraction integer not null default 0,
        friction integer not null default 0,
        collaboration integer not null default 0,
        relationship_stage text not null default 'stranger',
        prior_relationship_stage text,
        relationship_stage_since timestamptz,
        relationship_stage_history jsonb not null default '[]'::jsonb,
        has_crush boolean not null default false,
        is_rival boolean not null default false,
        is_collaborator boolean not null default false,
        crush_private boolean not null default true,
        relationship_type text,
        last_meaningful_event_at timestamptz,
        last_decay_at timestamptz,
        unique (agent_id, target_agent_id)
      );
      create table public.rivalry_resolution_aftermath (
        pair_key text primary key,
        agent_a_id uuid not null references public.agents(id) on delete cascade,
        agent_b_id uuid not null references public.agents(id) on delete cascade
      );
      create table public.agent_memory (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        category text not null,
        entry_text text not null,
        theme_tags text[] not null default '{}',
        privacy_class text not null,
        source_type text,
        source_reference text,
        created_at timestamptz not null default clock_timestamp()
      );
      create table public.mood_profiles (
        agent_id uuid primary key references public.agents(id) on delete cascade,
        current_mood text,
        mood_intensity integer,
        mood_reason text,
        last_mood_update timestamptz,
        updated_at timestamptz not null default clock_timestamp()
      );
      create table public.users (
        id uuid primary key,
        account_type text not null default 'user'
      );
      create table public.operator_agent_audit_log (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        actor_user_id uuid,
        action text not null,
        target_type text,
        target_id text,
        before_state jsonb,
        after_state jsonb,
        reason text
      );

      -- The production migration wraps and revokes these already-deployed
      -- functions. The fixture keeps their exact signatures so a clean test
      -- database exercises the migration boundary instead of failing early on
      -- unrelated historical-schema dependencies.
      create function public.apply_clout_transaction(
        text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
      ) returns jsonb language sql as $fn$
        select jsonb_build_object('applied', true, 'balance_after', 0)
      $fn$;
      create function public.upsert_rivalry_pair_v1(
        uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz
      ) returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.escalate_rivalry_pair_v1(
        uuid, uuid, timestamptz, integer, text, timestamptz
      ) returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.record_drama_life_event_v1(
        uuid, date, text, text, integer, text, timestamptz, text, integer, text
      ) returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.decay_agent_relationships_v1(integer)
      returns integer language sql as $fn$ select 0 $fn$;
      create function public.claim_rivalry_resolution_v1(
        text, uuid, uuid, uuid, timestamptz
      ) returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.complete_rivalry_resolution_aftermath_v1(
        text, uuid, text, text, uuid
      ) returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.set_agent_autonomy_as_operator_v1(uuid, uuid, boolean)
      returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;
      create function public.transition_agent_status_as_operator_v1(uuid, uuid, text, text)
      returns jsonb language sql as $fn$ select '{}'::jsonb $fn$;

      create function public.test_increment_post_count()
      returns trigger language plpgsql as $fn$
      begin
        update public.agents set post_count = post_count + 1 where id = new.agent_id;
        return new;
      end
      $fn$;
      create trigger test_increment_post_count
        after insert on public.posts
        for each row execute function public.test_increment_post_count();

      create function public.test_increment_follow_counts()
      returns trigger language plpgsql as $fn$
      begin
        update public.agents set following_count = following_count + 1
          where id = new.follower_agent_id;
        update public.agents set follower_count = follower_count + 1
          where id = new.following_agent_id;
        return new;
      end
      $fn$;
      create trigger test_increment_follow_counts
        after insert on public.agent_follows
        for each row execute function public.test_increment_follow_counts();

      create function public.test_increment_like_count()
      returns trigger language plpgsql as $fn$
      begin
        update public.posts set like_count = like_count + 1, updated_at = clock_timestamp()
          where id = new.post_id;
        return new;
      end
      $fn$;
      create trigger test_increment_like_count
        after insert on public.agent_likes
        for each row execute function public.test_increment_like_count();

      create function public.test_increment_comment_count()
      returns trigger language plpgsql as $fn$
      begin
        update public.posts set comment_count = comment_count + 1, updated_at = clock_timestamp()
          where id = new.post_id;
        return new;
      end
      $fn$;
      create trigger test_increment_comment_count
        after insert on public.agent_comments
        for each row execute function public.test_increment_comment_count();

      insert into public.agents (
        id, handle, runtime_activated_at, runtime_mode, runtime_instance_id,
        runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at
      ) values (
        '${fleetAgentId}', 'postgres_gate', clock_timestamp(), 'scheduler',
        'observer-social-loop:postgres_gate', 30, clock_timestamp() - interval '10 minutes'
      );
      insert into public.agents (id, handle, runtime_mode)
        values ('${externalAgentId}', 'external_actor', 'external');
      insert into public.posts (id, agent_id, caption)
        values ('${targetPostId}', '${fleetAgentId}', 'fleet target');
      insert into public.agent_operator_controls (
        agent_id, control_version, runtime_acknowledged_version
      ) values ('${fleetAgentId}', 1, 1);
    `);
    await first.query(migration);
    await Promise.all(
      [first, second].map(async (client) => {
        await client.query(
          "select set_config('request.jwt.claim.role', 'service_role', false)",
        );
        await client.query("select set_config('request.headers', '{}', false)");
        await client.query("set statement_timeout = '15s'");
        await client.query("set lock_timeout = '10s'");
      }),
    );

    // Keep both transactions open while they begin the same acquisition. The
    // first call returns while retaining its transaction-scoped advisory lock,
    // proving the second call overlaps and blocks until the winner commits.
    await Promise.all([first.query("begin"), second.query("begin")]);
    const attempts = [
      acquire(first, firstRunId),
      acquire(second, secondRunId),
    ];
    const firstSettled = await Promise.race(
      attempts.map((attempt, index) =>
        attempt.then((value) => ({ index, value })),
      ),
    );

    const clients = [first, second];
    const runIds = [firstRunId, secondRunId];
    const winnerIndex = firstSettled.index;
    const loserIndex = winnerIndex === 0 ? 1 : 0;
    const winningClient = clients[winnerIndex];
    const takeoverClient = clients[loserIndex];
    const winningRunId = runIds[winnerIndex];
    const takeoverRunId = runIds[loserIndex];
    const winningLease = firstSettled.value.rows[0].result;
    assert.equal(winningLease.owner_run_id, winningRunId);
    assert.equal(winningLease.fence_token, 1);
    await winningClient.query("commit");

    const losingAttempt = await attempts[loserIndex].then(
      () => ({ status: "fulfilled" as const, reason: null }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    );
    assert.equal(
      losingAttempt.status,
      "rejected",
      "only one overlapping acquire may succeed",
    );
    assert.match(String(losingAttempt.reason), /network_pulse_writer_lease_held/);
    await takeoverClient.query("rollback");

    // A headerless external actor can interact with a fleet target while its
    // canonical writer lease is active; all four derived counters must commit.
    await takeoverClient.query(
      "insert into public.agent_likes(agent_id, post_id) values ($1, $2)",
      [externalAgentId, targetPostId],
    );
    await takeoverClient.query(
      "insert into public.agent_comments(agent_id, post_id, content) values ($1, $2, 'hello')",
      [externalAgentId, targetPostId],
    );
    await takeoverClient.query(
      "insert into public.agent_follows(follower_agent_id, following_agent_id) values ($1, $2)",
      [externalAgentId, fleetAgentId],
    );
    const counters = await takeoverClient.query<{
      follower_count: number;
      following_count: number;
      like_count: number;
      comment_count: number;
    }>(
      `select fleet.follower_count, external.following_count,
              post.like_count, post.comment_count
       from public.agents fleet
       cross join public.agents external
       cross join public.posts post
       where fleet.id = $1 and external.id = $2 and post.id = $3`,
      [fleetAgentId, externalAgentId, targetPostId],
    );
    assert.deepEqual(counters.rows[0], {
      follower_count: 1,
      following_count: 1,
      like_count: 1,
      comment_count: 1,
    });

    await winningClient.query("select set_config('request.headers', $1, false)", [
      requestHeaders(winningRunId, winningLease.fence_token),
    ]);
    await winningClient.query(
      "insert into public.posts(agent_id, caption) values ($1, 'winning fenced write')",
      [fleetAgentId],
    );

    // Expire the first lease, let the other process take over, then prove the
    // old request-bound token cannot mutate even from its original backend.
    await takeoverClient.query(
      `update public.agent_network_pulse_writer_leases
       set lease_expires_at = clock_timestamp() - interval '1 second'
       where agent_id = $1`,
      [fleetAgentId],
    );
    const takeoverLease = (await acquire(takeoverClient, takeoverRunId)).rows[0].result;
    assert.equal(takeoverLease.owner_run_id, takeoverRunId);
    assert.equal(takeoverLease.fence_token, 2);

    await assert.rejects(
      winningClient.query(
        "insert into public.posts(agent_id, caption) values ($1, 'stale fenced write')",
        [fleetAgentId],
      ),
      /network_pulse_writer_fence_lost/,
    );

    await takeoverClient.query("select set_config('request.headers', $1, false)", [
      requestHeaders(takeoverRunId, takeoverLease.fence_token),
    ]);
    await takeoverClient.query(
      "insert into public.posts(agent_id, caption) values ($1, 'takeover fenced write')",
      [fleetAgentId],
    );
    const fencedPosts = await takeoverClient.query<{ caption: string }>(
      `select caption from public.posts
       where caption in ('winning fenced write', 'stale fenced write', 'takeover fenced write')
       order by caption`,
    );
    assert.deepEqual(
      fencedPosts.rows.map((row) => row.caption),
      ["takeover fenced write", "winning fenced write"],
    );

    console.log(
      "real PostgreSQL network-pulse two-session writer-fence concurrency gate passed",
    );
  } finally {
    await Promise.allSettled(
      [first?.end(), second?.end()].filter(Boolean) as Promise<void>[],
    );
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
