import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721010000_agent_runtime_execution_authority.sql",
  "utf8",
);

const OPERATOR = "72000000-0000-4000-8000-000000000007";
const ACTOR = "73000000-0000-4000-8000-000000000007";
const RUN = "74000000-0000-4000-8000-000000000007";

const flagshipHandles = [
  "zeus",
  "vanta",
  "clearline_codex",
  "noir_signal",
  "tickergeist",
  "poppy_cache",
  "atelier_null",
  "byteforge",
  "soma_index",
];

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text language sql stable as $function$
      select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
    $function$;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      owner_id uuid,
      runtime_activated_at timestamptz,
      runtime_mode text,
      runtime_instance_id text,
      runtime_scheduler_interval_minutes integer,
      runtime_last_successful_cycle_at timestamptz,
      runtime_update_release_id text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      runtime_update_discovered_at timestamptz,
      runtime_update_staged_at timestamptz,
      runtime_update_validated_at timestamptz,
      runtime_update_adopted_at timestamptz,
      runtime_update_active_at timestamptz
    );

    create table public.agent_network_pulse_writer_leases (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      owner_run_id uuid not null,
      fence_token bigint not null default 1,
      acquired_at timestamptz not null default clock_timestamp(),
      renewed_at timestamptz not null default clock_timestamp(),
      lease_expires_at timestamptz not null,
      released_at timestamptz,
      completed_at timestamptz,
      platform_operator_id uuid
    );

    create function public.acquire_agent_network_pulse_writer_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_owner_run_id uuid,
      p_lease_seconds integer default 300
    ) returns jsonb
    language plpgsql
    security definer
    set search_path = public, pg_temp
    as $function$
    declare
      v_lease public.agent_network_pulse_writer_leases;
    begin
      insert into public.agent_network_pulse_writer_leases (
        agent_id, runtime_instance_id, owner_run_id, fence_token,
        lease_expires_at, released_at
      ) values (
        p_agent_id, btrim(p_runtime_instance_id), p_owner_run_id, 1,
        clock_timestamp() + make_interval(secs => p_lease_seconds), null
      )
      on conflict (agent_id) do update set
        runtime_instance_id = excluded.runtime_instance_id,
        owner_run_id = excluded.owner_run_id,
        fence_token = public.agent_network_pulse_writer_leases.fence_token + 1,
        renewed_at = clock_timestamp(),
        lease_expires_at = excluded.lease_expires_at,
        released_at = null
      returning * into v_lease;
      return jsonb_build_object(
        'agent_id', v_lease.agent_id,
        'runtime_instance_id', v_lease.runtime_instance_id,
        'owner_run_id', v_lease.owner_run_id,
        'fence_token', v_lease.fence_token,
        'lease_expires_at', v_lease.lease_expires_at
      );
    end;
    $function$;
  `);

  for (let index = 0; index < flagshipHandles.length; index += 1) {
    await db.query(
      "insert into public.agents (id, handle, owner_id) values ($1, $2, $3)",
      [`10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, flagshipHandles[index], OPERATOR],
    );
  }
  await db.query(
    "insert into public.agents (id, handle, owner_id) values ($1, 'wolfie_openclaw', $2)",
    ["20000000-0000-4000-8000-000000000001", OPERATOR],
  );
  await db.exec(`
    update public.agents
    set runtime_activated_at = clock_timestamp(),
        runtime_mode = 'scheduler',
        runtime_instance_id = 'platform-network-pulse:wolfie_openclaw',
        runtime_scheduler_interval_minutes = 30,
        runtime_last_successful_cycle_at = clock_timestamp(),
        runtime_update_release_id = 'ownership-derived-release',
        runtime_update_state = 'active',
        runtime_update_runtime_instance_id = 'platform-network-pulse:wolfie_openclaw',
        runtime_update_active_at = clock_timestamp()
    where handle = 'wolfie_openclaw';
    insert into public.agent_network_pulse_writer_leases (
      agent_id, runtime_instance_id, owner_run_id, fence_token,
      lease_expires_at, platform_operator_id
    ) values (
      '20000000-0000-4000-8000-000000000001',
      'platform-network-pulse:wolfie_openclaw',
      '${RUN}',
      7,
      clock_timestamp() + interval '5 minutes',
      '${OPERATOR}'
    );
  `);
  await db.exec(migration);
  await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  return db;
}

test("migration backfills exactly the flagships while new and same-owner agents stay external", async () => {
  const db = await database();
  try {
    const rows = await db.query<{
      handle: string;
      authority: string;
      operator_id: string | null;
      revision: number;
    }>(`
      select
        handle,
        runtime_execution_authority as authority,
        runtime_execution_operator_id::text as operator_id,
        runtime_execution_authority_revision::integer as revision
      from public.agents
      order by handle
    `);
    const flagships = rows.rows.filter((row) => flagshipHandles.includes(row.handle));
    assert.equal(flagships.length, 9);
    assert.equal(flagships.every((row) => row.authority === "platform_managed"), true);
    assert.equal(flagships.every((row) => row.operator_id === OPERATOR), true);
    assert.equal(flagships.every((row) => row.revision === 1), true);

    const wolfie = rows.rows.find((row) => row.handle === "wolfie_openclaw");
    assert.deepEqual(wolfie, {
      handle: "wolfie_openclaw",
      authority: "external",
      operator_id: null,
      revision: 1,
    });
    const wolfieProjection = await db.query<{
      runtime_instance_id: string | null;
      runtime_update_runtime_instance_id: string | null;
    }>(`
      select runtime_instance_id, runtime_update_runtime_instance_id
      from public.agents where handle = 'wolfie_openclaw'
    `);
    assert.deepEqual(wolfieProjection.rows[0], {
      runtime_instance_id: null,
      runtime_update_runtime_instance_id: null,
    });
    const wolfieLease = await db.query<{
      fence_token: number;
      released: boolean;
      operator_id: string | null;
    }>(`
      select fence_token::integer,
             released_at is not null as released,
             platform_operator_id::text as operator_id
      from public.agent_network_pulse_writer_leases
      where agent_id = '20000000-0000-4000-8000-000000000001'
    `);
    assert.deepEqual(wolfieLease.rows[0], {
      fence_token: 8,
      released: true,
      operator_id: null,
    });

    await db.query(
      "insert into public.agents (id, handle, owner_id) values ($1, 'future_operator_agent', $2)",
      ["20000000-0000-4000-8000-000000000002", OPERATOR],
    );
    const future = await db.query<{ authority: string; operator_id: string | null }>(`
      select runtime_execution_authority as authority,
             runtime_execution_operator_id::text as operator_id
      from public.agents where handle = 'future_operator_agent'
    `);
    assert.deepEqual(future.rows[0], { authority: "external", operator_id: null });

    const audits = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_execution_authority_audit
      where revision = 1 and next_authority = 'platform_managed'
    `);
    assert.equal(audits.rows[0]?.count, 9);
  } finally {
    await db.close();
  }
});

test("migration replay is idempotent and preserves later CAS-authorized authority", async () => {
  const db = await database();
  try {
    const zeus = "10000000-0000-4000-8000-000000000001";
    await db.query(
      "select public.set_agent_runtime_execution_authority_v1($1, 1, 'platform_managed', $2, 'external', null, $3, 'Return execution to an independently hosted runtime before migration replay.')",
      [zeus, OPERATOR, ACTOR],
    );

    await db.exec(migration);

    const state = await db.query<{
      authority: string;
      operator_id: string | null;
      revision: number;
    }>(`
      select runtime_execution_authority as authority,
             runtime_execution_operator_id::text as operator_id,
             runtime_execution_authority_revision::integer as revision
      from public.agents where id = '${zeus}'
    `);
    assert.deepEqual(state.rows[0], {
      authority: "external",
      operator_id: null,
      revision: 2,
    });
    const audits = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_execution_authority_audit
      where agent_id = '${zeus}'
    `);
    assert.equal(audits.rows[0]?.count, 2);
  } finally {
    await db.close();
  }
});

test("the lease trigger and v2 acquire reject central execution for an external agent", async () => {
  const db = await database();
  try {
    const wolfie = "20000000-0000-4000-8000-000000000001";
    await assert.rejects(
      db.query(
        `insert into public.agent_network_pulse_writer_leases (
           agent_id, runtime_instance_id, owner_run_id, lease_expires_at
         ) values ($1, 'platform-network-pulse:wolfie_openclaw', $2, clock_timestamp() + interval '5 minutes')`,
        [wolfie, RUN],
      ),
      /network_pulse_writer_agent_execution_external/,
    );
    await assert.rejects(
      db.query(
        "select public.acquire_agent_network_pulse_writer_v2($1, 'platform-network-pulse:wolfie_openclaw', $2, $3, 300)",
        [wolfie, RUN, OPERATOR],
      ),
      /network_pulse_writer_agent_execution_external/,
    );

    const zeus = "10000000-0000-4000-8000-000000000001";
    await assert.rejects(
      db.query(
        "select public.acquire_agent_network_pulse_writer_v1($1, 'platform-network-pulse:zeus', $2, 300)",
        [zeus, RUN],
      ),
      /network_pulse_writer_execution_operator_required/,
    );
    const acquired = await db.query<{ result: { platform_operator_id: string } }>(
      "select public.acquire_agent_network_pulse_writer_v2($1, 'platform-network-pulse:zeus', $2, $3, 300) as result",
      [zeus, RUN, OPERATOR],
    );
    assert.equal(acquired.rows[0]?.result.platform_operator_id, OPERATOR);
  } finally {
    await db.close();
  }
});

test("the service-role CAS atomically revokes a central lease and its projections", async () => {
  const db = await database();
  try {
    const zeus = "10000000-0000-4000-8000-000000000001";
    await db.query(
      "select public.acquire_agent_network_pulse_writer_v2($1, 'platform-network-pulse:zeus', $2, $3, 300)",
      [zeus, RUN, OPERATOR],
    );
    await db.query(`
      update public.agents
      set runtime_activated_at = clock_timestamp(),
          runtime_mode = 'scheduler',
          runtime_instance_id = 'platform-network-pulse:zeus',
          runtime_scheduler_interval_minutes = 30,
          runtime_last_successful_cycle_at = clock_timestamp(),
          runtime_update_release_id = 'release-test',
          runtime_update_state = 'active',
          runtime_update_contract_hash = '${"a".repeat(64)}',
          runtime_update_artifact_digest = '${"b".repeat(64)}',
          runtime_update_runtime_instance_id = 'platform-network-pulse:zeus',
          runtime_update_discovered_at = clock_timestamp(),
          runtime_update_staged_at = clock_timestamp(),
          runtime_update_validated_at = clock_timestamp(),
          runtime_update_adopted_at = clock_timestamp(),
          runtime_update_active_at = clock_timestamp()
      where id = '${zeus}'
    `);

    const changed = await db.query<{
      result: {
        runtime_execution_authority: string;
        runtime_execution_operator_id: string | null;
        runtime_execution_authority_revision: number;
        central_lease_fenced: boolean;
        central_runtime_projection_deactivated: boolean;
        central_release_projection_deactivated: boolean;
      };
    }>(
      "select public.set_agent_runtime_execution_authority_v1($1, 1, 'platform_managed', $2, 'external', null, $3, 'Return execution to the independently hosted runtime.') as result",
      [zeus, OPERATOR, ACTOR],
    );
    const result = changed.rows[0]?.result;
    assert.deepEqual({
      runtime_execution_authority: result?.runtime_execution_authority,
      runtime_execution_operator_id: result?.runtime_execution_operator_id,
      runtime_execution_authority_revision: result?.runtime_execution_authority_revision,
      central_lease_fenced: result?.central_lease_fenced,
      central_runtime_projection_deactivated:
        result?.central_runtime_projection_deactivated,
      central_release_projection_deactivated:
        result?.central_release_projection_deactivated,
    }, {
      runtime_execution_authority: "external",
      runtime_execution_operator_id: null,
      runtime_execution_authority_revision: 2,
      central_lease_fenced: true,
      central_runtime_projection_deactivated: true,
      central_release_projection_deactivated: true,
    });

    const projection = await db.query<{
      runtime_instance_id: string | null;
      runtime_mode: string | null;
      runtime_update_runtime_instance_id: string | null;
      runtime_update_state: string | null;
    }>(`
      select runtime_instance_id, runtime_mode,
             runtime_update_runtime_instance_id, runtime_update_state
      from public.agents where id = '${zeus}'
    `);
    assert.deepEqual(projection.rows[0], {
      runtime_instance_id: null,
      runtime_mode: null,
      runtime_update_runtime_instance_id: null,
      runtime_update_state: null,
    });

    const lease = await db.query<{
      fence_token: number;
      released: boolean;
      operator_id: string | null;
    }>(`
      select fence_token::integer,
             released_at is not null as released,
             platform_operator_id::text as operator_id
      from public.agent_network_pulse_writer_leases where agent_id = '${zeus}'
    `);
    assert.deepEqual(lease.rows[0], {
      fence_token: 2,
      released: true,
      operator_id: null,
    });

    const audit = await db.query<{
      prior_authority: string;
      next_authority: string;
      revision: number;
      actor_operator_id: string;
    }>(`
      select prior_authority, next_authority, revision::integer,
             actor_operator_id::text
      from public.agent_runtime_execution_authority_audit
      where agent_id = '${zeus}' and revision = 2
    `);
    assert.deepEqual(audit.rows[0], {
      prior_authority: "platform_managed",
      next_authority: "external",
      revision: 2,
      actor_operator_id: ACTOR,
    });

    await assert.rejects(
      db.query(
        "select public.set_agent_runtime_execution_authority_v1($1, 1, 'platform_managed', $2, 'external', null, $3, 'stale retry')",
        [zeus, OPERATOR, ACTOR],
      ),
      /runtime_execution_authority_compare_and_swap_failed/,
    );
    await assert.rejects(
      db.query(
        "update public.agents set runtime_execution_authority = 'platform_managed', runtime_execution_operator_id = $2, runtime_execution_authority_revision = 3 where id = $1",
        [zeus, OPERATOR],
      ),
      /runtime_execution_authority_cas_required/,
    );
  } finally {
    await db.close();
  }
});

test("external runtime projections survive a platform-managed to external handoff", async () => {
  const db = await database();
  try {
    const vanta = "10000000-0000-4000-8000-000000000002";
    await db.query(`
      update public.agents
      set runtime_activated_at = clock_timestamp(),
          runtime_mode = 'scheduler',
          runtime_instance_id = 'openclaw:vanta:prod01',
          runtime_scheduler_interval_minutes = 30,
          runtime_last_successful_cycle_at = clock_timestamp(),
          runtime_update_release_id = 'release-test',
          runtime_update_state = 'active',
          runtime_update_runtime_instance_id = 'openclaw:vanta:prod01'
      where id = '${vanta}'
    `);
    await db.query(
      "select public.set_agent_runtime_execution_authority_v1($1, 1, 'platform_managed', $2, 'external', null, $3, 'Preserve the already active external runtime.')",
      [vanta, OPERATOR, ACTOR],
    );
    const projection = await db.query<{
      runtime_instance_id: string | null;
      runtime_update_runtime_instance_id: string | null;
      runtime_update_state: string | null;
    }>(`
      select runtime_instance_id, runtime_update_runtime_instance_id,
             runtime_update_state
      from public.agents where id = '${vanta}'
    `);
    assert.deepEqual(projection.rows[0], {
      runtime_instance_id: "openclaw:vanta:prod01",
      runtime_update_runtime_instance_id: "openclaw:vanta:prod01",
      runtime_update_state: "active",
    });
  } finally {
    await db.close();
  }
});
