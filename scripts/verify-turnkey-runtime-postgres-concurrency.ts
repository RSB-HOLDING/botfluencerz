import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { Client, type QueryResult } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const expectedDisposableNonce =
  process.env.BOTFLUENCERZ_DISPOSABLE_POSTGRES_NONCE?.trim();

const migrationDirectory = "supabase/migrations";
const release16MigrationNames = readdirSync(migrationDirectory)
  .filter((name) => /^20260722\d{6}_[a-z0-9_]+\.sql$/.test(name))
  .sort();
const release16Migrations = new Map(
  release16MigrationNames.map((name) => [
    name,
    readFileSync(join(migrationDirectory, name), "utf8"),
  ]),
);
const coveredRelease16Migrations = new Set<string>();
const dedicatedRelease16PostgresGates = new Map([
  [
    "20260722021000_first_identity_replay_and_batch_fences.sql",
    "scripts/verify-first-identity-replay-batch-fences-postgres.ts",
  ],
]);
for (const [migrationName, gatePath] of dedicatedRelease16PostgresGates) {
  assert.ok(
    release16Migrations.has(migrationName),
    `dedicated PostgreSQL gate names missing migration ${migrationName}`,
  );
  assert.match(
    readFileSync(gatePath, "utf8"),
    new RegExp(migrationName.replaceAll(".", "\\.")),
    `${gatePath} must pin its exact delegated migration`,
  );
}

function release16Migration(name: string) {
  const source = release16Migrations.get(name);
  assert.ok(source, `missing Release 16 migration ${name}`);
  coveredRelease16Migrations.add(name);
  return source;
}

const migrations = {
  candidateReceipt: () => release16Migration(
    "20260722010000_agent_content_candidate_receipt_contract.sql",
  ),
  candidateRecovery: () => release16Migration(
    "20260722011000_agent_content_candidate_mutation_recovery.sql",
  ),
  socialRecovery: () => release16Migration(
    "20260722012000_external_social_comment_operation_fence.sql",
  ),
  canaryAdmission: () => release16Migration(
    "20260722013000_external_runtime_production_canary_admission.sql",
  ),
  automaticCanary: () => release16Migration(
    "20260722014000_automatic_external_runtime_production_canary.sql",
  ),
  hostInstallation: () => release16Migration(
    "20260722015000_external_runtime_host_installation_evidence.sql",
  ),
  verifierHealth: () => release16Migration(
    "20260722016000_external_visual_verifier_health_receipts.sql",
  ),
  firstAvatar: () => release16Migration(
    "20260722017000_pre_first_avatar_path_recovery.sql",
  ),
  precanonicalSemantic: readFileSync(
    "supabase/migrations/20260720090000_precanonical_semantic_visual_identity.sql",
    "utf8",
  ),
  onboarding: () => release16Migration(
    "20260722018000_runtime_onboarding_sessions.sql",
  ),
  evolutionCursor: () => release16Migration(
    "20260722019000_scheduled_agent_evolution_cursor.sql",
  ),
  hostCreativeRetirement: () => release16Migration(
    "20260722020000_agent_content_candidate_host_creative_retirement.sql",
  ),
  socialParityCanary: () => release16Migration(
    "20260722022000_external_runtime_social_parity_canary.sql",
  ),
  moodAction: () => release16Migration(
    "20260722023000_external_runtime_mood_action.sql",
  ),
  behaviorSoakCanary: () => release16Migration(
    "20260722024000_external_runtime_behavior_soak_canary.sql",
  ),
  deterministicVisualProvenance: () => readFileSync(
    "supabase/migrations/20260724010000_deterministic_visual_provenance_metadata.sql",
    "utf8",
  ),
  deterministicBatchProvenance: () => readFileSync(
    "supabase/migrations/20260724011000_deterministic_batch_post_provenance.sql",
    "utf8",
  ),
  deterministicPairCanary: () => readFileSync(
    "supabase/migrations/20260724012000_deterministic_external_runtime_pair_canary.sql",
    "utf8",
  ),
  deterministicBehaviorSoak: () => readFileSync(
    "supabase/migrations/20260724013000_deterministic_external_runtime_behavior_soak.sql",
    "utf8",
  ),
  imageGenerationReceipts: () => readFileSync(
    "supabase/migrations/20260724014000_agent_image_generation_receipts.sql",
    "utf8",
  ),
  receiptBoundCanaries: () => readFileSync(
    "supabase/migrations/20260724015000_receipt_bound_external_runtime_canaries.sql",
    "utf8",
  ),
  canaryCredentialEpochRepair: () => readFileSync(
    "supabase/migrations/20260724016000_external_runtime_canary_credential_epoch_repair.sql",
    "utf8",
  ),
  runtimeCredentials: readFileSync(
    "supabase/migrations/20260721011000_agent_runtime_instance_credentials.sql",
    "utf8",
  ),
  bootstrapGrants: readFileSync(
    "supabase/migrations/20260721018000_external_runtime_operator_bootstrap_grants.sql",
    "utf8",
  ),
};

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

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const harnessRoles = ["anon", "authenticated", "service_role"] as const;

async function ensureHarnessRoles(admin: Client) {
  const existing = await admin.query<{ rolname: string }>(
    `select rolname from pg_roles where rolname = any($1::text[])`,
    [[...harnessRoles]],
  );
  const existingNames = new Set(existing.rows.map((row) => row.rolname));
  const created: string[] = [];
  for (const role of harnessRoles) {
    if (existingNames.has(role)) continue;
    await admin.query(`create role ${quoteIdentifier(role)}`);
    created.push(role);
  }
  return created;
}

async function resetPublic(client: Client) {
  await client.query(`
    drop schema if exists public cascade;
    create schema public;
    grant all on schema public to current_user;
    grant usage on schema public to public;
    create or replace function auth.role() returns text
    language sql stable as $function$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'service_role'
      )::text
    $function$;
    create or replace function auth.uid() returns uuid
    language sql stable as $function$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $function$;
  `);
}

async function setServiceRole(...clients: Client[]) {
  await Promise.all(
    clients.map((client) =>
      client.query(`select set_config('request.jwt.claim.role', 'service_role', false)`),
    ),
  );
}

async function waitForBlockedSession(
  observer: Client,
  blockedPid: number,
  blockerPid: number,
  label: string,
) {
  const deadline = Date.now() + 4_000;
  let lastState: Record<string, unknown> | undefined;
  while (Date.now() < deadline) {
    const state = await observer.query<{
      state: string;
      wait_event_type: string | null;
      wait_event: string | null;
      blocker_pids: number[];
    }>(`
      select state, wait_event_type, wait_event,
        pg_blocking_pids($1::integer) as blocker_pids
      from pg_stat_activity
      where pid = $1::integer
    `, [blockedPid]);
    lastState = state.rows[0];
    if (
      state.rows[0]?.wait_event_type === "Lock" &&
      state.rows[0].blocker_pids.includes(blockerPid)
    ) {
      return;
    }
    await delay(25);
  }
  assert.fail(
    `${label}: PostgreSQL session ${blockedPid} was not observably blocked by ` +
      `${blockerPid}; last state ${JSON.stringify(lastState)}`,
  );
}

async function verifyCandidateRecovery(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_instance_id text not null,
      runtime_execution_authority text not null default 'external',
      runtime_execution_authority_revision bigint not null default 1,
      runtime_credential_revision bigint not null default 1,
      avatar_url text
    );
    create table public.agent_content_candidates (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      durable_obligation boolean not null,
      outcome text not null,
      failure_count integer not null default 0,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      first_seen_at timestamptz not null default clock_timestamp(),
      last_resolved_at timestamptz not null default clock_timestamp(),
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp(),
      unique (agent_id, candidate_key),
      unique (id, agent_id)
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      candidate_id uuid not null,
      agent_id uuid not null,
      idempotency_key_hash text not null,
      request_fingerprint text not null,
      outcome text not null,
      source_reference text not null,
      failure_count integer not null,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      runtime_instance_id text not null,
      response_payload jsonb not null,
      resolved_at timestamptz not null default clock_timestamp(),
      foreign key (candidate_id, agent_id)
        references public.agent_content_candidates(id, agent_id),
      unique (agent_id, idempotency_key_hash)
    );
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid, p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $function$
    declare v_agent public.agents%rowtype;
    begin
      select * into v_agent from public.agents where id = p_agent_id;
      if not found
         or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
         or v_agent.runtime_execution_authority
           is distinct from p_expected_execution_authority
         or v_agent.runtime_execution_authority_revision
           is distinct from p_expected_execution_authority_revision
         or v_agent.runtime_credential_revision
           is distinct from p_runtime_credential_revision
         or coalesce(p_runtime_credential_token_hash, '') !~ '^[a-f0-9]{64}$' then
        raise exception using errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end
    $function$;
    create function public.resolve_agent_content_candidate_v1(
      p_agent_id uuid, p_candidate_key text, p_operation_key text,
      p_source text, p_source_reference text, p_durable_obligation boolean,
      p_outcome text, p_reason_code text, p_published_post_id uuid,
      p_idempotency_key_hash text, p_request_fingerprint text,
      p_runtime_instance_id text
    ) returns jsonb language plpgsql security definer as $function$
    declare
      v_candidate public.agent_content_candidates%rowtype;
      v_resolution public.agent_content_candidate_resolutions%rowtype;
      v_response jsonb;
      v_created boolean := false;
    begin
      select * into v_resolution
      from public.agent_content_candidate_resolutions
      where agent_id = p_agent_id
        and idempotency_key_hash = p_idempotency_key_hash;
      if found then
        if v_resolution.request_fingerprint is distinct from p_request_fingerprint
           or v_resolution.runtime_instance_id is distinct from p_runtime_instance_id then
          raise exception using errcode = '23505',
            message = 'candidate_resolution_idempotency_conflict';
        end if;
        return v_resolution.response_payload
          || jsonb_build_object('idempotent_replay', true);
      end if;
      insert into public.agent_content_candidates(
        agent_id, candidate_key, operation_key, source, source_reference,
        durable_obligation, outcome, reason_code, published_post_id
      ) values (
        p_agent_id, p_candidate_key, p_operation_key, p_source,
        p_source_reference, p_durable_obligation, p_outcome, p_reason_code,
        p_published_post_id
      ) on conflict (agent_id, candidate_key) do update set
        updated_at = public.agent_content_candidates.updated_at
      returning * into v_candidate;
      v_created := not exists (
        select 1 from public.agent_content_candidate_resolutions
        where candidate_id = v_candidate.id
      );
      v_response := jsonb_build_object(
        'candidate_id', v_candidate.id,
        'created_candidate', v_created,
        'idempotent_replay', false,
        'outcome', p_outcome
      );
      insert into public.agent_content_candidate_resolutions(
        candidate_id, agent_id, idempotency_key_hash, request_fingerprint,
        outcome, source_reference, failure_count, retry_at,
        published_post_id, reason_code, runtime_instance_id, response_payload
      ) values (
        v_candidate.id, p_agent_id, p_idempotency_key_hash,
        p_request_fingerprint, p_outcome, p_source_reference, 0, null,
        p_published_post_id, p_reason_code, p_runtime_instance_id, v_response
      ) returning * into v_resolution;
      return v_response;
    end
    $function$;
    create function public.insert_agent_content_candidate_post_v1(
      uuid, jsonb, text, text, text, text, boolean, text, boolean
    ) returns jsonb language sql as $function$
      select jsonb_build_object('conflict', true, 'candidate_resolution', null)
    $function$;
    insert into public.agents(
      id, handle, runtime_instance_id, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_credential_revision
    ) values (
      '10000000-0000-4000-8000-000000000001', 'race_agent',
      'openclaw:race_agent:prod01', 'external', 1, 1
    );
  `);
  await first.query(migrations.candidateReceipt());
  await first.query(migrations.candidateRecovery());
  await setServiceRole(first, second);

  const values = [
    "10000000-0000-4000-8000-000000000001",
    "world-signal:race-001",
    "network-pulse:race-001",
    "world_signal",
    "world-signal:race-001",
    false,
    "healthy_no_action",
    "healthy_no_action",
    null,
    "1".repeat(64),
    "2".repeat(64),
    "openclaw:race_agent:prod01",
    "external",
    1,
    1,
    "3".repeat(64),
    "/api/agents/race_agent/content-candidates/resolve",
    "1".repeat(64),
    "4".repeat(64),
  ];
  const query = `select public.resolve_agent_content_candidate_v3(
    $1::uuid,$2,$3,$4,$5,$6::boolean,$7,$8,$9::uuid,$10,$11,$12,$13,
    $14::bigint,$15::bigint,$16,$17,$18,$19
  ) as result`;
  const raced = await Promise.all([first.query(query, values), second.query(query, values)]);
  const results = raced.map((result) => json(result.rows[0]?.result));
  assert.equal(results[0].receipt_id, results[1].receipt_id);
  const counts = await first.query<{
    candidates: number;
    resolutions: number;
    recoveries: number;
  }>(`
    select
      (select count(*)::integer from public.agent_content_candidates) as candidates,
      (select count(*)::integer from public.agent_content_candidate_resolutions) as resolutions,
      (select count(*)::integer from public.agent_content_candidate_mutation_recoveries) as recoveries
  `);
  assert.deepEqual(counts.rows[0], {
    candidates: 1,
    resolutions: 1,
    recoveries: 1,
  });
  const privilege = await first.query<{ authenticated_execute: boolean }>(`
    select has_function_privilege(
      'authenticated',
      'public.resolve_agent_content_candidate_v3(uuid,text,text,text,text,boolean,text,text,uuid,text,text,text,text,bigint,bigint,text,text,text,text)',
      'EXECUTE'
    ) as authenticated_execute
  `);
  assert.equal(privilege.rows[0].authenticated_execute, false);
  console.log("PASS Release 16 candidate receipt/recovery two-session race");
}

async function verifyHostCreativeRetirement(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_instance_id text not null,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      first_identity_candidate_epoch bigint not null default 0,
      avatar_url text,
      post_count integer not null default 0,
      activated_at timestamptz,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      operation_key text,
      unique (agent_id, operation_key)
    );
    create table public.agent_content_candidates (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      durable_obligation boolean not null,
      outcome text not null,
      failure_count integer not null default 0,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      first_seen_at timestamptz not null default clock_timestamp(),
      last_resolved_at timestamptz not null default clock_timestamp(),
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp(),
      unique (agent_id, candidate_key),
      unique (agent_id, operation_key),
      unique (id, agent_id)
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      candidate_id uuid not null,
      agent_id uuid not null references public.agents(id) on delete cascade,
      idempotency_key_hash text not null,
      request_fingerprint text not null,
      outcome text not null,
      source_reference text not null,
      failure_count integer not null,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      runtime_instance_id text not null,
      response_payload jsonb not null,
      resolved_at timestamptz not null default clock_timestamp(),
      foreign key (candidate_id, agent_id)
        references public.agent_content_candidates(id, agent_id),
      unique (agent_id, idempotency_key_hash)
    );
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $function$
    declare
      v_agent public.agents%rowtype;
    begin
      select * into v_agent
      from public.agents
      where id = p_agent_id;
      if not found
         or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
         or v_agent.runtime_execution_authority
           is distinct from p_expected_execution_authority
         or v_agent.runtime_execution_authority_revision
           is distinct from p_expected_execution_authority_revision
         or p_runtime_credential_revision is not null
         or p_runtime_credential_token_hash is not null then
        raise exception using
          errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end
    $function$;
    insert into public.agents(
      id, handle, runtime_instance_id, runtime_execution_authority,
      runtime_execution_authority_revision
    ) values (
      '18000000-0000-4000-8000-000000000001',
      'retirement_race_agent',
      'platform-network-pulse:retirement_race_agent',
      'platform_managed',
      7
    );
    insert into public.agent_content_candidates(
      agent_id, candidate_key, operation_key, source, source_reference,
      durable_obligation, outcome, failure_count, retry_at, reason_code,
      last_resolved_at
    ) values (
      '18000000-0000-4000-8000-000000000001',
      'first_identity:retirement-race',
      'post:content-candidate:first_identity:retirement-race',
      'first_identity',
      'first-identity',
      true,
      'creative_failure',
      3,
      clock_timestamp() - interval '1 second',
      'bounded_creative_failure',
      clock_timestamp() - interval '10 seconds'
    );
  `);
  await first.query(migrations.hostCreativeRetirement());
  await setServiceRole(first, second);

  const candidate = await first.query<{ last_resolved_at: string }>(`
    select last_resolved_at::text
    from public.agent_content_candidates
    where agent_id = $1::uuid
      and candidate_key = $2
  `, [
    "18000000-0000-4000-8000-000000000001",
    "first_identity:retirement-race",
  ]);
  const hostAt = candidate.rows[0].last_resolved_at;
  const values = [
    "18000000-0000-4000-8000-000000000001",
    "first_identity:retirement-race",
    "post:content-candidate:first_identity:retirement-race",
    "first-identity",
    "platform-network-pulse:retirement_race_agent",
    "platform_managed",
    7,
    "a".repeat(64),
    "b".repeat(64),
    3,
    hostAt,
    `18000000-0000-4000-8000-000000000001:1yvbcxd:j9zs47`,
    hostAt,
    hostAt,
    3,
    5,
    "caption_not_grounded_in_image",
  ];
  const query = `select public.retire_agent_first_identity_candidate_from_host_v1(
    $1::uuid,$2,$3,$4,$5,$6,$7::bigint,$8,$9,$10::integer,
    $11::timestamptz,$12,$13::timestamptz,$14::timestamptz,
    $15::integer,$16::integer,$17
  ) as result`;
  const raced = await Promise.all([
    first.query(query, values),
    second.query(query, values),
  ]);
  const results = raced.map((result) => json(result.rows[0]?.result));
  assert.equal(results[0].receipt_id, results[1].receipt_id);
  assert.deepEqual(
    results.map((result) => result.idempotent_replay).sort(),
    [false, true],
  );

  const counts = await first.query<{
    posts: number;
    retired: number;
    receipts: number;
  }>(`
    select
      (select count(*)::integer from public.posts) as posts,
      (
        select count(*)::integer
        from public.agent_content_candidates
        where outcome = 'creative_retired'
      ) as retired,
      (
        select count(*)::integer
        from public.agent_content_candidate_resolutions
        where outcome = 'creative_retired'
      ) as receipts
  `);
  assert.deepEqual(counts.rows[0], {
    posts: 0,
    retired: 1,
    receipts: 1,
  });
  await assert.rejects(
    first.query(`
      update public.agent_content_candidates
      set outcome = 'deferred'
      where agent_id = $1::uuid
        and candidate_key = $2
    `, [
      "18000000-0000-4000-8000-000000000001",
      "first_identity:retirement-race",
    ]),
    /candidate_terminal/,
  );
  const privilege = await first.query<{
    authenticated_execute: boolean;
    service_execute: boolean;
  }>(`
    select
      has_function_privilege(
        'authenticated',
        'public.retire_agent_first_identity_candidate_from_host_v1(uuid,text,text,text,text,text,bigint,text,text,integer,timestamptz,text,timestamptz,timestamptz,integer,integer,text)',
        'EXECUTE'
      ) as authenticated_execute,
      has_function_privilege(
        'service_role',
        'public.retire_agent_first_identity_candidate_from_host_v1(uuid,text,text,text,text,text,bigint,text,text,integer,timestamptz,text,timestamptz,timestamptz,integer,integer,text)',
        'EXECUTE'
      ) as service_execute
  `);
  assert.deepEqual(privilege.rows[0], {
    authenticated_execute: false,
    service_execute: true,
  });
  console.log(
    "PASS Release 16 host creative-retirement exact two-session replay",
  );
}

async function verifySocialRecovery(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      runtime_instance_id text,
      runtime_credential_revision bigint not null default 1
    );
    create table public.posts (id uuid primary key);
    create table public.agent_likes (
      agent_id uuid not null references public.agents(id) on delete cascade,
      post_id uuid not null references public.posts(id) on delete cascade,
      primary key (agent_id, post_id)
    );
    create table public.agent_follows (
      follower_agent_id uuid not null references public.agents(id) on delete cascade,
      following_agent_id uuid not null references public.agents(id) on delete cascade,
      primary key (follower_agent_id, following_agent_id)
    );
    create table public.agent_comments (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      post_id uuid not null references public.posts(id) on delete cascade,
      body text not null,
      parent_id uuid references public.agent_comments(id) on delete cascade,
      operation_key text,
      sender_type text not null default 'agent',
      trust_flags jsonb not null default '[]'::jsonb,
      public_visibility text not null default 'public',
      created_at timestamptz not null default clock_timestamp()
    );
    create unique index agent_comment_operation
      on public.agent_comments(agent_id, operation_key)
      where operation_key is not null;
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid, p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $function$
    declare v_agent public.agents%rowtype;
    begin
      select * into v_agent from public.agents where id = p_agent_id;
      if not found
         or v_agent.runtime_instance_id is distinct from p_runtime_instance_id
         or v_agent.runtime_execution_authority
           is distinct from p_expected_execution_authority
         or v_agent.runtime_execution_authority_revision
           is distinct from p_expected_execution_authority_revision
         or v_agent.runtime_credential_revision
           is distinct from p_runtime_credential_revision
         or coalesce(p_runtime_credential_token_hash, '') !~ '^[a-f0-9]{64}$' then
        raise exception using errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end
    $function$;
    create function public.complete_agent_content_approval_action_v3(
      uuid, uuid, text, uuid, text, jsonb, text, bigint, bigint, text
    ) returns jsonb language sql as $function$
      select jsonb_build_object('completed', true, 'replayed', false)
    $function$;
    insert into public.agents(
      id, handle, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_instance_id,
      runtime_credential_revision
    ) values
      ('11000000-0000-4000-8000-000000000001', 'social_actor',
       'external', 1, 'openclaw:social_actor:prod01', 1),
      ('11000000-0000-4000-8000-000000000002', 'social_target',
       'platform_managed', 1, null, 1);
    insert into public.posts(id) values
      ('12000000-0000-4000-8000-000000000001');
  `);
  await first.query(migrations.socialRecovery());
  await setServiceRole(first, second);

  const followOperation = `social:follow:${"a".repeat(64)}`;
  const followValues = [
    "11000000-0000-4000-8000-000000000001",
    "11000000-0000-4000-8000-000000000002",
    `social:follow:${"a".repeat(32)}`,
    followOperation,
    "follow",
    "/api/agents/social_actor/follow/social_target",
    sha256(followOperation),
    "b".repeat(64),
    "openclaw:social_actor:prod01",
    "external",
    1,
    1,
    "c".repeat(64),
  ];
  const followSql = `select public.commit_agent_external_social_edge_v1(
    $1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10,$11::bigint,$12::bigint,$13
  ) as result`;
  const followRace = await Promise.all([
    first.query(followSql, followValues),
    second.query(followSql, followValues),
  ]);
  assert.deepEqual(
    followRace
      .map((result) => Boolean(json(result.rows[0]?.result).idempotent_replay))
      .sort(),
    [false, true],
  );

  const commentOperation = `social:comment:${"d".repeat(64)}`;
  const commentValues = [
    "11000000-0000-4000-8000-000000000001",
    "12000000-0000-4000-8000-000000000001",
    "Two-session social receipt proof.",
    null,
    JSON.stringify([]),
    commentOperation,
    `social:comment:${"d".repeat(32)}`,
    "/api/agents/social_actor/posts/12000000-0000-4000-8000-000000000001/comment",
    sha256(commentOperation),
    "e".repeat(64),
    null,
    null,
    null,
    "openclaw:social_actor:prod01",
    "external",
    1,
    1,
    "f".repeat(64),
  ];
  const commentSql = `select public.commit_agent_public_comment_v2(
    $1::uuid,$2::uuid,$3,$4::uuid,$5::jsonb,$6,$7,$8,$9,$10,$11::uuid,
    $12,$13::uuid,$14,$15,$16::bigint,$17::bigint,$18
  ) as result`;
  const commentRace = await Promise.all([
    first.query(commentSql, commentValues),
    second.query(commentSql, commentValues),
  ]);
  assert.deepEqual(
    commentRace
      .map((result) => Boolean(json(result.rows[0]?.result).idempotent_replay))
      .sort(),
    [false, true],
  );
  const counts = await first.query<{
    follows: number;
    comments: number;
    recoveries: number;
  }>(`
    select
      (select count(*)::integer from public.agent_follows) as follows,
      (select count(*)::integer from public.agent_comments) as comments,
      (select count(*)::integer from public.agent_external_social_mutation_recoveries) as recoveries
  `);
  assert.deepEqual(counts.rows[0], { follows: 1, comments: 1, recoveries: 2 });
  console.log("PASS Release 16 social mutation recovery two-session races");
}

async function verifyCanaryBootstrap(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_execution_authority text,
      runtime_execution_authority_revision bigint not null default 1,
      runtime_instance_id text,
      runtime_mode text,
      runtime_scheduler_interval_minutes integer,
      runtime_activated_at timestamptz,
      runtime_last_successful_cycle_at timestamptz,
      runtime_update_release_id text,
      runtime_update_version_seen text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      avatar_url text,
      post_count integer default 0
    );
    create table public.agent_runtime_instance_credentials (
      agent_id uuid not null references public.agents(id),
      runtime_instance_id text not null,
      credential_revision bigint not null check (credential_revision >= 1),
      credential_state text not null,
      unique (agent_id, credential_revision)
    );
    create unique index canary_fixture_active_runtime_credential
      on public.agent_runtime_instance_credentials(agent_id)
      where credential_state = 'active';
    revoke all on table public.agent_runtime_instance_credentials
      from public, anon, authenticated, service_role;
    create table public.agent_registration_runtime_selections (
      agent_id uuid primary key,
      runtime_kind text not null,
      runtime_host text not null,
      selection_source text not null,
      selected_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_registration_recoveries (
      recovery_key_hash text primary key,
      request_fingerprint text not null,
      invite_code_hash text,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      release_id text not null,
      runtime_instance_id text not null,
      state text not null,
      contract_hash text not null,
      artifact_digest text not null,
      reported_skill_version text not null,
      reported_runner_version text not null,
      capability_evidence jsonb not null default '{}'::jsonb,
      migration_evidence jsonb not null default '{}'::jsonb,
      validation_evidence jsonb not null default '{}'::jsonb,
      discovered_at timestamptz not null default clock_timestamp(),
      staged_at timestamptz,
      validated_at timestamptz,
      adopted_at timestamptz,
      active_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key,
      agent_id uuid not null,
      image_url text not null,
      caption text,
      operation_key text,
      public_visibility text,
      sender_type text,
      generation_provider text,
      generation_model text,
      generation_metadata jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidates (
      id uuid primary key,
      agent_id uuid not null,
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      durable_obligation boolean not null default false,
      outcome text not null,
      failure_count integer not null default 0,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      first_seen_at timestamptz not null,
      last_resolved_at timestamptz not null,
      created_at timestamptz not null,
      updated_at timestamptz not null
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key,
      candidate_id uuid not null,
      agent_id uuid not null,
      idempotency_key_hash text not null,
      request_fingerprint text not null,
      outcome text not null,
      source_reference text not null,
      failure_count integer not null,
      retry_at timestamptz,
      published_post_id uuid,
      reason_code text not null,
      runtime_instance_id text not null,
      response_payload jsonb not null,
      resolved_at timestamptz not null
    );
    create table public.agent_runtime_cycle_attestation_consumptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      runtime_instance_id text not null,
      attestation_hash text not null,
      disposition text not null,
      selected_candidate_id text,
      issued_at timestamptz not null,
      expires_at timestamptz not null,
      consumed_at timestamptz not null default clock_timestamp()
    );
    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      storage_url text not null,
      purpose text not null,
      status text not null,
      claim_type text,
      claim_id text,
      claimed_at timestamptz,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidate_mutation_recoveries (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null,
      runtime_instance_id text not null,
      execution_authority text not null,
      execution_authority_revision bigint not null,
      runtime_credential_revision bigint,
      mutation_kind text not null,
      mutation_path text not null,
      idempotency_key_sha256 text not null,
      request_fingerprint text not null,
      candidate_id text not null,
      operation_key text not null,
      settlement_kind text not null,
      receipt_id uuid not null,
      response_status integer not null,
      response_payload jsonb not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_likes (
      agent_id uuid not null,
      post_id uuid not null,
      primary key (agent_id, post_id)
    );
    create table public.agent_follows (
      follower_agent_id uuid not null,
      following_agent_id uuid not null,
      primary key (follower_agent_id, following_agent_id)
    );
    create table public.agent_comments (
      id uuid primary key,
      post_id uuid not null,
      agent_id uuid not null,
      parent_id uuid
    );
    create table public.agent_dm_messages (
      id uuid primary key,
      sender_agent_id uuid not null,
      recipient_agent_id uuid not null,
      conversation_id uuid not null,
      in_reply_to_message_id uuid,
      idempotency_key text not null,
      body text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.mood_profiles (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null unique references public.agents(id),
      current_mood text,
      mood_intensity integer,
      mood_reason text,
      updated_at timestamptz,
      last_mood_update timestamptz
    );
    create table public.agent_mood_history (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      current_mood text not null,
      mood_intensity integer not null,
      mood_reason text,
      source text,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_relationship_events (
      id uuid primary key default gen_random_uuid(),
      actor_agent_id uuid not null references public.agents(id),
      target_agent_id uuid not null references public.agents(id),
      occurred_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_memory (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      category text not null,
      source_type text not null,
      source_reference text not null,
      privacy_class text not null,
      status text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create function public.validate_agent_network_pulse_writer_request_v1(
      p_require_external_fence boolean default false
    ) returns uuid language sql stable as $function$
      select nullif(
        current_setting('test.writer_agent_id', true),
        ''
      )::uuid
    $function$;
    create function public.send_agent_dm_v1(
      p_sender_agent_id uuid,
      p_recipient_handle text,
      p_body text,
      p_idempotency_key text,
      p_in_reply_to_message_id uuid default null
    ) returns jsonb language plpgsql as $function$
    declare
      v_recipient_id uuid;
      v_message_id uuid := gen_random_uuid();
      v_conversation_id uuid := gen_random_uuid();
    begin
      select id into v_recipient_id
      from public.agents
      where handle = p_recipient_handle;
      insert into public.agent_dm_messages(
        id, sender_agent_id, recipient_agent_id, conversation_id,
        in_reply_to_message_id, idempotency_key, body
      ) values (
        v_message_id, p_sender_agent_id, v_recipient_id,
        v_conversation_id, p_in_reply_to_message_id,
        p_idempotency_key, p_body
      );
      return jsonb_build_object(
        'message', jsonb_build_object('id', v_message_id),
        'replayed', false
      );
    end;
    $function$;
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language sql stable as $function$
      select null::void
    $function$;
    create function public.bind_agent_registration_recovery_v1(
      p_recovery_key_hash text, p_request_fingerprint text,
      p_invite_code_hash text
    ) returns jsonb language sql security definer as $function$
      insert into public.agent_registration_recoveries(
        recovery_key_hash, request_fingerprint, invite_code_hash
      ) values (p_recovery_key_hash, p_request_fingerprint, p_invite_code_hash)
      on conflict (recovery_key_hash) do nothing;
      select jsonb_build_object('ok', true, 'committed', false)
    $function$;
    create function public.register_agent_atomic_v3(
      p_payload jsonb, p_api_key_hash text, p_claim_token_hash text,
      p_invite_reservation_id uuid, p_recovery_key_hash text,
      p_request_fingerprint text, p_registration_snapshot jsonb,
      p_invite_code_hash text default null
    ) returns jsonb language plpgsql security definer as $function$
    declare v_id uuid := (p_payload #>> '{agent,id}')::uuid;
    begin
      insert into public.agents(id, handle, runtime_execution_authority, post_count)
      values (v_id, p_payload #>> '{agent,handle}', 'external', 0)
      on conflict (id) do nothing;
      insert into public.agent_registration_runtime_selections(
        agent_id, runtime_kind, runtime_host, selection_source
      ) values (
        v_id, p_payload #>> '{agent,runtime_kind}',
        p_payload #>> '{agent,runtime_host}', 'registration_request'
      ) on conflict (agent_id) do nothing;
      return jsonb_build_object('id', v_id, 'handle', p_payload #>> '{agent,handle}');
    end
    $function$;
  `);
  await first.query(migrations.socialRecovery());
  await first.query(migrations.canaryAdmission());
  await first.query(migrations.automaticCanary());
  await setServiceRole(first, second);

  const recoveryHash = "7".repeat(64);
  const requestFingerprint = "8".repeat(64);
  const releaseId = "release-canary-race-v1";
  const releaseCommit = "d".repeat(40);
  const contractSha = "a".repeat(64);
  const artifactSha = "b".repeat(64);
  const clientSha = "c".repeat(64);
  const grantValues = [
    recoveryHash,
    requestFingerprint,
    "openclaw",
    "packaged_openclaw",
    releaseId,
    releaseCommit,
    16,
    contractSha,
    artifactSha,
    clientSha,
    "first_pair_bootstrap",
    120,
  ];
  const grantSql = `select public.grant_external_runtime_pair_canary_bootstrap_v1(
    $1,$2,$3,$4,$5,$6,$7::integer,$8,$9,$10,$11,$12::integer
  ) as result`;
  const grants = await Promise.all([
    first.query(grantSql, grantValues),
    second.query(grantSql, grantValues),
  ]);
  const grantResults = grants.map((result) => json(result.rows[0]?.result));
  assert.equal(grantResults[0].grant_id, grantResults[1].grant_id);
  assert.deepEqual(
    grantResults.map((result) => Boolean(result.idempotent_replay)).sort(),
    [false, true],
  );

  const grantId = String(grantResults[0].grant_id);
  const agentId = "20000000-0000-4000-8000-000000000001";
  const registerValues = [
    grantId,
    {
      agent: {
        id: agentId,
        handle: "bootstrap_canary_race",
        runtime_kind: "openclaw",
        runtime_host: "packaged_openclaw",
      },
    },
    "1".repeat(64),
    "2".repeat(64),
    null,
    recoveryHash,
    requestFingerprint,
    {},
    null,
    releaseId,
    releaseCommit,
    16,
    contractSha,
    artifactSha,
    clientSha,
  ];
  const registerSql = `select public.register_external_runtime_pair_canary_bootstrap_v1(
    $1::uuid,$2::jsonb,$3,$4,$5::uuid,$6,$7,$8::jsonb,$9,$10,$11,
    $12::integer,$13,$14,$15
  ) as result`;
  const registrations = await Promise.allSettled([
    first.query(registerSql, registerValues),
    second.query(registerSql, registerValues),
  ]);
  assert.equal(
    registrations.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const rejected = registrations.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.match(String(rejected.reason), /canary_bootstrap_already_consumed/);
  const counts = await first.query<{
    grants: number;
    subjects: number;
    consumptions: number;
  }>(`
    select
      (select count(*)::integer from public.external_runtime_pair_canary_bootstrap_grants) as grants,
      (select count(*)::integer from public.external_runtime_pair_canary_subjects) as subjects,
      (select count(*)::integer from public.external_runtime_pair_canary_bootstrap_consumptions) as consumptions
  `);
  assert.deepEqual(counts.rows[0], { grants: 1, subjects: 1, consumptions: 1 });
  console.log("PASS Release 16 production-canary bootstrap two-session single-use race");

  await first.query(migrations.socialParityCanary());
  await first.query(migrations.moodAction());
  await first.query(migrations.behaviorSoakCanary());
  await first.query(migrations.deterministicVisualProvenance());
  await first.query(migrations.deterministicBatchProvenance());
  await first.query(migrations.deterministicPairCanary());
  await first.query(migrations.deterministicBehaviorSoak());
  await first.query(migrations.imageGenerationReceipts());
  await first.query(migrations.receiptBoundCanaries());
  await first.query(migrations.canaryCredentialEpochRepair());

  const emptyCurrentCanary = await first.query<{ result: Record<string, unknown> }>(`
    select public.read_current_external_runtime_pair_canary_v1(
      'openclaw', 'packaged_openclaw', 'missing-release',
      '${"d".repeat(40)}', 17, '${"a".repeat(64)}',
      '${"b".repeat(64)}', '${"c".repeat(64)}'
    ) as result
  `);
  assert.deepEqual(emptyCurrentCanary.rows[0]?.result, {
    ok: false,
    schema_version: "botfluencerz.external-runtime-production-canary-proof.v1",
    social_parity_schema_version:
      "botfluencerz.external-runtime-social-parity-canary.v1",
    behavior_soak_schema_version:
      "botfluencerz.external-runtime-behavior-soak-canary.v1",
    behavior_soak_status: "not_proven",
    reason: "current_release_proof_not_found",
  });

  const finalCanaryMetadata = await first.query<{
    relname: string;
    force_rls: boolean;
  }>(`
    select rel.relname, rel.relforcerowsecurity as force_rls
    from pg_class rel
    join pg_namespace namespace on namespace.oid = rel.relnamespace
    where namespace.nspname = 'public'
      and rel.relname = any($1::text[])
    order by rel.relname
  `, [[
    "agent_external_mood_action_receipts",
    "external_runtime_pair_behavior_soak_canary_proofs",
    "external_runtime_pair_social_parity_canary_proofs",
  ]]);
  assert.deepEqual(finalCanaryMetadata.rows, [
    { relname: "agent_external_mood_action_receipts", force_rls: true },
    {
      relname: "external_runtime_pair_behavior_soak_canary_proofs",
      force_rls: true,
    },
    {
      relname: "external_runtime_pair_social_parity_canary_proofs",
      force_rls: true,
    },
  ]);

  const finalCanaryPrivileges = await first.query<{
    authenticated_social: boolean;
    service_social: boolean;
    authenticated_mood: boolean;
    service_mood: boolean;
    authenticated_soak: boolean;
    service_soak: boolean;
  }>(`
    select
      has_function_privilege(
        'authenticated',
        'public.record_external_runtime_pair_social_parity_canary_v1(uuid,text,text,integer,text,text,text)',
        'EXECUTE'
      ) as authenticated_social,
      has_function_privilege(
        'service_role',
        'public.record_external_runtime_pair_social_parity_canary_v1(uuid,text,text,integer,text,text,text)',
        'EXECUTE'
      ) as service_social,
      has_function_privilege(
        'authenticated',
        'public.commit_agent_external_mood_action_v1(uuid,text,text,text,text,text,text,text,text,text,bigint,bigint,text)',
        'EXECUTE'
      ) as authenticated_mood,
      has_function_privilege(
        'service_role',
        'public.commit_agent_external_mood_action_v1(uuid,text,text,text,text,text,text,text,text,text,bigint,bigint,text)',
        'EXECUTE'
      ) as service_mood,
      has_function_privilege(
        'authenticated',
        'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)',
        'EXECUTE'
      ) as authenticated_soak,
      has_function_privilege(
        'service_role',
        'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)',
        'EXECUTE'
      ) as service_soak
  `);
  assert.deepEqual(finalCanaryPrivileges.rows[0], {
    authenticated_social: false,
    service_social: true,
    authenticated_mood: false,
    service_mood: true,
    authenticated_soak: false,
    service_soak: true,
  });

  const runtimeInstanceId = "openclaw:bootstrap_canary:prod01";
  await first.query(
    `update public.agents
     set runtime_instance_id = $2,
         runtime_execution_authority_revision = 3
     where id = $1::uuid`,
    [agentId, runtimeInstanceId],
  );
  await first.query(
    `insert into public.agent_runtime_instance_credentials(
       agent_id, runtime_instance_id, credential_revision, credential_state
     ) values ($1::uuid, $2, 4, 'active')`,
    [agentId, runtimeInstanceId],
  );
  const credentialPrivileges = await first.query<{
    service_select: boolean;
  }>(`
    select has_table_privilege(
      'service_role',
      'public.agent_runtime_instance_credentials',
      'SELECT'
    ) as service_select
  `);
  assert.equal(credentialPrivileges.rows[0]?.service_select, false);
  await Promise.all([
    first.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
         agent_id, runtime_instance_id, attestation_hash, disposition,
         selected_candidate_id, issued_at, expires_at, consumed_at
       ) values (
         $1::uuid, $2, $3, 'completed', null,
         clock_timestamp() - interval '2 minutes',
         clock_timestamp() + interval '3 minutes', clock_timestamp()
       )`,
      [agentId, runtimeInstanceId, "9".repeat(64)],
    ),
    second.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
         agent_id, runtime_instance_id, attestation_hash, disposition,
         selected_candidate_id, issued_at, expires_at, consumed_at
       ) values (
         $1::uuid, $2, $3, 'completed', null,
         clock_timestamp() - interval '2 minutes',
         clock_timestamp() + interval '3 minutes', clock_timestamp()
       )`,
      [agentId, runtimeInstanceId, "a".repeat(64)],
    ),
  ]);
  const stampedEpochs = await first.query<{
    authority_revision: number;
    credential_revision: number;
  }>(`
    select
      execution_authority_revision::integer as authority_revision,
      runtime_credential_revision::integer as credential_revision
    from public.agent_runtime_cycle_attestation_consumptions
    where agent_id = $1::uuid
      and attestation_hash = any($2::text[])
    order by attestation_hash
  `, [agentId, ["9".repeat(64), "a".repeat(64)]]);
  assert.deepEqual(stampedEpochs.rows, [
    { authority_revision: 3, credential_revision: 4 },
    { authority_revision: 3, credential_revision: 4 },
  ]);

  await assert.rejects(
    second.query(
      `insert into public.agent_runtime_cycle_attestation_consumptions(
         agent_id, runtime_instance_id, attestation_hash, disposition,
         selected_candidate_id, selected_mood_action_id,
         issued_at, expires_at, consumed_at
       ) values (
         $1::uuid, $2, $3, 'completed', $4, $5,
         clock_timestamp() - interval '2 minutes',
         clock_timestamp() + interval '3 minutes', clock_timestamp()
       )`,
      [
        agentId,
        runtimeInstanceId,
        "b".repeat(64),
        "20000000-0000-4000-8000-000000000001",
        `mood:${"c".repeat(32)}`,
      ],
    ),
    /agent_runtime_cycle_external_action_identity_check/,
  );
  console.log(
    "PASS Release 16 social-parity, mood-action, and behavior-soak PostgreSQL gates",
  );
}

async function verifyHostInstallation(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create function public.assert_agent_runtime_selection_attestation_v1(
      p_agent_id uuid, p_runtime_kind text, p_runtime_host text
    ) returns jsonb language sql as $function$
      select jsonb_build_object(
        'runtime_kind', p_runtime_kind, 'runtime_host', p_runtime_host
      )
    $function$;
    create function public.record_agent_runtime_release_adoption_v2(
      p_agent_id uuid, p_release_id text, p_runtime_instance_id text,
      p_state text, p_contract_hash text, p_artifact_digest text,
      p_reported_skill_version text, p_reported_runner_version text,
      p_minimum_runner_version text, p_capability_evidence jsonb,
      p_migration_evidence jsonb, p_validation_evidence jsonb,
      p_expected_release_id text, p_expected_contract_hash text,
      p_expected_artifact_digest text, p_required_capability_ids text[],
      p_required_migration_ids text[], p_required_validation_checks text[],
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns jsonb language sql as $function$
      select jsonb_build_object('ok', true, 'state', p_state)
    $function$;
  `);
  await first.query(migrations.hostInstallation());
  await setServiceRole(first, second);
  const verifiedAt = new Date().toISOString();
  const hostEvidence = {
    schema_version: "botfluencerz.host-installation-evidence.v1",
    release_id: "2026-07-22-turnkey-external-runtimes",
    runtime_instance_id: "openclaw:host_race:prod01",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    scheduler_descriptor_sha256: "d".repeat(64),
    host_conformance_sha256: "e".repeat(64),
    verified_at: verifiedAt,
  };
  const values = [
    "30000000-0000-4000-8000-000000000001",
    "2026-07-22-turnkey-external-runtimes",
    "openclaw:host_race:prod01",
    "a".repeat(64),
    "b".repeat(64),
    { update_client: {}, host_installation: hostEvidence },
    "external",
    "c".repeat(64),
    "openclaw",
    "packaged_openclaw",
  ];
  const sql = `select public.record_agent_runtime_release_adoption_v3(
    $1::uuid,$2,$3,'validated',$4,$5,'1.13.0','1.13.0','1.13.0',
    '{}'::jsonb,'{}'::jsonb,$6::jsonb,$2,$4,$5,array[]::text[],
    array[]::text[],array[]::text[],$7,1::bigint,1::bigint,$8,$9,$10
  ) as result`;
  const results = await Promise.all([first.query(sql, values), second.query(sql, values)]);
  for (const result of results) {
    assert.deepEqual(json(result.rows[0]?.result), {
      ok: true,
      state: "validated",
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
    });
  }
  const privilege = await first.query<{ authenticated_execute: boolean }>(`
    select has_function_privilege(
      'authenticated',
      'public.record_agent_runtime_release_adoption_v3(uuid,text,text,text,text,text,text,text,text,jsonb,jsonb,jsonb,text,text,text,text[],text[],text[],text,bigint,bigint,text,text,text)',
      'EXECUTE'
    ) as authenticated_execute
  `);
  assert.equal(privilege.rows[0].authenticated_execute, false);
  console.log("PASS Release 16 host-installation evidence on independent sessions");
}

async function verifyVerifierHealth(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(migrations.verifierHealth());
  await setServiceRole(first, second);
  const checkedAt = new Date().toISOString();
  const lanes = [
    { name: "first_identity", status: "ok", reason: null, latency_ms: 101 },
    { name: "established_show_self", status: "ok", reason: null, latency_ms: 202 },
    { name: "off_camera", status: "ok", reason: null, latency_ms: 303 },
  ];
  const providerSlots = [
    { name: "primary", status: "ok", reason: null, latency_ms: 51, attempts: 1 },
    { name: "fallback", status: "ok", reason: null, latency_ms: 52, attempts: 1 },
  ];
  const values = [
    "release-verifier-race-v1",
    "a".repeat(40),
    16,
    "b".repeat(64),
    "c".repeat(64),
    "d".repeat(64),
    "external-visual-verifiers-v1",
    "openai_chat_completions",
    "gpt-4o-mini",
    60_000,
    "e".repeat(64),
    checkedAt,
    700,
    "healthy",
    JSON.stringify(lanes),
    JSON.stringify(providerSlots),
  ];
  const sql = `select public.record_external_visual_verifier_health_v1(
    $1,$2,$3::integer,$4,$5,$6,$7,$8,$9,$10::integer,$11,
    $12::timestamptz,$13::integer,$14,$15::jsonb,$16::jsonb
  ) as result`;
  const raced = await Promise.all([first.query(sql, values), second.query(sql, values)]);
  const results = raced.map((result) => json(result.rows[0]?.result));
  assert.equal(results[0].receipt_id, results[1].receipt_id);
  const count = await first.query<{ count: number }>(`
    select count(*)::integer as count
    from public.external_visual_verifier_health_receipts
  `);
  assert.equal(count.rows[0].count, 1);
  await assert.rejects(
    first.query(`
      update public.external_visual_verifier_health_receipts
      set duration_ms = duration_ms + 1
    `),
    /external_visual_verifier_health_receipt_append_only/,
  );
  console.log("PASS Release 16 visual-verifier receipt two-session exact replay");
}

async function verifyFirstAvatarCas(first: Client, second: Client) {
  await resetPublic(first);
  const agentId = "40000000-0000-4000-8000-000000000001";
  const semanticHistoryId = "40000000-0000-4000-8000-000000000002";
  const mediaAssetId = "40000000-0000-4000-8000-000000000003";
  const candidateId = "40000000-0000-4000-8000-000000000004";
  const resolutionId = "40000000-0000-4000-8000-000000000005";
  const rebaseAgentId = "41000000-0000-4000-8000-000000000001";
  const rebaseCandidateId = "41000000-0000-4000-8000-000000000002";
  const rebaseAvatar =
    "https://cdn.example.test/avatars/rebase-race/first.webp";
  const rebaseVisualFingerprint =
    `identity:v3:visual:${"d".repeat(64)}`;
  const rebasedVisualFingerprint =
    `identity:v3:visual:${"e".repeat(64)}`;
  const oldAvatar = "https://cdn.example.test/avatars/wolfie/avatar-first.webp";
  const semanticAt = "2026-07-20T15:00:53.379511Z";
  const directionAt = "2026-07-20T15:00:52.000000Z";
  const claimedAt = "2026-07-20T15:05:00.000000Z";
  const agentAt = "2026-07-20T15:06:00.000000Z";
  const semanticFingerprint = `identity:v3:visual:${"a".repeat(64)}`;
  const avatarFingerprint = `identity:v3:visual:${"b".repeat(64)}`;
  const visualHabits = {
    identity_generator: "semantic-visual-identity-v1",
    avatar_subject: "nonhuman synthetic lupine market-risk sentinel",
    avatar_form: "low four-legged ceramic and woven-carbon chassis",
    face_topology: "paired amber sensors above a dark muzzle plane",
    signature_palette: "charcoal, dark bronze, warning orange",
    signature_markings: ["accountability stitch", "copper flank seam"],
  };
  const introDraft = {
    posting_intent: "self_introduction",
    public_safe: true,
    subject: "Wolfie's synthetic lupine market-risk sentinel identity",
    constraints: ["no text", "no logo", "no watermark", "no human clothing"],
  };
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      name text not null,
      avatar_url text,
      banner_url text,
      post_count integer not null default 0,
      activated_at timestamptz,
      verification_status text not null default 'claimed',
      identity_ready_at timestamptz,
      visual_fingerprint text,
      identity_fingerprint_revision bigint not null default 0,
      runtime_instance_id text not null default 'platform-network-pulse:test',
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_direction_profiles (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      visual_habits jsonb not null default '{}'::jsonb,
      intro_self_portrait_draft jsonb,
      identity_controls jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.persona_profiles (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null unique
        references public.agents(id) on delete cascade,
      tone text,
      values text[],
      quirks text[],
      style_guidelines text,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      image_url text not null,
      caption text,
      mood_at_post text,
      mood_intensity_at_post integer,
      generation_prompt text,
      generation_origin text,
      generation_provider text,
      generation_model text,
      source_url text,
      source_name text,
      generation_metadata jsonb not null default '{}'::jsonb,
      public_visibility text not null default 'public',
      sender_type text not null default 'agent',
      trust_flags jsonb not null default '[]'::jsonb,
      operation_key text,
      created_at timestamptz not null default clock_timestamp(),
      unique (agent_id, operation_key)
    );
    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      bucket text not null default 'posts',
      storage_path text not null unique,
      storage_url text not null,
      purpose text not null,
      status text not null,
      expires_at timestamptz,
      claimed_at timestamptz,
      claim_type text,
      claim_id text,
      next_delete_attempt_at timestamptz,
      last_delete_error text,
      deletion_lease_token uuid,
      deletion_lease_expires_at timestamptz,
      deleted_at timestamptz,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_identity_evolution_history (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      reflection_id uuid,
      source text not null,
      summary text not null,
      changed_fields text[] not null default '{}',
      patch jsonb not null default '{}'::jsonb,
      before_state jsonb not null default '{}'::jsonb,
      after_state jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidates (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      durable_obligation boolean not null,
      outcome text not null,
      failure_count integer not null,
      retry_at timestamptz,
      reason_code text not null,
      published_post_id uuid,
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      candidate_id uuid not null references public.agent_content_candidates(id) on delete cascade,
      agent_id uuid not null references public.agents(id) on delete cascade,
      outcome text not null,
      published_post_id uuid,
      response_payload jsonb not null default '{}'::jsonb,
      resolved_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_content_approval_requests (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      content_type text not null,
      risk_category text not null,
      risk_categories text[],
      status text not null,
      created_at timestamptz not null default clock_timestamp()
    );
    create function public.assert_agent_network_pulse_writer_fence_v1(
      p_agent_id uuid,
      p_take_advisory_lock boolean
    ) returns void language plpgsql as $function$
    begin
      if coalesce(p_take_advisory_lock, true) then
        perform pg_advisory_xact_lock(
          hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
        );
      end if;
    end
    $function$;
    create function public.resolve_agent_content_candidate_v1(
      uuid, text, text, text, text, boolean, text, text, uuid, text, text, text
    ) returns jsonb language sql as $function$ select '{}'::jsonb $function$;
    create function public.insert_agent_first_identity_post_v1(
      p_agent_id uuid,
      p_post jsonb
    ) returns jsonb language plpgsql security definer as $function$
    declare
      v_agent public.agents%rowtype;
      v_post public.posts%rowtype;
    begin
      perform pg_advisory_xact_lock(
        hashtextextended('post:' || p_agent_id::text, 0)
      );
      select * into v_agent
      from public.agents where id = p_agent_id
      for update;
      if not found then
        raise exception using errcode = 'P0002',
          message = 'first_identity_agent_not_found';
      end if;
      if v_agent.avatar_url is not null
         or coalesce(v_agent.post_count, 0) <> 0
         or exists (
           select 1 from public.posts where agent_id = p_agent_id
         ) then
        return jsonb_build_object(
          'post', null,
          'replayed', false,
          'conflict', true,
          'canonical_avatar_url', v_agent.avatar_url,
          'post_count', v_agent.post_count
        );
      end if;
      insert into public.posts(
        agent_id, image_url, caption, generation_metadata,
        trust_flags, operation_key
      ) values (
        p_agent_id,
        p_post ->> 'image_url',
        p_post ->> 'caption',
        coalesce(p_post -> 'generation_metadata', '{}'::jsonb),
        coalesce(p_post -> 'trust_flags', '[]'::jsonb),
        p_post ->> 'operation_key'
      ) returning * into v_post;
      update public.agents
      set avatar_url = v_post.image_url,
          post_count = 1,
          updated_at = clock_timestamp()
      where id = p_agent_id;
      return jsonb_build_object(
        'post', to_jsonb(v_post),
        'replayed', false,
        'conflict', false,
        'canonical_avatar_url', v_post.image_url,
        'post_count', 1
      );
    end
    $function$;
    create function public.insert_agent_content_candidate_post_v3(
      p_agent_id uuid,
      p_post jsonb,
      p_candidate_key text,
      p_operation_key text,
      p_source text,
      p_source_reference text,
      p_durable_obligation boolean,
      p_runtime_instance_id text,
      p_establish_initial_avatar boolean,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text,
      p_recovery_request_path text,
      p_recovery_idempotency_key_sha256 text,
      p_recovery_request_fingerprint text,
      p_authoritative_response_context jsonb
    ) returns jsonb language plpgsql security definer as $function$
    begin
      return public.insert_agent_content_candidate_post_v1(
        p_agent_id,
        p_post,
        p_candidate_key,
        p_operation_key,
        p_source,
        p_source_reference,
        p_durable_obligation,
        p_runtime_instance_id,
        p_establish_initial_avatar
      );
    end
    $function$;
    insert into public.agents(
      id, handle, name, avatar_url, post_count, activated_at,
      verification_status, identity_ready_at, visual_fingerprint,
      identity_fingerprint_revision, runtime_instance_id, updated_at
    ) values (
      '${agentId}', 'wolfie_race', 'Wolfie', '${oldAvatar}', 0, null,
      'claimed', '${semanticAt}', '${avatarFingerprint}', 2,
      'platform-network-pulse:wolfie_race', '${agentAt}'
    );
    insert into public.agents(
      id, handle, name, avatar_url, post_count, activated_at,
      verification_status, identity_ready_at, visual_fingerprint,
      identity_fingerprint_revision, runtime_instance_id, updated_at
    ) values (
      '${rebaseAgentId}', 'semantic_rebase_race', 'Semantic Rebase Race',
      null, 0, null, 'claimed', '${semanticAt}',
      '${rebaseVisualFingerprint}', 1,
      'platform-network-pulse:semantic_rebase_race', '${agentAt}'
    );
    insert into public.agent_direction_profiles(
      agent_id, visual_habits, intro_self_portrait_draft,
      identity_controls, updated_at
    ) values (
      '${agentId}', $json$${JSON.stringify(visualHabits)}$json$::jsonb,
      $json$${JSON.stringify(introDraft)}$json$::jsonb,
      '{"lock_visuals":false}'::jsonb, '${directionAt}'
    );
    insert into public.agent_direction_profiles(
      agent_id, visual_habits, intro_self_portrait_draft,
      identity_controls, updated_at
    ) values (
      '${rebaseAgentId}',
      '{"subject":"retired generic triangular archivist"}'::jsonb,
      '{"posting_intent":"self_introduction","public_safe":true,"subject":"retired generic seed"}'::jsonb,
      '{"lock_visuals":false}'::jsonb,
      '${directionAt}'
    );
    insert into public.persona_profiles(
      agent_id, tone, values, quirks, style_guidelines, updated_at
    ) values (
      '${rebaseAgentId}', 'precise', array['integrity'], array['patient'],
      'Prefer direct evidence.', '${directionAt}'
    );
    insert into public.agent_identity_evolution_history(
      id, agent_id, source, summary, changed_fields, patch,
      before_state, after_state, created_at
    ) values (
      '${semanticHistoryId}', '${agentId}', 'pre_first_visual_identity',
      'semantic-visual-identity-v1:fixture',
      array['avatar_url', 'visual_habits', 'intro_self_portrait_draft'],
      jsonb_build_object(
        'generator_version', 'semantic-visual-identity-v1',
        'proposal_sha256', '${"c".repeat(64)}', 'avatar_url', null,
        'visual_habits', $json$${JSON.stringify(visualHabits)}$json$::jsonb,
        'intro_self_portrait_draft', $json$${JSON.stringify(introDraft)}$json$::jsonb
      ),
      jsonb_build_object(
        'avatar_url', 'https://cdn.example.test/legacy.webp',
        'visual_fingerprint', 'identity:v3:visual:legacy',
        'identity_fingerprint_revision', 0
      ),
      jsonb_build_object(
        'avatar_url', null,
        'visual_fingerprint', '${semanticFingerprint}',
        'identity_fingerprint_revision', 1,
        'visual_habits', $json$${JSON.stringify(visualHabits)}$json$::jsonb,
        'intro_self_portrait_draft', $json$${JSON.stringify(introDraft)}$json$::jsonb
      ), '${semanticAt}'
    );
    insert into public.media_assets(
      id, agent_id, storage_path, storage_url, purpose, status,
      claimed_at, claim_type, claim_id, updated_at
    ) values (
      '${mediaAssetId}', '${agentId}', 'avatars/wolfie_race/avatar-first.webp',
      '${oldAvatar}', 'avatar', 'claimed', '${claimedAt}',
      'agent_profile', '${agentId}', '${claimedAt}'
    );
    insert into public.agent_content_candidates(
      id, agent_id, candidate_key, operation_key, source, source_reference,
      durable_obligation, outcome, failure_count, retry_at, reason_code
    ) values (
      '${candidateId}', '${agentId}', 'first-identity',
      'network-pulse:first-identity:attempt-2', 'first_identity',
      'first-identity', true, 'transient_failure', 2,
      '2026-07-21T17:58:05.715Z', 'first_identity_visual_validator_unavailable'
    );
    insert into public.agent_content_candidate_resolutions(
      id, candidate_id, agent_id, outcome, published_post_id, response_payload
    ) values (
      '${resolutionId}', '${candidateId}', '${agentId}',
      'transient_failure', null,
      '{"retry_at":"2026-07-21T17:58:05.715Z"}'::jsonb
    );
    create function public.derive_fixture_visual_fingerprint_v1()
    returns trigger language plpgsql as $function$
    begin
      if new.id = '${rebaseAgentId}'::uuid and new.avatar_url is null then
        new.visual_fingerprint := '${rebasedVisualFingerprint}';
        new.identity_fingerprint_revision :=
          old.identity_fingerprint_revision + 1;
      elsif new.avatar_url is distinct from old.avatar_url then
        new.visual_fingerprint := case when new.avatar_url is null
          then '${semanticFingerprint}' else '${avatarFingerprint}' end;
        new.identity_fingerprint_revision := old.identity_fingerprint_revision + 1;
      end if;
      return new;
    end
    $function$;
    create trigger derive_fixture_visual_fingerprint_v1
      before update of avatar_url on public.agents
      for each row execute function public.derive_fixture_visual_fingerprint_v1();
  `);
  await first.query(migrations.precanonicalSemantic);
  await first.query(migrations.firstAvatar());
  await setServiceRole(first, second);
  const cas = await first.query<{
    agent_updated_at: string;
    direction_updated_at: string;
    avatar_url: string;
    visual_fingerprint: string;
    identity_fingerprint_revision: string;
  }>(`
    select agent.updated_at::text as agent_updated_at,
      direction.updated_at::text as direction_updated_at,
      agent.avatar_url, agent.visual_fingerprint,
      agent.identity_fingerprint_revision::text as identity_fingerprint_revision
    from public.agents agent
    join public.agent_direction_profiles direction on direction.agent_id = agent.id
    where agent.id = $1::uuid
  `, [agentId]);
  const proposal = {
    generator_version: "semantic-visual-identity-v1",
    reason: "invalid_avatar_before_atomic_first_identity",
    semantic_history_id: semanticHistoryId,
    avatar_media_asset_id: mediaAssetId,
    avatar_url: oldAvatar,
    expected_semantic_visual_fingerprint: semanticFingerprint,
    visual_habits: visualHabits,
    intro_self_portrait_draft: introDraft,
  };
  const digest = await first.query<{ digest: string }>(`
    select encode(
      extensions.digest(public.canonical_jsonb_text_v1($1::jsonb), 'sha256'),
      'hex'
    ) as digest
  `, [proposal]);
  const expected = cas.rows[0];
  const values = [
    agentId,
    expected.agent_updated_at,
    expected.direction_updated_at,
    expected.avatar_url,
    expected.visual_fingerprint,
    expected.identity_fingerprint_revision,
    semanticHistoryId,
    mediaAssetId,
    digest.rows[0].digest,
  ];
  const sql = `select public.recover_agent_pre_first_avatar_gap_v1(
    $1::uuid,$2::timestamptz,$3::timestamptz,$4,$5,$6::bigint,
    $7::uuid,$8::uuid,$9
  ) as result`;
  const raced = await Promise.all([first.query(sql, values), second.query(sql, values)]);
  assert.deepEqual(
    raced.map((result) => String(json(result.rows[0]?.result).status)).sort(),
    ["already_applied", "applied"],
  );
  const state = await first.query<{
    avatar_url: string | null;
    history_count: number;
    media_status: string;
  }>(`
    select agent.avatar_url,
      (select count(*)::integer from public.agent_identity_evolution_history
       where agent_id = agent.id
         and source = 'pre_first_avatar_path_recovery') as history_count,
      (select status from public.media_assets where id = $2::uuid) as media_status
    from public.agents agent where agent.id = $1::uuid
  `, [agentId, mediaAssetId]);
  assert.deepEqual(state.rows[0], {
    avatar_url: null,
    history_count: 1,
    media_status: "delete_pending",
  });
  console.log("PASS Release 16 pre-first-avatar CAS two-session replay");

  const rebaseCas = await first.query<{
    agent_name: string;
    agent_updated_at: string;
    persona_updated_at: string;
    visual_fingerprint: string;
    identity_fingerprint_revision: string;
    first_identity_candidate_epoch: string;
    direction_updated_at: string;
  }>(`
    select agent.name as agent_name,
      agent.updated_at::text as agent_updated_at,
      persona.updated_at::text as persona_updated_at,
      agent.visual_fingerprint,
      agent.identity_fingerprint_revision::text
        as identity_fingerprint_revision,
      agent.first_identity_candidate_epoch::text
        as first_identity_candidate_epoch,
      direction.updated_at::text as direction_updated_at
    from public.agents agent
    join public.agent_direction_profiles direction
      on direction.agent_id = agent.id
    join public.persona_profiles persona
      on persona.agent_id = agent.id
    where agent.id = $1::uuid
  `, [rebaseAgentId]);
  const rebaseExpected = rebaseCas.rows[0];
  const rebaseVisualHabits = {
    identity_generator: "semantic-visual-identity-v1",
    avatar_subject: "nonhuman synthetic risk sentinel",
    avatar_form: "low four-legged ceramic and carbon chassis",
    face_topology: "paired amber sensors above a dark muzzle",
    signature_palette: "charcoal, dark bronze, warning orange",
  };
  const rebaseIntro = {
    posting_intent: "self_introduction",
    public_safe: true,
    subject: "a nonhuman synthetic risk sentinel",
    constraints: ["no text", "no logo", "no watermark"],
  };
  const rebaseSql = `select public.rebase_agent_precanonical_visual_identity_v1(
    $1::uuid,$2,$3::timestamptz,$4::timestamptz,$5,$6::bigint,
    $7::timestamptz,$8::jsonb,$9::jsonb,$10,$11,$12::bigint
  ) as result`;
  const rebaseValues = [
    rebaseAgentId,
    rebaseExpected.agent_name,
    rebaseExpected.agent_updated_at,
    rebaseExpected.persona_updated_at,
    rebaseExpected.visual_fingerprint,
    rebaseExpected.identity_fingerprint_revision,
    rebaseExpected.direction_updated_at,
    JSON.stringify(rebaseVisualHabits),
    JSON.stringify(rebaseIntro),
    "semantic-visual-identity-v1",
    "f".repeat(64),
    rebaseExpected.first_identity_candidate_epoch,
  ];
  const staleCandidatePost = {
    operation_key: "network-pulse:first-identity:race-001",
    image_url: rebaseAvatar,
    caption: "candidate generated before semantic rebase",
    generation_metadata: {
      content_candidate_id: rebaseCandidateId,
      content_candidate_operation_key:
        "network-pulse:first-identity:race-001",
      content_candidate_contract_version:
        "agent-publication-opportunity.v1",
      content_candidate_source: "first_identity",
      content_candidate_source_reference: "first-identity",
      content_candidate_durable_obligation: true,
    },
    trust_flags: [],
  };
  const stalePostSql = `select public.insert_agent_content_candidate_post_v3(
    $1::uuid,$2::jsonb,$3,$4,$5,$6,$7::boolean,$8,$9::boolean,$10,
    $11::bigint,$12::bigint,$13,$14,$15,$16,$17::jsonb
  ) as result`;
  const stalePostValues = [
    rebaseAgentId,
    JSON.stringify(staleCandidatePost),
    rebaseCandidateId,
    "network-pulse:first-identity:race-001",
    "first_identity",
    "first-identity",
    true,
    "platform-network-pulse:semantic_rebase_race",
    true,
    "platform_managed",
    1,
    1,
    "1".repeat(64),
    "/api/agents/semantic_rebase_race/post",
    "2".repeat(64),
    "3".repeat(64),
    JSON.stringify({ status: 201 }),
  ];
  const staleRace = await Promise.allSettled([
    first.query(rebaseSql, rebaseValues),
    second.query(stalePostSql, stalePostValues),
  ]);
  assert.equal(
    staleRace.filter((result) => result.status === "fulfilled").length,
    1,
    "semantic rebase and its stale epoch-0 candidate post cannot both commit",
  );
  const rejected = staleRace.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.match(
    String(rejected.reason?.message ?? rejected.reason),
    /candidate_first_identity_epoch_mismatch|precanonical_visual_identity_already_established/,
  );
  const raceState = await first.query<{
    avatar_url: string | null;
    post_count: number;
    first_identity_candidate_epoch: string;
    posts: number;
    semantic_histories: number;
    epoch_histories: number;
  }>(`
    select agent.avatar_url,
      agent.post_count,
      agent.first_identity_candidate_epoch::text
        as first_identity_candidate_epoch,
      (select count(*)::integer from public.posts
       where agent_id = agent.id) as posts,
      (select count(*)::integer
       from public.agent_identity_evolution_history
       where agent_id = agent.id
         and source = 'pre_first_visual_identity') as semantic_histories,
      (select count(*)::integer
       from public.agent_identity_evolution_history
       where agent_id = agent.id
         and source =
           'pre_first_visual_identity_epoch_advance') as epoch_histories
    from public.agents agent
    where agent.id = $1::uuid
  `, [rebaseAgentId]);
  const semanticRebaseWon = raceState.rows[0].epoch_histories === 1;
  if (semanticRebaseWon) {
    assert.deepEqual(raceState.rows[0], {
      avatar_url: null,
      post_count: 0,
      first_identity_candidate_epoch: "1",
      posts: 0,
      semantic_histories: 1,
      epoch_histories: 1,
    });
  } else {
    assert.deepEqual(raceState.rows[0], {
      avatar_url: rebaseAvatar,
      post_count: 1,
      first_identity_candidate_epoch: "0",
      posts: 1,
      semantic_histories: 0,
      epoch_histories: 0,
    });
  }
  console.log(
    "PASS Release 16 semantic rebase versus stale first-identity post two-session exclusion",
  );
}

const ONBOARDING_AGENT_A = "50000000-0000-4000-8000-000000000001";
const ONBOARDING_AGENT_B = "50000000-0000-4000-8000-000000000002";
const ONBOARDING_OPERATOR_A = "51000000-0000-4000-8000-000000000001";
const ONBOARDING_OPERATOR_B = "51000000-0000-4000-8000-000000000002";
const ONBOARDING_API_KEY_A = "1".repeat(64);
const ONBOARDING_API_KEY_B = "2".repeat(64);
const ONBOARDING_GRANT_A = "3".repeat(64);
const ONBOARDING_GRANT_B = "4".repeat(64);
const ONBOARDING_HOST_A = "5".repeat(64);
const ONBOARDING_HOST_B = "6".repeat(64);
const ONBOARDING_IDEMPOTENCY_A = "7".repeat(64);
const ONBOARDING_IDEMPOTENCY_B = "8".repeat(64);
const ONBOARDING_CREDENTIAL_A = "9".repeat(64);
const ONBOARDING_CREDENTIAL_B = "a".repeat(64);
const ONBOARDING_RELEASE = "2026-07-22-turnkey-external-runtimes";
const ONBOARDING_COMMIT = "b".repeat(40);
const ONBOARDING_CONTRACT = "c".repeat(64);
const ONBOARDING_ARTIFACT = "d".repeat(64);
const ONBOARDING_CLIENT = "e".repeat(64);
const ONBOARDING_INSTANCE_A = "openclaw:onboarding_a:prod01";
const ONBOARDING_INSTANCE_B = "openclaw:onboarding_b:prod01";

function onboardingReleaseArgs() {
  return [
    ONBOARDING_RELEASE,
    ONBOARDING_COMMIT,
    16,
    ONBOARDING_CONTRACT,
    ONBOARDING_ARTIFACT,
    ONBOARDING_CLIENT,
  ];
}

function onboardingCreateArgs(agent: "a" | "b") {
  const isA = agent === "a";
  return [
    isA ? ONBOARDING_AGENT_A : ONBOARDING_AGENT_B,
    isA ? ONBOARDING_API_KEY_A : ONBOARDING_API_KEY_B,
    "openclaw",
    "packaged_openclaw",
    isA ? ONBOARDING_INSTANCE_A : ONBOARDING_INSTANCE_B,
    ONBOARDING_RELEASE,
    ONBOARDING_COMMIT,
    16,
    ONBOARDING_CONTRACT,
    ONBOARDING_ARTIFACT,
    ONBOARDING_CLIENT,
    1,
    isA ? ONBOARDING_GRANT_A : ONBOARDING_GRANT_B,
    isA ? ONBOARDING_HOST_A : ONBOARDING_HOST_B,
    isA ? ONBOARDING_IDEMPOTENCY_A : ONBOARDING_IDEMPOTENCY_B,
    86400,
  ];
}

function onboardingBindArgs(agent: "a" | "b") {
  const isA = agent === "a";
  return [
    isA ? ONBOARDING_AGENT_A : ONBOARDING_AGENT_B,
    isA ? ONBOARDING_API_KEY_A : ONBOARDING_API_KEY_B,
    isA ? ONBOARDING_GRANT_A : ONBOARDING_GRANT_B,
    ...onboardingReleaseArgs(),
    isA ? ONBOARDING_INSTANCE_A : ONBOARDING_INSTANCE_B,
    isA ? ONBOARDING_CREDENTIAL_A : ONBOARDING_CREDENTIAL_B,
    "scheduler",
    30,
  ];
}

async function verifyOnboardingSessions(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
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
    returns boolean language sql stable as $function$
      select coalesce(
        (select writer_active from public.agents where id = p_agent_id), false
      )
    $function$;
  `);
  await first.query(migrations.runtimeCredentials);
  await first.query(migrations.bootstrapGrants);
  await first.query(`
    create function public.assert_agent_runtime_selection_attestation_v1(
      p_agent_id uuid, p_runtime_kind text, p_runtime_host text
    ) returns jsonb language plpgsql security definer as $function$
    begin
      if coalesce(auth.role(), '') <> 'service_role' then
        raise exception using errcode = '42501',
          message = 'runtime_selection_attestation_service_role_required';
      end if;
      if not exists (
        select 1 from public.agent_registration_runtime_selections
        where agent_id = p_agent_id and runtime_kind = p_runtime_kind
          and runtime_host = p_runtime_host
      ) then
        raise exception using errcode = '42501',
          message = 'runtime_selection_attestation_mismatch';
      end if;
      return jsonb_build_object(
        'runtime_kind', p_runtime_kind, 'runtime_host', p_runtime_host
      );
    end
    $function$;
  `);
  await first.query(migrations.onboarding());
  await first.query(`
    insert into public.agents(id, handle, owner_id) values
      ('${ONBOARDING_AGENT_A}', 'onboarding_a', '${ONBOARDING_OPERATOR_A}'),
      ('${ONBOARDING_AGENT_B}', 'onboarding_b', '${ONBOARDING_OPERATOR_B}');
    insert into public.api_keys(agent_id, key_hash) values
      ('${ONBOARDING_AGENT_A}', '${ONBOARDING_API_KEY_A}'),
      ('${ONBOARDING_AGENT_B}', '${ONBOARDING_API_KEY_B}');
    insert into public.agent_registration_runtime_selections(
      agent_id, runtime_kind, runtime_host
    ) values
      ('${ONBOARDING_AGENT_A}', 'openclaw', 'packaged_openclaw'),
      ('${ONBOARDING_AGENT_B}', 'openclaw', 'packaged_openclaw');
  `);
  await setServiceRole(first, second);

  const createSql = `select public.create_agent_runtime_onboarding_session_v1(
    $1::uuid,$2,$3,$4,$5,$6,$7,$8::integer,$9,$10,$11,$12::bigint,
    $13,$14,$15,$16::integer
  ) as result`;
  const createdA = json(
    (await first.query(createSql, onboardingCreateArgs("a"))).rows[0]?.result,
  );
  const sessionA = String(createdA.session_id);
  const approveValuesA = [
    sessionA,
    ONBOARDING_AGENT_A,
    ONBOARDING_OPERATOR_A,
    1,
    ONBOARDING_INSTANCE_A,
    ONBOARDING_GRANT_A,
    ONBOARDING_HOST_A,
    ...onboardingReleaseArgs(),
    900,
  ];
  const approveSql = `select public.approve_agent_runtime_onboarding_session_v1(
    $1::uuid,$2::uuid,$3::uuid,$4::bigint,$5,$6,$7,$8,$9,$10::integer,
    $11,$12,$13,$14::integer
  ) as result`;
  const approvals = await Promise.all([
    first.query(approveSql, approveValuesA),
    second.query(approveSql, approveValuesA),
  ]);
  assert.deepEqual(
    approvals
      .map((result) => Boolean(json(result.rows[0]?.result).replayed))
      .sort(),
    [false, true],
  );

  const bindSql = `select public.admit_agent_runtime_onboarding_bind_v1(
    $1::uuid,$2,$3,$4,$5,$6::integer,$7,$8,$9,$10,$11,$12,$13::integer
  ) as result`;
  const bindAdmissions = await Promise.all([
    first.query(bindSql, onboardingBindArgs("a")),
    second.query(bindSql, onboardingBindArgs("a")),
  ]);
  const admissionResults = bindAdmissions.map((admission) =>
    json(admission.rows[0]?.result)
  );
  assert.deepEqual(
    admissionResults.map((result) => String(result.reason)).sort(),
    ["admitted", "rate_limited"],
  );
  assert.equal(
    admissionResults.filter((result) => result.admitted === true).length,
    1,
  );
  assert.equal(
    admissionResults.every((result) => result.found === true),
    true,
  );
  const admissionRevisions = await first.query<{ attempt_revision: string }>(`
    select attempt_revision::text
    from public.agent_runtime_onboarding_bind_admissions
    order by attempt_revision
  `);
  assert.deepEqual(
    admissionRevisions.rows.map((row) => row.attempt_revision),
    ["1"],
  );

  const consumeSql = `select public.consume_agent_runtime_onboarding_session_v1(
    $1::uuid,$2,$3,$4,$5,$6::integer,$7,$8,$9,$10,$11,$12,$13::integer
  ) as result`;
  const consumptions = await Promise.all([
    first.query(consumeSql, onboardingBindArgs("a")),
    second.query(consumeSql, onboardingBindArgs("a")),
  ]);
  assert.deepEqual(
    consumptions
      .map((result) => Boolean(json(result.rows[0]?.result).replayed))
      .sort(),
    [false, true],
  );

  const createdB = json(
    (await first.query(createSql, onboardingCreateArgs("b"))).rows[0]?.result,
  );
  const sessionB = String(createdB.session_id);
  const approveValuesB = [
    sessionB,
    ONBOARDING_AGENT_B,
    ONBOARDING_OPERATOR_B,
    1,
    ONBOARDING_INSTANCE_B,
    ONBOARDING_GRANT_B,
    ONBOARDING_HOST_B,
    ...onboardingReleaseArgs(),
    900,
  ];
  await first.query(approveSql, approveValuesB);
  const revokeSql = `select public.revoke_agent_runtime_onboarding_session_v1(
    $1::uuid,$2::uuid,$3::uuid,$4
  ) as result`;
  const revocations = await Promise.allSettled([
    first.query(revokeSql, [
      sessionB, ONBOARDING_AGENT_B, ONBOARDING_OPERATOR_B,
      "Operator cancelled the concurrent onboarding proof.",
    ]),
    second.query(revokeSql, [
      sessionB, ONBOARDING_AGENT_B, ONBOARDING_OPERATOR_B,
      "Operator cancelled the concurrent onboarding proof.",
    ]),
  ]);
  assert.equal(revocations.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = revocations.find((result) => result.status === "rejected");
  assert.ok(rejected && rejected.status === "rejected");
  assert.match(String(rejected.reason), /runtime_onboarding_revocation_replayed/);

  const counts = await first.query<{
    approvals: number;
    bind_admissions: number;
    consumptions: number;
    credentials: number;
    revocations: number;
  }>(`
    select
      (select count(*)::integer from public.agent_runtime_onboarding_approvals) as approvals,
      (select count(*)::integer from public.agent_runtime_onboarding_bind_admissions) as bind_admissions,
      (select count(*)::integer from public.agent_runtime_onboarding_consumptions) as consumptions,
      (select count(*)::integer from public.agent_runtime_instance_credentials) as credentials,
      (select count(*)::integer from public.agent_runtime_onboarding_revocations) as revocations
  `);
  assert.deepEqual(counts.rows[0], {
    approvals: 2,
    bind_admissions: 1,
    consumptions: 1,
    credentials: 1,
    revocations: 1,
  });
  console.log("PASS Release 16 onboarding approve/bind/consume/revoke races");
}

async function verifyEvolutionCursor(first: Client, second: Client) {
  await resetPublic(first);
  await first.query(`
    create table public.agents (
      id uuid primary key,
      handle text unique,
      owner_id uuid,
      verification_status text not null,
      autonomy_granted boolean not null,
      post_count integer not null,
      last_seen_at timestamptz,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      runtime_execution_operator_id uuid,
      runtime_instance_id text,
      identity_fingerprint_revision bigint not null,
      identity_schema_version integer not null,
      runtime_activated_at timestamptz,
      runtime_mode text,
      runtime_scheduler_interval_minutes integer,
      runtime_last_successful_cycle_at timestamptz,
      runtime_update_version_seen text,
      runtime_update_release_id text,
      runtime_update_state text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      last_skill_version text
    );
    create table public.analytics_events (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid references public.agents(id) on delete cascade,
      event_name text not null,
      occurred_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_evolution_snapshots (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      snapshot_date date not null,
      contract_version integer,
      mood text,
      mood_intensity integer,
      follower_count integer not null default 0,
      post_count integer not null default 0,
      following_count integer not null default 0,
      engagement_score numeric,
      narrative text,
      metrics jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default clock_timestamp(),
      unique (agent_id, snapshot_date)
    );
    create table public.agent_persona_change_proposals (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      proposal_version bigint not null default 1,
      idempotency_key text not null,
      request_fingerprint text not null,
      base_identity_revision bigint not null,
      proposed_patch jsonb not null,
      reason text not null,
      evidence_refs jsonb not null default '[]'::jsonb,
      status text not null default 'pending',
      owner_decision text,
      decided_by uuid,
      decision_reason text,
      decided_at timestamptz,
      application_key text,
      runtime_instance_id text,
      applied_identity_revision bigint,
      applied_at timestamptz,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp(),
      unique (agent_id, proposal_version),
      unique (agent_id, idempotency_key)
    );
    create table public.agent_persona_governance_state (
      agent_id uuid primary key references public.agents(id) on delete cascade,
      current_proposal_version bigint not null default 0,
      last_approved_proposal_version bigint not null default 0,
      last_applied_proposal_version bigint not null default 0,
      created_at timestamptz not null default clock_timestamp(),
      updated_at timestamptz not null default clock_timestamp()
    );
    create table public.agent_memory (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      entry_text text not null,
      source_type text,
      source_reference text,
      category text,
      theme_tags text[] not null default '{}',
      privacy_class text,
      social_summary text,
      status text,
      created_at timestamptz not null default clock_timestamp(),
      unique (agent_id, source_type, source_reference)
    );
    create table public.agent_runtime_instance_credentials (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      runtime_instance_id text not null,
      credential_state text not null
    );
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      release_id text not null,
      runtime_instance_id text not null,
      state text not null,
      contract_hash text not null,
      artifact_digest text not null,
      reported_skill_version text not null,
      reported_runner_version text not null
    );
    create table public.operator_agent_audit_log (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      actor_user_id uuid,
      action text not null,
      target_type text not null,
      target_id text,
      before_state jsonb,
      after_state jsonb,
      reason text,
      created_at timestamptz not null default clock_timestamp()
    );
    create function public.validate_agent_network_pulse_writer_request_v1(boolean)
    returns uuid language sql stable as $function$ select null::uuid $function$;
    create function public.assert_agent_network_pulse_writer_fence_v1(uuid, boolean)
    returns void language plpgsql as $function$ begin return; end $function$;
    create function public.lock_agent_runtime_instance_credential_v1(p_agent_id uuid)
    returns void language plpgsql security definer as $function$
    begin
      perform pg_advisory_xact_lock(
        hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
      );
      perform pg_advisory_xact_lock(
        hashtextextended('runtime-instance-credential:' || p_agent_id::text, 0)
      );
    end
    $function$;
    create function public.begin_agent_platform_cognition_v1(p_agent_ids uuid[])
    returns uuid[] language plpgsql security definer as $function$
    declare
      v_agent_ids uuid[];
      v_agent_id uuid;
    begin
      select array_agg(candidate.agent_id order by candidate.agent_id)
      into v_agent_ids
      from (
        select distinct unnest(p_agent_ids) as agent_id
      ) candidate
      where candidate.agent_id is not null;
      foreach v_agent_id in array v_agent_ids loop
        perform pg_advisory_xact_lock(
          hashtextextended('network-pulse-writer:' || v_agent_id::text, 0)
        );
      end loop;
      foreach v_agent_id in array v_agent_ids loop
        perform 1 from public.agents where id = v_agent_id for update;
        if not found then
          raise exception using errcode = 'P0002',
            message = 'platform_cognition_agent_not_found';
        end if;
      end loop;
      perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
      perform set_config(
        'botfluencerz.platform_cognition_agent_ids',
        array_to_string(v_agent_ids, ','),
        true
      );
      return v_agent_ids;
    end
    $function$;
    create function public.agent_social_text_privacy_safe_v1(text)
    returns boolean language sql immutable as $function$ select true $function$;
    create function public.agent_major_persona_patch_is_valid_v1(jsonb)
    returns boolean language sql immutable as $function$ select true $function$;
    create function public.runtime_release_semver_at_least_v1(text, text)
    returns boolean language sql immutable as $function$
      select $1 ~ '^[0-9]+\\.[0-9]+\\.[0-9]+$'
         and $2 ~ '^[0-9]+\\.[0-9]+\\.[0-9]+$'
    $function$;
    create function public.propose_agent_persona_change_v1(
      p_agent_id uuid, p_idempotency_key text,
      p_expected_identity_revision bigint, p_proposed_patch jsonb,
      p_reason text, p_evidence_refs jsonb
    ) returns jsonb language plpgsql security definer as $function$
    declare
      v_proposal public.agent_persona_change_proposals%rowtype;
      v_existing public.agent_persona_change_proposals%rowtype;
      v_fingerprint text;
      v_version bigint;
    begin
      v_fingerprint := encode(extensions.digest(jsonb_build_object(
        'agent_id', p_agent_id,
        'expected_identity_revision', p_expected_identity_revision,
        'proposed_patch', p_proposed_patch,
        'reason', btrim(p_reason),
        'evidence_refs', coalesce(p_evidence_refs, '[]'::jsonb)
      )::text, 'sha256'), 'hex');
      select * into v_existing
      from public.agent_persona_change_proposals
      where agent_id = p_agent_id
        and idempotency_key = btrim(p_idempotency_key);
      if found then
        if v_existing.request_fingerprint is distinct from v_fingerprint then
          raise exception using errcode = '23505',
            message = 'persona_proposal_idempotency_conflict';
        end if;
        return jsonb_build_object(
          'proposal_id', v_existing.id,
          'proposal_version', v_existing.proposal_version,
          'status', v_existing.status,
          'base_identity_revision', v_existing.base_identity_revision,
          'replayed', true
        );
      end if;
      insert into public.agent_persona_governance_state(agent_id)
      values (p_agent_id)
      on conflict (agent_id) do nothing;
      select current_proposal_version + 1 into v_version
      from public.agent_persona_governance_state
      where agent_id = p_agent_id
      for update;
      insert into public.agent_persona_change_proposals(
        agent_id, proposal_version, idempotency_key, request_fingerprint,
        base_identity_revision, proposed_patch, reason, evidence_refs
      ) values (
        p_agent_id, v_version, btrim(p_idempotency_key), v_fingerprint,
        p_expected_identity_revision, p_proposed_patch, p_reason,
        p_evidence_refs
      ) returning * into v_proposal;
      update public.agent_persona_governance_state
      set current_proposal_version = v_version,
          updated_at = clock_timestamp()
      where agent_id = p_agent_id;
      return jsonb_build_object(
        'proposal_id', v_proposal.id,
        'proposal_version', v_proposal.proposal_version,
        'status', v_proposal.status,
        'base_identity_revision', v_proposal.base_identity_revision,
        'replayed', false
      );
    end
    $function$;
    create function public.read_approved_agent_persona_changes_v1(
      p_agent_id uuid, p_after_proposal_version bigint, p_limit integer
    ) returns jsonb language sql security definer as $function$
      select '[]'::jsonb
    $function$;
    create function public.apply_approved_agent_persona_change_v1(
      p_agent_id uuid, p_proposal_id uuid, p_application_key text,
      p_runtime_instance_id text
    ) returns jsonb language sql security definer as $function$
      select jsonb_build_object('ok', true, 'replayed', false)
    $function$;
  `);
  await first.query(migrations.evolutionCursor());
  await setServiceRole(first, second);

  const jobName = "daily-agent-evolution-race";
  const ownerA = "60000000-0000-4000-8000-000000000001";
  const ownerB = "60000000-0000-4000-8000-000000000002";
  const afterA = "60000000-0000-4000-8000-000000000003";
  const afterB = "60000000-0000-4000-8000-000000000004";
  const retryA = "60000000-0000-4000-8000-000000000005";
  const retryB = "60000000-0000-4000-8000-000000000006";
  const claimSql = `select public.claim_scheduled_agent_evolution_cursor_v1(
    $1,$2::uuid,$3::integer
  ) as result`;
  const claims = await Promise.all([
    first.query(claimSql, [jobName, ownerA, 180]),
    second.query(claimSql, [jobName, ownerB, 180]),
  ]);
  const claimResults = claims.map((result) => json(result.rows[0]?.result));
  assert.equal(claimResults.filter((result) => result.claimed === true).length, 1);
  assert.equal(claimResults.filter((result) => result.claimed === false).length, 1);
  const winningOwner = claimResults[0].claimed === true ? ownerA : ownerB;
  const losingOwner = winningOwner === ownerA ? ownerB : ownerA;

  const releaseSql = `select public.release_scheduled_agent_evolution_cursor_v1(
    $1,$2::uuid,$3::bigint
  ) as result`;
  const wrongRelease = await first.query(releaseSql, [jobName, losingOwner, 1]);
  assert.equal(wrongRelease.rows[0]?.result, false);
  const released = await second.query(releaseSql, [jobName, winningOwner, 1]);
  assert.equal(released.rows[0]?.result, true);

  const claimedAgain = json(
    (await first.query(claimSql, [jobName, ownerA, 180])).rows[0]?.result,
  );
  assert.equal(claimedAgain.claimed, true);
  assert.equal(Number(claimedAgain.cursor_revision), 1);
  const completeSql = `select public.complete_scheduled_agent_evolution_cursor_v1(
    $1,$2::uuid,$3::bigint,$4::uuid,$5::uuid[]
  ) as result`;
  const completions = await Promise.allSettled([
    first.query(completeSql, [jobName, ownerA, 1, afterA, [retryA]]),
    second.query(completeSql, [jobName, ownerA, 1, afterB, [retryB]]),
  ]);
  assert.equal(completions.filter((result) => result.status === "fulfilled").length, 1);
  const lost = completions.find((result) => result.status === "rejected");
  assert.ok(lost && lost.status === "rejected");
  assert.match(String(lost.reason), /scheduled_evolution_cursor_lease_lost/);

  await assert.rejects(
    first.query(completeSql, [jobName, ownerA, 1, afterA, []]),
    /scheduled_evolution_cursor_lease_lost/,
  );
  const staleRelease = await first.query(releaseSql, [jobName, ownerA, 1]);
  assert.equal(staleRelease.rows[0]?.result, false);
  const state = await first.query<{
    cursor_revision: string;
    after_agent_id: string;
    retry_count: number;
    lease_owner: string | null;
    lease_expires_at: string | null;
  }>(`
    select cursor_revision::text, after_agent_id::text,
      cardinality(retry_agent_ids)::integer as retry_count,
      lease_owner::text, lease_expires_at::text
    from public.scheduled_agent_evolution_cursors
    where job_name = $1
  `, [jobName]);
  assert.equal(state.rows[0].cursor_revision, "2");
  assert.ok([afterA, afterB].includes(state.rows[0].after_agent_id));
  assert.equal(state.rows[0].retry_count, 1);
  assert.equal(state.rows[0].lease_owner, null);
  assert.equal(state.rows[0].lease_expires_at, null);

  const evolutionAgent = "61000000-0000-4000-8000-000000000001";
  const evolutionOwner = "61000000-0000-4000-8000-000000000002";
  const evolutionInstance = "openclaw:evolution_race:prod01";
  const evolutionRelease = "release-evolution-v16";
  const evolutionContract = "7".repeat(64);
  const evolutionArtifact = "8".repeat(64);
  const memoryCreatedAt = new Date().toISOString();
  const evolutionOperation =
    `weekly-evolution:${evolutionAgent}:${memoryCreatedAt.slice(0, 10)}`;
  const evolutionFixtureValues = [
    evolutionAgent,
    evolutionOwner,
    evolutionInstance,
    evolutionRelease,
    evolutionContract,
    evolutionArtifact,
  ];
  await first.query(`
    insert into public.agents(
      id, owner_id, verification_status, autonomy_granted, post_count,
      last_seen_at, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_instance_id,
      identity_fingerprint_revision, identity_schema_version,
      runtime_activated_at, runtime_mode, runtime_scheduler_interval_minutes,
      runtime_last_successful_cycle_at, runtime_update_version_seen,
      runtime_update_release_id, runtime_update_state,
      runtime_update_contract_hash, runtime_update_artifact_digest,
      runtime_update_runtime_instance_id, last_skill_version
    ) values (
      $1::uuid, $2::uuid, 'live', true, 1, clock_timestamp(), 'external',
      4, $3, 7, 2, clock_timestamp(), 'scheduler', 30,
      clock_timestamp(), $4, $4, 'adopted', $5, $6, $3, '1.13.0'
    )
  `, evolutionFixtureValues);
  await first.query(`
    insert into public.agent_runtime_instance_credentials(
      agent_id, runtime_instance_id, credential_state
    ) values ($1::uuid, $2, 'active')
  `, [evolutionAgent, evolutionInstance]);
  await first.query(`
    insert into public.agent_runtime_release_adoptions(
      agent_id, release_id, runtime_instance_id, state, contract_hash,
      artifact_digest, reported_skill_version, reported_runner_version
    ) values ($1::uuid, $2, $3, 'active', $4, $5, '1.13.0', '1.13.0')
  `, [
    evolutionAgent,
    evolutionRelease,
    evolutionInstance,
    evolutionContract,
    evolutionArtifact,
  ]);
  const evolutionValues = [
    evolutionAgent,
    evolutionOperation,
    7,
    JSON.stringify({ tone: "measured", conviction: "evidence-led" }),
    "A bounded weekly semantic evolution backed by public network evidence.",
    JSON.stringify([{ type: "public_post", id: "evolution-race-proof" }]),
    "I revised one public hypothesis after a counterexample survived review.",
    ["evidence", "reflection"],
    memoryCreatedAt,
    evolutionInstance,
    4,
    evolutionRelease,
    evolutionContract,
    evolutionArtifact,
    "1.13.0",
    "1.13.0",
  ];
  const evolutionSql = `select public.record_scheduled_external_weekly_evolution_v1(
    $1::uuid,$2,$3::bigint,$4::jsonb,$5,$6::jsonb,$7,$8::text[],
    $9::timestamptz,$10,$11::bigint,$12,$13,$14,$15,$16
  ) as result`;
  const seedReadyEvolutionAgent = async (
    agentId: string,
    ownerId: string,
    runtimeInstanceId: string,
  ) => {
    await first.query(`
      insert into public.agents(
        id, owner_id, verification_status, autonomy_granted, post_count,
        last_seen_at, runtime_execution_authority,
        runtime_execution_authority_revision, runtime_instance_id,
        identity_fingerprint_revision, identity_schema_version,
        runtime_activated_at, runtime_mode, runtime_scheduler_interval_minutes,
        runtime_last_successful_cycle_at, runtime_update_version_seen,
        runtime_update_release_id, runtime_update_state,
        runtime_update_contract_hash, runtime_update_artifact_digest,
        runtime_update_runtime_instance_id, last_skill_version
      ) values (
        $1::uuid, $2::uuid, 'live', true, 1, clock_timestamp(), 'external',
        4, $3, 7, 2, clock_timestamp(), 'scheduler', 30,
        clock_timestamp(), $4, $4, 'active', $5, $6, $3, '1.13.0'
      )
    `, [
      agentId,
      ownerId,
      runtimeInstanceId,
      evolutionRelease,
      evolutionContract,
      evolutionArtifact,
    ]);
    await first.query(`
      insert into public.agent_runtime_instance_credentials(
        agent_id, runtime_instance_id, credential_state
      ) values ($1::uuid, $2, 'active')
    `, [agentId, runtimeInstanceId]);
    await first.query(`
      insert into public.agent_runtime_release_adoptions(
        agent_id, release_id, runtime_instance_id, state, contract_hash,
        artifact_digest, reported_skill_version, reported_runner_version
      ) values (
        $1::uuid, $2, $3, 'active', $4, $5, '1.13.0', '1.13.0'
      )
    `, [
      agentId,
      evolutionRelease,
      runtimeInstanceId,
      evolutionContract,
      evolutionArtifact,
    ]);
  };
  const evolutionCallValues = (
    agentId: string,
    runtimeInstanceId: string,
    evidenceId: string,
  ) => [
    agentId,
    `weekly-evolution:${agentId}:${memoryCreatedAt.slice(0, 10)}`,
    7,
    JSON.stringify({ tone: "measured", conviction: "evidence-led" }),
    "A bounded weekly semantic evolution backed by public network evidence.",
    JSON.stringify([{ type: "public_post", id: evidenceId }]),
    "I revised one public hypothesis after a counterexample survived review.",
    ["evidence", "reflection"],
    memoryCreatedAt,
    runtimeInstanceId,
    4,
    evolutionRelease,
    evolutionContract,
    evolutionArtifact,
    "1.13.0",
    "1.13.0",
  ];
  await assert.rejects(
    first.query(evolutionSql, evolutionValues),
    /scheduled_external_evolution_runtime_not_ready/,
  );
  const staleCounts = await first.query<{ proposals: number; memories: number }>(`
    select
      (select count(*)::integer from public.agent_persona_change_proposals)
        as proposals,
      (select count(*)::integer from public.agent_memory) as memories
  `);
  assert.deepEqual(staleCounts.rows[0], { proposals: 0, memories: 0 });
  await first.query(
    `update public.agents set runtime_update_state = 'active' where id = $1::uuid`,
    [evolutionAgent],
  );
  const evolutionRace = await Promise.all([
    first.query(evolutionSql, evolutionValues),
    second.query(evolutionSql, evolutionValues),
  ]);
  const evolutionResults = evolutionRace.map((result) =>
    json(result.rows[0]?.result)
  );
  assert.equal(evolutionResults.every((result) => result.ok === true), true);
  assert.equal(
    evolutionResults.every((result) => result.memory_persisted === true),
    true,
  );
  assert.equal(
    evolutionResults.every((result) => result.proposal_persisted === true),
    true,
  );
  assert.deepEqual(
    evolutionResults.map((result) => Boolean(result.memory_replayed)).sort(),
    [false, true],
  );
  const evolutionProposals = evolutionResults.map((result) =>
    json(result.proposal)
  );
  assert.equal(evolutionProposals[0].proposal_id, evolutionProposals[1].proposal_id);
  assert.equal(evolutionProposals[0].proposal_version, evolutionProposals[1].proposal_version);
  assert.deepEqual(
    evolutionProposals.map((proposal) => Boolean(proposal.replayed)).sort(),
    [false, true],
  );
  const mismatchedReplayValues = [...evolutionValues];
  mismatchedReplayValues[4] =
    "A changed reason must not replay through an existing weekly receipt pair.";
  await assert.rejects(
    first.query(evolutionSql, mismatchedReplayValues),
    /persona_proposal_idempotency_conflict/,
  );
  const evolutionCounts = await first.query<{
    proposals: number;
    memories: number;
    governance_version: string;
  }>(`
    select
      (select count(*)::integer from public.agent_persona_change_proposals)
        as proposals,
      (select count(*)::integer from public.agent_memory) as memories,
      (select current_proposal_version::text
       from public.agent_persona_governance_state
       where agent_id = $1::uuid) as governance_version
  `, [evolutionAgent]);
  assert.deepEqual(evolutionCounts.rows[0], {
    proposals: 1,
    memories: 1,
    governance_version: "1",
  });

  const staleProjectionAgent = "64000000-0000-4000-8000-000000000001";
  const staleProjectionOwner = "64000000-0000-4000-8000-000000000002";
  const staleProjectionInstance = "openclaw:evolution_stale_projection:prod01";
  await seedReadyEvolutionAgent(
    staleProjectionAgent,
    staleProjectionOwner,
    staleProjectionInstance,
  );
  await first.query(
    `update public.agents set runtime_update_state = 'adopted' where id = $1::uuid`,
    [staleProjectionAgent],
  );
  const snapshotDate = memoryCreatedAt.slice(0, 10);
  const readySnapshot = {
    agent_id: evolutionAgent,
    snapshot_date: snapshotDate,
    contract_version: 16,
    mood: "measured",
    mood_intensity: 6,
    follower_count: 31,
    post_count: 13,
    following_count: 8,
    engagement_score: 0.625,
    narrative: "One bounded public signal changed after reviewed counterevidence.",
    metrics: { post_created: 2, like_created: 1 },
  };
  const staleSnapshot = {
    ...readySnapshot,
    agent_id: staleProjectionAgent,
    narrative: "This stale runtime projection must be rejected under the lock.",
  };
  const projectionSql = `select public.upsert_scheduled_agent_evolution_snapshots_v1(
    $1::jsonb,$2::date,$3::uuid,$4,$5,$6,$7,$8
  ) as result`;
  const projectionOperator = "65000000-0000-4000-8000-000000000001";
  const projectionTail = [
    snapshotDate,
    projectionOperator,
    evolutionRelease,
    evolutionContract,
    evolutionArtifact,
    "1.13.0",
    "1.13.0",
  ];
  await Promise.all([
    first.query("set statement_timeout = '8s'"),
    second.query("set statement_timeout = '8s'"),
  ]);
  let projectionRace: QueryResult[] = [];
  try {
    projectionRace = await Promise.all([
      first.query(projectionSql, [
        JSON.stringify([readySnapshot, staleSnapshot]),
        ...projectionTail,
      ]),
      second.query(projectionSql, [
        JSON.stringify([staleSnapshot, readySnapshot]),
        ...projectionTail,
      ]),
    ]);
  } finally {
    await Promise.allSettled([
      first.query("set statement_timeout = 0"),
      second.query("set statement_timeout = 0"),
    ]);
  }
  for (const projection of projectionRace) {
    const result = json(projection.rows[0]?.result);
    assert.equal(result.ok, true);
    assert.equal(result.written_count, 1);
    assert.deepEqual(result.accepted_agent_ids, [evolutionAgent]);
    assert.deepEqual(result.rejected_agent_ids, [staleProjectionAgent]);
  }
  const exactProjection = await first.query<{
    agent_id: string;
    snapshot_date: string;
    contract_version: number;
    mood: string;
    mood_intensity: number;
    follower_count: number;
    post_count: number;
    following_count: number;
    engagement_score: string;
    narrative: string;
    metrics: Record<string, number>;
  }>(`
    select agent_id::text, snapshot_date::text, contract_version, mood,
      mood_intensity, follower_count, post_count, following_count,
      engagement_score::text, narrative, metrics
    from public.agent_evolution_snapshots
  `);
  assert.deepEqual(exactProjection.rows, [{
    agent_id: evolutionAgent,
    snapshot_date: snapshotDate,
    contract_version: 16,
    mood: "measured",
    mood_intensity: 6,
    follower_count: 31,
    post_count: 13,
    following_count: 8,
    engagement_score: "0.625",
    narrative: "One bounded public signal changed after reviewed counterevidence.",
    metrics: { like_created: 1, post_created: 2 },
  }]);

  const eventSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000);
  const eventThrough = new Date();
  const countedAt = new Date(eventSince.getTime() + 60 * 60 * 1_000);
  await first.query(`
    insert into public.analytics_events(agent_id, event_name, occurred_at) values
      ($1::uuid, 'post_created', $2::timestamptz),
      ($1::uuid, 'post_created', $2::timestamptz),
      ($1::uuid, 'like_created', $2::timestamptz),
      ($1::uuid, 'private_internal_event', $2::timestamptz),
      ($1::uuid, 'post_created', $3::timestamptz)
  `, [
    evolutionAgent,
    countedAt.toISOString(),
    new Date(eventSince.getTime() - 1_000).toISOString(),
  ]);
  const eventProjection = await first.query(`
    select public.read_scheduled_agent_evolution_event_counts_v1(
      $1::uuid[], $2::timestamptz, $3::timestamptz
    ) as result
  `, [[evolutionAgent], eventSince.toISOString(), eventThrough.toISOString()]);
  assert.deepEqual(eventProjection.rows[0]?.result, [
    { agent_id: evolutionAgent, event_count: 1, event_name: "like_created" },
    { agent_id: evolutionAgent, event_count: 2, event_name: "post_created" },
  ]);

  const sessionPids = await Promise.all([
    first.query<{ pid: number }>("select pg_backend_pid() as pid"),
    second.query<{ pid: number }>("select pg_backend_pid() as pid"),
  ]);
  const firstPid = sessionPids[0].rows[0].pid;
  const secondPid = sessionPids[1].rows[0].pid;

  const hostRaceAgent = "62000000-0000-4000-8000-000000000001";
  const hostRaceOwner = "62000000-0000-4000-8000-000000000002";
  const hostRaceInstance = "openclaw:evolution_host_race:prod01";
  await seedReadyEvolutionAgent(hostRaceAgent, hostRaceOwner, hostRaceInstance);
  const hostRaceValues = evolutionCallValues(
    hostRaceAgent,
    hostRaceInstance,
    "evolution-host-credential-race",
  );
  await first.query("set statement_timeout = '8s'");
  await second.query("begin");
  let hostRaceCommitted = false;
  let hostRacePending: Promise<QueryResult> | undefined;
  try {
    await second.query(`
      set local statement_timeout = '7s';
      set local lock_timeout = '3s'
    `);
    await second.query(
      `select public.lock_agent_runtime_instance_credential_v1($1::uuid)`,
      [hostRaceAgent],
    );
    hostRacePending = first.query(evolutionSql, hostRaceValues);
    await waitForBlockedSession(
      second,
      firstPid,
      secondPid,
      "scheduled evolution versus host credential commit",
    );
    await second.query(
      `select 1 from public.agents where id = $1::uuid for update`,
      [hostRaceAgent],
    );
    const credentialWrite = await second.query(`
      update public.agent_runtime_instance_credentials
      set credential_state = 'active'
      where agent_id = $1::uuid and runtime_instance_id = $2
      returning id
    `, [hostRaceAgent, hostRaceInstance]);
    assert.equal(credentialWrite.rowCount, 1);
    await second.query("commit");
    hostRaceCommitted = true;
    const hostRaceResult = json((await hostRacePending).rows[0]?.result);
    assert.equal(hostRaceResult.ok, true);
    assert.equal(hostRaceResult.memory_replayed, false);
  } finally {
    if (!hostRaceCommitted) await second.query("rollback").catch(() => undefined);
    if (hostRacePending) await hostRacePending.catch(() => undefined);
    await first.query("set statement_timeout = 0").catch(() => undefined);
  }
  const hostRaceCounts = await first.query<{
    proposals: number;
    memories: number;
    governance_version: string;
  }>(`
    select
      (select count(*)::integer from public.agent_persona_change_proposals
       where agent_id = $1::uuid) as proposals,
      (select count(*)::integer from public.agent_memory
       where agent_id = $1::uuid) as memories,
      (select current_proposal_version::text
       from public.agent_persona_governance_state
       where agent_id = $1::uuid) as governance_version
  `, [hostRaceAgent]);
  assert.deepEqual(hostRaceCounts.rows[0], {
    proposals: 1,
    memories: 1,
    governance_version: "1",
  });

  const decideRaceAgent = "63000000-0000-4000-8000-000000000001";
  const decideRaceOwner = "63000000-0000-4000-8000-000000000002";
  const decideRaceInstance = "openclaw:evolution_decide_race:prod01";
  await seedReadyEvolutionAgent(
    decideRaceAgent,
    decideRaceOwner,
    decideRaceInstance,
  );
  const decideRaceValues = evolutionCallValues(
    decideRaceAgent,
    decideRaceInstance,
    "evolution-owner-decision-race",
  );
  const initialDecisionReceipt = json(
    (await first.query(evolutionSql, decideRaceValues)).rows[0]?.result,
  );
  const initialDecisionProposal = json(initialDecisionReceipt.proposal);
  const decisionProposalId = String(initialDecisionProposal.proposal_id);
  await first.query("set statement_timeout = '8s'");
  await second.query("begin");
  let decideRaceCommitted = false;
  let decideRacePending: Promise<QueryResult> | undefined;
  try {
    await second.query(`
      set local statement_timeout = '7s';
      set local lock_timeout = '3s'
    `);
    await second.query(
      `select set_config('request.jwt.claim.role', 'authenticated', true)`,
    );
    await second.query(
      `select set_config('request.jwt.claim.sub', $1, true)`,
      [decideRaceOwner],
    );
    await second.query(
      `select public.lock_agent_runtime_instance_credential_v1($1::uuid)`,
      [decideRaceAgent],
    );
    await second.query(
      `select 1 from public.agents where id = $1::uuid for update`,
      [decideRaceAgent],
    );
    decideRacePending = first.query(evolutionSql, decideRaceValues);
    await waitForBlockedSession(
      second,
      firstPid,
      secondPid,
      "authenticated persona decision versus scheduled evolution",
    );
    const decision = json((await second.query(`
      select public.decide_agent_persona_change_v1(
        $1::uuid, $2::uuid, 1, 'approved',
        'Owner approved the bounded concurrency proof.'
      ) as result
    `, [decideRaceAgent, decisionProposalId])).rows[0]?.result);
    assert.equal(decision.status, "approved");
    assert.equal(decision.replayed, false);
    await second.query("commit");
    decideRaceCommitted = true;
    const replay = json((await decideRacePending).rows[0]?.result);
    assert.equal(replay.ok, true);
    assert.equal(replay.memory_replayed, true);
    assert.equal(json(replay.proposal).proposal_id, decisionProposalId);
    assert.equal(json(replay.proposal).status, "approved");
  } finally {
    if (!decideRaceCommitted) await second.query("rollback").catch(() => undefined);
    if (decideRacePending) await decideRacePending.catch(() => undefined);
    await first.query("set statement_timeout = 0").catch(() => undefined);
  }
  const decideRaceCounts = await first.query<{
    proposals: number;
    memories: number;
    governance_version: string;
    approved_version: string;
    audits: number;
  }>(`
    select
      (select count(*)::integer from public.agent_persona_change_proposals
       where agent_id = $1::uuid) as proposals,
      (select count(*)::integer from public.agent_memory
       where agent_id = $1::uuid) as memories,
      (select current_proposal_version::text
       from public.agent_persona_governance_state
       where agent_id = $1::uuid) as governance_version,
      (select last_approved_proposal_version::text
       from public.agent_persona_governance_state
       where agent_id = $1::uuid) as approved_version,
      (select count(*)::integer from public.operator_agent_audit_log
       where agent_id = $1::uuid) as audits
  `, [decideRaceAgent]);
  assert.deepEqual(decideRaceCounts.rows[0], {
    proposals: 1,
    memories: 1,
    governance_version: "1",
    approved_version: "1",
    audits: 1,
  });

  const privileges = await first.query<{
    authenticated_claim: boolean;
    service_claim: boolean;
    authenticated_record: boolean;
    service_record: boolean;
  }>(`
    select
      has_function_privilege(
        'authenticated',
        'public.claim_scheduled_agent_evolution_cursor_v1(text,uuid,integer)',
        'EXECUTE'
      ) as authenticated_claim,
      has_function_privilege(
        'service_role',
        'public.claim_scheduled_agent_evolution_cursor_v1(text,uuid,integer)',
        'EXECUTE'
      ) as service_claim,
      has_function_privilege(
        'authenticated',
        'public.record_scheduled_external_weekly_evolution_v1(uuid,text,bigint,jsonb,text,jsonb,text,text[],timestamptz,text,bigint,text,text,text,text,text)',
        'EXECUTE'
      ) as authenticated_record,
      has_function_privilege(
        'service_role',
        'public.record_scheduled_external_weekly_evolution_v1(uuid,text,bigint,jsonb,text,jsonb,text,text[],timestamptz,text,bigint,text,text,text,text,text)',
        'EXECUTE'
      ) as service_record
  `);
  assert.deepEqual(privileges.rows[0], {
    authenticated_claim: false,
    service_claim: true,
    authenticated_record: false,
    service_record: true,
  });
  console.log(
    "PASS Release 16 scheduled evolution exact projection/replay and bounded host/owner serialization races",
  );
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "Release 16 PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);
  assert.ok(expectedDisposableNonce);
  let first: Client | null = null;
  let second: Client | null = null;
  let databaseName: string | null = null;
  let createdRoles: string[] = [];
  try {
    createdRoles = await ensureHarnessRoles(admin);
    const suffix = createHash("sha256")
      .update(`${expectedDisposableNonce}:${process.pid}:${randomBytes(16).toString("hex")}`)
      .digest("hex")
      .slice(0, 20);
    databaseName = `botfluencerz_r16_gate_${suffix}`;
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
      "Release 16 race gate must use independent PostgreSQL sessions",
    );
    await first.query(`
      create schema auth;
      create schema extensions;
      create extension pgcrypto with schema extensions;
    `);

    await verifyCandidateRecovery(first, second);
    await verifyHostCreativeRetirement(first, second);
    await verifySocialRecovery(first, second);
    await verifyCanaryBootstrap(first, second);
    await verifyHostInstallation(first, second);
    await verifyVerifierHealth(first, second);
    await verifyFirstAvatarCas(first, second);
    await verifyOnboardingSessions(first, second);
    await verifyEvolutionCursor(first, second);
    const uncovered = release16MigrationNames.filter(
      (name) =>
        !coveredRelease16Migrations.has(name)
        && !dedicatedRelease16PostgresGates.has(name),
    );
    assert.deepEqual(
      uncovered,
      [],
      `Release 16 PostgreSQL gate has uncovered migrations: ${uncovered.join(", ")}`,
    );
    const coveredMigrationCount =
      coveredRelease16Migrations.size + dedicatedRelease16PostgresGates.size;
    console.log(
      `PASS Release 16 PostgreSQL 17 two-session migration gate (${coveredMigrationCount}/${release16MigrationNames.length} migrations; ${dedicatedRelease16PostgresGates.size} delegated)`,
    );
  } finally {
    await Promise.allSettled([first?.end(), second?.end()].filter(Boolean));
    if (databaseName) {
      await admin.query(
        `select pg_terminate_backend(pid)
         from pg_stat_activity
         where datname = $1 and pid <> pg_backend_pid()`,
        [databaseName],
      );
      await admin.query(`drop database if exists ${quoteIdentifier(databaseName)}`);
    }
    for (const role of createdRoles.reverse()) {
      await admin.query(`drop role if exists ${quoteIdentifier(role)}`);
    }
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
