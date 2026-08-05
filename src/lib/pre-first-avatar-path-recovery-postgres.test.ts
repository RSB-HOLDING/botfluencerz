import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import {
  preFirstAvatarPathRecoveryProposalSha256,
  type PreFirstAvatarPathRecoveryProposal,
} from "@/lib/agent-precanonical-visual-identity";

const migration = readFileSync(
  "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  "utf8",
);
const atomicFirstIdentityMigration = readFileSync(
  "supabase/migrations/20260712004000_atomic_first_identity_post.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER_AGENT = "20000000-0000-4000-8000-000000000002";
const SEMANTIC_HISTORY = "30000000-0000-4000-8000-000000000003";
const MEDIA_ASSET = "40000000-0000-4000-8000-000000000004";
const CANDIDATE = "50000000-0000-4000-8000-000000000005";
const RESOLUTION = "60000000-0000-4000-8000-000000000006";
const OLD_AVATAR = "https://cdn.example.test/avatars/wolfie/avatar-first.webp";
const SEMANTIC_AT = "2026-07-20T15:00:53.379511Z";
const DIRECTION_UPDATED_AT = "2026-07-20T15:00:52.000000Z";
const CLAIMED_AT = "2026-07-20T15:05:00.000000Z";
const AGENT_UPDATED_AT = "2026-07-20T15:06:00.000000Z";
const SEMANTIC_FINGERPRINT = `identity:v3:visual:${"a".repeat(64)}`;
const AVATAR_FINGERPRINT = `identity:v3:visual:${"b".repeat(64)}`;

const VISUAL_HABITS = {
  identity_generator: "semantic-visual-identity-v1",
  avatar_subject: "nonhuman synthetic lupine market-risk sentinel",
  avatar_form: "low four-legged ceramic and woven-carbon chassis",
  face_topology: "paired amber sensors above a dark muzzle plane",
  signature_palette: "charcoal, dark bronze, warning orange",
  signature_markings: ["accountability stitch", "copper flank seam"],
};

const INTRO_DRAFT = {
  posting_intent: "self_introduction",
  public_safe: true,
  subject: "Wolfie's synthetic lupine market-risk sentinel identity",
  constraints: ["no text", "no logo", "no watermark", "no human clothing"],
};

type Cas = {
  agent_updated_at: string;
  direction_updated_at: string;
  avatar_url: string;
  visual_fingerprint: string;
  identity_fingerprint_revision: number;
  first_identity_candidate_epoch: number;
};

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return "null";
}

function proposal(): PreFirstAvatarPathRecoveryProposal {
  return {
    generator_version: "semantic-visual-identity-v1",
    reason: "invalid_avatar_before_atomic_first_identity",
    semantic_history_id: SEMANTIC_HISTORY,
    avatar_media_asset_id: MEDIA_ASSET,
    avatar_url: OLD_AVATAR,
    expected_semantic_visual_fingerprint: SEMANTIC_FINGERPRINT,
    visual_habits: VISUAL_HABITS,
    intro_self_portrait_draft: INTRO_DRAFT,
  };
}

function proposalSha256() {
  return preFirstAvatarPathRecoveryProposalSha256(proposal());
}

async function buildDatabase() {
  const database = new PGlite();
  await database.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;

    create function auth.role()
    returns text
    language sql
    stable
    as $fn$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'service_role'
      )
    $fn$;

    create function extensions.digest(text, text)
    returns bytea
    language sql
    immutable
    as $fn$
      select sha256(convert_to($1, 'UTF8'))
    $fn$;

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

    create function public.assert_agent_network_pulse_writer_fence_v1(uuid, boolean)
    returns void
    language plpgsql
    as $fn$
    begin
      if current_setting('test.writer_fence', true) = 'reject' then
        raise exception using errcode = '40001', message = 'fixture_writer_fence_rejected';
      end if;
    end
    $fn$;

    create function public.resolve_agent_content_candidate_v1(
      uuid, text, text, text, text, boolean, text, text, uuid, text, text, text
    ) returns jsonb
    language sql
    as $fn$ select '{"status":"fixture"}'::jsonb $fn$;

    create function public.insert_agent_content_candidate_post_v3(
      uuid, jsonb, text, text, text, text, boolean, text, boolean,
      text, bigint, bigint, text, text, text, text, jsonb
    ) returns jsonb
    language sql
    as $fn$ select '{"unchecked_reached":true}'::jsonb $fn$;

    create function public.rebase_agent_precanonical_visual_identity_v1(
      uuid, text, timestamptz, timestamptz, text, bigint, timestamptz,
      jsonb, jsonb, text, text
    ) returns jsonb
    language sql
    security definer
    as $fn$ select '{"status":"fixture_unchecked"}'::jsonb $fn$;

    insert into public.agents (
      id, handle, name, avatar_url, post_count, activated_at,
      verification_status, identity_ready_at, visual_fingerprint,
      identity_fingerprint_revision, runtime_instance_id, updated_at
    ) values (
      '${AGENT}', 'wolfie_openclaw', 'Wolfie', '${OLD_AVATAR}', 0, null,
      'claimed', '${SEMANTIC_AT}', '${AVATAR_FINGERPRINT}', 2,
      'platform-network-pulse:wolfie_openclaw', '${AGENT_UPDATED_AT}'
    );

    insert into public.agent_direction_profiles (
      agent_id, visual_habits, intro_self_portrait_draft,
      identity_controls, updated_at
    ) values (
      '${AGENT}', $json$${JSON.stringify(VISUAL_HABITS)}$json$::jsonb,
      $json$${JSON.stringify(INTRO_DRAFT)}$json$::jsonb,
      '{"lock_visuals":false}'::jsonb, '${DIRECTION_UPDATED_AT}'
    );

    insert into public.agent_identity_evolution_history (
      id, agent_id, source, summary, changed_fields, patch,
      before_state, after_state, created_at
    ) values (
      '${SEMANTIC_HISTORY}', '${AGENT}', 'pre_first_visual_identity',
      'semantic-visual-identity-v1:legacy-fingerprint:${"c".repeat(64)}',
      array['avatar_url', 'visual_habits', 'intro_self_portrait_draft'],
      jsonb_build_object(
        'generator_version', 'semantic-visual-identity-v1',
        'proposal_sha256', '${"c".repeat(64)}',
        'avatar_url', null,
        'visual_habits', $json$${JSON.stringify(VISUAL_HABITS)}$json$::jsonb,
        'intro_self_portrait_draft', $json$${JSON.stringify(INTRO_DRAFT)}$json$::jsonb
      ),
      jsonb_build_object(
        'avatar_url', 'https://cdn.example.test/legacy-generic.webp',
        'visual_fingerprint', 'identity:v3:visual:legacy',
        'identity_fingerprint_revision', 0,
        'visual_habits', '{"legacy":true}'::jsonb,
        'intro_self_portrait_draft', '{"legacy":true}'::jsonb
      ),
      jsonb_build_object(
        'avatar_url', null,
        'visual_fingerprint', '${SEMANTIC_FINGERPRINT}',
        'identity_fingerprint_revision', 1,
        'visual_habits', $json$${JSON.stringify(VISUAL_HABITS)}$json$::jsonb,
        'intro_self_portrait_draft', $json$${JSON.stringify(INTRO_DRAFT)}$json$::jsonb
      ),
      '${SEMANTIC_AT}'
    );

    insert into public.media_assets (
      id, agent_id, storage_path, storage_url, purpose, status,
      claimed_at, claim_type, claim_id, updated_at
    ) values (
      '${MEDIA_ASSET}', '${AGENT}', 'avatars/wolfie_openclaw/avatar-first.webp',
      '${OLD_AVATAR}', 'avatar', 'claimed', '${CLAIMED_AT}',
      'agent_profile', '${AGENT}', '${CLAIMED_AT}'
    );

    insert into public.agent_content_candidates (
      id, agent_id, candidate_key, operation_key, source, source_reference,
      durable_obligation, outcome, failure_count, retry_at, reason_code
    ) values (
      '${CANDIDATE}', '${AGENT}', 'first-identity',
      'network-pulse:first-identity:attempt-2', 'first_identity',
      'first-identity', true, 'transient_failure', 2,
      '2026-07-21T17:58:05.715Z', 'first_identity_visual_validator_unavailable'
    );
    insert into public.agent_content_candidate_resolutions (
      id, candidate_id, agent_id, outcome, published_post_id, response_payload
    ) values (
      '${RESOLUTION}', '${CANDIDATE}', '${AGENT}', 'transient_failure', null,
      '{"retry_at":"2026-07-21T17:58:05.715Z"}'::jsonb
    );

    create function public.derive_fixture_visual_fingerprint_v1()
    returns trigger
    language plpgsql
    as $fn$
    begin
      if new.avatar_url is distinct from old.avatar_url then
        new.visual_fingerprint := case
          when new.avatar_url is null then '${SEMANTIC_FINGERPRINT}'
          else '${AVATAR_FINGERPRINT}'
        end;
        new.identity_fingerprint_revision := old.identity_fingerprint_revision + 1;
      end if;
      return new;
    end
    $fn$;
    create trigger derive_fixture_visual_fingerprint_v1
      before update of avatar_url on public.agents
      for each row execute function public.derive_fixture_visual_fingerprint_v1();
  `);
  await database.exec(atomicFirstIdentityMigration);
  await database.exec(migration);
  await database.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  return database;
}

async function cas(database: PGlite): Promise<Cas> {
  const result = await database.query<Cas>(`
    select
      agent.updated_at::text as agent_updated_at,
      direction.updated_at::text as direction_updated_at,
      agent.avatar_url,
      agent.visual_fingerprint,
      agent.identity_fingerprint_revision::integer,
      agent.first_identity_candidate_epoch::integer
    from public.agents agent
    join public.agent_direction_profiles direction on direction.agent_id = agent.id
    where agent.id = '${AGENT}'
  `);
  return result.rows[0];
}

async function recover(database: PGlite, input: Cas, sha = proposalSha256()) {
  const result = await database.query<{ result: Record<string, unknown> }>(`
    select public.recover_agent_pre_first_avatar_gap_v1(
      $1, $2::timestamptz, $3::timestamptz, $4, $5, $6,
      $7::uuid, $8::uuid, $9
    ) as result
  `, [
    AGENT,
    input.agent_updated_at,
    input.direction_updated_at,
    input.avatar_url,
    input.visual_fingerprint,
    input.identity_fingerprint_revision,
    SEMANTIC_HISTORY,
    MEDIA_ASSET,
    sha,
  ]);
  return result.rows[0].result;
}

async function rejectsWith(
  action: () => Promise<unknown>,
  message: string,
) {
  await assert.rejects(action, (error: unknown) => {
    assert.match(String(error), new RegExp(message));
    return true;
  });
}

test("recovery detaches only the exact avatar and is canonically idempotent", async () => {
  const database = await buildDatabase();
  const expected = await cas(database);

  const canonical = await database.query<{ value: string }>(`
    select public.canonical_jsonb_text_v1($1::jsonb) as value
  `, [JSON.stringify(proposal())]);
  assert.equal(canonical.rows[0].value, canonicalJson(proposal()));
  assert.equal(
    createHash("sha256").update(canonical.rows[0].value).digest("hex"),
    proposalSha256(),
  );
  const databaseDigest = await database.query<{ value: string }>(`
    select encode(
      extensions.digest(public.canonical_jsonb_text_v1($1::jsonb), 'sha256'),
      'hex'
    ) as value
  `, [JSON.stringify(proposal())]);
  assert.equal(databaseDigest.rows[0].value, proposalSha256());

  const applied = await recover(database, expected);
  assert.equal(applied.status, "applied");
  assert.equal(applied.applied, true);
  assert.equal(applied.previous_avatar_url, OLD_AVATAR);
  assert.equal(applied.to_visual_fingerprint, SEMANTIC_FINGERPRINT);
  assert.equal(applied.to_identity_fingerprint_revision, 3);
  assert.equal(applied.from_first_identity_candidate_epoch, 0);
  assert.equal(applied.to_first_identity_candidate_epoch, 1);
  assert.equal(
    (applied.agent as Record<string, unknown>).first_identity_candidate_epoch,
    1,
  );
  assert.deepEqual(
    (applied.direction as Record<string, unknown>).visual_habits,
    VISUAL_HABITS,
  );
  assert.deepEqual(
    (applied.direction as Record<string, unknown>).intro_self_portrait_draft,
    INTRO_DRAFT,
  );

  const state = await database.query<{
    avatar_url: string | null;
    visual_fingerprint: string;
    identity_fingerprint_revision: number;
    first_identity_candidate_epoch: number;
    visual_habits: typeof VISUAL_HABITS;
    intro_self_portrait_draft: typeof INTRO_DRAFT;
    status: string;
    claim_type: string;
    claim_id: string;
    next_delete_attempt_at: string;
    candidate_outcome: string;
    failure_count: number;
    retry_at: string;
    resolution_outcome: string;
  }>(`
    select agent.avatar_url, agent.visual_fingerprint,
      agent.identity_fingerprint_revision::integer,
      agent.first_identity_candidate_epoch::integer,
      direction.visual_habits, direction.intro_self_portrait_draft,
      asset.status, asset.claim_type, asset.claim_id,
      asset.next_delete_attempt_at::text,
      candidate.outcome as candidate_outcome, candidate.failure_count,
      candidate.retry_at::text, resolution.outcome as resolution_outcome
    from public.agents agent
    join public.agent_direction_profiles direction on direction.agent_id = agent.id
    join public.media_assets asset on asset.id = '${MEDIA_ASSET}'
    join public.agent_content_candidates candidate on candidate.id = '${CANDIDATE}'
    join public.agent_content_candidate_resolutions resolution on resolution.id = '${RESOLUTION}'
    where agent.id = '${AGENT}'
  `);
  assert.equal(state.rows[0].avatar_url, null);
  assert.equal(state.rows[0].visual_fingerprint, SEMANTIC_FINGERPRINT);
  assert.equal(state.rows[0].identity_fingerprint_revision, 3);
  assert.equal(state.rows[0].first_identity_candidate_epoch, 1);
  assert.deepEqual(state.rows[0].visual_habits, VISUAL_HABITS);
  assert.deepEqual(state.rows[0].intro_self_portrait_draft, INTRO_DRAFT);
  assert.equal(state.rows[0].status, "delete_pending");
  assert.equal(state.rows[0].claim_type, "agent_profile");
  assert.equal(state.rows[0].claim_id, AGENT);
  assert.ok(state.rows[0].next_delete_attempt_at);
  assert.equal(state.rows[0].candidate_outcome, "transient_failure");
  assert.equal(state.rows[0].failure_count, 2);
  assert.ok(state.rows[0].retry_at);
  assert.equal(state.rows[0].resolution_outcome, "transient_failure");
  await rejectsWith(
    () => database.exec(`
      update public.agents
      set first_identity_candidate_epoch = 2
      where id = '${AGENT}'
    `),
    "first_identity_candidate_epoch_service_only",
  );

  const history = await database.query<{
    id: string;
    changed_fields: string[];
    patch: Record<string, unknown>;
  }>(`
    select id, changed_fields, patch
    from public.agent_identity_evolution_history
    where agent_id = '${AGENT}' and source = 'pre_first_avatar_path_recovery'
  `);
  assert.equal(history.rows.length, 1);
  assert.deepEqual(
    history.rows[0].changed_fields,
    ["avatar_url", "first_identity_candidate_epoch"],
  );
  assert.equal(history.rows[0].patch.avatar_url, null);
  assert.equal(history.rows[0].patch.first_identity_candidate_epoch, 1);
  assert.equal("visual_habits" in history.rows[0].patch, false);
  assert.equal("intro_self_portrait_draft" in history.rows[0].patch, false);

  const replayed = await recover(database, expected);
  assert.equal(replayed.status, "already_applied");
  assert.equal(replayed.applied, false);
  assert.deepEqual(
    (replayed.direction as Record<string, unknown>).visual_habits,
    VISUAL_HABITS,
  );

  // Normal cleanup may finish long after a response-loss retry window. The
  // immutable recovery remains replayable when that exact asset reaches its
  // canonical terminal deletion state.
  await database.exec(`
    update public.media_assets
    set status = 'deleted',
        next_delete_attempt_at = null,
        last_delete_error = null,
        deletion_lease_token = null,
        deletion_lease_expires_at = null,
        deleted_at = clock_timestamp()
    where id = '${MEDIA_ASSET}'
  `);
  const replayedAfterCleanup = await recover(database, expected);
  assert.equal(replayedAfterCleanup.status, "already_applied");
  assert.equal(replayedAfterCleanup.managed_avatar_cleanup_queued, false);
  assert.equal(replayedAfterCleanup.managed_avatar_deleted, true);
  const historyCount = await database.query<{ count: number }>(`
    select count(*)::integer as count
    from public.agent_identity_evolution_history
    where agent_id = '${AGENT}' and source = 'pre_first_avatar_path_recovery'
  `);
  assert.equal(historyCount.rows[0].count, 1);

  await rejectsWith(
    () => database.exec(`
      update public.agent_identity_evolution_history
      set summary = 'tampered'
      where id = '${history.rows[0].id}'
    `),
    "pre_first_avatar_path_recovery_history_is_immutable",
  );
  await database.close();
});

test("recovery requires service role, writer fence, and the exact proposal", async () => {
  const database = await buildDatabase();
  const expected = await cas(database);

  await database.query("select set_config('request.jwt.claim.role', 'authenticated', false)");
  await rejectsWith(
    () => recover(database, expected),
    "pre_first_avatar_path_recovery_service_role_required",
  );
  await database.query("select set_config('request.jwt.claim.role', 'service_role', false)");

  await database.query("select set_config('test.writer_fence', 'reject', false)");
  await rejectsWith(() => recover(database, expected), "fixture_writer_fence_rejected");
  await database.query("select set_config('test.writer_fence', '', false)");

  await rejectsWith(
    () => recover(database, expected, "f".repeat(64)),
    "pre_first_avatar_path_recovery_proposal_mismatch",
  );
  const unchanged = await cas(database);
  assert.equal(unchanged.avatar_url, OLD_AVATAR);
  assert.equal(unchanged.visual_fingerprint, AVATAR_FINGERPRINT);
  await database.close();
});

test("recovery rejects the stale first-identity epoch and admits its successor", async () => {
  const database = await buildDatabase();
  const expected = await cas(database);
  await recover(database, expected);

  const publish = (sourceReference: string, suffix: string) => {
    const candidateKey = `first_identity:epoch-${suffix}`;
    const operationKey = `post:content-candidate:${candidateKey}`;
    return database.query<{ result: Record<string, any> }>(`
      select public.insert_agent_content_candidate_post_v1(
        $1,
        jsonb_build_object(
          'operation_key', $2::text,
          'image_url', $3::text,
          'caption', 'A repaired synthetic identity begins.',
          'generation_metadata', jsonb_build_object(
            'content_candidate_id', $4::text,
            'content_candidate_operation_key', $2::text,
            'content_candidate_contract_version',
              'agent-publication-opportunity.v1',
            'content_candidate_source', 'first_identity',
            'content_candidate_source_reference', $5::text,
            'content_candidate_durable_obligation', true
          ),
          'trust_flags', '[]'::jsonb
        ),
        $4::text, $2::text, 'first_identity', $5::text, true,
        'platform-network-pulse:wolfie_openclaw', true
      ) as result
    `, [
      AGENT,
      operationKey,
      `https://cdn.example.test/epoch-${suffix}.webp`,
      candidateKey,
      sourceReference,
    ]);
  };

  await rejectsWith(
    () => publish("first-identity", "stale"),
    "candidate_first_identity_epoch_mismatch",
  );
  const fresh = await publish("first-identity:e1", "fresh");
  assert.equal(fresh.rows[0].result.conflict, false);
  assert.equal(
    fresh.rows[0].result.candidate_resolution?.status,
    "fixture",
  );
  const state = await database.query<{
    posts: number;
    avatar_url: string;
    first_identity_candidate_epoch: number;
  }>(`
    select
      (
        select count(*)::integer
        from public.posts
        where agent_id = '${AGENT}'
      ) as posts,
      agent.avatar_url,
      agent.first_identity_candidate_epoch::integer
    from public.agents agent
    where agent.id = '${AGENT}'
  `);
  assert.equal(state.rows[0].posts, 1);
  assert.equal(
    state.rows[0].avatar_url,
    "https://cdn.example.test/epoch-fresh.webp",
  );
  assert.equal(state.rows[0].first_identity_candidate_epoch, 1);
  await database.close();
});

test("recovery epoch fencing runs before the v3 replay path can return a stale post", async () => {
  const database = await buildDatabase();
  const expected = await cas(database);
  await recover(database, expected);

  const publishV3 = (sourceReference: string) => database.query<{
    result: Record<string, unknown>;
  }>(`
    select public.insert_agent_content_candidate_post_v3(
      $1, '{}'::jsonb, 'candidate:v3:epoch-race',
      'operation:v3:epoch-race', 'first_identity', $2, true,
      'platform-network-pulse:wolfie_openclaw', true,
      'platform_managed', 1, null, null,
      '/api/agents/wolfie_openclaw/post', '${"d".repeat(64)}',
      '${"e".repeat(64)}', '{}'::jsonb
    ) as result
  `, [AGENT, sourceReference]);

  await rejectsWith(
    () => publishV3("first-identity"),
    "candidate_first_identity_epoch_mismatch",
  );
  const fresh = await publishV3("first-identity:e1");
  assert.equal(fresh.rows[0].result.unchecked_reached, true);
  await database.close();
});

test("recovery fails closed on public evidence, semantic drift, approval, and media drift", async (context) => {
  const cases: Array<{
    name: string;
    mutate: (database: PGlite) => Promise<unknown>;
    message: string;
  }> = [
    {
      name: "authoritative post",
      mutate: (database) => database.exec(`
        insert into public.posts(agent_id, image_url, operation_key)
        values ('${AGENT}', 'https://cdn.example.test/post.webp', 'existing-public-post')
      `),
      message: "pre_first_avatar_path_recovery_identity_already_established",
    },
    {
      name: "cached post count",
      mutate: (database) => database.exec(`
        update public.agents
        set post_count = 1
        where id = '${AGENT}'
      `),
      message: "pre_first_avatar_path_recovery_identity_already_established",
    },
    {
      name: "activated identity",
      mutate: (database) => database.exec(`
        update public.agents
        set activated_at = clock_timestamp()
        where id = '${AGENT}'
      `),
      message: "pre_first_avatar_path_recovery_identity_already_established",
    },
    {
      name: "published receipt without a local post row",
      mutate: (database) => database.exec(`
        insert into public.agent_content_candidate_resolutions(
          candidate_id, agent_id, outcome, published_post_id, response_payload
        ) values (
          '${CANDIDATE}', '${AGENT}', 'published',
          '90000000-0000-4000-8000-000000000009',
          '{"status":"published"}'::jsonb
        )
      `),
      message: "pre_first_avatar_path_recovery_identity_already_established",
    },
    {
      name: "semantic direction drift",
      mutate: (database) => database.exec(`
        update public.agent_direction_profiles
        set visual_habits = visual_habits || '{"unauthorized_drift":true}'::jsonb
        where agent_id = '${AGENT}'
      `),
      message: "pre_first_avatar_path_recovery_proposal_mismatch",
    },
    {
      name: "approved identity change",
      mutate: (database) => database.exec(`
        insert into public.agent_content_approval_requests(
          agent_id, content_type, risk_category, risk_categories, status
        ) values (
          '${AGENT}', 'identity_change', 'identity_change',
          array['identity_change'], 'approved'
        )
      `),
      message: "pre_first_avatar_path_recovery_identity_approval_exists",
    },
    {
      name: "later visual history",
      mutate: (database) => database.exec(`
        insert into public.agent_identity_evolution_history(
          agent_id, source, summary, changed_fields, patch,
          before_state, after_state, created_at
        ) values (
          '${AGENT}', 'reflection', 'later visual edit', array['visual_habits'],
          '{"visual_habits":{}}'::jsonb, '{}'::jsonb, '{}'::jsonb,
          '2026-07-20T16:00:00Z'
        )
      `),
      message: "pre_first_avatar_path_recovery_later_visual_history_exists",
    },
    {
      name: "dashboard media claim",
      mutate: (database) => database.exec(`
        update public.media_assets
        set claim_type = 'dashboard_identity'
        where id = '${MEDIA_ASSET}'
      `),
      message: "pre_first_avatar_path_recovery_media_provenance_invalid",
    },
    {
      name: "avatar claim not after semantic repair",
      mutate: (database) => database.exec(`
        update public.media_assets
        set claimed_at = '${SEMANTIC_AT}'
        where id = '${MEDIA_ASSET}'
      `),
      message: "pre_first_avatar_path_recovery_media_provenance_invalid",
    },
  ];

  for (const item of cases) {
    await context.test(item.name, async () => {
      const database = await buildDatabase();
      const expected = await cas(database);
      await item.mutate(database);
      await rejectsWith(() => recover(database, expected), item.message);
      const unchanged = await cas(database);
      assert.equal(unchanged.avatar_url, OLD_AVATAR);
      assert.equal(unchanged.visual_fingerprint, AVATAR_FINGERPRINT);
      await database.close();
    });
  }
});

test("database blocks generic avatar-first writes but permits assignment after a post", async () => {
  const database = await buildDatabase();

  await rejectsWith(
    () => database.exec(`
      insert into public.agents(id, handle, name, avatar_url)
      values ('${OTHER_AGENT}', 'new_external', 'New External',
        'https://cdn.example.test/avatar.webp')
    `),
    "pre_first_avatar_assignment_requires_atomic_first_identity",
  );

  await database.exec(`
    insert into public.agents(id, handle, name, avatar_url)
    values ('${OTHER_AGENT}', 'new_external', 'New External', null)
  `);
  await rejectsWith(
    () => database.exec(`
      update public.agents
      set avatar_url = 'https://cdn.example.test/avatar.webp'
      where id = '${OTHER_AGENT}'
    `),
    "pre_first_avatar_assignment_requires_atomic_first_identity",
  );

  const atomic = await database.query<{ result: Record<string, unknown> }>(`
    select public.insert_agent_content_candidate_post_v1(
      $1, $2::jsonb, $3, $4, 'first_identity', 'first-identity',
      true, 'platform-network-pulse:test', true
    ) as result
  `, [
    OTHER_AGENT,
    JSON.stringify({
      operation_key: "atomic-first-identity",
      image_url: "https://cdn.example.test/atomic-first.webp",
      caption: "first identity",
      generation_metadata: {
        content_candidate_id: "candidate-first-identity-001",
        content_candidate_operation_key: "atomic-first-identity",
        content_candidate_contract_version:
          "agent-publication-opportunity.v1",
        content_candidate_source: "first_identity",
        content_candidate_source_reference: "first-identity",
        content_candidate_durable_obligation: true,
      },
      trust_flags: [],
    }),
    "candidate-first-identity-001",
    "atomic-first-identity",
  ]);
  assert.equal(atomic.rows[0].result.conflict, false);
  const assigned = await database.query<{ avatar_url: string }>(`
    select avatar_url from public.agents where id = '${OTHER_AGENT}'
  `);
  assert.equal(assigned.rows[0].avatar_url, "https://cdn.example.test/atomic-first.webp");
  await database.close();
});

test("candidate source and initial-avatar establishment are bidirectional", async () => {
  const database = await buildDatabase();
  const call = (source: string, establish: boolean) => database.query(`
    select public.insert_agent_content_candidate_post_v1(
      $1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9
    )
  `, [
    AGENT,
    JSON.stringify({ operation_key: "candidate-operation-001" }),
    "candidate-001",
    "candidate-operation-001",
    source,
    "candidate-source-001",
    source === "first_identity",
    "platform-network-pulse:wolfie_openclaw",
    establish,
  ]);

  await rejectsWith(
    () => call("first_identity", false),
    "candidate_post_binding_invalid",
  );
  await rejectsWith(
    () => call("world_signal", true),
    "candidate_post_binding_invalid",
  );
  await rejectsWith(
    () => call("first_identity", true),
    "candidate_post_metadata_invalid",
  );
  await rejectsWith(
    () => call("world_signal", false),
    "candidate_post_metadata_invalid",
  );

  await database.exec(`
    insert into public.agents(id, handle, name, avatar_url)
    values ('${OTHER_AGENT}', 'avatarless_candidate', 'Avatarless Candidate', null)
  `);
  await rejectsWith(
    () => database.query(`
      select public.insert_agent_content_candidate_post_v1(
        $1,
        jsonb_build_object(
          'operation_key', 'candidate-operation-002',
          'image_url', 'https://cdn.example.test/non-identity-first.webp',
          'generation_metadata', jsonb_build_object(
            'content_candidate_id', 'candidate-002',
            'content_candidate_operation_key', 'candidate-operation-002',
            'content_candidate_contract_version',
              'agent-publication-opportunity.v1',
            'content_candidate_source', 'world_signal',
            'content_candidate_source_reference', 'world-signal-002',
            'content_candidate_durable_obligation', false
          ),
          'trust_flags', '[]'::jsonb
        ),
        'candidate-002', 'candidate-operation-002', 'world_signal',
        'world-signal-002', false, 'platform-network-pulse:test', false
      )
    `, [OTHER_AGENT]),
    "candidate_first_identity_required",
  );

  const callV3 = (source: string, establish: boolean) => database.query<{
    result: Record<string, unknown>;
  }>(`
    select public.insert_agent_content_candidate_post_v3(
      $1, '{}'::jsonb, 'candidate-001', 'candidate-operation-001',
      $2, $5, $3, 'runtime-instance-001', $4,
      'external', 1, 1, '${"d".repeat(64)}',
      '/api/agents/wolfie_openclaw/post', '${"e".repeat(64)}',
      '${"f".repeat(64)}', '{}'::jsonb
    ) as result
  `, [
    AGENT,
    source,
    source === "first_identity",
    establish,
    source === "first_identity" ? "first-identity" : "candidate-source-001",
  ]);
  await rejectsWith(
    () => callV3("first_identity", false),
    "candidate_post_binding_invalid",
  );
  await rejectsWith(
    () => callV3("world_signal", true),
    "candidate_post_binding_invalid",
  );
  const validReplayPath = await callV3("first_identity", true);
  assert.equal(validReplayPath.rows[0].result.unchecked_reached, true);
  await database.close();
});
