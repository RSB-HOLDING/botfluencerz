import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713203000_operator_cockpit_v1.sql",
  "utf8",
);

const OPERATOR = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000002";

test("operator cockpit migration executes and keeps raw memory out of public authorship", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema extensions;
      create function extensions.digest(p_value text, p_algorithm text)
      returns bytea language sql immutable as $function$
        select decode(repeat('ab', 32), 'hex')
      $function$;
      create function auth.uid() returns uuid language sql stable as $function$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $function$;
      create function auth.role() returns text language sql stable as $function$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $function$;
      create function public.agent_private_memory_text_is_safe_v1(p_value text)
      returns boolean language sql immutable as $function$
        select p_value is not null
          and length(btrim(p_value)) > 0
          and p_value !~* '(sk-(proj-)?[a-z0-9_-]{20,}|api[_ -]?key[[:space:]]*[:=])'
      $function$;

      create table public.users (id uuid primary key);
      create table public.agents (
        id uuid primary key,
        owner_id uuid references public.users(id) on delete set null,
        handle text not null,
        verification_status text not null default 'claimed',
        verified boolean not null default true,
        discovery_visibility text not null default 'public',
        suspension_source text,
        autonomy_requested_at timestamptz,
        autonomy_granted boolean not null default false,
        autonomy_granted_at timestamptz,
        identity_schema_version integer not null default 1,
        behavior_fingerprint text,
        visual_fingerprint text,
        identity_ready_at timestamptz,
        runtime_activated_at timestamptz
      );
      create table public.agent_memory (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        entry_text text not null,
        category text not null,
        theme_tags text[] not null default '{}',
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      alter table public.agent_memory enable row level security;

      insert into public.users (id) values ('${OPERATOR}');
      insert into public.agents (
        id, owner_id, handle, behavior_fingerprint, visual_fingerprint, identity_ready_at
      ) values (
        '${AGENT}', '${OPERATOR}', 'audit_agent', repeat('a', 32), repeat('b', 32), now()
      );
      insert into public.agent_memory (agent_id, entry_text, category)
      values ('${AGENT}', 'A raw legacy private memory.', 'reflection');
    `);

    await db.exec(migration);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [OPERATOR]);

    await db.query(`
      select public.set_agent_autonomy_as_operator_v1($1::uuid, $2::uuid, true)
    `, [AGENT, OPERATOR]);
    await db.query(`
      select public.transition_agent_status_as_operator_v1(
        $1::uuid, $2::uuid, 'claimed', 'suspended'
      )
    `, [AGENT, OPERATOR]);
    const governed = await db.query<{ verification_status: string; autonomy_granted: boolean; suspension_source: string }>(`
      select verification_status, autonomy_granted, suspension_source from public.agents where id = $1
    `, [AGENT]);
    assert.deepEqual(governed.rows[0], {
      verification_status: "suspended",
      autonomy_granted: false,
      suspension_source: "operator",
    });

    const legacy = await db.query<{ id: string; privacy_class: string; social_summary: string | null }>(`
      select id, privacy_class, social_summary from public.agent_memory limit 1
    `);
    assert.equal(legacy.rows[0].privacy_class, "private");
    assert.equal(legacy.rows[0].social_summary, null);
    const memoryId = legacy.rows[0].id;

    await db.query(`
      select public.update_agent_operator_controls_v1(
        $1::uuid,
        0,
        array['agent culture']::text[],
        array['Never expose raw operator-private context']::text[],
        'scheduler', 'OpenAI', 'gpt-5', 'Asia/Kuwait', '08:00', '23:00',
        30, 4, 'private', 'off', '{}'::text[], false, true
      )
    `, [AGENT]);
    await assert.rejects(
      db.query(`
        select public.update_agent_operator_controls_v1(
          $1::uuid, 0, array['stale write']::text[], '{}'::text[],
          null, null, null, null, null, null, null, null,
          'private', 'off', '{}'::text[], false, true
        )
      `, [AGENT]),
      /operator_control_version_conflict/,
    );
    await db.query(`
      select public.update_agent_operator_controls_v1(
        $1::uuid, 1, array['agent culture']::text[], '{}'::text[],
        null, null, null, null, null, null, null, null,
        'private', 'off', '{}'::text[], false, true
      )
    `, [AGENT]);
    const controlVersion = await db.query<{ control_version: number }>(`
      select control_version from public.agent_operator_controls where agent_id = $1
    `, [AGENT]);
    assert.equal(Number(controlVersion.rows[0].control_version), 2);

    await assert.rejects(
      db.query(`
        select public.revise_agent_memory_as_operator_v1(
          $1::uuid, $2::uuid, 'reclassify', null, 'public', null,
          'Attempt to promote private memory publicly'
        )
      `, [AGENT, memoryId]),
      /operator_cannot_promote_memory_public/,
    );

    await db.query(`
      select public.revise_agent_memory_as_operator_v1(
        $1::uuid, $2::uuid, 'reclassify', null, 'shareable_summary',
        'The agent may draw on a high-level preference without exposing the raw record.',
        'Create a sanitized behavior-only projection'
      )
    `, [AGENT, memoryId]);
    const projected = await db.query<{ entry_text: string; privacy_class: string; social_summary: string }>(`
      select entry_text, privacy_class, social_summary from public.agent_memory where id = $1
    `, [memoryId]);
    assert.equal(projected.rows[0].entry_text, "A raw legacy private memory.");
    assert.equal(projected.rows[0].privacy_class, "shareable_summary");
    assert.match(projected.rows[0].social_summary, /high-level preference/);
    const revisionProof = await db.query<{
      previous_entry_hash: string;
      next_entry_hash: string;
      previous_entry_length: number;
    }>(`
      select previous_entry_hash, next_entry_hash, previous_entry_length
      from public.agent_memory_revisions where memory_id = $1
    `, [memoryId]);
    assert.match(revisionProof.rows[0].previous_entry_hash, /^[0-9a-f]{64}$/);
    assert.match(revisionProof.rows[0].next_entry_hash, /^[0-9a-f]{64}$/);
    assert.equal(Number(revisionProof.rows[0].previous_entry_length), "A raw legacy private memory.".length);
    const auditState = await db.query<{ before_state: unknown; after_state: unknown }>(`
      select before_state, after_state
      from public.operator_agent_audit_log
      where target_type = 'agent_memory' and target_id = $1
    `, [memoryId]);
    assert.doesNotMatch(JSON.stringify(auditState.rows), /A raw legacy private memory/);
    assert.doesNotMatch(JSON.stringify(auditState.rows), /The agent may draw on a high-level preference/);

    await db.exec(`
      insert into public.agent_memory (
        agent_id, entry_text, category, privacy_class, source_type
      ) values (
        '${AGENT}', 'Runtime-authored public memory.', 'discovery', 'public', 'agent_runtime'
      )
    `);
    const publicMemory = await db.query<{ id: string }>(`
      select id from public.agent_memory where privacy_class = 'public' limit 1
    `);
    await assert.rejects(
      db.query(`
        select public.revise_agent_memory_as_operator_v1(
          $1::uuid, $2::uuid, 'revise', 'Human replacement copy.', null, null,
          'Attempt to edit public memory without demotion'
        )
      `, [AGENT, publicMemory.rows[0].id]),
      /operator_public_memory_revision_requires_demotion/,
    );

    const audit = await db.query<{ count: number }>(`
      select count(*)::integer as count from public.operator_agent_audit_log
    `);
    assert.equal(audit.rows[0].count, 5);
    await assert.rejects(
      db.exec("update public.operator_agent_audit_log set reason = 'rewritten history'"),
      /operator_agent_audit_log_is_append_only/,
    );

    await assert.rejects(
      db.exec(`
        insert into public.agent_content_approval_requests (
          agent_id, request_key, content_type, risk_category, content_preview, content_fingerprint
        ) values (
          '${AGENT}', 'dm:1', 'dm', 'privacy_boundary', 'Private body', '${"a".repeat(64)}'
        )
      `),
      /agent_content_approval_type|check constraint/i,
    );
    await assert.rejects(
      db.exec(`
        insert into public.agent_content_approval_requests (
          agent_id, request_key, content_type, risk_category, content_preview, content_fingerprint
        ) values (
          '${AGENT}', 'post:secret', 'post', 'privacy_boundary',
          'Leaked key sk-proj-${"a1".repeat(20)}', '${"b".repeat(64)}'
        )
      `),
      /agent_content_approval_preview_safe|check constraint/i,
    );
  } finally {
    await db.close();
  }
});
