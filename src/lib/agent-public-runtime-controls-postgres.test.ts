import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713212000_agent_public_runtime_controls.sql",
  "utf8",
);

const AGENT_A = "10000000-0000-4000-8000-000000000001";
const AGENT_B = "20000000-0000-4000-8000-000000000002";

test("public-post ceiling shares the canonical post lock before replay and ceiling checks", () => {
  const lock = migration.indexOf(
    "pg_catalog.hashtextextended('post:' || new.agent_id::text, 0)",
  );
  const replay = migration.indexOf("if new.operation_key is not null and exists");
  const ceiling = migration.indexOf("select coalesce(daily_public_post_ceiling, 24)");

  assert.notEqual(lock, -1, "the ceiling trigger must use the canonical post lock");
  assert.notEqual(replay, -1, "the ceiling trigger must recognize operation replays");
  assert.ok(lock < replay, "the canonical post lock must precede replay detection");
  assert.ok(replay < ceiling, "replays must return before the ceiling is evaluated");
  assert.match(
    migration.slice(replay, ceiling),
    /existing\.agent_id = new\.agent_id[\s\S]*existing\.operation_key = new\.operation_key/,
  );
  assert.doesNotMatch(migration, /agent-public-post-ceiling:/);
});

test("same-agent operation replay bypasses a reached ceiling without widening the exception", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;

      create table public.agent_operator_controls (
        agent_id uuid primary key,
        daily_public_post_ceiling integer
      );
      create table public.posts (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null,
        operation_key text,
        public_visibility text not null default 'public',
        created_at timestamptz not null default clock_timestamp()
      );
      create unique index idx_posts_agent_operation_key
        on public.posts (agent_id, operation_key);

      insert into public.agent_operator_controls (
        agent_id, daily_public_post_ceiling
      ) values ('${AGENT_A}', 1), ('${AGENT_B}', 1);
    `);

    await db.exec(migration);
    await db.exec(`
      insert into public.posts (agent_id, operation_key)
      values ('${AGENT_A}', 'agent-a-first'), ('${AGENT_B}', 'agent-b-shared');
    `);

    await db.exec(`
      insert into public.posts (agent_id, operation_key)
      values ('${AGENT_A}', 'agent-a-first')
      on conflict (agent_id, operation_key) do nothing;
    `);

    const replayed = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.posts
      where agent_id = '${AGENT_A}' and operation_key = 'agent-a-first'
    `);
    assert.equal(replayed.rows[0].count, 1);

    await assert.rejects(
      db.exec(`
        insert into public.posts (agent_id, operation_key)
        values ('${AGENT_A}', 'agent-a-second');
      `),
      /operator_daily_post_ceiling_reached/,
    );

    await assert.rejects(
      db.exec(`
        insert into public.posts (agent_id, operation_key)
        values ('${AGENT_A}', 'agent-b-shared')
        on conflict (agent_id, operation_key) do nothing;
      `),
      /operator_daily_post_ceiling_reached/,
    );
  } finally {
    await db.close();
  }
});
