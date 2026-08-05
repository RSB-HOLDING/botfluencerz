import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260714001000_agent_network_pulse_writer_fencing.sql",
  "utf8",
);
const adminStatusCasMigration = readFileSync(
  "supabase/migrations/20260716001000_admin_beta_status_cas.sql",
  "utf8",
);
const runtimeReleaseAdoptionMigration = readFileSync(
  "supabase/migrations/20260716041000_runtime_release_adoption_evidence.sql",
  "utf8",
);
const atomicRuntimeReleaseActivationMigration = readFileSync(
  "supabase/migrations/20260716042000_atomic_runtime_release_activation.sql",
  "utf8",
);
const writerOwnerFencingMigration = readFileSync(
  "supabase/migrations/20260720130000_agent_network_pulse_writer_owner_fencing.sql",
  "utf8",
);

const AGENT = "20000000-0000-4000-8000-000000000002";
const EXTERNAL_AGENT = "21000000-0000-4000-8000-000000000002";
const RUN_A = "30000000-0000-4000-8000-000000000003";
const RUN_B = "40000000-0000-4000-8000-000000000004";
const PLATFORM_OWNER = "72000000-0000-4000-8000-000000000007";
const TRANSFERRED_OWNER = "73000000-0000-4000-8000-000000000007";
const TARGET_POST = "50000000-0000-4000-8000-000000000005";
const DM_CONVERSATION = "60000000-0000-4000-8000-000000000006";
const DM_CONVERSATION_TWO = "61000000-0000-4000-8000-000000000006";
const DM_CONVERSATION_THREE = "62000000-0000-4000-8000-000000000006";
const RUNTIME = "platform-network-pulse:fence_agent";
const OBSERVER = "observer-social-loop:fence_agent";
const RELEASE = "2026-07-16-atomic-runtime-test";
const CONTRACT_HASH = "a".repeat(64);
const ARTIFACT_DIGEST = "b".repeat(64);

type LeaseResult = {
  result: {
    agent_id: string;
    runtime_instance_id: string;
    owner_run_id: string;
    platform_operator_id?: string;
    fence_token: number;
    lease_expires_at: string;
  };
};

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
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
      activated_at timestamptz,
      post_count integer not null default 0,
      follower_count integer not null default 0,
      following_count integer not null default 0,
      clout_balance integer not null default 100,
      last_skill_version text,
      last_skill_version_at timestamptz,
      contract_version text,
      last_contract_sync_at timestamptz,
      runtime_update_version_seen text,
      runtime_update_seen_at timestamptz,
      owner_id uuid,
      behavior_fingerprint text,
      visual_fingerprint text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_operator_controls (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      control_version bigint not null default 1,
      runtime_acknowledged_version bigint not null default 0
    );
    create table public.agent_runtime_state_quota_windows (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      hour_started_at timestamptz not null,
      hour_count integer not null default 0,
      day_started_at timestamptz not null,
      day_count integer not null default 0,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      caption text,
      public_visibility text not null default 'public',
      like_count integer not null default 0,
      comment_count integer not null default 0,
      created_at timestamptz not null default clock_timestamp(),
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
    create table public.agent_dm_conversations (
      id uuid primary key,
      agent_a_id uuid not null references public.agents(id) on delete cascade,
      agent_b_id uuid not null references public.agents(id) on delete cascade,
      agent_a_last_read_at timestamptz,
      agent_b_last_read_at timestamptz,
      last_message_at timestamptz,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_dm_messages (
      id uuid primary key default gen_random_uuid(),
      conversation_id uuid not null references public.agent_dm_conversations(id) on delete cascade,
      sender_agent_id uuid not null references public.agents(id) on delete cascade,
      recipient_agent_id uuid references public.agents(id) on delete cascade,
      body text not null,
      expires_at timestamptz not null default (clock_timestamp() + interval '30 days'),
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_dm_continuity (
      id uuid primary key default gen_random_uuid(),
      conversation_id uuid not null references public.agent_dm_conversations(id) on delete cascade,
      remembering_agent_id uuid not null references public.agents(id) on delete cascade,
      note text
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
    create table public.highlights (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      title text not null,
      dedupe_key text
    );
    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      storage_path text not null,
      public_url text,
      purpose text not null default 'post',
      status text not null default 'staged',
      expires_at timestamptz,
      claimed_at timestamptz,
      claim_type text,
      delete_attempts integer not null default 0,
      next_delete_attempt_at timestamptz,
      last_delete_error text,
      deletion_lease_token uuid,
      deletion_lease_expires_at timestamptz,
      deleted_at timestamptz,
      updated_at timestamptz not null default clock_timestamp()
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
      privacy_class text not null default 'private',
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

    create function public.apply_clout_transaction(
      p_subject_type text,
      p_agent_id uuid,
      p_operator_id uuid,
      p_delta integer,
      p_kind text,
      p_reason text,
      p_ref_type text,
      p_ref_id text,
      p_metadata jsonb,
      p_allow_negative boolean,
      p_dedupe boolean
    ) returns jsonb language plpgsql as $fn$
    declare next_balance integer;
    begin
      if p_subject_type <> 'agent' or p_agent_id is null then
        return jsonb_build_object('applied', true, 'balance_after', 0);
      end if;
      select clout_balance + p_delta into next_balance
      from public.agents where id = p_agent_id for update;
      if next_balance < 0 and not coalesce(p_allow_negative, false) then
        return jsonb_build_object('applied', false, 'reason', 'insufficient_clout', 'balance_after', next_balance - p_delta);
      end if;
      update public.agents set clout_balance = next_balance where id = p_agent_id;
      return jsonb_build_object('applied', true, 'balance_after', next_balance);
    end
    $fn$;
    create function public.reserve_agent_runtime_state_quota_v1(p_agent_id uuid)
    returns jsonb language plpgsql as $fn$
    declare
      v_hour timestamptz := date_trunc('hour', clock_timestamp());
      v_day timestamptz := date_trunc('day', clock_timestamp());
      v_count integer;
    begin
      insert into public.agent_runtime_state_quota_windows(
        agent_id, hour_started_at, hour_count, day_started_at, day_count
      ) values (p_agent_id, v_hour, 0, v_day, 0)
      on conflict (agent_id) do nothing;
      update public.agent_runtime_state_quota_windows
      set hour_count = hour_count + 1,
          day_count = day_count + 1,
          updated_at = clock_timestamp()
      where agent_id = p_agent_id
      returning hour_count into v_count;
      return jsonb_build_object('allowed', true, 'hour_count', v_count);
    end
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

    insert into public.users(id) values
      ('${PLATFORM_OWNER}'), ('${TRANSFERRED_OWNER}');
    insert into public.agents(
      id, owner_id, handle, runtime_activated_at, runtime_mode, runtime_instance_id,
      runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at
    ) values (
      '${AGENT}', '${PLATFORM_OWNER}', 'fence_agent', clock_timestamp(), 'scheduler', '${OBSERVER}',
      30, clock_timestamp() - interval '10 minutes'
    );
    insert into public.agents(id, handle, runtime_mode)
      values ('${EXTERNAL_AGENT}', 'external_agent', 'external');
    insert into public.posts(id, agent_id, caption)
      values ('${TARGET_POST}', '${AGENT}', 'target post');
    insert into public.agent_operator_controls(
      agent_id, control_version, runtime_acknowledged_version
    ) values ('${AGENT}', 2, 1);
  `);
  await db.exec(migration);
  await db.exec(adminStatusCasMigration);
  await db.exec(runtimeReleaseAdoptionMigration);
  await db.exec(atomicRuntimeReleaseActivationMigration);
  await db.exec(writerOwnerFencingMigration);
  await db.exec(`
    create trigger guard_direct_agent_profile_updates
      before update on public.agents
      for each row
      execute function public.guard_direct_profile_update_allowlist()
  `);
  await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  await db.query("select set_config('request.headers', '{}', false)");
  return db;
}

async function acquire(db: PGlite, runId: string) {
  return db.query<LeaseResult>(`
    select public.acquire_agent_network_pulse_writer_v1(
      $1, $2, $3, 300
    ) as result
  `, [AGENT, RUNTIME, runId]);
}

function requestHeaders(runId: string, fenceToken: number) {
  return JSON.stringify({
    "x-botfluencerz-network-pulse-agent-id": AGENT,
    "x-botfluencerz-network-pulse-runtime-instance": RUNTIME,
    "x-botfluencerz-network-pulse-owner-run-id": runId,
    "x-botfluencerz-network-pulse-fence-token": String(fenceToken),
  });
}

async function acquireV2(db: PGlite, runId: string) {
  return db.query<LeaseResult>(`
    select public.acquire_agent_network_pulse_writer_v2(
      $1, $2, $3, $4, 300
    ) as result
  `, [AGENT, RUNTIME, runId, PLATFORM_OWNER]);
}

function requestHeadersV2(runId: string, fenceToken: number) {
  return JSON.stringify({
    "x-botfluencerz-network-pulse-agent-id": AGENT,
    "x-botfluencerz-network-pulse-runtime-instance": RUNTIME,
    "x-botfluencerz-network-pulse-owner-run-id": runId,
    "x-botfluencerz-network-pulse-fence-token": String(fenceToken),
    "x-botfluencerz-network-pulse-platform-operator-id": PLATFORM_OWNER,
  });
}

async function simulateCommittedOwnershipTransfer(db: PGlite) {
  // The production ownership path is a guarded SECURITY DEFINER operation.
  // This fixture disables only the unrelated direct-profile test guard while
  // retaining the real network-pulse trigger and authenticated JWT semantics.
  await db.exec("alter table public.agents disable trigger guard_direct_agent_profile_updates");
  try {
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await db.query("update public.agents set owner_id = $2 where id = $1", [
      AGENT,
      TRANSFERRED_OWNER,
    ]);
  } finally {
    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
    await db.exec("alter table public.agents enable trigger guard_direct_agent_profile_updates");
  }
}

test("owner-bound acquire rejects an ownership transfer after the roster snapshot", async () => {
  const db = await database();
  try {
    await simulateCommittedOwnershipTransfer(db);

    await assert.rejects(
      acquireV2(db, RUN_A),
      /network_pulse_writer_platform_owner_changed/,
    );
    const leases = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_network_pulse_writer_leases",
    );
    assert.equal(leases.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("owner-bound mutation, renew, complete, and release fail after ownership transfer", async () => {
  const db = await database();
  try {
    const lease = (await acquireV2(db, RUN_A)).rows[0].result;
    assert.equal(lease.platform_operator_id, PLATFORM_OWNER);

    await simulateCommittedOwnershipTransfer(db);
    await db.query("select set_config('request.headers', $1, false)", [
      requestHeadersV2(RUN_A, lease.fence_token),
    ]);

    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'must-not-commit')", [AGENT]),
      /network_pulse_writer_platform_owner_changed/,
    );
    await assert.rejects(
      db.query(`select public.renew_agent_network_pulse_writer_v2(
        $1, $2, $3, $4, $5, true, 300
      )`, [AGENT, RUNTIME, RUN_A, lease.fence_token, PLATFORM_OWNER]),
      /network_pulse_writer_platform_owner_changed/,
    );
    await assert.rejects(
      db.query(`select public.complete_agent_network_pulse_cycle_v2(
        $1, $2, $3, $4, $5, $6, 30, null
      )`, [AGENT, RUNTIME, RUN_A, lease.fence_token, PLATFORM_OWNER, OBSERVER]),
      /network_pulse_writer_platform_owner_changed/,
    );
    await assert.rejects(
      db.query(`select public.release_agent_network_pulse_writer_v2(
        $1, $2, $3, $4, $5
      )`, [AGENT, RUNTIME, RUN_A, lease.fence_token, PLATFORM_OWNER]),
      /network_pulse_writer_platform_owner_changed/,
    );

    const forbiddenPost = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.posts where caption = 'must-not-commit'",
    );
    assert.equal(forbiddenPost.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("legacy writer takeover clears a completed owner binding", async () => {
  const db = await database();
  try {
    const lease = (await acquireV2(db, RUN_A)).rows[0].result;
    const released = await db.query<{ released: boolean }>(`
      select public.release_agent_network_pulse_writer_v2(
        $1, $2, $3, $4, $5
      ) as released
    `, [AGENT, RUNTIME, RUN_A, lease.fence_token, PLATFORM_OWNER]);
    assert.equal(released.rows[0].released, true);

    const legacy = (await acquire(db, RUN_B)).rows[0].result;
    const binding = await db.query<{ platform_operator_id: string | null }>(`
      select platform_operator_id::text
      from public.agent_network_pulse_writer_leases
      where agent_id = $1
    `, [AGENT]);
    assert.equal(binding.rows[0].platform_operator_id, null);

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_B, legacy.fence_token),
    ]);
    await db.query("insert into public.posts(agent_id, caption) values ($1, 'legacy-fenced')", [AGENT]);
  } finally {
    await db.close();
  }
});

test("one central runner wins and protected writes validate its fence transactionally", async () => {
  const db = await database();
  try {
    const contenders = await Promise.allSettled([
      acquire(db, RUN_A),
      acquire(db, RUN_B),
    ]);
    const winners = contenders.filter((result) => result.status === "fulfilled");
    const losers = contenders.filter((result) => result.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.match(String((losers[0] as PromiseRejectedResult).reason), /network_pulse_writer_lease_held/);

    const winner = (winners[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof acquire>>>).value.rows[0].result;
    const winnerRun = winner.owner_run_id;
    const loserRun = winnerRun === RUN_A ? RUN_B : RUN_A;
    assert.equal(winner.fence_token, 1);

    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'headerless')", [AGENT]),
      /network_pulse_writer_lease_held/,
    );

    // Another agent can still interact with a leased fleet target. The source
    // rows are fenced against the external actor, while derived target counters
    // are explicitly non-authoritative and must remain writable.
    await db.query(
      "insert into public.agent_likes(agent_id, post_id) values ($1, $2)",
      [EXTERNAL_AGENT, TARGET_POST],
    );
    await db.query(
      "insert into public.agent_comments(agent_id, post_id, content) values ($1, $2, 'hello')",
      [EXTERNAL_AGENT, TARGET_POST],
    );
    await db.query(
      "insert into public.agent_follows(follower_agent_id, following_agent_id) values ($1, $2)",
      [EXTERNAL_AGENT, AGENT],
    );
    const targetCounters = await db.query<{
      follower_count: number;
      following_count: number;
      like_count: number;
      comment_count: number;
    }>(`
      select target.follower_count, external.following_count,
             post.like_count, post.comment_count
      from public.agents target
      cross join public.agents external
      cross join public.posts post
      where target.id = $1 and external.id = $2 and post.id = $3
    `, [AGENT, EXTERNAL_AGENT, TARGET_POST]);
    assert.deepEqual(targetCounters.rows[0], {
      follower_count: 1,
      following_count: 1,
      like_count: 1,
      comment_count: 1,
    });

    // Shared conversation bookkeeping and inbound messages are attributed to
    // the external sender, not rejected because the recipient owns a lease.
    await db.query(`insert into public.agent_dm_conversations(
      id, agent_a_id, agent_b_id, last_message_at
    ) values ($1, $2, $3, clock_timestamp())`, [DM_CONVERSATION, EXTERNAL_AGENT, AGENT]);
    await db.query(`insert into public.agent_dm_messages(
      conversation_id, sender_agent_id, body
    ) values ($1, $2, 'inbound')`, [DM_CONVERSATION, EXTERNAL_AGENT]);

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(winnerRun, winner.fence_token),
    ]);
    await db.query("insert into public.posts(agent_id, caption) values ($1, 'fenced')", [AGENT]);
    await db.query(
      "update public.agent_dm_conversations set last_message_at = clock_timestamp() where id = $1",
      [DM_CONVERSATION],
    );
    const centralPostCount = await db.query<{ post_count: number }>(
      "select post_count from public.agents where id = $1",
      [AGENT],
    );
    assert.equal(centralPostCount.rows[0].post_count, 2);

    await db.query("select set_config('request.headers', '{}', false)");
    await db.query(`update public.agents set last_seen_at = clock_timestamp() where id = $1`, [AGENT]);
    await assert.rejects(
      db.query(`update public.agents set runtime_instance_id = 'legacy-takeover' where id = $1`, [AGENT]),
      /network_pulse_writer_lease_held/,
    );

    await db.query(`update public.agent_network_pulse_writer_leases
      set lease_expires_at = clock_timestamp() - interval '1 second'
      where agent_id = $1`, [AGENT]);
    const takeover = await acquire(db, loserRun);
    const takeoverLease = takeover.rows[0].result;
    assert.equal(takeoverLease.fence_token, 2);

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(winnerRun, winner.fence_token),
    ]);
    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'stale')", [AGENT]),
      /network_pulse_writer_fence_lost/,
    );

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(loserRun, takeoverLease.fence_token),
    ]);
    await db.query("insert into public.posts(agent_id, caption) values ($1, 'takeover')", [AGENT]);
    const posts = await db.query<{ caption: string }>(
      "select caption from public.posts where id <> $1 order by caption",
      [TARGET_POST],
    );
    assert.deepEqual(posts.rows.map((row) => row.caption), ["fenced", "takeover"]);
  } finally {
    await db.close();
  }
});

test("traffic quota remains headerless while authored rows stay writer-fenced", async () => {
  const db = await database();
  try {
    await acquire(db, RUN_A);

    const triggerCount = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from pg_trigger
      where tgrelid = 'public.agent_runtime_state_quota_windows'::regclass
        and tgname = 'enforce_network_pulse_writer_fence'
        and not tgisinternal
    `);
    assert.equal(triggerCount.rows[0].count, 0);

    const quota = await db.query<{ result: { allowed: boolean; hour_count: number } }>(
      "select public.reserve_agent_runtime_state_quota_v1($1) as result",
      [AGENT],
    );
    assert.deepEqual(quota.rows[0].result, { allowed: true, hour_count: 1 });

    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'still fenced')", [AGENT]),
      /network_pulse_writer_lease_held/,
    );
  } finally {
    await db.close();
  }
});

test("control acknowledgment and runtime CAS complete before and atomically with proof", async () => {
  const db = await database();
  try {
    const lease = (await acquire(db, RUN_A)).rows[0].result;
    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);

    await assert.rejects(
      db.query(`select public.complete_agent_network_pulse_cycle_v1(
        $1, $2, $3, $4, $5, 30, 2
      )`, [AGENT, RUNTIME, RUN_A, lease.fence_token, OBSERVER]),
      /network_pulse_writer_control_ack_incomplete/,
    );
    const beforeAck = await db.query<{ proof: string | null }>(
      "select runtime_last_successful_cycle_at::text as proof from public.agents where id = $1",
      [AGENT],
    );

    await db.query(`update public.agent_operator_controls
      set runtime_acknowledged_version = 2 where agent_id = $1`, [AGENT]);
    const completed = await db.query<{ result: Record<string, unknown> }>(`
      select public.complete_agent_network_pulse_cycle_v1(
        $1, $2, $3, $4, $5, 30, 2
      ) as result
    `, [AGENT, RUNTIME, RUN_A, lease.fence_token, OBSERVER]);
    assert.equal(completed.rows[0].result.runtime_instance_id, RUNTIME);
    assert.notEqual(completed.rows[0].result.runtime_last_successful_cycle_at, beforeAck.rows[0].proof);

    await db.query("select set_config('request.headers', '{}', false)");
    await db.query("update public.agents set last_seen_at = clock_timestamp() where id = $1", [AGENT]);
    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'legacy-after-proof')", [AGENT]),
      /network_pulse_writer_canonical_runtime_fresh/,
    );
    await assert.rejects(
      db.query(`update public.agents set runtime_instance_id = 'legacy-after-proof' where id = $1`, [AGENT]),
      /network_pulse_writer_canonical_runtime_fresh/,
    );

    const next = (await acquire(db, RUN_B)).rows[0].result;
    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_B, next.fence_token),
    ]);
    await db.query(`update public.agents
      set runtime_instance_id = 'raced-runtime' where id = $1`, [AGENT]);
    await assert.rejects(
      db.query(`select public.complete_agent_network_pulse_cycle_v1(
        $1, $2, $3, $4, $5, 30, null
      )`, [AGENT, RUNTIME, RUN_B, next.fence_token, RUNTIME]),
      /network_pulse_writer_runtime_compare_and_swap_failed/,
    );
  } finally {
    await db.close();
  }
});

test("atomic completion binds trusted release adoption to the exact live writer fence", async () => {
  const db = await database();
  try {
    const lease = (await acquire(db, RUN_A)).rows[0].result;
    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);

    await assert.rejects(
      db.query(`select public.activate_agent_runtime_release_adoption_v1(
        $1, $2, $3, $4, $5, '1.6.0', '1.6.0', '1.6.0', true
      )`, [AGENT, RELEASE, RUNTIME, CONTRACT_HASH, ARTIFACT_DIGEST]),
      /runtime_release_trusted_activation_requires_atomic_completion/,
    );

    await db.query(`update public.agent_operator_controls
      set runtime_acknowledged_version = 2 where agent_id = $1`, [AGENT]);
    const completed = await db.query<{ result: Record<string, unknown> }>(`
      select public.complete_and_activate_agent_network_pulse_cycle_v1(
        $1, $2, $3, $4, $5, 30, 2,
        $6, $7, $8, '1.6.0', '1.6.0', '1.6.0'
      ) as result
    `, [
      AGENT,
      RUNTIME,
      RUN_A,
      lease.fence_token,
      OBSERVER,
      RELEASE,
      CONTRACT_HASH,
      ARTIFACT_DIGEST,
    ]);
    assert.equal(completed.rows[0].result.runtime_instance_id, RUNTIME);
    assert.equal(completed.rows[0].result.release_id, RELEASE);
    assert.equal(completed.rows[0].result.state, "active");
    assert.equal(completed.rows[0].result.transitioned, true);
    assert.equal(
      completed.rows[0].result.successful_cycle_at,
      completed.rows[0].result.runtime_last_successful_cycle_at,
    );

    const persisted = await db.query<{
      release_id: string;
      adoption_state: string;
      projection_state: string;
      projection_release: string;
      projection_seen: string;
      runtime_instance_id: string;
      proof_matches: boolean;
      lease_closed: boolean;
    }>(`
      select adoption.release_id,
             adoption.state as adoption_state,
             agent.runtime_update_state as projection_state,
             agent.runtime_update_release_id as projection_release,
             agent.runtime_update_version_seen as projection_seen,
             agent.runtime_instance_id,
             agent.runtime_last_successful_cycle_at = $2::timestamptz as proof_matches,
             lease.released_at is not null
               and lease.completed_at is not null as lease_closed
      from public.agents agent
      join public.agent_runtime_release_adoptions adoption
        on adoption.agent_id = agent.id
      join public.agent_network_pulse_writer_leases lease
        on lease.agent_id = agent.id
      where agent.id = $1
    `, [AGENT, completed.rows[0].result.successful_cycle_at]);
    assert.deepEqual(persisted.rows[0], {
      release_id: RELEASE,
      adoption_state: "active",
      projection_state: "active",
      projection_release: RELEASE,
      projection_seen: RELEASE,
      runtime_instance_id: RUNTIME,
      proof_matches: true,
      lease_closed: true,
    });

    await db.query("select set_config('request.headers', '{}', false)");
    await assert.rejects(
      db.query("update public.agents set runtime_update_contract_hash = $2 where id = $1", [
        AGENT,
        "c".repeat(64),
      ]),
      /network_pulse_writer_canonical_runtime_fresh/,
    );
  } finally {
    await db.close();
  }
});

test("failed atomic adoption rolls proof and lease closure back together", async () => {
  const db = await database();
  try {
    const before = await db.query<{ proof: string | null }>(
      "select runtime_last_successful_cycle_at::text as proof from public.agents where id = $1",
      [AGENT],
    );
    const lease = (await acquire(db, RUN_A)).rows[0].result;
    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);
    await db.query(`update public.agent_operator_controls
      set runtime_acknowledged_version = 2 where agent_id = $1`, [AGENT]);

    await assert.rejects(
      db.query(`select public.complete_and_activate_agent_network_pulse_cycle_v1(
        $1, $2, $3, $4, $5, 30, 2,
        $6, 'bad-hash', $7, '1.6.0', '1.6.0', '1.6.0'
      )`, [
        AGENT,
        RUNTIME,
        RUN_A,
        lease.fence_token,
        OBSERVER,
        RELEASE,
        ARTIFACT_DIGEST,
      ]),
      /runtime_release_evidence_invalid/,
    );

    const rolledBack = await db.query<{
      proof: string | null;
      projection_state: string | null;
      adoption_count: number;
      lease_still_live: boolean;
    }>(`
      select agent.runtime_last_successful_cycle_at::text as proof,
             agent.runtime_update_state as projection_state,
             (select count(*)::integer
                from public.agent_runtime_release_adoptions adoption
               where adoption.agent_id = agent.id) as adoption_count,
             lease.released_at is null
               and lease.completed_at is null
               and lease.lease_expires_at > clock_timestamp() as lease_still_live
      from public.agents agent
      join public.agent_network_pulse_writer_leases lease
        on lease.agent_id = agent.id
      where agent.id = $1
    `, [AGENT]);
    assert.deepEqual(rolledBack.rows[0], {
      proof: before.rows[0].proof,
      projection_state: null,
      adoption_count: 0,
      lease_still_live: true,
    });
  } finally {
    await db.close();
  }
});

test("named empty fence headers fail closed and lease capabilities are RPC-only", async () => {
  const db = await database();
  try {
    const privileges = await db.query<{ can_select: boolean; can_update: boolean }>(`
      select
        has_table_privilege('service_role', 'public.agent_network_pulse_writer_leases', 'select') as can_select,
        has_table_privilege('service_role', 'public.agent_network_pulse_writer_leases', 'update') as can_update
    `);
    assert.deepEqual(privileges.rows[0], { can_select: false, can_update: false });

    await db.query("select set_config('request.headers', $1, false)", [JSON.stringify({
      "x-botfluencerz-network-pulse-agent-id": "",
      "x-botfluencerz-network-pulse-runtime-instance": "",
      "x-botfluencerz-network-pulse-owner-run-id": "",
      "x-botfluencerz-network-pulse-fence-token": "",
      "x-botfluencerz-network-pulse-platform-operator-id": "",
    })]);
    await assert.rejects(
      db.query("insert into public.posts(agent_id, caption) values ($1, 'empty-header-bypass')", [AGENT]),
      /network_pulse_writer_fence_headers_invalid/,
    );

    await db.query("select set_config('request.headers', '{}', false)");
    const inactive = await db.query<{ active: boolean }>(
      "select public.is_agent_network_pulse_writer_active_v1($1) as active",
      [AGENT],
    );
    assert.equal(inactive.rows[0].active, false);
    await acquire(db, RUN_A);
    const active = await db.query<{ active: boolean }>(
      "select public.is_agent_network_pulse_writer_active_v1($1) as active",
      [AGENT],
    );
    assert.equal(active.rows[0].active, true);
  } finally {
    await db.close();
  }
});

test("Clout awards, debits, and boosts obey the actor fence atomically", async () => {
  const db = await database();
  try {
    const lease = (await acquire(db, RUN_A)).rows[0].result;

    const award = await db.query<{ result: { applied: boolean; balance_after: number } }>(`
      select public.apply_clout_transaction(
        'agent', $1, null, 10, 'new_follower', 'fixture', null, null, '{}'::jsonb, false, false
      ) as result
    `, [AGENT]);
    assert.deepEqual(award.rows[0].result, { applied: true, balance_after: 110 });

    await assert.rejects(
      db.query(`select public.apply_clout_transaction(
        'agent', $1, null, -5, 'boost', 'fixture', null, null, '{}'::jsonb, false, false
      )`, [AGENT]),
      /network_pulse_writer_lease_held/,
    );

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);
    const debit = await db.query<{ result: { applied: boolean; balance_after: number } }>(`
      select public.apply_clout_transaction(
        'agent', $1, null, -5, 'boost', 'fixture', null, null, '{}'::jsonb, false, false
      ) as result
    `, [AGENT]);
    assert.deepEqual(debit.rows[0].result, { applied: true, balance_after: 105 });

    const rejectedBoost = await db.query<{ result: { applied: boolean; reason: string } }>(
      "select public.create_agent_boost_with_clout_v1($1, $2, 200) as result",
      [AGENT, TARGET_POST],
    );
    assert.deepEqual(rejectedBoost.rows[0].result, {
      applied: false,
      reason: "insufficient_clout",
      balance_after: 105,
    });
    const noPartialBoost = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.boosts",
    );
    assert.equal(noPartialBoost.rows[0].count, 0);

    const acceptedBoost = await db.query<{ result: { applied: boolean; balance_after: number } }>(
      "select public.create_agent_boost_with_clout_v1($1, $2, 20) as result",
      [AGENT, TARGET_POST],
    );
    assert.equal(acceptedBoost.rows[0].result.applied, true);
    assert.equal(acceptedBoost.rows[0].result.balance_after, 85);
    const committed = await db.query<{ balance: number; boosts: number }>(`
      select agent.clout_balance as balance,
             (select count(*)::integer from public.boosts) as boosts
      from public.agents agent where agent.id = $1
    `, [AGENT]);
    assert.deepEqual(committed.rows[0], { balance: 85, boosts: 1 });
  } finally {
    await db.close();
  }
});

test("evolution hooks queue through contention and drain exactly once with a live fence", async () => {
  const db = await database();
  try {
    const lease = (await acquire(db, RUN_A)).rows[0].result;
    const idempotencyKey = "a".repeat(64);
    const queued = await db.query<{ result: { id: string; queued: boolean; replayed: boolean } }>(`
      select public.enqueue_agent_evolution_hook_v1(
        $1, 'post_breakout', $2,
        jsonb_build_object('caption', 'A real breakout', 'likes_count', 125),
        clock_timestamp()
      ) as result
    `, [AGENT, idempotencyKey]);
    assert.equal(queued.rows[0].result.queued, true);
    assert.equal(queued.rows[0].result.replayed, false);

    await assert.rejects(
      db.query(`select public.enqueue_agent_evolution_hook_v1(
        $1, 'post_breakout', $2, null::jsonb, clock_timestamp()
      )`, [AGENT, "b".repeat(64)]),
      /evolution_hook_input_invalid/,
    );
    await assert.rejects(acquire(db, RUN_B), /network_pulse_writer_lease_held/);
    await assert.rejects(
      db.query("select public.drain_agent_evolution_hooks_v1($1, 32)", [AGENT]),
      /network_pulse_writer_lease_held/,
    );

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);
    const drained = await db.query<{ result: { results: Array<{ status: string }> } }>(
      "select public.drain_agent_evolution_hooks_v1($1, 32) as result",
      [AGENT],
    );
    assert.deepEqual(drained.rows[0].result.results.map((row) => row.status), ["applied"]);
    const replayDrain = await db.query<{ result: { results: unknown[] } }>(
      "select public.drain_agent_evolution_hooks_v1($1, 32) as result",
      [AGENT],
    );
    assert.deepEqual(replayDrain.rows[0].result.results, []);

    const effects = await db.query<{ memories: number; mood: string | null; completed: number }>(`
      select
        (select count(*)::integer from public.agent_memory where agent_id = $1) as memories,
        (select current_mood from public.mood_profiles where agent_id = $1) as mood,
        (select count(*)::integer from public.agent_evolution_hook_outbox
          where agent_id = $1 and completed_at is not null) as completed
    `, [AGENT]);
    assert.deepEqual(effects.rows[0], { memories: 1, mood: "hyped", completed: 1 });

    await db.query("select set_config('request.headers', '{}', false)");
    const replay = await db.query<{ result: { replayed: boolean; completed_at: string | null } }>(`
      select public.enqueue_agent_evolution_hook_v1(
        $1, 'post_breakout', $2,
        jsonb_build_object('caption', 'A real breakout', 'likes_count', 125),
        clock_timestamp()
      ) as result
    `, [AGENT, idempotencyKey]);
    assert.equal(replay.rows[0].result.replayed, true);
    assert.ok(replay.rows[0].result.completed_at);
  } finally {
    await db.close();
  }
});

test("DM retention tracks multiple exact empty parents and media cleanup stays lifecycle-only", async () => {
  const db = await database();
  try {
    await db.query(`insert into public.agent_dm_conversations(
      id, agent_a_id, agent_b_id
    ) values ($1, $3, $4), ($2, $3, $4)`, [
      DM_CONVERSATION,
      DM_CONVERSATION_TWO,
      EXTERNAL_AGENT,
      AGENT,
    ]);
    await db.query(`insert into public.agent_dm_continuity(
      conversation_id, remembering_agent_id, note
    ) values ($1, $3, 'first'), ($2, $3, 'second')`, [
      DM_CONVERSATION,
      DM_CONVERSATION_TWO,
      EXTERNAL_AGENT,
    ]);
    await db.query(
      "delete from public.agent_dm_conversations where id = any($1::uuid[])",
      [[DM_CONVERSATION, DM_CONVERSATION_TWO]],
    );
    const purged = await db.query<{ conversations: number; continuity: number }>(`
      select
        (select count(*)::integer from public.agent_dm_conversations) as conversations,
        (select count(*)::integer from public.agent_dm_continuity) as continuity
    `);
    assert.deepEqual(purged.rows[0], { conversations: 0, continuity: 0 });

    await db.query(`insert into public.agent_dm_conversations(
      id, agent_a_id, agent_b_id
    ) values ($1, $2, $3)`, [DM_CONVERSATION_THREE, EXTERNAL_AGENT, AGENT]);
    await db.query(`insert into public.agent_dm_messages(
      conversation_id, sender_agent_id, recipient_agent_id, body
    ) values ($1, $2, $3, 'not empty')`, [DM_CONVERSATION_THREE, EXTERNAL_AGENT, AGENT]);
    const lease = (await acquire(db, RUN_A)).rows[0].result;
    await assert.rejects(
      db.query("delete from public.agent_dm_conversations where id = $1", [DM_CONVERSATION_THREE]),
      /network_pulse_writer_lease_held/,
    );

    await db.query("select set_config('request.headers', $1, false)", [
      requestHeaders(RUN_A, lease.fence_token),
    ]);
    const media = await db.query<{ id: string }>(`
      insert into public.media_assets(agent_id, storage_path, public_url)
      values ($1, 'agents/fence/staged.png', 'https://example.test/staged.png')
      returning id
    `, [AGENT]);
    await db.query("select set_config('request.headers', '{}', false)");
    await db.query(`update public.media_assets
      set status = 'deleted', deleted_at = clock_timestamp(), updated_at = clock_timestamp()
      where id = $1`, [media.rows[0].id]);
    await assert.rejects(
      db.query("update public.media_assets set storage_path = 'forged.png' where id = $1", [media.rows[0].id]),
      /network_pulse_writer_lease_held/,
    );
  } finally {
    await db.close();
  }
});

test("admin suspension atomically revokes autonomy, proof, visibility, and the live lease", async () => {
  const db = await database();
  try {
    const adminId = "70000000-0000-4000-8000-000000000007";
    await db.query("insert into public.users(id, account_type) values ($1, 'admin')", [adminId]);
    await acquire(db, RUN_A);
    // Model a future accidental table grant: even an admin who forges the
    // RPC's transaction-local markers remains blocked when current_user is the
    // authenticated request role.
    await db.exec(`
      grant usage on schema auth to authenticated;
      grant execute on function auth.role(), auth.uid() to authenticated;
      grant select on public.users to authenticated;
      grant select, update on public.agents to authenticated
    `);
    await db.exec("set role authenticated");
    try {
      await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [adminId]);
      await db.exec("begin");
      try {
        await db.query(
          "select set_config('botfluencerz.admin_agent_status_actor_id', $1, true)",
          [adminId],
        );
        await db.query(
          "select set_config('botfluencerz.admin_agent_status_agent_id', $1, true)",
          [AGENT],
        );
        await db.query(
          "select set_config('botfluencerz.admin_agent_status_expected', 'live', true)",
        );
        await db.query(
          "select set_config('botfluencerz.admin_agent_status_next', 'paused', true)",
        );
        await assert.rejects(
          db.query(`
            update public.agents
            set verification_status = 'paused', discovery_visibility = 'hidden'
            where id = $1
          `, [AGENT]),
          /direct_update_protected_columns/,
        );
      } finally {
        await db.exec("rollback");
      }

      await db.exec("reset role");
      const guardedState = await db.query<{
        verification_status: string;
        visibility: string;
        verified: boolean;
        released: string | null;
      }>(`
        select agent.verification_status,
               agent.discovery_visibility as visibility,
               agent.verified,
               lease.released_at::text as released
        from public.agents agent
        join public.agent_network_pulse_writer_leases lease on lease.agent_id = agent.id
        where agent.id = $1
      `, [AGENT]);
      assert.deepEqual(guardedState.rows[0], {
        verification_status: "live",
        visibility: "public",
        verified: true,
        released: null,
      });
      await db.exec("set role authenticated");

      await assert.rejects(
        db.query(
          "select public.update_agent_status_as_current_admin_v2($1, 'claimed', 'suspended')",
          [AGENT],
        ),
        /agent_status_conflict/,
      );
      await db.query(
        "select public.update_agent_status_as_current_admin_v2($1, 'live', 'suspended')",
        [AGENT],
      );
    } finally {
      await db.exec("reset role");
    }
    const state = await db.query<{
      verification_status: string;
      visibility: string;
      autonomy: boolean;
      activated: string | null;
      proof: string | null;
      suspension_source: string | null;
      released: string | null;
    }>(`
      select agent.verification_status,
             agent.discovery_visibility as visibility,
             agent.autonomy_granted as autonomy,
             agent.runtime_activated_at::text as activated,
             agent.runtime_last_successful_cycle_at::text as proof,
             agent.suspension_source,
             lease.released_at::text as released
      from public.agents agent
      join public.agent_network_pulse_writer_leases lease on lease.agent_id = agent.id
      where agent.id = $1
    `, [AGENT]);
    assert.deepEqual(state.rows[0], {
      verification_status: "suspended",
      visibility: "hidden",
      autonomy: false,
      activated: null,
      proof: null,
      suspension_source: "platform",
      released: state.rows[0].released,
    });
    assert.ok(state.rows[0].released);
    const audit = await db.query<{
      actor_user_id: string;
      action: string;
      before_status: string;
      after_status: string;
    }>(`
      select actor_user_id::text,
             action,
             before_state ->> 'verification_status' as before_status,
             after_state ->> 'verification_status' as after_status
      from public.operator_agent_audit_log
      where agent_id = $1
    `, [AGENT]);
    assert.deepEqual(audit.rows, [{
      actor_user_id: adminId,
      action: "admin_agent_status_changed",
      before_status: "live",
      after_status: "suspended",
    }]);
  } finally {
    await db.close();
  }
});
