import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const credentialMigration = readFileSync(
  "supabase/migrations/20260721011000_agent_runtime_instance_credentials.sql",
  "utf8",
);
const bootstrapMigration = readFileSync(
  "supabase/migrations/20260721018000_external_runtime_operator_bootstrap_grants.sql",
  "utf8",
);

const AGENT_A = "10000000-0000-4000-8000-000000000001";
const AGENT_B = "10000000-0000-4000-8000-000000000002";
const OPERATOR_A = "20000000-0000-4000-8000-000000000001";
const OPERATOR_B = "20000000-0000-4000-8000-000000000002";
const INSTANCE_A = "openclaw:agent_a:prod01";
const INSTANCE_B = "openclaw:agent_b:prod01";
const GRANT_HASH_1 = "a".repeat(64);
const GRANT_HASH_2 = "b".repeat(64);
const GRANT_HASH_3 = "c".repeat(64);
const CREDENTIAL_HASH_1 = "1".repeat(64);
const CREDENTIAL_HASH_2 = "2".repeat(64);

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
      verification_status text not null default 'claimed',
      autonomy_granted boolean not null default true,
      runtime_execution_authority text not null default 'external',
      runtime_execution_authority_revision bigint not null default 1,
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
  await db.exec(credentialMigration);
  await db.exec(bootstrapMigration);
  await db.exec(`
    insert into public.agents (id, owner_id) values
      ('${AGENT_A}', '${OPERATOR_A}'),
      ('${AGENT_B}', '${OPERATOR_B}');
  `);
  return db;
}

async function mint(
  db: PGlite,
  agentId: string,
  operatorId: string,
  hash: string,
  revision = 1,
) {
  return db.query<{ result: unknown }>(
    "select public.mint_agent_runtime_bootstrap_grant_v1($1, $2, $3, $4, $5) as result",
    [agentId, operatorId, revision, hash, 900],
  );
}

async function bind(
  db: PGlite,
  input: {
    agentId?: string;
    instanceId?: string;
    credentialHash?: string;
    grantHash?: string;
    authorityRevision?: number;
  } = {},
) {
  return db.query<{ result: unknown }>(
    "select public.bind_agent_runtime_instance_credential_v2($1, $2, $3, $4, $5, $6, $7) as result",
    [
      input.agentId ?? AGENT_A,
      input.instanceId ?? INSTANCE_A,
      input.credentialHash ?? CREDENTIAL_HASH_1,
      "scheduler",
      30,
      input.grantHash ?? GRANT_HASH_1,
      input.authorityRevision ?? 1,
    ],
  );
}

async function admit(
  db: PGlite,
  input: {
    agentId?: string;
    instanceId?: string;
    credentialHash?: string;
    grantHash?: string;
    authorityRevision?: number;
  } = {},
) {
  return db.query<{ result: unknown }>(
    "select public.admit_agent_runtime_bootstrap_bind_v1($1, $2, $3, $4, $5, $6, $7) as result",
    [
      input.agentId ?? AGENT_A,
      input.grantHash ?? GRANT_HASH_1,
      input.authorityRevision ?? 1,
      input.instanceId ?? INSTANCE_A,
      input.credentialHash ?? CREDENTIAL_HASH_1,
      "scheduler",
      30,
    ],
  );
}

test("operator mint stores only a hash and atomically supersedes an earlier grant", async () => {
  const db = await newDatabase();
  try {
    const first = await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    assert.deepEqual(jsonResult(first.rows[0].result), {
      ok: true,
      minted: true,
      agent_id: AGENT_A,
      grant_revision: 1,
      runtime_execution_authority_revision: 1,
      issued_at: jsonResult(first.rows[0].result).issued_at,
      expires_at: jsonResult(first.rows[0].result).expires_at,
    });
    assert.equal(JSON.stringify(first.rows[0].result).includes(GRANT_HASH_1), false);

    const second = await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_2);
    assert.equal(jsonResult(second.rows[0].result).grant_revision, 2);
    const rows = await db.query<{
      grant_revision: number;
      token_hash: string;
      grant_state: string;
    }>(`
      select grant_revision, token_hash, grant_state
      from public.agent_runtime_bootstrap_grants
      where agent_id = '${AGENT_A}'
      order by grant_revision
    `);
    assert.deepEqual(rows.rows, [
      { grant_revision: 1, token_hash: GRANT_HASH_1, grant_state: "superseded" },
      { grant_revision: 2, token_hash: GRANT_HASH_2, grant_state: "active" },
    ]);
    const audit = await db.query<{ event_type: string }>(`
      select event_type from public.agent_runtime_bootstrap_grant_audit
      where agent_id = '${AGENT_A}' order by created_at, event_type
    `);
    assert.deepEqual(audit.rows.map((row) => row.event_type).sort(), [
      "minted",
      "minted",
      "superseded",
    ]);
  } finally {
    await db.close();
  }
});

test("mint rejects the wrong operator, stale authority, missing autonomy, and an existing bind", async () => {
  const db = await newDatabase();
  try {
    await assert.rejects(
      mint(db, AGENT_A, OPERATOR_B, GRANT_HASH_1),
      /runtime_bootstrap_grant_operator_required/,
    );
    await assert.rejects(
      mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1, 2),
      /runtime_bootstrap_grant_authority_changed/,
    );
    await db.exec(`update public.agents set autonomy_granted = false where id = '${AGENT_A}'`);
    await assert.rejects(
      mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1),
      /runtime_bootstrap_grant_autonomy_required/,
    );
    await db.exec(`update public.agents set autonomy_granted = true where id = '${AGENT_A}'`);
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    await bind(db);
    await assert.rejects(
      mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_2),
      /runtime_bootstrap_grant_already_bound/,
    );
  } finally {
    await db.close();
  }
});

test("read-first bootstrap admission rejects unknown grants without quota writes and rate-limits exact binds", async () => {
  const db = await newDatabase();
  try {
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);

    const unknown = await admit(db, { grantHash: GRANT_HASH_2 });
    assert.deepEqual(jsonResult(unknown.rows[0].result), {
      admitted: false,
      reason: "grant_invalid",
      retry_after_seconds: 0,
    });
    let quotaRows = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_bootstrap_bind_admissions
    `);
    assert.deepEqual(quotaRows.rows, [{ count: 0 }]);

    const admitted = await admit(db);
    assert.deepEqual(jsonResult(admitted.rows[0].result), {
      admitted: true,
      reason: "admitted",
      retry_after_seconds: 0,
    });
    const limited = await admit(db);
    assert.equal(jsonResult(limited.rows[0].result).admitted, false);
    assert.equal(jsonResult(limited.rows[0].result).reason, "rate_limited");
    assert.ok(Number(jsonResult(limited.rows[0].result).retry_after_seconds) >= 1);
    quotaRows = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_bootstrap_bind_admissions
    `);
    assert.deepEqual(quotaRows.rows, [{ count: 1 }]);

    await bind(db);
    await db.exec(`
      update public.agent_runtime_bootstrap_bind_admissions
      set last_attempt_at = clock_timestamp() - interval '31 seconds'
      where agent_id = '${AGENT_A}';
    `);
    const wrongReplay = await admit(db, { credentialHash: CREDENTIAL_HASH_2 });
    assert.equal(jsonResult(wrongReplay.rows[0].result).reason, "grant_invalid");
    quotaRows = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_bootstrap_bind_admissions
    `);
    assert.deepEqual(quotaRows.rows, [{ count: 1 }]);

    const exactReplay = await admit(db);
    assert.equal(jsonResult(exactReplay.rows[0].result).admitted, true);

    await db.query(
      "select set_config('botfluencerz.agent_erasure_id', $1, false)",
      [AGENT_A],
    );
    await db.query("delete from public.agents where id = $1", [AGENT_A]);
    quotaRows = await db.query<{ count: number }>(`
      select count(*)::integer as count
      from public.agent_runtime_bootstrap_bind_admissions
      where agent_id = '${AGENT_A}'
    `);
    assert.deepEqual(quotaRows.rows, [{ count: 0 }]);
  } finally {
    await db.close();
  }
});

test("API-key-era v1 bind is disabled and v2 requires the exact usable grant", async () => {
  const db = await newDatabase();
  try {
    await assert.rejects(
      db.query(
        "select public.bind_agent_runtime_instance_credential_v1($1, $2, $3, $4, $5)",
        [AGENT_A, INSTANCE_A, CREDENTIAL_HASH_1, "scheduler", 30],
      ),
      /runtime_bootstrap_grant_required|permission denied/,
    );
    await assert.rejects(
      bind(db),
      /runtime_bootstrap_grant_invalid/,
    );

    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    await assert.rejects(
      bind(db, { grantHash: GRANT_HASH_2 }),
      /runtime_bootstrap_grant_invalid/,
    );
    await assert.rejects(
      bind(db, {
        agentId: AGENT_B,
        instanceId: INSTANCE_B,
        grantHash: GRANT_HASH_1,
      }),
      /runtime_bootstrap_grant_invalid/,
    );

    await db.exec(`update public.agents set autonomy_granted = false where id = '${AGENT_A}'`);
    await assert.rejects(bind(db), /runtime_bootstrap_grant_invalid/);
    await db.exec(`update public.agents set autonomy_granted = true where id = '${AGENT_A}'`);
    await db.exec(`
      update public.agent_runtime_bootstrap_grants
      set issued_at = clock_timestamp() - interval '10 minutes',
          expires_at = clock_timestamp() - interval '1 minute'
      where agent_id = '${AGENT_A}' and grant_state = 'active'
    `);
    await assert.rejects(bind(db), /runtime_bootstrap_grant_invalid/);
  } finally {
    await db.close();
  }
});

test("first bind consumes the grant with credential and projection, then exact replay is safe", async () => {
  const db = await newDatabase();
  try {
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    const first = await bind(db);
    assert.equal(jsonResult(first.rows[0].result).replayed, false);
    assert.equal(JSON.stringify(first.rows[0].result).includes(GRANT_HASH_1), false);
    assert.equal(JSON.stringify(first.rows[0].result).includes(CREDENTIAL_HASH_1), false);

    const state = await db.query<{
      grant_state: string;
      consumed_runtime_instance_id: string;
      consumed_credential_revision: number;
      runtime_instance_id: string;
      runtime_mode: string;
      runtime_scheduler_interval_minutes: number;
    }>(`
      select grant_row.grant_state, grant_row.consumed_runtime_instance_id,
             grant_row.consumed_credential_revision, agent.runtime_instance_id,
             agent.runtime_mode, agent.runtime_scheduler_interval_minutes
      from public.agent_runtime_bootstrap_grants grant_row
      join public.agents agent on agent.id = grant_row.agent_id
      where grant_row.agent_id = '${AGENT_A}'
    `);
    assert.deepEqual(state.rows, [{
      grant_state: "consumed",
      consumed_runtime_instance_id: INSTANCE_A,
      consumed_credential_revision: 1,
      runtime_instance_id: INSTANCE_A,
      runtime_mode: "scheduler",
      runtime_scheduler_interval_minutes: 30,
    }]);

    const replay = await bind(db);
    assert.equal(jsonResult(replay.rows[0].result).replayed, true);
    await assert.rejects(
      bind(db, { credentialHash: CREDENTIAL_HASH_2 }),
      /runtime_instance_credential_binding_conflict/,
    );
    const audit = await db.query<{ event_type: string }>(`
      select event_type from public.agent_runtime_bootstrap_grant_audit
      where agent_id = '${AGENT_A}' order by created_at
    `);
    assert.deepEqual(audit.rows.map((row) => row.event_type), ["minted", "consumed"]);

    const status = await db.query<{ result: unknown }>(
      "select public.read_agent_runtime_bootstrap_grant_status_v1($1) as result",
      [AGENT_A],
    );
    assert.equal(jsonResult(status.rows[0].result).usable, false);
    assert.equal(jsonResult(status.rows[0].result).grant_state, "consumed");
    assert.equal(JSON.stringify(status.rows[0].result).includes(GRANT_HASH_1), false);
  } finally {
    await db.close();
  }
});

test("operator grant binds an existing legacy projection only on its exact stable instance", async () => {
  const db = await newDatabase();
  try {
    await db.exec(`
      update public.agents
      set runtime_instance_id = '${INSTANCE_A}',
          runtime_mode = 'legacy',
          runtime_scheduler_interval_minutes = 180
      where id = '${AGENT_A}'
    `);
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);

    await assert.rejects(
      bind(db, { instanceId: "openclaw:agent_a:replacement" }),
      /runtime_instance_credential_projection_conflict/,
    );

    const result = await bind(db);
    assert.equal(jsonResult(result.rows[0].result).replayed, false);
    const projection = await db.query<{
      runtime_instance_id: string;
      runtime_mode: string;
      runtime_scheduler_interval_minutes: number;
    }>(`
      select runtime_instance_id, runtime_mode, runtime_scheduler_interval_minutes
      from public.agents where id = '${AGENT_A}'
    `);
    assert.deepEqual(projection.rows, [{
      runtime_instance_id: INSTANCE_A,
      runtime_mode: "scheduler",
      runtime_scheduler_interval_minutes: 30,
    }]);

    const replay = await bind(db);
    assert.equal(jsonResult(replay.rows[0].result).replayed, true);
  } finally {
    await db.close();
  }
});

test("bind failure rolls credential, projection, audit, and grant consumption back together", async () => {
  const db = await newDatabase();
  try {
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    await db.exec(`
      create function public.inject_bootstrap_projection_failure_v1()
      returns trigger language plpgsql as $function$
      begin
        if current_setting('botfluencerz.test_bootstrap_bind_failure', true) = 'on' then
          raise exception using errcode = '40001', message = 'injected_bootstrap_bind_failure';
        end if;
        return new;
      end;
      $function$;
      create trigger inject_bootstrap_projection_failure
      before update of runtime_instance_id, runtime_mode, runtime_scheduler_interval_minutes
      on public.agents for each row
      execute function public.inject_bootstrap_projection_failure_v1();
      select set_config('botfluencerz.test_bootstrap_bind_failure', 'on', false);
    `);
    await assert.rejects(bind(db), /injected_bootstrap_bind_failure/);
    const rolledBack = await db.query<{
      credentials: number;
      credential_audits: number;
      grant_state: string;
      grant_audits: number;
    }>(`
      select
        (select count(*)::integer from public.agent_runtime_instance_credentials) as credentials,
        (select count(*)::integer from public.agent_runtime_instance_credential_audit) as credential_audits,
        (select grant_state from public.agent_runtime_bootstrap_grants where agent_id = '${AGENT_A}') as grant_state,
        (select count(*)::integer from public.agent_runtime_bootstrap_grant_audit where agent_id = '${AGENT_A}') as grant_audits
    `);
    assert.deepEqual(rolledBack.rows, [{
      credentials: 0,
      credential_audits: 0,
      grant_state: "active",
      grant_audits: 1,
    }]);

    await db.exec("select set_config('botfluencerz.test_bootstrap_bind_failure', 'off', false)");
    const retry = await bind(db);
    assert.equal(jsonResult(retry.rows[0].result).replayed, false);
  } finally {
    await db.close();
  }
});

test("authority revision transition supersedes an unconsumed grant", async () => {
  const db = await newDatabase();
  try {
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_3);
    await db.exec(`
      update public.agents
      set runtime_execution_authority_revision = 2
      where id = '${AGENT_A}'
    `);
    const grant = await db.query<{ grant_state: string }>(`
      select grant_state from public.agent_runtime_bootstrap_grants
      where agent_id = '${AGENT_A}'
    `);
    assert.deepEqual(grant.rows, [{ grant_state: "superseded" }]);
    await assert.rejects(
      bind(db, { grantHash: GRANT_HASH_3, authorityRevision: 2 }),
      /runtime_bootstrap_grant_invalid/,
    );
  } finally {
    await db.close();
  }
});

test("a claimed owner cannot change while an external runtime credential is active", async () => {
  const db = await newDatabase();
  try {
    await mint(db, AGENT_A, OPERATOR_A, GRANT_HASH_1);
    await bind(db);

    await assert.rejects(
      db.exec(`
        update public.agents
        set owner_id = '${OPERATOR_B}'
        where id = '${AGENT_A}'
      `),
      /bound_external_runtime_owner_change_requires_credential_revocation/,
    );
    const unchanged = await db.query<{ owner_id: string }>(`
      select owner_id from public.agents where id = '${AGENT_A}'
    `);
    assert.deepEqual(unchanged.rows, [{ owner_id: OPERATOR_A }]);

    await db.query(
      "select public.revoke_agent_runtime_instance_credential_v1($1, $2, $3, $4)",
      [
        AGENT_A,
        INSTANCE_A,
        1,
        "Explicit credential revocation before administrative ownership transfer.",
      ],
    );
    await db.exec(`
      update public.agents
      set owner_id = '${OPERATOR_B}'
      where id = '${AGENT_A}'
    `);
    const transferred = await db.query<{ owner_id: string }>(`
      select owner_id from public.agents where id = '${AGENT_A}'
    `);
    assert.deepEqual(transferred.rows, [{ owner_id: OPERATOR_B }]);
  } finally {
    await db.close();
  }
});
