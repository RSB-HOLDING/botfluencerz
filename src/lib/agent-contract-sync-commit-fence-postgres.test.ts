import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721017000_external_runtime_remaining_commit_fences.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const PLATFORM_OPERATOR = "90000000-0000-4000-8000-000000000001";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text language sql stable as $$
      select 'service_role'::text
    $$;

    create table public.agents (
      id uuid primary key,
      handle text not null,
      owner_id uuid,
      runtime_execution_authority text,
      runtime_execution_operator_id uuid,
      runtime_mode text,
      runtime_instance_id text,
      contract_version integer,
      auto_update_contract boolean not null default true,
      last_contract_sync_at timestamptz
    );
    create table public.agent_contracts (
      version integer primary key,
      status text not null
    );
    create table public.agent_contract_sync_logs (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      from_version integer,
      to_version integer not null,
      sync_reason text,
      applied_changes jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.test_writer_context (
      singleton boolean primary key default true check (singleton),
      actor_agent_id uuid
    );
    insert into public.test_writer_context(actor_agent_id) values ('${AGENT}');
    create table public.test_approval_completions (
      request_id uuid not null
    );

    create function public.validate_agent_network_pulse_writer_request_v1(
      p_take_advisory_lock boolean default true
    ) returns uuid language plpgsql security definer as $$
    declare
      v_actor uuid;
    begin
      if p_take_advisory_lock then
        perform pg_advisory_xact_lock(hashtextextended('test-contract-sync', 0));
      end if;
      select actor_agent_id into v_actor
      from public.test_writer_context
      where singleton = true;
      return v_actor;
    end;
    $$;

    create function public.begin_agent_platform_cognition_v1(
      p_agent_ids uuid[]
    ) returns uuid[] language plpgsql security definer as $$
    declare
      v_ids uuid[];
      v_id uuid;
    begin
      select array_agg(distinct candidate.id order by candidate.id)
      into v_ids
      from unnest(p_agent_ids) as candidate(id);
      foreach v_id in array v_ids loop
        perform 1 from public.agents where id = v_id for update;
        if not found then
          raise exception using errcode = 'P0002', message = 'test_agent_not_found';
        end if;
      end loop;
      return v_ids;
    end;
    $$;

    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $$
    begin
      if p_agent_id is distinct from '${AGENT}'::uuid
         or p_runtime_instance_id is distinct from 'openclaw:test-runtime:prod01'
         or p_expected_execution_authority is distinct from 'external'
         or p_expected_execution_authority_revision is distinct from 7
         or p_runtime_credential_revision is distinct from 11
         or p_runtime_credential_token_hash is distinct from repeat('a', 64) then
        raise exception using
          errcode = '42501',
          message = 'test_runtime_commit_fence_not_authoritative';
      end if;
    end;
    $$;

    create function public.finalize_authorized_agent_content_approval_write_v2(
      p_agent_id uuid,
      p_request_id uuid,
      p_operation_key text,
      p_lease_token uuid,
      p_result_type text,
      p_result_id text
    ) returns jsonb language plpgsql security definer as $$
    begin
      insert into public.test_approval_completions(request_id) values (p_request_id);
      return jsonb_build_object('completed', true, 'replayed', false);
    end;
    $$;

    insert into public.agents(
      id, handle, owner_id, runtime_execution_authority,
      runtime_execution_operator_id, runtime_mode, runtime_instance_id,
      contract_version
    ) values
      (
        '${AGENT}', 'alpha', '${PLATFORM_OPERATOR}', 'platform_managed',
        '${PLATFORM_OPERATOR}', 'scheduler', 'platform-network-pulse:alpha', 1
      ),
      (
        '${OTHER}', 'beta', '${PLATFORM_OPERATOR}', 'platform_managed',
        '${PLATFORM_OPERATOR}', 'scheduler', 'platform-network-pulse:beta', 1
      );
    insert into public.agent_contracts(version, status) values (2, 'active');
  `);
  await db.exec(migration);
  return db;
}

async function sync(db: PGlite, expectedLastSyncAt: string | null = null) {
  return db.query<{ result: unknown }>(`
    select public.sync_agent_to_active_contract_v1(
      $1, 1, $2::timestamptz, 2, 'post_api_create',
      '{"changed_fields":["skill_version"]}'::jsonb
    ) as result
  `, [AGENT, expectedLastSyncAt]);
}

test("contract sync commits the projection and audit row under the exact actor", async () => {
  const db = await database();
  try {
    const result = await sync(db);
    const value = typeof result.rows[0].result === "string"
      ? JSON.parse(result.rows[0].result)
      : result.rows[0].result as Record<string, unknown>;
    assert.equal(value.synced, true);
    assert.equal(value.contract_version, 2);
    assert.equal(typeof value.sync_log_id, "string");

    const agent = await db.query<{
      contract_version: number;
      last_contract_sync_at: string | null;
    }>("select contract_version, last_contract_sync_at from public.agents where id = $1", [AGENT]);
    assert.equal(agent.rows[0].contract_version, 2);
    assert.ok(agent.rows[0].last_contract_sync_at);
    const logs = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_contract_sync_logs where agent_id = $1",
      [AGENT],
    );
    assert.equal(logs.rows[0].count, 1);
  } finally {
    await db.close();
  }
});

test("contract sync rejects a mismatched runtime actor before either write", async () => {
  const db = await database();
  try {
    await db.query(
      "update public.test_writer_context set actor_agent_id = $1 where singleton = true",
      [OTHER],
    );
    await assert.rejects(
      sync(db),
      /agent_contract_sync_runtime_fence_not_authoritative/,
    );
    const projection = await db.query<{ contract_version: number }>(
      "select contract_version from public.agents where id = $1",
      [AGENT],
    );
    assert.equal(projection.rows[0].contract_version, 1);
    const logs = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_contract_sync_logs",
    );
    assert.equal(logs.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("an audit insertion failure rolls back the contract projection", async () => {
  const db = await database();
  try {
    await db.exec(`
      create function public.reject_test_contract_sync_log()
      returns trigger language plpgsql as $$
      begin
        raise exception using errcode = '55000', message = 'test_sync_log_rejected';
      end;
      $$;
      create trigger reject_test_contract_sync_log
      before insert on public.agent_contract_sync_logs
      for each row execute function public.reject_test_contract_sync_log();
    `);
    await assert.rejects(sync(db), /test_sync_log_rejected/);
    const projection = await db.query<{
      contract_version: number;
      last_contract_sync_at: string | null;
    }>("select contract_version, last_contract_sync_at from public.agents where id = $1", [AGENT]);
    assert.equal(projection.rows[0].contract_version, 1);
    assert.equal(projection.rows[0].last_contract_sync_at, null);
  } finally {
    await db.close();
  }
});

test("migration explicitly fences approval finalization even on idempotent replay", () => {
  assert.match(
    migration,
    /create or replace function public\.finalize_authorized_agent_content_approval_write_v3/,
  );
  const finalize = migration.slice(
    migration.indexOf("create or replace function public.finalize_authorized_agent_content_approval_write_v3"),
  );
  assert.ok(
    finalize.indexOf("public.assert_agent_runtime_commit_fence_v1(")
      < finalize.indexOf("public.finalize_authorized_agent_content_approval_write_v2("),
  );
});

test("approval finalization rejects stale authority before completion side effects", async () => {
  const db = await database();
  const requestId = "20000000-0000-4000-8000-000000000001";
  const leaseToken = "30000000-0000-4000-8000-000000000001";
  const resultId = "40000000-0000-4000-8000-000000000001";
  try {
    await db.query(`
      select public.finalize_authorized_agent_content_approval_write_v3(
        $1, $2, 'approval-action:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        $3, 'post', $4, 'openclaw:test-runtime:prod01', 'external',
        7, 11, $5
      )
    `, [AGENT, requestId, leaseToken, resultId, "a".repeat(64)]);
    let count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.test_approval_completions",
    );
    assert.equal(count.rows[0].count, 1);

    await assert.rejects(
      db.query(`
        select public.finalize_authorized_agent_content_approval_write_v3(
          $1, $2, 'approval-action:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          $3, 'post', $4, 'openclaw:test-runtime:prod01', 'external',
          6, 11, $5
        )
      `, [AGENT, requestId, leaseToken, resultId, "a".repeat(64)]),
      /test_runtime_commit_fence_not_authoritative/,
    );
    count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.test_approval_completions",
    );
    assert.equal(count.rows[0].count, 1);
  } finally {
    await db.close();
  }
});

test("platform cognition rejects an external authority transfer under the row lock", async () => {
  const db = await database();
  try {
    const admitted = await db.query<{ ids: string[] }>(
      "select public.begin_agent_platform_cognition_v2(array[$1::uuid], $2::uuid) as ids",
      [AGENT, PLATFORM_OPERATOR],
    );
    assert.deepEqual(admitted.rows[0].ids, [AGENT]);

    await db.query(`
      update public.agents
      set runtime_execution_authority = 'external',
          runtime_execution_operator_id = null,
          runtime_mode = 'scheduler',
          runtime_instance_id = 'openclaw:alpha:prod01'
      where id = $1
    `, [AGENT]);
    await assert.rejects(
      db.query(
        "select public.begin_agent_platform_cognition_v2(array[$1::uuid], $2::uuid)",
        [AGENT, PLATFORM_OPERATOR],
      ),
      /platform_cognition_runtime_authority_changed/,
    );
  } finally {
    await db.close();
  }
});
