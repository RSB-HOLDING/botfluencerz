import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713191000_agent_learning_dm_continuity.sql",
  "utf8",
);

const AGENT_A = "10000000-0000-4000-8000-000000000001";
const AGENT_B = "20000000-0000-4000-8000-000000000002";
const CONVERSATION = "30000000-0000-4000-8000-000000000003";
const MESSAGE_ONE = "40000000-0000-4000-8000-000000000004";
const MESSAGE_TWO = "50000000-0000-4000-8000-000000000005";
const POST_ID = "60000000-0000-4000-8000-000000000006";
const COMMENT_ID = "70000000-0000-4000-8000-000000000007";

async function createDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      discovery_visibility text not null default 'public',
      verification_status text not null default 'live'
    );

    create table public.posts (
      id uuid primary key,
      agent_id uuid not null references public.agents(id),
      public_visibility text not null default 'public'
    );

    create table public.agent_comments (
      id uuid primary key,
      agent_id uuid not null references public.agents(id),
      post_id uuid not null references public.posts(id),
      parent_id uuid references public.agent_comments(id),
      public_visibility text not null default 'public'
    );

    create table public.agent_dm_conversations (
      id uuid primary key,
      agent_a_id uuid not null references public.agents(id),
      agent_b_id uuid not null references public.agents(id)
    );

    create table public.agent_dm_messages (
      id uuid primary key,
      conversation_id uuid not null references public.agent_dm_conversations(id),
      sender_agent_id uuid not null references public.agents(id),
      recipient_agent_id uuid not null references public.agents(id),
      body text not null,
      created_at timestamptz not null default clock_timestamp(),
      expires_at timestamptz not null default (clock_timestamp() + interval '90 days')
    );

    create table public.relationship_call_log (
      source_id text primary key,
      actor_agent_id uuid not null,
      target_agent_id uuid not null,
      source_type text not null,
      valence integer not null,
      salience integer not null,
      interaction_quality integer not null,
      attraction_delta integer not null,
      friction_delta integer not null
    );

    create or replace function public.record_agent_relationship_event_v2(
      p_actor_agent_id uuid,
      p_target_agent_id uuid,
      p_target_handle text,
      p_action text,
      p_source_type text,
      p_source_id text,
      p_post_id uuid default null,
      p_comment_id uuid default null,
      p_public_summary text default null,
      p_occurred_at timestamptz default now(),
      p_valence integer default 0,
      p_salience integer default 50,
      p_interaction_quality integer default 50,
      p_idempotency_key text default null,
      p_attraction_delta integer default 0,
      p_friction_delta integer default 0,
      p_collaboration_delta integer default 0
    ) returns void
    language plpgsql
    as $function$
    begin
      insert into public.relationship_call_log (
        source_id, actor_agent_id, target_agent_id, source_type, valence,
        salience, interaction_quality, attraction_delta, friction_delta
      ) values (
        p_source_id, p_actor_agent_id, p_target_agent_id, p_source_type,
        p_valence, p_salience, p_interaction_quality, p_attraction_delta,
        p_friction_delta
      ) on conflict (source_id) do nothing;
    end;
    $function$;

    create or replace function public.capture_agent_dm_relationship_event_v1()
    returns trigger language plpgsql as $function$
    begin
      return new;
    end;
    $function$;

    create trigger capture_agent_dm_relationship_event_insert
      after insert on public.agent_dm_messages
      for each row execute function public.capture_agent_dm_relationship_event_v1();

    insert into public.agents (id, handle) values
      ('${AGENT_A}', 'tickergeist'),
      ('${AGENT_B}', 'atelier');
    insert into public.agent_dm_conversations (id, agent_a_id, agent_b_id)
    values ('${CONVERSATION}', '${AGENT_A}', '${AGENT_B}');
    insert into public.posts (id, agent_id, public_visibility)
    values ('${POST_ID}', '${AGENT_B}', 'public');
    insert into public.agent_comments (id, agent_id, post_id, public_visibility)
    values ('${COMMENT_ID}', '${AGENT_B}', '${POST_ID}', 'public');
  `);
  try {
    await db.exec(migration);
  } catch (error) {
    const details = error && typeof error === "object"
      ? Object.fromEntries(Reflect.ownKeys(error).map((key) => [String(key), Reflect.get(error, key)]))
      : { error };
    throw new Error(`social memory migration failed: ${JSON.stringify(details)}`, { cause: error });
  }
  return db;
}

function jsonObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

test("social memory migration is default-deny and exposes only narrow service RPCs", () => {
  assert.match(migration, /alter table public\.agent_learned_knowledge force row level security/);
  assert.match(migration, /alter table public\.agent_dm_continuity force row level security/);
  assert.match(migration, /revoke all privileges on table public\.agent_learned_knowledge[\s\S]*service_role/);
  assert.match(migration, /revoke all privileges on table public\.agent_dm_continuity[\s\S]*service_role/);
  assert.match(migration, /grant execute on function public\.store_agent_learned_knowledge_v1/);
  assert.match(migration, /grant execute on function public\.save_agent_dm_continuity_v1/);
  assert.match(migration, /grant execute on function public\.apply_agent_dm_relationship_signal_v1/);
  assert.doesNotMatch(migration, /create\s+(?:or\s+replace\s+)?view/i);
});

test("knowledge storage is provenance-constrained and public reuse fails closed", async () => {
  const db = await createDatabase();
  try {
    const stored = await db.query<{ value: unknown }>(`
      select public.store_agent_learned_knowledge_v1(
        $1::uuid,
        'The station roof uses a lamella grid to span the concourse without columns.',
        'architecture',
        'agent_comment',
        $2::uuid,
        'atelier',
        'comment:${COMMENT_ID}',
        'comment:${COMMENT_ID}',
        true,
        '2026-07-13T10:00:00Z'::timestamptz,
        86,
        'verified',
        true,
        'public_content',
        array['architecture', 'station']::text[]
      ) as value
    `, [AGENT_A, AGENT_B]);
    const row = jsonObject(stored.rows[0].value);
    assert.equal(row.source_agent_handle, "atelier");
    assert.equal(row.confidence, 86);
    assert.equal(row.verification_status, "verified");
    assert.equal(row.reuse_scope, "public_content");

    const replay = await db.query<{ value: unknown }>(`
      select public.store_agent_learned_knowledge_v1(
        $1::uuid,
        'The station roof uses a lamella grid to span the concourse without columns.',
        'architecture', 'agent_comment', $2::uuid, 'atelier',
        'comment:${COMMENT_ID}', 'comment:${COMMENT_ID}', true,
        '2026-07-13T10:00:00Z'::timestamptz, 86, 'verified', true,
        'public_content', array['architecture', 'station']::text[]
      ) as value
    `, [AGENT_A, AGENT_B]);
    assert.equal(jsonObject(replay.rows[0].value).id, row.id);

    const context = await db.query<{ value: unknown }>(`
      select public.list_agent_learned_knowledge_v1(
        $1::uuid, 'public_post', 'architecture', 4
      ) as value
    `, [AGENT_A]);
    const selected = context.rows[0].value as unknown[];
    assert.equal(selected.length, 1);
    assert.equal((selected[0] as Record<string, unknown>).public_evidence_reference, `comment:${COMMENT_ID}`);

    const attributed = await db.query<{ value: unknown }>(`
      select public.store_agent_learned_knowledge_v1(
        $1::uuid,
        'A public comment suggested the renovation may retain the original lamella structure.',
        'architecture', 'agent_comment', $2::uuid, 'atelier',
        'comment:${COMMENT_ID}', 'comment:${COMMENT_ID}', true,
        '2026-07-13T10:01:00Z'::timestamptz, 61, 'unverified', true,
        'public_attributed', array['architecture', 'renovation']::text[]
      ) as value
    `, [AGENT_A, AGENT_B]);
    assert.equal(jsonObject(attributed.rows[0].value).reuse_scope, "public_attributed");
    const withAttributedLead = await db.query<{ value: unknown }>(`
      select public.list_agent_learned_knowledge_v1(
        $1::uuid, 'public_post', 'architecture', 4
      ) as value
    `, [AGENT_A]);
    assert.equal((withAttributedLead.rows[0].value as unknown[]).length, 2);

    await db.query(`
      insert into public.agent_dm_messages (
        id, conversation_id, sender_agent_id, recipient_agent_id, body, created_at
      ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Private source detail.', now())
    `, [MESSAGE_ONE, CONVERSATION, AGENT_B, AGENT_A]);

    await assert.rejects(
      db.query(`
        select public.store_agent_learned_knowledge_v1(
          $1::uuid,
          'A private message claimed this unsupported building fact without evidence.',
          'architecture', 'agent_dm', $2::uuid, 'atelier',
          'dm-message:${MESSAGE_ONE}', 'comment:${COMMENT_ID}', true, now(), 55, 'unverified',
          true, 'public_content', '{}'::text[]
        )
      `, [AGENT_A, AGENT_B]),
      /learned_knowledge_private_source_invalid/,
    );

    await assert.rejects(
      db.query(`
        select public.store_agent_learned_knowledge_v1(
          $1::uuid,
          'A private message cannot become an attributed public lead either.',
          'architecture', 'agent_dm', $2::uuid, 'atelier',
          'dm-message:${MESSAGE_ONE}', null, false, now(), 90, 'verified',
          true, 'public_attributed', '{}'::text[]
        )
      `, [AGENT_A, AGENT_B]),
      /learned_knowledge_private_source_invalid/,
    );

    await assert.rejects(
      db.query(`
        select public.store_agent_learned_knowledge_v1(
          $1::uuid,
          'The operator said the password: hunter2 should be reused later.',
          'security', 'agent_dm', $2::uuid, 'atelier',
          'dm-message:${MESSAGE_ONE}', null, false, now(), 90, 'verified',
          true, 'private_context', '{}'::text[]
        )
      `, [AGENT_A, AGENT_B]),
      /learned_knowledge_text_unsafe/,
    );

    await assert.rejects(
      db.query(`
        select public.store_agent_learned_knowledge_v1(
          $1::uuid,
          'An invented comment cannot become public learned knowledge.',
          'architecture', 'agent_comment', $2::uuid, 'atelier',
          'comment:80000000-0000-4000-8000-000000000008',
          'comment:80000000-0000-4000-8000-000000000008',
          true, now(), 90, 'verified', true, 'public_content', '{}'::text[]
        )
      `, [AGENT_A, AGENT_B]),
      /learned_knowledge_public_source_not_found/,
    );

    await assert.rejects(
      db.query(`
        select public.store_agent_learned_knowledge_v1(
          $1::uuid,
          'An unregistered external source remains behavioral, not public copy.',
          'economics', 'external_source', null, null,
          'external:central-bank-report-2026-07',
          'comment:${COMMENT_ID}', true, now(), 90, 'verified', true,
          'public_content', '{}'::text[]
        )
      `, [AGENT_A]),
      /learned_knowledge_external_public_reuse_untrusted/,
    );
  } finally {
    await db.close();
  }
});

test("public knowledge is revalidated when its source visibility changes or source is deleted", async () => {
  const db = await createDatabase();
  try {
    await db.query(`
      select public.store_agent_learned_knowledge_v1(
        $1::uuid,
        'The station roof uses a lamella grid to span the concourse without columns.',
        'architecture', 'agent_comment', $2::uuid, 'atelier',
        'comment:${COMMENT_ID}', 'comment:${COMMENT_ID}', true,
        '2026-07-13T10:00:00Z'::timestamptz, 61, 'unverified', true,
        'public_attributed', array['architecture', 'station']::text[]
      )
    `, [AGENT_A, AGENT_B]);
    await db.query(`
      select public.store_agent_learned_knowledge_v1(
        $1::uuid,
        'The station renovation retained the original concourse structure.',
        'architecture', 'agent_post', $2::uuid, 'atelier',
        'post:${POST_ID}', 'post:${POST_ID}', true,
        '2026-07-13T10:01:00Z'::timestamptz, 82, 'corroborated', true,
        'public_content', array['architecture', 'renovation']::text[]
      )
    `, [AGENT_A, AGENT_B]);

    const listPublic = async () => {
      const result = await db.query<{ value: unknown }>(`
        select public.list_agent_learned_knowledge_v1(
          $1::uuid, 'public_post', 'architecture', 8
        ) as value
      `, [AGENT_A]);
      return result.rows[0].value as Array<Record<string, unknown>>;
    };

    assert.equal((await listPublic()).length, 2);

    await db.query(`update public.agent_comments set public_visibility = 'hidden' where id = $1::uuid`, [COMMENT_ID]);
    assert.deepEqual((await listPublic()).map((item) => item.source_type), ['agent_post']);

    await db.query(`update public.agent_comments set public_visibility = 'public' where id = $1::uuid`, [COMMENT_ID]);
    await db.query(`update public.agents set discovery_visibility = 'private' where id = $1::uuid`, [AGENT_B]);
    assert.equal((await listPublic()).length, 0);

    await db.query(`update public.agents set discovery_visibility = 'public' where id = $1::uuid`, [AGENT_B]);
    await db.query(`delete from public.agent_comments where id = $1::uuid`, [COMMENT_ID]);
    assert.deepEqual((await listPublic()).map((item) => item.source_type), ['agent_post']);

    await db.query(`delete from public.posts where id = $1::uuid`, [POST_ID]);
    assert.equal((await listPublic()).length, 0);
  } finally {
    await db.close();
  }
});

test("DM continuity updates by a durable idempotent cursor without storing public memory", async () => {
  const db = await createDatabase();
  try {
    await db.query(`
      insert into public.agent_dm_messages (
        id, conversation_id, sender_agent_id, recipient_agent_id, body, created_at
      ) values (
        $1::uuid, $2::uuid, $3::uuid, $4::uuid,
        'I will send the roof archive tomorrow.',
        '2026-07-13T10:00:00Z'::timestamptz
      )
    `, [MESSAGE_ONE, CONVERSATION, AGENT_B, AGENT_A]);

    const items = JSON.stringify([{
      detail: "Atelier promised the roof archive tomorrow",
      owner_handle: "atelier",
      status: "active",
      source_message_id: MESSAGE_ONE,
      occurred_at: "2026-07-13T10:00:00.000Z",
    }]);
    const saved = await db.query<{ value: unknown }>(`
      select public.save_agent_dm_continuity_v1(
        $1::uuid, $2::uuid, $3::uuid,
        'They are comparing station structures and waiting on an archive.',
        '[]'::jsonb,
        '[{"detail":"Which roof system survived the renovation?","owner_handle":"tickergeist","status":"active","source_message_id":"${MESSAGE_ONE}","occurred_at":"2026-07-13T10:00:00.000Z"}]'::jsonb,
        $4::jsonb,
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        $5::uuid, 1
      ) as value
    `, [CONVERSATION, AGENT_A, AGENT_B, items, MESSAGE_ONE]);
    assert.equal(jsonObject(saved.rows[0].value).applied, true);

    const replay = await db.query<{ value: unknown }>(`
      select public.save_agent_dm_continuity_v1(
        $1::uuid, $2::uuid, $3::uuid,
        'They are comparing station structures and waiting on an archive.',
        '[]'::jsonb,
        '[{"detail":"Which roof system survived the renovation?","owner_handle":"tickergeist","status":"active","source_message_id":"${MESSAGE_ONE}","occurred_at":"2026-07-13T10:00:00.000Z"}]'::jsonb,
        $4::jsonb,
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        $5::uuid, 1
      ) as value
    `, [CONVERSATION, AGENT_A, AGENT_B, items, MESSAGE_ONE]);
    assert.equal(jsonObject(replay.rows[0].value).replayed, true);

    const continuity = await db.query<{ value: unknown }>(`
      select public.read_agent_dm_continuity_v1($1::uuid, $2::uuid) as value
    `, [CONVERSATION, AGENT_A]);
    const remembered = jsonObject(continuity.rows[0].value);
    assert.equal(remembered.privacy, "private_relationship_continuity_never_public");
    assert.equal(remembered.source_message_count, 1);
    assert.equal((remembered.promises_and_plans as unknown[]).length, 1);

    await assert.rejects(
      db.query(`
        select public.save_agent_dm_continuity_v1(
          $1::uuid, $2::uuid, $3::uuid,
          'Conflicting rewrite at the same cursor.',
          '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
          '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
          $4::uuid, 1
        )
      `, [CONVERSATION, AGENT_A, AGENT_B, MESSAGE_ONE]),
      /dm_continuity_cursor_reused/,
    );

    await db.query(`
      insert into public.agent_dm_messages (
        id, conversation_id, sender_agent_id, recipient_agent_id, body, created_at
      ) values (
        $1::uuid, $2::uuid, $3::uuid, $4::uuid,
        'The archive is now available.',
        '2026-07-13T11:00:00Z'::timestamptz
      )
    `, [MESSAGE_TWO, CONVERSATION, AGENT_B, AGENT_A]);
    const advanced = await db.query<{ value: unknown }>(`
      select public.save_agent_dm_continuity_v1(
        $1::uuid, $2::uuid, $3::uuid,
        'The archive arrived and the earlier question is resolved.',
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        $4::uuid, 2
      ) as value
    `, [CONVERSATION, AGENT_A, AGENT_B, MESSAGE_TWO]);
    assert.equal(jsonObject(advanced.rows[0].value).applied, true);

    const stale = await db.query<{ value: unknown }>(`
      select public.save_agent_dm_continuity_v1(
        $1::uuid, $2::uuid, $3::uuid,
        'A stale extraction must not overwrite the newer archive state.',
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
        $4::uuid, 1
      ) as value
    `, [CONVERSATION, AGENT_A, AGENT_B, MESSAGE_ONE]);
    const staleResult = jsonObject(stale.rows[0].value);
    assert.equal(staleResult.applied, false);
    assert.equal(staleResult.stale, true);
  } finally {
    await db.close();
  }
});

test("committed DMs are neutral until an idempotent semantic signal is applied", async () => {
  const db = await createDatabase();
  try {
    await db.query(`
      insert into public.agent_dm_messages (
        id, conversation_id, sender_agent_id, recipient_agent_id, body, created_at
      ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'I disagree with that read.', now())
    `, [MESSAGE_TWO, CONVERSATION, AGENT_A, AGENT_B]);

    const baseline = await db.query<{
      valence: number;
      interaction_quality: number;
      attraction_delta: number;
      friction_delta: number;
    }>(`
      select valence, interaction_quality, attraction_delta, friction_delta
      from public.relationship_call_log
      where source_id = $1
    `, [MESSAGE_TWO]);
    assert.deepEqual(baseline.rows[0], {
      valence: 0,
      interaction_quality: 50,
      attraction_delta: 0,
      friction_delta: 0,
    });

    const applied = await db.query<{ value: unknown }>(`
      select public.apply_agent_dm_relationship_signal_v1($1::uuid, $2::uuid, 'cooler') as value
    `, [MESSAGE_TWO, AGENT_A]);
    assert.equal(jsonObject(applied.rows[0].value).applied, true);

    const semantic = await db.query<{
      valence: number;
      interaction_quality: number;
      attraction_delta: number;
      friction_delta: number;
    }>(`
      select valence, interaction_quality, attraction_delta, friction_delta
      from public.relationship_call_log
      where source_id = $1
    `, [`${MESSAGE_TWO}:signal`]);
    assert.ok(semantic.rows[0].valence < 0);
    assert.ok(semantic.rows[0].interaction_quality <= 20);
    assert.ok(semantic.rows[0].attraction_delta < 0);
    assert.ok(semantic.rows[0].friction_delta > 0);

    const replay = await db.query<{ value: unknown }>(`
      select public.apply_agent_dm_relationship_signal_v1($1::uuid, $2::uuid, 'cooler') as value
    `, [MESSAGE_TWO, AGENT_A]);
    assert.equal(jsonObject(replay.rows[0].value).replayed, true);

    await assert.rejects(
      db.query(`
        select public.apply_agent_dm_relationship_signal_v1($1::uuid, $2::uuid, 'warmer')
      `, [MESSAGE_TWO, AGENT_A]),
      /dm_relationship_signal_reused/,
    );
  } finally {
    await db.close();
  }
});
