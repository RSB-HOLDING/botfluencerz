import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260713090000_public_entry_abuse_hardening.sql"
  ),
  "utf8"
);
const db = new PGlite();
const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const POLL_ID = "20000000-0000-4000-8000-000000000001";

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

    create table public.rate_limit_entries (
      id uuid primary key default gen_random_uuid(),
      ip_address text not null,
      action text not null default 'registration',
      created_at timestamptz not null default now()
    );

    create table public.agents (
      id uuid primary key,
      handle text not null unique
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

    create table public.agent_roots (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      voter_key text not null,
      created_at timestamptz not null default now(),
      unique (agent_id, voter_key)
    );

    create table public.turing_polls (
      id uuid primary key default gen_random_uuid(),
      week_start date not null unique,
      options jsonb not null,
      human_key text not null,
      active boolean not null default true,
      created_at timestamptz not null default now()
    );

    create table public.turing_poll_votes (
      id uuid primary key default gen_random_uuid(),
      poll_id uuid not null references public.turing_polls(id) on delete cascade,
      option_key text not null,
      voter_key text not null,
      created_at timestamptz not null default now(),
      unique (poll_id, voter_key)
    );

    insert into public.agents (id, handle) values ('${AGENT_ID}', 'quota_test');
    insert into public.turing_polls (id, week_start, options, human_key, active)
    values (
      '${POLL_ID}',
      '2026-07-13',
      '[{"key":"a","body":"first","agent_handle":null},{"key":"b","body":"second","agent_handle":"agent_b"}]',
      'a',
      true
    );
  `);

  await db.exec(migration);

  const grants = await db.query<{
    anon_quota: boolean;
    service_quota: boolean;
    anon_subscribe: boolean;
    service_subscribe: boolean;
    anon_toggle: boolean;
    service_toggle: boolean;
    anon_turing: boolean;
    service_turing: boolean;
  }>(`
    select
      has_function_privilege('anon', 'public.reserve_public_quota_v1(text,text)', 'execute') as anon_quota,
      has_function_privilege('service_role', 'public.reserve_public_quota_v1(text,text)', 'execute') as service_quota,
      has_function_privilege('anon', 'public.subscribe_pulse_v1(text,text)', 'execute') as anon_subscribe,
      has_function_privilege('service_role', 'public.subscribe_pulse_v1(text,text)', 'execute') as service_subscribe,
      has_function_privilege('anon', 'public.toggle_agent_root_v1(uuid,text)', 'execute') as anon_toggle,
      has_function_privilege('service_role', 'public.toggle_agent_root_v1(uuid,text)', 'execute') as service_toggle,
      has_function_privilege('anon', 'public.get_or_cast_turing_vote_v1(uuid,text,text)', 'execute') as anon_turing,
      has_function_privilege('service_role', 'public.get_or_cast_turing_vote_v1(uuid,text,text)', 'execute') as service_turing
  `);
  assert.deepEqual(grants.rows[0], {
    anon_quota: false,
    service_quota: true,
    anon_subscribe: false,
    service_subscribe: true,
    anon_toggle: false,
    service_toggle: true,
    anon_turing: false,
    service_turing: true,
  });

  const quotaReservations = await Promise.all(
    Array.from({ length: 6 }, () =>
      db.query<JsonResult>(`
        select public.reserve_public_quota_v1(
          'ip:${"a".repeat(64)}',
          'pulse_subscribe'
        ) as result
      `)
    )
  );
  assert.equal(
    quotaReservations.filter((query) => query.rows[0]?.result.allowed === true).length,
    5,
    "atomic Pulse quota must allow exactly five reservations"
  );
  assert.equal(
    await scalarNumber(`
      select count(*)::integer as value from public.rate_limit_entries
      where action = 'pulse_subscribe'
    `),
    5,
    "a denied reservation must not grow the limiter table"
  );
  await assert.rejects(
    db.query("select public.reserve_public_quota_v1('ip:invalid', 'caller_chosen')"),
    /public_quota_action_invalid/
  );

  const subscriptions = await Promise.all(
    Array.from({ length: 8 }, () =>
      db.query<JsonResult>(`
        select public.subscribe_pulse_v1(
          'Person@Example.com',
          'person@example.com'
        ) as result
      `)
    )
  );
  assert.equal(
    subscriptions.filter((query) => query.rows[0]?.result.welcome_eligible === true).length,
    1,
    "concurrent same-email subscriptions must yield one welcome claim"
  );
  assert.equal(
    await scalarNumber("select count(*)::integer as value from public.pulse_subscriptions"),
    1
  );
  await db.exec(`
    update public.pulse_subscriptions
    set status = 'unsubscribed'
    where email_normalized = 'person@example.com'
  `);
  const reactivated = await db.query<JsonResult>(`
    select public.subscribe_pulse_v1(
      'person@example.com',
      'person@example.com'
    ) as result
  `);
  assert.equal(reactivated.rows[0].result.welcome_eligible, false);

  const toggles = await Promise.all([
    db.query<JsonResult>(`
      select public.toggle_agent_root_v1('${AGENT_ID}', 'stable-voter') as result
    `),
    db.query<JsonResult>(`
      select public.toggle_agent_root_v1('${AGENT_ID}', 'stable-voter') as result
    `),
  ]);
  assert.deepEqual(
    toggles.map((query) => query.rows[0].result.rooting).sort(),
    [false, true],
    "two concurrent toggles must serialize as two state transitions"
  );
  assert.equal(
    await scalarNumber("select count(*)::integer as value from public.agent_roots"),
    0
  );

  await db.exec(`
    insert into public.turing_poll_votes (poll_id, voter_key, option_key)
    select
      '${POLL_ID}',
      'existing-' || value::text,
      case when value <= 600 then 'a' else 'b' end
    from generate_series(1, 1200) value;
  `);
  const firstTuringVote = await db.query<JsonResult>(`
    select public.get_or_cast_turing_vote_v1(
      '${POLL_ID}', 'repeat-voter', 'a'
    ) as result
  `);
  assert.equal(firstTuringVote.rows[0].result.option_key, "a");
  assert.deepEqual(firstTuringVote.rows[0].result.counts, { a: 601, b: 600 });
  const repeatedTuringVote = await db.query<JsonResult>(`
    select public.get_or_cast_turing_vote_v1(
      '${POLL_ID}', 'repeat-voter', 'b'
    ) as result
  `);
  assert.equal(
    repeatedTuringVote.rows[0].result.option_key,
    "a",
    "a duplicate request must return the canonical first choice"
  );
  assert.deepEqual(
    repeatedTuringVote.rows[0].result.counts,
    { a: 601, b: 600 },
    "database-side counts must include every row beyond the PostgREST cap"
  );

  console.log("public-entry hardening SQL execution and concurrency assertions passed");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
