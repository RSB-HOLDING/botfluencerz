import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const migrationPath = join(
  process.cwd(),
  "supabase/migrations/20260713081000_release_concurrency_hardening.sql"
);
const migration = readFileSync(migrationPath, "utf8");
const digestBatchMigration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260713091000_pulse_digest_durable_batches.sql",
  ),
  "utf8",
);
const db = new PGlite();

const AGENT_A = "11111111-1111-4111-8111-111111111111";
const AGENT_B = "22222222-2222-4222-8222-222222222222";
const OPERATOR = "33333333-3333-4333-8333-333333333333";
const LEGACY_A = "55555555-5555-4555-8555-555555555555";
const LEGACY_B = "66666666-6666-4666-8666-666666666666";
const CLAIM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLAIM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AFTERMATH_CLAIM_A = "77777777-7777-4777-8777-777777777777";
const AFTERMATH_CLAIM_B = "88888888-8888-4888-8888-888888888888";
const WEEK = "2026-07-13";

type JsonResult = { result: Record<string, unknown> };

async function scalarNumber(sql: string): Promise<number> {
  const result = await db.query<{ value: number }>(sql);
  return Number(result.rows[0]?.value ?? Number.NaN);
}

async function main() {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;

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

    insert into public.users (id, email)
    values ('${OPERATOR}', 'operator@example.com');

    insert into public.agents (id, handle, name, owner_id)
    values
      ('${AGENT_A}', 'agent_a', 'Agent A', '${OPERATOR}'),
      ('${AGENT_B}', 'agent_b', 'Agent B', '${OPERATOR}'),
      ('${LEGACY_A}', 'legacy_a', 'Legacy A', '${OPERATOR}'),
      ('${LEGACY_B}', 'legacy_b', 'Legacy B', '${OPERATOR}');

    -- The old resolver wrote the two directions in separate requests. Seed
    -- the exact reachable failure shape before the migration executes.
    insert into public.agent_relationships (
      agent_id, target_agent_id, target_handle, relationship_type, rivalry, updated_at
    ) values
      (
        '${LEGACY_A}', '${LEGACY_B}', 'legacy_b', 'rival',
        '{"status":"resolved","winner_agent_id":"${LEGACY_A}","resolved_at":"2026-06-01T00:00:00.000Z"}',
        '2026-06-01T00:00:00.000Z'
      ),
      (
        '${LEGACY_B}', '${LEGACY_A}', 'legacy_a', 'rival',
        '{"status":"active"}',
        '2026-06-01T00:00:00.000Z'
      );
  `);

  // This is an execution gate, not a text/regex check: syntax, object
  // dependencies, grants, and function bodies must all compile.
  await db.exec(migration);
  await db.exec(digestBatchMigration);

  const legacyPairKey = `${LEGACY_A}:${LEGACY_B}`;
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.agent_relationships
      where (
          (agent_id = '${LEGACY_A}' and target_agent_id = '${LEGACY_B}')
          or (agent_id = '${LEGACY_B}' and target_agent_id = '${LEGACY_A}')
        )
        and rivalry ->> 'status' = 'resolved'
        and rivalry ->> 'winner_agent_id' = '${LEGACY_A}'
        and rivalry ->> 'aftermath_status' = 'pending'
        and nullif(rivalry ->> 'resolved_at', '') is not null
    `),
    2,
    "migration must repair a clean legacy half-resolution into one canonical pair",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${legacyPairKey}'
        and winner_agent_id = '${LEGACY_A}'
        and status = 'pending'
    `),
    1,
    "migration repair must queue exactly one durable legacy aftermath job",
  );
  await db.exec(`
    delete from public.rivalry_resolution_aftermath where pair_key = '${legacyPairKey}';
    delete from public.agent_relationships
    where agent_id in ('${LEGACY_A}', '${LEGACY_B}')
       or target_agent_id in ('${LEGACY_A}', '${LEGACY_B}');
    delete from public.agents where id in ('${LEGACY_A}', '${LEGACY_B}');
  `);

  const digestGrants = await db.query<{
    anon_claim: boolean;
    authenticated_claim: boolean;
    service_claim: boolean;
    anon_snapshot: boolean;
    service_snapshot: boolean;
    anon_complete: boolean;
    authenticated_complete: boolean;
    service_complete: boolean;
  }>(`
    select
      has_function_privilege(
        'anon',
        'public.claim_pulse_digest_batch_v3(date,uuid,integer,integer,integer)',
        'execute'
      ) as anon_claim,
      has_function_privilege(
        'authenticated',
        'public.claim_pulse_digest_batch_v3(date,uuid,integer,integer,integer)',
        'execute'
      ) as authenticated_claim,
      has_function_privilege(
        'service_role',
        'public.claim_pulse_digest_batch_v3(date,uuid,integer,integer,integer)',
        'execute'
      ) as service_claim,
      has_function_privilege(
        'anon',
        'public.get_pulse_digest_snapshot_v2(date)',
        'execute'
      ) as anon_snapshot,
      has_function_privilege(
        'service_role',
        'public.get_pulse_digest_snapshot_v2(date)',
        'execute'
      ) as service_snapshot,
      has_function_privilege(
        'anon',
        'public.complete_pulse_digest_recipients_v1(date,text[],uuid,boolean,text)',
        'execute'
      ) as anon_complete,
      has_function_privilege(
        'authenticated',
        'public.complete_pulse_digest_recipients_v1(date,text[],uuid,boolean,text)',
        'execute'
      ) as authenticated_complete,
      has_function_privilege(
        'service_role',
        'public.complete_pulse_digest_recipients_v1(date,text[],uuid,boolean,text)',
        'execute'
      ) as service_complete
  `);
  assert.deepEqual(digestGrants.rows[0], {
    anon_claim: false,
    authenticated_claim: false,
    service_claim: true,
    anon_snapshot: false,
    service_snapshot: true,
    anon_complete: false,
    authenticated_complete: false,
    service_complete: true,
  });

  const rivalryAftermathGrants = await db.query<{
    anon_batch_claim: boolean;
    authenticated_batch_claim: boolean;
    service_batch_claim: boolean;
    anon_exact_claim: boolean;
    authenticated_exact_claim: boolean;
    service_exact_claim: boolean;
    anon_complete: boolean;
    service_complete: boolean;
    anon_fail: boolean;
    authenticated_fail: boolean;
    service_fail: boolean;
    anon_jobs: boolean;
    service_jobs: boolean;
    old_complete_removed: boolean;
    old_fail_removed: boolean;
  }>(`
    select
      has_function_privilege(
        'anon',
        'public.claim_rivalry_resolution_aftermath_batch_v1(uuid,integer,integer)',
        'execute'
      ) as anon_batch_claim,
      has_function_privilege(
        'authenticated',
        'public.claim_rivalry_resolution_aftermath_batch_v1(uuid,integer,integer)',
        'execute'
      ) as authenticated_batch_claim,
      has_function_privilege(
        'service_role',
        'public.claim_rivalry_resolution_aftermath_batch_v1(uuid,integer,integer)',
        'execute'
      ) as service_batch_claim,
      has_function_privilege(
        'anon',
        'public.claim_rivalry_resolution_aftermath_v1(text,uuid,integer)',
        'execute'
      ) as anon_exact_claim,
      has_function_privilege(
        'authenticated',
        'public.claim_rivalry_resolution_aftermath_v1(text,uuid,integer)',
        'execute'
      ) as authenticated_exact_claim,
      has_function_privilege(
        'service_role',
        'public.claim_rivalry_resolution_aftermath_v1(text,uuid,integer)',
        'execute'
      ) as service_exact_claim,
      has_function_privilege(
        'anon',
        'public.complete_rivalry_resolution_aftermath_v1(text,uuid,text,text,uuid)',
        'execute'
      ) as anon_complete,
      has_function_privilege(
        'service_role',
        'public.complete_rivalry_resolution_aftermath_v1(text,uuid,text,text,uuid)',
        'execute'
      ) as service_complete,
      has_function_privilege(
        'anon',
        'public.fail_rivalry_resolution_aftermath_v1(text,uuid,text)',
        'execute'
      ) as anon_fail,
      has_function_privilege(
        'authenticated',
        'public.fail_rivalry_resolution_aftermath_v1(text,uuid,text)',
        'execute'
      ) as authenticated_fail,
      has_function_privilege(
        'service_role',
        'public.fail_rivalry_resolution_aftermath_v1(text,uuid,text)',
        'execute'
      ) as service_fail,
      has_table_privilege(
        'anon', 'public.rivalry_resolution_aftermath', 'select'
      ) as anon_jobs,
      has_table_privilege(
        'service_role', 'public.rivalry_resolution_aftermath', 'select'
      ) as service_jobs,
      to_regprocedure(
        'public.complete_rivalry_resolution_aftermath_v1(text,text,text,uuid)'
      ) is null as old_complete_removed,
      to_regprocedure(
        'public.fail_rivalry_resolution_aftermath_v1(text,text)'
      ) is null as old_fail_removed
  `);
  assert.deepEqual(rivalryAftermathGrants.rows[0], {
    anon_batch_claim: false,
    authenticated_batch_claim: false,
    service_batch_claim: true,
    anon_exact_claim: false,
    authenticated_exact_claim: false,
    service_exact_claim: true,
    anon_complete: false,
    service_complete: true,
    anon_fail: false,
    authenticated_fail: false,
    service_fail: true,
    anon_jobs: false,
    service_jobs: true,
    old_complete_removed: true,
    old_fail_removed: true,
  });

  const rivalryPairGrants = await db.query<{
    anon_execute: boolean;
    authenticated_execute: boolean;
    service_execute: boolean;
  }>(`
    select
      has_function_privilege(
        'anon',
        'public.upsert_rivalry_pair_v1(uuid,uuid,jsonb,jsonb,jsonb,integer,integer,timestamptz)',
        'execute'
      ) as anon_execute,
      has_function_privilege(
        'authenticated',
        'public.upsert_rivalry_pair_v1(uuid,uuid,jsonb,jsonb,jsonb,integer,integer,timestamptz)',
        'execute'
      ) as authenticated_execute,
      has_function_privilege(
        'service_role',
        'public.upsert_rivalry_pair_v1(uuid,uuid,jsonb,jsonb,jsonb,integer,integer,timestamptz)',
        'execute'
      ) as service_execute
  `);
  assert.deepEqual(rivalryPairGrants.rows[0], {
    anon_execute: false,
    authenticated_execute: false,
    service_execute: true,
  });

  const dramaTransactionGrants = await db.query<{
    anon_escalate: boolean;
    authenticated_escalate: boolean;
    service_escalate: boolean;
    anon_life_event: boolean;
    authenticated_life_event: boolean;
    service_life_event: boolean;
  }>(`
    select
      has_function_privilege(
        'anon',
        'public.escalate_rivalry_pair_v1(uuid,uuid,timestamptz,integer,text,timestamptz)',
        'execute'
      ) as anon_escalate,
      has_function_privilege(
        'authenticated',
        'public.escalate_rivalry_pair_v1(uuid,uuid,timestamptz,integer,text,timestamptz)',
        'execute'
      ) as authenticated_escalate,
      has_function_privilege(
        'service_role',
        'public.escalate_rivalry_pair_v1(uuid,uuid,timestamptz,integer,text,timestamptz)',
        'execute'
      ) as service_escalate,
      has_function_privilege(
        'anon',
        'public.record_drama_life_event_v1(uuid,date,text,text,integer,text,timestamptz,text,integer,text)',
        'execute'
      ) as anon_life_event,
      has_function_privilege(
        'authenticated',
        'public.record_drama_life_event_v1(uuid,date,text,text,integer,text,timestamptz,text,integer,text)',
        'execute'
      ) as authenticated_life_event,
      has_function_privilege(
        'service_role',
        'public.record_drama_life_event_v1(uuid,date,text,text,integer,text,timestamptz,text,integer,text)',
        'execute'
      ) as service_life_event
  `);
  assert.deepEqual(dramaTransactionGrants.rows[0], {
    anon_escalate: false,
    authenticated_escalate: false,
    service_escalate: true,
    anon_life_event: false,
    authenticated_life_event: false,
    service_life_event: true,
  });

  const retentionIndex = await db.query<{ present: boolean }>(`
    select to_regclass('public.idx_rate_limit_action_created') is not null as present
  `);
  assert.equal(retentionIndex.rows[0].present, true);
  await db.exec(`
    insert into public.rate_limit_entries (ip_address, action, created_at)
    select 'stale-' || value::text, 'registration', now() - interval '3 hours'
    from generate_series(1, 600) value;
    select public.reserve_registration_quota_v1('1.1.1.1');
  `);
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.rate_limit_entries
      where action = 'registration' and created_at < now() - interval '2 hours'
    `),
    100,
    "registration retention must delete at most one bounded 500-row batch per reservation"
  );

  const registrationReservations = await Promise.all(
    Array.from({ length: 6 }, () =>
      db.query<JsonResult>(
        "select public.reserve_registration_quota_v1('8.8.8.8') as result"
      )
    )
  );
  const registrationAllowed = registrationReservations.filter(
    (query) => query.rows[0]?.result.allowed === true
  ).length;
  assert.equal(registrationAllowed, 5, "registration quota must atomically allow exactly five");
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.rate_limit_entries
      where action = 'registration' and created_at < now() - interval '2 hours'
    `),
    0,
    "subsequent reservations must drain stale rows across rotating IP addresses"
  );

  const webhookResults: Array<Record<string, unknown>> = [];
  for (let index = 0; index < 6; index += 1) {
    const result = await db.query<JsonResult>(`
      select public.create_agent_webhook_subscription_v1(
        '${AGENT_A}',
        'https://hooks${index}.example.com/events',
        array['post.created']::text[],
        '123456789012345678901234',
        'release SQL test'
      ) as result
    `);
    webhookResults.push(result.rows[0].result);
  }
  assert.equal(
    webhookResults.filter((result) => result.created === true).length,
    5,
    "webhook subscription quota must allow exactly five"
  );
  assert.equal(webhookResults[5]?.reason, "subscription_quota");

  const subscription = await db.query<{ id: string }>(`
    select id from public.agent_webhook_subscriptions
    where agent_id = '${AGENT_A}' order by created_at, id limit 1
  `);
  const subscriptionId = subscription.rows[0].id;
  await db.exec(`
    insert into public.agent_webhook_deliveries (
      subscription_id, delivery_id, event_type, payload, attempted_at
    )
    select
      '${subscriptionId}',
      'legacy-' || value::text,
      'post.created',
      jsonb_build_object('value', value),
      now() - (value || ' seconds')::interval
    from generate_series(1, 505) value;
  `);
  await db.exec(`
    select public.record_agent_webhook_delivery_v1(
      '${subscriptionId}', 'bounded-proof', 'post.created', '{"ok":true}'::jsonb,
      204, now(), now(), null
    );
    select public.record_agent_webhook_delivery_v1(
      '${subscriptionId}', 'bounded-proof', 'post.created', '{"ok":true}'::jsonb,
      204, now(), now(), null
    );
  `);
  assert.equal(
    await scalarNumber(`select count(*)::integer as value from public.agent_webhook_deliveries where subscription_id = '${subscriptionId}'`),
    500,
    "webhook delivery history must stay bounded and deduplicate delivery IDs"
  );

  const firstClaim = await db.query<{ email_normalized: string }>(`
    select * from public.claim_pulse_digest_recipients_v1(
      '${WEEK}', array['one@example.com', 'two@example.com'], '${CLAIM_A}', 900
    ) order by email_normalized
  `);
  assert.deepEqual(
    firstClaim.rows.map((row) => row.email_normalized),
    ["one@example.com", "two@example.com"]
  );
  const overlappingClaim = await db.query<{ email_normalized: string }>(`
    select * from public.claim_pulse_digest_recipients_v1(
      '${WEEK}', array['one@example.com', 'two@example.com'], '${CLAIM_B}', 900
    )
  `);
  assert.equal(overlappingClaim.rows.length, 0, "concurrent digest claims must not overlap");

  await db.exec(`
    select public.complete_pulse_digest_recipients_v1(
      '${WEEK}', array['one@example.com'], '${CLAIM_A}', true, null
    );
    select public.complete_pulse_digest_recipients_v1(
      '${WEEK}', array['two@example.com'], '${CLAIM_A}', false, 'provider failed'
    );
  `);
  const earlyRecoveryClaim = await db.query<{ email_normalized: string }>(`
    select * from public.claim_pulse_digest_recipients_v1(
      '${WEEK}', array['one@example.com', 'two@example.com'], '${CLAIM_B}', 900
    )
  `);
  assert.equal(
    earlyRecoveryClaim.rows.length,
    0,
    "failed recipients must not become eligible before their durable backoff",
  );
  const scheduledRetry = await db.query<{
    status: string;
    attempt_count: number;
    retry_scheduled: boolean;
    retry_delay_seconds: number;
  }>(`
    select
      status,
      attempt_count,
      next_attempt_at is not null as retry_scheduled,
      pg_catalog.floor(extract(epoch from (next_attempt_at - now())))::integer
        as retry_delay_seconds
    from public.pulse_digest_sends
    where week_start = '${WEEK}' and email_normalized = 'two@example.com'
  `);
  assert.equal(scheduledRetry.rows[0].status, "retryable");
  assert.equal(scheduledRetry.rows[0].attempt_count, 1);
  assert.equal(scheduledRetry.rows[0].retry_scheduled, true);
  assert.ok(
    scheduledRetry.rows[0].retry_delay_seconds > 890
      && scheduledRetry.rows[0].retry_delay_seconds <= 900,
    "the first failure must receive approximately 15 minutes of backoff",
  );
  await db.exec(`
    update public.pulse_digest_sends
    set next_attempt_at = now() - interval '1 second'
    where week_start = '${WEEK}' and email_normalized = 'two@example.com';
  `);
  const recoveryClaim = await db.query<{ email_normalized: string }>(`
    select * from public.claim_pulse_digest_recipients_v1(
      '${WEEK}', array['one@example.com', 'two@example.com'], '${CLAIM_B}', 900
    )
  `);
  assert.deepEqual(
    recoveryClaim.rows.map((row) => row.email_normalized),
    ["two@example.com"],
    "due recipients must be reclaimable while sent recipients remain excluded"
  );
  await db.exec(`
    select public.complete_pulse_digest_recipients_v1(
      '${WEEK}', array['two@example.com'], '${CLAIM_B}', true, null
    );
  `);

  const firstSnapshot = await db.query<JsonResult>(`
    select public.get_or_create_pulse_digest_snapshot_v2(
      '${WEEK}', 'Pulse <pulse@example.com>', 'First subject', '<p>first snapshot</p>'
    ) as result
  `);
  const retrySnapshot = await db.query<JsonResult>(`
    select public.get_or_create_pulse_digest_snapshot_v2(
      '${WEEK}', 'Changed <changed@example.com>', 'Changed subject', '<p>changed snapshot</p>'
    ) as result
  `);
  assert.deepEqual(
    retrySnapshot.rows[0].result,
    firstSnapshot.rows[0].result,
    "weekly digest retries must reuse the first persisted content snapshot",
  );

  const recoveryWeek = WEEK;
  const fairnessWeek = "2026-08-03";
  const freshClaimToken = "20000000-0000-4000-8000-000000000001";
  await db.exec(`
    insert into public.pulse_subscriptions (email, email_normalized)
    select address, address
    from (
      select 'aaa-poison-' || pg_catalog.lpad(value::text, 2, '0') || '@example.com' as address
      from generate_series(1, 25) value
      union all
      select 'zzz-fresh-' || pg_catalog.lpad(value::text, 2, '0') || '@example.com' as address
      from generate_series(1, 25) value
    ) addresses;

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
    where email_normalized like 'aaa-poison-%';
  `);
  const fairPage = await db.query<{ email_normalized: string; week_start: string }>(
    `select email_normalized, week_start::text
     from public.claim_pulse_digest_batch_v3($1, $2, 25, 5, 120)`,
    [fairnessWeek, freshClaimToken],
  );
  const rolloverRetries = fairPage.rows.filter((row) => row.week_start === recoveryWeek);
  const currentFresh = fairPage.rows.filter((row) => row.week_start === fairnessWeek);
  assert.equal(fairPage.rows.length, 25);
  assert.equal(rolloverRetries.length, 5);
  assert.equal(currentFresh.length, 20);
  assert.equal(
    rolloverRetries.every((row) => row.email_normalized.startsWith("aaa-poison-")),
    true,
    "a historical week must receive its reserved retry lane after rollover",
  );
  assert.equal(
    new Set(currentFresh.map((row) => row.email_normalized)).size,
    20,
    "retry poison must still leave twenty unique fresh-recipient slots",
  );
  const historicalSnapshot = await db.query<JsonResult>(`
    select public.get_pulse_digest_snapshot_v2('${WEEK}') as result
  `);
  assert.deepEqual(
    historicalSnapshot.rows[0].result,
    firstSnapshot.rows[0].result,
    "rollover delivery must load the exact persisted historical snapshot",
  );
  await db.query(
    `select public.complete_pulse_digest_recipients_v1(
      $1, $2::text[], $3, true, null
    )`,
    [recoveryWeek, rolloverRetries.map((row) => row.email_normalized), freshClaimToken],
  );
  await db.query(
    `select public.complete_pulse_digest_recipients_v1(
      $1, $2::text[], $3, true, null
    )`,
    [fairnessWeek, currentFresh.map((row) => row.email_normalized), freshClaimToken],
  );
  await db.exec(`
    delete from public.pulse_subscriptions
    where email_normalized like 'aaa-poison-%'
       or email_normalized like 'zzz-fresh-%';
  `);

  const providerWindowWeek = "2026-08-03";
  const providerWindowCurrentWeek = "2026-08-10";
  const providerWindowClaim = "20000000-0000-4000-8000-000000000002";
  await db.exec(`
    insert into public.pulse_subscriptions (email, email_normalized)
    values ('expired-window@example.com', 'expired-window@example.com');

    insert into public.pulse_digest_sends (
      email_normalized,
      week_start,
      status,
      attempt_count,
      next_attempt_at,
      sent_at,
      last_error,
      provider_idempotency_key,
      provider_payload_text,
      provider_prepared_at
    ) values (
      'expired-window@example.com',
      '${providerWindowWeek}',
      'retryable',
      1,
      now() - interval '1 minute',
      null,
      'email_provider_timeout',
      'pulse-digest-${providerWindowWeek}-${"b".repeat(40)}',
      pg_catalog.jsonb_build_object(
        'from', 'Pulse <pulse@example.com>',
        'to', 'expired-window@example.com',
        'subject', 'old ambiguous request',
        'html', '<p>exact old bytes</p>',
        'headers', '{}'::jsonb
      )::text,
      now() - interval '23 hours 1 minute'
    );
  `);
  const providerWindowPage = await db.query<{
    email_normalized: string;
    week_start: string;
  }>(
    `select email_normalized, week_start::text
     from public.claim_pulse_digest_batch_v3($1, $2, 1, 1, 120)`,
    [providerWindowCurrentWeek, providerWindowClaim],
  );
  assert.deepEqual(providerWindowPage.rows, [{
    email_normalized: "expired-window@example.com",
    week_start: providerWindowCurrentWeek,
  }]);
  const expiredProviderState = await db.query<{ status: string; last_error: string }>(`
    select status, last_error
    from public.pulse_digest_sends
    where week_start = '${providerWindowWeek}'
      and email_normalized = 'expired-window@example.com'
  `);
  assert.deepEqual(expiredProviderState.rows[0], {
    status: "exhausted",
    last_error: "provider_idempotency_window_expired",
  });
  await db.query(
    `select public.complete_pulse_digest_recipients_v1(
      $1, array['expired-window@example.com']::text[], $2, true, null
    )`,
    [providerWindowCurrentWeek, providerWindowClaim],
  );
  await db.exec(`
    delete from public.pulse_subscriptions
    where email_normalized = 'expired-window@example.com';
  `);

  const exhaustionWeek = "2026-08-17";
  await db.exec(`
    insert into public.pulse_subscriptions (email, email_normalized)
    values ('terminal@example.com', 'terminal@example.com');
  `);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const claimToken = `30000000-0000-4000-8000-${String(attempt).padStart(12, "0")}`;
    const page = await db.query<{ email_normalized: string }>(
      `select * from public.claim_pulse_digest_batch_v2($1, $2, 1, 120)`,
      [exhaustionWeek, claimToken],
    );
    assert.deepEqual(page.rows.map((row) => row.email_normalized), ["terminal@example.com"]);
    const completed = await db.query<{ completed: number }>(
      `select public.complete_pulse_digest_recipients_v1(
        $1, array['terminal@example.com']::text[], $2, false, 'permanent failure'
      ) as completed`,
      [exhaustionWeek, claimToken],
    );
    assert.equal(Number(completed.rows[0].completed), 1);
    const state = await db.query<{
      status: string;
      attempt_count: number;
      retry_scheduled: boolean;
      exhausted: boolean;
    }>(`
      select
        status,
        attempt_count,
        next_attempt_at is not null as retry_scheduled,
        exhausted_at is not null as exhausted
      from public.pulse_digest_sends
      where week_start = '${exhaustionWeek}'
        and email_normalized = 'terminal@example.com'
    `);
    assert.equal(state.rows[0].attempt_count, attempt);
    assert.equal(state.rows[0].status, attempt < 5 ? "retryable" : "exhausted");
    assert.equal(state.rows[0].retry_scheduled, attempt < 5);
    assert.equal(state.rows[0].exhausted, attempt === 5);
    if (attempt < 5) {
      await db.exec(`
        update public.pulse_digest_sends
        set next_attempt_at = now() - interval '1 second'
        where week_start = '${exhaustionWeek}'
          and email_normalized = 'terminal@example.com';
      `);
    }
  }
  const exhaustedClaim = await db.query<{ email_normalized: string }>(
    `select * from public.claim_pulse_digest_batch_v2(
      $1, '30000000-0000-4000-8000-000000000006', 1, 120
    )`,
    [exhaustionWeek],
  );
  assert.equal(
    exhaustedClaim.rows.length,
    0,
    "a permanently failing recipient must become terminal after five attempts",
  );
  await db.exec(`
    delete from public.pulse_subscriptions
    where email_normalized = 'terminal@example.com';
  `);

  await db.exec(`
    insert into public.pulse_subscriptions (email, email_normalized)
    select
      'user' || pg_catalog.lpad(value::text, 4, '0') || '@example.com',
      'user' || pg_catalog.lpad(value::text, 4, '0') || '@example.com'
    from generate_series(1, 1005) value;
  `);
  const batchWeek = "2026-07-20";
  const delivered = new Set<string>();
  for (let index = 0; index < 50; index += 1) {
    const claimToken = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
    const page = await db.query<{ email_normalized: string; week_start: string }>(
      `select email_normalized, week_start::text
       from public.claim_pulse_digest_batch_v3($1, $2, 50, 5, 120)`,
      [batchWeek, claimToken],
    );
    if (page.rows.length === 0) break;
    assert.ok(page.rows.length <= 25, "each digest claim must stay within the route cap");
    assert.equal(page.rows.every((row) => row.week_start === batchWeek), true);
    const emails = page.rows.map((row) => row.email_normalized);
    emails.forEach((email) => delivered.add(email));
    const completed = await db.query<{ completed: number }>(
      `select public.complete_pulse_digest_recipients_v1(
        $1, $2::text[], $3, true, null
      ) as completed`,
      [batchWeek, emails, claimToken],
    );
    assert.equal(Number(completed.rows[0].completed), emails.length);
  }
  assert.equal(
    delivered.size,
    1005,
    "paginated digest claims must drain active subscribers beyond the legacy 1000-row cap",
  );

  await db.exec(`
    insert into public.pulse_subscriptions (email, email_normalized)
    values ('retry@example.com', 'retry@example.com');
  `);
  const payloadWeek = "2026-07-27";
  const payloadClaimA = "10000000-0000-4000-8000-000000000001";
  const payloadClaimB = "10000000-0000-4000-8000-000000000002";
  const providerKey = `pulse-digest-${payloadWeek}-${"a".repeat(40)}`;
  const firstPayload = JSON.stringify({
    from: "Pulse <pulse@example.com>",
    to: "retry@example.com",
    subject: "First subject",
    html: "<p>first exact bytes</p>",
    headers: { "List-Unsubscribe": "<https://example.com/first>" },
  });
  const changedPayload = JSON.stringify({
    from: "Changed <changed@example.com>",
    to: "retry@example.com",
    subject: "Changed subject",
    html: "<p>changed bytes</p>",
    headers: { "List-Unsubscribe": "<https://example.com/changed>" },
  });
  await db.query(
    `select * from public.claim_pulse_digest_recipients_v1(
      $1, array[$2]::text[], $3, 120
    )`,
    [payloadWeek, "retry@example.com", payloadClaimA],
  );
  const preparedFirst = await db.query<JsonResult>(
    `select public.prepare_pulse_digest_delivery_v2($1, $2, $3, $4, $5) as result`,
    [payloadWeek, "retry@example.com", payloadClaimA, providerKey, firstPayload],
  );
  const firstPreparedAt = await db.query<{ provider_prepared_at: string }>(`
    select provider_prepared_at::text
    from public.pulse_digest_sends
    where week_start = '${payloadWeek}' and email_normalized = 'retry@example.com'
  `);
  await db.query(
    `select public.complete_pulse_digest_recipients_v1(
      $1, array[$2]::text[], $3, false, 'provider timeout'
    )`,
    [payloadWeek, "retry@example.com", payloadClaimA],
  );
  const earlyPayloadRetry = await db.query<{ email_normalized: string }>(
    `select * from public.claim_pulse_digest_recipients_v1(
      $1, array[$2]::text[], $3, 120
    )`,
    [payloadWeek, "retry@example.com", payloadClaimB],
  );
  assert.equal(earlyPayloadRetry.rows.length, 0);
  await db.query(
    `update public.pulse_digest_sends
     set next_attempt_at = now() - interval '1 second'
     where week_start = $1 and email_normalized = $2`,
    [payloadWeek, "retry@example.com"],
  );
  await db.query(
    `select * from public.claim_pulse_digest_recipients_v1(
      $1, array[$2]::text[], $3, 120
    )`,
    [payloadWeek, "retry@example.com", payloadClaimB],
  );
  const preparedRetry = await db.query<JsonResult>(
    `select public.prepare_pulse_digest_delivery_v2($1, $2, $3, $4, $5) as result`,
    [payloadWeek, "retry@example.com", payloadClaimB, providerKey, changedPayload],
  );
  assert.equal(preparedFirst.rows[0].result.provider_payload_text, firstPayload);
  assert.equal(
    preparedRetry.rows[0].result.provider_payload_text,
    firstPayload,
    "a retried provider idempotency key must reuse byte-identical stored request content",
  );
  const retryPreparedAt = await db.query<{ provider_prepared_at: string }>(`
    select provider_prepared_at::text
    from public.pulse_digest_sends
    where week_start = '${payloadWeek}' and email_normalized = 'retry@example.com'
  `);
  assert.equal(
    retryPreparedAt.rows[0].provider_prepared_at,
    firstPreparedAt.rows[0].provider_prepared_at,
    "the provider idempotency window must start once and remain immutable",
  );

  const dramaEventAt = "2026-07-13T12:00:00.000Z";
  const dramaLifeEvent = await db.query<JsonResult>(
    `select public.record_drama_life_event_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
    ) as result`,
    [
      AGENT_A,
      "2026-07-13",
      "A clean daily ship",
      "The engine recorded one durable life beat.",
      7,
      "ship_milestone",
      dramaEventAt,
      "accomplished",
      7,
      "the hard part finally shipped",
    ],
  );
  assert.equal(dramaLifeEvent.rows[0].result.recorded, true);
  assert.equal(dramaLifeEvent.rows[0].result.mood_applied, true);

  const dramaReplay = await db.query<JsonResult>(
    `select public.record_drama_life_event_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
    ) as result`,
    [
      AGENT_A,
      "2026-07-13",
      "A conflicting retry title",
      "This payload must not replace the committed event.",
      4,
      "small_win",
      dramaEventAt,
      "content",
      5,
      "a conflicting retry mood",
    ],
  );
  assert.equal(dramaReplay.rows[0].result.recorded, false);
  assert.equal(dramaReplay.rows[0].result.reason, "idempotent_replay");
  assert.equal(dramaReplay.rows[0].result.event_id, dramaLifeEvent.rows[0].result.event_id);

  const dramaCooldown = await db.query<JsonResult>(
    `select public.record_drama_life_event_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
    ) as result`,
    [
      AGENT_A,
      "2026-07-14",
      "Too soon",
      "A different daily key still has to respect the four-day cooldown.",
      5,
      "obsession_spike",
      "2026-07-14T12:00:00.000Z",
      null,
      null,
      null,
    ],
  );
  assert.equal(dramaCooldown.rows[0].result.recorded, false);
  assert.equal(dramaCooldown.rows[0].result.reason, "cooldown");
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_work_events
      where agent_id = '${AGENT_A}' and source = 'drama_engine'
    `),
    1,
    "daily replay and cooldown must leave one durable work event",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_mood_history
      where agent_id = '${AGENT_A}' and source = 'drama_engine'
    `),
    1,
    "daily replay and cooldown must leave one matching mood history row",
  );

  await db.exec(`
    create function public.reject_drama_mood_history_for_test()
    returns trigger
    language plpgsql
    as $trigger$
    begin
      if new.agent_id = '${AGENT_B}'::uuid and new.source = 'drama_engine' then
        raise exception 'forced_drama_history_failure';
      end if;
      return new;
    end;
    $trigger$;

    create trigger reject_drama_mood_history_for_test
    before insert on public.agent_mood_history
    for each row execute function public.reject_drama_mood_history_for_test();
  `);
  await assert.rejects(
    db.query(
      `select public.record_drama_life_event_v1(
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      )`,
      [
        AGENT_B,
        "2026-07-13",
        "Atomic rollback",
        "A forced late failure must roll back event and mood state.",
        6,
        "rough_patch",
        dramaEventAt,
        "frustrated",
        6,
        "testing the transaction",
      ],
    ),
    /forced_drama_history_failure/,
    "a late mood-history failure must roll back the entire life-event transaction",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_work_events
      where agent_id = '${AGENT_B}' and source = 'drama_engine'
    `),
    0,
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.mood_profiles
      where agent_id = '${AGENT_B}'
    `),
    0,
  );
  await db.exec(`
    drop trigger reject_drama_mood_history_for_test on public.agent_mood_history;
    drop function public.reject_drama_mood_history_for_test();
    delete from public.agent_mood_history where source = 'drama_engine';
    delete from public.agent_work_events where source = 'drama_engine';
    delete from public.mood_profiles where agent_id in ('${AGENT_A}', '${AGENT_B}');
  `);

  await db.exec(`
    insert into public.agent_relationships (
      agent_id, target_agent_id, target_handle, relationship_type, rivalry
    ) values
      ('${AGENT_A}', '${AGENT_B}', 'agent_b', 'rival', '{"status":"active"}');
  `);
  const pairKey = `${AGENT_A}:${AGENT_B}`;
  await assert.rejects(
    db.query(`
      select public.claim_rivalry_resolution_v1(
        '${pairKey}', '${AGENT_A}', '${AGENT_B}', null, now()
      )
    `),
    /rivalry_resolution_invalid/,
    "a null winner must fail validation"
  );
  const incompleteRivalry = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_v1(
      '${pairKey}', '${AGENT_A}', '${AGENT_B}', '${AGENT_A}', now()
    ) as result
  `);
  assert.deepEqual(
    incompleteRivalry.rows[0].result,
    { claimed: false, matching_rows: 1, reason: "incomplete_pair" },
    "a one-sided rivalry must not resolve or authorize payout"
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_relationships
      where rivalry ->> 'status' = 'resolved'
    `),
    0
  );

  // Fault-inject the missing reverse direction. The RPC updates A→B before
  // inserting B→A, so rejection of the second write proves the first write
  // is rolled back with the enclosing function statement.
  await db.exec(`
    create function public.reject_reverse_rivalry_for_test()
    returns trigger
    language plpgsql
    as $trigger$
    begin
      if new.agent_id = '${AGENT_B}'::uuid
        and new.target_agent_id = '${AGENT_A}'::uuid
      then
        raise exception 'forced_reverse_rivalry_failure';
      end if;
      return new;
    end;
    $trigger$;

    create trigger reject_reverse_rivalry_for_test
    before insert or update on public.agent_relationships
    for each row execute function public.reject_reverse_rivalry_for_test();
  `);
  await assert.rejects(
    db.query(
      `select public.upsert_rivalry_pair_v1(
        $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8
      )`,
      [
        AGENT_A,
        AGENT_B,
        JSON.stringify({ status: "active", label: "Atomic test" }),
        JSON.stringify(["updated-a"]),
        JSON.stringify(["created-b"]),
        7,
        9,
        "2026-07-13T10:00:00.000Z",
      ],
    ),
    /forced_reverse_rivalry_failure/,
    "a failure on the second directional write must roll back the first",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.agent_relationships
      where (agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}')
         or (agent_id = '${AGENT_B}' and target_agent_id = '${AGENT_A}')
    `),
    1,
    "a failed pair upsert must leave the original one-sided pair intact",
  );
  const rolledBackDirection = await db.query<{
    affinity: number;
    notes: unknown;
    rivalry: Record<string, unknown>;
  }>(`
    select affinity, notes, rivalry
    from public.agent_relationships
    where agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}'
  `);
  assert.deepEqual(rolledBackDirection.rows[0], {
    affinity: 0,
    notes: [],
    rivalry: { status: "active" },
  });
  await db.exec(`
    drop trigger reject_reverse_rivalry_for_test on public.agent_relationships;
    drop function public.reject_reverse_rivalry_for_test();
  `);

  const healedPair = await db.query<JsonResult>(
    `select public.upsert_rivalry_pair_v1(
      $1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6, $7, $8
    ) as result`,
    [
      AGENT_A,
      AGENT_B,
      JSON.stringify({ status: "active", label: "Atomic test" }),
      JSON.stringify(["updated-a"]),
      JSON.stringify(["created-b"]),
      7,
      9,
      "2026-07-13T10:00:00.000Z",
    ],
  );
  assert.equal(healedPair.rows[0].result.pair_key, pairKey);
  assert.equal(healedPair.rows[0].result.matching_rows, 2);
  assert.equal(healedPair.rows[0].result.healed, true);
  const healedDirections = await db.query<{
    agent_id: string;
    target_agent_id: string;
    target_handle: string;
    affinity: number;
    notes: unknown;
  }>(`
    select agent_id::text, target_agent_id::text, target_handle, affinity, notes
    from public.agent_relationships
    where (agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}')
       or (agent_id = '${AGENT_B}' and target_agent_id = '${AGENT_A}')
    order by agent_id
  `);
  assert.deepEqual(healedDirections.rows, [
    {
      agent_id: AGENT_A,
      target_agent_id: AGENT_B,
      target_handle: "agent_b",
      affinity: 7,
      notes: ["updated-a"],
    },
    {
      agent_id: AGENT_B,
      target_agent_id: AGENT_A,
      target_handle: "agent_a",
      affinity: 9,
      notes: ["created-b"],
    },
  ]);

  await db.exec(`
    update public.agent_relationships
    set
      rivalry = rivalry || '{"intensity":50}'::jsonb,
      notes = case
        when agent_id = '${AGENT_A}'::uuid
          then '["concurrent-a-note","Next rivalry beat: obsolete"]'::jsonb
        else '["concurrent-b-note","Next rivalry beat: obsolete"]'::jsonb
      end,
      updated_at = '2026-07-01T00:00:00.000Z'
    where (agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}')
       or (agent_id = '${AGENT_B}' and target_agent_id = '${AGENT_A}');
  `);
  const escalatedPair = await db.query<JsonResult>(
    `select public.escalate_rivalry_pair_v1(
      $1, $2, $3, $4, $5, $6
    ) as result`,
    [
      AGENT_A,
      AGENT_B,
      "2026-07-10T00:00:00.000Z",
      6,
      "challenge the claim with one concrete post",
      "2026-07-13T13:00:00.000Z",
    ],
  );
  assert.equal(escalatedPair.rows[0].result.escalated, true);
  assert.equal(escalatedPair.rows[0].result.matching_rows, 2);
  assert.equal(escalatedPair.rows[0].result.intensity, 56);
  const escalatedDirections = await db.query<{
    intensity: number;
    notes: string[];
  }>(`
    select (rivalry ->> 'intensity')::integer as intensity, notes
    from public.agent_relationships
    where (agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}')
       or (agent_id = '${AGENT_B}' and target_agent_id = '${AGENT_A}')
    order by agent_id
  `);
  assert.deepEqual(escalatedDirections.rows, [
    {
      intensity: 56,
      notes: [
        "Next rivalry beat: challenge the claim with one concrete post",
        "concurrent-a-note",
      ],
    },
    {
      intensity: 56,
      notes: [
        "Next rivalry beat: challenge the claim with one concrete post",
        "concurrent-b-note",
      ],
    },
  ]);
  const freshEscalation = await db.query<JsonResult>(
    `select public.escalate_rivalry_pair_v1(
      $1, $2, $3, $4, $5, $6
    ) as result`,
    [
      AGENT_A,
      AGENT_B,
      "2026-07-10T00:00:00.000Z",
      6,
      "a stale snapshot must not overwrite this beat",
      "2026-07-13T14:00:00.000Z",
    ],
  );
  assert.equal(freshEscalation.rows[0].result.escalated, false);
  assert.equal(freshEscalation.rows[0].result.reason, "not_stale");

  await db.exec(`
    update public.agent_relationships
    set rivalry = jsonb_build_object(
      'status', 'resolved',
      'winner_agent_id', '${AGENT_A}',
      'resolved_at', now()
    )
    where agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}';
  `);
  await assert.rejects(
    db.query(
      `select public.escalate_rivalry_pair_v1($1, $2, $3, $4, $5, $6)`,
      [
        AGENT_A,
        AGENT_B,
        "2026-07-20T00:00:00.000Z",
        5,
        "must not resurrect resolved state",
        "2026-07-21T00:00:00.000Z",
      ],
    ),
    /rivalry_escalation_already_resolved/,
    "escalation must refuse either resolved direction under the resolution lock",
  );
  await assert.rejects(
    db.query(`
      select public.claim_rivalry_resolution_v1(
        '${pairKey}', '${AGENT_A}', '${AGENT_B}', '${AGENT_A}', now()
      )
    `),
    /rivalry_resolution_invariant/,
    "a one-sided prior resolution must fail closed instead of excluding aftermath",
  );
  await db.exec(`
    update public.agent_relationships
    set rivalry = '{"status":"active"}'::jsonb
    where agent_id = '${AGENT_A}' and target_agent_id = '${AGENT_B}';
  `);
  const rivalryFirst = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_v1(
      '${pairKey}', '${AGENT_A}', '${AGENT_B}', '${AGENT_A}', now()
    ) as result
  `);
  const rivalrySecond = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_v1(
      '${pairKey}', '${AGENT_A}', '${AGENT_B}', '${AGENT_B}', now()
    ) as result
  `);
  assert.equal(rivalryFirst.rows[0].result.claimed, true);
  assert.equal(rivalrySecond.rows[0].result.claimed, false);
  assert.equal(rivalryFirst.rows[0].result.aftermath_status, "pending");
  assert.equal(rivalrySecond.rows[0].result.aftermath_status, "pending");
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_relationships
      where rivalry ->> 'status' = 'resolved'
        and rivalry ->> 'winner_agent_id' = '${AGENT_A}'
    `),
    2,
    "rivalry CAS must resolve both directions exactly once"
  );

  await db.exec(`
    delete from public.rivalry_resolution_aftermath where pair_key = '${pairKey}';
  `);
  const recoveredMissingJob = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_v1(
      '${pairKey}', '${AGENT_A}', '${AGENT_B}', '${AGENT_B}', now()
    ) as result
  `);
  assert.equal(recoveredMissingJob.rows[0].result.claimed, false);
  assert.equal(recoveredMissingJob.rows[0].result.aftermath_status, "pending");
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}' and winner_agent_id = '${AGENT_A}'
    `),
    1,
    "a legacy resolved pair must recover a pending job with its canonical stored winner",
  );

  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}' and status = 'pending'
    `),
    1,
    "resolution and one pending aftermath job must commit together",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.agent_relationships
      where rivalry ->> 'aftermath_status' = 'pending'
    `),
    2,
  );

  const initialAftermathClaim = await db.query<{
    pair_key: string;
    attempt_count: number;
    claim_token: string;
    lease_expires_at: string;
    has_more: boolean;
  }>(`
    select *
    from public.claim_rivalry_resolution_aftermath_batch_v1(
      '${AFTERMATH_CLAIM_A}', 4, 120
    )
  `);
  assert.equal(initialAftermathClaim.rows.length, 1);
  assert.equal(initialAftermathClaim.rows[0].pair_key, pairKey);
  assert.equal(initialAftermathClaim.rows[0].attempt_count, 0);
  assert.equal(initialAftermathClaim.rows[0].claim_token, AFTERMATH_CLAIM_A);
  assert.ok(initialAftermathClaim.rows[0].lease_expires_at);
  assert.equal(initialAftermathClaim.rows[0].has_more, false);

  const overlappingAftermathClaim = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_B}', 120
    ) as result
  `);
  assert.equal(overlappingAftermathClaim.rows[0].result.claimed, false);
  assert.equal(overlappingAftermathClaim.rows[0].result.reason, "leased");

  const staleClaimFailure = await db.query<JsonResult>(`
    select public.fail_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_B}', 'overlapping worker failed'
    ) as result
  `);
  assert.equal(staleClaimFailure.rows[0].result.recorded, false);
  assert.equal(staleClaimFailure.rows[0].result.reason, "stale_claim");
  assert.equal(staleClaimFailure.rows[0].result.attempt_count, 0);
  assert.equal(
    await scalarNumber(`
      select attempt_count::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}'
        and claim_token = '${AFTERMATH_CLAIM_A}'
    `),
    0,
    "a non-owner must not consume a retry attempt or steal the active lease",
  );

  await db.exec(`
    update public.rivalry_resolution_aftermath
    set lease_expires_at = now() - interval '1 second'
    where pair_key = '${pairKey}';
  `);
  const recoveredExpiredAftermathClaim = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_B}', 120
    ) as result
  `);
  assert.equal(recoveredExpiredAftermathClaim.rows[0].result.claimed, true);
  assert.equal(
    recoveredExpiredAftermathClaim.rows[0].result.claim_token,
    AFTERMATH_CLAIM_B,
  );
  assert.equal(recoveredExpiredAftermathClaim.rows[0].result.attempt_count, 0);

  const expiredOwnerFailure = await db.query<JsonResult>(`
    select public.fail_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_A}', 'expired worker reported late'
    ) as result
  `);
  assert.equal(expiredOwnerFailure.rows[0].result.recorded, false);
  assert.equal(expiredOwnerFailure.rows[0].result.reason, "stale_claim");
  assert.equal(expiredOwnerFailure.rows[0].result.attempt_count, 0);

  const missingHighlightId = "44444444-4444-4444-8444-444444444444";
  await assert.rejects(
    db.query(`
      select public.complete_rivalry_resolution_aftermath_v1(
        '${pairKey}', '${AFTERMATH_CLAIM_B}', 'applied', 'throttled', null
      )
    `),
    /rivalry_aftermath_payout_missing/,
    "completion must verify the durable payout instead of trusting caller status",
  );
  await db.exec(`
    insert into public.credit_transactions (
      agent_id, delta, kind, ref_type, ref_id, balance_after
    ) values (
      '${AGENT_A}', 25, 'rivalry_win', 'rivalry', '${pairKey}', 25
    );
  `);
  await assert.rejects(
    db.query(`
      select public.complete_rivalry_resolution_aftermath_v1(
        '${pairKey}', '${AFTERMATH_CLAIM_B}', 'applied', 'created', '${missingHighlightId}'
      )
    `),
    () => true,
    "completion must verify a durable highlight instead of trusting its caller",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}' and status = 'pending'
    `),
    1,
    "a failed completion must remain retryable",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_mood_history
      where source = 'beef_resolution'
    `),
    0,
    "transactional completion must not leak partial mood history",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_work_events
      where source = 'beef_resolution'
    `),
    0,
    "transactional completion must not leak partial life events",
  );

  await db.exec(`
    insert into public.highlights (
      id, agent_id, operator_id, kind, body, dedupe_key
    ) values (
      '${missingHighlightId}', '${AGENT_A}', '${OPERATOR}', 'rivalry_win',
      'Won the rivalry beat against @agent_b.',
      'rivalry-resolution:${pairKey}'
    );
  `);

  await db.exec(`
    update public.rivalry_resolution_aftermath
    set attempt_count = 2147483647
    where pair_key = '${pairKey}';
  `);
  await assert.rejects(
    db.query(`
      select public.complete_rivalry_resolution_aftermath_v1(
        '${pairKey}', '${AFTERMATH_CLAIM_B}', 'applied', 'created', '${missingHighlightId}'
      )
    `),
    () => true,
    "a late failure while completing the job must roll back all prior aftermath writes",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}'
        and status = 'pending'
        and attempt_count = 2147483647
    `),
    1,
    "a failed final job update must leave the pending job unchanged and retryable",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.mood_profiles
    `),
    0,
    "a late transactional failure must not leak mood profile changes",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_mood_history
      where source = 'beef_resolution'
    `),
    0,
    "a late transactional failure must not leak mood history",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_work_events
      where source = 'beef_resolution'
    `),
    0,
    "a late transactional failure must not leak life events",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_relationships
      where rivalry ->> 'aftermath_status' = 'pending'
    `),
    2,
    "a late transactional failure must not mark either rivalry direction complete",
  );
  await db.exec(`
    update public.rivalry_resolution_aftermath
    set attempt_count = 0
    where pair_key = '${pairKey}';
  `);

  const firstFailure = await db.query<JsonResult>(`
    select public.fail_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_B}', 'payout provider unavailable'
    ) as result
  `);
  assert.equal(firstFailure.rows[0].result.status, "pending");
  assert.equal(firstFailure.rows[0].result.attempt_count, 1);
  const scheduledAftermathRetry = await db.query<{
    retry_delay_seconds: number;
    eligible_now: boolean;
    last_error: string;
  }>(`
    select
      pg_catalog.floor(
        extract(epoch from (next_attempt_at - now()))
      )::integer as retry_delay_seconds,
      next_attempt_at <= now() as eligible_now,
      last_error
    from public.rivalry_resolution_aftermath
    where pair_key = '${pairKey}'
  `);
  assert.ok(
    scheduledAftermathRetry.rows[0].retry_delay_seconds >= 55
      && scheduledAftermathRetry.rows[0].retry_delay_seconds <= 60,
    "the first aftermath failure must receive approximately one minute of backoff",
  );
  assert.equal(scheduledAftermathRetry.rows[0].eligible_now, false);
  assert.equal(
    scheduledAftermathRetry.rows[0].last_error,
    "payout provider unavailable",
  );

  const prematureRetryClaim = await db.query<JsonResult>(`
    select public.claim_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${AFTERMATH_CLAIM_A}', 120
    ) as result
  `);
  assert.equal(prematureRetryClaim.rows[0].result.claimed, false);
  assert.equal(prematureRetryClaim.rows[0].result.reason, "not_due");

  const laterFailures: Record<string, unknown>[] = [];
  let latestAftermathClaimToken = AFTERMATH_CLAIM_B;
  for (let attempt = 2; attempt <= 5; attempt += 1) {
    latestAftermathClaimToken = `90000000-0000-4000-8000-${String(attempt).padStart(12, "0")}`;
    await db.exec(`
      update public.rivalry_resolution_aftermath
      set next_attempt_at = now() - interval '1 second'
      where pair_key = '${pairKey}';
    `);
    const retryClaim = await db.query<JsonResult>(`
      select public.claim_rivalry_resolution_aftermath_v1(
        '${pairKey}', '${latestAftermathClaimToken}', 120
      ) as result
    `);
    assert.equal(retryClaim.rows[0].result.claimed, true);
    assert.equal(retryClaim.rows[0].result.attempt_count, attempt - 1);
    const result = await db.query<JsonResult>(`
      select public.fail_rivalry_resolution_aftermath_v1(
        '${pairKey}', '${latestAftermathClaimToken}', 'attempt ${attempt} failed'
      ) as result
    `);
    laterFailures.push(result.rows[0].result);
  }
  assert.deepEqual(
    laterFailures.map((failure) => failure.status),
    ["pending", "pending", "pending", "quarantined"],
  );
  assert.deepEqual(
    laterFailures.map((failure) => failure.attempt_count),
    [2, 3, 4, 5],
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}'
        and status = 'quarantined'
        and attempt_count = 5
        and next_attempt_at is null
        and claim_token is null
        and lease_expires_at is null
        and quarantined_at is not null
    `),
    1,
    "the bounded fifth failure must durably remove the poison job from the pending queue",
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value
      from public.agent_relationships
      where rivalry ->> 'aftermath_status' = 'quarantined'
    `),
    2,
    "terminal quarantine must be visible on both resolved rivalry directions",
  );
  const replayedFailure = await db.query<JsonResult>(`
    select public.fail_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${latestAftermathClaimToken}', 'late duplicate failure'
    ) as result
  `);
  assert.equal(replayedFailure.rows[0].result.replayed, true);
  assert.equal(replayedFailure.rows[0].result.status, "quarantined");
  assert.equal(replayedFailure.rows[0].result.attempt_count, 5);

  const completedAftermath = await db.query<JsonResult>(`
    select public.complete_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${latestAftermathClaimToken}', 'applied', 'created', '${missingHighlightId}'
    ) as result
  `);
  assert.equal(completedAftermath.rows[0].result.completed, true);
  assert.equal(completedAftermath.rows[0].result.replayed, false);
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_mood_history
      where source = 'beef_resolution' and metadata ->> 'pair_key' = '${pairKey}'
    `),
    2,
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_work_events
      where source = 'beef_resolution' and metadata ->> 'pair_key' = '${pairKey}'
    `),
    2,
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_relationships
      where rivalry ->> 'aftermath_status' = 'complete'
    `),
    2,
  );

  const replayedAftermath = await db.query<JsonResult>(`
    select public.complete_rivalry_resolution_aftermath_v1(
      '${pairKey}', '${latestAftermathClaimToken}', 'duplicate', 'created', '${missingHighlightId}'
    ) as result
  `);
  assert.equal(replayedAftermath.rows[0].result.completed, true);
  assert.equal(replayedAftermath.rows[0].result.replayed, true);
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.agent_mood_history
      where source = 'beef_resolution'
    `),
    2,
    "an ambiguous-response retry must not duplicate aftermath",
  );
  assert.equal(
    await scalarNumber(`
      select attempt_count::integer as value
      from public.rivalry_resolution_aftermath
      where pair_key = '${pairKey}'
    `),
    6,
    "five durable failures and only the first durable completion advance the job",
  );

  console.log("release hardening SQL execution and regression assertions passed");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.close();
  });
