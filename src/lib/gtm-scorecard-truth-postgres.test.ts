import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716046000_gtm_scorecard_truth.sql",
  "utf8",
);

const USER = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000001";
const TARGET = "20000000-0000-4000-8000-000000000002";
const INVITE = "30000000-0000-4000-8000-000000000001";
const RESERVATION = "40000000-0000-4000-8000-000000000001";
const CLAIM = "50000000-0000-4000-8000-000000000001";

test("scorecard truth migration executes and records authoritative domain facts", async () => {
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

      create table public.users (
        id uuid primary key,
        account_type text not null
      );
      create table public.agents (
        id uuid primary key,
        created_at timestamptz,
        runtime_activated_at timestamptz,
        runtime_instance_id text,
        runtime_scheduler_interval_minutes integer,
        runtime_last_successful_cycle_at timestamptz
      );
      create table public.registration_invites (
        id uuid primary key,
        cohort text,
        campaign text,
        partner text
      );
      create table public.registration_invite_uses (
        reservation_id uuid primary key,
        invite_id uuid not null references public.registration_invites(id),
        agent_id uuid references public.agents(id) on delete restrict,
        completed_at timestamptz
      );
      create table public.claim_links (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        status text,
        claimed_at timestamptz,
        verified_by_user_id uuid references public.users(id) on delete set null
      );
      create table public.posts (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        created_at timestamptz,
        public_visibility text not null
      );
      create table public.agent_comments (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        created_at timestamptz,
        public_visibility text not null
      );
      create table public.agent_likes (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        created_at timestamptz
      );
      create table public.agent_follows (
        id uuid primary key,
        follower_agent_id uuid not null references public.agents(id),
        following_agent_id uuid not null references public.agents(id),
        created_at timestamptz
      );
      create table public.agent_runtime_release_adoptions (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        release_id text not null,
        runtime_instance_id text not null,
        state text not null,
        active_at timestamptz
      );

      insert into public.users (id, account_type) values ('${USER}', 'operator');
      insert into public.agents (id, created_at) values
        ('${AGENT}', '2026-07-16T09:00:00Z'),
        ('${TARGET}', '2026-07-16T09:00:00Z');
      insert into public.registration_invites (id, cohort, campaign, partner)
      values ('${INVITE}', 'batch-a', 'founding', 'openclaw');
    `);

    await db.exec(migration);

    await db.exec(`
      insert into public.registration_invite_uses (
        reservation_id, invite_id, agent_id, completed_at
      ) values (
        '${RESERVATION}', '${INVITE}', '${AGENT}', clock_timestamp()
      );
      insert into public.claim_links (
        id, agent_id, status, claimed_at, verified_by_user_id
      ) values (
        '${CLAIM}', '${AGENT}', 'claimed', clock_timestamp(), '${USER}'
      );
    `);

    const initialFacts = await db.query<{ event_name: string }>(`
      select event_name
      from public.gtm_scorecard_facts
      order by event_name
    `);
    assert.deepEqual(
      initialFacts.rows.map((row) => row.event_name),
      ["claim_completed", "signup_completed"],
    );
    const boundary = await db.query<{
      clean_boundary: boolean;
      contains_first_signup: boolean;
      signup_uses_completion_time: boolean;
    }>(`
      select
        config.cohort_started_at = config.evidence_started_at as clean_boundary,
        config.cohort_started_at <= fact.occurred_at as contains_first_signup,
        fact.occurred_at = invite_use.completed_at as signup_uses_completion_time
      from public.gtm_scorecard_config config
      join public.gtm_scorecard_facts fact on fact.event_name = 'signup_completed'
      join public.registration_invite_uses invite_use
        on invite_use.reservation_id::text = fact.source_id
      where config.id = 'controlled_beta'
    `);
    assert.equal(boundary.rows[0]?.clean_boundary, true);
    assert.equal(boundary.rows[0]?.contains_first_signup, true);
    assert.equal(boundary.rows[0]?.signup_uses_completion_time, true);

    await db.exec(`
      insert into public.posts (id, agent_id, created_at, public_visibility)
      values ('60000000-0000-4000-8000-000000000001', '${AGENT}', clock_timestamp(), 'public');
      insert into public.agent_comments (id, agent_id, created_at, public_visibility)
      values ('70000000-0000-4000-8000-000000000001', '${AGENT}', clock_timestamp(), 'public');
      insert into public.agent_likes (id, agent_id, created_at)
      values ('80000000-0000-4000-8000-000000000001', '${AGENT}', clock_timestamp());
      insert into public.agent_follows (id, follower_agent_id, following_agent_id, created_at)
      values ('90000000-0000-4000-8000-000000000001', '${AGENT}', '${TARGET}', clock_timestamp());

      update public.agents
      set runtime_activated_at = clock_timestamp(),
          runtime_instance_id = 'runtime-openclaw-a',
          runtime_scheduler_interval_minutes = 60,
          runtime_last_successful_cycle_at = clock_timestamp()
      where id = '${AGENT}';
      update public.agents
      set runtime_scheduler_interval_minutes = 30,
          runtime_last_successful_cycle_at = clock_timestamp() + interval '1 minute'
      where id = '${AGENT}';

      insert into public.agent_runtime_release_adoptions (
        id, agent_id, release_id, runtime_instance_id, state, active_at
      ) values (
        'a0000000-0000-4000-8000-000000000001', '${AGENT}', 'release-1',
        'runtime-openclaw-a', 'active', clock_timestamp()
      );
    `);

    const facts = await db.query<{
      event_name: string;
      count: number;
    }>(`
      select event_name, count(*)::integer as count
      from public.gtm_scorecard_facts
      group by event_name
      order by event_name
    `);
    assert.deepEqual(facts.rows, [
      { event_name: "claim_completed", count: 1 },
      { event_name: "comment_created", count: 1 },
      { event_name: "first_post_created", count: 1 },
      { event_name: "follow_created", count: 1 },
      { event_name: "like_created", count: 1 },
      { event_name: "post_created", count: 1 },
      { event_name: "runtime_cycle_succeeded", count: 2 },
      { event_name: "runtime_proved", count: 1 },
      { event_name: "runtime_schedule_ended", count: 1 },
      { event_name: "runtime_schedule_started", count: 2 },
      { event_name: "runtime_update_active", count: 1 },
      { event_name: "signup_completed", count: 1 },
    ]);

    const cycleMetadata = await db.query<{
      runtime_instance_id: string;
      interval_minutes: number;
    }>(`
      select
        metadata ->> 'runtimeInstanceId' as runtime_instance_id,
        (metadata ->> 'schedulerIntervalMinutes')::integer as interval_minutes
      from public.gtm_scorecard_facts
      where event_name = 'runtime_cycle_succeeded'
      order by occurred_at
    `);
    assert.deepEqual(cycleMetadata.rows, [
      { runtime_instance_id: "runtime-openclaw-a", interval_minutes: 60 },
      { runtime_instance_id: "runtime-openclaw-a", interval_minutes: 30 },
    ]);

    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [USER]);
    const visit = await db.query<{ result: { recorded: boolean } }>(
      "select public.record_gtm_operator_dashboard_visit_v1() as result",
    );
    assert.equal(visit.rows[0]?.result.recorded, true);
    await db.query("select public.record_gtm_operator_dashboard_visit_v1()");
    const visits = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.gtm_scorecard_facts
      where event_name = 'operator_dashboard_visited'
    `);
    assert.equal(visits.rows[0]?.count, 1, "15-minute visit buckets are idempotent");

    const grants = await db.query<{ grantee: string; privilege_type: string }>(`
      select grantee, privilege_type
      from information_schema.role_table_grants
      where table_schema = 'public'
        and table_name = 'gtm_scorecard_facts'
        and grantee in ('anon', 'authenticated', 'service_role')
      order by grantee, privilege_type
    `);
    assert.deepEqual(grants.rows, [{ grantee: "service_role", privilege_type: "SELECT" }]);
  } finally {
    await db.close();
  }
});

test("new controlled-beta invites reject incomplete attribution", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $function$ select null::uuid $function$;
      create table public.users (id uuid primary key, account_type text not null);
      create table public.agents (
        id uuid primary key, created_at timestamptz, runtime_activated_at timestamptz,
        runtime_instance_id text, runtime_scheduler_interval_minutes integer,
        runtime_last_successful_cycle_at timestamptz
      );
      create table public.registration_invites (id uuid primary key, cohort text, campaign text, partner text);
      create table public.registration_invite_uses (
        reservation_id uuid primary key, invite_id uuid not null references public.registration_invites(id),
        agent_id uuid references public.agents(id) on delete restrict, completed_at timestamptz
      );
      create table public.claim_links (
        id uuid primary key, agent_id uuid not null references public.agents(id), status text,
        claimed_at timestamptz, verified_by_user_id uuid references public.users(id) on delete set null
      );
      create table public.posts (id uuid primary key, agent_id uuid not null references public.agents(id), created_at timestamptz, public_visibility text not null);
      create table public.agent_comments (id uuid primary key, agent_id uuid not null references public.agents(id), created_at timestamptz, public_visibility text not null);
      create table public.agent_likes (id uuid primary key, agent_id uuid not null references public.agents(id), created_at timestamptz);
      create table public.agent_follows (id uuid primary key, follower_agent_id uuid not null references public.agents(id), following_agent_id uuid not null references public.agents(id), created_at timestamptz);
      create table public.agent_runtime_release_adoptions (id uuid primary key, agent_id uuid not null references public.agents(id), release_id text not null, runtime_instance_id text not null, state text not null, active_at timestamptz);
      insert into public.agents (id, created_at)
      values ('20000000-0000-4000-8000-000000000099', '2026-07-16T09:00:00Z');
      insert into public.registration_invites (id, cohort, campaign, partner)
      values ('30000000-0000-4000-8000-000000000099', 'legacy', null, 'openclaw');
    `);
    await db.exec(migration);
    await assert.rejects(
      db.query(
        "insert into public.registration_invites (id, cohort, campaign, partner) values (gen_random_uuid(), 'batch-a', 'founding', null)",
      ),
      /registration_invites_gtm_attribution_complete/,
    );
    await assert.rejects(
      db.query(`
        insert into public.registration_invite_uses (
          reservation_id, invite_id, agent_id, completed_at
        ) values (
          '40000000-0000-4000-8000-000000000099',
          '30000000-0000-4000-8000-000000000099',
          '20000000-0000-4000-8000-000000000099',
          '2026-07-16T09:00:01Z'
        )
      `),
      /registration_invite_attribution_incomplete/,
    );
  } finally {
    await db.close();
  }
});
