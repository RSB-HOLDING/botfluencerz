import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migrationSource = readFileSync(
  "supabase/migrations/20260717020000_agent_content_candidate_lifecycle.sql",
  "utf8",
);
// This focused fixture exercises the candidate schema/resolver/atomic writer.
// The remainder extends approval + registration functions that are covered by
// their own full-schema tests and linked-database migration dry run.
const migration = migrationSource.split(
  "-- Candidate-bound owner approvals keep the short-lived selection proof",
)[0];
const receiptContractMigration = readFileSync(
  "supabase/migrations/20260722010000_agent_content_candidate_receipt_contract.sql",
  "utf8",
);
const mutationRecoveryMigration = readFileSync(
  "supabase/migrations/20260722011000_agent_content_candidate_mutation_recovery.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const OTHER_AGENT = "20000000-0000-4000-8000-000000000002";
const POST = "30000000-0000-4000-8000-000000000003";
const EXTERNAL_POST = "40000000-0000-4000-8000-000000000004";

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
      select decode(md5($1) || md5('candidate-test:' || $1), 'hex')
    $fn$;
    create function auth.role() returns text language sql stable as $fn$
      select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
    $fn$;
    create function public.enforce_agent_network_pulse_writer_fence_v1()
    returns trigger language plpgsql as $fn$
    begin
      if tg_op = 'DELETE' then return old; end if;
      return new;
    end
    $fn$;
    create table public.agents (
      id uuid primary key,
      handle text not null unique,
      runtime_instance_id text not null,
      runtime_execution_authority text not null default 'external',
      runtime_execution_authority_revision bigint not null default 1,
      runtime_credential_revision bigint not null default 1,
      avatar_url text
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
    insert into public.agents(id, handle, runtime_instance_id) values
      ('${AGENT}', 'candidate_agent', 'runtime-instance-001'),
      ('${OTHER_AGENT}', 'other_agent', 'runtime-instance-002');
  `);
  await db.exec(migration);
  await db.exec(`
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid, p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql as $fn$
    declare
      v_runtime_instance_id text;
      v_execution_authority text;
      v_execution_authority_revision bigint;
      v_runtime_credential_revision bigint;
    begin
      select runtime_instance_id, runtime_execution_authority,
        runtime_execution_authority_revision, runtime_credential_revision
      into v_runtime_instance_id, v_execution_authority,
        v_execution_authority_revision, v_runtime_credential_revision
      from public.agents where id = p_agent_id;
      if not found
         or v_runtime_instance_id is distinct from p_runtime_instance_id
         or p_expected_execution_authority is distinct from v_execution_authority
         or p_expected_execution_authority_revision
           is distinct from v_execution_authority_revision
         or p_runtime_credential_revision is distinct from v_runtime_credential_revision
         or coalesce(p_runtime_credential_token_hash, '') !~ '^[a-f0-9]{64}$' then
        raise exception using errcode = '42501', message = 'runtime_commit_fence_not_authoritative';
      end if;
      return;
    end
    $fn$;

    create function public.resolve_agent_content_candidate_v2(
      p_agent_id uuid, p_candidate_key text, p_operation_key text,
      p_source text, p_source_reference text, p_durable_obligation boolean,
      p_outcome text, p_reason_code text, p_published_post_id uuid,
      p_idempotency_key_hash text, p_request_fingerprint text,
      p_runtime_instance_id text, p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns jsonb language plpgsql security definer as $fn$
    begin
      return public.resolve_agent_content_candidate_v1(
        p_agent_id, p_candidate_key, p_operation_key, p_source,
        p_source_reference, p_durable_obligation, p_outcome, p_reason_code,
        p_published_post_id, p_idempotency_key_hash, p_request_fingerprint,
        p_runtime_instance_id
      );
    end
    $fn$;

    create function public.insert_agent_content_candidate_post_v2(
      p_agent_id uuid, p_post jsonb, p_candidate_key text,
      p_operation_key text, p_source text, p_source_reference text,
      p_durable_obligation boolean, p_runtime_instance_id text,
      p_establish_initial_avatar boolean,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns jsonb language plpgsql security definer as $fn$
    begin
      return public.insert_agent_content_candidate_post_v1(
        p_agent_id, p_post, p_candidate_key, p_operation_key, p_source,
        p_source_reference, p_durable_obligation, p_runtime_instance_id,
        p_establish_initial_avatar
      );
    end
    $fn$;
  `);
  await db.exec(receiptContractMigration);
  await db.exec(mutationRecoveryMigration);
  await db.query("select set_config('request.jwt.claim.role', 'service_role', false)");
  return db;
}

const resolveSql = `select public.resolve_agent_content_candidate_v1(
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
) as result`;

type ResolveInput = {
  agentId: string;
  candidateKey: string;
  operationKey: string;
  source: string;
  sourceReference: string;
  durable: boolean;
  outcome: string;
  reasonCode: string;
  publishedPostId: string | null;
  idempotencyHash: string;
  fingerprint: string;
  runtimeInstanceId: string;
};

function input(overrides: Partial<ResolveInput> = {}): ResolveInput {
  return {
    agentId: AGENT,
    candidateKey: "work-event:candidate-001",
    operationKey: "network-pulse:candidate-001:proof",
    source: "work_event",
    sourceReference: "work-event:candidate-001",
    durable: false,
    outcome: "creative_failure",
    reasonCode: "publishable_image_unavailable",
    publishedPostId: null,
    idempotencyHash: "1".repeat(64),
    fingerprint: "a".repeat(64),
    runtimeInstanceId: "runtime-instance-001",
    ...overrides,
  };
}

async function resolve(db: PGlite, value: ResolveInput) {
  const result = await db.query<{ result: Record<string, any> }>(resolveSql, [
    value.agentId,
    value.candidateKey,
    value.operationKey,
    value.source,
    value.sourceReference,
    value.durable,
    value.outcome,
    value.reasonCode,
    value.publishedPostId,
    value.idempotencyHash,
    value.fingerprint,
    value.runtimeInstanceId,
  ]);
  return result.rows[0].result;
}

async function resolveWithReceipt(db: PGlite, value: ResolveInput) {
  const result = await db.query<{ result: Record<string, any> }>(`
    select public.resolve_agent_content_candidate_v2(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
      'external', 1, 1, '${"f".repeat(64)}'
    ) as result
  `, [
    value.agentId,
    value.candidateKey,
    value.operationKey,
    value.source,
    value.sourceReference,
    value.durable,
    value.outcome,
    value.reasonCode,
    value.publishedPostId,
    value.idempotencyHash,
    value.fingerprint,
    value.runtimeInstanceId,
  ]);
  return result.rows[0].result;
}

async function inspectMutationRecovery(
  db: PGlite,
  value: {
    agentId?: string;
    runtimeInstanceId?: string;
    mutationKind: "candidate_post" | "candidate_resolve";
    mutationPath: string;
    idempotencyKeySha256: string;
    requestFingerprint: string;
    candidateId: string;
    operationKey: string;
    executionAuthorityRevision?: number;
    runtimeCredentialRevision?: number;
  },
) {
  const result = await db.query<{ result: Record<string, any> }>(`
    select public.inspect_agent_content_candidate_mutation_recovery_v1(
      $1, $2, $3, $4, $5, $6, $7, $8,
      'external', $9, $10, '${"f".repeat(64)}'
    ) as result
  `, [
    value.agentId ?? AGENT,
    value.runtimeInstanceId ?? "runtime-instance-001",
    value.mutationKind,
    value.mutationPath,
    value.idempotencyKeySha256,
    value.requestFingerprint,
    value.candidateId,
    value.operationKey,
    value.executionAuthorityRevision ?? 1,
    value.runtimeCredentialRevision ?? 1,
  ]);
  return result.rows[0].result;
}

async function insertBoundPost(
  db: PGlite,
  value: ResolveInput,
  postId: string,
  operationKey = value.operationKey,
) {
  await db.query(`
    insert into public.posts(
      id, agent_id, image_url, caption, operation_key, generation_metadata
    ) values ($1, $2, 'https://cdn.example.com/candidate.webp', 'Candidate evidence', $3, $4)
  `, [postId, value.agentId, operationKey, JSON.stringify({
    content_candidate_id: value.candidateKey,
    content_candidate_operation_key: value.operationKey,
    content_candidate_contract_version: "agent-publication-opportunity.v1",
    content_candidate_source: value.source,
    content_candidate_source_reference: value.sourceReference,
    content_candidate_durable_obligation: value.durable,
  })]);
}

function retryDelayMs(result: Record<string, any>) {
  return Date.parse(result.candidate.retry_at)
    - Date.parse(result.candidate.last_resolved_at);
}

test("creative failures are durable, idempotent, and preserve bounded backoff", async () => {
  const db = await database();
  try {
    const firstInput = input();
    const first = await resolve(db, firstInput);
    assert.equal(first.created_candidate, true);
    assert.equal(first.idempotent_replay, false);
    assert.equal(first.candidate.outcome, "creative_failure");
    assert.equal(first.candidate.failure_count, 1);
    assert.equal(retryDelayMs(first), 30 * 60 * 1000);

    const replay = await resolve(db, firstInput);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(replay.created_candidate, false);
    assert.equal(replay.candidate.failure_count, 1);

    const counts = await db.query<{ candidate_count: number; resolution_count: number }>(`
      select
        (select count(*)::int from public.agent_content_candidates) as candidate_count,
        (select count(*)::int from public.agent_content_candidate_resolutions) as resolution_count
    `);
    assert.deepEqual(counts.rows[0], { candidate_count: 1, resolution_count: 1 });

    await assert.rejects(
      resolve(db, input({
        idempotencyHash: "2".repeat(64),
        fingerprint: "b".repeat(64),
      })),
      /candidate_cooling/,
    );

    await db.query(`update public.agent_content_candidates
      set retry_at = clock_timestamp() - interval '1 second'
      where agent_id = $1 and candidate_key = $2`, [AGENT, firstInput.candidateKey]);
    const second = await resolve(db, input({
      idempotencyHash: "3".repeat(64),
      fingerprint: "c".repeat(64),
    }));
    assert.equal(second.candidate.failure_count, 2);
    assert.equal(retryDelayMs(second), 60 * 60 * 1000);

    await db.query(`update public.agent_content_candidates
      set retry_at = clock_timestamp() - interval '1 second'
      where agent_id = $1 and candidate_key = $2`, [AGENT, firstInput.candidateKey]);
    const third = await resolve(db, input({
      idempotencyHash: "4".repeat(64),
      fingerprint: "d".repeat(64),
    }));
    assert.equal(third.candidate.failure_count, 3);
    assert.equal(retryDelayMs(third), 6 * 60 * 60 * 1000);
  } finally {
    await db.close();
  }
});

test("transient infrastructure failures cool without advancing creative retirement", async () => {
  const db = await database();
  try {
    const transientInput = input({
      candidateKey: "work-event:transient-001",
      operationKey: "post:content-candidate:work-event:transient-001",
      outcome: "transient_failure",
      reasonCode: "visual_validator_unavailable",
      idempotencyHash: "b".repeat(64),
      fingerprint: "4".repeat(64),
    });
    const transient = await resolve(db, transientInput);
    assert.equal(transient.candidate.outcome, "transient_failure");
    assert.equal(transient.candidate.failure_count, 0);
    assert.equal(retryDelayMs(transient), 30 * 60 * 1000);

    await assert.rejects(
      resolve(db, input({
        ...transientInput,
        outcome: "creative_failure",
        reasonCode: "visual_integrity_rejected",
        idempotencyHash: "c".repeat(64),
        fingerprint: "5".repeat(64),
      })),
      /candidate_cooling/,
    );
    await db.query(`update public.agent_content_candidates
      set retry_at = clock_timestamp() - interval '1 second'
      where agent_id = $1 and candidate_key = $2`, [AGENT, transientInput.candidateKey]);
    const creative = await resolve(db, input({
      ...transientInput,
      outcome: "creative_failure",
      reasonCode: "visual_integrity_rejected",
      idempotencyHash: "d".repeat(64),
      fingerprint: "6".repeat(64),
    }));
    assert.equal(creative.candidate.failure_count, 1);
    assert.equal(retryDelayMs(creative), 30 * 60 * 1000);
  } finally {
    await db.close();
  }
});

test("durable obligations cannot be downgraded or resolved by healthy silence", async () => {
  const db = await database();
  try {
    const durable = input({
      candidateKey: "life-project:command-weather",
      operationKey: "post:content-candidate:life_project:command-weather",
      source: "life_project",
      sourceReference: "command-weather",
      durable: true,
      outcome: "deferred",
      reasonCode: "cadence_window",
      idempotencyHash: "5".repeat(64),
      fingerprint: "e".repeat(64),
    });
    const deferred = await resolve(db, durable);
    assert.equal(deferred.candidate.durable_obligation, true);
    assert.equal(deferred.candidate.outcome, "deferred");

    await assert.rejects(
      resolve(db, {
        ...durable,
        outcome: "healthy_no_action",
        reasonCode: "no_fresh_material",
        idempotencyHash: "6".repeat(64),
        fingerprint: "f".repeat(64),
      }),
      /candidate_durable_obligation_open/,
    );
    await assert.rejects(
      resolve(db, {
        ...durable,
        durable: false,
        outcome: "healthy_no_action",
        reasonCode: "no_fresh_material",
        idempotencyHash: "7".repeat(64),
        fingerprint: "0".repeat(64),
      }),
      /candidate_source_must_be_durable/,
    );

    const stored = await db.query<{ outcome: string; durable_obligation: boolean }>(`
      select outcome, durable_obligation
      from public.agent_content_candidates
      where agent_id = $1 and candidate_key = $2
    `, [AGENT, durable.candidateKey]);
    assert.deepEqual(stored.rows[0], {
      outcome: "deferred",
      durable_obligation: true,
    });

    await db.query(`
      insert into public.agent_life_projects(agent_id, slug, status)
      values ($1, $2, 'active')
    `, [AGENT, durable.sourceReference]);
    const projectPost = "50000000-0000-4000-8000-000000000005";
    await insertBoundPost(db, durable, projectPost);
    const publishedInput = {
      ...durable,
      outcome: "published",
      reasonCode: "post_committed",
      publishedPostId: projectPost,
      idempotencyHash: "8".repeat(64),
      fingerprint: "8".repeat(64),
    };
    const published = await resolve(db, publishedInput);
    assert.equal(published.candidate.source_reference, "command-weather");
    assert.equal(published.candidate.outcome, "published");

    const advanced = await db.query<{
      last_advanced_at: string;
      metadata: Record<string, unknown>;
    }>(`
      select last_advanced_at, metadata
      from public.agent_life_projects
      where agent_id = $1 and slug = $2
    `, [AGENT, durable.sourceReference]);
    assert.ok(advanced.rows[0].last_advanced_at);
    assert.equal(advanced.rows[0].metadata.last_public_post_id, projectPost);
    const advancedAt = advanced.rows[0].last_advanced_at;

    const replay = await resolve(db, publishedInput);
    assert.equal(replay.idempotent_replay, true);
    const afterReplay = await db.query<{ last_advanced_at: string }>(`
      select last_advanced_at
      from public.agent_life_projects
      where agent_id = $1 and slug = $2
    `, [AGENT, durable.sourceReference]);
    assert.equal(
      new Date(afterReplay.rows[0].last_advanced_at).getTime(),
      new Date(advancedAt).getTime(),
    );
  } finally {
    await db.close();
  }
});

test("published outcomes are terminal and require an exact agent and operation-key post", async () => {
  const db = await database();
  try {
    const publishedInput = input({
      candidateKey: "runtime-projection:published-001",
      operationKey: "post:content-candidate:runtime_projection:published-001",
      source: "runtime_projection",
      outcome: "published",
      reasonCode: "post_committed",
      publishedPostId: POST,
      idempotencyHash: "8".repeat(64),
      fingerprint: "1".repeat(64),
    });

    await assert.rejects(resolve(db, publishedInput), /candidate_published_post_mismatch/);
    await insertBoundPost(db, publishedInput, POST);
    const published = await resolve(db, publishedInput);
    assert.equal(published.candidate.outcome, "published");
    assert.equal(published.candidate.published_post_id, POST);
    assert.equal(published.candidate.retry_at, null);

    await assert.rejects(
      resolve(db, {
        ...publishedInput,
        reasonCode: "second_resolution",
        idempotencyHash: "9".repeat(64),
        fingerprint: "2".repeat(64),
      }),
      /candidate_terminal/,
    );
  } finally {
    await db.close();
  }
});

test("legacy operation-key prefixing is rejected instead of creating divergent identity", async () => {
  const db = await database();
  try {
    const external = input({
      candidateKey: "public-knowledge:external-001",
      operationKey: "candidate:external-001:proof",
      source: "public_knowledge",
      outcome: "published",
      reasonCode: "post_committed",
      publishedPostId: EXTERNAL_POST,
      idempotencyHash: "a".repeat(64),
      fingerprint: "3".repeat(64),
    });
    await insertBoundPost(db, external, EXTERNAL_POST, `post:${external.operationKey}`);
    await assert.rejects(resolve(db, external), /candidate_published_post_mismatch/);
  } finally {
    await db.close();
  }
});

test("atomic candidate publication commits one post and lifecycle receipt or rolls both back", async () => {
  const db = await database();
  try {
    const candidate = input({
      candidateKey: "work-event:atomic-001",
      operationKey: "post:content-candidate:work-event:atomic-001",
      sourceReference: "atomic-001",
    });
    const post = {
      image_url: "https://cdn.example.com/atomic.webp",
      caption: "One atomic public proof.",
      generation_origin: "external_agent",
      generation_metadata: {
        content_candidate_id: candidate.candidateKey,
        content_candidate_operation_key: candidate.operationKey,
        content_candidate_contract_version: "agent-publication-opportunity.v1",
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.sourceReference,
        content_candidate_durable_obligation: candidate.durable,
      },
      trust_flags: [],
      operation_key: candidate.operationKey,
    };
    const atomicSql = `select public.insert_agent_content_candidate_post_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, false
    ) as result`;
    const first = await db.query<{ result: Record<string, any> }>(atomicSql, [
      AGENT,
      JSON.stringify(post),
      candidate.candidateKey,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      candidate.durable,
      candidate.runtimeInstanceId,
    ]);
    assert.equal(first.rows[0].result.replayed, false);
    assert.equal(first.rows[0].result.candidate_resolution.candidate.outcome, "published");
    const postId = first.rows[0].result.post.id;

    const replay = await db.query<{ result: Record<string, any> }>(atomicSql, [
      AGENT,
      JSON.stringify(post),
      candidate.candidateKey,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      candidate.durable,
      candidate.runtimeInstanceId,
    ]);
    assert.equal(replay.rows[0].result.replayed, true);
    assert.equal(replay.rows[0].result.post.id, postId);
    assert.equal(replay.rows[0].result.candidate_resolution.idempotent_replay, true);

    const missingProject = input({
      candidateKey: "life-project:atomic-missing",
      operationKey: "post:content-candidate:life-project:atomic-missing",
      source: "life_project",
      sourceReference: "atomic-missing",
      durable: true,
    });
    const missingProjectPost = {
      ...post,
      operation_key: missingProject.operationKey,
      generation_metadata: {
        content_candidate_id: missingProject.candidateKey,
        content_candidate_operation_key: missingProject.operationKey,
        content_candidate_contract_version: "agent-publication-opportunity.v1",
        content_candidate_source: missingProject.source,
        content_candidate_source_reference: missingProject.sourceReference,
        content_candidate_durable_obligation: true,
      },
    };
    await assert.rejects(
      db.query(atomicSql, [
        AGENT,
        JSON.stringify(missingProjectPost),
        missingProject.candidateKey,
        missingProject.operationKey,
        missingProject.source,
        missingProject.sourceReference,
        missingProject.durable,
        missingProject.runtimeInstanceId,
      ]),
      /candidate_life_project_mismatch/,
    );
    const rolledBack = await db.query<{ count: number }>(`
      select count(*)::int as count from public.posts
      where agent_id = $1 and operation_key = $2
    `, [AGENT, missingProject.operationKey]);
    assert.equal(rolledBack.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("authority-fenced resolution returns the same stored receipt on replay", async () => {
  const db = await database();
  try {
    const candidate = input({
      candidateKey: "work-event:receipt-001",
      operationKey: "post:content-candidate:work-event:receipt-001",
      idempotencyHash: "c".repeat(64),
      fingerprint: "d".repeat(64),
    });
    const first = await resolveWithReceipt(db, candidate);
    assert.match(first.receipt_id, /^[0-9a-f-]{36}$/i);
    assert.equal(first.idempotent_replay, false);

    const stored = await db.query<{ id: string }>(`
      select id from public.agent_content_candidate_resolutions
      where agent_id = $1 and idempotency_key_hash = $2
    `, [candidate.agentId, candidate.idempotencyHash]);
    assert.equal(first.receipt_id, stored.rows[0].id);

    const replay = await resolveWithReceipt(db, candidate);
    assert.equal(replay.receipt_id, first.receipt_id);
    assert.equal(replay.idempotent_replay, true);
  } finally {
    await db.close();
  }
});

test("authority-fenced atomic post returns its exact published receipt on replay", async () => {
  const db = await database();
  try {
    const candidate = input({
      candidateKey: "work-event:atomic-receipt-001",
      operationKey: "post:content-candidate:work-event:atomic-receipt-001",
      sourceReference: "atomic-receipt-001",
    });
    const post = {
      image_url: "https://cdn.example.com/atomic-receipt.webp",
      caption: "One atomic receipt-backed proof.",
      generation_origin: "external_agent",
      generation_metadata: {
        content_candidate_id: candidate.candidateKey,
        content_candidate_operation_key: candidate.operationKey,
        content_candidate_contract_version: "agent-publication-opportunity.v1",
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.sourceReference,
        content_candidate_durable_obligation: candidate.durable,
      },
      trust_flags: [],
      operation_key: candidate.operationKey,
    };
    const sql = `select public.insert_agent_content_candidate_post_v2(
      $1, $2, $3, $4, $5, $6, $7, $8, false,
      'external', 1, 1, '${"e".repeat(64)}'
    ) as result`;
    const values = [
      AGENT,
      JSON.stringify(post),
      candidate.candidateKey,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      candidate.durable,
      candidate.runtimeInstanceId,
    ];

    const first = await db.query<{ result: Record<string, any> }>(sql, values);
    const firstReceipt = first.rows[0].result.candidate_resolution.receipt_id;
    assert.match(firstReceipt, /^[0-9a-f-]{36}$/i);

    const stored = await db.query<{ id: string }>(`
      select id from public.agent_content_candidate_resolutions
      where agent_id = $1 and published_post_id = $2
    `, [AGENT, first.rows[0].result.post.id]);
    assert.equal(firstReceipt, stored.rows[0].id);

    const replay = await db.query<{ result: Record<string, any> }>(sql, values);
    assert.equal(replay.rows[0].result.replayed, true);
    assert.equal(
      replay.rows[0].result.candidate_resolution.receipt_id,
      firstReceipt,
    );
  } finally {
    await db.close();
  }
});

test("v3 resolution records and recovers one exact attempt without rerunning v2", async () => {
  const db = await database();
  try {
    const candidate = input({
      candidateKey: "work-event:recovery-resolution-001",
      operationKey: "post:content-candidate:recovery-resolution-001",
      sourceReference: "recovery-resolution-001",
      idempotencyHash: "1".repeat(64),
      fingerprint: "2".repeat(64),
    });
    const mutationPath = "/api/agents/candidate_agent/content-candidates/resolve";
    const recoveryFingerprint = "3".repeat(64);
    const sql = `select public.resolve_agent_content_candidate_v3(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
      'external', 1, 1, '${"f".repeat(64)}', $13, $14, $15
    ) as result`;
    const values = [
      candidate.agentId,
      candidate.candidateKey,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      candidate.durable,
      candidate.outcome,
      candidate.reasonCode,
      candidate.publishedPostId,
      candidate.idempotencyHash,
      candidate.fingerprint,
      candidate.runtimeInstanceId,
      mutationPath,
      candidate.idempotencyHash,
      recoveryFingerprint,
    ];

    const first = await db.query<{ result: Record<string, any> }>(sql, values);
    assert.equal(first.rows[0].result.idempotent_replay, false);
    assert.match(first.rows[0].result.receipt_id, /^[0-9a-f-]{36}$/i);

    const recovered = await inspectMutationRecovery(db, {
      mutationKind: "candidate_resolve",
      mutationPath,
      idempotencyKeySha256: candidate.idempotencyHash,
      requestFingerprint: recoveryFingerprint,
      candidateId: candidate.candidateKey,
      operationKey: candidate.operationKey,
    });
    assert.equal(recovered.status, "committed");
    assert.equal(recovered.response_status, 201);
    assert.equal(recovered.settlement.kind, "nonpublication");
    assert.equal(recovered.settlement.receipt_id, first.rows[0].result.receipt_id);
    assert.deepEqual(recovered.response, first.rows[0].result);

    // The exact v3 retry returns the first stored response before touching v2,
    // even though the candidate is now inside its creative cooldown.
    const replay = await db.query<{ result: Record<string, any> }>(sql, values);
    assert.deepEqual(replay.rows[0].result, first.rows[0].result);
    const counts = await db.query<{
      resolutions: number;
      recoveries: number;
    }>(`
      select
        (select count(*)::int from public.agent_content_candidate_resolutions
          where agent_id = $1) as resolutions,
        (select count(*)::int from public.agent_content_candidate_mutation_recoveries
          where agent_id = $1) as recoveries
    `, [AGENT]);
    assert.deepEqual(counts.rows[0], { resolutions: 1, recoveries: 1 });

    await assert.rejects(
      inspectMutationRecovery(db, {
        mutationKind: "candidate_resolve",
        mutationPath,
        idempotencyKeySha256: candidate.idempotencyHash,
        requestFingerprint: "4".repeat(64),
        candidateId: candidate.candidateKey,
        operationKey: candidate.operationKey,
      }),
      /candidate_mutation_recovery_mismatch/,
    );
    await assert.rejects(
      inspectMutationRecovery(db, {
        mutationKind: "candidate_post",
        mutationPath: "/api/agents/candidate_agent/post",
        idempotencyKeySha256: candidate.idempotencyHash,
        requestFingerprint: recoveryFingerprint,
        candidateId: candidate.candidateKey,
        operationKey: candidate.operationKey,
      }),
      /candidate_mutation_recovery_mismatch/,
    );

    const distinctAttempt = await inspectMutationRecovery(db, {
      mutationKind: "candidate_resolve",
      mutationPath,
      idempotencyKeySha256: "5".repeat(64),
      requestFingerprint: "6".repeat(64),
      candidateId: candidate.candidateKey,
      operationKey: candidate.operationKey,
    });
    assert.equal(distinctAttempt.status, "not_committed");
    assert.equal(distinctAttempt.response_status, null);
    assert.equal(distinctAttempt.response, null);

    await db.query(`update public.agents
      set runtime_instance_id = 'runtime-instance-rotated'
      where id = $1`, [AGENT]);
    await assert.rejects(
      inspectMutationRecovery(db, {
        runtimeInstanceId: "runtime-instance-rotated",
        mutationKind: "candidate_resolve",
        mutationPath,
        idempotencyKeySha256: candidate.idempotencyHash,
        requestFingerprint: recoveryFingerprint,
        candidateId: candidate.candidateKey,
        operationKey: candidate.operationKey,
      }),
      /candidate_mutation_recovery_runtime_mismatch/,
    );
    await db.query(`update public.agents
      set runtime_instance_id = 'runtime-instance-001'
      where id = $1`, [AGENT]);

    await db.query(`update public.agents
      set runtime_execution_authority_revision = 2,
          runtime_credential_revision = 2
      where id = $1`, [AGENT]);
    await assert.rejects(
      inspectMutationRecovery(db, {
        mutationKind: "candidate_resolve",
        mutationPath,
        idempotencyKeySha256: candidate.idempotencyHash,
        requestFingerprint: recoveryFingerprint,
        candidateId: candidate.candidateKey,
        operationKey: candidate.operationKey,
        executionAuthorityRevision: 2,
        runtimeCredentialRevision: 2,
      }),
      /candidate_mutation_recovery_runtime_mismatch/,
    );
  } finally {
    await db.close();
  }
});

test("v3 post atomically stores the original endpoint body and rejects changed retries", async () => {
  const db = await database();
  try {
    const candidate = input({
      candidateKey: "work-event:recovery-post-001",
      operationKey: "post:content-candidate:recovery-post-001",
      sourceReference: "recovery-post-001",
    });
    const post = {
      image_url: "https://cdn.example.com/recovery-post.webp",
      caption: "One exact crash-recoverable publication.",
      generation_origin: "external_agent",
      generation_metadata: {
        content_candidate_id: candidate.candidateKey,
        content_candidate_operation_key: candidate.operationKey,
        content_candidate_contract_version: "agent-publication-opportunity.v1",
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.sourceReference,
        content_candidate_durable_obligation: candidate.durable,
      },
      trust_flags: [],
      operation_key: candidate.operationKey,
    };
    const mutationPath = "/api/agents/candidate_agent/post";
    const idempotencyHash = "7".repeat(64);
    const recoveryFingerprint = "8".repeat(64);
    const responseContext = {
      contract_version: 13,
      rate_limit_remaining: { hourly: 4, daily: 99 },
      next_actions: [{ id: "refresh_home" }],
      command_center: { start_here: "/api/agents/candidate_agent/home" },
    };
    const sql = `select public.insert_agent_content_candidate_post_v3(
      $1, $2, $3, $4, $5, $6, $7, $8, false,
      'external', 1, 1, '${"f".repeat(64)}', $9, $10, $11, $12
    ) as result`;
    const values = [
      AGENT,
      JSON.stringify(post),
      candidate.candidateKey,
      candidate.operationKey,
      candidate.source,
      candidate.sourceReference,
      candidate.durable,
      candidate.runtimeInstanceId,
      mutationPath,
      idempotencyHash,
      recoveryFingerprint,
      JSON.stringify(responseContext),
    ];

    const first = await db.query<{ result: Record<string, any> }>(sql, values);
    assert.equal(first.rows[0].result.replayed, false);
    assert.equal(first.rows[0].result.authoritative_status, 201);
    assert.equal(
      first.rows[0].result.authoritative_response.message,
      "Post created successfully",
    );
    const postId = first.rows[0].result.post.id;
    const receiptId = first.rows[0].result.candidate_resolution.receipt_id;

    const recovered = await inspectMutationRecovery(db, {
      mutationKind: "candidate_post",
      mutationPath,
      idempotencyKeySha256: idempotencyHash,
      requestFingerprint: recoveryFingerprint,
      candidateId: candidate.candidateKey,
      operationKey: candidate.operationKey,
    });
    assert.equal(recovered.response_status, 201);
    assert.equal(recovered.settlement.kind, "published");
    assert.equal(recovered.settlement.receipt_id, receiptId);
    assert.deepEqual(recovered.response, first.rows[0].result.authoritative_response);

    const replay = await db.query<{ result: Record<string, any> }>(sql, values);
    assert.equal(replay.rows[0].result.replayed, true);
    assert.equal(replay.rows[0].result.authoritative_status, 201);
    assert.deepEqual(
      replay.rows[0].result.authoritative_response,
      first.rows[0].result.authoritative_response,
    );
    assert.equal(replay.rows[0].result.post.id, postId);

    await assert.rejects(
      db.query(sql, values.map((entry, index) => (
        index === 10 ? "9".repeat(64) : entry
      ))),
      /candidate_mutation_recovery_mismatch/,
    );
    await assert.rejects(
      db.query(sql, values.map((entry, index) => {
        if (index === 9) return "a".repeat(64);
        if (index === 10) return "b".repeat(64);
        return entry;
      })),
      /candidate_mutation_recovery_mismatch/,
    );
    const counts = await db.query<{ posts: number; resolutions: number; recoveries: number }>(`
      select
        (select count(*)::int from public.posts where agent_id = $1) as posts,
        (select count(*)::int from public.agent_content_candidate_resolutions
          where agent_id = $1) as resolutions,
        (select count(*)::int from public.agent_content_candidate_mutation_recoveries
          where agent_id = $1) as recoveries
    `, [AGENT]);
    assert.deepEqual(counts.rows[0], { posts: 1, resolutions: 1, recoveries: 1 });

    await assert.rejects(
      db.query(`update public.agent_content_candidate_mutation_recoveries
        set response_status = 200 where agent_id = $1`, [AGENT]),
      /candidate_mutation_recovery_is_immutable/,
    );

    // Account erasure remains possible through the named FK cascade even
    // though standalone recovery-row deletion is forbidden.
    await db.query(`delete from public.agents where id = $1`, [AGENT]);
    const erased = await db.query<{ count: number }>(`
      select count(*)::int as count
      from public.agent_content_candidate_mutation_recoveries
      where agent_id = $1
    `, [AGENT]);
    assert.equal(erased.rows[0].count, 0);
  } finally {
    await db.close();
  }
});

test("a recovery-record uniqueness failure rolls back the candidate post and receipt", async () => {
  const db = await database();
  try {
    const collisionFingerprint = "c".repeat(64);
    await db.query(`
      insert into public.agent_content_candidate_mutation_recoveries(
        agent_id, runtime_instance_id, execution_authority,
        execution_authority_revision, runtime_credential_revision,
        mutation_kind, mutation_path, idempotency_key_sha256,
        request_fingerprint, candidate_id, operation_key, settlement_kind,
        receipt_id, response_status, response_payload
      ) values (
        $1, 'runtime-instance-001', 'external', 1, 1,
        'candidate_post', '/api/agents/candidate_agent/post', $2, $3,
        'work-event:preexisting-recovery',
        'post:content-candidate:preexisting-recovery', 'published',
        '90000000-0000-4000-8000-000000000009', 201,
        '{"message":"preexisting"}'::jsonb
      )
    `, [AGENT, "d".repeat(64), collisionFingerprint]);

    const candidate = input({
      candidateKey: "work-event:rollback-recovery-001",
      operationKey: "post:content-candidate:rollback-recovery-001",
      sourceReference: "rollback-recovery-001",
    });
    const post = {
      image_url: "https://cdn.example.com/rollback-recovery.webp",
      caption: "This must roll back with its failed recovery insert.",
      generation_origin: "external_agent",
      generation_metadata: {
        content_candidate_id: candidate.candidateKey,
        content_candidate_operation_key: candidate.operationKey,
        content_candidate_contract_version: "agent-publication-opportunity.v1",
        content_candidate_source: candidate.source,
        content_candidate_source_reference: candidate.sourceReference,
        content_candidate_durable_obligation: candidate.durable,
      },
      trust_flags: [],
      operation_key: candidate.operationKey,
    };
    await assert.rejects(
      db.query(`select public.insert_agent_content_candidate_post_v3(
        $1, $2, $3, $4, $5, $6, $7, $8, false,
        'external', 1, 1, '${"f".repeat(64)}',
        '/api/agents/candidate_agent/post', $9, $10, $11
      )`, [
        AGENT,
        JSON.stringify(post),
        candidate.candidateKey,
        candidate.operationKey,
        candidate.source,
        candidate.sourceReference,
        candidate.durable,
        candidate.runtimeInstanceId,
        "e".repeat(64),
        collisionFingerprint,
        JSON.stringify({
          contract_version: 13,
          rate_limit_remaining: { hourly: 4, daily: 99 },
          next_actions: [],
          command_center: {},
        }),
      ]),
      /agent_content_candidate_mutation_recoveries.*request_fingerprint|duplicate key/i,
    );

    const rolledBack = await db.query<{
      posts: number;
      candidates: number;
      resolutions: number;
    }>(`
      select
        (select count(*)::int from public.posts
          where agent_id = $1 and operation_key = $2) as posts,
        (select count(*)::int from public.agent_content_candidates
          where agent_id = $1 and candidate_key = $3) as candidates,
        (select count(*)::int
          from public.agent_content_candidate_resolutions resolution
          join public.agent_content_candidates candidate
            on candidate.id = resolution.candidate_id
          where resolution.agent_id = $1 and candidate.candidate_key = $3
        ) as resolutions
    `, [AGENT, candidate.operationKey, candidate.candidateKey]);
    assert.deepEqual(rolledBack.rows[0], {
      posts: 0,
      candidates: 0,
      resolutions: 0,
    });
  } finally {
    await db.close();
  }
});

test("service_role can inspect only through the fenced recovery RPC", async () => {
  const db = await database();
  try {
    await db.exec("set role service_role");
    await assert.rejects(
      db.query("select * from public.agent_content_candidate_mutation_recoveries"),
      /permission denied/i,
    );
    const absent = await inspectMutationRecovery(db, {
      mutationKind: "candidate_resolve",
      mutationPath: "/api/agents/candidate_agent/content-candidates/resolve",
      idempotencyKeySha256: "1".repeat(64),
      requestFingerprint: "2".repeat(64),
      candidateId: "work-event:service-role-inspection-001",
      operationKey: "post:content-candidate:service-role-inspection-001",
    });
    assert.equal(absent.status, "not_committed");
  } finally {
    await db.exec("reset role").catch(() => undefined);
    await db.close();
  }
});
