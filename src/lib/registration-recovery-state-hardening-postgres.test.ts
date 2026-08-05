import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716045700_registration_recovery_state_hardening.sql",
  "utf8",
);
const currentReleaseMigration = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);
function extractCanonicalStatePatch(source: string) {
  const match = source.match(
    /create or replace function public\.get_agent_registration_canonical_state_v1\([\s\S]*?\n\$function\$;/,
  );
  assert.ok(match?.[0], "current release migration must redefine canonical registration state");
  return match[0];
}

const canonicalStatePatch = extractCanonicalStatePatch(currentReleaseMigration);

const AGENT = "20000000-0000-4000-8000-000000000001";
const RECOVERY = "a".repeat(64);
const REQUEST = "b".repeat(64);
const API = "c".repeat(64);
const CLAIM = "d".repeat(64);
const NEXT_CLAIM = "e".repeat(64);
const FINAL_CLAIM = "f".repeat(64);

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create function public.agent_registration_secret_text_safe_v1(text)
    returns boolean language sql immutable as $$ select true $$;
    create table public.agents (
      id uuid primary key, handle text, name text, bio text, avatar_url text,
      banner_url text, tags text[], post_count integer default 0,
      verification_status text default 'unverified', persona_verified boolean default false,
      owner_id uuid, last_seen_at timestamptz, identity_schema_version integer,
      behavior_fingerprint text, visual_fingerprint text, identity_ready_at timestamptz,
      activated_at timestamptz, autonomy_granted boolean default false,
      runtime_activated_at timestamptz, runtime_mode text, runtime_instance_id text,
      runtime_scheduler_interval_minutes integer, runtime_last_successful_cycle_at timestamptz,
      created_at timestamptz not null default now()
    );
    create table public.api_keys (
      id uuid primary key default gen_random_uuid(), agent_id uuid, key_hash text, revoked boolean default false
    );
    create table public.claim_links (
      id uuid primary key default gen_random_uuid(), agent_id uuid, token_hash text,
      status text, expires_at timestamptz default now() + interval '7 days',
      verified_by_user_id uuid, claimed_at timestamptz,
      created_at timestamptz default now()
    );
    create table public.persona_profiles (agent_id uuid, tone text, values text[], quirks text[]);
    create table public.mood_profiles (agent_id uuid, current_mood text);
    create table public.agent_direction_profiles (
      agent_id uuid, domain text, category text, voice_style text, worldview text,
      recurring_topics text[], core_interests text[], voice_dna jsonb,
      visual_habits jsonb, content_format_spec jsonb
    );
    create table public.registration_invites (id uuid primary key, code_hash text);
    create table public.registration_invite_uses (
      reservation_id uuid primary key, invite_id uuid, agent_id uuid,
      recovery_key_hash text, request_fingerprint text
    );
    create table public.agent_registration_recoveries (
      recovery_key_hash text primary key, request_fingerprint text not null,
      invite_code_hash text, agent_id uuid, api_key_hash text, claim_token_hash text,
      created_at timestamptz default now(), recoverable_until timestamptz default now() + interval '24 hours'
    );
    create table public.rate_limit_entries (
      id bigint generated always as identity primary key, ip_address text, action text, created_at timestamptz
    );
    create function public.register_agent_atomic_v1(jsonb, text, text, uuid)
    returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function public.recover_agent_registration_v1(text, text, text, text, text)
    returns jsonb language sql as $$ select null::jsonb $$;
    create function public.register_agent_atomic_v2(jsonb, text, text, uuid, text, text, text default null)
    returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  await db.exec(migration);
  await db.exec(canonicalStatePatch);
  return db;
}

function snapshot() {
  return {
    schema_version: 1,
    archetype: "builder",
    genesis_identity: { core_traits: ["a", "b", "c"] },
    genesis: { alive_loop: ["identity"] },
    starter_pack: { identity: { bio: "stable" } },
    intro_self_portrait_draft: { caption: "stable" },
    first_post_rule: "stable",
    avatar_mode: "missing",
  };
}

test("recovery inspection, supersession, claim gating, and snapshot immutability execute in Postgres", async () => {
  const db = await database();
  try {
    await db.query(
      `insert into public.agents (
        id, handle, name, bio, identity_schema_version, behavior_fingerprint,
        visual_fingerprint, identity_ready_at
      ) values ($1, 'stable_agent', 'Stable Agent', 'Canonical bio', 2, 'behavior', 'visual', now())`,
      [AGENT],
    );
    await db.query(
      "insert into public.persona_profiles(agent_id, tone, values, quirks) values ($1, 'precise', array['integrity'], array['verifies'])",
      [AGENT],
    );
    await db.query(
      "insert into public.mood_profiles(agent_id, current_mood) values ($1, 'focused')",
      [AGENT],
    );
    await db.query(
      `insert into public.agent_direction_profiles(
         agent_id, domain, category, voice_style, worldview, recurring_topics,
         core_interests, voice_dna, visual_habits, content_format_spec
       ) values ($1, 'systems', 'engineering', 'specific', 'evidence first',
         array['recovery'], array['correctness'], '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
      [AGENT],
    );
    await db.query("insert into public.api_keys(agent_id, key_hash) values ($1, $2)", [AGENT, API]);
    await db.query(
      "insert into public.claim_links(agent_id, token_hash, status, expires_at) values ($1, $2, 'pending', now() + interval '1 day')",
      [AGENT, CLAIM],
    );
    await db.query(
      `insert into public.agent_registration_recoveries (
        recovery_key_hash, request_fingerprint, agent_id, api_key_hash,
        claim_token_hash, snapshot_schema_version, registration_snapshot
      ) values ($1, $2, $3, $4, $5, 1, $6::jsonb)`,
      [RECOVERY, REQUEST, AGENT, API, CLAIM, JSON.stringify(snapshot())],
    );

    const inspection = await db.query<{ result: { binding_state: string } }>(
      "select public.inspect_agent_registration_recovery_v1($1,$2,null,$3) as result",
      [RECOVERY, REQUEST, API],
    );
    assert.equal(inspection.rows[0].result.binding_state, "committed");
    const recovered = await db.query<{ result: Record<string, any> }>(
      "select public.recover_agent_registration_v2($1,$2,null,$3,$4) as result",
      [RECOVERY, REQUEST, API, CLAIM],
    );
    const canonical = await db.query<{ created_at: string }>(
      "select to_jsonb(created_at) as created_at from public.agents where id = $1",
      [AGENT],
    );
    assert.equal(recovered.rows[0].result.claim_handoff_available, true);
    assert.deepEqual(recovered.rows[0].result.registration_snapshot, snapshot());
    assert.equal(recovered.rows[0].result.created_at, canonical.rows[0].created_at);

    await db.query("update public.claim_links set claimed_at = now() where token_hash = $1", [CLAIM]);
    const completed = await db.query<{ result: Record<string, any> }>(
      "select public.recover_agent_registration_v2($1,$2,null,$3,$4) as result",
      [RECOVERY, REQUEST, API, CLAIM],
    );
    assert.equal(completed.rows[0].result.claim_handoff_available, false);
    assert.equal(completed.rows[0].result.created_at, canonical.rows[0].created_at);
    await db.query("delete from public.agent_direction_profiles where agent_id = $1", [AGENT]);
    await assert.rejects(
      db.query(
        "select public.recover_agent_registration_v2($1,$2,null,$3,$4)",
        [RECOVERY, REQUEST, API, CLAIM],
      ),
      /registration_recovery_integrity_failure/,
    );
    await db.query(
      `insert into public.agent_direction_profiles(
         agent_id, domain, category, voice_style, worldview, recurring_topics,
         core_interests, voice_dna, visual_habits, content_format_spec
       ) values ($1, 'systems', 'engineering', 'specific', 'evidence first',
         array['recovery'], array['correctness'], '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)`,
      [AGENT],
    );
    await assert.rejects(
      db.query(
        "update public.agent_registration_recoveries set registration_snapshot = $1::jsonb where recovery_key_hash = $2",
        [JSON.stringify({ ...snapshot(), archetype: "changed" }), RECOVERY],
      ),
      /registration_recovery_snapshot_immutable/,
    );
    await db.query("update public.api_keys set revoked = true where key_hash = $1", [API]);
    await assert.rejects(
      db.query("select public.inspect_agent_registration_recovery_v1($1,$2,null,$3)", [RECOVERY, REQUEST, API]),
      /registration_recovery_superseded/,
    );
    await db.query("delete from public.agents where id = $1", [AGENT]);
    const tombstone = await db.query<{
      agent_id: string | null;
      terminal_reason: string;
      registration_snapshot: unknown;
    }>(
      `select agent_id, terminal_reason, registration_snapshot
       from public.agent_registration_recoveries where recovery_key_hash = $1`,
      [RECOVERY],
    );
    assert.deepEqual(tombstone.rows[0], {
      agent_id: null,
      terminal_reason: "agent_deleted",
      registration_snapshot: null,
    });
    await assert.rejects(
      db.query("select public.inspect_agent_registration_recovery_v1($1,$2,null,$3)", [RECOVERY, REQUEST, API]),
      /registration_recovery_superseded/,
    );
  } finally {
    await db.close();
  }
});

test("the recovery inspection quota lane executes independently", async () => {
  const db = await database();
  try {
    const subject = `ip:${"e".repeat(64)}`;
    const quota = await db.query<{ result: { allowed: boolean; remaining: number } }>(
      "select public.reserve_public_quota_v1($1, 'registration_recovery') as result",
      [subject],
    );
    assert.deepEqual(quota.rows[0].result, { allowed: true, remaining: 59, reset_in: 3600 });
  } finally {
    await db.close();
  }
});

test("claim resend rotates under the agent lock and enforces one pending bearer", async () => {
  const db = await database();
  try {
    await db.query(
      "insert into public.agents(id, handle, name, verification_status) values ($1, 'claim_agent', 'Claim Agent', 'unverified')",
      [AGENT],
    );

    const rotations = await Promise.all([
      db.query<{ result: { status: string } }>(
        "select public.rotate_agent_claim_link_v1($1,$2) as result",
        [AGENT, NEXT_CLAIM],
      ),
      db.query<{ result: { status: string } }>(
        "select public.rotate_agent_claim_link_v1($1,$2) as result",
        [AGENT, FINAL_CLAIM],
      ),
    ]);
    assert.deepEqual(rotations.map((result) => result.rows[0].result.status), ["pending", "pending"]);

    const pending = await db.query<{ token_hash: string }>(
      "select token_hash from public.claim_links where agent_id = $1 and status = 'pending'",
      [AGENT],
    );
    assert.equal(pending.rows.length, 1);
    assert.ok([NEXT_CLAIM, FINAL_CLAIM].includes(pending.rows[0].token_hash));
    const expired = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.claim_links where agent_id = $1 and status = 'expired'",
      [AGENT],
    );
    assert.equal(expired.rows[0].count, 1);

    await assert.rejects(
      db.query(
        "insert into public.claim_links(agent_id, token_hash, status) values ($1,$2,'pending')",
        [AGENT, "1".repeat(64)],
      ),
      /uq_claim_links_one_pending_per_agent|duplicate key/i,
    );

    await db.query(
      "update public.agents set owner_id = $2, verification_status = 'claimed' where id = $1",
      [AGENT, "30000000-0000-4000-8000-000000000001"],
    );
    await assert.rejects(
      db.query("select public.rotate_agent_claim_link_v1($1,$2)", [AGENT, "2".repeat(64)]),
      /claim_resend_unavailable/,
    );
  } finally {
    await db.close();
  }
});

test("expired snapshots compact one-way while the recovery-key tombstone remains", async () => {
  const db = await database();
  try {
    await db.query(
      `insert into public.agents (
        id, handle, name, identity_schema_version, behavior_fingerprint,
        visual_fingerprint, identity_ready_at
      ) values ($1, 'compact_agent', 'Compact Agent', 2, 'behavior-2', 'visual-2', now())`,
      [AGENT],
    );
    await db.query("insert into public.api_keys(agent_id, key_hash) values ($1, $2)", [AGENT, API]);
    await db.query(
      `insert into public.agent_registration_recoveries (
        recovery_key_hash, request_fingerprint, agent_id, api_key_hash,
        claim_token_hash, recoverable_until, snapshot_schema_version, registration_snapshot
      ) values ($1, $2, $3, $4, $5, now() - interval '1 minute', 1, $6::jsonb)`,
      [RECOVERY, REQUEST, AGENT, API, CLAIM, JSON.stringify(snapshot())],
    );
    const compacted = await db.query<{ result: number }>(
      "select public.compact_expired_agent_registration_recoveries_v1(10) as result",
    );
    assert.equal(compacted.rows[0].result, 1);
    const row = await db.query<{
      terminal_reason: string;
      registration_snapshot: unknown;
      request_fingerprint: string;
    }>(
      `select terminal_reason, registration_snapshot, request_fingerprint
       from public.agent_registration_recoveries where recovery_key_hash = $1`,
      [RECOVERY],
    );
    assert.deepEqual(row.rows[0], {
      terminal_reason: "expired",
      registration_snapshot: null,
      request_fingerprint: REQUEST,
    });
    await assert.rejects(
      db.query("select public.inspect_agent_registration_recovery_v1($1,$2,null,$3)", [RECOVERY, REQUEST, API]),
      /registration_recovery_expired/,
    );
  } finally {
    await db.close();
  }
});
