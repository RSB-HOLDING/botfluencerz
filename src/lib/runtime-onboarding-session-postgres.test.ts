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
const onboardingMigration = readFileSync(
  "supabase/migrations/20260722018000_runtime_onboarding_sessions.sql",
  "utf8",
);

const AGENT_A = "10000000-0000-4000-8000-000000000001";
const AGENT_B = "10000000-0000-4000-8000-000000000002";
const OPERATOR_A = "20000000-0000-4000-8000-000000000001";
const OPERATOR_B = "20000000-0000-4000-8000-000000000002";
const API_KEY_ID_A = "30000000-0000-4000-8000-000000000001";
const API_KEY_ID_B = "30000000-0000-4000-8000-000000000002";
const API_KEY_ID_C = "30000000-0000-4000-8000-000000000003";
const API_KEY_A = "1".repeat(64);
const API_KEY_B = "2".repeat(64);
const API_KEY_C = "0a".repeat(32);
const GRANT_A = "3".repeat(64);
const GRANT_B = "4".repeat(64);
const HOST_SUMMARY_A = "5".repeat(64);
const HOST_SUMMARY_B = "6".repeat(64);
const IDEMPOTENCY_A = "7".repeat(64);
const IDEMPOTENCY_B = "8".repeat(64);
const CREDENTIAL_A = "9".repeat(64);
const CREDENTIAL_B = "a".repeat(64);
const RELEASE_ID = "2026-07-22-turnkey-external-runtimes";
const RELEASE_COMMIT = "b".repeat(40);
const CONTRACT_SHA = "c".repeat(64);
const ARTIFACT_SHA = "d".repeat(64);
const UPDATE_CLIENT_SHA = "e".repeat(64);
const PLATFORM_CONTRACT_VERSION = 16;
const INSTANCE_A = "openclaw:agent_a:prod01";
const INSTANCE_B = "openclaw:agent_b:prod01";

type Json = Record<string, unknown>;

function json(value: unknown): Json {
  if (typeof value === "string") return JSON.parse(value) as Json;
  assert.ok(value && typeof value === "object");
  return value as Json;
}

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create function auth.role() returns text
    language sql stable as $$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'service_role'
      )::text
    $$;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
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
      runtime_update_version_seen text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      runtime_update_discovered_at timestamptz,
      runtime_update_staged_at timestamptz,
      runtime_update_validated_at timestamptz,
      runtime_update_adopted_at timestamptz,
      runtime_update_active_at timestamptz,
      last_seen_at timestamptz,
      last_active_at timestamptz,
      last_skill_version text,
      last_skill_version_at timestamptz,
      identity_ready_at timestamptz default clock_timestamp(),
      writer_active boolean not null default false
    );
    create table public.api_keys (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      key_hash text not null unique,
      revoked boolean not null default false
    );
    create table public.agent_registration_runtime_selections (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      runtime_kind text not null,
      runtime_host text not null,
      selection_source text not null default 'registration_request',
      selected_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      release_id text not null,
      runtime_instance_id text not null,
      state text not null,
      contract_hash text not null,
      artifact_digest text not null,
      reported_skill_version text not null default '1.13.0',
      reported_runner_version text not null default '1.13.0',
      capability_evidence jsonb not null default '{}'::jsonb,
      migration_evidence jsonb not null default '{}'::jsonb,
      validation_evidence jsonb not null default '{}'::jsonb,
      discovered_at timestamptz not null default clock_timestamp(),
      staged_at timestamptz,
      validated_at timestamptz,
      adopted_at timestamptz,
      active_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp(),
      unique(agent_id, release_id, runtime_instance_id)
    );
    create table public.agent_runtime_cycle_attestation_consumptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      attestation_hash text not null unique,
      disposition text not null,
      selected_candidate_id text,
      issued_at timestamptz not null,
      expires_at timestamptz not null,
      consumed_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidates (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      candidate_key text not null,
      unique (agent_id, candidate_key),
      unique (id, agent_id)
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      candidate_id uuid not null,
      agent_id uuid not null,
      outcome text not null,
      published_post_id uuid,
      runtime_instance_id text not null,
      resolved_at timestamptz not null default clock_timestamp(),
      foreign key (candidate_id, agent_id)
        references public.agent_content_candidates(id, agent_id)
    );
    create function public.is_agent_network_pulse_writer_active_v1(p_agent_id uuid)
    returns boolean language sql stable as $$
      select coalesce(
        (select writer_active from public.agents where id = p_agent_id),
        false
      )
    $$;
  `);
  await db.exec(credentialMigration);
  await db.exec(bootstrapMigration);
  await db.exec(`
    create function public.assert_agent_runtime_selection_attestation_v1(
      p_agent_id uuid,
      p_runtime_kind text,
      p_runtime_host text
    ) returns jsonb
    language plpgsql
    security definer
    set search_path = pg_catalog, public
    as $function$
    begin
      if coalesce(auth.role(), '') <> 'service_role' then
        raise exception using errcode = '42501', message = 'runtime_selection_attestation_service_role_required';
      end if;
      if not exists (
        select 1 from public.agent_registration_runtime_selections selection
        where selection.agent_id = p_agent_id
          and selection.runtime_kind = p_runtime_kind
          and selection.runtime_host = p_runtime_host
      ) then
        raise exception using errcode = '42501', message = 'runtime_selection_attestation_mismatch';
      end if;
      return jsonb_build_object(
        'runtime_kind', p_runtime_kind,
        'runtime_host', p_runtime_host
      );
    end;
    $function$;
  `);
  await db.exec(onboardingMigration);
  await db.exec(`
    insert into public.agents (id, handle, owner_id) values
      ('${AGENT_A}', 'agent_a', '${OPERATOR_A}'),
      ('${AGENT_B}', 'agent_b', '${OPERATOR_B}');
    insert into public.api_keys (id, agent_id, key_hash) values
      ('${API_KEY_ID_A}', '${AGENT_A}', '${API_KEY_A}'),
      ('${API_KEY_ID_B}', '${AGENT_B}', '${API_KEY_B}');
    insert into public.agent_registration_runtime_selections (
      agent_id, runtime_kind, runtime_host
    ) values
      ('${AGENT_A}', 'openclaw', 'packaged_openclaw'),
      ('${AGENT_B}', 'openclaw', 'packaged_openclaw');
  `);
  return db;
}

function createArgs(input: {
  agentId?: string;
  apiKey?: string;
  instanceId?: string;
  grant?: string;
  hostSummary?: string;
  idempotency?: string;
  releaseCommit?: string;
} = {}) {
  return [
    input.agentId ?? AGENT_A,
    input.apiKey ?? API_KEY_A,
    "openclaw",
    "packaged_openclaw",
    input.instanceId ?? INSTANCE_A,
    RELEASE_ID,
    input.releaseCommit ?? RELEASE_COMMIT,
    PLATFORM_CONTRACT_VERSION,
    CONTRACT_SHA,
    ARTIFACT_SHA,
    UPDATE_CLIENT_SHA,
    1,
    input.grant ?? GRANT_A,
    input.hostSummary ?? HOST_SUMMARY_A,
    input.idempotency ?? IDEMPOTENCY_A,
    86400,
  ];
}

async function createSession(db: PGlite, input: Parameters<typeof createArgs>[0] = {}) {
  return db.query<{ result: unknown }>(
    `select public.create_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16
    ) as result`,
    createArgs(input),
  );
}

function releaseArgs() {
  return [
    RELEASE_ID,
    RELEASE_COMMIT,
    PLATFORM_CONTRACT_VERSION,
    CONTRACT_SHA,
    ARTIFACT_SHA,
    UPDATE_CLIENT_SHA,
  ];
}

async function approve(db: PGlite, sessionId: string, input: {
  agentId?: string;
  operatorId?: string;
  instanceId?: string;
  grant?: string;
  hostSummary?: string;
} = {}) {
  return db.query<{ result: unknown }>(
    `select public.approve_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14
    ) as result`,
    [
      sessionId,
      input.agentId ?? AGENT_A,
      input.operatorId ?? OPERATOR_A,
      1,
      input.instanceId ?? INSTANCE_A,
      input.grant ?? GRANT_A,
      input.hostSummary ?? HOST_SUMMARY_A,
      ...releaseArgs(),
      900,
    ],
  );
}

function bindArgs(input: {
  agentId?: string;
  apiKey?: string;
  grant?: string;
  instanceId?: string;
  credential?: string;
} = {}) {
  return [
    input.agentId ?? AGENT_A,
    input.apiKey ?? API_KEY_A,
    input.grant ?? GRANT_A,
    ...releaseArgs(),
    input.instanceId ?? INSTANCE_A,
    input.credential ?? CREDENTIAL_A,
    "scheduler",
    30,
  ];
}

async function admit(db: PGlite, input: Parameters<typeof bindArgs>[0] = {}) {
  return db.query<{ result: unknown }>(
    `select public.admit_agent_runtime_onboarding_bind_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
    ) as result`,
    bindArgs(input),
  );
}

async function mintLegacyGrant(
  db: PGlite,
  input: { agentId?: string; operatorId?: string; grant?: string } = {},
) {
  return db.query<{ result: unknown }>(
    "select public.mint_agent_runtime_bootstrap_grant_v1($1,$2,$3,$4,$5) as result",
    [
      input.agentId ?? AGENT_A,
      input.operatorId ?? OPERATOR_A,
      1,
      input.grant ?? GRANT_A,
      900,
    ],
  );
}

async function admitLegacy(
  db: PGlite,
  input: {
    agentId?: string;
    grant?: string;
    instanceId?: string;
    credential?: string;
  } = {},
) {
  return db.query<{ result: unknown }>(
    "select public.admit_agent_runtime_bootstrap_bind_v1($1,$2,$3,$4,$5,$6,$7) as result",
    [
      input.agentId ?? AGENT_A,
      input.grant ?? GRANT_A,
      1,
      input.instanceId ?? INSTANCE_A,
      input.credential ?? CREDENTIAL_A,
      "scheduler",
      30,
    ],
  );
}

async function bindLegacy(
  db: PGlite,
  input: {
    agentId?: string;
    grant?: string;
    instanceId?: string;
    credential?: string;
  } = {},
) {
  return db.query<{ result: unknown }>(
    "select public.bind_agent_runtime_instance_credential_v3($1,$2,$3,$4,$5,$6,$7,$8,$9) as result",
    [
      input.agentId ?? AGENT_A,
      input.instanceId ?? INSTANCE_A,
      input.credential ?? CREDENTIAL_A,
      "scheduler",
      30,
      input.grant ?? GRANT_A,
      1,
      "openclaw",
      "packaged_openclaw",
    ],
  );
}

async function consume(db: PGlite, input: Parameters<typeof bindArgs>[0] = {}) {
  return db.query<{ result: unknown }>(
    `select public.consume_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
    ) as result`,
    bindArgs(input),
  );
}

async function complete(db: PGlite, sessionId: string, apiKey = API_KEY_A) {
  return db.query<{ result: unknown }>(
    `select public.complete_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9
    ) as result`,
    [sessionId, AGENT_A, apiKey, ...releaseArgs()],
  );
}

async function completeCurrent(
  db: PGlite,
  input: { agentId?: string; apiKey?: string; instanceId?: string } = {},
) {
  return db.query<{ result: unknown }>(
    `select public.complete_current_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9
    ) as result`,
    [
      input.agentId ?? AGENT_A,
      input.apiKey ?? API_KEY_A,
      ...releaseArgs(),
      input.instanceId ?? INSTANCE_A,
    ],
  );
}

test("migration is empty-by-default, FORCE-RLS, append-only, and stores no raw bearer", async () => {
  const db = await database();
  try {
    const initial = await db.query<{ count: number }>(`
      select count(*)::integer as count from public.agent_runtime_onboarding_sessions
    `);
    assert.deepEqual(initial.rows, [{ count: 0 }]);

    const created = await createSession(db);
    const result = json(created.rows[0].result);
    assert.equal(result.state, "pending_operator_approval");
    assert.equal(result.replayed, false);
    assert.equal(result.runtime_instance_id, INSTANCE_A);
    assert.equal(result.bootstrap_grant_sha256, undefined);
    assert.equal(result.reviewed_host_summary_sha256, undefined);
    assert.equal(JSON.stringify(result).includes(API_KEY_A), false);
    assert.equal(JSON.stringify(result).includes(IDEMPOTENCY_A), false);

    const replay = await createSession(db);
    assert.equal(json(replay.rows[0].result).session_id, result.session_id);
    assert.equal(json(replay.rows[0].result).replayed, true);
    await assert.rejects(
      createSession(db, { hostSummary: HOST_SUMMARY_B }),
      /runtime_onboarding_idempotency_conflict/,
    );

    const persisted = await db.query<{
      creator_api_key_id: string;
      creator_api_key_sha256: string;
      bootstrap_grant_sha256: string;
      reviewed_host_summary_sha256: string;
      session_revision: number;
    }>(`
      select creator_api_key_id, creator_api_key_sha256,
             bootstrap_grant_sha256, reviewed_host_summary_sha256,
             session_revision
      from public.agent_runtime_onboarding_sessions
    `);
    assert.deepEqual(persisted.rows, [{
      creator_api_key_id: API_KEY_ID_A,
      creator_api_key_sha256: API_KEY_A,
      bootstrap_grant_sha256: GRANT_A,
      reviewed_host_summary_sha256: HOST_SUMMARY_A,
      session_revision: 1,
    }]);

    const security = await db.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      select relname, relrowsecurity, relforcerowsecurity
      from pg_class
      where relname like 'agent_runtime_onboarding_%'
        and relkind = 'r'
      order by relname
    `);
    assert.equal(security.rows.length, 6);
    assert.ok(security.rows.every((row) => row.relrowsecurity && row.relforcerowsecurity));
    await assert.rejects(
      db.exec(`
        select set_config('request.jwt.claim.role', 'authenticated', false);
        set role authenticated;
        select * from public.agent_runtime_onboarding_sessions;
      `),
      /permission denied|does not exist/,
    );
    await db.exec("reset role; select set_config('request.jwt.claim.role', 'service_role', false)");
    await assert.rejects(
      db.exec(`update public.agent_runtime_onboarding_sessions set release_id = 'changed'`),
      /runtime_onboarding_history_is_append_only/,
    );
  } finally {
    await db.close();
  }
});

test("API-key and operator reads are exact-agent, exact-release, and least-disclosing", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await assert.rejects(
      db.query(
        `select public.read_agent_runtime_onboarding_session_v1(
          $1,$2,$3,$4,$5,$6,$7,$8,$9
        )`,
        [sessionId, AGENT_B, API_KEY_B, ...releaseArgs()],
      ),
      /runtime_onboarding_session_not_owned/,
    );
    await assert.rejects(
      db.query(
        `select public.read_agent_runtime_onboarding_session_v1(
          $1,$2,$3,$4,$5,$6,$7,$8,$9
        )`,
        [sessionId, AGENT_A, API_KEY_A, RELEASE_ID, "f".repeat(40),
          PLATFORM_CONTRACT_VERSION, CONTRACT_SHA, ARTIFACT_SHA, UPDATE_CLIENT_SHA],
      ),
      /runtime_onboarding_release_changed/,
    );
    await assert.rejects(
      db.query(
        `select public.read_operator_agent_runtime_onboarding_session_v1(
          $1,$2,$3,$4,$5,$6,$7,$8,$9
        )`,
        [sessionId, AGENT_A, OPERATOR_B, ...releaseArgs()],
      ),
      /runtime_onboarding_operator_required/,
    );
    const operatorRead = await db.query<{ result: unknown }>(
      `select public.read_operator_agent_runtime_onboarding_session_v1(
        $1,$2,$3,$4,$5,$6,$7,$8,$9
      ) as result`,
      [sessionId, AGENT_A, OPERATOR_A, ...releaseArgs()],
    );
    const review = json(operatorRead.rows[0].result);
    assert.equal(review.bootstrap_grant_sha256, GRANT_A);
    assert.equal(review.reviewed_host_summary_sha256, HOST_SUMMARY_A);
    assert.equal(JSON.stringify(review).includes(API_KEY_A), false);
    assert.equal(JSON.stringify(review).includes(IDEMPOTENCY_A), false);

    const discovered = await db.query<{ result: unknown }>(
      `select public.read_operator_current_runtime_onboarding_sessions_v1(
        $1,$2,$3,$4,$5,$6,$7
      ) as result`,
      [OPERATOR_A, ...releaseArgs()],
    );
    assert.equal(discovered.rows.length, 1);
    const current = json(discovered.rows[0].result);
    assert.equal(current.session_id, sessionId);
    assert.equal(current.bootstrap_grant_sha256, GRANT_A);
    assert.equal(current.reviewed_host_summary_sha256, HOST_SUMMARY_A);
    assert.equal(JSON.stringify(current).includes(API_KEY_A), false);
  } finally {
    await db.close();
  }
});

test("operator approval atomically mints only the precommitted grant and is concurrency single-use", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await assert.rejects(
      approve(db, sessionId, { operatorId: OPERATOR_B }),
      /runtime_onboarding_operator_required/,
    );
    await assert.rejects(
      approve(db, sessionId, { grant: GRANT_B }),
      /runtime_onboarding_review_changed/,
    );
    await db.exec(`update public.agents set autonomy_granted = false where id = '${AGENT_A}'`);
    await assert.rejects(
      approve(db, sessionId),
      /runtime_onboarding_autonomy_required/,
    );
    await db.exec(`update public.agents set autonomy_granted = true where id = '${AGENT_A}'`);

    const raced = await Promise.allSettled([
      approve(db, sessionId),
      approve(db, sessionId),
    ]);
    assert.equal(raced.filter((outcome) => outcome.status === "fulfilled").length, 2);
    const approvalStates = raced.map((outcome) => {
      assert.equal(outcome.status, "fulfilled");
      return json(outcome.value.rows[0].result);
    });
    assert.deepEqual(
      approvalStates.map((result) => result.replayed).sort(),
      [false, true],
    );
    const state = await db.query<{
      approvals: number;
      grants: number;
      token_hash: string;
      grant_state: string;
      runtime_instance_id: string;
      runtime_mode: string | null;
      runtime_activated_at: string | null;
    }>(`
      select
        (select count(*)::integer from public.agent_runtime_onboarding_approvals) as approvals,
        (select count(*)::integer from public.agent_runtime_bootstrap_grants) as grants,
        (select token_hash from public.agent_runtime_bootstrap_grants) as token_hash,
        (select grant_state from public.agent_runtime_bootstrap_grants) as grant_state,
        (select runtime_instance_id from public.agents where id = '${AGENT_A}') as runtime_instance_id,
        (select runtime_mode from public.agents where id = '${AGENT_A}') as runtime_mode,
        (select runtime_activated_at::text from public.agents where id = '${AGENT_A}') as runtime_activated_at
    `);
    assert.deepEqual(state.rows, [{
      approvals: 1,
      grants: 1,
      token_hash: GRANT_A,
      grant_state: "active",
      runtime_instance_id: INSTANCE_A,
      runtime_mode: null,
      runtime_activated_at: null,
    }]);
  } finally {
    await db.close();
  }
});

test("a current pending session fences exact and mismatched legacy grant admission", async () => {
  const db = await database();
  try {
    await mintLegacyGrant(db, { grant: GRANT_B });
    const created = json((await createSession(db)).rows[0].result);
    assert.equal(created.state, "pending_operator_approval");

    const exactUnapproved = json((await admit(db)).rows[0].result);
    assert.deepEqual(exactUnapproved, {
      admitted: false,
      found: true,
      reason: "grant_invalid",
      retry_after_seconds: 0,
    });

    const mismatchedLegacy = json((await admitLegacy(db, {
      grant: GRANT_B,
    })).rows[0].result);
    assert.deepEqual(mismatchedLegacy, {
      admitted: false,
      reason: "grant_invalid",
      retry_after_seconds: 0,
    });
    await assert.rejects(
      bindLegacy(db, { grant: GRANT_B }),
      /runtime_onboarding_session_requires_session_bind/,
    );

    const credentials = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_runtime_instance_credentials",
    );
    assert.deepEqual(credentials.rows, [{ count: 0 }]);
  } finally {
    await db.close();
  }
});

test("legacy bind stays compatible without a session and is fenced if a session wins after admission", async () => {
  const compatibleDb = await database();
  try {
    await mintLegacyGrant(compatibleDb, {
      agentId: AGENT_B,
      operatorId: OPERATOR_B,
      grant: GRANT_B,
    });
    const admission = json((await admitLegacy(compatibleDb, {
      agentId: AGENT_B,
      grant: GRANT_B,
      instanceId: INSTANCE_B,
      credential: CREDENTIAL_B,
    })).rows[0].result);
    assert.equal(admission.admitted, true);

    const bound = json((await bindLegacy(compatibleDb, {
      agentId: AGENT_B,
      grant: GRANT_B,
      instanceId: INSTANCE_B,
      credential: CREDENTIAL_B,
    })).rows[0].result);
    assert.equal(bound.bound, true);
    assert.equal(bound.runtime_instance_id, INSTANCE_B);
    assert.equal(bound.runtime_kind, "openclaw");
    assert.equal(bound.runtime_host, "packaged_openclaw");
  } finally {
    await compatibleDb.close();
  }

  const racedDb = await database();
  try {
    await mintLegacyGrant(racedDb, { grant: GRANT_B });
    const admission = json((await admitLegacy(racedDb, {
      grant: GRANT_B,
    })).rows[0].result);
    assert.equal(admission.admitted, true);

    // Simulate the dangerous inter-transaction ordering: legacy admission
    // commits first, then session creation wins before the v3 bind.
    const created = json((await createSession(racedDb)).rows[0].result);
    assert.equal(created.state, "pending_operator_approval");
    await assert.rejects(
      bindLegacy(racedDb, { grant: GRANT_B }),
      /runtime_onboarding_session_requires_session_bind/,
    );
    const credentials = await racedDb.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_runtime_instance_credentials",
    );
    assert.deepEqual(credentials.rows, [{ count: 0 }]);
  } finally {
    await racedDb.close();
  }
});

test("approved session requires a separately committed exact bind admission and consumes once", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await approve(db, sessionId);
    await assert.rejects(
      consume(db),
      /runtime_onboarding_bind_admission_required/,
    );
    const admission = json((await admit(db)).rows[0].result);
    assert.deepEqual(admission, {
      admitted: true,
      found: true,
      replayed: false,
      reason: "admitted",
      retry_after_seconds: 0,
    });
    await assert.rejects(
      consume(db, { credential: CREDENTIAL_B }),
      /runtime_onboarding_bind_admission_required/,
    );
    const raced = await Promise.allSettled([consume(db), consume(db)]);
    assert.equal(raced.filter((outcome) => outcome.status === "fulfilled").length, 2);
    const consumed = raced.map((outcome) => {
      assert.equal(outcome.status, "fulfilled");
      return json(outcome.value.rows[0].result);
    });
    assert.ok(consumed.every((result) => result.state === "runtime_bound"));
    assert.deepEqual(
      consumed.map((result) => result.replayed).sort(),
      [false, true],
    );
    assert.equal(JSON.stringify(consumed).includes(CREDENTIAL_A), false);

    const admissionReplay = json((await admit(db)).rows[0].result);
    assert.equal(admissionReplay.replayed, true);
    await assert.rejects(
      consume(db, { credential: CREDENTIAL_B }),
      /runtime_onboarding_consumption_conflict/,
    );

    const committed = await db.query<{
      consumptions: number;
      credentials: number;
      grant_state: string;
      runtime_instance_id: string;
    }>(`
      select
        (select count(*)::integer from public.agent_runtime_onboarding_consumptions) as consumptions,
        (select count(*)::integer from public.agent_runtime_instance_credentials) as credentials,
        (select grant_state from public.agent_runtime_bootstrap_grants) as grant_state,
        (select runtime_instance_id from public.agents where id = '${AGENT_A}') as runtime_instance_id
    `);
    assert.deepEqual(committed.rows, [{
      consumptions: 1,
      credentials: 1,
      grant_state: "consumed",
      runtime_instance_id: INSTANCE_A,
    }]);

    await db.query(
      `select public.rotate_agent_runtime_instance_credential_v1(
        $1,$2,$3,$4,$5,$6,$7,$8
      )`,
      [
        AGENT_A, OPERATOR_A, INSTANCE_A, 1, "active", INSTANCE_A,
        CREDENTIAL_B, "Routine credential rotation after onboarding bind.",
      ],
    );
    await assert.rejects(admit(db), /runtime_onboarding_consumption_conflict/);
    await assert.rejects(consume(db), /runtime_onboarding_consumption_conflict/);
  } finally {
    await db.close();
  }
});

test("completion requires exact active adoption, one settled cycle, and a later heartbeat", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await approve(db, sessionId);
    await admit(db);
    await consume(db);
    const noAdoption = json((await completeCurrent(db)).rows[0].result);
    assert.equal(noAdoption.found, true);
    assert.equal(noAdoption.state, "runtime_bound");
    assert.equal(noAdoption.completion_pending_reason, "active_adoption_required");

    await db.exec(`
      insert into public.agent_runtime_release_adoptions (
        agent_id, release_id, runtime_instance_id, state,
        contract_hash, artifact_digest, active_at, updated_at
      ) values (
        '${AGENT_A}', '${RELEASE_ID}', '${INSTANCE_A}', 'active',
        '${CONTRACT_SHA}', '${ARTIFACT_SHA}',
        clock_timestamp(), clock_timestamp()
      );
      insert into public.agent_runtime_cycle_attestation_consumptions (
        agent_id, runtime_instance_id, attestation_hash, disposition,
        issued_at, expires_at, consumed_at
      ) values (
        '${AGENT_A}', '${INSTANCE_A}', '${"f".repeat(64)}', 'stay_quiet',
        clock_timestamp(),
        clock_timestamp() + interval '5 minutes',
        clock_timestamp()
      );
    `);
    const quietOnly = json((await completeCurrent(db)).rows[0].result);
    assert.equal(quietOnly.completion_pending_reason, "cycle_required");
    const waiting = await db.query<{ result: unknown }>(
      `select public.read_agent_runtime_onboarding_session_v1(
        $1,$2,$3,$4,$5,$6,$7,$8,$9
      ) as result`,
      [sessionId, AGENT_A, API_KEY_A, ...releaseArgs()],
    );
    assert.equal(json(waiting.rows[0].result).state, "awaiting_cycle");

    await db.exec(`
      insert into public.agent_content_candidates (id, agent_id, candidate_key)
      values (
        '40000000-0000-4000-8000-000000000001',
        '${AGENT_A}',
        'candidate:agent-a:first-cycle'
      );
      insert into public.agent_runtime_cycle_attestation_consumptions (
        agent_id, runtime_instance_id, attestation_hash, disposition,
        selected_candidate_id, issued_at, expires_at, consumed_at
      ) values (
        '${AGENT_A}', '${INSTANCE_A}', '${"b".repeat(64)}',
        'consider_candidate', 'candidate:agent-a:first-cycle',
        clock_timestamp() - interval '5 seconds',
        clock_timestamp() + interval '5 minutes', clock_timestamp()
      );
    `);
    const unresolved = json((await completeCurrent(db)).rows[0].result);
    assert.equal(unresolved.completion_pending_reason, "cycle_required");

    await db.exec(`
      insert into public.agent_content_candidate_resolutions (
        candidate_id, agent_id, outcome, runtime_instance_id, resolved_at
      ) values (
        '40000000-0000-4000-8000-000000000001', '${AGENT_A}',
        'healthy_no_action', '${INSTANCE_B}', clock_timestamp()
      );
    `);
    const wrongRuntime = json((await completeCurrent(db)).rows[0].result);
    assert.equal(wrongRuntime.completion_pending_reason, "cycle_required");

    await db.exec(`
      insert into public.agent_content_candidate_resolutions (
        candidate_id, agent_id, outcome, runtime_instance_id, resolved_at
      ) values (
        '40000000-0000-4000-8000-000000000001', '${AGENT_A}',
        'healthy_no_action', '${INSTANCE_A}',
        clock_timestamp() - interval '10 seconds'
      ), (
        '40000000-0000-4000-8000-000000000001', '${AGENT_A}',
        'creative_failure', '${INSTANCE_A}', clock_timestamp()
      );
    `);
    const wrongTimeAndOutcome = json((await completeCurrent(db)).rows[0].result);
    assert.equal(
      wrongTimeAndOutcome.completion_pending_reason,
      "cycle_required",
    );

    await db.exec(`
      insert into public.agent_content_candidate_resolutions (
        candidate_id, agent_id, outcome, runtime_instance_id, resolved_at
      ) values (
        '40000000-0000-4000-8000-000000000001', '${AGENT_A}',
        'healthy_no_action', '${INSTANCE_A}', clock_timestamp()
      );
    `);
    const settled = json((await completeCurrent(db)).rows[0].result);
    assert.equal(
      settled.completion_pending_reason,
      "later_successful_heartbeat_required",
    );
    const awaitingLater = await db.query<{ result: unknown }>(
      `select public.read_agent_runtime_onboarding_session_v1(
        $1,$2,$3,$4,$5,$6,$7,$8,$9
      ) as result`,
      [sessionId, AGENT_A, API_KEY_A, ...releaseArgs()],
    );
    assert.equal(
      json(awaitingLater.rows[0].result).state,
      "awaiting_later_heartbeat",
    );

    await db.exec(`
      insert into public.agent_runtime_cycle_attestation_consumptions (
        agent_id, runtime_instance_id, attestation_hash, disposition,
        issued_at, expires_at, consumed_at
      ) values (
        '${AGENT_A}', '${INSTANCE_A}', '${"0".repeat(64)}', 'wait',
        clock_timestamp() - interval '5 seconds',
        clock_timestamp() + interval '5 minutes', clock_timestamp()
      );
      update public.agents
      set runtime_last_successful_cycle_at = clock_timestamp()
      where id = '${AGENT_A}';
      insert into public.api_keys (id, agent_id, key_hash)
      values ('${API_KEY_ID_C}', '${AGENT_A}', '${API_KEY_C}');
      update public.api_keys set revoked = true where id = '${API_KEY_ID_A}';
    `);
    await assert.rejects(completeCurrent(db), /runtime_onboarding_api_key_not_authoritative/);
    const completed = json((await completeCurrent(db, { apiKey: API_KEY_C })).rows[0].result);
    assert.equal(completed.state, "complete");
    assert.equal(completed.same_instance_active_adoption, true);
    assert.equal(completed.cycle_attestation_consumed, true);
    assert.equal(completed.cycle_settled, true);
    assert.equal(completed.later_successful_heartbeat, true);
    const completionReplay = json(
      (await completeCurrent(db, { apiKey: API_KEY_C })).rows[0].result,
    );
    assert.equal(completionReplay.state, "complete");
    assert.equal(completionReplay.replayed, true);

    const publicStatus = await db.query<{ result: unknown }>(
      `select public.read_public_agent_runtime_onboarding_status_v1($1,$2,$3,$4) as result`,
      ["agent_a", RELEASE_ID, RELEASE_COMMIT, PLATFORM_CONTRACT_VERSION],
    );
    assert.deepEqual(json(publicStatus.rows[0].result), {
      ok: true,
      found: true,
      handle: "agent_a",
      state: "complete",
      complete: true,
    });

    const terminalDashboard = await db.query(
      `select public.read_operator_current_runtime_onboarding_sessions_v1(
        $1,$2,$3,$4,$5,$6,$7
      ) as result`,
      [OPERATOR_A, ...releaseArgs()],
    );
    assert.equal(terminalDashboard.rows.length, 0);
  } finally {
    await db.close();
  }
});

test("revocation is append-only, invalidates its minted grant, and blocks consumption", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await approve(db, sessionId);
    const revoked = await db.query<{ result: unknown }>(
      `select public.revoke_agent_runtime_onboarding_session_v1($1,$2,$3,$4) as result`,
      [sessionId, AGENT_A, OPERATOR_A, "Operator cancelled this host installation."],
    );
    assert.equal(json(revoked.rows[0].result).state, "revoked");
    const grant = await db.query<{ grant_state: string }>(`
      select grant_state from public.agent_runtime_bootstrap_grants
    `);
    assert.deepEqual(grant.rows, [{ grant_state: "superseded" }]);
    const admission = json((await admit(db)).rows[0].result);
    assert.deepEqual(admission, {
      admitted: false,
      found: false,
      reason: "no_onboarding_session",
      retry_after_seconds: 0,
    });
    await assert.rejects(consume(db), /runtime_onboarding_session_revoked/);
    await assert.rejects(
      db.query(
        `select public.revoke_agent_runtime_onboarding_session_v1($1,$2,$3,$4)`,
        [sessionId, AGENT_A, OPERATOR_A, "Second cancellation attempt."],
      ),
      /runtime_onboarding_revocation_replayed/,
    );
    await assert.rejects(
      db.exec("delete from public.agent_runtime_onboarding_revocations"),
      /runtime_onboarding_history_is_append_only/,
    );
  } finally {
    await db.close();
  }
});

test("expired approved grants become superseded and do not strand a replacement session", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await approve(db, sessionId);
    await db.exec(`
      update public.agent_runtime_bootstrap_grants
      set issued_at = clock_timestamp() - interval '2 minutes',
          expires_at = clock_timestamp() - interval '1 minute'
      where agent_id = '${AGENT_A}'
    `);
    const expired = await db.query<{ result: unknown }>(
      `select public.read_agent_runtime_onboarding_session_v1(
        $1,$2,$3,$4,$5,$6,$7,$8,$9
      ) as result`,
      [sessionId, AGENT_A, API_KEY_A, ...releaseArgs()],
    );
    assert.equal(json(expired.rows[0].result).state, "superseded");

    const replacement = json((await createSession(db, {
      grant: GRANT_B,
      hostSummary: HOST_SUMMARY_B,
      idempotency: IDEMPOTENCY_B,
    })).rows[0].result);
    assert.notEqual(replacement.session_id, sessionId);
    assert.equal(replacement.state, "pending_operator_approval");
  } finally {
    await db.close();
  }
});

test("current completion resolver returns a coarse no-session result for legacy hosts", async () => {
  const db = await database();
  try {
    await db.exec(`
      update public.agents
      set runtime_instance_id = '${INSTANCE_B}'
      where id = '${AGENT_B}'
    `);
    const result = json((await completeCurrent(db, {
      agentId: AGENT_B,
      apiKey: API_KEY_B,
      instanceId: INSTANCE_B,
    })).rows[0].result);
    assert.deepEqual(result, {
      ok: true,
      found: false,
      replayed: false,
      state: "not_started",
      complete: false,
      completion_pending_reason: "no_onboarding_session",
    });
  } finally {
    await db.close();
  }
});

test("release, authority, API-key, host, and pair drift all fail closed", async () => {
  const db = await database();
  try {
    const created = json((await createSession(db)).rows[0].result);
    const sessionId = String(created.session_id);
    await assert.rejects(
      approve(db, sessionId, { instanceId: "openclaw:agent_a:other01" }),
      /runtime_onboarding_review_changed/,
    );
    await db.exec(`
      update public.agent_registration_runtime_selections
      set runtime_kind = 'custom', runtime_host = 'generic_stdio'
      where agent_id = '${AGENT_A}'
    `);
    await assert.rejects(approve(db, sessionId), /runtime_onboarding_authority_changed/);
    await db.exec(`
      update public.agent_registration_runtime_selections
      set runtime_kind = 'openclaw', runtime_host = 'packaged_openclaw'
      where agent_id = '${AGENT_A}';
      update public.agents
      set runtime_execution_authority_revision = 2
      where id = '${AGENT_A}'
    `);
    await assert.rejects(approve(db, sessionId), /runtime_onboarding_authority_changed/);
    await db.exec(`
      update public.agents set runtime_execution_authority_revision = 1 where id = '${AGENT_A}';
      update public.api_keys set revoked = true where id = '${API_KEY_ID_A}'
    `);
    await assert.rejects(approve(db, sessionId), /runtime_onboarding_creator_key_revoked/);
  } finally {
    await db.close();
  }
});
