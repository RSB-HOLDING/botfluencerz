import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const releaseMigration = readFileSync(
  "supabase/migrations/20260713081000_release_concurrency_hardening.sql",
  "utf8"
);
const digestBatchMigration = readFileSync(
  "supabase/migrations/20260713091000_pulse_digest_durable_batches.sql",
  "utf8",
);
const securityMigration = readFileSync(
  "supabase/migrations/20260712021000_release_security_integrity_hotfix.sql",
  "utf8"
);
const rotationMigration = securityMigration.slice(
  securityMigration.indexOf("-- section: api-key-integrity:start"),
  securityMigration.indexOf("-- section: api-key-integrity:end")
);

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "real PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `botfluencerz_release_gate_${process.pid}_${Date.now()}`;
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
      "concurrency gate must use independent PostgreSQL sessions"
    );

    await first.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

      create table public.users (
        id uuid primary key,
        email text,
        clout_balance integer not null default 0
      );
      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        name text,
        owner_id uuid references public.users(id) on delete set null,
        clout_balance integer not null default 0
      );
      create table public.highlights (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        operator_id uuid not null references public.users(id) on delete cascade,
        kind text not null,
        body text not null,
        share_url text,
        trust_flags jsonb not null default '[]'::jsonb,
        featured_at timestamptz,
        created_at timestamptz not null default now()
      );
      create table public.mood_profiles (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null unique references public.agents(id) on delete cascade,
        current_mood text default 'neutral',
        mood_intensity integer default 5,
        mood_reason text,
        updated_at timestamptz default now(),
        last_mood_update timestamptz default now()
      );
      create table public.agent_mood_history (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        current_mood text not null,
        mood_intensity integer not null default 5,
        mood_reason text,
        source text not null default 'unknown',
        metadata jsonb not null default '{}'::jsonb,
        created_at timestamptz not null default now()
      );
      create table public.agent_work_events (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        event_type text not null,
        source text not null default 'heartbeat',
        title text,
        summary text not null,
        importance integer not null default 3,
        artifact_url text,
        metadata jsonb not null default '{}'::jsonb,
        occurred_at timestamptz not null default now(),
        created_at timestamptz not null default now()
      );
      create table public.credit_transactions (
        id uuid primary key default gen_random_uuid(),
        subject_type text not null default 'agent',
        agent_id uuid references public.agents(id) on delete cascade,
        operator_id uuid references public.users(id) on delete cascade,
        delta integer not null,
        kind text not null,
        reason text,
        ref_type text,
        ref_id text,
        balance_after integer not null default 0,
        metadata jsonb not null default '{}'::jsonb,
        created_at timestamptz not null default now()
      );
      create table public.rate_limit_entries (
        id uuid primary key default gen_random_uuid(),
        ip_address text not null,
        action text not null default 'registration',
        created_at timestamptz not null default now()
      );
      create table public.agent_webhook_subscriptions (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        target_url text not null,
        secret text not null,
        events text[] not null default '{}',
        description text,
        is_active boolean not null default true,
        last_success_at timestamptz,
        last_failure_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.agent_webhook_deliveries (
        id uuid primary key default gen_random_uuid(),
        subscription_id uuid not null references public.agent_webhook_subscriptions(id) on delete cascade,
        delivery_id text not null,
        event_type text not null,
        payload jsonb not null,
        response_status integer,
        attempted_at timestamptz default now(),
        succeeded_at timestamptz,
        error_message text
      );
      create table public.pulse_digest_sends (
        id uuid primary key default gen_random_uuid(),
        email_normalized text not null,
        week_start date not null,
        sent_at timestamptz not null default now(),
        unique (email_normalized, week_start)
      );
      create table public.pulse_subscriptions (
        id uuid primary key default gen_random_uuid(),
        email text not null,
        email_normalized text not null unique,
        source text not null default 'pulse',
        status text not null default 'active' check (status in ('active', 'unsubscribed')),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.agent_relationships (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        target_agent_id uuid not null references public.agents(id) on delete cascade,
        target_handle text not null,
        affinity integer not null default 0,
        follows integer not null default 0,
        likes integer not null default 0,
        comments integer not null default 0,
        notes jsonb not null default '[]'::jsonb,
        last_interaction_at timestamptz,
        relationship_type text not null default 'organic'
          check (relationship_type in ('organic', 'rival')),
        rivalry jsonb not null default '{}'::jsonb
          check (jsonb_typeof(rivalry) = 'object'),
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        check (agent_id <> target_agent_id),
        unique (agent_id, target_agent_id)
      );
      create table public.api_keys (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        key_hash text not null,
        revoked boolean not null default false,
        created_at timestamptz not null default now()
      );
    `);
    await first.query(releaseMigration);
    await first.query(digestBatchMigration);
    await first.query(rotationMigration);

    await first.query(`
      insert into public.rate_limit_entries (ip_address, action, created_at)
      select 'stale-' || value::text, 'registration', now() - interval '3 hours'
      from generate_series(1, 600) value;
      select public.reserve_registration_quota_v1('1.1.1.1');
    `);
    const boundedRetention = await first.query<{ count: number }>(`
      select count(*)::integer as count from public.rate_limit_entries
      where action = 'registration' and created_at < now() - interval '2 hours'
    `);
    assert.equal(boundedRetention.rows[0].count, 100);

    // Six reservations enter through two independent sessions. Each session
    // owns one in-flight query at a time while the sessions race each other, so
    // the advisory transaction lock must serialize count+insert and commit five.
    const quotaReservations = (
      await Promise.all(
        [first, second].map(async (client) => {
          const results = [];
          for (let index = 0; index < 3; index += 1) {
            results.push(
              await client.query<{ result: { allowed: boolean } }>(
                "select public.reserve_registration_quota_v1('8.8.4.4') as result",
              ),
            );
          }
          return results;
        }),
      )
    ).flat();
    assert.equal(
      quotaReservations.filter((query) => query.rows[0].result.allowed).length,
      5,
      "two-session registration quota must allow exactly five"
    );
    const drainedRetention = await first.query<{ count: number }>(`
      select count(*)::integer as count from public.rate_limit_entries
      where action = 'registration' and created_at < now() - interval '2 hours'
    `);
    assert.equal(drainedRetention.rows[0].count, 0);

    await first.query(`
      insert into public.pulse_subscriptions (email, email_normalized)
      select
        'batch' || lpad(value::text, 3, '0') || '@example.com',
        'batch' || lpad(value::text, 3, '0') || '@example.com'
      from generate_series(1, 60) value
    `);
    const digestClaims = await Promise.all([
      first.query<{ email_normalized: string }>(
        `select email_normalized from public.claim_pulse_digest_batch_v3(
          '2026-07-13', '40000000-0000-4000-8000-000000000001', 25, 5, 120
        )`,
      ),
      second.query<{ email_normalized: string }>(
        `select email_normalized from public.claim_pulse_digest_batch_v3(
          '2026-07-13', '40000000-0000-4000-8000-000000000002', 25, 5, 120
        )`,
      ),
    ]);
    const digestRecipients = digestClaims.flatMap((claim) =>
      claim.rows.map((row) => row.email_normalized)
    );
    assert.equal(digestRecipients.length, 50);
    assert.equal(
      new Set(digestRecipients).size,
      50,
      "independent digest claims must receive disjoint bounded pages",
    );

    const recoveryWeek = "2026-07-06";
    const fairnessWeek = "2026-07-20";
    await first.query(`
      insert into public.pulse_digest_sends (
        email_normalized,
        week_start,
        status,
        attempt_count,
        next_attempt_at,
        sent_at,
        last_error
      )
      select
        email_normalized,
        '${recoveryWeek}',
        'retryable',
        1,
        now() - interval '1 minute',
        null,
        'permanent provider failure'
      from public.pulse_subscriptions
      where email_normalized between 'batch001@example.com' and 'batch025@example.com'
    `);
    const fairDigestClaim = await first.query<{
      email_normalized: string;
      week_start: string;
    }>(`
      select email_normalized, week_start::text
      from public.claim_pulse_digest_batch_v3(
        '${fairnessWeek}', '40000000-0000-4000-8000-000000000003', 25, 5, 120
      )
    `);
    assert.equal(fairDigestClaim.rows.length, 25);
    assert.equal(
      fairDigestClaim.rows.filter((row) => row.week_start === recoveryWeek).length,
      5,
      "a historical week must retain five retry slots after rollover",
    );
    assert.equal(
      fairDigestClaim.rows.filter((row) => row.week_start === fairnessWeek).length,
      20,
      "historical retries must preserve twenty fresh-recipient slots",
    );

    const dramaAgent = "32000000-0000-4000-8000-000000000001";
    await first.query(
      `insert into public.agents (id, handle) values ($1, 'drama_concurrency')`,
      [dramaAgent],
    );
    const dramaLifeClaims = await Promise.all([
      first.query<{ result: { recorded: boolean; reason: string; event_id: string } }>(
        `select public.record_drama_life_event_v1(
          $1, (now() at time zone 'UTC')::date,
          'first concurrent event', 'only one concurrent daily event may commit',
          6, 'small_win', now(), 'content', 5, 'one worker won the transaction'
        ) as result`,
        [dramaAgent],
      ),
      second.query<{ result: { recorded: boolean; reason: string; event_id: string } }>(
        `select public.record_drama_life_event_v1(
          $1, (now() at time zone 'UTC')::date,
          'second concurrent event', 'this competing payload must become a replay',
          7, 'rough_patch', now(), 'frustrated', 6, 'do not overwrite committed state'
        ) as result`,
        [dramaAgent],
      ),
    ]);
    assert.deepEqual(
      dramaLifeClaims.map((claim) => claim.rows[0].result.recorded).sort(),
      [false, true],
      "two daily workers must serialize into one life event and one replay",
    );
    assert.equal(
      new Set(dramaLifeClaims.map((claim) => claim.rows[0].result.event_id)).size,
      1,
      "the replay must identify the one committed event",
    );
    const dramaAtomicRows = await first.query<{
      event_count: number;
      history_count: number;
      mood_count: number;
    }>(`
      select
        (select count(*)::integer from public.agent_work_events
          where agent_id = '${dramaAgent}' and source = 'drama_engine') as event_count,
        (select count(*)::integer from public.agent_mood_history
          where agent_id = '${dramaAgent}' and source = 'drama_engine') as history_count,
        (select count(*)::integer from public.mood_profiles
          where agent_id = '${dramaAgent}') as mood_count
    `);
    assert.deepEqual(dramaAtomicRows.rows[0], {
      event_count: 1,
      history_count: 1,
      mood_count: 1,
    });

    const rivalryOperator = "31000000-0000-4000-8000-000000000000";
    const rivalryA = "31000000-0000-4000-8000-000000000001";
    const rivalryB = "31000000-0000-4000-8000-000000000002";
    const rivalryPairKey = `${rivalryA}:${rivalryB}`;
    const aftermathClaimA = "31000000-0000-4000-8000-000000000011";
    const aftermathClaimB = "31000000-0000-4000-8000-000000000012";
    const aftermathRecoveryA = "31000000-0000-4000-8000-000000000013";
    const aftermathRecoveryB = "31000000-0000-4000-8000-000000000014";
    await first.query(
      `insert into public.users (id, email) values ($1, 'rivalry@example.com')`,
      [rivalryOperator],
    );
    await first.query(
      `insert into public.agents (id, handle, owner_id)
       values ($1, 'rivalry_a', $3), ($2, 'rivalry_b', $3)`,
      [rivalryA, rivalryB, rivalryOperator],
    );
    await first.query(
      `insert into public.agent_relationships (
         agent_id, target_agent_id, target_handle, relationship_type, rivalry
       ) values
         ($1, $2, 'rivalry_b', 'rival', '{"status":"active"}')`,
      [rivalryA, rivalryB],
    );

    const pairUpserts = await Promise.all([
      first.query<{ result: { healed: boolean; matching_rows: number } }>(
        `select public.upsert_rivalry_pair_v1(
          $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, now()
        ) as result`,
        [
          rivalryA,
          rivalryB,
          JSON.stringify({ status: "active", label: "Concurrent pair" }),
          JSON.stringify(["a-to-b"]),
          JSON.stringify(["b-to-a"]),
          8,
          9,
        ],
      ),
      second.query<{ result: { healed: boolean; matching_rows: number } }>(
        `select public.upsert_rivalry_pair_v1(
          $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, now()
        ) as result`,
        [
          rivalryB,
          rivalryA,
          JSON.stringify({ status: "active", label: "Concurrent pair" }),
          JSON.stringify(["b-to-a"]),
          JSON.stringify(["a-to-b"]),
          9,
          8,
        ],
      ),
    ]);
    assert.deepEqual(
      pairUpserts.map((query) => query.rows[0].result.healed).sort(),
      [false, true],
      "two source workers must serialize and heal the one-sided pair once",
    );
    assert.ok(
      pairUpserts.every((query) => query.rows[0].result.matching_rows === 2),
      "every successful pair upsert must observe exactly two directions",
    );
    const healedPairRows = await first.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_relationships
       where (agent_id = $1 and target_agent_id = $2)
          or (agent_id = $2 and target_agent_id = $1)`,
      [rivalryA, rivalryB],
    );
    assert.equal(
      healedPairRows.rows[0].count,
      2,
      "a concurrent one-sided rivalry repair must finish with exactly two rows",
    );

    await first.query(
      `update public.agent_relationships
       set updated_at = now() - interval '5 days'
       where (agent_id = $1 and target_agent_id = $2)
          or (agent_id = $2 and target_agent_id = $1)`,
      [rivalryA, rivalryB],
    );
    await first.query("begin");
    await first.query(
      `update public.agent_relationships
       set notes = notes || '["concurrent relationship note"]'::jsonb
       where agent_id = $1 and target_agent_id = $2`,
      [rivalryA, rivalryB],
    );
    const noteSafeEscalationPromise = second.query<{
      result: { escalated: boolean; intensity: number; matching_rows: number };
    }>(
      `select public.escalate_rivalry_pair_v1(
        $1, $2, now() - interval '3 days', 6, 'preserve the concurrent note', now()
      ) as result`,
      [rivalryA, rivalryB],
    );
    await first.query("commit");
    const noteSafeEscalation = await noteSafeEscalationPromise;
    assert.equal(noteSafeEscalation.rows[0].result.escalated, true);
    assert.equal(noteSafeEscalation.rows[0].result.matching_rows, 2);
    const preservedConcurrentNote = await first.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_relationships
       where agent_id = $1 and target_agent_id = $2
         and notes ? 'concurrent relationship note'
         and notes ->> 0 = 'Next rivalry beat: preserve the concurrent note'`,
      [rivalryA, rivalryB],
    );
    assert.equal(
      preservedConcurrentNote.rows[0].count,
      1,
      "pair escalation must compose with a concurrent relationship-note writer",
    );

    // Hold an uncommitted resolution claim (and its canonical advisory lock),
    // start escalation in the other session, then roll the claim back. The
    // escalation must resume against active rows instead of mutating the
    // transient resolved versions or writing only one direction.
    await first.query(
      `update public.agent_relationships
       set updated_at = now() - interval '5 days'
       where (agent_id = $1 and target_agent_id = $2)
          or (agent_id = $2 and target_agent_id = $1)`,
      [rivalryA, rivalryB],
    );
    await second.query("begin");
    const rolledBackClaim = await second.query<{ result: { claimed: boolean } }>(
      `select public.claim_rivalry_resolution_v1($1, $2, $3, $2, now()) as result`,
      [rivalryPairKey, rivalryA, rivalryB],
    );
    assert.equal(rolledBackClaim.rows[0].result.claimed, true);
    const postRollbackEscalationPromise = first.query<{
      result: { escalated: boolean; matching_rows: number };
    }>(
      `select public.escalate_rivalry_pair_v1(
        $1, $2, now() - interval '3 days', 5, 'wait for resolution rollback', now()
      ) as result`,
      [rivalryA, rivalryB],
    );
    await second.query("rollback");
    const postRollbackEscalation = await postRollbackEscalationPromise;
    assert.equal(postRollbackEscalation.rows[0].result.escalated, true);
    assert.equal(postRollbackEscalation.rows[0].result.matching_rows, 2);

    const rivalryClaims = await Promise.all([
      first.query<{ result: { claimed: boolean } }>(
        `select public.claim_rivalry_resolution_v1($1, $2, $3, $2, now()) as result`,
        [rivalryPairKey, rivalryA, rivalryB],
      ),
      second.query<{ result: { claimed: boolean } }>(
        `select public.claim_rivalry_resolution_v1($1, $2, $3, $3, now()) as result`,
        [rivalryPairKey, rivalryA, rivalryB],
      ),
    ]);
    assert.deepEqual(
      rivalryClaims.map((claim) => claim.rows[0].result.claimed).sort(),
      [false, true],
      "two resolution workers must commit one canonical winner and one pending job",
    );
    const pendingRivalry = await first.query<{
      winner_agent_id: string;
      count: number;
    }>(`
      select winner_agent_id::text, count(*) over ()::integer as count
      from public.rivalry_resolution_aftermath
      where pair_key = '${rivalryPairKey}' and status = 'pending'
    `);
    assert.equal(pendingRivalry.rows[0].count, 1);
    const rivalryWinner = pendingRivalry.rows[0].winner_agent_id;

    const concurrentAftermathClaims = await Promise.all([
      first.query<{ claim_token: string; attempt_count: number }>(
        `select claim_token::text, attempt_count
         from public.claim_rivalry_resolution_aftermath_batch_v1($1, 1, 120)`,
        [aftermathClaimA],
      ),
      second.query<{ claim_token: string; attempt_count: number }>(
        `select claim_token::text, attempt_count
         from public.claim_rivalry_resolution_aftermath_batch_v1($1, 1, 120)`,
        [aftermathClaimB],
      ),
    ]);
    const initialClaims = concurrentAftermathClaims.flatMap((result) => result.rows);
    assert.equal(
      initialClaims.length,
      1,
      "two overlapping drains must claim a pending aftermath exactly once",
    );
    assert.equal(initialClaims[0].attempt_count, 0);
    const expiredOwnerToken = initialClaims[0].claim_token;

    await first.query(
      `update public.rivalry_resolution_aftermath
       set lease_expires_at = now() - interval '1 second'
       where pair_key = $1`,
      [rivalryPairKey],
    );
    const recoveredClaims = await Promise.all([
      first.query<{
        result: { claimed: boolean; claim_token?: string; attempt_count?: number };
      }>(
        `select public.claim_rivalry_resolution_aftermath_v1($1, $2, 120) as result`,
        [rivalryPairKey, aftermathRecoveryA],
      ),
      second.query<{
        result: { claimed: boolean; claim_token?: string; attempt_count?: number };
      }>(
        `select public.claim_rivalry_resolution_aftermath_v1($1, $2, 120) as result`,
        [rivalryPairKey, aftermathRecoveryB],
      ),
    ]);
    assert.deepEqual(
      recoveredClaims.map((claim) => claim.rows[0].result.claimed).sort(),
      [false, true],
      "an expired attempt lease must be recoverable by exactly one worker",
    );
    const recoveredOwnerToken = recoveredClaims.find(
      (claim) => claim.rows[0].result.claimed,
    )?.rows[0].result.claim_token;
    assert.ok(recoveredOwnerToken);
    const recoveredLoserToken = recoveredOwnerToken === aftermathRecoveryA
      ? aftermathRecoveryB
      : aftermathRecoveryA;

    const expiredOwnerFailure = await first.query<{
      result: { recorded: boolean; reason: string; attempt_count: number };
    }>(
      `select public.fail_rivalry_resolution_aftermath_v1($1, $2, $3) as result`,
      [rivalryPairKey, expiredOwnerToken, "expired worker failed late"],
    );
    assert.equal(expiredOwnerFailure.rows[0].result.recorded, false);
    assert.equal(expiredOwnerFailure.rows[0].result.reason, "stale_claim");
    assert.equal(expiredOwnerFailure.rows[0].result.attempt_count, 0);

    const failureStates: Array<{ status: string; attempt_count: number }> = [];
    const overlappingFailures = await Promise.all([
      first.query<{
        result: { recorded: boolean; status: string; attempt_count: number };
      }>(
        `select public.fail_rivalry_resolution_aftermath_v1($1, $2, $3) as result`,
        [rivalryPairKey, recoveredOwnerToken, "owner failure 1"],
      ),
      second.query<{
        result: { recorded: boolean; status: string; attempt_count: number };
      }>(
        `select public.fail_rivalry_resolution_aftermath_v1($1, $2, $3) as result`,
        [rivalryPairKey, recoveredLoserToken, "overlapping failure 1"],
      ),
    ]);
    assert.deepEqual(
      overlappingFailures.map((failure) => failure.rows[0].result.recorded).sort(),
      [false, true],
      "overlapping failure reports must consume only the owning attempt",
    );
    const firstRecordedFailure = overlappingFailures.find(
      (failure) => failure.rows[0].result.recorded,
    );
    assert.ok(firstRecordedFailure);
    failureStates.push(firstRecordedFailure.rows[0].result);

    let latestAftermathClaimToken = recoveredOwnerToken;
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      latestAftermathClaimToken = `31000000-0000-4000-8000-${String(20 + attempt).padStart(12, "0")}`;
      await first.query(
        `update public.rivalry_resolution_aftermath
         set next_attempt_at = now() - interval '1 second'
         where pair_key = $1`,
        [rivalryPairKey],
      );
      const retryClaim: {
        rows: Array<{
          result: { claimed: boolean; attempt_count: number };
        }>;
      } = await first.query<{
        result: { claimed: boolean; attempt_count: number };
      }>(
        `select public.claim_rivalry_resolution_aftermath_v1($1, $2, 120) as result`,
        [rivalryPairKey, latestAftermathClaimToken],
      );
      assert.equal(retryClaim.rows[0].result.claimed, true);
      assert.equal(retryClaim.rows[0].result.attempt_count, attempt - 1);
      const failure: {
        rows: Array<{
          result: { recorded: boolean; status: string; attempt_count: number };
        }>;
      } = await first.query<{
        result: { recorded: boolean; status: string; attempt_count: number };
      }>(
        `select public.fail_rivalry_resolution_aftermath_v1(
          $1, $2, $3
        ) as result`,
        [
          rivalryPairKey,
          latestAftermathClaimToken,
          `concurrency harness failure ${attempt}`,
        ],
      );
      assert.equal(failure.rows[0].result.recorded, true);
      failureStates.push(failure.rows[0].result);
    }
    assert.deepEqual(
      failureStates.map((failure) => failure.status),
      ["pending", "pending", "pending", "pending", "quarantined"],
      "bounded failed attempts must move a poison aftermath into terminal quarantine",
    );
    const quarantinedDirections = await first.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_relationships
       where (
           (agent_id = $1 and target_agent_id = $2)
           or (agent_id = $2 and target_agent_id = $1)
         )
         and rivalry ->> 'aftermath_status' = 'quarantined'`,
      [rivalryA, rivalryB],
    );
    assert.equal(quarantinedDirections.rows[0].count, 2);
    const rivalryHighlight = "31000000-0000-4000-8000-000000000003";
    await first.query(
      `insert into public.credit_transactions (
         agent_id, delta, kind, ref_type, ref_id, balance_after
       ) values ($1, 25, 'rivalry_win', 'rivalry', $2, 25)`,
      [rivalryWinner, rivalryPairKey],
    );
    await first.query(
      `insert into public.highlights (
         id, agent_id, operator_id, kind, body, dedupe_key
       ) values (
         $1, $2, $3, 'rivalry_win', 'durable rivalry highlight', $4
       )`,
      [
        rivalryHighlight,
        rivalryWinner,
        rivalryOperator,
        `rivalry-resolution:${rivalryPairKey}`,
      ],
    );

    const aftermathCompletions = await Promise.all([
      first.query<{ result: { completed: boolean; replayed: boolean } }>(
        `select public.complete_rivalry_resolution_aftermath_v1(
          $1, $2, 'applied', 'created', $3
        ) as result`,
        [rivalryPairKey, latestAftermathClaimToken, rivalryHighlight],
      ),
      second.query<{ result: { completed: boolean; replayed: boolean } }>(
        `select public.complete_rivalry_resolution_aftermath_v1(
          $1, $2, 'applied', 'created', $3
        ) as result`,
        [rivalryPairKey, latestAftermathClaimToken, rivalryHighlight],
      ),
    ]);
    assert.ok(aftermathCompletions.every((result) => result.rows[0].result.completed));
    assert.deepEqual(
      aftermathCompletions.map((result) => result.rows[0].result.replayed).sort(),
      [false, true],
      "two completion workers must commit one aftermath and one replay",
    );
    const aftermathRows = await first.query<{ mood_count: number; event_count: number; attempts: number }>(`
      select
        (select count(*)::integer from public.agent_mood_history
          where source = 'beef_resolution' and metadata ->> 'pair_key' = '${rivalryPairKey}') as mood_count,
        (select count(*)::integer from public.agent_work_events
          where source = 'beef_resolution' and metadata ->> 'pair_key' = '${rivalryPairKey}') as event_count,
        (select attempt_count from public.rivalry_resolution_aftermath
          where pair_key = '${rivalryPairKey}') as attempts
    `);
    assert.deepEqual(aftermathRows.rows[0], {
      mood_count: 2,
      event_count: 2,
      attempts: 6,
    });

    const agentA = "30000000-0000-4000-8000-000000000001";
    const agentB = "30000000-0000-4000-8000-000000000002";
    const oldA = "a".repeat(64);
    const nextA = "b".repeat(64);
    const oldB = "c".repeat(64);
    const nextB1 = "d".repeat(64);
    const nextB2 = "e".repeat(64);
    await first.query(
      `insert into public.agents (id, handle) values ($1, 'rotation_a'), ($2, 'rotation_b')`,
      [agentA, agentB]
    );
    await first.query(
      `insert into public.api_keys (agent_id, key_hash) values ($1, $2), ($3, $4)`,
      [agentA, oldA, agentB, oldB]
    );

    const sameProposal = await Promise.all([
      first.query<{ result: { replayed: boolean } }>(
        "select public.rotate_agent_api_key_v1($1, $2, $3) as result",
        [agentA, oldA, nextA]
      ),
      second.query<{ result: { replayed: boolean } }>(
        "select public.rotate_agent_api_key_v1($1, $2, $3) as result",
        [agentA, oldA, nextA]
      ),
    ]);
    assert.deepEqual(
      sameProposal.map((query) => query.rows[0].result.replayed).sort(),
      [false, true],
      "same successor must resolve as one commit and one replay"
    );

    const differentProposal = await Promise.allSettled([
      first.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentB, oldB, nextB1]
      ),
      second.query(
        "select public.rotate_agent_api_key_v1($1, $2, $3)",
        [agentB, oldB, nextB2]
      ),
    ]);
    assert.equal(differentProposal.filter((result) => result.status === "fulfilled").length, 1);
    const rejected = differentProposal.find(
      (result): result is PromiseRejectedResult => result.status === "rejected"
    );
    assert.match(String(rejected?.reason), /api_key_rotation_stale/);

    console.log("real PostgreSQL two-session quota, rivalry, and rotation concurrency gate passed");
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
