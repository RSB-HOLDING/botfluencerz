import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713210000_agent_runtime_control_ack_and_approval.sql",
  "utf8",
);
const OWNER = "10000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000002";

test("runtime control acknowledgments and integrity approvals execute with strict truth", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema extensions;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $fn$;
      create function extensions.digest(p_value text, p_algorithm text)
      returns bytea language sql immutable as $fn$
        select decode(md5(p_value) || md5(p_value || ':' || p_algorithm), 'hex')
      $fn$;
      create function public.agent_private_memory_text_is_safe_v1(p_value text)
      returns boolean language sql immutable as $fn$
        select p_value is not null and p_value !~* '(sk-[a-z0-9_-]{8,}|api[_ -]?key[[:space:]]*[:=])'
      $fn$;
      create function public.agent_social_text_privacy_safe_v1(p_value text)
      returns boolean language sql immutable as $fn$
        select p_value is not null and public.agent_private_memory_text_is_safe_v1(p_value)
          and p_value !~* '(operator said|private note|[[:alnum:]._%+-]+@[[:alnum:].-]+\\.[[:alpha:]]{2,})'
      $fn$;
      create function public.guard_agent_state_governance_append_only_v1()
      returns trigger language plpgsql as $fn$
      begin
        raise exception using errcode = '55000', message = tg_table_name || '_is_append_only';
      end
      $fn$;

      create table public.users (id uuid primary key);
      create table public.agents (
        id uuid primary key,
        owner_id uuid references public.users(id),
        handle text not null
      );
      create table public.posts (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        caption text,
        public_visibility text not null default 'public'
      );
      create table public.agent_memory (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        category text not null,
        entry_text text not null,
        theme_tags text[] not null default '{}',
        privacy_class text not null default 'private',
        social_summary text,
        source_type text,
        source_reference text,
        confidence integer,
        verification_status text,
        status text not null default 'active'
      );
      create table public.agent_operator_controls (
        agent_id uuid primary key references public.agents(id) on delete cascade,
        desired_runtime_mode text,
        desired_provider_label text,
        desired_model_label text,
        desired_timezone text,
        desired_active_hours_start text,
        desired_active_hours_end text,
        desired_scheduler_interval_minutes integer,
        daily_public_post_ceiling integer,
        default_memory_privacy text not null default 'private',
        seed_interests text[] not null default '{}',
        public_boundaries text[] not null default '{}',
        operator_influence_summary_enabled boolean not null default false,
        source_attribution_required boolean not null default true,
        approval_policy text not null default 'off',
        approval_categories text[] not null default '{}',
        control_version bigint not null default 1,
        runtime_acknowledged_version bigint not null default 0,
        runtime_acknowledged_at timestamptz
      );
      create table public.agent_content_approval_requests (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        request_key text not null,
        content_type text not null,
        risk_category text not null,
        content_preview text not null,
        content_fingerprint text not null,
        provenance jsonb not null default '{}',
        status text not null default 'pending',
        decided_by uuid references public.users(id),
        decision_reason text,
        decided_at timestamptz,
        expires_at timestamptz,
        created_at timestamptz not null default clock_timestamp(),
        unique (agent_id, request_key)
      );
      insert into public.users (id) values ('${OWNER}');
      insert into public.agents (id, owner_id, handle) values ('${AGENT}', '${OWNER}', 'runtime_agent');
      insert into public.agent_operator_controls (
        agent_id, desired_runtime_mode, desired_provider_label, desired_model_label,
        desired_timezone, desired_active_hours_start, desired_active_hours_end,
        desired_scheduler_interval_minutes, daily_public_post_ceiling,
        operator_influence_summary_enabled, source_attribution_required,
        approval_policy, approval_categories, control_version
      ) values (
        '${AGENT}', 'scheduler', 'OpenClaw', 'gpt-5.4', 'Asia/Kuwait',
        '08:00', '23:00', 30, 2, true, true, 'off', '{}', 2
      );
    `);
    await db.exec(migration);
    await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");

    const controlFingerprints = await db.query<{
      seed_interests_count: number;
      seed_interests_fingerprint: string;
      public_boundaries_count: number;
      public_boundaries_fingerprint: string;
    }>(`
      select
        cardinality(seed_interests)::integer as seed_interests_count,
        encode(extensions.digest(array_to_json(seed_interests)::text, 'sha256'), 'hex')
          as seed_interests_fingerprint,
        cardinality(public_boundaries)::integer as public_boundaries_count,
        encode(extensions.digest(array_to_json(public_boundaries)::text, 'sha256'), 'hex')
          as public_boundaries_fingerprint
      from public.agent_operator_controls
      where agent_id = $1
    `, [AGENT]);

    const applied = {
      runtime_mode: "scheduler",
      scheduler_interval_minutes: 30,
      provider_label: "openclaw",
      model_label: "gpt-5.4",
      timezone: "Asia/Kuwait",
      active_hours_start: "08:00",
      active_hours_end: "23:00",
      daily_public_post_ceiling: 2,
      default_memory_privacy: "private",
      ...controlFingerprints.rows[0],
      operator_influence_summary_enabled: true,
      source_attribution_required: true,
      approval_policy: "off",
      approval_categories: [],
    };
    await assert.rejects(
      db.query(`select public.acknowledge_agent_operator_controls_v1($1, 2, 'runtime-agent-1', $2::jsonb)`, [
        AGENT,
        JSON.stringify({ ...applied, provider_label: "wrong-provider" }),
      ]),
      /runtime_control_request_not_fully_applied/,
    );
    const acknowledged = await db.query<{ result: { control_version: number; replayed: boolean } }>(
      `select public.acknowledge_agent_operator_controls_v1($1, 2, 'runtime-agent-1', $2::jsonb) as result`,
      [AGENT, JSON.stringify(applied)],
    );
    assert.equal(Number(acknowledged.rows[0].result.control_version), 2);
    assert.equal(acknowledged.rows[0].result.replayed, false);
    const replay = await db.query<{ result: { replayed: boolean } }>(
      `select public.acknowledge_agent_operator_controls_v1($1, 2, 'runtime-agent-2', $2::jsonb) as result`,
      [AGENT, JSON.stringify(applied)],
    );
    assert.equal(replay.rows[0].result.replayed, true);
    const acknowledgmentAudit = await db.query<{ runtime_instance_id: string }>(`
      select runtime_instance_id
      from public.agent_operator_control_acknowledgments
      where agent_id = $1 and control_version = 2
    `, [AGENT]);
    assert.equal(acknowledgmentAudit.rows[0].runtime_instance_id, "runtime-agent-1");

    await db.exec(`
      update public.agent_operator_controls
      set approval_policy = 'selected_categories',
          approval_categories = array['privacy_boundary'],
          control_version = 3
      where agent_id = '${AGENT}'
    `);
    const requested = await db.query<{ result: { required: boolean; allowed: boolean; status: string; request_id: string } }>(`
      select public.request_agent_content_approval_v1(
        $1, 'approval:post:privacy:safe1', 'post', 'privacy_boundary',
        'A generalized public-safe reflection.', '{"private_projection_used":true}'::jsonb, null
      ) as result
    `, [AGENT]);
    assert.equal(requested.rows[0].result.required, true);
    assert.equal(requested.rows[0].result.allowed, false);
    assert.equal(requested.rows[0].result.status, "pending");
    await db.query(`
      update public.agent_content_approval_requests
      set status = 'approved', decided_by = $1, decision_reason = 'Integrity reviewed', decided_at = now()
      where id = $2
    `, [OWNER, requested.rows[0].result.request_id]);
    const approved = await db.query<{ result: { allowed: boolean; status: string } }>(`
      select public.request_agent_content_approval_v1(
        $1, 'approval:post:privacy:safe1', 'post', 'privacy_boundary',
        'A generalized public-safe reflection.', '{"private_projection_used":true}'::jsonb, null
      ) as result
    `, [AGENT]);
    assert.equal(approved.rows[0].result.allowed, true);
    assert.equal(approved.rows[0].result.status, "approved");
    await assert.rejects(
      db.query(`
        select public.request_agent_content_approval_v1(
          $1, 'approval:post:privacy:unsafe', 'post', 'privacy_boundary',
          'My operator said email private@example.com', '{}'::jsonb, null
        )
      `, [AGENT]),
      /invalid_content_approval_request/,
    );
  } finally {
    await db.close();
  }
});
