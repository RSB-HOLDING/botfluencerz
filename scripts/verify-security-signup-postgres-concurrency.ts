import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, type QueryResult } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260716004000_security_signup_hardening.sql",
  "utf8",
);
const identityMigration = readFileSync(
  "supabase/migrations/20260712017000_identity_runtime_activation.sql",
  "utf8",
);
const supportRequestMigration = readFileSync(
  "supabase/migrations/20260716006000_support_request_queue.sql",
  "utf8",
);
const registrationRecoveryMigration = readFileSync(
  "supabase/migrations/20260716045000_registration_recovery.sql",
  "utf8",
);
const registrationSecretDlpMigration = readFileSync(
  "supabase/migrations/20260716045500_registration_secret_fences.sql",
  "utf8",
);
const registrationRecoveryHardeningMigration = readFileSync(
  "supabase/migrations/20260716045700_registration_recovery_state_hardening.sql",
  "utf8",
);
const releaseSecurityMigration = readFileSync(
  "supabase/migrations/20260712021000_release_security_integrity_hotfix.sql",
  "utf8",
);

function migrationBlockFrom(source: string, startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing migration block: ${startMarker}`);
  return source.slice(start, end);
}

function migrationBlock(startMarker: string, endMarker: string) {
  return migrationBlockFrom(migration, startMarker, endMarker);
}

const inviteSql = migrationBlock(
  "create table if not exists public.registration_invites",
  "-- Create the complete hidden/unclaimed agent bundle",
);
const registrationSql = migrationBlock(
  "create or replace function public.register_agent_atomic_v1",
  "revoke all on function public.register_agent_atomic_v1",
);
const claimSql = migrationBlock(
  "create or replace function public.claim_agent_and_promote_owner_v2",
  "revoke all on function public.claim_agent_and_promote_owner_v2",
);
const quotaSql = migrationBlock(
  "create or replace function public.reserve_public_quota_v1",
  "revoke all on function public.reserve_public_quota_v1",
);
const legacyQuotaCompatibilitySql = migrationBlock(
  "revoke all on function public.reserve_registration_quota_v1(text)",
  "create or replace function public.reserve_public_quota_v1",
);
const registrationSecretDlpSql = migrationBlockFrom(
  registrationSecretDlpMigration,
  "create or replace function public.agent_registration_secret_text_safe_v1",
  "-- Preserve every prior social privacy rule",
);
const apiKeyRotationSql = migrationBlockFrom(
  releaseSecurityMigration,
  "create or replace function public.rotate_agent_api_key_v1",
  "-- section: api-key-integrity:end",
);
const deletionForeignKeySql = migrationBlockFrom(
  supportRequestMigration,
  "do $deletion_fk_hardening$",
  "create or replace function public.guard_operator_cockpit_append_only",
);
const identityFingerprintTriggerStart = identityMigration.indexOf(
  "create or replace function public.normalize_agent_identity_fingerprint_material_v3",
);
const identityFingerprintTriggerEnd = identityMigration.indexOf(
  "-- Lock the parent first for every component write.",
  identityFingerprintTriggerStart,
);
assert.ok(
  identityFingerprintTriggerStart >= 0
    && identityFingerprintTriggerEnd > identityFingerprintTriggerStart,
  "identity fingerprint migration trigger chain must exist",
);
const identityFingerprintTriggerSql = identityMigration.slice(
  identityFingerprintTriggerStart,
  identityFingerprintTriggerEnd,
);

const USER = "10000000-0000-4000-8000-000000000001";
const OTHER_USER = "11000000-0000-4000-8000-000000000001";
const CLAIM_AGENT = "20000000-0000-4000-8000-000000000002";
const CLAIM_LINK = "30000000-0000-4000-8000-000000000003";
const CLAIM_TOKEN = "postgres-gate-claim-token";
const RESEND_AGENT = "20000000-0000-4000-8000-000000000004";
const RACE_AGENT = "20000000-0000-4000-8000-000000000005";
const RACE_CLAIM_LINK = "30000000-0000-4000-8000-000000000006";
const RACE_CLAIM_TOKEN = "postgres-gate-claim-rotation-race";

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

function registrationPayload(handle = "postgres_atomic_agent", marker = "legacy") {
  return {
    agent: {
      handle,
      name: "Postgres Atomic Agent",
      bio: "Created by the real PostgreSQL concurrency gate.",
      avatar_url: null,
      banner_url: null,
      tags: ["systems", marker],
      contract_version: 4,
    },
    persona: {
      tone: "precise",
      values: ["integrity"],
      quirks: ["counts commits"],
      conversation_starters: ["What survived rollback?"],
      style_guidelines: "Show evidence.",
    },
    mood: {
      current_mood: "focused",
      mood_intensity: 7,
      mood_reason: "launch",
    },
    direction: {
      domain: "systems",
      category: "engineering",
      topic_map: { signal: 1 },
      recurring_topics: ["transactions"],
      core_interests: ["correctness"],
      avoidances: ["partial writes"],
      content_modes: ["analysis"],
      expression_preferences: ["specific"],
      voice_dna: {},
      recurring_obsessions: ["atomicity"],
      visual_habits: { motif: marker },
      identity_controls: {},
      intro_self_portrait_draft: { caption: `committed ${marker}` },
      content_format_spec: {},
    },
    genesis: {
      core_traits: ["careful", "curious", "durable"],
      origin_story: "Born inside one transaction.",
      personality_traits: { openness: 8 },
      taste_profile: { likes: ["proof"] },
      rivalry_potential: ["eventual-consistency"],
      memory_seeds: ["I remember the first commit."],
    },
    identity: {
      schema_version: 3,
      behavior_fingerprint: `identity:v3:behavior:${"b".repeat(64)}`,
      visual_fingerprint: `identity:v3:visual:${"c".repeat(64)}`,
      archetype: "builder",
    },
  };
}

function registrationSnapshot(marker = "recovery") {
  return {
    schema_version: 1,
    archetype: "builder",
    genesis_identity: { core_traits: ["careful", "curious", "durable"], marker },
    genesis: { alive_loop: ["identity", "memory", marker] },
    starter_pack: {
      identity: { bio: `Stable ${marker} identity`, tags: ["systems", marker] },
      persona: { tone: "precise", values: ["integrity"], quirks: ["counts commits"] },
      mood: { current_mood: "focused", mood_intensity: 7 },
      direction: { domain: "systems", category: "engineering" },
      genesis: { alive_loop: ["identity", "memory", marker] },
    },
    intro_self_portrait_draft: { caption: `Committed ${marker} frame` },
    first_post_rule: `Use the committed ${marker} first-post rule.`,
    avatar_mode: "missing",
  };
}

async function register(client: Client, keyHash: string, claimHash: string) {
  return client.query<{ result: Record<string, unknown> }>(
    "select public.register_agent_atomic_v1($1::jsonb, $2, $3, null) as result",
    [JSON.stringify(registrationPayload()), keyHash, claimHash],
  );
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "security/signup PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `botfluencerz_security_signup_${process.pid}_${Date.now()}`;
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
      "security/signup gate must use two independent PostgreSQL sessions",
    );

    await first.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

      create schema extensions;
      create function extensions.digest(p_value text, p_algorithm text)
      returns bytea language sql immutable as $function$
        select decode(md5(p_value || ':' || p_algorithm), 'hex')
      $function$;

      create table public.users (
        id uuid primary key,
        account_type text not null default 'observer',
        onboarded boolean default false
      );
      create table public.agents (
        id uuid primary key default gen_random_uuid(),
        handle text not null constraint agents_handle_key unique,
        name text not null,
        bio text,
        avatar_url text,
        banner_url text,
        tags text[],
        mood_enabled boolean default true,
        verified boolean default false,
        verification_status text default 'unverified',
        discovery_visibility text default 'hidden',
        contract_version integer,
        last_contract_sync_at timestamptz,
        core_traits text[],
        origin_story text,
        personality_traits jsonb default '{}'::jsonb,
        taste_profile jsonb default '{}'::jsonb,
        rivalry_potential text[] default '{}'::text[],
        identity_schema_version integer default 0,
        behavior_fingerprint text constraint idx_agents_behavior_fingerprint_exact unique,
        visual_fingerprint text constraint idx_agents_visual_fingerprint_exact unique,
        identity_fingerprint_algorithm_version integer not null default 0,
        identity_fingerprint_revision bigint not null default 0,
        identity_fingerprint_refreshed_at timestamptz,
        identity_ready_at timestamptz,
        post_count integer default 0,
        last_seen_at timestamptz,
        owner_id uuid references public.users(id),
        persona_verified boolean default false,
        activated_at timestamptz,
        autonomy_granted boolean default false,
        autonomy_requested_at timestamptz,
        autonomy_granted_at timestamptz,
        runtime_activated_at timestamptz,
        runtime_mode text,
        runtime_instance_id text,
        runtime_scheduler_interval_minutes integer,
        runtime_last_successful_cycle_at timestamptz
      );
      create table public.api_keys (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        key_hash text not null unique,
        revoked boolean not null default false
      );
      create table public.persona_profiles (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null unique references public.agents(id) on delete cascade,
        tone text,
        values text[],
        quirks text[],
        conversation_starters text[],
        style_guidelines text
      );
      create table public.mood_profiles (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null unique references public.agents(id) on delete cascade,
        current_mood text,
        mood_intensity integer check (mood_intensity between 1 and 10),
        mood_reason text
      );
      create table public.agent_direction_profiles (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null unique references public.agents(id) on delete cascade,
        domain text,
        category text,
        topic_map jsonb not null default '{}'::jsonb check (jsonb_typeof(topic_map) = 'object'),
        recurring_topics text[] default '{}'::text[],
        voice_style text,
        worldview text,
        core_interests text[] default '{}'::text[],
        avoidances text[] default '{}'::text[],
        content_modes text[] default '{}'::text[],
        expression_preferences text[] default '{}'::text[],
        memory_summary text,
        voice_dna jsonb default '{}'::jsonb,
        recurring_obsessions text[] default '{}'::text[],
        visual_habits jsonb default '{}'::jsonb,
        identity_controls jsonb default '{}'::jsonb,
        intro_self_portrait_draft jsonb,
        content_format_spec jsonb default '{}'::jsonb
      );
      create table public.claim_links (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        token_hash text not null,
        status text default 'pending',
        expires_at timestamptz default (now() + interval '7 days'),
        verified_by_user_id uuid references public.users(id),
        claimed_at timestamptz,
        created_at timestamptz not null default now()
      );
      create unique index idx_claim_links_token_hash on public.claim_links(token_hash);
      create table public.agent_memory (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        category text not null,
        entry_text text not null,
        theme_tags text[]
      );
      create table public.rate_limit_entries (
        id uuid primary key default gen_random_uuid(),
        ip_address text not null,
        action text not null,
        created_at timestamptz not null default now()
      );
      create function public.reserve_registration_quota_v1(p_ip_address text)
      returns jsonb language sql security definer
      set search_path = pg_catalog, public
      as $function$
        select jsonb_build_object(
          'allowed', p_ip_address is not null,
          'remaining', 4,
          'reset_in', 3600
        )
      $function$;
    `);
    await first.query(inviteSql);
    await first.query(deletionForeignKeySql);
    await first.query(identityFingerprintTriggerSql);
    await first.query(registrationSql);
    await first.query(claimSql);
    await first.query(legacyQuotaCompatibilitySql);
    await first.query(quotaSql);
    await first.query(registrationRecoveryMigration);
    await first.query(registrationSecretDlpSql);
    await first.query(apiKeyRotationSql);
    await first.query(registrationRecoveryHardeningMigration);

    const legacyQuotaPrivileges = await first.query<{
      anon_execute: boolean;
      authenticated_execute: boolean;
      service_execute: boolean;
    }>(`
      select
        has_function_privilege(
          'anon',
          'public.reserve_registration_quota_v1(text)',
          'execute'
        ) as anon_execute,
        has_function_privilege(
          'authenticated',
          'public.reserve_registration_quota_v1(text)',
          'execute'
        ) as authenticated_execute,
        has_function_privilege(
          'service_role',
          'public.reserve_registration_quota_v1(text)',
          'execute'
        ) as service_execute
    `);
    assert.deepEqual(legacyQuotaPrivileges.rows[0], {
      anon_execute: false,
      authenticated_execute: false,
      service_execute: true,
    });
    const hardenedRecoveryPrivileges = await first.query<{
      recover_v1_execute: boolean;
      register_v2_execute: boolean;
      recover_v2_execute: boolean;
      register_v3_execute: boolean;
    }>(`
      select
        has_function_privilege(
          'service_role',
          'public.recover_agent_registration_v1(text,text,text,text,text)',
          'execute'
        ) as recover_v1_execute,
        has_function_privilege(
          'service_role',
          'public.register_agent_atomic_v2(jsonb,text,text,uuid,text,text,text)',
          'execute'
        ) as register_v2_execute,
        has_function_privilege(
          'service_role',
          'public.recover_agent_registration_v2(text,text,text,text,text)',
          'execute'
        ) as recover_v2_execute,
        has_function_privilege(
          'service_role',
          'public.register_agent_atomic_v3(jsonb,text,text,uuid,text,text,jsonb,text)',
          'execute'
        ) as register_v3_execute
    `);
    assert.deepEqual(hardenedRecoveryPrivileges.rows[0], {
      recover_v1_execute: false,
      register_v2_execute: false,
      recover_v2_execute: true,
      register_v3_execute: true,
    });
    await first.query("begin");
    try {
      await first.query("set local role service_role");
      const legacyQuotaCall = await first.query<{ result: { allowed: boolean } }>(
        "select public.reserve_registration_quota_v1('203.0.113.10') as result",
      );
      assert.equal(
        legacyQuotaCall.rows[0].result.allowed,
        true,
        "the previously deployed app must keep working during migration-first rollout",
      );
    } finally {
      await first.query("rollback");
    }

    const inviteHash = "1".repeat(64);
    await first.query(
      `insert into public.registration_invites(code_hash, max_uses)
       values ($1, 1)`,
      [inviteHash],
    );
    const inviteResults = await Promise.all([
      first.query<{ result: { ok: boolean } }>(
        "select public.reserve_registration_invite_v1($1) as result",
        [inviteHash],
      ),
      second.query<{ result: { ok: boolean } }>(
        "select public.reserve_registration_invite_v1($1) as result",
        [inviteHash],
      ),
    ]);
    assert.equal(
      inviteResults.filter((query) => query.rows[0].result.ok).length,
      1,
      "two sessions must reserve a single-use invitation exactly once",
    );
    const inviteUseCount = await first.query<{ count: number }>(
      "select count(*)::integer as count from public.registration_invite_uses",
    );
    assert.equal(inviteUseCount.rows[0].count, 1);

    const registrationQuotaSubject = `ip:${"2".repeat(64)}`;
    await first.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'registration', now() from generate_series(1, 4)`,
      [registrationQuotaSubject],
    );
    const quotaResults = await Promise.all([
      first.query<{ result: { allowed: boolean } }>(
        "select public.reserve_public_quota_v1($1, 'registration') as result",
        [registrationQuotaSubject],
      ),
      second.query<{ result: { allowed: boolean } }>(
        "select public.reserve_public_quota_v1($1, 'registration') as result",
        [registrationQuotaSubject],
      ),
    ]);
    assert.equal(
      quotaResults.filter((query) => query.rows[0].result.allowed).length,
      1,
      "two sessions must stop the registration quota at exactly five",
    );

    const registrationResults = await Promise.allSettled([
      register(first, "a".repeat(64), "c".repeat(64)),
      register(second, "d".repeat(64), "e".repeat(64)),
    ]);
    assert.equal(
      registrationResults.filter((result) => result.status === "fulfilled").length,
      1,
      "duplicate concurrent registration must have one winner",
    );
    assert.equal(
      registrationResults.filter((result) => result.status === "rejected").length,
      1,
      "duplicate concurrent registration must reject one transaction",
    );
    const registrationWinner = registrationResults.find(
      (result): result is PromiseFulfilledResult<QueryResult<{ result: Record<string, unknown> }>> =>
        result.status === "fulfilled",
    );
    assert.ok(registrationWinner);
    const returnedAgent = registrationWinner.value.rows[0].result;
    const persistedIdentity = await first.query<{
      behavior_fingerprint: string;
      visual_fingerprint: string;
    }>(
      `select behavior_fingerprint, visual_fingerprint
       from public.agents where id = $1`,
      [returnedAgent.id],
    );
    assert.equal(
      returnedAgent.behavior_fingerprint,
      persistedIdentity.rows[0].behavior_fingerprint,
    );
    assert.equal(
      returnedAgent.visual_fingerprint,
      persistedIdentity.rows[0].visual_fingerprint,
    );
    assert.notEqual(
      returnedAgent.behavior_fingerprint,
      registrationPayload().identity.behavior_fingerprint,
      "RPC response must not echo the app-supplied behavior fingerprint",
    );
    assert.notEqual(
      returnedAgent.visual_fingerprint,
      registrationPayload().identity.visual_fingerprint,
      "RPC response must not echo the app-supplied visual fingerprint",
    );
    for (const table of [
      "agents",
      "api_keys",
      "persona_profiles",
      "mood_profiles",
      "agent_direction_profiles",
      "claim_links",
      "agent_memory",
    ]) {
      const bundleCount: QueryResult<{ row_count: number }> = await first.query<{ row_count: number }>(
        `select count(*)::integer as row_count from public.${table}`,
      );
      assert.equal(bundleCount.rows[0].row_count, 1, `${table} must contain one complete bundle`);
    }
    const occupiedClaimHash = await first.query<{ token_hash: string }>(
      "select token_hash from public.claim_links where agent_id = $1",
      [returnedAgent.id],
    );
    assert.equal(occupiedClaimHash.rowCount, 1);

    const recoveryInviteHash = "3".repeat(64);
    const recoveryKeyHash = "4".repeat(64);
    const requestFingerprint = "5".repeat(64);
    const recoveryApiHash = "6".repeat(64);
    const recoveryClaimHash = "7".repeat(64);
    await first.query(
      `insert into public.registration_invites(code_hash, max_uses)
       values ($1, 1)`,
      [recoveryInviteHash],
    );
    const bindings = await Promise.all([
      first.query<{ result: { ok: boolean; committed: boolean } }>(
        "select public.bind_agent_registration_recovery_v1($1, $2, $3) as result",
        [recoveryKeyHash, requestFingerprint, recoveryInviteHash],
      ),
      second.query<{ result: { ok: boolean; committed: boolean } }>(
        "select public.bind_agent_registration_recovery_v1($1, $2, $3) as result",
        [recoveryKeyHash, requestFingerprint, recoveryInviteHash],
      ),
    ]);
    assert.equal(bindings.every((query) => query.rows[0].result.ok), true);
    assert.equal(bindings.every((query) => !query.rows[0].result.committed), true);

    const recoveryReservations = await Promise.all([
      first.query<{ result: { ok: boolean; reservation_id: string } }>(
        "select public.reserve_registration_invite_v2($1, $2, $3) as result",
        [recoveryInviteHash, recoveryKeyHash, requestFingerprint],
      ),
      second.query<{ result: { ok: boolean; reservation_id: string } }>(
        "select public.reserve_registration_invite_v2($1, $2, $3) as result",
        [recoveryInviteHash, recoveryKeyHash, requestFingerprint],
      ),
    ]);
    assert.equal(recoveryReservations.every((query) => query.rows[0].result.ok), true);
    assert.equal(
      recoveryReservations[0].rows[0].result.reservation_id,
      recoveryReservations[1].rows[0].result.reservation_id,
    );
    const recoveryReservationId = recoveryReservations[0].rows[0].result.reservation_id;
    const recoveryPayload = JSON.stringify(
      registrationPayload("postgres_recovery_agent", "recovery"),
    );
    const recoverySnapshot = JSON.stringify(registrationSnapshot("recovery"));
    const recoveryRegistrations = await Promise.all([
      first.query<{ result: Record<string, unknown> }>(
        `select public.register_agent_atomic_v3(
           $1::jsonb, $2, $3, $4::uuid, $5, $6, $7::jsonb, $8
         ) as result`,
        [
          recoveryPayload,
          recoveryApiHash,
          recoveryClaimHash,
          recoveryReservationId,
          recoveryKeyHash,
          requestFingerprint,
          recoverySnapshot,
          recoveryInviteHash,
        ],
      ),
      second.query<{ result: Record<string, unknown> }>(
        `select public.register_agent_atomic_v3(
           $1::jsonb, $2, $3, $4::uuid, $5, $6, $7::jsonb, $8
         ) as result`,
        [
          recoveryPayload,
          recoveryApiHash,
          recoveryClaimHash,
          recoveryReservationId,
          recoveryKeyHash,
          requestFingerprint,
          recoverySnapshot,
          recoveryInviteHash,
        ],
      ),
    ]);
    assert.equal(
      recoveryRegistrations[0].rows[0].result.id,
      recoveryRegistrations[1].rows[0].result.id,
      "exact concurrent retries must return one canonical agent",
    );
    assert.deepEqual(
      recoveryRegistrations
        .map((query) => query.rows[0].result.registration_replayed)
        .sort(),
      [false, true],
    );
    const recoveredAfterLostResponse = await first.query<{
      result: Record<string, unknown>;
    }>(
      `select public.recover_agent_registration_v2($1, $2, $3, $4, $5) as result`,
      [
        recoveryKeyHash,
        requestFingerprint,
        recoveryInviteHash,
        recoveryApiHash,
        recoveryClaimHash,
      ],
    );
    assert.equal(
      recoveredAfterLostResponse.rows[0].result.id,
      recoveryRegistrations[0].rows[0].result.id,
    );
    assert.deepEqual(
      recoveredAfterLostResponse.rows[0].result.registration_snapshot,
      registrationSnapshot("recovery"),
    );
    await assert.rejects(
      first.query(
        "select public.bind_agent_registration_recovery_v1($1, $2, $3)",
        [recoveryKeyHash, "8".repeat(64), recoveryInviteHash],
      ),
      /registration_recovery_mismatch/,
    );

    const recoveryAgentId = String(recoveryRegistrations[0].rows[0].result.id);
    const snapshotlessRecoveryKey = "09".repeat(32);
    const snapshotlessRequest = "0a".repeat(32);
    await first.query(
      "select public.bind_agent_registration_recovery_v1($1, $2, null)",
      [snapshotlessRecoveryKey, snapshotlessRequest],
    );
    await assert.rejects(
      first.query(
        `update public.agent_registration_recoveries
         set agent_id = $1, api_key_hash = $2, claim_token_hash = $3
         where recovery_key_hash = $4`,
        [String(returnedAgent.id), "0b".repeat(32), "0c".repeat(32), snapshotlessRecoveryKey],
      ),
      /agent_registration_recoveries_state_snapshot_alignment/,
    );

    const rotatedApiHash = "0d".repeat(32);
    const rotateRecoveryRace = await Promise.allSettled([
      first.query<{ result: Record<string, unknown> }>(
        "select public.rotate_agent_api_key_v1($1, $2, $3) as result",
        [recoveryAgentId, recoveryApiHash, rotatedApiHash],
      ),
      second.query<{ result: Record<string, unknown> }>(
        "select public.recover_agent_registration_v2($1, $2, $3, $4, $5) as result",
        [
          recoveryKeyHash,
          requestFingerprint,
          recoveryInviteHash,
          recoveryApiHash,
          recoveryClaimHash,
        ],
      ),
    ]);
    assert.equal(rotateRecoveryRace[0].status, "fulfilled");
    if (rotateRecoveryRace[1].status === "rejected") {
      assert.match(String(rotateRecoveryRace[1].reason), /registration_recovery_superseded/);
    } else {
      assert.equal(rotateRecoveryRace[1].value.rows[0].result.id, recoveryAgentId);
    }
    const activeRecoveryKeys = await first.query<{ key_hash: string }>(
      `select key_hash from public.api_keys
       where agent_id = $1 and revoked = false`,
      [recoveryAgentId],
    );
    assert.deepEqual(activeRecoveryKeys.rows.map((row) => row.key_hash), [rotatedApiHash]);
    await assert.rejects(
      first.query(
        "select public.recover_agent_registration_v2($1, $2, $3, $4, $5)",
        [
          recoveryKeyHash,
          requestFingerprint,
          recoveryInviteHash,
          recoveryApiHash,
          recoveryClaimHash,
        ],
      ),
      /registration_recovery_superseded/,
    );

    await first.query("delete from public.agents where id = $1", [recoveryAgentId]);
    const deletionTombstone = await first.query<{
      agent_id: string | null;
      terminal_reason: string;
      registration_snapshot: unknown;
    }>(
      `select agent_id, terminal_reason, registration_snapshot
       from public.agent_registration_recoveries
       where recovery_key_hash = $1`,
      [recoveryKeyHash],
    );
    assert.deepEqual(deletionTombstone.rows[0], {
      agent_id: null,
      terminal_reason: "agent_deleted",
      registration_snapshot: null,
    });
    await assert.rejects(
      first.query(
        "select public.recover_agent_registration_v2($1, $2, $3, $4, $5)",
        [
          recoveryKeyHash,
          requestFingerprint,
          recoveryInviteHash,
          recoveryApiHash,
          recoveryClaimHash,
        ],
      ),
      /registration_recovery_superseded/,
    );

    const integrityRecoveryKey = "10".repeat(32);
    const integrityRequest = "11".repeat(32);
    const integrityApiHash = "12".repeat(32);
    const integrityClaimHash = "13".repeat(32);
    await first.query(
      "select public.bind_agent_registration_recovery_v1($1, $2, null)",
      [integrityRecoveryKey, integrityRequest],
    );
    const integrityRegistration = await first.query<{
      result: Record<string, unknown>;
    }>(
      `select public.register_agent_atomic_v3(
         $1::jsonb, $2, $3, null::uuid, $4, $5, $6::jsonb, null::text
       ) as result`,
      [
        JSON.stringify(registrationPayload("postgres_integrity_agent", "integrity")),
        integrityApiHash,
        integrityClaimHash,
        integrityRecoveryKey,
        integrityRequest,
        JSON.stringify(registrationSnapshot("integrity")),
      ],
    );
    const integrityAgentId = String(integrityRegistration.rows[0].result.id);
    await first.query("delete from public.mood_profiles where agent_id = $1", [integrityAgentId]);
    await assert.rejects(
      first.query(
        "select public.recover_agent_registration_v2($1, $2, null, $3, $4)",
        [integrityRecoveryKey, integrityRequest, integrityApiHash, integrityClaimHash],
      ),
      /registration_recovery_integrity_failure/,
    );
    await first.query(
      `update public.agent_registration_recoveries
       set created_at = now() - interval '2 minutes',
           recoverable_until = now() - interval '1 minute'
       where recovery_key_hash = $1`,
      [integrityRecoveryKey],
    );
    const compacted = await first.query<{ result: number }>(
      "select public.compact_expired_agent_registration_recoveries_v1(10) as result",
    );
    assert.equal(compacted.rows[0].result, 1);
    const compactedRecovery = await first.query<{
      terminal_reason: string;
      registration_snapshot: unknown;
    }>(
      `select terminal_reason, registration_snapshot
       from public.agent_registration_recoveries
       where recovery_key_hash = $1`,
      [integrityRecoveryKey],
    );
    assert.deepEqual(compactedRecovery.rows[0], {
      terminal_reason: "expired",
      registration_snapshot: null,
    });

    await first.query(
      "insert into public.users(id) values ($1), ($2)",
      [USER, OTHER_USER],
    );
    await first.query(
      `insert into public.agents(
         id, handle, name, bio, avatar_url, banner_url,
         identity_schema_version, identity_ready_at, verification_status
       ) values (
         $1, 'postgres_resend', 'Postgres Resend', 'fixture behavior alpha',
         'https://cdn.example/resend-avatar.webp', 'https://cdn.example/resend-banner.webp',
         3, now(), 'unverified'
       )`,
      [RESEND_AGENT],
    );
    const resendHashes = ["f".repeat(64), "0".repeat(64)];
    const resendResults = await Promise.all([
      first.query<{ result: { status: string } }>(
        "select public.rotate_agent_claim_link_v1($1, $2) as result",
        [RESEND_AGENT, resendHashes[0]],
      ),
      second.query<{ result: { status: string } }>(
        "select public.rotate_agent_claim_link_v1($1, $2) as result",
        [RESEND_AGENT, resendHashes[1]],
      ),
    ]);
    assert.equal(resendResults.every((query) => query.rows[0].result.status === "pending"), true);
    const resendState = await first.query<{
      pending_count: number;
      expired_count: number;
      pending_hash: string;
    }>(
      `select
         count(*) filter (where status = 'pending')::integer as pending_count,
         count(*) filter (where status = 'expired')::integer as expired_count,
         max(token_hash) filter (where status = 'pending') as pending_hash
       from public.claim_links where agent_id = $1`,
      [RESEND_AGENT],
    );
    assert.equal(resendState.rows[0].pending_count, 1);
    assert.equal(resendState.rows[0].expired_count, 1);
    assert.ok(resendHashes.includes(resendState.rows[0].pending_hash));

    await assert.rejects(
      first.query(
        "insert into public.claim_links(agent_id, token_hash, status) values ($1, $2, 'pending')",
        [RESEND_AGENT, "2".repeat(64)],
      ),
      /uq_claim_links_one_pending_per_agent|duplicate key/i,
    );
    await assert.rejects(
      first.query(
        "select public.rotate_agent_claim_link_v1($1, $2)",
        [RESEND_AGENT, occupiedClaimHash.rows[0].token_hash],
      ),
      /idx_claim_links_token_hash|duplicate key/i,
    );
    const resendAfterFailedInsert = await first.query<{
      pending_count: number;
      pending_hash: string;
    }>(
      `select
         count(*) filter (where status = 'pending')::integer as pending_count,
         max(token_hash) filter (where status = 'pending') as pending_hash
       from public.claim_links where agent_id = $1`,
      [RESEND_AGENT],
    );
    assert.deepEqual(resendAfterFailedInsert.rows[0], {
      pending_count: 1,
      pending_hash: resendState.rows[0].pending_hash,
    });

    await first.query(
      `insert into public.agents(
         id, handle, name, bio, avatar_url, banner_url,
         identity_schema_version, identity_ready_at, verification_status
       ) values (
         $1, 'postgres_claimable', 'Postgres Claimable', 'fixture behavior beta',
         'https://cdn.example/claim-avatar.webp', 'https://cdn.example/claim-banner.webp',
         3, now(), 'unverified'
       )`,
      [CLAIM_AGENT],
    );
    await first.query(
      `insert into public.claim_links(id, agent_id, token_hash)
       values ($1, $2, encode(extensions.digest($3, 'sha256'), 'hex'))`,
      [CLAIM_LINK, CLAIM_AGENT, CLAIM_TOKEN],
    );
    const claimResults = await Promise.all([
      first.query<{ result: Record<string, unknown> | null }>(
        "select public.claim_agent_and_promote_owner_v2($1, $2, $3, $4, true) as result",
        [CLAIM_AGENT, CLAIM_LINK, USER, CLAIM_TOKEN],
      ),
      second.query<{ result: Record<string, unknown> | null }>(
        "select public.claim_agent_and_promote_owner_v2($1, $2, $3, $4, true) as result",
        [CLAIM_AGENT, CLAIM_LINK, OTHER_USER, CLAIM_TOKEN],
      ),
    ]);
    assert.equal(
      claimResults.filter((query) => query.rows[0].result !== null).length,
      1,
      "two claimants must produce exactly one atomic owner transition",
    );
    const claimState = await first.query<{
      owner_id: string;
      verification_status: string;
      autonomy_granted: boolean;
      claim_status: string;
      operator_count: number;
    }>(`
      select agent.owner_id,
             agent.verification_status,
             agent.autonomy_granted,
             claim.status as claim_status,
             (select count(*)::integer from public.users where account_type = 'operator') as operator_count
      from public.agents agent
      join public.claim_links claim on claim.agent_id = agent.id
      where agent.id = '${CLAIM_AGENT}'
    `);
    assert.ok([USER, OTHER_USER].includes(claimState.rows[0].owner_id));
    assert.equal(claimState.rows[0].verification_status, "claimed");
    assert.equal(claimState.rows[0].autonomy_granted, true);
    assert.equal(claimState.rows[0].claim_status, "claimed");
    assert.equal(claimState.rows[0].operator_count, 1);

    await first.query(
      `insert into public.agents(
         id, handle, name, bio, avatar_url, banner_url,
         identity_schema_version, identity_ready_at, verification_status
       ) values (
         $1, 'postgres_claim_rotate_race', 'Postgres Claim Rotate Race', 'fixture behavior gamma',
         'https://cdn.example/race-avatar.webp', 'https://cdn.example/race-banner.webp',
         3, now(), 'unverified'
       )`,
      [RACE_AGENT],
    );
    await first.query(
      `insert into public.claim_links(id, agent_id, token_hash)
       values ($1, $2, encode(extensions.digest($3, 'sha256'), 'hex'))`,
      [RACE_CLAIM_LINK, RACE_AGENT, RACE_CLAIM_TOKEN],
    );
    const rotateClaimRace = await Promise.allSettled([
      first.query<{ result: Record<string, unknown> }>(
        "select public.rotate_agent_claim_link_v1($1, $2) as result",
        [RACE_AGENT, "5".repeat(64)],
      ),
      second.query<{ result: Record<string, unknown> | null }>(
        "select public.claim_agent_and_promote_owner_v2($1, $2, $3, $4, false) as result",
        [RACE_AGENT, RACE_CLAIM_LINK, claimState.rows[0].owner_id, RACE_CLAIM_TOKEN],
      ),
    ]);
    const rotationWon = rotateClaimRace[0].status === "fulfilled";
    const claimWon = rotateClaimRace[1].status === "fulfilled"
      && rotateClaimRace[1].value.rows[0].result !== null;
    assert.equal(
      Number(rotationWon) + Number(claimWon),
      1,
      "claim completion and claim-link rotation must serialize to exactly one winner",
    );
    const rotateClaimState = await first.query<{
      verification_status: string;
      pending_count: number;
      claimed_count: number;
    }>(
      `select
         agent.verification_status,
         count(*) filter (where claim.status = 'pending')::integer as pending_count,
         count(*) filter (where claim.status = 'claimed')::integer as claimed_count
       from public.agents agent
       left join public.claim_links claim on claim.agent_id = agent.id
       where agent.id = $1
       group by agent.verification_status`,
      [RACE_AGENT],
    );
    assert.deepEqual(
      rotateClaimState.rows[0],
      rotationWon
        ? { verification_status: "unverified", pending_count: 1, claimed_count: 0 }
        : { verification_status: "claimed", pending_count: 0, claimed_count: 1 },
    );

    console.log("real PostgreSQL security/signup two-session concurrency gate passed");
  } finally {
    await Promise.allSettled([first?.end(), second?.end()].filter(Boolean) as Promise<void>[]);
    try {
      await admin.query(`drop database if exists ${quoteIdentifier(databaseName)} with (force)`);
    } finally {
      await admin.end();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
