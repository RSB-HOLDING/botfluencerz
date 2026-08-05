import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260721011000_agent_runtime_instance_credentials.sql",
  "utf8",
);

const AGENT_A = "10000000-0000-4000-8000-000000000001";
const AGENT_B = "10000000-0000-4000-8000-000000000002";
const AGENT_C = "10000000-0000-4000-8000-000000000003";
const OPERATOR_A = "20000000-0000-4000-8000-000000000001";
const OPERATOR_B = "20000000-0000-4000-8000-000000000002";
const INSTANCE_A = "openclaw:agent_a:prod01";
const INSTANCE_A_2 = "openclaw:agent_a:prod02";
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_3 = "3".repeat(64);

function jsonResult(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

async function newDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text
      language sql stable as $$ select 'service_role'::text $$;
    create table public.agents (
      id uuid primary key,
      owner_id uuid,
      runtime_execution_authority text not null default 'external',
      runtime_mode text,
      runtime_instance_id text,
      runtime_scheduler_interval_minutes integer,
      runtime_activated_at timestamptz,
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
      runtime_update_active_at timestamptz,
      writer_active boolean not null default false
    );
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      release_id text not null,
      runtime_instance_id text not null,
      state text not null,
      active_at timestamptz
    );
    create function public.is_agent_network_pulse_writer_active_v1(p_agent_id uuid)
    returns boolean language sql stable as $$
      select coalesce((select writer_active from public.agents where id = p_agent_id), false)
    $$;
  `);
  await db.exec(migration);
  await db.exec(`
    insert into public.agents (id, owner_id, runtime_execution_authority) values
      ('${AGENT_A}', '${OPERATOR_A}', 'external'),
      ('${AGENT_B}', '${OPERATOR_A}', 'external'),
      ('${AGENT_C}', '${OPERATOR_A}', 'external');
  `);
  return db;
}

test("runtime credential SQL binds once, exact-replays, and rejects conflicts or hash reuse", async () => {
  const db = await newDatabase();
  try {
    const first = await db.query<{ result: unknown }>(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5) as result",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    assert.deepEqual(jsonResult(first.rows[0].result), {
      ok: true,
      bound: true,
      replayed: false,
      projection_repaired: false,
      agent_id: AGENT_A,
      runtime_instance_id: INSTANCE_A,
      runtime_mode: "scheduler",
      runtime_scheduler_interval_minutes: 30,
      credential_revision: 1,
      credential_state: "active",
      bound_at: jsonResult(first.rows[0].result).bound_at,
    });

    const replay = await db.query<{ result: unknown }>(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5) as result",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    assert.equal(jsonResult(replay.rows[0].result).replayed, true);
    assert.equal(JSON.stringify(replay.rows[0].result).includes(HASH_1), false);

    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_A, INSTANCE_A_2, HASH_2, "scheduler", 30],
      ),
      /runtime_instance_credential_projection_conflict/,
    );
    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_B, "openclaw:agent_b:prod01", HASH_1, "scheduler", 30],
      ),
      /runtime_instance_credential_token_reused/,
    );

    const stored = await db.query<{
      runtime_instance_id: string;
      credential_revision: number;
      credential_state: string;
      token_hash: string;
    }>(`
      select runtime_instance_id, credential_revision, credential_state, token_hash
      from public.agent_runtime_instance_credentials
      where agent_id = '${AGENT_A}'
    `);
    assert.deepEqual(stored.rows, [{
      runtime_instance_id: INSTANCE_A,
      credential_revision: 1,
      credential_state: "active",
      token_hash: HASH_1,
    }]);
  } finally {
    await db.close();
  }
});

test("first bind rolls back credential and projection on a post-insert fault, then exact retry heals only missing projection", async () => {
  const db = await newDatabase();
  try {
    await db.exec(`
      create function public.inject_runtime_projection_failure_v1()
      returns trigger language plpgsql as $function$
      begin
        if current_setting('botfluencerz.test_runtime_bind_post_insert_failure', true) = 'on' then
          raise exception using errcode = '40001', message = 'injected_runtime_bind_post_insert_failure';
        end if;
        return new;
      end;
      $function$;
      create trigger inject_runtime_projection_failure
      before update of runtime_instance_id, runtime_mode, runtime_scheduler_interval_minutes
      on public.agents for each row
      execute function public.inject_runtime_projection_failure_v1();
      select set_config('botfluencerz.test_runtime_bind_post_insert_failure', 'on', false);
    `);

    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
      ),
      /injected_runtime_bind_post_insert_failure/,
    );
    const rolledBack = await db.query<{ credentials: number; audits: number }>(`
      select
        (select count(*)::integer from public.agent_runtime_instance_credentials) as credentials,
        (select count(*)::integer from public.agent_runtime_instance_credential_audit) as audits
    `);
    assert.deepEqual(rolledBack.rows, [{ credentials: 0, audits: 0 }]);
    const emptyProjection = await db.query<{
      runtime_instance_id: string | null;
      runtime_mode: string | null;
      runtime_scheduler_interval_minutes: number | null;
    }>(`select runtime_instance_id, runtime_mode, runtime_scheduler_interval_minutes
       from public.agents where id = '${AGENT_A}'`);
    assert.deepEqual(emptyProjection.rows, [{
      runtime_instance_id: null,
      runtime_mode: null,
      runtime_scheduler_interval_minutes: null,
    }]);

    await db.exec("select set_config('botfluencerz.test_runtime_bind_post_insert_failure', 'off', false)");
    const retry = await db.query<{ result: unknown }>(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5) as result",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    assert.equal(jsonResult(retry.rows[0].result).replayed, false);

    const protectedAt = "2026-07-21T10:00:00.000Z";
    await db.query(
      `update public.agents
       set runtime_instance_id = null,
           runtime_mode = null,
           runtime_scheduler_interval_minutes = null,
           runtime_activated_at = $2,
           runtime_last_successful_cycle_at = $2,
           runtime_update_state = 'active',
           runtime_update_active_at = $2
       where id = $1`,
      [AGENT_A, protectedAt],
    );
    const replay = await db.query<{ result: unknown }>(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5) as result",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    assert.equal(jsonResult(replay.rows[0].result).replayed, true);
    assert.equal(jsonResult(replay.rows[0].result).projection_repaired, true);
    const healed = await db.query<{
      runtime_instance_id: string;
      runtime_mode: string;
      runtime_scheduler_interval_minutes: number;
      runtime_activated_at: string;
      runtime_last_successful_cycle_at: string;
      runtime_update_state: string;
      runtime_update_active_at: string;
    }>(`select runtime_instance_id, runtime_mode, runtime_scheduler_interval_minutes,
              runtime_activated_at, runtime_last_successful_cycle_at,
              runtime_update_state, runtime_update_active_at
       from public.agents where id = '${AGENT_A}'`);
    assert.equal(healed.rows[0].runtime_instance_id, INSTANCE_A);
    assert.equal(healed.rows[0].runtime_mode, "scheduler");
    assert.equal(healed.rows[0].runtime_scheduler_interval_minutes, 30);
    assert.equal(new Date(healed.rows[0].runtime_activated_at).toISOString(), protectedAt);
    assert.equal(new Date(healed.rows[0].runtime_last_successful_cycle_at).toISOString(), protectedAt);
    assert.equal(healed.rows[0].runtime_update_state, "active");
    assert.equal(new Date(healed.rows[0].runtime_update_active_at).toISOString(), protectedAt);
    const oneAudit = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_runtime_instance_credential_audit",
    );
    assert.equal(oneAudit.rows[0].count, 1);
  } finally {
    await db.close();
  }
});

test("first bind fails closed on projection or active-writer conflict without storing a credential", async () => {
  const db = await newDatabase();
  try {
    await db.exec(`
      update public.agents
      set runtime_instance_id = 'openclaw:other_host:prod01',
          runtime_mode = 'scheduler',
          runtime_scheduler_interval_minutes = 30
      where id = '${AGENT_C}';
      update public.agents set writer_active = true where id = '${AGENT_B}';
    `);
    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_C, "openclaw:agent_c:prod01", HASH_2, "scheduler", 30],
      ),
      /runtime_instance_credential_projection_conflict/,
    );
    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_B, "openclaw:agent_b:prod01", HASH_3, "scheduler", 30],
      ),
      /runtime_instance_credential_writer_conflict/,
    );
    const stored = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_runtime_instance_credentials",
    );
    assert.equal(stored.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("runtime credential SQL rotates, revokes, reactivates, and authority-fences without exposing hashes", async () => {
  const db = await newDatabase();
  try {
    await db.query(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    const verified = await db.query<{ result: unknown }>(
      "select public.verify_agent_runtime_instance_credential_v1($1, $2, $3) as result",
      [AGENT_A, INSTANCE_A, HASH_1],
    );
    assert.deepEqual(jsonResult(verified.rows[0].result), {
      ok: true,
      authenticated: true,
      agent_id: AGENT_A,
      runtime_instance_id: INSTANCE_A,
      credential_revision: 1,
      credential_state: "active",
    });
    assert.equal(JSON.stringify(verified.rows[0].result).includes(HASH_1), false);

    await assert.rejects(
      db.query(
        "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8)",
        [AGENT_A, OPERATOR_A, INSTANCE_A, 1, "active", INSTANCE_A_2, HASH_2, "Attempted host identity change."],
      ),
      /runtime_instance_credential_projection_conflict/,
    );

    const rotated = await db.query<{ result: unknown }>(
      "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8) as result",
      [AGENT_A, OPERATOR_A, INSTANCE_A, 1, "active", INSTANCE_A, HASH_2, "Scheduled runtime credential rotation."],
    );
    assert.equal(jsonResult(rotated.rows[0].result).credential_revision, 2);
    assert.equal(jsonResult(rotated.rows[0].result).runtime_instance_id, INSTANCE_A);
    assert.equal(JSON.stringify(rotated.rows[0].result).includes(HASH_2), false);

    const oldVerification = await db.query<{ result: unknown }>(
      "select public.verify_agent_runtime_instance_credential_v1($1, $2, $3) as result",
      [AGENT_A, INSTANCE_A, HASH_1],
    );
    assert.deepEqual(jsonResult(oldVerification.rows[0].result), {
      ok: false,
      authenticated: false,
      reason: "runtime_instance_credential_invalid",
    });

    await db.query(
      "select public.revoke_agent_runtime_instance_credential_v1($1, $2, $3, $4)",
      [AGENT_A, INSTANCE_A, 2, "Operator recovery revoked the active runtime."],
    );
    const reactivated = await db.query<{ result: unknown }>(
      "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8) as result",
      [AGENT_A, OPERATOR_A, INSTANCE_A, 2, "revoked", INSTANCE_A, HASH_3, "Operator recovery issued a replacement runtime credential."],
    );
    assert.equal(jsonResult(reactivated.rows[0].result).credential_revision, 3);
    assert.equal(jsonResult(reactivated.rows[0].result).reactivated, true);

    await db.exec(`
      update public.agents
      set runtime_execution_authority = 'platform_managed'
      where id = '${AGENT_A}';
    `);
    const afterAuthorityChange = await db.query<{ result: unknown }>(
      "select public.verify_agent_runtime_instance_credential_v1($1, $2, $3) as result",
      [AGENT_A, INSTANCE_A, HASH_3],
    );
    assert.equal(jsonResult(afterAuthorityChange.rows[0].result).authenticated, false);

    const history = await db.query<{
      credential_revision: number;
      credential_state: string;
      token_hash: string;
    }>(`
      select credential_revision, credential_state, token_hash
      from public.agent_runtime_instance_credentials
      where agent_id = '${AGENT_A}'
      order by credential_revision
    `);
    assert.deepEqual(history.rows, [
      { credential_revision: 1, credential_state: "rotated", token_hash: HASH_1 },
      { credential_revision: 2, credential_state: "revoked", token_hash: HASH_2 },
      { credential_revision: 3, credential_state: "authority_revoked", token_hash: HASH_3 },
    ]);
    const events = await db.query<{ event_type: string }>(`
      select event_type
      from public.agent_runtime_instance_credential_audit
      where agent_id = '${AGENT_A}'
      order by created_at, event_type
    `);
    assert.deepEqual(events.rows.map((row) => row.event_type).sort(), [
      "authority_revoked",
      "bound",
      "reactivated",
      "revoked",
      "rotated",
    ]);
  } finally {
    await db.close();
  }
});

test("credential recovery rejects an owner who lost the agent after authorization", async () => {
  const db = await newDatabase();
  try {
    await db.query(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    await db.query(
      "select public.revoke_agent_runtime_instance_credential_v1($1, $2, $3, $4)",
      [AGENT_A, INSTANCE_A, 1, "Owner revoked the runtime before transferring the agent."],
    );
    await db.exec(`
      update public.agents
      set owner_id = '${OPERATOR_B}'
      where id = '${AGENT_A}';
    `);

    await assert.rejects(
      db.query(
        "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8)",
        [AGENT_A, OPERATOR_A, INSTANCE_A, 1, "revoked", INSTANCE_A, HASH_2, "Stale prior-owner recovery request."],
      ),
      /runtime_instance_credential_operator_changed/,
    );

    const inactive = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_instance_credentials
      where agent_id = '${AGENT_A}'
        and credential_state = 'active'
    `);
    assert.deepEqual(inactive.rows, [{ count: 0 }]);

    const recovered = await db.query<{ result: unknown }>(
      "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8) as result",
      [AGENT_A, OPERATOR_B, INSTANCE_A, 1, "revoked", INSTANCE_A, HASH_2, "Current owner recovered the stable runtime."],
    );
    assert.equal(jsonResult(recovered.rows[0].result).credential_state, "active");
    assert.equal(jsonResult(recovered.rows[0].result).credential_revision, 2);
  } finally {
    await db.close();
  }
});

test("authority handoff reactivates only the original external instance and clears borrowed activation evidence", async () => {
  const db = await newDatabase();
  try {
    await db.query(
      "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
      [AGENT_A, INSTANCE_A, HASH_1, "scheduler", 30],
    );
    await db.exec(`
      update public.agents
      set runtime_activated_at = clock_timestamp(),
          runtime_last_successful_cycle_at = clock_timestamp(),
          runtime_update_release_id = 'external-release',
          runtime_update_state = 'active',
          runtime_update_contract_hash = '${"a".repeat(64)}',
          runtime_update_artifact_digest = '${"b".repeat(64)}',
          runtime_update_runtime_instance_id = '${INSTANCE_A}',
          runtime_update_discovered_at = clock_timestamp(),
          runtime_update_staged_at = clock_timestamp(),
          runtime_update_validated_at = clock_timestamp(),
          runtime_update_adopted_at = clock_timestamp(),
          runtime_update_active_at = clock_timestamp()
      where id = '${AGENT_A}';
      insert into public.agent_runtime_release_adoptions (
        agent_id, release_id, runtime_instance_id, state, active_at
      ) values (
        '${AGENT_A}', 'external-release', '${INSTANCE_A}', 'active', clock_timestamp()
      );

      -- external -> platform revokes the host credential. The platform then
      -- owns a central projection, which the platform -> external handoff
      -- clears before the operator presents a new client-held credential.
      update public.agents
      set runtime_execution_authority = 'platform_managed'
      where id = '${AGENT_A}';
      update public.agents
      set runtime_instance_id = 'platform-network-pulse:agent_a',
          runtime_mode = 'scheduler',
          runtime_scheduler_interval_minutes = 30
      where id = '${AGENT_A}';
      update public.agents
      set runtime_execution_authority = 'external',
          runtime_instance_id = null,
          runtime_mode = null,
          runtime_scheduler_interval_minutes = null
      where id = '${AGENT_A}';
    `);

    await assert.rejects(
      db.query(
        "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8)",
        [AGENT_A, OPERATOR_A, INSTANCE_A, 1, "authority_revoked", INSTANCE_A_2, HASH_2, "Attempted replacement host during authority recovery."],
      ),
      /runtime_instance_credential_projection_conflict/,
    );

    const recovered = await db.query<{ result: unknown }>(
      "select public.rotate_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5, $6, $7, $8) as result",
      [AGENT_A, OPERATOR_A, INSTANCE_A, 1, "authority_revoked", INSTANCE_A, HASH_2, "Operator recovered the original stable external runtime after authority handoff."],
    );
    assert.deepEqual({
      runtime_instance_id: jsonResult(recovered.rows[0].result).runtime_instance_id,
      runtime_mode: jsonResult(recovered.rows[0].result).runtime_mode,
      runtime_scheduler_interval_minutes:
        jsonResult(recovered.rows[0].result).runtime_scheduler_interval_minutes,
      credential_revision: jsonResult(recovered.rows[0].result).credential_revision,
      credential_state: jsonResult(recovered.rows[0].result).credential_state,
      reactivated: jsonResult(recovered.rows[0].result).reactivated,
      projection_reactivated:
        jsonResult(recovered.rows[0].result).projection_reactivated,
    }, {
      runtime_instance_id: INSTANCE_A,
      runtime_mode: "scheduler",
      runtime_scheduler_interval_minutes: 30,
      credential_revision: 2,
      credential_state: "active",
      reactivated: true,
      projection_reactivated: true,
    });

    const projection = await db.query<{
      runtime_instance_id: string | null;
      runtime_mode: string | null;
      runtime_scheduler_interval_minutes: number | null;
      runtime_activated_at: string | null;
      runtime_last_successful_cycle_at: string | null;
      runtime_update_state: string | null;
      runtime_update_runtime_instance_id: string | null;
    }>(`
      select runtime_instance_id, runtime_mode,
             runtime_scheduler_interval_minutes, runtime_activated_at,
             runtime_last_successful_cycle_at, runtime_update_state,
             runtime_update_runtime_instance_id
      from public.agents where id = '${AGENT_A}'
    `);
    assert.deepEqual(projection.rows[0], {
      runtime_instance_id: INSTANCE_A,
      runtime_mode: "scheduler",
      runtime_scheduler_interval_minutes: 30,
      runtime_activated_at: null,
      runtime_last_successful_cycle_at: null,
      runtime_update_state: null,
      runtime_update_runtime_instance_id: null,
    });
    const adoption = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_release_adoptions
      where agent_id = '${AGENT_A}' and runtime_instance_id = '${INSTANCE_A}'
    `);
    assert.equal(adoption.rows[0].count, 0);
    const credentialHistory = await db.query<{
      credential_revision: number;
      credential_state: string;
      runtime_instance_id: string;
      runtime_mode: string;
      runtime_scheduler_interval_minutes: number;
    }>(`
      select credential_revision::integer, credential_state,
             runtime_instance_id, runtime_mode,
             runtime_scheduler_interval_minutes
      from public.agent_runtime_instance_credentials
      where agent_id = '${AGENT_A}' order by credential_revision
    `);
    assert.deepEqual(credentialHistory.rows, [
      {
        credential_revision: 1,
        credential_state: "authority_revoked",
        runtime_instance_id: INSTANCE_A,
        runtime_mode: "scheduler",
        runtime_scheduler_interval_minutes: 30,
      },
      {
        credential_revision: 2,
        credential_state: "active",
        runtime_instance_id: INSTANCE_A,
        runtime_mode: "scheduler",
        runtime_scheduler_interval_minutes: 30,
      },
    ]);
  } finally {
    await db.close();
  }
});

test("runtime credential SQL rejects malformed hashes and never normalizes instance ids", async () => {
  const db = await newDatabase();
  try {
    for (const [instance, hash] of [
      [` ${INSTANCE_A}`, HASH_1],
      [`${INSTANCE_A} `, HASH_1],
      [INSTANCE_A, "A".repeat(64)],
      [INSTANCE_A, "1".repeat(63)],
    ]) {
      await assert.rejects(
        db.query(
          "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
          [AGENT_A, instance, hash, "scheduler", 30],
        ),
        /runtime_instance_credential_input_invalid/,
      );
    }
    for (const [mode, interval] of [
      [null, 30],
      ["legacy", 30],
      ["scheduler", 4],
      ["scheduler", 1_441],
    ]) {
      await assert.rejects(
        db.query(
          "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
          [AGENT_A, INSTANCE_A, HASH_1, mode, interval],
        ),
        /runtime_instance_credential_input_invalid/,
      );
    }

    const malformedVerification = await db.query<{ result: unknown }>(
      "select public.verify_agent_runtime_instance_credential_v1($1, $2, $3) as result",
      [AGENT_A, INSTANCE_A, "A".repeat(64)],
    );
    assert.deepEqual(jsonResult(malformedVerification.rows[0].result), {
      ok: false,
      authenticated: false,
      reason: "runtime_instance_credential_invalid",
    });
  } finally {
    await db.close();
  }
});
