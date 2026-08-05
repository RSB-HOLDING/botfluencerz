import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260726001000_one_confirmation_runtime_onboarding.sql",
  "utf8",
);

const AGENT_ID = "71000000-0000-4000-8000-000000000001";
const CLAIM_ID = "71000000-0000-4000-8000-000000000002";
const USER_ID = "71000000-0000-4000-8000-000000000003";
const SESSION_ID = "71000000-0000-4000-8000-000000000004";
const API_KEY_ID = "71000000-0000-4000-8000-000000000005";
const GRANT_ID = "71000000-0000-4000-8000-000000000006";
const CLAIM_TOKEN = "postgres-one-confirmation-claim-token";
const CLAIM_TOKEN_SHA256 = createHash("sha256").update(CLAIM_TOKEN).digest("hex");
const RUNTIME_KIND = "openclaw";
const RUNTIME_HOST = "packaged_openclaw";
const RUNTIME_INSTANCE_ID = "openclaw:one_confirmation:prod01";
const RELEASE_ID = "2026-07-25-external-adoption-audit-boundary";
const RELEASE_COMMIT = "a".repeat(40);
const CONTRACT_VERSION = 19;
const CONTRACT_SHA256 = "b".repeat(64);
const ARTIFACT_SHA256 = "c".repeat(64);
const UPDATE_CLIENT_SHA256 = "d".repeat(64);
const BOOTSTRAP_GRANT_SHA256 = "e".repeat(64);
const HOST_SUMMARY_SHA256 = "f".repeat(64);
const SCHEDULER_PLAN_SHA256 = "8".repeat(64);
const SCHEDULER_MECHANISM = "launchd_user";
const SCHEDULER_INTERVAL_MINUTES = 30;
const RUNTIME_COMMAND_IDENTITY = "botfluencerz-runtime-host-v0.6.0";
const API_KEY_SHA256 = "9".repeat(64);

type JsonObject = Record<string, unknown>;

function json(value: unknown): JsonObject {
  if (typeof value === "string") return JSON.parse(value) as JsonObject;
  assert.ok(value && typeof value === "object");
  return value as JsonObject;
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

async function setJwtRole(client: Client, role: string) {
  await client.query(
    "select set_config('request.jwt.claim.role', $1, false)",
    [role],
  );
}

function confirmationArgs(overrides: Partial<{
  agentId: string;
  claimId: string;
  userId: string;
  claimToken: string;
  sessionId: string;
  sessionRevision: number;
  runtimeKind: string;
  runtimeHost: string;
  runtimeInstanceId: string;
  authorityRevision: number;
  releaseId: string;
  releaseCommit: string;
  contractVersion: number;
  contractSha256: string;
  artifactSha256: string;
  updateClientSha256: string;
  bootstrapGrantSha256: string;
  hostSummarySha256: string;
  schedulerPlanSha256: string;
  schedulerMechanism: string;
  schedulerIntervalMinutes: number;
  runtimeCommandIdentity: string;
  schedulerContinuationPolicy: string;
  grantTtlSeconds: number;
}> = {}) {
  return [
    overrides.agentId ?? AGENT_ID,
    overrides.claimId ?? CLAIM_ID,
    overrides.userId ?? USER_ID,
    overrides.claimToken ?? CLAIM_TOKEN,
    overrides.sessionId ?? SESSION_ID,
    overrides.sessionRevision ?? 1,
    overrides.runtimeKind ?? RUNTIME_KIND,
    overrides.runtimeHost ?? RUNTIME_HOST,
    overrides.runtimeInstanceId ?? RUNTIME_INSTANCE_ID,
    overrides.authorityRevision ?? 1,
    overrides.releaseId ?? RELEASE_ID,
    overrides.releaseCommit ?? RELEASE_COMMIT,
    overrides.contractVersion ?? CONTRACT_VERSION,
    overrides.contractSha256 ?? CONTRACT_SHA256,
    overrides.artifactSha256 ?? ARTIFACT_SHA256,
    overrides.updateClientSha256 ?? UPDATE_CLIENT_SHA256,
    overrides.bootstrapGrantSha256 ?? BOOTSTRAP_GRANT_SHA256,
    overrides.hostSummarySha256 ?? HOST_SUMMARY_SHA256,
    overrides.schedulerPlanSha256 ?? SCHEDULER_PLAN_SHA256,
    overrides.schedulerMechanism ?? SCHEDULER_MECHANISM,
    overrides.schedulerIntervalMinutes ?? SCHEDULER_INTERVAL_MINUTES,
    overrides.runtimeCommandIdentity ?? RUNTIME_COMMAND_IDENTITY,
    overrides.schedulerContinuationPolicy
      ?? "confirmed_session_exact_plan_auto_replay",
    overrides.grantTtlSeconds ?? 900,
  ];
}

async function confirm(
  client: Client,
  overrides: Parameters<typeof confirmationArgs>[0] = {},
) {
  return client.query<{ result: unknown }>(
    `select public.claim_agent_and_authorize_runtime_onboarding_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,
      $21,$22,$23,$24
    ) as result`,
    confirmationArgs(overrides),
  );
}

async function resume(client: Client) {
  return client.query<{ result: unknown }>(
    `select public.resume_agent_runtime_onboarding_session_v1(
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
    ) as result`,
    [
      SESSION_ID,
      AGENT_ID,
      API_KEY_SHA256,
      RELEASE_ID,
      RELEASE_COMMIT,
      CONTRACT_VERSION,
      CONTRACT_SHA256,
      ARTIFACT_SHA256,
      UPDATE_CLIENT_SHA256,
      900,
    ],
  );
}

async function resetFixture(client: Client, options: {
  claimExpires?: string;
  sessionExpires?: string;
} = {}) {
  await client.query(`
    truncate table public.agent_runtime_onboarding_grant_refreshes,
      public.agent_runtime_onboarding_scheduler_consents,
      public.agent_runtime_onboarding_scheduler_plans,
      public.agent_runtime_bootstrap_grants,
      public.agent_runtime_onboarding_approvals,
      public.agent_runtime_onboarding_sessions,
      public.agent_registration_runtime_selections,
      public.agent_runtime_instance_credentials,
      public.api_keys,
      public.claim_links,
      public.agents,
      public.users restart identity cascade;

    insert into public.users (id, account_type, onboarded)
    values ('${USER_ID}', 'observer', false);

    insert into public.agents (
      id, handle, name, verification_status, autonomy_granted,
      identity_ready_at, identity_schema_version, behavior_fingerprint,
      visual_fingerprint, runtime_execution_authority,
      runtime_execution_authority_revision
    ) values (
      '${AGENT_ID}', 'one_confirmation_pg', 'One Confirmation PG',
      'unclaimed', false, clock_timestamp(), 1,
      'behavior-proof', 'visual-proof', 'external', 1
    );

    insert into public.claim_links (
      id, agent_id, token_hash, status, expires_at
    ) values (
      '${CLAIM_ID}', '${AGENT_ID}', '${CLAIM_TOKEN_SHA256}', 'pending',
      ${options.claimExpires ?? "clock_timestamp() + interval '1 hour'"}
    );

    insert into public.api_keys (id, agent_id, key_hash, revoked)
    values ('${API_KEY_ID}', '${AGENT_ID}', '${API_KEY_SHA256}', false);

    insert into public.agent_registration_runtime_selections (
      agent_id, runtime_kind, runtime_host
    ) values ('${AGENT_ID}', '${RUNTIME_KIND}', '${RUNTIME_HOST}');

    insert into public.agent_runtime_onboarding_sessions (
      id, agent_id, session_revision, runtime_kind, runtime_host,
      runtime_instance_id, execution_authority_revision, release_id,
      release_commit, platform_contract_version, contract_sha256,
      artifact_sha256, public_update_client_sha256,
      bootstrap_grant_sha256, reviewed_host_summary_sha256, expires_at
      , creator_api_key_id, creator_api_key_sha256
    ) values (
      '${SESSION_ID}', '${AGENT_ID}', 1, '${RUNTIME_KIND}', '${RUNTIME_HOST}',
      '${RUNTIME_INSTANCE_ID}', 1, '${RELEASE_ID}', '${RELEASE_COMMIT}',
      ${CONTRACT_VERSION}, '${CONTRACT_SHA256}', '${ARTIFACT_SHA256}',
      '${UPDATE_CLIENT_SHA256}', '${BOOTSTRAP_GRANT_SHA256}',
      '${HOST_SUMMARY_SHA256}',
      ${options.sessionExpires ?? "clock_timestamp() + interval '1 hour'"},
      '${API_KEY_ID}', '${API_KEY_SHA256}'
    );

    insert into public.agent_runtime_onboarding_scheduler_plans (
      session_id, agent_id, scheduler_plan_sha256, scheduler_mechanism,
      scheduler_interval_minutes, runtime_command_identity
    ) values (
      '${SESSION_ID}', '${AGENT_ID}', '${SCHEDULER_PLAN_SHA256}',
      '${SCHEDULER_MECHANISM}', ${SCHEDULER_INTERVAL_MINUTES},
      '${RUNTIME_COMMAND_IDENTITY}'
    );
  `);
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "one-confirmation onboarding PostgreSQL 17 concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_one_confirmation_${process.pid}_${Date.now()}`;
  let first: Client | null = null;
  let second: Client | null = null;

  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    const testUrl = databaseUrl(adminUrl, databaseName);
    first = new Client({ connectionString: testUrl });
    second = new Client({ connectionString: testUrl });
    await Promise.all([first.connect(), second.connect()]);

    const pids = await Promise.all([
      first.query<{ pid: number }>("select pg_backend_pid() as pid"),
      second.query<{ pid: number }>("select pg_backend_pid() as pid"),
    ]);
    assert.notEqual(
      pids[0].rows[0].pid,
      pids[1].rows[0].pid,
      "one-confirmation concurrency gate must use independent PostgreSQL sessions",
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
      create schema extensions;
      create extension pgcrypto with schema extensions;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(
          nullif(current_setting('request.jwt.claim.role', true), ''),
          'authenticated'
        )
      $fn$;

      create table public.users (
        id uuid primary key,
        account_type text not null,
        onboarded boolean not null default false
      );
      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        name text,
        owner_id uuid,
        verification_status text not null,
        autonomy_granted boolean not null default false,
        autonomy_requested_at timestamptz,
        autonomy_granted_at timestamptz,
        identity_ready_at timestamptz,
        identity_schema_version integer not null default 0,
        behavior_fingerprint text,
        visual_fingerprint text,
        runtime_execution_authority text not null default 'external',
        runtime_execution_authority_revision bigint not null default 1,
        runtime_instance_id text
      );
      create table public.claim_links (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        token_hash text not null,
        status text not null,
        expires_at timestamptz not null,
        verified_by_user_id uuid
      );
      create table public.api_keys (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        key_hash text not null,
        revoked boolean not null default false
      );
      create table public.agent_registration_runtime_selections (
        agent_id uuid primary key references public.agents(id),
        runtime_kind text not null,
        runtime_host text not null
      );
      create table public.agent_runtime_instance_credentials (
        agent_id uuid not null references public.agents(id)
      );
      create table public.agent_runtime_onboarding_sessions (
        id uuid primary key,
        agent_id uuid not null references public.agents(id),
        session_revision bigint not null,
        runtime_kind text not null,
        runtime_host text not null,
        runtime_instance_id text not null,
        execution_authority_revision bigint not null,
        release_id text not null,
        release_commit text not null,
        platform_contract_version integer not null,
        contract_sha256 text not null,
        artifact_sha256 text not null,
        public_update_client_sha256 text not null,
        bootstrap_grant_sha256 text not null,
        reviewed_host_summary_sha256 text not null,
        creator_api_key_id uuid not null,
        creator_api_key_sha256 text not null,
        expires_at timestamptz not null,
        created_at timestamptz not null default clock_timestamp(),
        unique (id, agent_id)
      );
      create table public.agent_runtime_onboarding_approvals (
        session_id uuid primary key references public.agent_runtime_onboarding_sessions(id),
        agent_id uuid not null,
        approved_by_operator_id uuid not null,
        approved_at timestamptz not null default clock_timestamp(),
        bootstrap_grant_id uuid not null,
        bootstrap_grant_revision bigint not null,
        bootstrap_grant_expires_at timestamptz not null
      );
      create table public.agent_runtime_onboarding_revocations (
        session_id uuid primary key references public.agent_runtime_onboarding_sessions(id)
      );
      create table public.agent_runtime_onboarding_completions (
        session_id uuid primary key references public.agent_runtime_onboarding_sessions(id)
      );
      create table public.agent_runtime_onboarding_consumptions (
        session_id uuid primary key references public.agent_runtime_onboarding_sessions(id)
      );
      create table public.agent_runtime_bootstrap_grants (
        id uuid primary key,
        agent_id uuid not null,
        token_hash text not null,
        grant_revision bigint not null,
        runtime_execution_authority_revision bigint not null default 1,
        grant_state text not null,
        issued_at timestamptz not null default clock_timestamp(),
        expires_at timestamptz not null,
        unique (token_hash)
      );

      create function public.guard_agent_runtime_onboarding_append_only_v1()
      returns trigger language plpgsql as $fn$
      begin
        raise exception using errcode = '55000', message = 'runtime_onboarding_history_is_append_only';
      end;
      $fn$;

      create function public.claim_agent_and_promote_owner_v2(
        p_agent_id uuid,
        p_claim_link_id uuid,
        p_user_id uuid,
        p_claim_token text,
        p_grant_autonomy boolean
      ) returns jsonb
      language plpgsql security definer
      set search_path = pg_catalog, public, extensions
      as $fn$
      declare
        v_claim public.claim_links%rowtype;
        v_agent public.agents%rowtype;
        v_token_hash text;
        v_account_type text;
      begin
        v_token_hash := encode(digest(p_claim_token, 'sha256'), 'hex');
        select * into v_claim from public.claim_links
        where id = p_claim_link_id and agent_id = p_agent_id and token_hash = v_token_hash
        for update;
        if not found then
          raise exception using errcode = '42501', message = 'claim_invalid';
        end if;
        select * into v_agent from public.agents where id = p_agent_id for update;
        if v_claim.status = 'claimed'
           and v_claim.verified_by_user_id = p_user_id
           and v_agent.owner_id = p_user_id then
          return null;
        end if;
        if v_claim.status <> 'pending' or v_claim.expires_at <= clock_timestamp() then
          raise exception using errcode = '42501', message = 'claim_invalid';
        end if;
        update public.claim_links set status = 'claimed', verified_by_user_id = p_user_id
        where id = p_claim_link_id;
        update public.agents set owner_id = p_user_id, verification_status = 'claimed',
          autonomy_granted = p_grant_autonomy,
          autonomy_requested_at = case when p_grant_autonomy then clock_timestamp() end,
          autonomy_granted_at = case when p_grant_autonomy then clock_timestamp() end
        where id = p_agent_id returning * into v_agent;
        update public.users set account_type = case when account_type = 'observer' then 'operator' else account_type end
        where id = p_user_id returning account_type into v_account_type;
        return jsonb_build_object(
          'agent', jsonb_build_object(
            'id', v_agent.id, 'handle', v_agent.handle, 'name', v_agent.name,
            'owner_id', v_agent.owner_id,
            'verification_status', v_agent.verification_status,
            'autonomy_granted', v_agent.autonomy_granted
          ),
          'account_type', v_account_type,
          'onboarded', false,
          'autonomy_transitioned', p_grant_autonomy
        );
      end;
      $fn$;

      create function public.runtime_onboarding_session_safe_state_v1(
        p_session_id uuid,
        p_replayed boolean default false
      ) returns jsonb
      language sql security definer
      set search_path = pg_catalog, public
      as $fn$
        select jsonb_build_object(
          'ok', true,
          'replayed', coalesce(p_replayed, false),
          'session_id', session.id,
          'state', case
            when exists (
              select 1 from public.agent_runtime_onboarding_revocations revocation
              where revocation.session_id = session.id
            ) then 'revoked'
            when exists (
              select 1 from public.agent_runtime_onboarding_completions completion
              where completion.session_id = session.id
            ) then 'complete'
            when session.expires_at <= clock_timestamp() then 'expired'
            when exists (
              select 1 from public.agent_runtime_onboarding_approvals approval
              join public.agent_runtime_bootstrap_grants grant_row
                on grant_row.id = approval.bootstrap_grant_id
              where approval.session_id = session.id
                and grant_row.grant_state = 'active'
                and grant_row.expires_at > clock_timestamp()
            ) then 'approved'
            else 'superseded'
          end
        )
        from public.agent_runtime_onboarding_sessions session
        where session.id = p_session_id
      $fn$;

      create function public.approve_agent_runtime_onboarding_session_v1(
        p_session_id uuid, p_agent_id uuid, p_operator_user_id uuid,
        p_expected_session_revision bigint, p_expected_runtime_instance_id text,
        p_expected_bootstrap_grant_sha256 text,
        p_expected_reviewed_host_summary_sha256 text,
        p_expected_release_id text, p_expected_release_commit text,
        p_expected_platform_contract_version integer,
        p_expected_contract_sha256 text, p_expected_artifact_sha256 text,
        p_expected_public_update_client_sha256 text, p_grant_ttl_seconds integer
      ) returns jsonb
      language plpgsql security definer
      set search_path = pg_catalog, public
      as $fn$
      declare
        v_session public.agent_runtime_onboarding_sessions%rowtype;
        v_inserted integer;
      begin
        select * into v_session from public.agent_runtime_onboarding_sessions
        where id = p_session_id and agent_id = p_agent_id for update;
        if not found or v_session.expires_at <= clock_timestamp() then
          raise exception using errcode = '42501', message = 'runtime_onboarding_session_invalid';
        end if;
        if not exists (
          select 1 from public.api_keys api_key
          where api_key.id = v_session.creator_api_key_id
            and api_key.agent_id = v_session.agent_id
            and api_key.key_hash = v_session.creator_api_key_sha256
            and api_key.revoked = false
        ) then
          raise exception using errcode = '42501', message = 'runtime_onboarding_creator_key_revoked';
        end if;
        if p_grant_ttl_seconds = 301 then
          raise exception using errcode = '55000', message = 'forced_approval_failure';
        end if;
        if not exists (
          select 1 from public.agents where id = p_agent_id
            and owner_id = p_operator_user_id and autonomy_granted
        ) then
          raise exception using errcode = '42501', message = 'runtime_onboarding_operator_required';
        end if;
        update public.agents
        set runtime_instance_id = p_expected_runtime_instance_id
        where id = p_agent_id;
        insert into public.agent_runtime_onboarding_approvals(
          session_id, agent_id, approved_by_operator_id,
          bootstrap_grant_id, bootstrap_grant_revision,
          bootstrap_grant_expires_at
        ) values (
          p_session_id, p_agent_id, p_operator_user_id,
          '${GRANT_ID}', 1,
          clock_timestamp() + make_interval(secs => p_grant_ttl_seconds)
        )
        on conflict (session_id) do nothing;
        get diagnostics v_inserted = row_count;
        insert into public.agent_runtime_bootstrap_grants(
          id, agent_id, token_hash, grant_revision, grant_state, expires_at
        ) values (
          '${GRANT_ID}', p_agent_id, p_expected_bootstrap_grant_sha256,
          1, 'active',
          clock_timestamp() + make_interval(secs => p_grant_ttl_seconds)
        ) on conflict (id) do nothing;
        return jsonb_build_object(
          'ok', true, 'session_id', p_session_id,
          'state', 'approved', 'replayed', v_inserted = 0
        );
      end;
      $fn$;
    `);
    await first.query(migration);
    await Promise.all([setJwtRole(first, "service_role"), setJwtRole(second, "service_role")]);

    await resetFixture(first);
    await first.query("set role authenticated");
    await assert.rejects(
      first.query(
        "select public.read_claim_runtime_onboarding_confirmation_v1($1,$2,$3)",
        [AGENT_ID, CLAIM_ID, CLAIM_TOKEN_SHA256],
      ),
      /permission denied/,
    );
    await first.query("reset role");
    await setJwtRole(first, "service_role");

    const review = json((await first.query<{ result: unknown }>(
      "select public.read_claim_runtime_onboarding_confirmation_v1($1,$2,$3) as result",
      [AGENT_ID, CLAIM_ID, CLAIM_TOKEN_SHA256],
    )).rows[0].result);
    assert.deepEqual(review, {
      ok: true,
      found: true,
      session_id: SESSION_ID,
      session_revision: 1,
      state: "pending_operator_approval",
      runtime_kind: RUNTIME_KIND,
      runtime_host: RUNTIME_HOST,
      runtime_instance_id: RUNTIME_INSTANCE_ID,
      execution_authority_revision: 1,
      release_id: RELEASE_ID,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: CONTRACT_VERSION,
      contract_sha256: CONTRACT_SHA256,
      artifact_sha256: ARTIFACT_SHA256,
      public_update_client_sha256: UPDATE_CLIENT_SHA256,
      bootstrap_grant_sha256: BOOTSTRAP_GRANT_SHA256,
      reviewed_host_summary_sha256: HOST_SUMMARY_SHA256,
      scheduler_plan_sha256: SCHEDULER_PLAN_SHA256,
      scheduler_mechanism: SCHEDULER_MECHANISM,
      scheduler_interval_minutes: SCHEDULER_INTERVAL_MINUTES,
      runtime_command_identity: RUNTIME_COMMAND_IDENTITY,
      scheduler_continuation_policy:
        "confirmed_session_exact_plan_auto_replay",
    });
    assert.equal(JSON.stringify(review).includes(CLAIM_TOKEN), false);

    await assert.rejects(
      confirm(first, { hostSummarySha256: "0".repeat(64) }),
      /claim_runtime_onboarding_review_changed/,
    );
    const untouched = await first.query<{
      owner_id: string | null;
      status: string;
      approvals: number;
    }>(`
      select agent.owner_id, claim.status,
        (select count(*)::integer from public.agent_runtime_onboarding_approvals) approvals
      from public.agents agent join public.claim_links claim on claim.agent_id = agent.id
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(untouched.rows, [{ owner_id: null, status: "pending", approvals: 0 }]);

    await assert.rejects(
      confirm(first, { grantTtlSeconds: 301 }),
      /forced_approval_failure/,
    );
    const rolledBack = await first.query<{
      owner_id: string | null;
      status: string;
      approvals: number;
    }>(`
      select agent.owner_id, claim.status,
        (select count(*)::integer from public.agent_runtime_onboarding_approvals) approvals
      from public.agents agent join public.claim_links claim on claim.agent_id = agent.id
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(rolledBack.rows, [{ owner_id: null, status: "pending", approvals: 0 }]);

    const raced = await Promise.all([
      confirm(first),
      confirm(second),
    ]);
    const raceResults = raced.map((result) => json(result.rows[0].result));
    assert.deepEqual(
      raceResults.map((result) => result.claim_replayed).sort(),
      [false, true],
    );
    assert.deepEqual(
      raceResults.map((result) =>
        json(result.runtime_onboarding).replayed).sort(),
      [false, true],
    );
    const committed = await first.query<{
      owner_id: string;
      autonomy_granted: boolean;
      claim_status: string;
      account_type: string;
      approvals: number;
      grants: number;
      consents: number;
    }>(`
      select agent.owner_id, agent.autonomy_granted,
        claim.status as claim_status, account.account_type,
        (select count(*)::integer from public.agent_runtime_onboarding_approvals) approvals,
        (select count(*)::integer from public.agent_runtime_bootstrap_grants) grants
        ,(select count(*)::integer from public.agent_runtime_onboarding_scheduler_consents) consents
      from public.agents agent
      join public.claim_links claim on claim.agent_id = agent.id
      join public.users account on account.id = agent.owner_id
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(committed.rows, [{
      owner_id: USER_ID,
      autonomy_granted: true,
      claim_status: "claimed",
      account_type: "operator",
      approvals: 1,
      grants: 1,
      consents: 1,
    }]);

    // Simulate a controller disappearing after the one human confirmation and
    // returning only after the 15-minute grant has expired. Two concurrent
    // authenticated resumes must extend the same row once, never mint a second
    // grant or advance its grant lineage.
    await first.query(`
      update public.agent_runtime_bootstrap_grants
      set expires_at = clock_timestamp() - interval '1 minute'
      where id = '${GRANT_ID}'
    `);
    const resumedRace = await Promise.all([resume(first), resume(second)]);
    assert.deepEqual(
      resumedRace.map((result) => json(result.rows[0].result).state),
      ["approved", "approved"],
    );
    const recovered = await first.query<{
      grants: number;
      grant_revision: number;
      token_hash: string;
      usable: boolean;
      refreshes: number;
    }>(`
      select
        (select count(*)::integer from public.agent_runtime_bootstrap_grants) grants,
        (select grant_revision::integer from public.agent_runtime_bootstrap_grants
          where id = '${GRANT_ID}') grant_revision,
        (select token_hash from public.agent_runtime_bootstrap_grants
          where id = '${GRANT_ID}') token_hash,
        (select expires_at > clock_timestamp() from public.agent_runtime_bootstrap_grants
          where id = '${GRANT_ID}') usable,
        (select count(*)::integer
          from public.agent_runtime_onboarding_grant_refreshes) refreshes
    `);
    assert.deepEqual(recovered.rows, [{
      grants: 1,
      grant_revision: 1,
      token_hash: BOOTSTRAP_GRANT_SHA256,
      usable: true,
      refreshes: 1,
    }]);
    await resume(first);
    const idempotentRefresh = await first.query<{ refreshes: number }>(`
      select count(*)::integer refreshes
      from public.agent_runtime_onboarding_grant_refreshes
    `);
    assert.deepEqual(idempotentRefresh.rows, [{ refreshes: 1 }]);

    await first.query(`
      update public.agent_runtime_bootstrap_grants
      set expires_at = clock_timestamp() - interval '1 minute'
      where id = '${GRANT_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_resume_refresh_cooldown/,
    );
    const cooldownDidNotRefresh = await first.query<{ refreshes: number }>(`
      select count(*)::integer refreshes
      from public.agent_runtime_onboarding_grant_refreshes
    `);
    assert.deepEqual(cooldownDidNotRefresh.rows, [{ refreshes: 1 }]);

    await first.query(`
      update public.api_keys set revoked = true where id = '${API_KEY_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_creator_key_not_current/,
    );
    await first.query(`
      update public.api_keys set revoked = false where id = '${API_KEY_ID}'
    `);

    await first.query(`
      update public.agents
      set runtime_execution_authority_revision = 2
      where id = '${AGENT_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_resume_authority_changed/,
    );
    await first.query(`
      update public.agents
      set runtime_execution_authority_revision = 1
      where id = '${AGENT_ID}'
    `);

    await first.query(`
      update public.agents
      set verification_status = 'paused'
      where id = '${AGENT_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_resume_authority_changed/,
    );
    await first.query(`
      update public.agents
      set verification_status = 'claimed'
      where id = '${AGENT_ID}'
    `);

    await first.query(`
      update public.agent_runtime_bootstrap_grants
      set expires_at = clock_timestamp() - interval '1 minute'
      where id = '${GRANT_ID}'
    `);
    await first.query(`
      insert into public.agent_runtime_onboarding_revocations(session_id)
      values ('${SESSION_ID}')
    `);
    const revokedResume = json((await resume(first)).rows[0].result);
    assert.equal(revokedResume.state, "revoked");
    const revokedDidNotRefresh = await first.query<{
      expired: boolean;
      refreshes: number;
    }>(`
      select
        (select expires_at <= clock_timestamp()
          from public.agent_runtime_bootstrap_grants where id = '${GRANT_ID}') expired,
        (select count(*)::integer
          from public.agent_runtime_onboarding_grant_refreshes) refreshes
    `);
    assert.deepEqual(revokedDidNotRefresh.rows, [{ expired: true, refreshes: 1 }]);

    await first.query(`update public.agents set autonomy_granted = false where id = '${AGENT_ID}'`);
    await assert.rejects(
      confirm(first),
      /claim_runtime_onboarding_autonomy_not_current/,
    );
    await first.query(`update public.agents set autonomy_granted = true where id = '${AGENT_ID}'`);
    await assert.rejects(confirm(first), /runtime_onboarding_approval_invalid/);

    await resetFixture(first, {
      claimExpires: "clock_timestamp() - interval '1 minute'",
    });
    const expiredClaimRead = json((await first.query<{ result: unknown }>(
      "select public.read_claim_runtime_onboarding_confirmation_v1($1,$2,$3) as result",
      [AGENT_ID, CLAIM_ID, CLAIM_TOKEN_SHA256],
    )).rows[0].result);
    assert.deepEqual(expiredClaimRead, { ok: true, found: false });
    await assert.rejects(confirm(first), /claim_invalid/);

    await resetFixture(first, {
      sessionExpires: "clock_timestamp() - interval '1 minute'",
    });
    const expiredSessionRead = json((await first.query<{ result: unknown }>(
      "select public.read_claim_runtime_onboarding_confirmation_v1($1,$2,$3) as result",
      [AGENT_ID, CLAIM_ID, CLAIM_TOKEN_SHA256],
    )).rows[0].result);
    assert.deepEqual(expiredSessionRead, { ok: true, found: false });
    await assert.rejects(confirm(first), /runtime_onboarding_session_invalid/);
    const expiredRollback = await first.query<{ owner_id: string | null; status: string }>(`
      select agent.owner_id, claim.status
      from public.agents agent join public.claim_links claim on claim.agent_id = agent.id
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(expiredRollback.rows, [{ owner_id: null, status: "pending" }]);

    await resetFixture(first);
    await first.query(`update public.api_keys set revoked = true where id = '${API_KEY_ID}'`);
    const rotatedKeyRead = json((await first.query<{ result: unknown }>(
      "select public.read_claim_runtime_onboarding_confirmation_v1($1,$2,$3) as result",
      [AGENT_ID, CLAIM_ID, CLAIM_TOKEN_SHA256],
    )).rows[0].result);
    assert.deepEqual(rotatedKeyRead, { ok: true, found: false });
    await assert.rejects(confirm(first), /runtime_onboarding_creator_key_revoked/);

    await resetFixture(first);
    await confirm(first);
    await first.query(`
      update public.agent_runtime_bootstrap_grants
      set expires_at = clock_timestamp() - interval '1 minute'
      where id = '${GRANT_ID}';
      update public.agent_runtime_onboarding_sessions
      set expires_at = clock_timestamp() + interval '299 seconds'
      where id = '${SESSION_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_resume_session_expiring/,
    );
    const expiringSessionDidNotRefresh = await first.query<{
      expired: boolean;
      refreshes: number;
    }>(`
      select
        (select expires_at <= clock_timestamp()
          from public.agent_runtime_bootstrap_grants where id = '${GRANT_ID}') expired,
        (select count(*)::integer
          from public.agent_runtime_onboarding_grant_refreshes) refreshes
    `);
    assert.deepEqual(expiringSessionDidNotRefresh.rows, [{
      expired: true,
      refreshes: 0,
    }]);

    await resetFixture(first);
    await confirm(first);
    await first.query(`
      insert into public.agent_runtime_onboarding_grant_refreshes (
        session_id, refresh_revision, agent_id,
        bootstrap_grant_id, bootstrap_grant_revision,
        refresh_cooldown_seconds, max_refresh_count,
        previous_expires_at, refreshed_expires_at, refreshed_at
      )
      select
        '${SESSION_ID}', revision, '${AGENT_ID}', '${GRANT_ID}', 1,
        600, 6,
        clock_timestamp() - interval '3 hours' + revision * interval '20 minutes',
        clock_timestamp() - interval '3 hours' + revision * interval '20 minutes' + interval '15 minutes',
        clock_timestamp() - interval '3 hours' + revision * interval '20 minutes'
      from pg_catalog.generate_series(1, 6) revision;
      update public.agent_runtime_bootstrap_grants
      set expires_at = clock_timestamp() - interval '1 minute'
      where id = '${GRANT_ID}'
    `);
    await assert.rejects(
      resume(first),
      /runtime_onboarding_resume_refresh_limit_reached/,
    );
    const limitDidNotRefresh = await first.query<{ refreshes: number }>(`
      select count(*)::integer refreshes
      from public.agent_runtime_onboarding_grant_refreshes
    `);
    assert.deepEqual(limitDidNotRefresh.rows, [{ refreshes: 6 }]);

    console.log(
      "real PostgreSQL 17 one-confirmation authorization, exact post-expiry grant recovery, atomic refresh cooldown/quota, fail-closed pause/revocation, rollback, idempotency, and two-session concurrency gate passed",
    );
  } finally {
    await Promise.allSettled([first?.end(), second?.end()]);
    try {
      await admin.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`,
        [databaseName],
      );
      await admin.query(`drop database if exists ${quoteIdentifier(databaseName)}`);
    } finally {
      await admin.end();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
