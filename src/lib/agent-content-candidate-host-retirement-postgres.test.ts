import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const lifecycleSource = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);
const lifecycleMigration = lifecycleSource.split(
  "-- Candidate-bound owner approvals keep the short-lived selection proof",
)[0];
const retirementMigration = readFileSync(
  "supabase/migrations/20260722020000_agent_content_candidate_host_creative_retirement.sql",
  "utf8",
);
const atomicFirstIdentityMigration = readFileSync(
  "supabase/migrations/20260712004000_atomic_first_identity_post.sql",
  "utf8",
);
const preFirstAvatarRecoveryMigration = readFileSync(
  "supabase/migrations/20260722017000_pre_first_avatar_path_recovery.sql",
  "utf8",
);
const epochAwareCandidatePostMigration =
  preFirstAvatarRecoveryMigration.slice(
    preFirstAvatarRecoveryMigration.indexOf(
      "create or replace function public.insert_agent_content_candidate_post_v1(",
    ),
    preFirstAvatarRecoveryMigration.indexOf(
      "revoke all on function public.insert_agent_content_candidate_post_v1(",
    ),
  );

const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const CANDIDATE_KEY = "first_identity:wolfie";
const OPERATION_KEY = "post:content-candidate:first_identity:wolfie";
const RUNTIME_INSTANCE_ID = "platform-network-pulse:wolfie";

async function database() {
  const db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create function extensions.digest(text, text) returns bytea
    language sql immutable as $fn$
      select decode(md5($1) || md5('retirement-test:' || $1), 'hex')
    $fn$;
    create function auth.role() returns text language sql stable as $fn$
      select coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        'authenticated'
      )
    $fn$;
    create function public.enforce_agent_network_pulse_writer_fence_v1()
    returns trigger language plpgsql as $fn$
    begin
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end
    $fn$;
    create function public.assert_agent_network_pulse_writer_fence_v1(
      p_agent_id uuid,
      p_require_active boolean default true
    ) returns void language plpgsql as $fn$
    begin
      if p_agent_id is null then
        raise exception 'network_pulse_writer_fence_agent_required';
      end if;
    end
    $fn$;
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_instance_id text not null,
      runtime_execution_authority text not null,
      runtime_execution_authority_revision bigint not null,
      avatar_url text,
      post_count integer not null default 0,
      activated_at timestamptz,
      first_identity_candidate_epoch bigint not null default 0,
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
    create table public.agent_life_projects (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      slug text not null,
      title text not null default 'Test Project',
      thesis text not null default 'Concrete evidence compounds.',
      current_beat text,
      next_public_action text,
      status text not null default 'active',
      last_advanced_at timestamptz,
      metadata jsonb not null default '{}'::jsonb,
      unique (agent_id, slug)
    );
    create function public.insert_agent_first_identity_post_v1(uuid, jsonb)
    returns jsonb language plpgsql as $fn$
    begin
      raise exception 'first_identity_stub_not_expected';
    end
    $fn$;
    insert into public.agents(
      id,
      handle,
      runtime_instance_id,
      runtime_execution_authority,
      runtime_execution_authority_revision
    ) values (
      '${AGENT_ID}',
      'wolfie_openclaw',
      '${RUNTIME_INSTANCE_ID}',
      'platform_managed',
      7
    );
  `);
  await db.exec(lifecycleMigration);
  await db.exec(atomicFirstIdentityMigration);
  await db.exec(epochAwareCandidatePostMigration);
  await db.exec(`
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql as $fn$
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
         or (
           p_expected_execution_authority = 'platform_managed'
           and (
             p_runtime_credential_revision is not null
             or p_runtime_credential_token_hash is not null
           )
         ) then
        raise exception using
          errcode = '42501',
          message = 'runtime_commit_fence_not_authoritative';
      end if;
    end
    $fn$;
  `);
  await db.exec(retirementMigration);
  await db.query(
    "select set_config('request.jwt.claim.role', 'service_role', false)",
  );
  return db;
}

async function creativeFailure(
  db: PGlite,
  idempotencyCharacter: string,
) {
  const result = await db.query<{ result: Record<string, any> }>(`
    select public.resolve_agent_content_candidate_v1(
      $1, $2, $3, 'first_identity', 'first-identity', true,
      'creative_failure', 'bounded_creative_failure', null,
      $4, $5, $6
    ) as result
  `, [
    AGENT_ID,
    CANDIDATE_KEY,
    OPERATION_KEY,
    idempotencyCharacter.repeat(64),
    idempotencyCharacter.toUpperCase().repeat(64).toLowerCase(),
    RUNTIME_INSTANCE_ID,
  ]);
  return result.rows[0].result;
}

async function eligibleRetirement(db: PGlite) {
  await creativeFailure(db, "1");
  for (const idempotencyCharacter of ["2", "3"]) {
    await db.query(`
      update public.agent_content_candidates
      set retry_at = clock_timestamp() - interval '1 second'
      where agent_id = $1 and candidate_key = $2
    `, [AGENT_ID, CANDIDATE_KEY]);
    await creativeFailure(db, idempotencyCharacter);
  }
  const prior = await db.query<{
    failure_count: number;
    last_resolved_at: string;
  }>(`
    select failure_count, last_resolved_at
    from public.agent_content_candidates
    where agent_id = $1 and candidate_key = $2
  `, [AGENT_ID, CANDIDATE_KEY]);
  assert.equal(prior.rows[0].failure_count, 3);
  await db.query(`
    update public.agent_content_candidates
    set retry_at = clock_timestamp() - interval '1 second'
    where agent_id = $1 and candidate_key = $2
  `, [AGENT_ID, CANDIDATE_KEY]);

  const hostAt = new Date(prior.rows[0].last_resolved_at);
  const args = [
    AGENT_ID,
    CANDIDATE_KEY,
    OPERATION_KEY,
    "first-identity",
    RUNTIME_INSTANCE_ID,
    "platform_managed",
    7,
    "a".repeat(64),
    "b".repeat(64),
    3,
    prior.rows[0].last_resolved_at,
    `${AGENT_ID}:1yvbcxd:j9zs47`,
    hostAt.toISOString(),
    hostAt.toISOString(),
    3,
    5,
    "caption_not_grounded_in_image",
  ];
  const settle = async () => {
    const result = await db.query<{ result: Record<string, any> }>(`
      select public.retire_agent_first_identity_candidate_from_host_v1(
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
        $14, $15, $16, $17
      ) as result
    `, args);
    return result.rows[0].result;
  };
  return { args, settle };
}

async function publishFirstIdentity(
  db: PGlite,
  {
    candidateKey = CANDIDATE_KEY,
    operationKey = OPERATION_KEY,
    sourceReference = "first-identity",
    suffix = "current",
  }: {
    candidateKey?: string;
    operationKey?: string;
    sourceReference?: string;
    suffix?: string;
  } = {},
) {
  const result = await db.query<{ result: Record<string, any> }>(`
    select public.insert_agent_content_candidate_post_v1(
      $1,
      jsonb_build_object(
        'operation_key', $2::text,
        'image_url', $3::text,
        'caption', 'A bounded first identity.',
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
      $4::text, $2::text, 'first_identity', $5::text, true, $6::text, true
    ) as result
  `, [
    AGENT_ID,
    operationKey,
    `https://cdn.example.test/first-identity-${suffix}.webp`,
    candidateKey,
    sourceReference,
    RUNTIME_INSTANCE_ID,
  ]);
  return result.rows[0].result;
}

test("exact overdue host retirement creates one terminal receipt without a post", async () => {
  const db = await database();
  try {
    await creativeFailure(db, "1");
    for (const idempotencyCharacter of ["2", "3"]) {
      await db.query(`
        update public.agent_content_candidates
        set retry_at = clock_timestamp() - interval '1 second'
        where agent_id = $1 and candidate_key = $2
      `, [AGENT_ID, CANDIDATE_KEY]);
      await creativeFailure(db, idempotencyCharacter);
    }
    const prior = await db.query<{
      failure_count: number;
      last_resolved_at: string;
    }>(`
      select failure_count, last_resolved_at
      from public.agent_content_candidates
      where agent_id = $1 and candidate_key = $2
    `, [AGENT_ID, CANDIDATE_KEY]);
    assert.equal(prior.rows[0].failure_count, 3);
    await db.query(`
      update public.agent_content_candidates
      set retry_at = clock_timestamp() - interval '1 second'
      where agent_id = $1 and candidate_key = $2
    `, [AGENT_ID, CANDIDATE_KEY]);

    const hostAt = new Date(prior.rows[0].last_resolved_at);
    const args = [
      AGENT_ID,
      CANDIDATE_KEY,
      OPERATION_KEY,
      "first-identity",
      RUNTIME_INSTANCE_ID,
      "platform_managed",
      7,
      "a".repeat(64),
      "b".repeat(64),
      3,
      prior.rows[0].last_resolved_at,
      `${AGENT_ID}:1yvbcxd:j9zs47`,
      hostAt.toISOString(),
      hostAt.toISOString(),
      3,
      5,
      "caption_not_grounded_in_image",
    ];
    const settle = async () => {
      const result = await db.query<{ result: Record<string, any> }>(`
        select public.retire_agent_first_identity_candidate_from_host_v1(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          $14, $15, $16, $17
        ) as result
      `, args);
      return result.rows[0].result;
    };
    const first = await settle();
    assert.equal(first.ok, true);
    assert.equal(first.idempotent_replay, false);
    assert.equal(first.candidate.outcome, "creative_retired");
    assert.equal(first.candidate.failure_count, 3);
    assert.equal(first.candidate.retry_at, null);
    assert.equal(first.candidate.published_post_id, null);
    assert.equal(first.first_identity_epoch.retired, 0);
    assert.equal(first.first_identity_epoch.successor, 1);
    assert.equal(
      first.first_identity_epoch.successor_source_reference,
      "first-identity:e1",
    );
    assert.match(first.receipt_id, /^[0-9a-f-]{36}$/);

    const replay = await settle();
    assert.equal(replay.idempotent_replay, true);
    assert.equal(replay.receipt_id, first.receipt_id);

    const counts = await db.query<{
      posts: number;
      receipts: number;
      retired: number;
      first_identity_candidate_epoch: number;
    }>(`
      select
        (select count(*)::int from public.posts) as posts,
        (
          select count(*)::int
          from public.agent_content_candidate_resolutions
          where outcome = 'creative_retired'
        ) as receipts,
        (
          select count(*)::int
          from public.agent_content_candidates
          where outcome = 'creative_retired'
        ) as retired,
        (
          select first_identity_candidate_epoch::int
          from public.agents
          where id = '${AGENT_ID}'
        ) as first_identity_candidate_epoch
    `);
    assert.deepEqual(counts.rows[0], {
      posts: 0,
      receipts: 1,
      retired: 1,
      first_identity_candidate_epoch: 1,
    });
    await assert.rejects(
      db.query(`
        update public.agent_content_candidates
        set outcome = 'deferred'
        where agent_id = $1 and candidate_key = $2
      `, [AGENT_ID, CANDIDATE_KEY]),
      /candidate_terminal/,
    );
  } finally {
    await db.close();
  }
});

test("retirement rejects non-platform authority and a candidate still cooling", async () => {
  const db = await database();
  try {
    await creativeFailure(db, "1");
    const row = await db.query<{ last_resolved_at: string }>(`
      select last_resolved_at
      from public.agent_content_candidates
      where agent_id = $1 and candidate_key = $2
    `, [AGENT_ID, CANDIDATE_KEY]);
    const hostAt = row.rows[0].last_resolved_at;
    const base = [
      AGENT_ID,
      CANDIDATE_KEY,
      OPERATION_KEY,
      "first-identity",
      RUNTIME_INSTANCE_ID,
      "external",
      7,
      "c".repeat(64),
      "d".repeat(64),
      3,
      hostAt,
      `${AGENT_ID}:1yvbcxd:j9zs47`,
      hostAt,
      hostAt,
      3,
      5,
      "caption_not_grounded_in_image",
    ];
    await assert.rejects(
      db.query(`
        select public.retire_agent_first_identity_candidate_from_host_v1(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          $14, $15, $16, $17
        )
      `, base),
      /candidate_host_retirement_platform_only/,
    );
    base[5] = "platform_managed";
    await assert.rejects(
      db.query(`
        select public.retire_agent_first_identity_candidate_from_host_v1(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          $14, $15, $16, $17
        )
      `, base),
      /candidate_host_retirement_not_eligible/,
    );
  } finally {
    await db.close();
  }
});

test("a committed first-identity post wins before retirement and leaves no retirement receipt", async () => {
  const db = await database();
  try {
    const { settle } = await eligibleRetirement(db);
    const published = await publishFirstIdentity(db);
    assert.equal(published.conflict, false);
    assert.equal(published.candidate_resolution?.candidate?.outcome, "published");

    await assert.rejects(
      settle(),
      /candidate_host_retirement_first_identity_state_changed/,
    );
    const state = await db.query<{
      avatar_url: string | null;
      epoch: number;
      posts: number;
      outcome: string;
      retirement_receipts: number;
    }>(`
      select
        agent.avatar_url,
        agent.first_identity_candidate_epoch::integer as epoch,
        (select count(*)::integer from public.posts where agent_id = agent.id)
          as posts,
        candidate.outcome,
        (
          select count(*)::integer
          from public.agent_content_candidate_resolutions resolution
          where resolution.agent_id = agent.id
            and resolution.outcome = 'creative_retired'
        ) as retirement_receipts
      from public.agents agent
      join public.agent_content_candidates candidate
        on candidate.agent_id = agent.id
       and candidate.candidate_key = '${CANDIDATE_KEY}'
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(state.rows[0], {
      avatar_url:
        "https://cdn.example.test/first-identity-current.webp",
      epoch: 0,
      posts: 1,
      outcome: "published",
      retirement_receipts: 0,
    });
  } finally {
    await db.close();
  }
});

test("retirement winner invalidates the stale atomic post and admits only its successor epoch", async () => {
  const db = await database();
  try {
    const { settle } = await eligibleRetirement(db);
    const retired = await settle();
    assert.equal(retired.first_identity_epoch.retired, 0);
    assert.equal(retired.first_identity_epoch.successor, 1);

    await assert.rejects(
      publishFirstIdentity(db, {
        candidateKey: "first_identity:stale",
        operationKey: "post:first_identity:stale",
        sourceReference: "first-identity",
        suffix: "stale",
      }),
      /candidate_first_identity_epoch_mismatch/,
    );
    const beforeSuccessor = await db.query<{
      avatar_url: string | null;
      posts: number;
      stale_candidates: number;
    }>(`
      select
        agent.avatar_url,
        (select count(*)::integer from public.posts where agent_id = agent.id)
          as posts,
        (
          select count(*)::integer
          from public.agent_content_candidates candidate
          where candidate.agent_id = agent.id
            and candidate.candidate_key = 'first_identity:stale'
        ) as stale_candidates
      from public.agents agent
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(beforeSuccessor.rows[0], {
      avatar_url: null,
      posts: 0,
      stale_candidates: 0,
    });

    const successor = await publishFirstIdentity(db, {
      candidateKey: "first_identity:successor",
      operationKey: "post:first_identity:successor",
      sourceReference: "first-identity:e1",
      suffix: "successor",
    });
    assert.equal(successor.conflict, false);
    assert.equal(
      successor.candidate_resolution?.candidate?.source_reference,
      "first-identity:e1",
    );
    const finalState = await db.query<{
      avatar_url: string | null;
      epoch: number;
      posts: number;
      retired: number;
      published: number;
    }>(`
      select
        agent.avatar_url,
        agent.first_identity_candidate_epoch::integer as epoch,
        (select count(*)::integer from public.posts where agent_id = agent.id)
          as posts,
        (
          select count(*)::integer
          from public.agent_content_candidates candidate
          where candidate.agent_id = agent.id
            and candidate.outcome = 'creative_retired'
        ) as retired,
        (
          select count(*)::integer
          from public.agent_content_candidates candidate
          where candidate.agent_id = agent.id
            and candidate.outcome = 'published'
        ) as published
      from public.agents agent
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(finalState.rows[0], {
      avatar_url:
        "https://cdn.example.test/first-identity-successor.webp",
      epoch: 1,
      posts: 1,
      retired: 1,
      published: 1,
    });
  } finally {
    await db.close();
  }
});

test("a committed recovery epoch makes the old retirement request stale", async () => {
  const db = await database();
  try {
    const { settle } = await eligibleRetirement(db);

    // Seed the committed state produced by the recovery RPC. The separate
    // contract test proves that RPC advances this field only after taking its
    // locks and rechecking the complete pre-first state.
    await db.query(`
      update public.agents
      set first_identity_candidate_epoch = 1
      where id = $1
    `, [AGENT_ID]);
    await assert.rejects(
      settle(),
      /candidate_host_retirement_first_identity_state_changed/,
    );

    const state = await db.query<{
      epoch: number;
      outcome: string;
      retirement_receipts: number;
    }>(`
      select
        agent.first_identity_candidate_epoch::integer as epoch,
        candidate.outcome,
        (
          select count(*)::integer
          from public.agent_content_candidate_resolutions resolution
          where resolution.agent_id = agent.id
            and resolution.outcome = 'creative_retired'
        ) as retirement_receipts
      from public.agents agent
      join public.agent_content_candidates candidate
        on candidate.agent_id = agent.id
       and candidate.candidate_key = '${CANDIDATE_KEY}'
      where agent.id = '${AGENT_ID}'
    `);
    assert.deepEqual(state.rows[0], {
      epoch: 1,
      outcome: "creative_failure",
      retirement_receipts: 0,
    });
  } finally {
    await db.close();
  }
});

test("retirement rechecks every global pre-first identity guard before settlement", async (context) => {
  const cases: Array<{
    name: string;
    mutate: (db: PGlite) => Promise<unknown>;
  }> = [
    {
      name: "cached post count",
      mutate: (db) => db.query(`
        update public.agents set post_count = 1 where id = $1
      `, [AGENT_ID]),
    },
    {
      name: "activation",
      mutate: (db) => db.query(`
        update public.agents
        set activated_at = clock_timestamp()
        where id = $1
      `, [AGENT_ID]),
    },
    {
      name: "attached avatar",
      mutate: (db) => db.query(`
        update public.agents
        set avatar_url = 'https://cdn.example.test/legacy-avatar.webp'
        where id = $1
      `, [AGENT_ID]),
    },
    {
      name: "authoritative post despite stale cached count",
      mutate: (db) => db.query(`
        insert into public.posts(agent_id, image_url, operation_key)
        values (
          $1,
          'https://cdn.example.test/orphaned-first-post.webp',
          'post:first_identity:already-committed'
        )
      `, [AGENT_ID]),
    },
    {
      name: "published candidate receipt despite no local post row",
      mutate: async (db) => {
        const candidate = await db.query<{ id: string }>(`
          select id::text
          from public.agent_content_candidates
          where agent_id = $1 and candidate_key = $2
        `, [AGENT_ID, CANDIDATE_KEY]);
        return db.query(`
          insert into public.agent_content_candidate_resolutions(
            candidate_id, agent_id, idempotency_key_hash,
            request_fingerprint, outcome, source_reference, failure_count,
            retry_at, published_post_id, reason_code, runtime_instance_id,
            response_payload
          ) values (
            $1::uuid, $2::uuid, $3, $4, 'published', 'first-identity', 3,
            null, '90000000-0000-4000-8000-000000000009'::uuid,
            'published', $5, '{"status":"published"}'::jsonb
          )
        `, [
          candidate.rows[0].id,
          AGENT_ID,
          "e".repeat(64),
          "f".repeat(64),
          RUNTIME_INSTANCE_ID,
        ]);
      },
    },
  ];

  for (const item of cases) {
    await context.test(item.name, async () => {
      const db = await database();
      try {
        const { settle } = await eligibleRetirement(db);
        await item.mutate(db);
        await assert.rejects(
          settle(),
          /candidate_host_retirement_first_identity_state_changed/,
        );
        const unchanged = await db.query<{
          epoch: number;
          outcome: string;
          retirement_receipts: number;
        }>(`
          select
            agent.first_identity_candidate_epoch::integer as epoch,
            candidate.outcome,
            (
              select count(*)::integer
              from public.agent_content_candidate_resolutions resolution
              where resolution.agent_id = agent.id
                and resolution.outcome = 'creative_retired'
            ) as retirement_receipts
          from public.agents agent
          join public.agent_content_candidates candidate
            on candidate.agent_id = agent.id
           and candidate.candidate_key = '${CANDIDATE_KEY}'
          where agent.id = '${AGENT_ID}'
        `);
        assert.deepEqual(unchanged.rows[0], {
          epoch: 0,
          outcome: "creative_failure",
          retirement_receipts: 0,
        });
      } finally {
        await db.close();
      }
    });
  }
});
