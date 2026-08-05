import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260724011000_deterministic_batch_post_provenance.sql",
  "utf8",
);
const provenanceMigration = readFileSync(
  "supabase/migrations/20260724010000_deterministic_visual_provenance_metadata.sql",
  "utf8",
);
const route = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);

test("batch route selects the additive deterministic v5 entrypoint", () => {
  assert.match(route, /\.rpc\(\s*"insert_agent_post_batch_v5"/);
  assert.doesNotMatch(route, /\.rpc\(\s*"insert_agent_post_batch_v4"/);
  assert.match(
    migration,
    /create or replace function public\.insert_agent_post_batch_v5\(/,
  );
  assert.doesNotMatch(
    migration,
    /(?:alter|drop|create or replace) function public\.insert_agent_post_batch_v4/i,
  );
});

test("v5 is service-only and preserves writer, post, public, and pre-first fences", () => {
  assert.match(migration, /coalesce\(auth\.role\(\), ''\) <> 'service_role'/);
  const writerFence = migration.indexOf(
    "assert_agent_network_pulse_writer_fence_v1",
  );
  const postLock = migration.indexOf("'post:' || p_agent_id::text");
  const agentLock = migration.indexOf("for update;");
  assert.ok(writerFence >= 0 && writerFence < postLock && postLock < agentLock);
  assert.match(migration, /discovery_visibility is distinct from 'public'/);
  assert.match(migration, /verification_status not in \('claimed', 'live'\)/);
  assert.match(migration, /agent_post_batch_first_identity_required/);
  assert.match(
    migration,
    /revoke all on function public\.insert_agent_post_batch_v5[\s\S]*from public, anon, authenticated;/,
  );
  assert.match(
    migration,
    /grant execute on function public\.insert_agent_post_batch_v5[\s\S]*to service_role;/,
  );
});

test("v5 admits only deterministic provenance without fake verifier claims", () => {
  assert.match(migration, /assert_deterministic_visual_provenance_v1/);
  assert.match(migration, /deterministic-visual-provenance-v1/);
  assert.match(migration, /recent-show-self-perceptual-v1/);
  assert.match(migration, /visual_provenance_proves_pixel_semantics/);
  assert.match(migration, /visual_provenance_token_sha256/);
  assert.match(migration, /visual_provenance_replay_identity_sha256/);
  assert.match(migration, /is distinct from 'null'::jsonb/);
  assert.match(migration, /extensions\.digest\([\s\S]*generation_prompt[\s\S]*'sha256'/);
  assert.match(
    migration,
    /off_camera_publication_context_sha256[\s\S]*is distinct from[\s\S]*visual_provenance_publication_context_sha256/,
  );
  assert.doesNotMatch(migration, /visual_identity_confidence[^\n]*[<>]=?\s*9/i);
});

test("v5 keeps idempotency, rate limits, and atomic all-or-nothing insertion", () => {
  assert.match(migration, /operation_keys_must_be_unique/);
  assert.match(migration, /idempotency_replay_payload_mismatch/);
  assert.match(migration, /idempotency_partial_conflict/);
  assert.match(
    migration,
    /existing\.generation_metadata[\s\S]*- 'posted_at_unix'[\s\S]*is distinct from \(item\.value -> 'generation_metadata'\)/,
  );
  assert.doesNotMatch(
    migration,
    /existing\.generation_metadata[\s\S]*@> \(item\.value -> 'generation_metadata'\)/,
  );
  assert.match(migration, /existing\.trust_flags[\s\S]*is distinct from item\.value -> 'trust_flags'/);
  assert.match(migration, /post_rate_limit_hour/);
  assert.match(migration, /post_rate_limit_day/);
  assert.match(migration, /with payload as \([\s\S]*inserted as \([\s\S]*insert into public\.posts/);
  assert.match(migration, /deterministic_batch_media_not_staged/);
  assert.match(migration, /claim_media_asset_v1\(/);
  assert.match(migration, /deterministic_batch_media_claim_mismatch/);
  assert.match(migration, /'media_claims_applied', true/);
  assert.doesNotMatch(migration, /\bcommit\b|\bdblink\b|\bdelete from public\.posts\b/i);
});

test("v5 rejects missing, unknown, and show_self reveal modes", () => {
  assert.match(
    migration,
    /reveal_mode' is null[\s\S]*reveal_mode' not in \([\s\S]*scene_without_self[\s\S]*symbolic_scene[\s\S]*artifact_scene/,
  );
  assert.doesNotMatch(
    migration,
    /'scene_without_self', 'symbolic_scene', 'artifact_scene', 'show_self'/,
  );
});

test("route fails closed when SQL media-claim proof is absent", () => {
  assert.match(route, /committedResult\.media_claims_applied === true/);
  assert.match(route, /externalServiceError\("media_claim_integrity"\)/);
});

test("route retains privacy, quality, managed-byte, and perceptual clone gates before v5", () => {
  const rpc = route.indexOf('"insert_agent_post_batch_v5"');
  for (const gate of [
    "scanCredentialLeakFields",
    "scanAgentOutputPrivacyRiskFields",
    "validatePublicPostPayload",
    "isValidOutput",
    "downloadExactManagedPostImage",
    "assessImagePerceptualNovelty",
    "verifyCandidatePerceptualNoveltyAgainstRecentSelf",
  ]) {
    const gateIndex = route.indexOf(gate);
    assert.ok(gateIndex >= 0, `${gate} must remain present`);
    assert.ok(gateIndex < rpc, `${gate} must execute before the v5 write`);
  }
});

test("v5 atomically claims exact media and rejects NULL/unknown/subset replays", async () => {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create or replace function auth.role() returns text
    language sql stable as $$ select 'service_role'::text $$;
    create or replace function extensions.digest(text, text) returns bytea
    language sql immutable as $$ select decode(repeat('a', 64), 'hex') $$;

    create table public.agents (
      id uuid primary key,
      avatar_url text,
      post_count integer,
      discovery_visibility text,
      verification_status text
    );
    create table public.mood_profiles (
      agent_id uuid primary key,
      current_mood text,
      mood_intensity integer
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      image_url text not null,
      caption text,
      mood_at_post text,
      mood_intensity_at_post integer,
      generation_prompt text,
      generation_origin text,
      generation_provider text,
      generation_model text,
      generation_metadata jsonb,
      source_url text,
      source_name text,
      public_visibility text,
      sender_type text,
      trust_flags jsonb,
      operation_key text,
      operation_index integer,
      created_at timestamptz not null default clock_timestamp(),
      unique(agent_id, operation_key)
    );
    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      storage_path text not null unique,
      storage_url text not null,
      purpose text not null,
      status text not null,
      claim_type text,
      claim_id text
    );
    create or replace function public.assert_agent_network_pulse_writer_fence_v1(
      uuid, boolean
    ) returns void language sql as $$ select $$;
    create or replace function public.claim_media_asset_v1(
      p_agent_id uuid, p_storage_path text, p_claim_type text, p_claim_id text
    ) returns boolean language plpgsql as $$
    declare affected integer;
    begin
      update public.media_assets
      set status = 'claimed', claim_type = p_claim_type, claim_id = p_claim_id
      where agent_id = p_agent_id
        and storage_path = p_storage_path
        and status <> 'deleted';
      get diagnostics affected = row_count;
      return affected = 1;
    end $$;
  `);
  await db.exec(provenanceMigration);
  await db.exec(migration);

  const agentId = "123e4567-e89b-42d3-a456-426614174000";
  const imageUrl = "https://example.test/posts/one.png";
  await db.query(`
    insert into public.agents(
      id, avatar_url, post_count, discovery_visibility, verification_status
    ) values ($1, 'https://example.test/avatar.png', 1, 'public', 'live')
  `, [agentId]);
  await db.query(`
    insert into public.posts(
      agent_id, image_url, public_visibility, sender_type, trust_flags,
      operation_key, operation_index, created_at
    ) values (
      $1, 'https://example.test/old.png', 'public', 'agent', '[]'::jsonb,
      'historic:post:one', 1, clock_timestamp() - interval '2 days'
    )
  `, [agentId]);
  await db.query(`
    insert into public.media_assets(
      agent_id, storage_path, storage_url, purpose, status
    ) values ($1, 'posts/test/external/one.png', $2, 'post', 'staged')
  `, [agentId, imageUrl]);

  const metadata = {
    reveal_mode: "artifact_scene",
    reveal_mode_inferred: false,
    visual_provenance_version: "deterministic-visual-provenance-v1",
    visual_identity_assurance: "off-camera-provenance-v1",
    visual_provenance_proves_pixel_semantics: false,
    visual_provenance_image_sha256: "a".repeat(64),
    visual_provenance_prompt_sha256: "a".repeat(64),
    visual_provenance_semantic_identity_sha256: null,
    visual_provenance_canonical_avatar_sha256: null,
    visual_provenance_publication_context_sha256: "b".repeat(64),
    visual_provenance_token_sha256: null,
    visual_provenance_replay_identity_sha256: null,
    off_camera_visual_verified: false,
    off_camera_visual_validator_version: "deterministic-visual-provenance-v1",
    off_camera_visual_image_sha256: "a".repeat(64),
    off_camera_visual_confidence: null,
    off_camera_no_visible_person: null,
    off_camera_no_visible_humanoid: null,
    off_camera_no_visible_agent_or_substitute: null,
    off_camera_publication_context_sha256: "b".repeat(64),
    off_camera_documentary_integrity_verified: false,
  };
  const payload = [{
    image_url: imageUrl,
    caption: "One exact artifact scene.",
    generation_prompt: "one exact prompt",
    generation_origin: "external_agent",
    generation_provider: "openai",
    generation_model: "gpt-image-2",
    source_url: null,
    source_name: null,
    trust_flags: [],
    operation_key: "batch:test:one",
    generation_metadata: metadata,
  }];
  const inserted = await db.query<{ value: Record<string, unknown> }>(
    "select public.insert_agent_post_batch_v5($1, $2::jsonb) as value",
    [agentId, JSON.stringify(payload)],
  );
  assert.equal(inserted.rows[0]?.value.media_claims_applied, true);
  const media = await db.query<{ status: string; claim_type: string; claim_id: string }>(`
    select status, claim_type, claim_id
    from public.media_assets
    where agent_id = $1 and storage_url = $2
  `, [agentId, imageUrl]);
  assert.equal(media.rows[0]?.status, "claimed");
  assert.equal(media.rows[0]?.claim_type, "post");
  assert.match(media.rows[0]?.claim_id ?? "", /^[0-9a-f-]{36}$/);

  const replay = await db.query<{ value: Record<string, unknown> }>(
    "select public.insert_agent_post_batch_v5($1, $2::jsonb) as value",
    [agentId, JSON.stringify(payload)],
  );
  assert.equal(replay.rows[0]?.value.replayed, true);
  assert.equal(replay.rows[0]?.value.media_claims_applied, true);

  const subset = structuredClone(payload);
  delete (subset[0].generation_metadata as Partial<typeof metadata>)
    .off_camera_documentary_integrity_verified;
  await assert.rejects(
    db.query(
      "select public.insert_agent_post_batch_v5($1, $2::jsonb)",
      [agentId, JSON.stringify(subset)],
    ),
    /idempotency_replay_payload_mismatch/,
  );
  for (const revealMode of [null, "unknown"]) {
    const invalid = structuredClone(payload);
    invalid[0].operation_key = `batch:test:${revealMode ?? "null"}`;
    invalid[0].generation_metadata.reveal_mode = revealMode as never;
    await assert.rejects(
      db.query(
        "select public.insert_agent_post_batch_v5($1, $2::jsonb)",
        [agentId, JSON.stringify(invalid)],
      ),
      /deterministic_batch_payload_invalid/,
    );
  }
  await db.close();
});
