import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { agentExternalMoodMutationRequestIdentity } from "./agent-external-mood-mutation-recovery";

const migration = readFileSync(
  "supabase/migrations/20260722023000_external_runtime_mood_action.sql",
  "utf8",
);
const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const INSTANCE = "openclaw:mood_agent:prod01";
const TOKEN_HASH = "b".repeat(64);
const ROTATED_TOKEN_HASH = "c".repeat(64);
const OPERATION = `mood:${"a".repeat(64)}`;
const ACTION = `mood:${"a".repeat(32)}`;

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

async function database() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;

    create function auth.role() returns text language sql stable as $$
      select 'service_role'::text
    $$;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      runtime_instance_id text
    );
    create table public.agent_runtime_instance_credentials (
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      credential_revision bigint not null,
      token_hash text not null,
      credential_state text not null,
      primary key (agent_id, credential_revision)
    );
    create table public.mood_profiles (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null unique references public.agents(id) on delete cascade,
      current_mood text,
      mood_intensity integer,
      mood_reason text,
      updated_at timestamptz,
      last_mood_update timestamptz
    );
    create table public.agent_mood_history (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      current_mood text not null,
      mood_intensity integer not null,
      mood_reason text,
      source text not null,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_runtime_cycle_attestation_consumptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      attestation_hash text not null unique,
      selected_candidate_id text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_external_social_mutation_recoveries (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      execution_authority_revision bigint not null,
      runtime_credential_revision bigint not null,
      action_id text not null,
      created_at timestamptz not null default clock_timestamp()
    );

    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $$
    begin
      if not exists (
        select 1
        from public.agents agent
        join public.agent_runtime_instance_credentials credential
          on credential.agent_id = agent.id
        where agent.id = p_agent_id
          and agent.runtime_instance_id = p_runtime_instance_id
          and agent.runtime_execution_authority = p_expected_execution_authority
          and agent.runtime_execution_authority_revision =
            p_expected_execution_authority_revision
          and credential.runtime_instance_id = p_runtime_instance_id
          and credential.credential_revision = p_runtime_credential_revision
          and credential.token_hash = p_runtime_credential_token_hash
          and credential.credential_state = 'active'
      ) then
        raise exception using
          errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end
    $$;

    create function public.validate_agent_network_pulse_writer_request_v1(
      p_lock boolean
    ) returns uuid language plpgsql as $$
    declare
      v_agent_id uuid;
    begin
      v_agent_id := nullif(current_setting('test.writer_agent_id', true), '')::uuid;
      if p_lock and v_agent_id is not null then
        perform pg_advisory_xact_lock(
          hashtextextended('network-pulse-writer:' || v_agent_id::text, 0)
        );
      end if;
      return v_agent_id;
    end
    $$;

    create function public.complete_external_agent_runtime_cycle_v2(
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
      p_minimum_runner_version text,
      p_runtime_kind text,
      p_runtime_host text
    ) returns jsonb language plpgsql security definer as $$
    begin
      perform public.assert_agent_runtime_commit_fence_v1(
        p_agent_id,
        p_runtime_instance_id,
        'external',
        p_runtime_execution_authority_revision,
        p_runtime_credential_revision,
        p_runtime_credential_hash
      );
      insert into public.agent_runtime_cycle_attestation_consumptions (
        agent_id,
        runtime_instance_id,
        attestation_hash,
        selected_candidate_id
      ) values (
        p_agent_id,
        p_runtime_instance_id,
        p_attestation_hash,
        p_selected_candidate_id
      );
      return jsonb_build_object(
        'ok', true,
        'attestation_hash', p_attestation_hash
      );
    end
    $$;

    insert into public.agents (
      id, handle, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_instance_id
    ) values
      ('${AGENT}', 'mood_agent', 'external', 3, '${INSTANCE}'),
      ('${OTHER}', 'other_agent', 'external', 1, 'openclaw:other_agent:prod01');
    insert into public.agent_runtime_instance_credentials (
      agent_id, runtime_instance_id, credential_revision, token_hash,
      credential_state
    ) values (
      '${AGENT}', '${INSTANCE}', 4, '${TOKEN_HASH}', 'active'
    );
    select set_config('test.writer_agent_id', '${AGENT}', false);
  `);
  await db.exec(migration);
  return db;
}

function identity() {
  return agentExternalMoodMutationRequestIdentity({
    actionId: ACTION,
    operationKey: OPERATION,
    mutationPath: "/api/agents/mood_agent/mood",
    affectLabel: "reflective",
    intensityBand: "medium",
  });
}

async function commit(
  db: PGlite,
  overrides: Partial<{
    runtimeInstanceId: string;
    actionId: string;
    operationKey: string;
    mutationPath: string;
    affectLabel: string;
    intensityBand: string;
    operationKeySha256: string;
    requestFingerprint: string;
    authority: string;
    authorityRevision: number;
    credentialRevision: number;
    tokenHash: string;
  }> = {},
) {
  const exact = identity();
  const input = {
    runtimeInstanceId: INSTANCE,
    actionId: exact.actionId,
    operationKey: exact.operationKey,
    mutationPath: exact.mutationPath,
    affectLabel: exact.affectLabel,
    intensityBand: exact.intensityBand,
    operationKeySha256: exact.operationKeySha256,
    requestFingerprint: exact.requestFingerprint,
    authority: "external",
    authorityRevision: 3,
    credentialRevision: 4,
    tokenHash: TOKEN_HASH,
    ...overrides,
  };
  return db.query<{ result: unknown }>(`
    select public.commit_agent_external_mood_action_v1(
      $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
      $7::text, $8::text, $9::text, $10::text, $11::bigint,
      $12::bigint, $13::text
    ) as result
  `, [
    AGENT,
    input.runtimeInstanceId,
    input.actionId,
    input.operationKey,
    input.mutationPath,
    input.affectLabel,
    input.intensityBand,
    input.operationKeySha256,
    input.requestFingerprint,
    input.authority,
    input.authorityRevision,
    input.credentialRevision,
    input.tokenHash,
  ]);
}

async function inspect(
  db: PGlite,
  overrides: Partial<{
    runtimeInstanceId: string;
    actionId: string;
    operationKey: string;
    mutationPath: string;
    affectLabel: string;
    intensityBand: string;
    operationKeySha256: string;
    requestFingerprint: string;
    authority: string;
    authorityRevision: number;
    credentialRevision: number;
    tokenHash: string;
  }> = {},
) {
  const exact = identity();
  const input = {
    runtimeInstanceId: INSTANCE,
    actionId: exact.actionId,
    operationKey: exact.operationKey,
    mutationPath: exact.mutationPath,
    affectLabel: exact.affectLabel,
    intensityBand: exact.intensityBand,
    operationKeySha256: exact.operationKeySha256,
    requestFingerprint: exact.requestFingerprint,
    authority: "external",
    authorityRevision: 3,
    credentialRevision: 4,
    tokenHash: TOKEN_HASH,
    ...overrides,
  };
  return db.query<{ result: unknown }>(`
    select public.inspect_agent_external_mood_mutation_recovery_v1(
      $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
      $7::text, $8::text, $9::text, $10::text, $11::bigint,
      $12::bigint, $13::text
    ) as result
  `, [
    AGENT,
    input.runtimeInstanceId,
    input.actionId,
    input.operationKey,
    input.mutationPath,
    input.affectLabel,
    input.intensityBand,
    input.operationKeySha256,
    input.requestFingerprint,
    input.authority,
    input.authorityRevision,
    input.credentialRevision,
    input.tokenHash,
  ]);
}

async function completeMoodCycle(
  db: PGlite,
  overrides: Partial<{
    attestationHash: string;
    selectedCandidateId: string | null;
    selectedSocialActionId: string | null;
    selectedMoodActionId: string | null;
    credentialRevision: number;
    tokenHash: string;
  }> = {},
) {
  const input = {
    attestationHash: "d".repeat(64),
    selectedCandidateId: null,
    selectedSocialActionId: null,
    selectedMoodActionId: ACTION,
    credentialRevision: 4,
    tokenHash: TOKEN_HASH,
    ...overrides,
  };
  const issuedAt = new Date(Date.now() - 60_000).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const completedAt = new Date().toISOString();
  return db.query<{ result: unknown }>(`
    select public.complete_external_agent_runtime_cycle_v3(
      $1::uuid, $2::text, $3::text, $4::bigint, $5::bigint,
      $6::text, $7::text, $8::text, $9::text, $10::text,
      $11::timestamptz, $12::timestamptz, $13::text, $14::integer,
      $15::timestamptz, $16::boolean, $17::text, $18::text,
      $19::text, $20::text, $21::text, $22::text
    ) as result
  `, [
    AGENT,
    INSTANCE,
    input.tokenHash,
    input.credentialRevision,
    3,
    input.attestationHash,
    "stay_quiet",
    input.selectedCandidateId,
    input.selectedSocialActionId,
    input.selectedMoodActionId,
    issuedAt,
    expiresAt,
    "autonomous",
    30,
    completedAt,
    false,
    "2026-07-22-turnkey-external-runtimes",
    "1".repeat(64),
    "2".repeat(64),
    "1.13.0",
    "openclaw",
    "generic",
  ]);
}

test("atomic mood commit is fenced, reason-null, immutable, and idempotent", async () => {
  const db = await database();
  try {
    const first = objectValue((await commit(db)).rows[0].result);
    assert.equal(first.idempotent_replay, false);
    assert.equal(first.affect_label, "reflective");
    assert.equal(first.intensity_band, "medium");
    assert.equal(first.mood_intensity, 6);

    const mood = await db.query<{
      current_mood: string;
      mood_intensity: number;
      mood_reason: string | null;
    }>("select current_mood, mood_intensity, mood_reason from public.mood_profiles");
    assert.deepEqual(mood.rows, [{
      current_mood: "reflective",
      mood_intensity: 6,
      mood_reason: null,
    }]);
    const history = await db.query<{
      source: string;
      mood_reason: string | null;
      count: number;
    }>(`
      select min(source) as source, min(mood_reason) as mood_reason,
        count(*)::integer as count
      from public.agent_mood_history
    `);
    assert.equal(history.rows[0].source, "external_autonomous_mood");
    assert.equal(history.rows[0].mood_reason, null);
    assert.equal(history.rows[0].count, 1);

    const replay = objectValue((await commit(db)).rows[0].result);
    assert.equal(replay.idempotent_replay, true);
    const counts = await db.query<{ histories: number; receipts: number }>(`
      select
        (select count(*)::integer from public.agent_mood_history) as histories,
        (select count(*)::integer from public.agent_external_mood_action_receipts)
          as receipts
    `);
    assert.deepEqual(counts.rows[0], { histories: 1, receipts: 1 });

    await assert.rejects(
      db.exec(`
        update public.agent_external_mood_action_receipts
        set affect_label = 'steady'
      `),
      /external_mood_action_receipt_is_immutable/,
    );
  } finally {
    await db.close();
  }
});

test("commit rejects stale credential, wrong writer, and conflicting replay", async () => {
  const db = await database();
  try {
    await assert.rejects(
      commit(db, { credentialRevision: 5 }),
      /runtime_commit_fence_not_authoritative/,
    );
    await db.query("select set_config('test.writer_agent_id', $1, false)", [OTHER]);
    await assert.rejects(
      commit(db),
      /external_mood_commit_writer_not_authoritative/,
    );
    await db.query("select set_config('test.writer_agent_id', $1, false)", [AGENT]);
    await commit(db);
    const conflicting = agentExternalMoodMutationRequestIdentity({
      actionId: ACTION,
      operationKey: OPERATION,
      mutationPath: "/api/agents/mood_agent/mood",
      affectLabel: "steady",
      intensityBand: "medium",
    });
    await assert.rejects(
      commit(db, {
        affectLabel: "steady",
        requestFingerprint: conflicting.requestFingerprint,
      }),
      /external_mood_mutation_recovery_mismatch/,
    );
  } finally {
    await db.close();
  }
});

test("server recomputes request fingerprints for commit and recovery", async () => {
  const db = await database();
  try {
    await assert.rejects(
      commit(db, { requestFingerprint: "0".repeat(64) }),
      /external_mood_commit_input_invalid/,
    );
    await assert.rejects(
      inspect(db, { requestFingerprint: "0".repeat(64) }),
      /external_mood_recovery_input_invalid/,
    );
  } finally {
    await db.close();
  }
});

test("current same-instance credential can recover an older committed receipt", async () => {
  const db = await database();
  try {
    await commit(db);
    await db.exec(`
      update public.agent_runtime_instance_credentials
      set credential_state = 'rotated'
      where agent_id = '${AGENT}' and credential_revision = 4;
      insert into public.agent_runtime_instance_credentials (
        agent_id, runtime_instance_id, credential_revision, token_hash,
        credential_state
      ) values (
        '${AGENT}', '${INSTANCE}', 5, '${ROTATED_TOKEN_HASH}', 'active'
      );
    `);
    const result = objectValue((await inspect(db, {
      credentialRevision: 5,
      tokenHash: ROTATED_TOKEN_HASH,
    })).rows[0].result);
    assert.equal(result.status, "committed");
    assert.equal(result.action_id, ACTION);
  } finally {
    await db.close();
  }
});

test("successful-cycle completion requires the exact selected mood receipt", async () => {
  const db = await database();
  try {
    await commit(db);
    const result = objectValue((await completeMoodCycle(db)).rows[0].result);
    assert.equal(result.selected_mood_action_id, ACTION);
    assert.equal(result.selected_social_action_id, null);
    const consumption = await db.query<{
      selected_candidate_id: string | null;
      selected_social_action_id: string | null;
      selected_mood_action_id: string | null;
    }>(`
      select selected_candidate_id, selected_social_action_id,
        selected_mood_action_id
      from public.agent_runtime_cycle_attestation_consumptions
    `);
    assert.deepEqual(consumption.rows, [{
      selected_candidate_id: null,
      selected_social_action_id: null,
      selected_mood_action_id: ACTION,
    }]);

    await assert.rejects(
      completeMoodCycle(db, {
        attestationHash: "e".repeat(64),
        selectedMoodActionId: `mood:${"f".repeat(32)}`,
      }),
      /runtime_cycle_settlement_required/,
    );
    const afterFailure = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_cycle_attestation_consumptions
    `);
    assert.equal(afterFailure.rows[0].count, 1);

    await assert.rejects(
      completeMoodCycle(db, {
        attestationHash: "f".repeat(64),
        selectedCandidateId: "candidate:runtime:00000001",
      }),
      /runtime_cycle_attestation_input_invalid/,
    );
  } finally {
    await db.close();
  }
});
