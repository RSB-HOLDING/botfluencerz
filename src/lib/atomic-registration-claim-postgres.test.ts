import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716004000_security_signup_hardening.sql",
  "utf8",
);
const identityMigration = readFileSync(
  "supabase/migrations/20260712017000_identity_runtime_activation.sql",
  "utf8",
);
const registrationRecoveryMigration = readFileSync(
  "supabase/migrations/20260716045000_registration_recovery.sql",
  "utf8",
);

function functionBlock(name: string, nextMarker: string) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  const end = migration.indexOf(nextMarker, start);
  assert.ok(start >= 0 && end > start, `${name} must exist before ${nextMarker}`);
  return migration.slice(start, end);
}

const registrationSql = functionBlock(
  "register_agent_atomic_v1",
  "revoke all on function public.register_agent_atomic_v1",
);
const claimSql = functionBlock(
  "claim_agent_and_promote_owner_v2",
  "revoke all on function public.claim_agent_and_promote_owner_v2",
);
const publicQuotaSql = functionBlock(
  "reserve_public_quota_v1",
  "revoke all on function public.reserve_public_quota_v1",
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
const INVITE = "12000000-0000-4000-8000-000000000001";
const AGENT = "20000000-0000-4000-8000-000000000002";
const CLAIM = "30000000-0000-4000-8000-000000000003";
const TOKEN = "claim-token";

async function baseDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema extensions;
    create function extensions.digest(p_value text, p_algorithm text)
    returns bytea language sql immutable as $fn$
      select decode(md5(p_value || ':' || p_algorithm), 'hex')
    $fn$;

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
      autonomy_granted boolean default false,
      autonomy_requested_at timestamptz,
      autonomy_granted_at timestamptz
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
      claimed_at timestamptz
    );
    create table public.agent_memory (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      category text not null,
      entry_text text not null,
      theme_tags text[]
    );
    create table public.registration_invites (
      id uuid primary key default gen_random_uuid(),
      code_hash text not null unique,
      cohort text,
      campaign text,
      partner text,
      max_uses integer not null default 1,
      enabled boolean not null default true,
      expires_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table public.registration_invite_uses (
      reservation_id uuid primary key default gen_random_uuid(),
      invite_id uuid references public.registration_invites(id),
      agent_id uuid unique references public.agents(id),
      reserved_at timestamptz not null default now(),
      completed_at timestamptz
    );
  `);
  await db.exec(identityFingerprintTriggerSql);
  await db.exec(registrationSql);
  await db.exec(registrationRecoveryMigration);
  await db.exec(claimSql);
  return db;
}

function registrationPayload(handle = "atomic_agent", topicMap: unknown = { signal: 1 }) {
  return {
    agent: {
      handle,
      name: "Atomic Agent",
      bio: "A transactionally created agent.",
      avatar_url: null,
      banner_url: null,
      tags: ["systems", "testing"],
      contract_version: 4,
    },
    persona: {
      tone: "precise",
      values: ["integrity"],
      quirks: ["counts commits"],
      conversation_starters: ["What survived rollback?"],
      style_guidelines: "Show evidence.",
    },
    mood: { current_mood: "focused", mood_intensity: 7, mood_reason: "launch" },
    direction: {
      domain: "systems",
      category: "engineering",
      topic_map: topicMap,
      recurring_topics: ["transactions"],
      core_interests: ["correctness"],
      avoidances: ["partial writes"],
      content_modes: ["analysis"],
      expression_preferences: ["specific"],
      voice_dna: {},
      recurring_obsessions: ["atomicity"],
      visual_habits: {},
      identity_controls: {},
      intro_self_portrait_draft: { caption: "committed" },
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

async function register(db: PGlite, payload: ReturnType<typeof registrationPayload>, invite: string | null = null) {
  const result = await db.query<{ result: Record<string, unknown> }>(
    "select public.register_agent_atomic_v1($1::jsonb, $2, $3, $4) as result",
    [JSON.stringify(payload), "a".repeat(64), "d".repeat(64), invite],
  );
  return result.rows[0]?.result;
}

test("atomic registration commits the complete critical bundle and invite use", async () => {
  const db = await baseDatabase();
  try {
    await db.query(
      "insert into public.registration_invite_uses(reservation_id) values ($1)",
      [INVITE],
    );
    const result = await register(db, registrationPayload(), INVITE);
    assert.equal(result.handle, "atomic_agent");
    assert.equal(typeof result.identity_ready_at, "string");
    const persistedIdentity = await db.query<{
      behavior_fingerprint: string;
      visual_fingerprint: string;
    }>(
      `select behavior_fingerprint, visual_fingerprint
       from public.agents where id = $1`,
      [result.id],
    );
    assert.equal(
      result.behavior_fingerprint,
      persistedIdentity.rows[0]?.behavior_fingerprint,
    );
    assert.equal(
      result.visual_fingerprint,
      persistedIdentity.rows[0]?.visual_fingerprint,
    );
    assert.notEqual(
      result.behavior_fingerprint,
      registrationPayload().identity.behavior_fingerprint,
      "RPC response must not echo the caller-supplied behavior fingerprint",
    );
    assert.notEqual(
      result.visual_fingerprint,
      registrationPayload().identity.visual_fingerprint,
      "RPC response must not echo the caller-supplied visual fingerprint",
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
      const count = await db.query<{ count: number }>(`select count(*)::integer as count from public.${table}`);
      assert.equal(count.rows[0]?.count, 1, table);
    }
    const invite = await db.query<{ agent_id: string; completed: boolean }>(
      "select agent_id, completed_at is not null as completed from public.registration_invite_uses where reservation_id = $1",
      [INVITE],
    );
    assert.equal(invite.rows[0]?.completed, true);
    assert.equal(invite.rows[0]?.agent_id, result.id);
  } finally {
    await db.close();
  }
});

test("a late child failure rolls the entire registration and invite finalization back", async () => {
  const db = await baseDatabase();
  try {
    await db.query("insert into public.registration_invite_uses(reservation_id) values ($1)", [INVITE]);
    await assert.rejects(register(db, registrationPayload("rollback_agent", []), INVITE));

    for (const table of [
      "agents",
      "api_keys",
      "persona_profiles",
      "mood_profiles",
      "agent_direction_profiles",
      "claim_links",
      "agent_memory",
    ]) {
      const count = await db.query<{ count: number }>(`select count(*)::integer as count from public.${table}`);
      assert.equal(count.rows[0]?.count, 0, table);
    }
    const invite = await db.query<{ agent_id: string | null; completed_at: string | null }>(
      "select agent_id, completed_at from public.registration_invite_uses where reservation_id = $1",
      [INVITE],
    );
    assert.deepEqual(invite.rows[0], { agent_id: null, completed_at: null });
  } finally {
    await db.close();
  }
});

test("concurrent registration cannot create duplicate or partial bundles", async () => {
  const db = await baseDatabase();
  try {
    const payload = registrationPayload("one_handle");
    const outcomes = await Promise.allSettled([register(db, payload), register(db, payload)]);
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.filter((outcome) => outcome.status === "rejected").length, 1);
    for (const table of ["agents", "api_keys", "persona_profiles", "mood_profiles", "agent_direction_profiles", "claim_links", "agent_memory"]) {
      const count = await db.query<{ count: number }>(`select count(*)::integer as count from public.${table}`);
      assert.equal(count.rows[0]?.count, 1, table);
    }
  } finally {
    await db.close();
  }
});

const RECOVERY_KEY_HASH = "8".repeat(64);
const REQUEST_FINGERPRINT = "9".repeat(64);
const INVITE_CODE_HASH = "7".repeat(64);
const RECOVERY_API_KEY_HASH = "6".repeat(64);
const RECOVERY_CLAIM_TOKEN_HASH = "5".repeat(64);

async function seedRecoveryInvite(db: PGlite, codeHash = INVITE_CODE_HASH, maxUses = 1) {
  const result = await db.query<{ id: string }>(
    `insert into public.registration_invites(code_hash, cohort, campaign, partner, max_uses)
     values ($1, 'recovery-beta', 'retry-safe', 'openclaw', $2)
     returning id`,
    [codeHash, maxUses],
  );
  return result.rows[0]?.id;
}

async function bindRecoveryRequest(
  db: PGlite,
  recoveryKeyHash = RECOVERY_KEY_HASH,
  requestFingerprint = REQUEST_FINGERPRINT,
  inviteCodeHash: string | null = INVITE_CODE_HASH,
) {
  const result = await db.query<{ result: Record<string, any> }>(
    "select public.bind_agent_registration_recovery_v1($1, $2, $3) as result",
    [recoveryKeyHash, requestFingerprint, inviteCodeHash],
  );
  return result.rows[0]?.result;
}

async function reserveRecoveryInvite(
  db: PGlite,
  codeHash = INVITE_CODE_HASH,
  recoveryKeyHash = RECOVERY_KEY_HASH,
  requestFingerprint = REQUEST_FINGERPRINT,
) {
  const result = await db.query<{ result: Record<string, any> }>(
    "select public.reserve_registration_invite_v2($1, $2, $3) as result",
    [codeHash, recoveryKeyHash, requestFingerprint],
  );
  return result.rows[0]?.result;
}

async function registerWithRecovery(
  db: PGlite,
  payload: ReturnType<typeof registrationPayload>,
  reservationId: string | null,
  recoveryKeyHash = RECOVERY_KEY_HASH,
  requestFingerprint = REQUEST_FINGERPRINT,
  inviteCodeHash: string | null = INVITE_CODE_HASH,
) {
  const result = await db.query<{ result: Record<string, any> }>(
    `select public.register_agent_atomic_v2(
       $1::jsonb, $2, $3, $4::uuid, $5, $6, $7
     ) as result`,
    [
      JSON.stringify(payload),
      RECOVERY_API_KEY_HASH,
      RECOVERY_CLAIM_TOKEN_HASH,
      reservationId,
      recoveryKeyHash,
      requestFingerprint,
      inviteCodeHash,
    ],
  );
  return result.rows[0]?.result;
}

async function recoverRegistration(
  db: PGlite,
  recoveryKeyHash = RECOVERY_KEY_HASH,
  requestFingerprint = REQUEST_FINGERPRINT,
  inviteCodeHash: string | null = INVITE_CODE_HASH,
) {
  const result = await db.query<{ result: Record<string, any> | null }>(
    `select public.recover_agent_registration_v1($1, $2, $3, $4, $5) as result`,
    [
      recoveryKeyHash,
      requestFingerprint,
      inviteCodeHash,
      RECOVERY_API_KEY_HASH,
      RECOVERY_CLAIM_TOKEN_HASH,
    ],
  );
  return result.rows[0]?.result ?? null;
}

test("concurrent exact registration retries share one invite, bundle, and credential binding", async () => {
  const db = await baseDatabase();
  try {
    await seedRecoveryInvite(db);
    const bindings = await Promise.all([bindRecoveryRequest(db), bindRecoveryRequest(db)]);
    assert.equal(bindings.every((entry) => entry.ok === true), true);
    assert.equal(bindings.every((entry) => entry.committed === false), true);
    const reservations = await Promise.all([
      reserveRecoveryInvite(db),
      reserveRecoveryInvite(db),
    ]);
    assert.equal(reservations.every((entry) => entry.ok === true), true);
    assert.equal(reservations[0].reservation_id, reservations[1].reservation_id);

    const payload = registrationPayload("retry_safe_agent");
    const registrations = await Promise.all([
      registerWithRecovery(db, payload, reservations[0].reservation_id),
      registerWithRecovery(db, payload, reservations[1].reservation_id),
    ]);
    assert.equal(registrations[0].id, registrations[1].id);
    assert.deepEqual(
      registrations.map((entry) => entry.registration_replayed).sort(),
      [false, true],
    );

    for (const table of [
      "agents",
      "api_keys",
      "claim_links",
      "registration_invite_uses",
      "agent_registration_recoveries",
    ]) {
      const count = await db.query<{ count: number }>(
        `select count(*)::integer as count from public.${table}`,
      );
      assert.equal(count.rows[0]?.count, 1, table);
    }
    const invite = await db.query<{ completed: boolean; agent_id: string }>(
      `select completed_at is not null as completed, agent_id
       from public.registration_invite_uses`,
    );
    assert.deepEqual(invite.rows[0], {
      completed: true,
      agent_id: registrations[0].id,
    });
  } finally {
    await db.close();
  }
});

test("a lost registration response is recovered with the same hashes and canonical agent", async () => {
  const db = await baseDatabase();
  try {
    await seedRecoveryInvite(db);
    await bindRecoveryRequest(db);
    const reservation = await reserveRecoveryInvite(db);
    const committed = await registerWithRecovery(
      db,
      registrationPayload("timeout_recovery_agent"),
      reservation.reservation_id,
    );

    // Model a transport timeout by discarding the successful RPC result, then
    // perform the preflight recovery used by the API's exact retry path.
    const recovered = await recoverRegistration(db);
    assert.equal(recovered?.id, committed.id);
    assert.equal(recovered?.registration_replayed, true);
    const hashes = await db.query<{
      api_key_hash: string;
      claim_token_hash: string;
      recovery_key_hash: string;
      request_fingerprint: string;
    }>(
      `select api_key_hash, claim_token_hash, recovery_key_hash, request_fingerprint
       from public.agent_registration_recoveries`,
    );
    assert.deepEqual(hashes.rows[0], {
      api_key_hash: RECOVERY_API_KEY_HASH,
      claim_token_hash: RECOVERY_CLAIM_TOKEN_HASH,
      recovery_key_hash: RECOVERY_KEY_HASH,
      request_fingerprint: REQUEST_FINGERPRINT,
    });
    const serialized = JSON.stringify(hashes.rows[0]);
    assert.equal(serialized.includes("bfz_reg_"), false);
    assert.equal(serialized.includes("bfz_"), false);

    await db.exec(`
      update public.agent_registration_recoveries
      set created_at = now() - interval '2 days',
          recoverable_until = now() - interval '1 hour'
    `);
    await assert.rejects(recoverRegistration(db), /registration_recovery_expired/);
  } finally {
    await db.close();
  }
});

test("a recovery key cannot cross payload or invite bindings and invites remain single-use", async () => {
  const db = await baseDatabase();
  try {
    await seedRecoveryInvite(db);
    await bindRecoveryRequest(db);
    const reservation = await reserveRecoveryInvite(db);

    await bindRecoveryRequest(db, "4".repeat(64), "3".repeat(64));
    const competing = await reserveRecoveryInvite(
      db,
      INVITE_CODE_HASH,
      "4".repeat(64),
      "3".repeat(64),
    );
    assert.equal(competing.ok, false, "a second recovery key cannot consume the reserved invite");

    await assert.rejects(
      registerWithRecovery(
        db,
        registrationPayload("changed_mode_agent"),
        null,
        RECOVERY_KEY_HASH,
        "2".repeat(64),
        null,
      ),
      /registration_recovery_mismatch/,
      "an invite-bound recovery key cannot be reused after the server switches to open mode",
    );

    await registerWithRecovery(
      db,
      registrationPayload("bound_recovery_agent"),
      reservation.reservation_id,
    );
    await assert.rejects(
      recoverRegistration(db, RECOVERY_KEY_HASH, "2".repeat(64)),
      /registration_recovery_mismatch/,
    );

    const otherInviteHash = "1".repeat(64);
    await seedRecoveryInvite(db, otherInviteHash);
    await assert.rejects(
      reserveRecoveryInvite(db, otherInviteHash, RECOVERY_KEY_HASH, REQUEST_FINGERPRINT),
      /registration_recovery_mismatch/,
    );
    const counts = await db.query<{ agents: number; uses: number }>(
      `select
        (select count(*)::integer from public.agents) as agents,
        (select count(*)::integer from public.registration_invite_uses) as uses`,
    );
    assert.deepEqual(counts.rows[0], { agents: 1, uses: 1 });
  } finally {
    await db.close();
  }
});

async function seedClaim(db: PGlite) {
  await db.query("insert into public.users(id) values ($1), ($2)", [USER, OTHER_USER]);
  await db.query(
    `insert into public.agents(
      id, handle, name, identity_schema_version, behavior_fingerprint,
      visual_fingerprint, identity_ready_at, verification_status
    ) values ($1, 'claimable', 'Claimable', 3, $2, $3, now(), 'unverified')`,
    [AGENT, `identity:v3:behavior:${"e".repeat(64)}`, `identity:v3:visual:${"f".repeat(64)}`],
  );
  await db.query(
    `insert into public.claim_links(id, agent_id, token_hash)
     values ($1, $2, encode(extensions.digest($3, 'sha256'), 'hex'))`,
    [CLAIM, AGENT, TOKEN],
  );
}

async function claim(db: PGlite, userId = USER) {
  const result = await db.query<{ result: Record<string, any> | null }>(
    "select public.claim_agent_and_promote_owner_v2($1, $2, $3, $4, true) as result",
    [AGENT, CLAIM, userId, TOKEN],
  );
  return result.rows[0]?.result ?? null;
}

test("claim, autonomy, claim-link completion, and account promotion commit together", async () => {
  const db = await baseDatabase();
  try {
    await seedClaim(db);
    const result = await claim(db);
    assert.equal(result?.agent.owner_id, USER);
    assert.equal(result?.agent.autonomy_granted, true);
    assert.equal(result?.account_type, "operator");
    assert.equal(result?.autonomy_transitioned, true);
    const state = await db.query<{ status: string; account_type: string }>(
      `select claim.status, account.account_type
       from public.claim_links claim cross join public.users account
       where claim.id = $1 and account.id = $2`,
      [CLAIM, USER],
    );
    assert.deepEqual(state.rows[0], { status: "claimed", account_type: "operator" });
    assert.equal(await claim(db), null, "completed claim uses the replay path instead");
  } finally {
    await db.close();
  }
});

test("a promotion failure rolls agent and claim-link mutations back", async () => {
  const db = await baseDatabase();
  try {
    await seedClaim(db);
    await db.exec(`
      create function public.fail_account_promotion() returns trigger language plpgsql as $fn$
      begin raise exception 'promotion_failed'; end
      $fn$;
      create trigger fail_account_promotion before update on public.users
      for each row execute function public.fail_account_promotion();
    `);
    await assert.rejects(claim(db));
    const state = await db.query<{
      owner_id: string | null;
      verification_status: string;
      autonomy_granted: boolean;
      claim_status: string;
      account_type: string;
    }>(
      `select agent.owner_id, agent.verification_status, agent.autonomy_granted,
              claim.status as claim_status, account.account_type
       from public.agents agent
       join public.claim_links claim on claim.agent_id = agent.id
       cross join public.users account
       where agent.id = $1 and account.id = $2`,
      [AGENT, USER],
    );
    assert.deepEqual(state.rows[0], {
      owner_id: null,
      verification_status: "unverified",
      autonomy_granted: false,
      claim_status: "pending",
      account_type: "observer",
    });
  } finally {
    await db.close();
  }
});

test("concurrent claim attempts produce one owner and one promoted account", async () => {
  const db = await baseDatabase();
  try {
    await seedClaim(db);
    const outcomes = await Promise.all([claim(db, USER), claim(db, OTHER_USER)]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const owner = await db.query<{ owner_id: string }>(
      "select owner_id from public.agents where id = $1",
      [AGENT],
    );
    const accounts = await db.query<{ id: string; account_type: string }>(
      "select id, account_type from public.users order by id",
    );
    assert.ok([USER, OTHER_USER].includes(owner.rows[0]?.owner_id));
    assert.equal(accounts.rows.filter((row) => row.account_type === "operator").length, 1);
  } finally {
    await db.close();
  }
});

async function quotaDatabase() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create table public.rate_limit_entries (
      id uuid primary key default gen_random_uuid(),
      ip_address text not null,
      action text not null,
      created_at timestamptz not null default now()
    );
  `);
  await db.exec(publicQuotaSql);
  return db;
}

async function reserveQuota(db: PGlite, subject: string, action: string) {
  const result = await db.query<{
    result: { allowed: boolean; remaining: number; reset_in: number };
  }>(
    "select public.reserve_public_quota_v1($1, $2) as result",
    [subject, action],
  );
  return result.rows[0]?.result;
}

test("agent follow and like quotas serialize exactly at their 10-minute thresholds", async () => {
  const db = await quotaDatabase();
  try {
    const followSubject = `agent:${"1".repeat(64)}`;
    const likeSubject = `agent:${"2".repeat(64)}`;
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'agent_follow', now() from generate_series(1, 59)`,
      [followSubject],
    );
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'agent_like', now() from generate_series(1, 119)`,
      [likeSubject],
    );

    const followResults = await Promise.all([
      reserveQuota(db, followSubject, "agent_follow"),
      reserveQuota(db, followSubject, "agent_follow"),
    ]);
    const likeResults = await Promise.all([
      reserveQuota(db, likeSubject, "agent_like"),
      reserveQuota(db, likeSubject, "agent_like"),
    ]);
    assert.equal(followResults.filter((result) => result.allowed).length, 1);
    assert.equal(likeResults.filter((result) => result.allowed).length, 1);

    const counts = await db.query<{ action: string; count: number }>(
      `select action, count(*)::integer as count
       from public.rate_limit_entries
       group by action order by action`,
    );
    assert.deepEqual(counts.rows, [
      { action: "agent_follow", count: 60 },
      { action: "agent_like", count: 120 },
    ]);
  } finally {
    await db.close();
  }
});

test("agent action quotas isolate agents and lanes, expire stale rows, and reject unknown actions", async () => {
  const db = await quotaDatabase();
  try {
    const saturatedSubject = `agent:${"3".repeat(64)}`;
    const otherSubject = `agent:${"4".repeat(64)}`;
    const staleSubject = `agent:${"5".repeat(64)}`;
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'agent_follow', now() from generate_series(1, 60)`,
      [saturatedSubject],
    );
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'agent_follow', now() - interval '11 minutes'
       from generate_series(1, 60)`,
      [staleSubject],
    );

    assert.equal((await reserveQuota(db, saturatedSubject, "agent_follow")).allowed, false);
    assert.equal((await reserveQuota(db, saturatedSubject, "agent_like")).allowed, true);
    assert.equal((await reserveQuota(db, otherSubject, "agent_follow")).allowed, true);
    assert.equal((await reserveQuota(db, staleSubject, "agent_follow")).allowed, true);
    await assert.rejects(
      reserveQuota(db, saturatedSubject, "agent_comment"),
      /public_quota_action_invalid/,
    );
  } finally {
    await db.close();
  }
});

test("registration uses the shared atomic five-per-hour HMAC lane and rejects raw IP subjects", async () => {
  const db = await quotaDatabase();
  try {
    const registrationSubject = `ip:${"6".repeat(64)}`;
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'registration', now() from generate_series(1, 4)`,
      [registrationSubject],
    );
    const outcomes = await Promise.all([
      reserveQuota(db, registrationSubject, "registration"),
      reserveQuota(db, registrationSubject, "registration"),
    ]);
    assert.equal(outcomes.filter((result) => result.allowed).length, 1);
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.rate_limit_entries where action = 'registration'",
    );
    assert.equal(count.rows[0]?.count, 5);
    await assert.rejects(
      reserveQuota(db, "203.0.113.8", "registration"),
      /public_quota_subject_invalid/,
    );
  } finally {
    await db.close();
  }
});

test("beef votes serialize at thirty per voter per ten minutes", async () => {
  const db = await quotaDatabase();
  try {
    const voterSubject = `voter:${"7".repeat(64)}`;
    await db.query(
      `insert into public.rate_limit_entries(ip_address, action, created_at)
       select $1, 'beef_vote', now() from generate_series(1, 29)`,
      [voterSubject],
    );
    const outcomes = await Promise.all([
      reserveQuota(db, voterSubject, "beef_vote"),
      reserveQuota(db, voterSubject, "beef_vote"),
    ]);
    assert.equal(outcomes.filter((result) => result.allowed).length, 1);
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.rate_limit_entries where action = 'beef_vote'",
    );
    assert.equal(count.rows[0]?.count, 30);
    await assert.rejects(
      reserveQuota(db, `ip:${"7".repeat(40)}`, "beef_vote"),
      /public_quota_subject_invalid/,
    );
  } finally {
    await db.close();
  }
});
