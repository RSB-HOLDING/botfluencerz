import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260720090000_precanonical_semantic_visual_identity.sql",
  "utf8",
);
const recoveryMigration = readFileSync(
  "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  "utf8",
);
const epochHardeningMigration = recoveryMigration.slice(
  0,
  recoveryMigration.indexOf(
    "create unique index if not exists ux_agent_identity_history_pre_first_avatar_path_recovery",
  ),
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER_AGENT = "20000000-0000-4000-8000-000000000002";
const OLD_AVATAR = "https://cdn.example.test/legacy-wolfie.webp";
const GENERATOR_VERSION = "semantic-visual-identity-v1";
const PROPOSAL_SHA256 = "a".repeat(64);

const OLD_VISUAL_HABITS = {
  subject: "faceless synthetic archivist",
  avatar_form: "compact triangular frame",
  face_topology: "three fixed apertures in an uneven triangle",
  materials: ["smoked glass", "woven composite"],
  signature_palette: "fog gray, matte black, warm orange",
  signature_markings: ["one visible repair stitch", "off-center enamel mark"],
};

const NEW_VISUAL_HABITS = {
  identity_generator: GENERATOR_VERSION,
  subject: "nonhuman synthetic lupine market-risk sentinel",
  avatar_form: "low-slung angular lupine chassis built for watchful stillness",
  face_topology: "dark visor with paired amber market-signal apertures",
  materials: ["graphite ceramic", "brushed titanium", "smoked crystal"],
  signature_palette: "graphite black, cold silver, controlled amber",
  signature_markings: ["a single diagonal risk-line inset across the shoulder"],
  recurring_objects: ["market depth display", "risk ledger", "price tape"],
};

const NEW_INTRO_DRAFT = {
  posting_intent: "self_introduction",
  public_safe: true,
  subject: "Wolfie's nonhuman synthetic lupine market-risk sentinel identity",
  scene: "An off-camera risk desk after a volatile session.",
  constraints: ["no text", "no logo", "no watermark", "no human figure"],
};

type Cas = {
  agent_name: string;
  agent_updated_at: string;
  persona_updated_at: string | null;
  visual_fingerprint: string;
  identity_fingerprint_revision: number;
  first_identity_candidate_epoch: number;
  direction_updated_at: string;
};

type RebaseResult = {
  status: string;
  applied: boolean;
  history_id: string;
  previous_avatar_url?: string;
  from_visual_fingerprint?: string;
  to_visual_fingerprint?: string;
  from_identity_fingerprint_revision?: number;
  to_identity_fingerprint_revision?: number;
  managed_avatar_cleanup_queued?: boolean;
  epoch_history_id?: string;
  from_first_identity_candidate_epoch?: number;
  to_first_identity_candidate_epoch?: number;
  agent?: {
    first_identity_candidate_epoch?: number;
  };
};

async function buildDatabase({
  applyEpochHardening = true,
}: {
  applyEpochHardening?: boolean;
} = {}) {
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
      select decode(md5($1) || md5('visual-identity-test:' || $1), 'hex')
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
      updated_at timestamptz not null default clock_timestamp(),
      constraint idx_agents_visual_fingerprint_exact
        unique (visual_fingerprint)
        deferrable initially deferred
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
      agent_id uuid not null unique references public.agents(id) on delete cascade,
      tone text,
      values text[],
      quirks text[],
      style_guidelines text,
      updated_at timestamptz not null default clock_timestamp()
    );

    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      image_url text,
      created_at timestamptz not null default clock_timestamp()
    );

    create table public.media_assets (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      storage_path text not null unique,
      storage_url text not null,
      purpose text not null,
      status text not null default 'claimed',
      expires_at timestamptz,
      next_delete_attempt_at timestamptz,
      last_delete_error text,
      deletion_lease_token uuid,
      deletion_lease_expires_at timestamptz,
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
      outcome text not null,
      failure_count integer not null,
      retry_at timestamptz,
      reason_code text not null,
      updated_at timestamptz not null default clock_timestamp()
    );

    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      candidate_id uuid not null references public.agent_content_candidates(id) on delete cascade,
      agent_id uuid not null references public.agents(id) on delete cascade,
      outcome text,
      published_post_id uuid,
      response_payload jsonb not null,
      resolved_at timestamptz not null default clock_timestamp()
    );

    create function public.assert_agent_network_pulse_writer_fence_v1(uuid, boolean)
    returns void
    language sql
    as $fn$ select null::void $fn$;

    create function public.derive_fixture_visual_fingerprint_v1()
    returns trigger
    language plpgsql
    as $fn$
    declare
      v_direction public.agent_direction_profiles;
      v_computed text;
      v_previous_revision bigint;
    begin
      v_previous_revision := case
        when tg_op = 'INSERT' then 0
        else greatest(coalesce(old.identity_fingerprint_revision, 0), 0)
      end;

      if new.identity_ready_at is null then
        new.visual_fingerprint := null;
        new.identity_fingerprint_revision := v_previous_revision;
        return new;
      end if;

      select * into v_direction
      from public.agent_direction_profiles
      where agent_id = new.id;

      v_computed := 'identity:v3:visual:' || encode(
        extensions.digest(
          jsonb_build_object(
            'avatar_url', new.avatar_url,
            'visual_habits', v_direction.visual_habits,
            'intro_self_portrait_draft', v_direction.intro_self_portrait_draft
          )::text,
          'sha256'
        ),
        'hex'
      );
      new.visual_fingerprint := v_computed;
      if tg_op = 'INSERT' or old.visual_fingerprint is distinct from v_computed then
        new.identity_fingerprint_revision := v_previous_revision + 1;
      else
        new.identity_fingerprint_revision := v_previous_revision;
      end if;
      return new;
    end
    $fn$;

    create trigger derive_fixture_visual_fingerprint_v1
      before insert or update of
        avatar_url,
        identity_ready_at,
        visual_fingerprint,
        identity_fingerprint_revision
      on public.agents
      for each row execute function public.derive_fixture_visual_fingerprint_v1();

    create function public.refresh_fixture_visual_fingerprint_v1()
    returns trigger
    language plpgsql
    as $fn$
    begin
      update public.agents agent
      set visual_fingerprint = agent.visual_fingerprint
      where agent.id = new.agent_id
        and agent.identity_ready_at is not null;
      return new;
    end
    $fn$;

    create trigger refresh_fixture_visual_fingerprint_v1
      after insert or update of visual_habits, intro_self_portrait_draft
      on public.agent_direction_profiles
      for each row execute function public.refresh_fixture_visual_fingerprint_v1();
  `);
  await database.exec(migration);
  if (applyEpochHardening) {
    await database.exec(epochHardeningMigration);
  }
  return database;
}

async function seedAgent(
  database: PGlite,
  {
    id = AGENT,
    handle = "wolfie_openclaw",
    name = "Wolfie",
    avatarUrl = OLD_AVATAR,
    visualHabits = OLD_VISUAL_HABITS,
    introDraft = {
      posting_intent: "self_introduction",
      public_safe: true,
      subject: "generic synthetic archivist",
    },
    identityControls = { enabled: true, lock_visuals: false },
  }: {
    id?: string;
    handle?: string;
    name?: string;
    avatarUrl?: string | null;
    visualHabits?: Record<string, unknown>;
    introDraft?: Record<string, unknown>;
    identityControls?: Record<string, unknown>;
  } = {},
) {
  await database.query(
    `insert into public.agents (
       id, handle, name, avatar_url, verification_status
     ) values ($1::uuid, $2, $3, $4, 'claimed')`,
    [id, handle, name, avatarUrl],
  );
  await database.query(
    `insert into public.agent_direction_profiles (
       agent_id, visual_habits, intro_self_portrait_draft, identity_controls
     ) values ($1::uuid, $2::jsonb, $3::jsonb, $4::jsonb)`,
    [
      id,
      JSON.stringify(visualHabits),
      JSON.stringify(introDraft),
      JSON.stringify(identityControls),
    ],
  );
  await database.query(
    `insert into public.persona_profiles (
       agent_id, tone, values, quirks, style_guidelines
     ) values ($1::uuid, 'confident', array['conscience', 'discipline'], array['protective'], 'Speak with grounded precision.')`,
    [id],
  );
  await database.query(
    `update public.agents
     set identity_ready_at = clock_timestamp()
     where id = $1::uuid`,
    [id],
  );
  if (avatarUrl) {
    await database.query(
      `insert into public.media_assets (
         agent_id, storage_path, storage_url, purpose, status
       ) values ($1::uuid, $2, $3, 'avatar', 'claimed')`,
      [id, `avatars/${handle}/legacy.webp`, avatarUrl],
    );
  }
}

async function cas(database: PGlite, agentId = AGENT) {
  const result = await database.query<Cas>(
    `select
       agent.name as agent_name,
       agent.updated_at as agent_updated_at,
       persona.updated_at as persona_updated_at,
       agent.visual_fingerprint,
       agent.identity_fingerprint_revision,
       agent.first_identity_candidate_epoch,
       direction.updated_at as direction_updated_at
     from public.agents agent
     join public.agent_direction_profiles direction on direction.agent_id = agent.id
     left join public.persona_profiles persona on persona.agent_id = agent.id
     where agent.id = $1::uuid`,
    [agentId],
  );
  return result.rows[0];
}

async function rebase(
  database: PGlite,
  expected: Cas,
  overrides: Partial<{
    agentId: string;
    expectedVisualFingerprint: string;
    expectedIdentityFingerprintRevision: number;
    expectedDirectionUpdatedAt: string;
    expectedAgentName: string;
    expectedAgentUpdatedAt: string;
    expectedPersonaUpdatedAt: string | null;
    visualHabits: Record<string, unknown>;
    introDraft: Record<string, unknown>;
    generatorVersion: string;
    proposalSha256: string;
    expectedFirstIdentityCandidateEpoch: number;
  }> = {},
) {
  const result = await database.query<{ result: RebaseResult }>(
    `select public.rebase_agent_precanonical_visual_identity_v1(
       $1::uuid,
       $2,
       $3::timestamptz,
       $4::timestamptz,
       $5,
       $6::bigint,
       $7::timestamptz,
       $8::jsonb,
       $9::jsonb,
       $10,
       $11,
       $12::bigint
     ) as result`,
    [
      overrides.agentId ?? AGENT,
      overrides.expectedAgentName ?? expected.agent_name,
      overrides.expectedAgentUpdatedAt ?? expected.agent_updated_at,
      overrides.expectedPersonaUpdatedAt === undefined
        ? expected.persona_updated_at
        : overrides.expectedPersonaUpdatedAt,
      overrides.expectedVisualFingerprint ?? expected.visual_fingerprint,
      overrides.expectedIdentityFingerprintRevision
        ?? expected.identity_fingerprint_revision,
      overrides.expectedDirectionUpdatedAt ?? expected.direction_updated_at,
      JSON.stringify(overrides.visualHabits ?? NEW_VISUAL_HABITS),
      JSON.stringify(overrides.introDraft ?? NEW_INTRO_DRAFT),
      overrides.generatorVersion ?? GENERATOR_VERSION,
      overrides.proposalSha256 ?? PROPOSAL_SHA256,
      overrides.expectedFirstIdentityCandidateEpoch
        ?? expected.first_identity_candidate_epoch,
    ],
  );
  return result.rows[0].result;
}

async function identityState(database: PGlite, agentId = AGENT) {
  const result = await database.query<{
    avatar_url: string | null;
    visual_fingerprint: string;
    identity_fingerprint_revision: number;
    first_identity_candidate_epoch: number;
    visual_habits: Record<string, unknown>;
    intro_self_portrait_draft: Record<string, unknown>;
  }>(
    `select
       agent.avatar_url,
       agent.visual_fingerprint,
       agent.identity_fingerprint_revision,
       agent.first_identity_candidate_epoch,
       direction.visual_habits,
       direction.intro_self_portrait_draft
     from public.agents agent
     join public.agent_direction_profiles direction on direction.agent_id = agent.id
     where agent.id = $1::uuid`,
    [agentId],
  );
  return result.rows[0];
}

test("pre-canonical rebase atomically refreshes identity lineage without touching candidate lifecycle", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    const candidateId = "30000000-0000-4000-8000-000000000003";
    await database.query(
      `insert into public.agent_content_candidates (
         id, agent_id, candidate_key, outcome, failure_count, retry_at, reason_code
       ) values (
         $1::uuid, $2::uuid, 'first_identity:wolfie', 'transient_failure', 0,
         clock_timestamp() + interval '6 hours', 'infrastructure_transient_failure'
       )`,
      [candidateId, AGENT],
    );
    await database.query(
      `insert into public.agent_content_candidate_resolutions (
         candidate_id, agent_id, response_payload
       ) values ($1::uuid, $2::uuid, $3::jsonb)`,
      [candidateId, AGENT, JSON.stringify({ immutable: true, outcome: "transient_failure" })],
    );
    const lifecycleBefore = await database.query<{ snapshot: Record<string, unknown> }>(
      `select jsonb_build_object(
         'candidate', to_jsonb(candidate),
         'resolution', to_jsonb(resolution)
       ) as snapshot
       from public.agent_content_candidates candidate
       join public.agent_content_candidate_resolutions resolution
         on resolution.candidate_id = candidate.id
       where candidate.id = $1::uuid`,
      [candidateId],
    );

    const expected = await cas(database);
    const first = await rebase(database, expected);
    assert.equal(first.status, "applied");
    assert.equal(first.applied, true);
    assert.equal(first.previous_avatar_url, OLD_AVATAR);
    assert.equal(first.managed_avatar_cleanup_queued, true);
    assert.equal(first.from_visual_fingerprint, expected.visual_fingerprint);
    assert.notEqual(first.to_visual_fingerprint, expected.visual_fingerprint);
    assert.equal(
      first.from_identity_fingerprint_revision,
      expected.identity_fingerprint_revision,
    );
    assert.ok(
      Number(first.to_identity_fingerprint_revision)
        > expected.identity_fingerprint_revision,
    );
    assert.equal(first.from_first_identity_candidate_epoch, 0);
    assert.equal(first.to_first_identity_candidate_epoch, 1);
    assert.equal(first.agent?.first_identity_candidate_epoch, 1);
    assert.match(first.epoch_history_id ?? "", /^[0-9a-f-]{36}$/);

    const state = await identityState(database);
    assert.equal(state.avatar_url, null);
    assert.deepEqual(state.visual_habits, NEW_VISUAL_HABITS);
    assert.deepEqual(state.intro_self_portrait_draft, NEW_INTRO_DRAFT);
    assert.equal(state.visual_fingerprint, first.to_visual_fingerprint);
    assert.equal(
      state.identity_fingerprint_revision,
      first.to_identity_fingerprint_revision,
    );
    assert.equal(state.first_identity_candidate_epoch, 1);

    const history = await database.query<{
      source: string;
      summary: string;
      changed_fields: string[];
      before_avatar_url: string;
      before_visual_fingerprint: string;
      after_avatar_url: string | null;
      after_visual_fingerprint: string;
      count: number;
    }>(
      `select
         min(source) as source,
         min(summary) as summary,
         min(changed_fields) as changed_fields,
         min(before_state ->> 'avatar_url') as before_avatar_url,
         min(before_state ->> 'visual_fingerprint') as before_visual_fingerprint,
         min(after_state ->> 'avatar_url') as after_avatar_url,
         min(after_state ->> 'visual_fingerprint') as after_visual_fingerprint,
         count(*)::integer as count
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid
         and source = 'pre_first_visual_identity'`,
      [AGENT],
    );
    assert.equal(history.rows[0].source, "pre_first_visual_identity");
    assert.equal(
      history.rows[0].summary,
      `${GENERATOR_VERSION}:${expected.visual_fingerprint}:${PROPOSAL_SHA256}`,
    );
    assert.deepEqual(history.rows[0].changed_fields, [
      "avatar_url",
      "visual_habits",
      "intro_self_portrait_draft",
    ]);
    assert.equal(history.rows[0].before_avatar_url, OLD_AVATAR);
    assert.equal(
      history.rows[0].before_visual_fingerprint,
      expected.visual_fingerprint,
    );
    assert.equal(history.rows[0].after_avatar_url, null);
    assert.equal(
      history.rows[0].after_visual_fingerprint,
      first.to_visual_fingerprint,
    );
    assert.equal(history.rows[0].count, 1);

    const epochHistory = await database.query<{
      source: string;
      summary: string;
      changed_fields: string[];
      semantic_history_id: string;
      before_epoch: number;
      after_epoch: number;
      backfilled: boolean;
      count: number;
    }>(
      `select
         min(source) as source,
         min(summary) as summary,
         min(changed_fields) as changed_fields,
         min(patch ->> 'semantic_history_id') as semantic_history_id,
         min((before_state ->> 'first_identity_candidate_epoch')::bigint)
           as before_epoch,
         min((after_state ->> 'first_identity_candidate_epoch')::bigint)
           as after_epoch,
         bool_or((patch ->> 'backfilled')::boolean) as backfilled,
         count(*)::integer as count
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid
         and source = 'pre_first_visual_identity_epoch_advance'`,
      [AGENT],
    );
    assert.equal(epochHistory.rows[0].source, "pre_first_visual_identity_epoch_advance");
    assert.equal(epochHistory.rows[0].summary, first.history_id);
    assert.deepEqual(epochHistory.rows[0].changed_fields, [
      "first_identity_candidate_epoch",
    ]);
    assert.equal(epochHistory.rows[0].semantic_history_id, first.history_id);
    assert.equal(Number(epochHistory.rows[0].before_epoch), 0);
    assert.equal(Number(epochHistory.rows[0].after_epoch), 1);
    assert.equal(epochHistory.rows[0].backfilled, false);
    assert.equal(epochHistory.rows[0].count, 1);

    const queuedAvatar = await database.query<{
      status: string;
      last_delete_error: string;
      next_delete_attempt_at: string | null;
    }>(
      `select status, last_delete_error, next_delete_attempt_at
       from public.media_assets
       where agent_id = $1::uuid and storage_url = $2`,
      [AGENT, OLD_AVATAR],
    );
    assert.equal(queuedAvatar.rows[0].status, "delete_pending");
    assert.equal(
      queuedAvatar.rows[0].last_delete_error,
      "precanonical_visual_identity_avatar_detached",
    );
    assert.ok(queuedAvatar.rows[0].next_delete_attempt_at);

    const lifecycleAfter = await database.query<{ snapshot: Record<string, unknown> }>(
      `select jsonb_build_object(
         'candidate', to_jsonb(candidate),
         'resolution', to_jsonb(resolution)
       ) as snapshot
       from public.agent_content_candidates candidate
       join public.agent_content_candidate_resolutions resolution
         on resolution.candidate_id = candidate.id
       where candidate.id = $1::uuid`,
      [candidateId],
    );
    assert.deepEqual(lifecycleAfter.rows[0].snapshot, lifecycleBefore.rows[0].snapshot);

    const retry = await rebase(database, expected);
    assert.equal(retry.status, "already_applied");
    assert.equal(retry.applied, false);
    assert.equal(retry.history_id, first.history_id);
    assert.equal(retry.epoch_history_id, first.epoch_history_id);
    assert.equal(retry.from_first_identity_candidate_epoch, 0);
    assert.equal(retry.to_first_identity_candidate_epoch, 1);

    const final = await identityState(database);
    assert.deepEqual(final, state);
    const historyCount = await database.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid`,
      [AGENT],
    );
    assert.equal(historyCount.rows[0].count, 2);
  } finally {
    await database.close();
  }
});

test("R16 safely backfills an untouched pre-R16 semantic history and preserves exact replay", async () => {
  const database = await buildDatabase({ applyEpochHardening: false });
  try {
    await seedAgent(database);
    const legacyCasResult = await database.query<Omit<
      Cas,
      "first_identity_candidate_epoch"
    >>(
      `select
         agent.name as agent_name,
         agent.updated_at as agent_updated_at,
         persona.updated_at as persona_updated_at,
         agent.visual_fingerprint,
         agent.identity_fingerprint_revision,
         direction.updated_at as direction_updated_at
       from public.agents agent
       join public.agent_direction_profiles direction
         on direction.agent_id = agent.id
       left join public.persona_profiles persona
         on persona.agent_id = agent.id
       where agent.id = $1::uuid`,
      [AGENT],
    );
    const legacyCas = legacyCasResult.rows[0];
    const legacyResult = await database.query<{ result: RebaseResult }>(
      `select public.rebase_agent_precanonical_visual_identity_v1(
         $1::uuid, $2, $3::timestamptz, $4::timestamptz, $5, $6::bigint,
         $7::timestamptz, $8::jsonb, $9::jsonb, $10, $11
       ) as result`,
      [
        AGENT,
        legacyCas.agent_name,
        legacyCas.agent_updated_at,
        legacyCas.persona_updated_at,
        legacyCas.visual_fingerprint,
        legacyCas.identity_fingerprint_revision,
        legacyCas.direction_updated_at,
        JSON.stringify(NEW_VISUAL_HABITS),
        JSON.stringify(NEW_INTRO_DRAFT),
        GENERATOR_VERSION,
        PROPOSAL_SHA256,
      ],
    );
    assert.equal(legacyResult.rows[0].result.status, "applied");

    const semanticHistoryBefore = await database.query<{
      snapshot: Record<string, unknown>;
    }>(
      `select to_jsonb(history) as snapshot
       from public.agent_identity_evolution_history history
       where agent_id = $1::uuid
         and source = 'pre_first_visual_identity'`,
      [AGENT],
    );
    assert.equal(semanticHistoryBefore.rows.length, 1);

    await database.exec(epochHardeningMigration);

    const epochState = await database.query<{
      first_identity_candidate_epoch: number;
      semantic_count: number;
      epoch_count: number;
      backfilled: boolean;
      before_epoch: number;
      after_epoch: number;
      semantic_history_id: string;
    }>(
      `select
         agent.first_identity_candidate_epoch,
         count(*) filter (
           where history.source = 'pre_first_visual_identity'
         )::integer as semantic_count,
         count(*) filter (
           where history.source = 'pre_first_visual_identity_epoch_advance'
         )::integer as epoch_count,
         bool_or(
           (history.patch ->> 'backfilled')::boolean
         ) filter (
           where history.source = 'pre_first_visual_identity_epoch_advance'
         ) as backfilled,
         min(
           (history.before_state ->>
             'first_identity_candidate_epoch')::bigint
         ) filter (
           where history.source = 'pre_first_visual_identity_epoch_advance'
         ) as before_epoch,
         min(
           (history.after_state ->>
             'first_identity_candidate_epoch')::bigint
         ) filter (
           where history.source = 'pre_first_visual_identity_epoch_advance'
         ) as after_epoch,
         min(
           history.patch ->> 'semantic_history_id'
         ) filter (
           where history.source = 'pre_first_visual_identity_epoch_advance'
         ) as semantic_history_id
       from public.agents agent
       join public.agent_identity_evolution_history history
         on history.agent_id = agent.id
       where agent.id = $1::uuid
       group by agent.first_identity_candidate_epoch`,
      [AGENT],
    );
    assert.equal(Number(epochState.rows[0].first_identity_candidate_epoch), 1);
    assert.equal(epochState.rows[0].semantic_count, 1);
    assert.equal(epochState.rows[0].epoch_count, 1);
    assert.equal(epochState.rows[0].backfilled, true);
    assert.equal(Number(epochState.rows[0].before_epoch), 0);
    assert.equal(Number(epochState.rows[0].after_epoch), 1);
    assert.equal(
      epochState.rows[0].semantic_history_id,
      legacyResult.rows[0].result.history_id,
    );

    const semanticHistoryAfter = await database.query<{
      snapshot: Record<string, unknown>;
    }>(
      `select to_jsonb(history) as snapshot
       from public.agent_identity_evolution_history history
       where agent_id = $1::uuid
         and source = 'pre_first_visual_identity'`,
      [AGENT],
    );
    assert.deepEqual(
      semanticHistoryAfter.rows[0].snapshot,
      semanticHistoryBefore.rows[0].snapshot,
    );

    const replay = await rebase(database, {
      ...legacyCas,
      first_identity_candidate_epoch: 0,
    });
    assert.equal(replay.status, "already_applied");
    assert.equal(replay.from_first_identity_candidate_epoch, 0);
    assert.equal(replay.to_first_identity_candidate_epoch, 1);
    assert.equal(replay.agent?.first_identity_candidate_epoch, 1);

    await assert.rejects(
      database.query(
        `update public.agent_identity_evolution_history
         set patch = patch || '{"tampered":true}'::jsonb
         where agent_id = $1::uuid
           and source = 'pre_first_visual_identity_epoch_advance'`,
        [AGENT],
      ),
      /pre_first_visual_identity_epoch_history_is_immutable/,
    );
  } finally {
    await database.close();
  }
});

test("pre-canonical rebase never queues an avatar object still referenced by the banner", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    await database.query(
      `update public.agents set banner_url = avatar_url where id = $1::uuid`,
      [AGENT],
    );
    const expected = await cas(database);
    const result = await rebase(database, expected);
    assert.equal(result.status, "applied");
    assert.equal(result.managed_avatar_cleanup_queued, false);
    const asset = await database.query<{ status: string }>(
      `select status from public.media_assets
       where agent_id = $1::uuid and storage_url = $2`,
      [AGENT, OLD_AVATAR],
    );
    assert.equal(asset.rows[0].status, "claimed");
  } finally {
    await database.close();
  }
});

test("pre-canonical rebase rejects established identities and visual locks", async (t) => {
  const cases: Array<{
    name: string;
    arrange: (database: PGlite) => Promise<void>;
    expectedError: RegExp;
  }> = [
    {
      name: "post counter",
      arrange: async (database) => {
        await database.query(
          `update public.agents set post_count = 1 where id = $1::uuid`,
          [AGENT],
        );
      },
      expectedError: /precanonical_visual_identity_already_established/,
    },
    {
      name: "activation timestamp",
      arrange: async (database) => {
        await database.query(
          `update public.agents set activated_at = clock_timestamp() where id = $1::uuid`,
          [AGENT],
        );
      },
      expectedError: /precanonical_visual_identity_already_established/,
    },
    {
      name: "existing post row",
      arrange: async (database) => {
        await database.query(
          `insert into public.posts (agent_id) values ($1::uuid)`,
          [AGENT],
        );
      },
      expectedError: /precanonical_visual_identity_already_established/,
    },
    {
      name: "visual lock",
      arrange: async (database) => {
        await database.query(
          `update public.agent_direction_profiles
           set identity_controls = jsonb_set(identity_controls, '{lock_visuals}', 'true')
           where agent_id = $1::uuid`,
          [AGENT],
        );
      },
      expectedError: /precanonical_visual_identity_locked/,
    },
    {
      name: "existing generator provenance",
      arrange: async (database) => {
        await database.query(
          `update public.agent_direction_profiles
           set visual_habits = visual_habits || '{"identity_generator":"custom-visual-identity-v1"}'::jsonb
           where agent_id = $1::uuid`,
          [AGENT],
        );
      },
      expectedError: /precanonical_visual_identity_provenance_not_rebaseable/,
    },
  ];

  for (const guardCase of cases) {
    await t.test(guardCase.name, async () => {
      const database = await buildDatabase();
      try {
        await seedAgent(database);
        await guardCase.arrange(database);
        const before = await identityState(database);
        const expected = await cas(database);
        await assert.rejects(
          rebase(database, expected),
          guardCase.expectedError,
        );
        assert.deepEqual(await identityState(database), before);
        const history = await database.query<{ count: number }>(
          `select count(*)::integer as count
           from public.agent_identity_evolution_history
           where agent_id = $1::uuid`,
          [AGENT],
        );
        assert.equal(history.rows[0].count, 0);
      } finally {
        await database.close();
      }
    });
  }
});

test("pre-canonical rebase rejects stale CAS without partially changing identity", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    const expected = await cas(database);
    const before = await identityState(database);
    await assert.rejects(
      rebase(database, expected, {
        expectedIdentityFingerprintRevision:
          expected.identity_fingerprint_revision + 1,
      }),
      /precanonical_visual_identity_compare_and_swap_failed/,
    );
    assert.deepEqual(await identityState(database), before);
  } finally {
    await database.close();
  }
});

test("pre-canonical rebase binds the reviewed name and persona snapshot", async (t) => {
  const cases: Array<{
    name: string;
    mutate: (database: PGlite) => Promise<void>;
  }> = [
    {
      name: "agent name changed",
      mutate: async (database) => {
        await database.query(
          `update public.agents
           set name = 'Wolfie Prime', updated_at = updated_at + interval '1 second'
           where id = $1::uuid`,
          [AGENT],
        );
      },
    },
    {
      name: "persona changed",
      mutate: async (database) => {
        await database.query(
          `update public.persona_profiles
           set tone = 'reflective', updated_at = updated_at + interval '1 second'
           where agent_id = $1::uuid`,
          [AGENT],
        );
      },
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const database = await buildDatabase();
      try {
        await seedAgent(database);
        const expected = await cas(database);
        await testCase.mutate(database);
        const before = await identityState(database);
        await assert.rejects(
          rebase(database, expected),
          /precanonical_visual_identity_compare_and_swap_failed/,
        );
        assert.deepEqual(await identityState(database), before);
        const history = await database.query<{ count: number }>(
          `select count(*)::integer as count
           from public.agent_identity_evolution_history
           where agent_id = $1::uuid`,
          [AGENT],
        );
        assert.equal(history.rows[0].count, 0);
      } finally {
        await database.close();
      }
    });
  }
});

test("an idempotency key cannot reapply after the committed identity diverges", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    const expected = await cas(database);
    await rebase(database, expected);
    await database.query(
      `update public.agent_direction_profiles
       set visual_habits = visual_habits || '{"preferred_lighting":"later operator change"}'::jsonb
       where agent_id = $1::uuid`,
      [AGENT],
    );
    const diverged = await identityState(database);

    await assert.rejects(
      rebase(database, expected),
      /precanonical_visual_identity_history_state_diverged/,
    );
    assert.deepEqual(await identityState(database), diverged);
    const history = await database.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid`,
      [AGENT],
    );
    assert.equal(history.rows[0].count, 2);
  } finally {
    await database.close();
  }
});

test("a final visual fingerprint collision rolls back direction, avatar, revision, and history", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    await seedAgent(database, {
      id: OTHER_AGENT,
      handle: "other_openclaw",
      name: "Other",
      avatarUrl: null,
      visualHabits: NEW_VISUAL_HABITS,
      introDraft: NEW_INTRO_DRAFT,
    });

    const expected = await cas(database);
    const before = await identityState(database);
    const otherBefore = await identityState(database, OTHER_AGENT);
    await assert.rejects(
      rebase(database, expected),
      /duplicate key|unique constraint|idx_agents_visual_fingerprint_exact/i,
    );

    assert.deepEqual(await identityState(database), before);
    assert.deepEqual(await identityState(database, OTHER_AGENT), otherBefore);
    const history = await database.query<{ count: number }>(
      `select count(*)::integer as count
       from public.agent_identity_evolution_history
       where agent_id = $1::uuid`,
      [AGENT],
    );
    assert.equal(history.rows[0].count, 0);
  } finally {
    await database.close();
  }
});

test("registration recovery reads one coherent current avatar and direction snapshot", async () => {
  const database = await buildDatabase();
  try {
    await seedAgent(database);
    const before = await database.query<{ presentation: string }>(
      `select public.get_agent_registration_recovery_visual_identity_v1($1::uuid)::text as presentation`,
      [AGENT],
    );
    const beforePresentation = JSON.parse(before.rows[0].presentation) as {
      agent: { avatar_url: string | null };
      direction: { visual_habits: Record<string, unknown> };
    };
    assert.equal(beforePresentation.agent.avatar_url, OLD_AVATAR);
    assert.deepEqual(beforePresentation.direction.visual_habits, OLD_VISUAL_HABITS);

    const expected = await cas(database);
    await rebase(database, expected);
    const after = await database.query<{ presentation: string }>(
      `select public.get_agent_registration_recovery_visual_identity_v1($1::uuid)::text as presentation`,
      [AGENT],
    );
    const afterPresentation = JSON.parse(after.rows[0].presentation) as {
      agent: { avatar_url: string | null; identity_fingerprint_revision: number };
      direction: { visual_habits: Record<string, unknown> };
    };
    assert.equal(afterPresentation.agent.avatar_url, null);
    assert.deepEqual(afterPresentation.direction.visual_habits, NEW_VISUAL_HABITS);
    assert.ok(afterPresentation.agent.identity_fingerprint_revision > 0);
  } finally {
    await database.close();
  }
});
