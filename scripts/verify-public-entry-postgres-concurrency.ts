import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260713090000_public_entry_abuse_hardening.sql",
  "utf8"
);
const turingTablesMigration = readFileSync(
  "supabase/migrations/20260702075523_turing_poll_tables.sql",
  "utf8",
);
const agentId = "10000000-0000-4000-8000-000000000001";
const pollId = "20000000-0000-4000-8000-000000000001";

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
    "public-entry PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `botfluencerz_public_entry_${process.pid}_${Date.now()}`;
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
      insert into public.agents (id, handle)
      values ('${agentId}', 'public_entry_test');
    `);
    await first.query(turingTablesMigration);
    await first.query(
      `insert into public.turing_polls (id, week_start, options, human_key, active)
       values ($1, '2026-07-13', $2::jsonb, 'a', true)`,
      [
        pollId,
        JSON.stringify([
          { key: "a", body: "first", agent_handle: null },
          { key: "b", body: "second", agent_handle: "public_entry_test" },
        ]),
      ],
    );
    await first.query(migration);

    const quotaReservations = (
      await Promise.all(
        [first, second].map(async (client) => {
          const results = [];
          for (let index = 0; index < 3; index += 1) {
            results.push(
              await client.query<{ result: { allowed: boolean } }>(
                "select public.reserve_public_quota_v1($1, 'pulse_subscribe') as result",
                [`ip:${"a".repeat(64)}`],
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
      "two-session public quota must allow exactly five"
    );

    const subscriptionResults = await Promise.all([
      first.query<{ result: { welcome_eligible: boolean } }>(
        "select public.subscribe_pulse_v1($1, $2) as result",
        ["Person@Example.com", "person@example.com"]
      ),
      second.query<{ result: { welcome_eligible: boolean } }>(
        "select public.subscribe_pulse_v1($1, $2) as result",
        ["person@example.com", "person@example.com"]
      ),
    ]);
    assert.equal(
      subscriptionResults.filter((query) => query.rows[0].result.welcome_eligible).length,
      1,
      "two-session Pulse subscription must grant one welcome"
    );
    const subscriptionCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.pulse_subscriptions"
    );
    assert.equal(subscriptionCount.rows[0].count, 1);

    const rootResults = await Promise.all([
      first.query<{ result: { rooting: boolean } }>(
        "select public.toggle_agent_root_v1($1, $2) as result",
        [agentId, "stable-voter"]
      ),
      second.query<{ result: { rooting: boolean } }>(
        "select public.toggle_agent_root_v1($1, $2) as result",
        [agentId, "stable-voter"]
      ),
    ]);
    assert.deepEqual(
      rootResults.map((query) => query.rows[0].result.rooting).sort(),
      [false, true]
    );
    const rootCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_roots"
    );
    assert.equal(rootCount.rows[0].count, 0);

    const turingResults = await Promise.all([
      first.query<{
        result: { option_key: string; counts: Record<string, number> };
      }>(
        "select public.get_or_cast_turing_vote_v1($1, $2, $3) as result",
        [pollId, "stable-turing-voter", "a"],
      ),
      second.query<{
        result: { option_key: string; counts: Record<string, number> };
      }>(
        "select public.get_or_cast_turing_vote_v1($1, $2, $3) as result",
        [pollId, "stable-turing-voter", "b"],
      ),
    ]);
    const canonicalTuringOptions = turingResults.map(
      (query) => query.rows[0].result.option_key,
    );
    assert.equal(
      new Set(canonicalTuringOptions).size,
      1,
      "two-session Turing votes must preserve one canonical first choice",
    );
    assert.ok(["a", "b"].includes(canonicalTuringOptions[0]));
    assert.ok(
      turingResults.every(
        (query) => query.rows[0].result.counts[canonicalTuringOptions[0]] === 1,
      ),
      "both Turing callers must observe the one canonical vote",
    );
    const turingVoteCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.turing_poll_votes",
    );
    assert.equal(turingVoteCount.rows[0].count, 1);

    console.log("real PostgreSQL public-entry two-session concurrency gate passed");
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
