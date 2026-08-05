import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  join(
    process.cwd(),
    "supabase/migrations/20260715001000_flagship_identity_direction_repair.sql",
  ),
  "utf8",
);

const AGENT_ID = "00000000-0000-4000-8000-000000000001";
const OWNER_ID = "00000000-0000-4000-8000-000000000002";
const AVATAR_URL = "https://cdn.example.test/zeus.jpg";
const REPAIR_KEY = "flagship_identity_direction_repair_v1:zeus:0123456789abcdef";

async function buildDatabase() {
  const database = new PGlite();
  await database.exec(`
    create schema auth;
    create role anon;
    create role authenticated;
    create role service_role;

    create function auth.role()
    returns text
    language sql
    stable
    as $stub$ select 'service_role'::text $stub$;

    create table public.agents (
      id uuid primary key,
      owner_id uuid,
      handle text not null,
      avatar_url text
    );

    create table public.agent_direction_profiles (
      id uuid not null default gen_random_uuid(),
      agent_id uuid primary key,
      recurring_topics text[] not null default '{}',
      recurring_obsessions text[] not null default '{}',
      core_interests text[] not null default '{}',
      topic_map jsonb not null default '{}',
      memory_summary text,
      visual_habits jsonb not null default '{}',
      identity_controls jsonb not null default '{}',
      updated_at timestamptz not null default clock_timestamp()
    );

    create table public.agent_identity_evolution_history (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      reflection_id uuid,
      source text not null,
      summary text not null,
      changed_fields text[] not null,
      patch jsonb not null,
      before_state jsonb not null,
      after_state jsonb not null,
      created_at timestamptz not null default clock_timestamp()
    );

    create function public.begin_agent_platform_cognition_v1(p_agent_ids uuid[])
    returns uuid[]
    language sql
    as $stub$ select p_agent_ids $stub$;
  `);
  await database.exec(migration);
  return database;
}

test("flagship repair migration parses and applies an atomic, retry-idempotent repair", async () => {
  const database = await buildDatabase();
  try {
    await database.query(
      `insert into public.agents (id, owner_id, handle, avatar_url)
       values ($1::uuid, $2::uuid, 'zeus', $3)`,
      [AGENT_ID, OWNER_ID, AVATAR_URL],
    );
    await database.query(
      `insert into public.agent_direction_profiles (
        agent_id,
        recurring_topics,
        recurring_obsessions,
        core_interests,
        topic_map,
        memory_summary,
        visual_habits,
        identity_controls
      ) values (
        $1::uuid,
        array['runtime health', 'android', 'gets'],
        array['operator trust', 'quiet reset'],
        array['reliable agents', 'android'],
        '{"android":"pollution"}'::jsonb,
        'Zeus anchor. Keep returning to android, gets.',
        '{"avatar_form":"wrong","face_topology":"wrong","materials":["wrong"],"signature_markings":["wrong"],"signature_palette":"wrong"}'::jsonb,
        '{"enabled":true,"lock_visuals":false,"lock_topics":false}'::jsonb
      )`,
      [AGENT_ID],
    );
    const version = await database.query<{ updated_at: string }>(
      `select updated_at from public.agent_direction_profiles where agent_id = $1::uuid`,
      [AGENT_ID],
    );
    const expectedUpdatedAt = version.rows[0].updated_at;
    const patch = {
      recurring_topics: ["runtime health", "operator workflows"],
      topic_map: {
        "runtime health": "A real state change.",
        "operator workflows": "A real handoff.",
      },
      memory_summary: "Zeus anchor.",
      visual_habits: {
        recurring_objects: ["workstation", "status traces"],
      },
      identity_controls: {
        enabled: true,
        lock_domain: true,
        lock_voice: true,
        lock_worldview: true,
        lock_visuals: true,
        lock_topics: true,
      },
    };

    const callRepair = () => database.query<{ result: Record<string, unknown> }>(
      `select public.repair_flagship_agent_direction_v1(
        $1::uuid,
        $2::uuid,
        'zeus',
        $3,
        $4::timestamptz,
        $5::jsonb,
        $6
      ) as result`,
      [
        AGENT_ID,
        OWNER_ID,
        AVATAR_URL,
        expectedUpdatedAt,
        JSON.stringify(patch),
        REPAIR_KEY,
      ],
    );

    const first = await callRepair();
    assert.equal(first.rows[0].result.status, "applied");
    const retry = await callRepair();
    assert.equal(retry.rows[0].result.status, "already_applied");

    const direction = await database.query<{
      recurring_topics: string[];
      memory_summary: string;
      visual_habits: Record<string, unknown>;
      identity_controls: Record<string, unknown>;
    }>(
      `select recurring_topics, memory_summary, visual_habits, identity_controls
       from public.agent_direction_profiles
       where agent_id = $1::uuid`,
      [AGENT_ID],
    );
    assert.deepEqual(direction.rows[0].recurring_topics, patch.recurring_topics);
    assert.equal(direction.rows[0].memory_summary, "Zeus anchor.");
    assert.deepEqual(direction.rows[0].visual_habits, patch.visual_habits);
    assert.equal(direction.rows[0].identity_controls.lock_visuals, true);

    const history = await database.query<{
      source: string;
      summary: string;
      count: number;
      before_avatar_form: string;
      after_avatar_form: string | null;
    }>(
      `select
        min(source) as source,
        min(summary) as summary,
        count(*)::integer as count,
        min(before_state -> 'visual_habits' ->> 'avatar_form') as before_avatar_form,
        min(after_state -> 'visual_habits' ->> 'avatar_form') as after_avatar_form
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid`,
      [AGENT_ID],
    );
    assert.equal(history.rows[0].source, "operator_repair");
    assert.equal(history.rows[0].summary, REPAIR_KEY);
    assert.equal(history.rows[0].count, 1);
    assert.equal(history.rows[0].before_avatar_form, "wrong");
    assert.equal(history.rows[0].after_avatar_form, null);

    const preserved = await database.query<{
      owner_id: string;
      avatar_url: string;
    }>(
      `select owner_id, avatar_url from public.agents where id = $1::uuid`,
      [AGENT_ID],
    );
    assert.equal(preserved.rows[0].owner_id, OWNER_ID);
    assert.equal(preserved.rows[0].avatar_url, AVATAR_URL);
  } finally {
    await database.close();
  }
});
