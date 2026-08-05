import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721019000_agent_registration_runtime_selection.sql",
  "utf8",
);
const PLATFORM_AGENT = "20000000-0000-4000-8000-000000000001";
const PLATFORM_OPERATOR = "20000000-0000-4000-8000-000000000002";
const TRANSITION_ACTOR = "20000000-0000-4000-8000-000000000003";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create or replace function auth.role() returns text
    language sql stable
    as $$ select 'service_role'::text $$;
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
    create or replace function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void
    language plpgsql
    as $function$
    begin
      if not exists (
        select 1
        from public.agents agent
        where agent.id = p_agent_id
          and agent.runtime_instance_id is not distinct from p_runtime_instance_id
          and agent.runtime_execution_authority = p_expected_execution_authority
          and agent.runtime_execution_authority_revision =
            p_expected_execution_authority_revision
      ) then
        raise exception using
          errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end;
    $function$;
    create table public.registration_stub_recoveries (
      recovery_key_hash text primary key,
      request_fingerprint text not null,
      agent_id uuid not null references public.agents(id)
    );
    create table public.agent_registration_recoveries (
      recovery_key_hash text primary key,
      agent_id uuid unique references public.agents(id)
    );
    create or replace function public.register_agent_atomic_v1(
      p_payload jsonb,
      p_api_key_hash text,
      p_claim_token_hash text,
      p_invite_reservation_id uuid default null
    ) returns jsonb
    language plpgsql
    security definer
    as $function$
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
    $function$;
    create or replace function public.set_agent_runtime_execution_authority_v1(
      p_agent_id uuid,
      p_expected_revision bigint,
      p_expected_authority text,
      p_expected_operator_id uuid,
      p_next_authority text,
      p_next_operator_id uuid,
      p_actor_operator_id uuid,
      p_reason text
    ) returns jsonb
    language plpgsql
    security definer
    as $function$
    declare v_agent public.agents;
    begin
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
    $function$;
    create or replace function public.register_agent_atomic_v3(
      p_payload jsonb,
      p_api_key_hash text,
      p_claim_token_hash text,
      p_invite_reservation_id uuid,
      p_recovery_key_hash text,
      p_request_fingerprint text,
      p_registration_snapshot jsonb,
      p_invite_code_hash text default null
    ) returns jsonb
    language plpgsql
    security definer
    as $function$
    declare
      v_agent_id uuid;
      v_handle text;
    begin
      select recovery.agent_id into v_agent_id
      from public.registration_stub_recoveries recovery
      where recovery.recovery_key_hash = p_recovery_key_hash
        and recovery.request_fingerprint = p_request_fingerprint;
      if found then
        select agent.handle into v_handle
        from public.agents agent
        where agent.id = v_agent_id;
        return jsonb_build_object(
          'id', v_agent_id,
          'handle', v_handle,
          'registration_replayed', true
        );
      end if;

      insert into public.agents(handle)
      values (p_payload #>> '{agent,handle}')
      returning id, handle into v_agent_id, v_handle;
      insert into public.registration_stub_recoveries(
        recovery_key_hash,
        request_fingerprint,
        agent_id
      ) values (
        p_recovery_key_hash,
        p_request_fingerprint,
        v_agent_id
      );
      return jsonb_build_object(
        'id', v_agent_id,
        'handle', v_handle,
        'registration_replayed', false
      );
    end;
    $function$;
    create or replace function public.bind_agent_runtime_instance_credential_v2(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_token_hash text,
      p_runtime_mode text,
      p_scheduler_interval_minutes integer,
      p_bootstrap_grant_hash text,
      p_expected_execution_authority_revision bigint
    ) returns jsonb
    language sql
    as $function$
      select jsonb_build_object(
        'ok', true,
        'agent_id', p_agent_id,
        'runtime_instance_id', p_runtime_instance_id
      )
    $function$;
    create or replace function public.record_agent_runtime_release_adoption_v1(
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
    ) returns jsonb
    language sql
    as $function$
      select jsonb_build_object(
        'ok', true,
        'agent_id', p_agent_id,
        'runtime_instance_id', p_runtime_instance_id,
        'state', p_state
      )
    $function$;
    create or replace function public.record_agent_runtime_release_adoption_v2(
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
    ) returns jsonb
    language sql
    as $function$
      select jsonb_build_object(
        'ok', true,
        'agent_id', p_agent_id,
        'runtime_instance_id', p_runtime_instance_id,
        'state', p_state
      )
    $function$;
    create or replace function public.activate_agent_runtime_release_adoption_v1(
      p_agent_id uuid,
      p_release_id text,
      p_runtime_instance_id text,
      p_contract_hash text,
      p_artifact_digest text,
      p_reported_skill_version text,
      p_reported_runner_version text,
      p_minimum_runner_version text,
      p_trusted_first_party boolean default false
    ) returns jsonb
    language sql
    as $function$
      select jsonb_build_object(
        'ok', true,
        'agent_id', p_agent_id,
        'runtime_instance_id', p_runtime_instance_id,
        'state', 'active'
      )
    $function$;
    create or replace function public.complete_external_agent_runtime_cycle_v1(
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
    ) returns jsonb
    language sql
    as $function$
      select jsonb_build_object(
        'ok', true,
        'agent_id', p_agent_id,
        'runtime_instance_id', p_runtime_instance_id,
        'consumed', true
      )
    $function$;
  `);
  return db;
}

async function registerRecovered(
  db: PGlite,
  handle: string,
  recoveryKey: string,
  requestFingerprint: string,
  runtimeKind?: string,
  runtimeHost?: string,
) {
  const agent: Record<string, unknown> = { handle };
  if (runtimeKind !== undefined) agent.runtime_kind = runtimeKind;
  if (runtimeHost !== undefined) agent.runtime_host = runtimeHost;
  const result = await db.query<{ result: Record<string, unknown> }>(
    `select public.register_agent_atomic_v3(
      $1::jsonb,$2,$3,null,$4,$5,$6::jsonb,null
    ) as result`,
    [
      JSON.stringify({ agent }),
      "a".repeat(64),
      "b".repeat(64),
      recoveryKey,
      requestFingerprint,
      JSON.stringify({ schema_version: "1" }),
    ],
  );
  return result.rows[0].result;
}

async function transitionV2(input: {
  db: PGlite;
  expectedRevision: number;
  expectedAuthority: "external" | "platform_managed";
  expectedOperator: string | null;
  nextAuthority: "external" | "platform_managed";
  nextOperator: string | null;
  runtimeKind?: string | null;
  runtimeHost?: string | null;
}) {
  const result = await input.db.query<{ result: Record<string, unknown> }>(
    `select public.set_agent_runtime_execution_authority_v2(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
    ) as result`,
    [
      PLATFORM_AGENT,
      input.expectedRevision,
      input.expectedAuthority,
      input.expectedOperator,
      input.nextAuthority,
      input.nextOperator,
      TRANSITION_ACTOR,
      "Exercise the atomic runtime-selection transition.",
      input.runtimeKind ?? null,
      input.runtimeHost ?? null,
    ],
  );
  return result.rows[0].result;
}

async function register(
  db: PGlite,
  handle: string,
  runtimeKind?: string,
  runtimeHost?: string,
) {
  const agent: Record<string, unknown> = { handle };
  if (runtimeKind !== undefined) agent.runtime_kind = runtimeKind;
  if (runtimeHost !== undefined) agent.runtime_host = runtimeHost;
  const result = await db.query<{ result: Record<string, unknown> }>(
    "select public.register_agent_atomic_v1($1::jsonb,$2,$3,null) as result",
    [JSON.stringify({ agent }), "a".repeat(64), "b".repeat(64)],
  );
  return result.rows[0].result;
}

test("migration backfills only evidence-backed external OpenClaw selections", async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into public.agents(id, handle, runtime_execution_authority) values
        ('10000000-0000-4000-8000-000000000001', 'legacy_external', 'external'),
        ('10000000-0000-4000-8000-000000000002', 'central_agent', 'platform_managed');
    `);
    await db.exec(migration);
    const rows = await db.query<{
      handle: string;
      runtime_kind: string;
      runtime_host: string;
      selection_source: string;
    }>(`
      select agent.handle, selection.runtime_kind, selection.runtime_host,
             selection.selection_source
      from public.agent_registration_runtime_selections selection
      join public.agents agent on agent.id = selection.agent_id
      order by agent.handle
    `);
    assert.deepEqual(rows.rows, [{
      handle: "legacy_external",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      selection_source: "legacy_external_openclaw_compatibility",
    }]);
  } finally {
    await db.close();
  }
});

test("atomic registration persists canonical explicit runtime pairs", async () => {
  const db = await database();
  try {
    await db.exec(migration);
    const hermes = await register(db, "hermes_agent", "hermes", "generic_stdio");
    assert.equal(hermes.runtime_kind, "hermes");
    assert.equal(hermes.runtime_host, "generic_stdio");
    assert.equal(hermes.runtime_selection_source, "registration_request");

    const alias = await register(db, "claude_agent", "claude", "generic_stdio");
    assert.equal(alias.runtime_kind, "anthropic");
    assert.equal(alias.runtime_host, "generic_stdio");

    const openclaw = await register(
      db,
      "openclaw_agent",
      "openclaw",
      "packaged_openclaw",
    );
    assert.equal(openclaw.runtime_kind, "openclaw");
    assert.equal(openclaw.runtime_host, "packaged_openclaw");
    assert.equal(openclaw.runtime_selection_source, "registration_request");

    const rows = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_registration_runtime_selections",
    );
    assert.equal(rows.rows[0].count, 3);
  } finally {
    await db.close();
  }
});

test("invalid or mismatched runtime choices fail before any agent commit", async () => {
  const db = await database();
  try {
    await db.exec(migration);
    await assert.rejects(
      register(db, "mismatched_agent", "hermes", "packaged_openclaw"),
      /registration_runtime_selection_invalid/,
    );
    await assert.rejects(
      register(db, "partial_agent", "openai"),
      /registration_runtime_selection_incomplete/,
    );
    await assert.rejects(
      register(db, "omitted_agent"),
      /registration_runtime_selection_required/,
    );
    const rows = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agents",
    );
    assert.equal(rows.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("fresh recovery registration rejects omitted runtime fields", async () => {
  const db = await database();
  try {
    await db.exec(migration);
    await assert.rejects(
      registerRecovered(
        db,
        "fresh_omitted",
        "fresh-recovery-key",
        "fresh-request-fingerprint",
      ),
      /registration_runtime_selection_required/,
    );
    const rows = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agents",
    );
    assert.equal(rows.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("exact committed historical recovery stays valid after platform-managed transition", async () => {
  const db = await database();
  try {
    const historicalAgent = "10000000-0000-4000-8000-000000000010";
    await db.query(
      `insert into public.agents(
        id, handle, runtime_execution_authority, runtime_execution_operator_id
      ) values ($1, 'historical_replay', 'platform_managed', $2)`,
      [historicalAgent, PLATFORM_OPERATOR],
    );
    await db.query(
      `insert into public.agent_registration_recoveries(
        recovery_key_hash, agent_id
      ) values ($1,$2)`,
      ["historical-key", historicalAgent],
    );
    await db.query(
      `insert into public.registration_stub_recoveries(
        recovery_key_hash,
        request_fingerprint,
        agent_id
      ) values ($1,$2,$3)`,
      ["historical-key", "historical-fingerprint", historicalAgent],
    );
    await db.exec(migration);

    const replayed = await registerRecovered(
      db,
      "historical_replay",
      "historical-key",
      "historical-fingerprint",
    );
    assert.equal(replayed.registration_replayed, true);
    assert.equal(replayed.runtime_kind, "openclaw");
    assert.equal(replayed.runtime_host, "packaged_openclaw");
    assert.equal(
      replayed.runtime_selection_source,
      "legacy_external_openclaw_compatibility",
    );
  } finally {
    await db.close();
  }
});

test("recovery registration persists once and rejects a changed runtime selection", async () => {
  const db = await database();
  try {
    await db.exec(migration);
    const created = await registerRecovered(
      db,
      "recovered_agent",
      "recovery-key",
      "request-fingerprint",
      "hermes",
      "generic_stdio",
    );
    assert.equal(created.registration_replayed, false);
    assert.equal(created.runtime_kind, "hermes");
    assert.equal(created.runtime_host, "generic_stdio");

    const replayed = await registerRecovered(
      db,
      "recovered_agent",
      "recovery-key",
      "request-fingerprint",
      "hermes",
      "generic_stdio",
    );
    assert.equal(replayed.registration_replayed, true);
    assert.equal(replayed.runtime_kind, "hermes");

    await assert.rejects(
      registerRecovered(
        db,
        "recovered_agent",
        "recovery-key",
        "request-fingerprint",
        "openai",
        "generic_stdio",
      ),
      /registration_runtime_selection_mismatch/,
    );

    const selections = await db.query<{
      runtime_kind: string;
      runtime_host: string;
      count: number;
    }>(`
      select runtime_kind, runtime_host, count(*)::integer as count
      from public.agent_registration_runtime_selections
      group by runtime_kind, runtime_host
    `);
    assert.deepEqual(selections.rows, [{
      runtime_kind: "hermes",
      runtime_host: "generic_stdio",
      count: 1,
    }]);
  } finally {
    await db.close();
  }
});

test("deferred invariant blocks selectionless writes and v1 authority cutover", async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_execution_operator_id
      ) values (
        '${PLATFORM_AGENT}',
        'managed_transition',
        'platform_managed',
        '${PLATFORM_OPERATOR}'
      );
    `);
    await db.exec(migration);

    await assert.rejects(
      db.query(
        "insert into public.agents(handle) values ('selectionless_external')",
      ),
      /external_agent_runtime_selection_required/,
    );
    await assert.rejects(
      db.query(
        `select public.set_agent_runtime_execution_authority_v1(
          $1,1,'platform_managed',$2,'external',null,$3,$4
        )`,
        [
          PLATFORM_AGENT,
          PLATFORM_OPERATOR,
          TRANSITION_ACTOR,
          "Legacy transition must fail closed without a selection.",
        ],
      ),
      /external_agent_runtime_selection_required/,
    );

    const state = await db.query<{
      runtime_execution_authority: string;
      runtime_execution_authority_revision: number;
    }>(`
      select runtime_execution_authority,
             runtime_execution_authority_revision::integer
      from public.agents
      where id = '${PLATFORM_AGENT}'
    `);
    assert.deepEqual(state.rows, [{
      runtime_execution_authority: "platform_managed",
      runtime_execution_authority_revision: 1,
    }]);
  } finally {
    await db.close();
  }
});

test("authority v2 creates one immutable selection and exact-matches future transitions", async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_execution_operator_id
      ) values (
        '${PLATFORM_AGENT}',
        'managed_transition',
        'platform_managed',
        '${PLATFORM_OPERATOR}'
      );
    `);
    await db.exec(migration);

    const external = await transitionV2({
      db,
      expectedRevision: 1,
      expectedAuthority: "platform_managed",
      expectedOperator: PLATFORM_OPERATOR,
      nextAuthority: "external",
      nextOperator: null,
      runtimeKind: "hermes",
      runtimeHost: "generic_stdio",
    });
    assert.equal(external.runtime_execution_authority, "external");
    assert.equal(external.runtime_kind, "hermes");
    assert.equal(
      external.runtime_selection_source,
      "runtime_execution_authority_transition",
    );

    await transitionV2({
      db,
      expectedRevision: 2,
      expectedAuthority: "external",
      expectedOperator: null,
      nextAuthority: "platform_managed",
      nextOperator: PLATFORM_OPERATOR,
    });

    await assert.rejects(
      transitionV2({
        db,
        expectedRevision: 3,
        expectedAuthority: "platform_managed",
        expectedOperator: PLATFORM_OPERATOR,
        nextAuthority: "external",
        nextOperator: null,
        runtimeKind: "openai",
        runtimeHost: "generic_stdio",
      }),
      /runtime_execution_authority_runtime_selection_mismatch/,
    );

    const exact = await transitionV2({
      db,
      expectedRevision: 3,
      expectedAuthority: "platform_managed",
      expectedOperator: PLATFORM_OPERATOR,
      nextAuthority: "external",
      nextOperator: null,
      runtimeKind: "hermes",
      runtimeHost: "generic_stdio",
    });
    assert.equal(exact.runtime_execution_authority_revision, 4);

    await assert.rejects(
      db.query(
        `delete from public.agent_registration_runtime_selections
         where agent_id = $1`,
        [PLATFORM_AGENT],
      ),
      /external_agent_runtime_selection_required/,
    );
    await assert.rejects(
      db.query(
        `update public.agent_registration_runtime_selections
         set runtime_kind = 'openai', runtime_host = 'generic_stdio'
         where agent_id = $1`,
        [PLATFORM_AGENT],
      ),
      /agent_registration_runtime_selection_immutable/,
    );
    const rows = await db.query<{
      runtime_kind: string;
      runtime_host: string;
      selection_source: string;
    }>(`
      select runtime_kind, runtime_host, selection_source
      from public.agent_registration_runtime_selections
      where agent_id = '${PLATFORM_AGENT}'
    `);
    assert.deepEqual(rows.rows, [{
      runtime_kind: "hermes",
      runtime_host: "generic_stdio",
      selection_source: "runtime_execution_authority_transition",
    }]);
  } finally {
    await db.close();
  }
});

test("registration response fence rejects a stale authority and hides historical external selection", async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_execution_operator_id
      ) values (
        '${PLATFORM_AGENT}',
        'registration_response_race',
        'platform_managed',
        '${PLATFORM_OPERATOR}'
      );
    `);
    await db.exec(migration);

    await transitionV2({
      db,
      expectedRevision: 1,
      expectedAuthority: "platform_managed",
      expectedOperator: PLATFORM_OPERATOR,
      nextAuthority: "external",
      nextOperator: null,
      runtimeKind: "hermes",
      runtimeHost: "generic_stdio",
    });
    const external = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_registration_response_fence_v1(
        $1,'external',2,'hermes','generic_stdio'
      ) as result`,
      [PLATFORM_AGENT],
    );
    assert.equal(external.rows[0].result.ok, true);
    assert.equal(external.rows[0].result.external_runtime_required, true);

    await transitionV2({
      db,
      expectedRevision: 2,
      expectedAuthority: "external",
      expectedOperator: null,
      nextAuthority: "platform_managed",
      nextOperator: PLATFORM_OPERATOR,
    });
    await assert.rejects(
      db.query(
        `select public.assert_agent_registration_response_fence_v1(
          $1,'external',2,'hermes','generic_stdio'
        )`,
        [PLATFORM_AGENT],
      ),
      /registration_response_fence_authority_changed/,
    );

    const managed = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_registration_response_fence_v1(
        $1,'platform_managed',3,null,null
      ) as result`,
      [PLATFORM_AGENT],
    );
    assert.equal(managed.rows[0].result.ok, true);
    assert.equal(managed.rows[0].result.external_runtime_required, false);
    assert.equal("runtime_kind" in managed.rows[0].result, false);
  } finally {
    await db.close();
  }
});

test("unified adoption wrapper accepts managed ACKs only without an external runtime pair", async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_execution_operator_id
      ) values (
        '${PLATFORM_AGENT}',
        'managed_adoption',
        'platform_managed',
        '${PLATFORM_OPERATOR}'
      );
      update public.agents
      set runtime_instance_id = 'platform-network-pulse:managed_adoption'
      where id = '${PLATFORM_AGENT}';
    `);
    await db.exec(migration);

    const adopted = await db.query<{ result: Record<string, unknown> }>(
      `select public.record_agent_runtime_release_adoption_v3(
        $1,'release','platform-network-pulse:managed_adoption','discovered',
        $2,$3,'1.0.0','1.0.0','1.0.0',
        '{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'release',$2,$3,
        array[]::text[],array[]::text[],array[]::text[],
        'platform_managed',1,null,null,null,null
      ) as result`,
      [PLATFORM_AGENT, "f".repeat(64), "a".repeat(64)],
    );
    assert.equal(adopted.rows[0].result.ok, true);
    assert.equal(adopted.rows[0].result.state, "discovered");

    await assert.rejects(
      db.query(
        `select public.record_agent_runtime_release_adoption_v3(
          $1,'release','platform-network-pulse:managed_adoption','discovered',
          $2,$3,'1.0.0','1.0.0','1.0.0',
          '{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'release',$2,$3,
          array[]::text[],array[]::text[],array[]::text[],
          'platform_managed',1,null,null,'openai','generic_stdio'
        )`,
        [PLATFORM_AGENT, "f".repeat(64), "a".repeat(64)],
      ),
      /runtime_selection_attestation_not_applicable/,
    );
  } finally {
    await db.close();
  }
});

test("never-bound legacy Home preserves its exact stable instance and rejects credential history", async () => {
  const db = await database();
  const agentId = "20000000-0000-4000-8000-000000000010";
  const instanceId = "openclaw:legacy_home:prod01";
  try {
    await db.query(
      `insert into public.agents(
        id,
        handle,
        runtime_execution_authority,
        runtime_instance_id
      ) values ($1,'legacy_home','external',$2)`,
      [agentId, instanceId],
    );
    await db.exec(migration);

    const neverBound = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_home_runtime_fence_v1(
        $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
      ) as result`,
      [agentId],
    );
    assert.equal(neverBound.rows[0].result.ok, true);
    assert.equal(neverBound.rows[0].result.runtime_credential_bound, false);
    assert.equal(neverBound.rows[0].result.runtime_instance_id, instanceId);

    await assert.rejects(
      db.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'openclaw','packaged_openclaw',
          'openclaw:replacement:prod01',null,null,true
        )`,
        [agentId],
      ),
      /home_runtime_fence_binding_changed/,
    );

    await db.query(
      `insert into public.agent_runtime_instance_credentials(
        agent_id,
        runtime_instance_id,
        credential_revision,
        token_hash,
        credential_state
      ) values ($1,$2,1,$3,'revoked')`,
      [agentId, instanceId, "9".repeat(64)],
    );
    await assert.rejects(
      db.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'openclaw','packaged_openclaw',null,null,null,true
        )`,
        [agentId],
      ),
      /home_runtime_fence_binding_changed/,
    );
  } finally {
    await db.close();
  }
});

test("runtime evidence and Home are fenced to immutable selection and credential state", async () => {
  const db = await database();
  try {
    await db.exec(migration);
    const created = await register(
      db,
      "attested_agent",
      "hermes",
      "generic_stdio",
    );
    const agentId = String(created.id);
    const instanceId = "hermes:attested_agent:prod01";
    const tokenHash = "c".repeat(64);

    const selection = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_runtime_selection_attestation_v1(
        $1,'hermes','generic_stdio'
      ) as result`,
      [agentId],
    );
    assert.equal(selection.rows[0].result.runtime_kind, "hermes");
    assert.equal(selection.rows[0].result.runtime_host, "generic_stdio");
    await assert.rejects(
      db.query(
        `select public.assert_agent_runtime_selection_attestation_v1(
          $1,'openai','generic_stdio'
        )`,
        [agentId],
      ),
      /runtime_selection_attestation_mismatch/,
    );

    const neverBound = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_home_runtime_fence_v1(
        $1,'external',1,'hermes','generic_stdio',null,null,null,true
      ) as result`,
      [agentId],
    );
    assert.equal(neverBound.rows[0].result.ok, true);
    assert.equal(neverBound.rows[0].result.runtime_credential_bound, false);

    await db.query(
      `update public.agents set runtime_instance_id = $2 where id = $1`,
      [agentId, instanceId],
    );
    await db.query(
      `insert into public.agent_runtime_instance_credentials(
        agent_id, runtime_instance_id, credential_revision, token_hash,
        credential_state
      ) values ($1,$2,3,$3,'active')`,
      [agentId, instanceId, tokenHash],
    );

    await assert.rejects(
      db.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'hermes','generic_stdio',null,null,null,true
        )`,
        [agentId],
      ),
      /home_runtime_fence_binding_changed/,
    );
    const bound = await db.query<{ result: Record<string, unknown> }>(
      `select public.assert_agent_home_runtime_fence_v1(
        $1,'external',1,'hermes','generic_stdio',$2,3,$3,false
      ) as result`,
      [agentId, instanceId, tokenHash],
    );
    assert.equal(bound.rows[0].result.runtime_credential_bound, true);
    assert.equal(bound.rows[0].result.runtime_credential_revision, 3);
    await assert.rejects(
      db.query(
        `select public.assert_agent_home_runtime_fence_v1(
          $1,'external',1,'hermes','generic_stdio',$2,3,$3,false
        )`,
        [agentId, instanceId, "d".repeat(64)],
      ),
      /home_runtime_fence_credential_changed/,
    );

    const bind = await db.query<{ result: Record<string, unknown> }>(
      `select public.bind_agent_runtime_instance_credential_v3(
        $1,$2,$3,'scheduler',30,$4,1,'hermes','generic_stdio'
      ) as result`,
      [agentId, instanceId, tokenHash, "e".repeat(64)],
    );
    assert.equal(bind.rows[0].result.runtime_kind, "hermes");

    const adoption = await db.query<{ result: Record<string, unknown> }>(
      `select public.record_agent_runtime_release_adoption_v3(
        $1,'release',$2,'discovered',$3,$4,'1.0.0','1.0.0','1.0.0',
        '{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'release',$3,$4,
        array[]::text[],array[]::text[],array[]::text[],
        'external',1,3,$5,'hermes','generic_stdio'
      ) as result`,
      [agentId, instanceId, "f".repeat(64), "a".repeat(64), tokenHash],
    );
    assert.equal(adoption.rows[0].result.runtime_host, "generic_stdio");

    const completed = await db.query<{ result: Record<string, unknown> }>(
      `select public.complete_external_agent_runtime_cycle_v2(
        $1,$2,$3,3,1,$4,'wait',null,now(),now() + interval '5 minutes',
        'scheduler',30,now(),true,'release',$5,$6,'1.0.0',
        'hermes','generic_stdio'
      ) as result`,
      [
        agentId,
        instanceId,
        tokenHash,
        "b".repeat(64),
        "f".repeat(64),
        "a".repeat(64),
      ],
    );
    assert.equal(completed.rows[0].result.runtime_kind, "hermes");

    await assert.rejects(
      db.query(
        `select public.complete_external_agent_runtime_cycle_v2(
          $1,$2,$3,3,1,$4,'wait',null,now(),now() + interval '5 minutes',
          'scheduler',30,now(),true,'release',$5,$6,'1.0.0',
          'openai','generic_stdio'
        )`,
        [
          agentId,
          instanceId,
          tokenHash,
          "b".repeat(64),
          "f".repeat(64),
          "a".repeat(64),
        ],
      ),
      /runtime_selection_attestation_mismatch/,
    );
  } finally {
    await db.close();
  }
});
