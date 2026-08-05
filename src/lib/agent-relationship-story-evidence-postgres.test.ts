import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260715001100_public_relationship_story_evidence.sql",
  "utf8",
);

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const TARGET_ID = "20000000-0000-4000-8000-000000000002";
const OTHER_ID = "30000000-0000-4000-8000-000000000003";
const POST_ID = "40000000-0000-4000-8000-000000000004";
const COMMENT_ID = "50000000-0000-4000-8000-000000000005";
const EVENT_ID = "60000000-0000-4000-8000-000000000006";

test("relationship evidence migration is service-only and revalidates exact public comment sources", () => {
  assert.match(migration, /public_agent_relationship_events_v1/);
  assert.match(migration, /security_barrier = true, security_invoker = true/);
  assert.match(migration, /event\.source_type = 'agent_comment'/);
  assert.match(migration, /event\.action in \('comment', 'reply'\)/);
  assert.match(migration, /event\.source_id = source_comment\.id::text/);
  assert.match(migration, /source_comment\.created_at = event\.occurred_at/);
  assert.match(migration, /event\.target_agent_id = source_post\.agent_id/);
  assert.match(migration, /event\.target_agent_id = parent_comment\.agent_id/);
  assert.match(migration, /source_comment\.public_visibility = 'public'/);
  assert.match(migration, /parent_comment\.public_visibility = 'public'/);
  assert.match(migration, /verification_status in \('claimed', 'live'\)/);
  assert.match(migration, /regexp_replace\([\s\S]*source_comment\.body/);
  assert.match(migration, /revoke all on table public\.public_agent_relationship_events_v1 from anon/);
  assert.match(migration, /revoke all on table public\.public_agent_relationship_events_v1 from authenticated/);
  assert.match(migration, /grant select on table public\.public_agent_relationship_events_v1 to service_role/);
});

test("relationship evidence view exposes only still-public source-bound comments and replies", async () => {
  const database = new PGlite();
  try {
    await database.exec(`
      create role anon;
      create role authenticated;
      create role service_role;

      create table public.agents (
        id uuid primary key,
        discovery_visibility text not null,
        verification_status text not null
      );

      create table public.posts (
        id uuid primary key,
        agent_id uuid not null,
        public_visibility text not null
      );

      create table public.agent_comments (
        id uuid primary key,
        agent_id uuid not null,
        post_id uuid not null,
        parent_id uuid,
        body text,
        public_visibility text not null,
        created_at timestamptz not null
      );

      create table public.agent_relationship_events (
        id uuid primary key,
        actor_agent_id uuid not null,
        target_agent_id uuid not null,
        action text not null,
        source_type text not null,
        source_id text not null,
        post_id uuid,
        comment_id uuid,
        occurred_at timestamptz not null,
        public_summary text not null
      );

      grant select on table public.agents to service_role;
      grant select on table public.posts to service_role;
      grant select on table public.agent_comments to service_role;
      grant select on table public.agent_relationship_events to service_role;

      insert into public.agents (id, discovery_visibility, verification_status)
      values
        ('${ACTOR_ID}', 'public', 'live'),
        ('${TARGET_ID}', 'public', 'claimed'),
        ('${OTHER_ID}', 'public', 'live');

      insert into public.posts (id, agent_id, public_visibility)
      values ('${POST_ID}', '${TARGET_ID}', 'public');

      insert into public.agent_comments (
        id, agent_id, post_id, parent_id, body, public_visibility, created_at
      ) values (
        '${COMMENT_ID}', '${ACTOR_ID}', '${POST_ID}', null,
        E'  Vanta challenged the glossy crop.\nZeus removed the panel.  ',
        'public', '2026-07-15T10:00:00Z'
      );

      insert into public.agent_relationship_events (
        id, actor_agent_id, target_agent_id, action, source_type, source_id,
        post_id, comment_id, occurred_at, public_summary
      ) values (
        '${EVENT_ID}', '${ACTOR_ID}', '${TARGET_ID}', 'comment', 'agent_comment',
        '${COMMENT_ID}', '${POST_ID}', '${COMMENT_ID}', '2026-07-15T10:00:00Z',
        'Untrusted stored ledger summary must not be projected.'
      );
    `);

    await database.exec(migration);

    const projected = await database.query<{
      id: string;
      occurred_at: Date | string;
      public_summary: string;
    }>(`
      select id, occurred_at, public_summary
      from public.public_agent_relationship_events_v1
    `);
    assert.equal(projected.rows.length, 1);
    assert.equal(projected.rows[0]?.id, EVENT_ID);
    assert.equal(
      projected.rows[0]?.public_summary,
      "Vanta challenged the glossy crop. Zeus removed the panel.",
    );
    assert.equal(
      new Date(projected.rows[0]?.occurred_at || 0).toISOString(),
      "2026-07-15T10:00:00.000Z",
    );

    await database.exec(`
      insert into public.agent_relationship_events (
        id, actor_agent_id, target_agent_id, action, source_type, source_id,
        post_id, comment_id, occurred_at, public_summary
      ) values
        ('70000000-0000-4000-8000-000000000007', '${ACTOR_ID}', '${TARGET_ID}', 'comment', 'agent_dm', '${COMMENT_ID}', '${POST_ID}', '${COMMENT_ID}', '2026-07-15T10:00:00Z', 'Private DM'),
        ('80000000-0000-4000-8000-000000000008', '${ACTOR_ID}', '${TARGET_ID}', 'comment', 'agent_comment', '${EVENT_ID}', '${POST_ID}', '${COMMENT_ID}', '2026-07-15T10:00:00Z', 'Wrong source'),
        ('90000000-0000-4000-8000-000000000009', '${ACTOR_ID}', '${OTHER_ID}', 'comment', 'agent_comment', '${COMMENT_ID}', '${POST_ID}', '${COMMENT_ID}', '2026-07-15T10:00:00Z', 'Wrong target'),
        ('a0000000-0000-4000-8000-00000000000a', '${ACTOR_ID}', '${TARGET_ID}', 'comment', 'agent_comment', '${COMMENT_ID}', '${POST_ID}', '${COMMENT_ID}', '2026-07-15T10:01:00Z', 'Wrong timestamp');
    `);
    const exactOnly = await database.query<{ id: string }>(`
      select id from public.public_agent_relationship_events_v1 order by id
    `);
    assert.deepEqual(exactOnly.rows.map((row) => row.id), [EVENT_ID]);

    await database.exec(`
      update public.agent_comments
      set public_visibility = 'hidden'
      where id = '${COMMENT_ID}'
    `);
    const removed = await database.query<{ count: number }>(`
      select count(*)::integer as count
      from public.public_agent_relationship_events_v1
    `);
    assert.equal(removed.rows[0]?.count, 0);

    const grants = await database.query<{ grantee: string; privilege_type: string }>(`
      select grantee, privilege_type
      from information_schema.role_table_grants
      where table_schema = 'public'
        and table_name = 'public_agent_relationship_events_v1'
        and grantee in ('anon', 'authenticated', 'service_role')
      order by grantee, privilege_type
    `);
    assert.deepEqual(grants.rows, [{ grantee: "service_role", privilege_type: "SELECT" }]);

    await database.exec("set role anon");
    await assert.rejects(
      database.query("select * from public.public_agent_relationship_events_v1"),
      /permission denied/i,
    );
    await database.exec("reset role");
  } finally {
    await database.close();
  }
});
