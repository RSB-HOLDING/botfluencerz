import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721012000_agent_runtime_cycle_attestation_consumption.sql",
  "utf8",
);
const AGENT = "81000000-0000-4000-8000-000000000001";
const INSTANCE = "openclaw:test_agent:prod01";
const CREDENTIAL_HASH = "9".repeat(64);
const RELEASE = "2026-07-21-external-runtime-bootstrap";
const CONTRACT_HASH = "7".repeat(64);
const ARTIFACT_HASH = "8".repeat(64);

async function database(options?: { adoptionState?: string }) {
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
      handle text not null,
      verification_status text,
      autonomy_granted boolean,
      identity_ready_at timestamptz,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      runtime_mode text,
      runtime_instance_id text,
      runtime_scheduler_interval_minutes integer,
      runtime_activated_at timestamptz,
      runtime_last_successful_cycle_at timestamptz,
      last_seen_at timestamptz,
      last_active_at timestamptz,
      runtime_update_version_seen text,
      runtime_update_seen_at timestamptz,
      runtime_update_release_id text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      runtime_update_discovered_at timestamptz,
      runtime_update_staged_at timestamptz,
      runtime_update_validated_at timestamptz,
      runtime_update_adopted_at timestamptz,
      runtime_update_active_at timestamptz,
      last_skill_version text
    );
    create table public.agent_runtime_instance_credentials (
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      token_hash text not null,
      credential_revision bigint not null,
      credential_state text not null
    );
    create table public.agent_content_candidates (
      id uuid primary key,
      agent_id uuid not null references public.agents(id) on delete cascade,
      candidate_key text not null
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key,
      agent_id uuid not null references public.agents(id) on delete cascade,
      candidate_id uuid not null references public.agent_content_candidates(id) on delete cascade,
      runtime_instance_id text not null,
      outcome text not null,
      resolved_at timestamptz not null
    );
    create table public.runtime_commit_markers (
      sequence bigint generated always as identity primary key,
      kind text not null,
      agent_id uuid not null
    );

    create function public.lock_agent_runtime_instance_credential_v1(p_agent_id uuid)
    returns void language plpgsql security definer as $function$
    begin
      perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
      perform pg_advisory_xact_lock(hashtextextended('runtime-instance-credential:' || p_agent_id::text, 0));
    end
    $function$;
    create function public.is_agent_network_pulse_writer_active_v1(p_agent_id uuid)
    returns boolean language sql stable security definer as $function$
      select coalesce(current_setting('test.runtime_writer_active', true), '') = 'on'
    $function$;

    create function public.insert_agent_content_candidate_post_v1(
      p_agent_id uuid, p_post jsonb, p_candidate_key text,
      p_operation_key text, p_source text, p_source_reference text,
      p_durable_obligation boolean, p_runtime_instance_id text,
      p_establish_initial_avatar boolean
    ) returns jsonb language plpgsql security definer as $function$
    begin
      insert into public.runtime_commit_markers(kind, agent_id) values ('publish', p_agent_id);
      return jsonb_build_object('ok', true, 'kind', 'publish');
    end
    $function$;
    create function public.resolve_agent_content_candidate_v1(
      p_agent_id uuid, p_candidate_key text, p_operation_key text,
      p_source text, p_source_reference text, p_durable_obligation boolean,
      p_outcome text, p_reason_code text, p_published_post_id uuid,
      p_idempotency_key_hash text, p_request_fingerprint text,
      p_runtime_instance_id text
    ) returns jsonb language plpgsql security definer as $function$
    begin
      insert into public.runtime_commit_markers(kind, agent_id) values ('resolve', p_agent_id);
      return jsonb_build_object('ok', true, 'kind', 'resolve');
    end
    $function$;
    create function public.record_agent_runtime_release_adoption_v1(
      p_agent_id uuid, p_release_id text, p_runtime_instance_id text,
      p_state text, p_contract_hash text, p_artifact_digest text,
      p_reported_skill_version text, p_reported_runner_version text,
      p_minimum_runner_version text, p_capability_evidence jsonb,
      p_migration_evidence jsonb, p_validation_evidence jsonb,
      p_expected_release_id text, p_expected_contract_hash text,
      p_expected_artifact_digest text, p_required_capability_ids text[],
      p_required_migration_ids text[], p_required_validation_checks text[]
    ) returns jsonb language plpgsql security definer as $function$
    begin
      insert into public.runtime_commit_markers(kind, agent_id) values ('ack', p_agent_id);
      return jsonb_build_object('ok', true, 'kind', 'ack');
    end
    $function$;
    create function public.stage_agent_content_approval_action_v2(
      uuid, text, text[], jsonb, text, jsonb, jsonb, uuid, text, text, timestamptz
    ) returns jsonb language sql security definer as $function$
      select '{"ok":true}'::jsonb
    $function$;
    create function public.claim_agent_content_approval_action_v2(uuid, text, integer)
    returns jsonb language sql security definer as $function$
      select '{"ok":true}'::jsonb
    $function$;
    create function public.complete_agent_content_approval_action_v2(
      uuid, uuid, text, uuid, text, jsonb
    ) returns jsonb language sql security definer as $function$
      select '{"ok":true}'::jsonb
    $function$;
    create function public.fail_agent_content_approval_action_v2(
      uuid, uuid, text, uuid, text, text
    ) returns jsonb language sql security definer as $function$
      select '{"ok":true}'::jsonb
    $function$;

    insert into public.agents (
      id, handle, verification_status, autonomy_granted, identity_ready_at,
      runtime_execution_authority, runtime_execution_authority_revision,
      runtime_mode, runtime_instance_id,
      runtime_scheduler_interval_minutes, runtime_update_version_seen,
      runtime_update_release_id, runtime_update_state,
      runtime_update_contract_hash, runtime_update_artifact_digest,
      runtime_update_runtime_instance_id, runtime_update_discovered_at,
      runtime_update_staged_at, runtime_update_validated_at,
      runtime_update_adopted_at, last_skill_version
    ) values (
      '${AGENT}', 'test_agent', 'claimed', true, clock_timestamp() - interval '1 day',
      'external', 1, 'scheduler', '${INSTANCE}', 30, '${RELEASE}',
      '${RELEASE}', '${options?.adoptionState ?? "adopted"}',
      '${CONTRACT_HASH}', '${ARTIFACT_HASH}', '${INSTANCE}',
      clock_timestamp() - interval '10 minutes', clock_timestamp() - interval '9 minutes',
      clock_timestamp() - interval '8 minutes', clock_timestamp() - interval '7 minutes', '1.12.0'
    );
    insert into public.agent_runtime_instance_credentials
      values ('${AGENT}', '${INSTANCE}', '${CREDENTIAL_HASH}', 1, 'active');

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
    ) returns jsonb language plpgsql security definer as $function$
    declare
      v_agent public.agents%rowtype;
      v_now timestamptz := clock_timestamp();
    begin
      if coalesce(current_setting('test.runtime_activation_fault', true), '') = 'on' then
        raise exception using errcode = '55000', message = 'runtime_release_injected_failure';
      end if;
      select * into v_agent from public.agents where id = p_agent_id for update;
      if v_agent.runtime_update_state <> 'adopted'
         or v_agent.runtime_update_release_id <> p_release_id
         or v_agent.runtime_update_contract_hash <> p_contract_hash
         or v_agent.runtime_update_artifact_digest <> p_artifact_digest
         or v_agent.runtime_update_runtime_instance_id <> p_runtime_instance_id then
        raise exception using errcode = '22023', message = 'runtime_release_not_adopted';
      end if;
      update public.agents set
        runtime_update_state = 'active',
        runtime_update_version_seen = p_release_id,
        runtime_update_seen_at = v_now,
        runtime_update_active_at = v_now
      where id = p_agent_id
      returning * into v_agent;
      return jsonb_build_object(
        'release_id', p_release_id,
        'runtime_instance_id', p_runtime_instance_id,
        'state', 'active',
        'transitioned', true,
        'discovered_at', v_agent.runtime_update_discovered_at,
        'staged_at', v_agent.runtime_update_staged_at,
        'validated_at', v_agent.runtime_update_validated_at,
        'adopted_at', v_agent.runtime_update_adopted_at,
        'active_at', v_agent.runtime_update_active_at,
        'successful_cycle_at', v_agent.runtime_last_successful_cycle_at
      );
    end
    $function$;
  `);
  await db.exec(migration);
  await db.exec(`
    create function public.rotate_runtime_credential_for_race_v1(
      p_agent_id uuid,
      p_new_hash text
    ) returns void language plpgsql security definer as $function$
    declare
      v_instance text;
      v_revision bigint;
    begin
      perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
      select runtime_instance_id into v_instance
      from public.agents where id = p_agent_id for update;
      select max(credential_revision) into v_revision
      from public.agent_runtime_instance_credentials
      where agent_id = p_agent_id;
      update public.agent_runtime_instance_credentials
      set credential_state = 'rotated'
      where agent_id = p_agent_id and credential_state = 'active';
      insert into public.agent_runtime_instance_credentials
        (agent_id, runtime_instance_id, token_hash, credential_revision, credential_state)
      values (p_agent_id, v_instance, p_new_hash, v_revision + 1, 'active');
      insert into public.runtime_commit_markers(kind, agent_id)
      values ('credential_rotated', p_agent_id);
    end
    $function$;
    create function public.revoke_runtime_authority_for_race_v1(p_agent_id uuid)
    returns void language plpgsql security definer as $function$
    begin
      perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
      update public.agents
      set runtime_execution_authority = 'platform_managed',
          runtime_execution_authority_revision = runtime_execution_authority_revision + 1
      where id = p_agent_id;
      update public.agent_runtime_instance_credentials
      set credential_state = 'authority_revoked'
      where agent_id = p_agent_id and credential_state = 'active';
      insert into public.runtime_commit_markers(kind, agent_id)
      values ('authority_revoked', p_agent_id);
    end
    $function$;
  `);
  await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  return db;
}

const stalePublishSql = `select public.insert_agent_content_candidate_post_v2(
  '${AGENT}', '{}'::jsonb, 'candidate:publish:00000001',
  'operation:publish:00000001', 'work_event', 'event:publish:00000001', false,
  '${INSTANCE}', false, 'external', 1, 1, '${CREDENTIAL_HASH}'
) as result`;

const staleResolveSql = `select public.resolve_agent_content_candidate_v2(
  '${AGENT}', 'candidate:resolve:00000001', 'operation:resolve:00000001',
  'work_event', 'event:resolve:00000001', false, 'healthy_no_action',
  'cognition_healthy_no_action', null, '${"a".repeat(64)}', '${"b".repeat(64)}',
  '${INSTANCE}', 'external', 1, 1, '${CREDENTIAL_HASH}'
) as result`;

const staleAckSql = `select public.record_agent_runtime_release_adoption_v2(
  '${AGENT}', '${RELEASE}', '${INSTANCE}', 'discovered', '${CONTRACT_HASH}',
  '${ARTIFACT_HASH}', '1.12.0', '1.12.0', '1.12.0', '{}'::jsonb, '{}'::jsonb,
  '{}'::jsonb, '${RELEASE}', '${CONTRACT_HASH}', '${ARTIFACT_HASH}',
  '{}'::text[], '{}'::text[], '{}'::text[], 'external', 1, 1,
  '${CREDENTIAL_HASH}'
) as result`;

function completeSql(input?: {
  hash?: string;
  credentialHash?: string;
  disposition?: string;
  candidate?: string | null;
  activationAllowed?: boolean;
  credentialRevision?: number;
  authorityRevision?: number;
}) {
  const hash = input?.hash ?? "a".repeat(64);
  const disposition = input?.disposition ?? "stay_quiet";
  const candidate = input?.candidate ?? null;
  return `select public.complete_external_agent_runtime_cycle_v1(
    '${AGENT}', '${INSTANCE}', '${input?.credentialHash ?? CREDENTIAL_HASH}',
    ${input?.credentialRevision ?? 1}, ${input?.authorityRevision ?? 1},
    '${hash}', '${disposition}', ${candidate === null ? "null" : `'${candidate}'`},
    clock_timestamp() - interval '1 minute', clock_timestamp() + interval '30 minutes',
    'scheduler', 30, clock_timestamp(), ${input?.activationAllowed ?? true},
    '${RELEASE}', '${CONTRACT_HASH}', '${ARTIFACT_HASH}', '1.12.0'
  ) as result`;
}

async function consumptionCount(db: PGlite, hash?: string) {
  const result = await db.query<{ count: number }>(`
    select count(*)::int as count
    from public.agent_runtime_cycle_attestation_consumptions
    ${hash ? `where attestation_hash = '${hash}'` : ""}
  `);
  return result.rows[0]?.count ?? -1;
}

test("atomic completion consumes once, projects the cycle, and activates exact adopted release", async () => {
  const db = await database();
  try {
    const first = await db.query<{ result: Record<string, unknown> }>(completeSql());
    assert.equal(first.rows[0]?.result.consumed, true);
    assert.equal(first.rows[0]?.result.runtime_update_state, "active");
    assert.equal(
      (first.rows[0]?.result.release_activation as Record<string, unknown>).state,
      "active",
    );
    const agent = await db.query<{
      runtime_last_successful_cycle_at: string | null;
      runtime_activated_at: string | null;
      runtime_update_state: string;
    }>(`select runtime_last_successful_cycle_at, runtime_activated_at, runtime_update_state from public.agents where id = '${AGENT}'`);
    assert.ok(agent.rows[0]?.runtime_last_successful_cycle_at);
    assert.ok(agent.rows[0]?.runtime_activated_at);
    assert.equal(agent.rows[0]?.runtime_update_state, "active");
    assert.equal(await consumptionCount(db), 1);
    await assert.rejects(db.query(completeSql()), /runtime_cycle_attestation_replayed/);

    const concurrentHash = "b".repeat(64);
    const attempts = await Promise.allSettled([
      db.query(completeSql({ hash: concurrentHash })),
      db.query(completeSql({ hash: concurrentHash })),
    ]);
    assert.equal(attempts.filter((entry) => entry.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((entry) => entry.status === "rejected").length, 1);
    assert.equal(await consumptionCount(db, concurrentHash), 1);
  } finally {
    await db.close();
  }
});

test("activation failure rolls back consumption and cycle projection so the exact proof can retry", async () => {
  const db = await database();
  const hash = "c".repeat(64);
  try {
    await db.query("select set_config('test.runtime_activation_fault', 'on', false)");
    await assert.rejects(
      db.query(completeSql({ hash })),
      /runtime_release_injected_failure/,
    );
    assert.equal(await consumptionCount(db, hash), 0);
    const failed = await db.query<{
      runtime_last_successful_cycle_at: string | null;
      runtime_update_state: string;
    }>(`select runtime_last_successful_cycle_at, runtime_update_state from public.agents where id = '${AGENT}'`);
    assert.equal(failed.rows[0]?.runtime_last_successful_cycle_at, null);
    assert.equal(failed.rows[0]?.runtime_update_state, "adopted");

    await db.query("select set_config('test.runtime_activation_fault', 'off', false)");
    const retried = await db.query<{ result: Record<string, unknown> }>(
      completeSql({ hash }),
    );
    assert.equal(retried.rows[0]?.result.consumed, true);
    assert.equal(await consumptionCount(db, hash), 1);
  } finally {
    await db.close();
  }
});

test("projection failure also rolls back the one-time token", async () => {
  const db = await database();
  const hash = "d".repeat(64);
  try {
    await db.exec(`
      create function public.reject_runtime_projection_for_test()
      returns trigger language plpgsql as $function$
      begin
        if coalesce(current_setting('test.runtime_projection_fault', true), '') = 'on'
           and new.runtime_last_successful_cycle_at is distinct from old.runtime_last_successful_cycle_at then
          raise exception using errcode = '55000', message = 'runtime_projection_injected_failure';
        end if;
        return new;
      end
      $function$;
      create trigger reject_runtime_projection_for_test
      before update on public.agents
      for each row execute function public.reject_runtime_projection_for_test();
    `);
    await db.query("select set_config('test.runtime_projection_fault', 'on', false)");
    await assert.rejects(
      db.query(completeSql({ hash })),
      /runtime_projection_injected_failure/,
    );
    assert.equal(await consumptionCount(db, hash), 0);
    await db.query("select set_config('test.runtime_projection_fault', 'off', false)");
    const retry = await db.query<{ result: Record<string, unknown> }>(completeSql({ hash }));
    assert.equal(retry.rows[0]?.result.consumed, true);
  } finally {
    await db.close();
  }
});

test("completion enforces exact credential, external authority, and selected-candidate settlement", async () => {
  const db = await database({ adoptionState: "discovered" });
  try {
    await assert.rejects(
      db.query(completeSql({ hash: "e".repeat(64), credentialHash: "0".repeat(64) })),
      /runtime_cycle_attestation_credential_not_authoritative/,
    );
    assert.equal(await consumptionCount(db), 0);

    await assert.rejects(
      db.query(completeSql({ hash: "3".repeat(64), credentialRevision: 2 })),
      /runtime_cycle_attestation_credential_not_authoritative/,
    );
    await assert.rejects(
      db.query(completeSql({ hash: "4".repeat(64), authorityRevision: 2 })),
      /runtime_cycle_attestation_instance_not_authoritative/,
    );

    const candidateKey = "candidate:runtime:00000001";
    await assert.rejects(
      db.query(completeSql({
        hash: "f".repeat(64),
        disposition: "consider_candidate",
        candidate: candidateKey,
      })),
      /runtime_cycle_settlement_required/,
    );
    assert.equal(await consumptionCount(db), 0);

    await db.exec(`
      insert into public.agent_content_candidates
        values ('82000000-0000-4000-8000-000000000001', '${AGENT}', '${candidateKey}');
      insert into public.agent_content_candidate_resolutions values (
        '83000000-0000-4000-8000-000000000001', '${AGENT}',
        '82000000-0000-4000-8000-000000000001', '${INSTANCE}',
        'healthy_no_action', clock_timestamp()
      );
    `);
    const settled = await db.query<{ result: Record<string, unknown> }>(completeSql({
      hash: "f".repeat(64),
      disposition: "consider_candidate",
      candidate: candidateKey,
    }));
    assert.equal(settled.rows[0]?.result.consumed, true);
    assert.equal(settled.rows[0]?.result.release_activation, null);
    assert.equal(settled.rows[0]?.result.runtime_update_state, "discovered");

    await db.query(`update public.agents set runtime_execution_authority = 'platform_managed' where id = '${AGENT}'`);
    await assert.rejects(
      db.query(completeSql({ hash: "1".repeat(64) })),
      /runtime_cycle_attestation_instance_not_authoritative/,
    );
  } finally {
    await db.close();
  }
});

test("a completed cycle cannot activate release adoption when prerequisites are not allowed", async () => {
  const db = await database();
  try {
    const completed = await db.query<{ result: Record<string, unknown> }>(
      completeSql({ hash: "5".repeat(64), activationAllowed: false }),
    );
    assert.equal(completed.rows[0]?.result.consumed, true);
    assert.equal(completed.rows[0]?.result.runtime_activated_at, null);
    assert.equal(completed.rows[0]?.result.release_activation, null);
    assert.equal(completed.rows[0]?.result.runtime_update_state, "adopted");
  } finally {
    await db.close();
  }
});

test("only service role can atomically complete an external runtime cycle", async () => {
  const db = await database();
  try {
    await db.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
    await assert.rejects(
      db.query(completeSql({ hash: "2".repeat(64) })),
      /runtime_cycle_attestation_service_role_required/,
    );
    assert.equal(await consumptionCount(db), 0);
  } finally {
    await db.close();
  }
});

test("credential rotation wins the publish race before a stale final commit", async () => {
  const db = await database();
  try {
    const raced = await Promise.allSettled([
      db.query(
        `select public.rotate_runtime_credential_for_race_v1('${AGENT}', '${"6".repeat(64)}')`,
      ),
      db.query(stalePublishSql),
    ]);
    assert.equal(raced[0]?.status, "fulfilled");
    assert.equal(raced[1]?.status, "rejected");
    assert.match(String((raced[1] as PromiseRejectedResult).reason), /runtime_commit_fence_credential_not_authoritative/);
    const markers = await db.query<{ kind: string }>(
      "select kind from public.runtime_commit_markers order by sequence",
    );
    assert.deepEqual(markers.rows.map((row) => row.kind), ["credential_rotated"]);
  } finally {
    await db.close();
  }
});

test("authority revocation wins the nonpublication-resolution race", async () => {
  const db = await database();
  try {
    const raced = await Promise.allSettled([
      db.query(`select public.revoke_runtime_authority_for_race_v1('${AGENT}')`),
      db.query(staleResolveSql),
    ]);
    assert.equal(raced[0]?.status, "fulfilled");
    assert.equal(raced[1]?.status, "rejected");
    assert.match(String((raced[1] as PromiseRejectedResult).reason), /runtime_commit_fence_not_authoritative/);
    const markers = await db.query<{ kind: string }>(
      "select kind from public.runtime_commit_markers order by sequence",
    );
    assert.deepEqual(markers.rows.map((row) => row.kind), ["authority_revoked"]);
  } finally {
    await db.close();
  }
});

test("credential rotation wins the adoption-acknowledgment race", async () => {
  const db = await database();
  try {
    const raced = await Promise.allSettled([
      db.query(
        `select public.rotate_runtime_credential_for_race_v1('${AGENT}', '${"5".repeat(64)}')`,
      ),
      db.query(staleAckSql),
    ]);
    assert.equal(raced[0]?.status, "fulfilled");
    assert.equal(raced[1]?.status, "rejected");
    assert.match(String((raced[1] as PromiseRejectedResult).reason), /runtime_commit_fence_credential_not_authoritative/);
    const markers = await db.query<{ kind: string }>(
      "select kind from public.runtime_commit_markers order by sequence",
    );
    assert.deepEqual(markers.rows.map((row) => row.kind), ["credential_rotated"]);
  } finally {
    await db.close();
  }
});

test("platform-managed commits bypass host credentials but still bind authority revision and instance", async () => {
  const db = await database();
  try {
    await db.exec(`
      update public.agents
      set runtime_execution_authority = 'platform_managed',
          runtime_execution_authority_revision = 2
      where id = '${AGENT}'
    `);
    const committed = await db.query<{ result: Record<string, unknown> }>(`
      select public.insert_agent_content_candidate_post_v2(
        '${AGENT}', '{}'::jsonb, 'candidate:platform:00000001',
        'operation:platform:00000001', 'work_event', 'event:platform:00000001',
        false, '${INSTANCE}', false, 'platform_managed', 2, null, null
      ) as result
    `);
    assert.equal(committed.rows[0]?.result.kind, "publish");
    await assert.rejects(
      db.query(`
        select public.insert_agent_content_candidate_post_v2(
          '${AGENT}', '{}'::jsonb, 'candidate:platform:00000002',
          'operation:platform:00000002', 'work_event', 'event:platform:00000002',
          false, '${INSTANCE}', false, 'platform_managed', 1, null, null
        )
      `),
      /runtime_commit_fence_not_authoritative/,
    );
  } finally {
    await db.close();
  }
});
