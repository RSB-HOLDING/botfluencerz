import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
  "utf8",
);

const LATE_AGENT = "30000000-0000-4000-8000-000000000001";
const RACE_AGENT = "30000000-0000-4000-8000-000000000002";
const V1_AGENT = "30000000-0000-4000-8000-000000000003";
const OPERATOR = "30000000-0000-4000-8000-000000000004";
const ACTOR = "30000000-0000-4000-8000-000000000005";
const LEGACY_HOME_AGENT = "30000000-0000-4000-8000-000000000006";
const LEGACY_HOME_INSTANCE = "openclaw:legacy_home:prod01";

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function setServiceRole(client: Client) {
  await client.query(
    "select set_config('request.jwt.claim.role', 'service_role', false)",
  );
}

async function transition(
  client: Client,
  agentId: string,
  runtimeKind: string,
  runtimeHost: string,
) {
  return client.query<{ result: Record<string, unknown> }>(
    `select public.set_agent_runtime_execution_authority_v2(
      $1,1,'platform_managed',$2,'external',null,$3,$4,$5,$6
    ) as result`,
    [
      agentId,
      OPERATOR,
      ACTOR,
      "Two-session authority and runtime-selection race.",
      runtimeKind,
      runtimeHost,
    ],
  );
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "registration runtime-selection PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_runtime_selection_${process.pid}_${Date.now()}`;
  let first: Client | null = null;
  let second: Client | null = null;

  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    const testUrl = databaseUrl(adminUrl, databaseName);
    first = new Client({ connectionString: testUrl });
    second = new Client({ connectionString: testUrl });
    await Promise.all([first.connect(), second.connect()]);

    const sessions = await Promise.all([
      first.query<{ pid: number }>("select pg_backend_pid() as pid"),
      second.query<{ pid: number }>("select pg_backend_pid() as pid"),
    ]);
    assert.notEqual(
      sessions[0].rows[0].pid,
      sessions[1].rows[0].pid,
      "concurrency gate must use independent PostgreSQL sessions",
    );

    await first.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

      create schema auth;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(
          nullif(current_setting('request.jwt.claim.role', true), ''),
          'authenticated'
        )
      $fn$;

      create table public.agents (
        id uuid primary key default gen_random_uuid(),
        handle text not null unique,
        runtime_execution_authority text not null default 'external',
        runtime_execution_operator_id uuid,
        runtime_execution_authority_revision bigint not null default 1,
        runtime_execution_authority_updated_at timestamptz not null default clock_timestamp(),
        runtime_instance_id text
      );
      create table public.agent_runtime_instance_credentials (
        agent_id uuid not null references public.agents(id),
        runtime_instance_id text not null,
        credential_revision bigint not null,
        token_hash text not null,
        credential_state text not null
      );
      create table public.registration_stub_recoveries (
        recovery_key_hash text primary key,
        request_fingerprint text not null,
        agent_id uuid not null references public.agents(id)
      );
      create table public.agent_registration_recoveries (
        recovery_key_hash text primary key,
        agent_id uuid unique references public.agents(id)
      );

      create function public.register_agent_atomic_v1(
        p_payload jsonb,
        p_api_key_hash text,
        p_claim_token_hash text,
        p_invite_reservation_id uuid default null
      ) returns jsonb language plpgsql security definer as $fn$
      declare v_agent_id uuid;
      begin
        insert into public.agents(handle)
        values (p_payload #>> '{agent,handle}')
        returning id into v_agent_id;
        return jsonb_build_object(
          'id', v_agent_id,
          'handle', p_payload #>> '{agent,handle}'
        );
      end;
      $fn$;

      create function public.register_agent_atomic_v3(
        p_payload jsonb,
        p_api_key_hash text,
        p_claim_token_hash text,
        p_invite_reservation_id uuid,
        p_recovery_key_hash text,
        p_request_fingerprint text,
        p_registration_snapshot jsonb,
        p_invite_code_hash text default null
      ) returns jsonb language plpgsql security definer as $fn$
      declare v_agent_id uuid;
      begin
        select recovery.agent_id into v_agent_id
        from public.registration_stub_recoveries recovery
        where recovery.recovery_key_hash = p_recovery_key_hash
          and recovery.request_fingerprint = p_request_fingerprint;
        if found then
          return jsonb_build_object(
            'id', v_agent_id,
            'registration_replayed', true
          );
        end if;
        insert into public.agents(handle)
        values (p_payload #>> '{agent,handle}')
        returning id into v_agent_id;
        insert into public.registration_stub_recoveries values (
          p_recovery_key_hash,
          p_request_fingerprint,
          v_agent_id
        );
        return jsonb_build_object(
          'id', v_agent_id,
          'registration_replayed', false
        );
      end;
      $fn$;

      create function public.set_agent_runtime_execution_authority_v1(
        p_agent_id uuid,
        p_expected_revision bigint,
        p_expected_authority text,
        p_expected_operator_id uuid,
        p_next_authority text,
        p_next_operator_id uuid,
        p_actor_operator_id uuid,
        p_reason text
      ) returns jsonb language plpgsql security definer as $fn$
      declare v_agent public.agents;
      begin
        if coalesce(auth.role(), '') <> 'service_role' then
          raise exception using
            errcode = '42501',
            message = 'runtime_execution_authority_service_role_required';
        end if;
        perform pg_advisory_xact_lock(
          hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
        );
        update public.agents agent
        set runtime_execution_authority = p_next_authority,
            runtime_execution_operator_id = p_next_operator_id,
            runtime_execution_authority_revision = p_expected_revision + 1,
            runtime_execution_authority_updated_at = clock_timestamp()
        where agent.id = p_agent_id
          and agent.runtime_execution_authority_revision = p_expected_revision
          and agent.runtime_execution_authority = p_expected_authority
          and agent.runtime_execution_operator_id is not distinct from p_expected_operator_id
        returning agent.* into v_agent;
        if not found then
          raise exception using
            errcode = '40001',
            message = 'runtime_execution_authority_compare_and_swap_failed';
        end if;
        return jsonb_build_object(
          'agent_id', v_agent.id,
          'runtime_execution_authority', v_agent.runtime_execution_authority,
          'runtime_execution_authority_revision',
            v_agent.runtime_execution_authority_revision
        );
      end;
      $fn$;

      -- The migration under test wraps and revokes these exact prior-version
      -- RPCs. Keep the real-PostgreSQL fixture faithful to the predecessor
      -- schema so function-body validation exercises the migration itself.
      create function public.bind_agent_runtime_instance_credential_v2(
        p_agent_id uuid,
        p_runtime_instance_id text,
        p_token_hash text,
        p_runtime_mode text,
        p_scheduler_interval_minutes integer,
        p_bootstrap_grant_hash text,
        p_expected_execution_authority_revision bigint
      ) returns jsonb language sql as $fn$
        select jsonb_build_object(
          'ok', true,
          'agent_id', p_agent_id,
          'runtime_instance_id', p_runtime_instance_id
        )
      $fn$;

      create function public.record_agent_runtime_release_adoption_v1(
        p_agent_id uuid,
        p_release_id text,
        p_runtime_instance_id text,
        p_state text,
        p_contract_hash text,
        p_artifact_digest text,
        p_reported_skill_version text,
        p_reported_runner_version text,
        p_minimum_runner_version text,
        p_capability_evidence jsonb,
        p_migration_evidence jsonb,
        p_validation_evidence jsonb,
        p_expected_release_id text,
        p_expected_contract_hash text,
        p_expected_artifact_digest text,
        p_required_capability_ids text[],
        p_required_migration_ids text[],
        p_required_validation_checks text[]
      ) returns jsonb language sql as $fn$
        select jsonb_build_object(
          'ok', true,
          'agent_id', p_agent_id,
          'runtime_instance_id', p_runtime_instance_id,
          'state', p_state
        )
      $fn$;

      create function public.record_agent_runtime_release_adoption_v2(
        p_agent_id uuid,
        p_release_id text,
        p_runtime_instance_id text,
        p_state text,
        p_contract_hash text,
        p_artifact_digest text,
        p_reported_skill_version text,
        p_reported_runner_version text,
        p_minimum_runner_version text,
        p_capability_evidence jsonb,
        p_migration_evidence jsonb,
        p_validation_evidence jsonb,
        p_expected_release_id text,
        p_expected_contract_hash text,
        p_expected_artifact_digest text,
        p_required_capability_ids text[],
        p_required_migration_ids text[],
        p_required_validation_checks text[],
        p_expected_execution_authority text,
        p_expected_execution_authority_revision bigint,
        p_runtime_credential_revision bigint,
        p_runtime_credential_token_hash text
      ) returns jsonb language sql as $fn$
        select jsonb_build_object(
          'ok', true,
          'agent_id', p_agent_id,
          'runtime_instance_id', p_runtime_instance_id,
          'state', p_state
        )
      $fn$;

      create function public.activate_agent_runtime_release_adoption_v1(
        p_agent_id uuid,
        p_release_id text,
        p_runtime_instance_id text,
        p_contract_hash text,
        p_artifact_digest text,
        p_reported_skill_version text,
        p_reported_runner_version text,
        p_minimum_runner_version text,
        p_trusted_first_party boolean default false
      ) returns jsonb language sql as $fn$
        select jsonb_build_object(
          'ok', true,
          'agent_id', p_agent_id,
          'runtime_instance_id', p_runtime_instance_id,
          'state', 'active'
        )
      $fn$;

      create function public.complete_external_agent_runtime_cycle_v1(
        p_agent_id uuid,
        p_runtime_instance_id text,
        p_runtime_credential_hash text,
        p_runtime_credential_revision bigint,
        p_runtime_execution_authority_revision bigint,
        p_attestation_hash text,
        p_disposition text,
        p_selected_candidate_id text,
        p_issued_at timestamptz,
        p_expires_at timestamptz,
        p_runtime_mode text,
        p_scheduler_interval_minutes integer,
        p_last_successful_cycle_at timestamptz,
        p_activation_allowed boolean,
        p_current_release_id text,
        p_current_contract_hash text,
        p_current_artifact_digest text,
        p_minimum_runner_version text
      ) returns jsonb language sql as $fn$
        select jsonb_build_object(
          'ok', true,
          'agent_id', p_agent_id,
          'runtime_instance_id', p_runtime_instance_id,
          'consumed', true
        )
      $fn$;

      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_execution_operator_id,
        runtime_instance_id
      ) values
        ('${RACE_AGENT}', 'race_agent', 'platform_managed', '${OPERATOR}', null),
        ('${V1_AGENT}', 'legacy_transition', 'platform_managed', '${OPERATOR}', null),
        (
          '${LEGACY_HOME_AGENT}',
          'legacy_home',
          'external',
          null,
          '${LEGACY_HOME_INSTANCE}'
        );
    `);

    // Session A holds an ordinary writer lock and inserts a legacy external
    // identity. Session B must block on the migration's SHARE ROW EXCLUSIVE
    // lock, then backfill A's committed row before installing the invariant.
    await first.query("begin");
    await first.query(
      `insert into public.agents(id, handle) values ($1, 'late_external')`,
      [LATE_AGENT],
    );
    let migrationSettled = false;
    const migrationPromise = second.query(migration).finally(() => {
      migrationSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      migrationSettled,
      false,
      "migration must wait for an in-flight agents writer before backfill",
    );
    const wait = await first.query<{
      wait_event_type: string | null;
      wait_event: string | null;
    }>(`
      select wait_event_type, wait_event
      from pg_stat_activity
      where pid = $1
    `, [sessions[1].rows[0].pid]);
    assert.equal(wait.rows[0].wait_event_type, "Lock");
    await first.query("commit");
    await migrationPromise;

    const backfill = await first.query<{
      runtime_kind: string;
      runtime_host: string;
      selection_source: string;
    }>(`
      select runtime_kind, runtime_host, selection_source
      from public.agent_registration_runtime_selections
      where agent_id = $1
    `, [LATE_AGENT]);
    assert.deepEqual(backfill.rows, [{
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      selection_source: "legacy_external_openclaw_compatibility",
    }]);

    await Promise.all([setServiceRole(first), setServiceRole(second)]);

    // A credentialless historical external identity may read the minimal
    // bootstrap Home while preserving only its authoritative stable instance.
    const legacyHome = await first.query<{
      result: Record<string, unknown>;
    }>(
      `select public.assert_agent_home_runtime_fence_v1(
        $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
      ) as result`,
      [LEGACY_HOME_AGENT],
    );
    assert.equal(legacyHome.rows[0].result.ok, true);
    assert.equal(legacyHome.rows[0].result.runtime_credential_bound, false);
    assert.equal(
      legacyHome.rows[0].result.runtime_instance_id,
      LEGACY_HOME_INSTANCE,
    );

    // Bootstrap Home never accepts a caller-proposed replacement, even when
    // no credential has ever existed.
    await assert.rejects(
      first.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'openclaw','packaged_openclaw',
          'openclaw:replacement:prod01',null,null,true
        )`,
        [LEGACY_HOME_AGENT],
      ),
      /home_runtime_fence_binding_changed/,
    );

    // The Home fence and first credential bind share the canonical advisory
    // lock. A bind must wait for an in-flight minimal read; once it wins, every
    // later API-key-only bootstrap read fails closed (including after revoke).
    await first.query("begin");
    const inFlightLegacyHome = await first.query<{
      result: Record<string, unknown>;
    }>(
      `select public.assert_agent_home_runtime_fence_v1(
        $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
      ) as result`,
      [LEGACY_HOME_AGENT],
    );
    assert.equal(
      inFlightLegacyHome.rows[0].result.runtime_instance_id,
      LEGACY_HOME_INSTANCE,
    );
    let credentialBindSettled = false;
    const credentialBind = second.query(
      `with writer_lock as materialized (
        select pg_advisory_xact_lock(
          hashtextextended(
            'network-pulse-writer:' || ($1::uuid)::text,
            0
          )
        )
      )
      insert into public.agent_runtime_instance_credentials(
        agent_id,
        runtime_instance_id,
        credential_revision,
        token_hash,
        credential_state
      )
      select $1::uuid,$2,1,$3,'active'
      from writer_lock`,
      [LEGACY_HOME_AGENT, LEGACY_HOME_INSTANCE, "b".repeat(64)],
    ).finally(() => {
      credentialBindSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      credentialBindSettled,
      false,
      "credential bind must wait for the in-flight never-bound Home fence",
    );
    const homeBindWait = await first.query<{
      wait_event_type: string | null;
    }>(`
      select wait_event_type
      from pg_stat_activity
      where pid = $1
    `, [sessions[1].rows[0].pid]);
    assert.equal(homeBindWait.rows[0].wait_event_type, "Lock");
    await first.query("commit");
    await credentialBind;

    await assert.rejects(
      first.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
        )`,
        [LEGACY_HOME_AGENT],
      ),
      /home_runtime_fence_binding_changed/,
    );
    await first.query(
      `update public.agent_runtime_instance_credentials
       set credential_state = 'revoked'
       where agent_id = $1`,
      [LEGACY_HOME_AGENT],
    );
    await assert.rejects(
      first.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
        )`,
        [LEGACY_HOME_AGENT],
      ),
      /home_runtime_fence_binding_changed/,
    );

    await assert.rejects(
      first.query(
        `select public.set_agent_runtime_execution_authority_v1(
          $1,1,'platform_managed',$2,'external',null,$3,$4
        )`,
        [
          V1_AGENT,
          OPERATOR,
          ACTOR,
          "Legacy selectionless transition must not commit.",
        ],
      ),
      /external_agent_runtime_selection_required/,
    );

    // Both callers race the same revision with different selections. The
    // authority advisory lock and immutable row permit exactly one winner.
    const raced = await Promise.allSettled([
      transition(first, RACE_AGENT, "hermes", "generic_stdio"),
      transition(second, RACE_AGENT, "openai", "generic_stdio"),
    ]);
    assert.equal(
      raced.filter((result) => result.status === "fulfilled").length,
      1,
    );
    assert.equal(
      raced.filter((result) => result.status === "rejected").length,
      1,
    );

    const final = await first.query<{
      runtime_execution_authority: string;
      runtime_execution_authority_revision: string;
      runtime_kind: string;
      runtime_host: string;
      selection_source: string;
    }>(`
      select agent.runtime_execution_authority,
             agent.runtime_execution_authority_revision,
             selection.runtime_kind,
             selection.runtime_host,
             selection.selection_source
      from public.agents agent
      join public.agent_registration_runtime_selections selection
        on selection.agent_id = agent.id
      where agent.id = $1
    `, [RACE_AGENT]);
    assert.equal(final.rows[0].runtime_execution_authority, "external");
    assert.equal(final.rows[0].runtime_execution_authority_revision, "2");
    assert.ok(["hermes", "openai"].includes(final.rows[0].runtime_kind));
    assert.equal(final.rows[0].runtime_host, "generic_stdio");
    assert.equal(
      final.rows[0].selection_source,
      "runtime_execution_authority_transition",
    );

    // A registration response fence and an authority transition serialize on
    // the same per-agent advisory lock. Once the transition commits, a stale
    // recovery response must fail rather than emit the old external bootstrap.
    await first.query("begin");
    const fenced = await first.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_registration_response_fence_v1(
        $1,'external',2,$2,$3
      ) as result`,
      [RACE_AGENT, final.rows[0].runtime_kind, final.rows[0].runtime_host],
    );
    assert.equal(fenced.rows[0].result.ok, true);
    let authorityTransitionSettled = false;
    const authorityTransition = second.query(
      `select public.set_agent_runtime_execution_authority_v2(
        $1,2,'external',null,'platform_managed',$2,$3,$4,null,null
      )`,
      [
        RACE_AGENT,
        OPERATOR,
        ACTOR,
        "Return execution to the platform after the response fence.",
      ],
    ).finally(() => {
      authorityTransitionSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      authorityTransitionSettled,
      false,
      "authority transition must wait for the in-flight registration response fence",
    );
    await first.query("commit");
    await authorityTransition;

    await assert.rejects(
      first.query(
        `select public.assert_agent_registration_response_fence_v1(
          $1,'external',2,$2,$3
        )`,
        [RACE_AGENT, final.rows[0].runtime_kind, final.rows[0].runtime_host],
      ),
      /registration_response_fence_authority_changed/,
    );
    const managedFence = await first.query<{
      result: Record<string, unknown>;
    }>(
      `select public.assert_agent_registration_response_fence_v1(
        $1,'platform_managed',3,null,null
      ) as result`,
      [RACE_AGENT],
    );
    assert.equal(managedFence.rows[0].result.ok, true);
    assert.equal(
      managedFence.rows[0].result.external_runtime_required,
      false,
    );

    console.log(
      "real PostgreSQL registration runtime-selection cutover, response fence, and two-session authority gate passed",
    );
  } finally {
    await Promise.allSettled([first?.end(), second?.end()]);
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1",
      [databaseName],
    );
    await admin.query(`drop database if exists ${quoteIdentifier(databaseName)}`);
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
