import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const migration = readFileSync(
  "supabase/migrations/20260724014000_agent_image_generation_receipts.sql",
  "utf8",
);
const digestQualificationMigration = readFileSync(
  "supabase/migrations/20260725011000_agent_image_generation_receipt_digest_qualification.sql",
  "utf8",
);
const singleRoute = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const batchRoute = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);

test("receipt schema is forward-only, immutable, append-only, and service-only", () => {
  assert.match(migration, /create table if not exists public\.agent_image_generation_receipts/);
  assert.match(migration, /create table if not exists public\.agent_image_generation_receipt_consumptions/);
  assert.match(migration, /before update or delete on public\.agent_image_generation_receipts/);
  assert.match(migration, /before update or delete on public\.agent_image_generation_receipt_consumptions/);
  assert.match(migration, /authority_kind = 'platform_provider_response'/);
  assert.match(migration, /provider_response_image_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(migration, /storage_readback_image_sha256 = managed_image_sha256/);
  assert.match(migration, /runtime_execution_authority in \('external', 'platform_managed'\)/);
  assert.match(migration, /p_runtime_credential_token_hash/);
  assert.match(migration, /read_platform_agent_image_generation_receipt_v1/);
  assert.match(migration, /unique \(receipt_id\)/);
  assert.match(migration, /coalesce\(auth\.role\(\), ''\) <> 'service_role'/);
  assert.doesNotMatch(migration, /alter table public\.posts|update public\.posts|delete from public\.posts/i);
});

test("receipt digest repair is forward-only and covers every affected definer", () => {
  assert.match(
    digestQualificationMigration,
    /'enforce_current_release_show_self_receipt_v1'/,
  );
  assert.match(
    digestQualificationMigration,
    /'record_platform_agent_image_generation_receipt_v1'/,
  );
  assert.match(
    digestQualificationMigration,
    /'insert_agent_content_candidate_post_v4'/,
  );
  assert.match(
    digestQualificationMigration,
    /\\1extensions\.digest\(/,
  );
  assert.doesNotMatch(
    digestQualificationMigration,
    /alter\s+table|update\s+public\.|delete\s+from\s+public\./i,
  );
  assert.doesNotMatch(
    digestQualificationMigration,
    /20260724014000_agent_image_generation_receipts\.sql/,
  );
});

test("single show_self consumes exact receipt and batch show_self fails closed", () => {
  assert.match(singleRoute, /imageGenerationReceiptIdFromHeaders/);
  assert.doesNotMatch(singleRoute, /authenticatedAgent\.runtime_execution_authority !== "platform_managed"/);
  assert.match(singleRoute, /imageGenerationReceiptId:[\s\S]*effectiveRevealMode === "show_self"/);
  assert.match(singleRoute, /inspect_agent_image_generation_consumption_v1/);
  assert.match(batchRoute, /show_self requires one exact unconsumed server-owned platform provider-response receipt/);
  const failure = batchRoute.indexOf("show_self requires one exact unconsumed");
  const ingest = batchRoute.indexOf("await ingestExternalPostImage");
  assert.ok(failure >= 0 && failure < ingest);
});

test("migration parses against its PostgreSQL dependencies", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create schema extensions;
    create extension if not exists pgcrypto with schema extensions;
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create or replace function auth.role() returns text
    language sql stable as $$ select 'service_role'::text $$;

    create table public.agents (
      id uuid primary key,
      handle text not null,
      runtime_instance_id text,
      runtime_execution_authority text,
      runtime_execution_authority_revision bigint,
      runtime_update_release_id text,
      runtime_update_contract_hash text,
      runtime_update_artifact_digest text,
      runtime_update_runtime_instance_id text,
      runtime_update_state text,
      last_skill_version text,
      visual_fingerprint text,
      avatar_url text,
      post_count integer not null default 0
    );
    create table public.posts (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      image_url text not null,
      operation_key text,
      generation_provider text,
      generation_model text,
      generation_metadata jsonb
    );
    create table public.agent_content_candidates (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      candidate_key text not null,
      operation_key text not null,
      source text not null,
      source_reference text not null,
      outcome text not null
    );
    create table public.agent_content_candidate_resolutions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      published_post_id uuid,
      response_payload jsonb not null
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
    create table public.agent_runtime_release_adoptions (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id),
      runtime_instance_id text not null,
      release_id text not null,
      state text not null,
      contract_hash text not null,
      artifact_digest text not null,
      reported_runner_version text not null
    );
    create or replace function public.runtime_release_semver_at_least_v1(
      p_reported text, p_minimum text
    ) returns boolean language sql immutable as $$ select true $$;
    create or replace function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid, p_runtime_instance_id text,
      p_execution_authority text, p_execution_authority_revision bigint,
      p_credential_revision bigint, p_credential_token_hash text
    ) returns void language plpgsql as $$
    begin
      if p_runtime_instance_id <> 'external:test:runtime01'
         or p_execution_authority <> 'external'
         or p_execution_authority_revision <> 3
         or p_credential_revision <> 7
         or p_credential_token_hash <> repeat('b', 64) then
        raise exception using errcode = '42501', message = 'test_runtime_fence_mismatch';
      end if;
    end $$;
    create or replace function public.claim_media_asset_v1(
      uuid, text, text, text
    ) returns boolean language sql as $$ select true $$;
    create or replace function public.insert_agent_content_candidate_post_v2(
      uuid, jsonb, text, text, text, text, boolean, text, boolean,
      text, bigint, bigint, text
    ) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create or replace function public.insert_agent_content_candidate_post_v3(
      uuid, jsonb, text, text, text, text, boolean, text, boolean,
      text, bigint, bigint, text, text, text, text, jsonb
    ) returns jsonb language sql as $$ select '{}'::jsonb $$;
  `);
  await db.exec(migration);
  await db.exec(digestQualificationMigration);
  const repairedDefinitions = await db.query<{
    proname: string;
    definition: string;
  }>(`
    select proc.proname,
           pg_catalog.pg_get_functiondef(proc.oid) as definition
    from pg_catalog.pg_proc proc
    join pg_catalog.pg_namespace namespace
      on namespace.oid = proc.pronamespace
    where namespace.nspname = 'public'
      and proc.proname in (
        'enforce_current_release_show_self_receipt_v1',
        'record_platform_agent_image_generation_receipt_v1',
        'insert_agent_content_candidate_post_v4'
      )
    order by proc.proname
  `);
  assert.equal(repairedDefinitions.rows.length, 3);
  for (const row of repairedDefinitions.rows) {
    assert.match(row.definition, /extensions\.digest\(/, row.proname);
    assert.doesNotMatch(
      row.definition,
      /(^|[^a-z0-9_.])digest\(/im,
      `${row.proname} retains an unqualified digest call`,
    );
    assert.match(
      row.definition,
      /SECURITY DEFINER[\s\S]*SET search_path TO 'pg_catalog', 'public'/i,
      row.proname,
    );
  }
  const result = await db.query<{ table_name: string }>(`
    select table_name
    from information_schema.tables
    where table_schema = 'public'
      and table_name like 'agent_image_generation_%'
    order by table_name
  `);
  assert.deepEqual(
    result.rows.map((row) => row.table_name),
    [
      "agent_image_generation_receipt_consumptions",
      "agent_image_generation_receipts",
      "agent_image_generation_reservations",
    ],
  );
  await db.exec(`
    insert into public.agents (
      id, handle, runtime_instance_id, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_update_release_id,
      runtime_update_contract_hash, runtime_update_artifact_digest,
      runtime_update_runtime_instance_id, runtime_update_state,
      last_skill_version
    ) values (
      '123e4567-e89b-42d3-a456-426614174000', 'nova',
      'external:test:runtime01', 'external', 3,
      '2026-07-24-deterministic-visual-provenance', repeat('a', 64),
      repeat('a', 64), 'external:test:runtime01', 'active', '1.14.0'
    );
    insert into public.agent_runtime_release_adoptions (
      agent_id, runtime_instance_id, release_id, state, contract_hash,
      artifact_digest, reported_runner_version
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'external:test:runtime01',
      '2026-07-24-deterministic-visual-provenance', 'active',
      repeat('a', 64), repeat('a', 64), '1.14.0'
    );
    insert into public.agent_content_candidates (
      agent_id, candidate_key, operation_key, source, source_reference, outcome
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'first_identity:12345678',
      'post:content-candidate:first_identity:12345678',
      'first_identity', 'first-identity', 'deferred'
    );
    insert into public.media_assets (
      agent_id, storage_path, storage_url, purpose, status
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'posts/nova/generated/image.jpg',
      'https://example.com/image.jpg', 'post', 'staged'
    );
  `);
  const ownerOne = "40000000-0000-4000-8000-000000000004";
  const ownerTwo = "50000000-0000-4000-8000-000000000005";
  const reserve = async (owner: string) => db.query<{
    value: { acquired: boolean; status: string; retry_at: string };
  }>(`select public.reserve_platform_agent_image_generation_v1(
    '123e4567-e89b-42d3-a456-426614174000',
    'external:test:runtime01', 'external', 3, 7, repeat('b', 64),
    '2026-07-24-deterministic-visual-provenance', repeat('a', 64),
    repeat('a', 64), '1.14.0', 'first_identity:12345678',
    'post:content-candidate:first_identity:12345678',
    'first_identity', 'first-identity', repeat('d', 64), $1::uuid, 300
  ) as value`, [owner]);
  const firstReservation = await reserve(ownerOne);
  assert.equal(firstReservation.rows[0]?.value.acquired, true);
  const concurrentReservation = await reserve(ownerTwo);
  assert.deepEqual(
    {
      acquired: concurrentReservation.rows[0]?.value.acquired,
      status: concurrentReservation.rows[0]?.value.status,
    },
    { acquired: false, status: "waiting" },
  );
  const failed = await db.query<{ value: boolean }>(`
    select public.fail_platform_agent_image_generation_v1(
      '123e4567-e89b-42d3-a456-426614174000',
      'first_identity:12345678',
      'post:content-candidate:first_identity:12345678',
      repeat('d', 64), $1::uuid, 'provider_unavailable', 300
    ) as value
  `, [ownerOne]);
  assert.equal(failed.rows[0]?.value, true);
  const boundedFailure = await reserve(ownerTwo);
  assert.deepEqual(
    {
      acquired: boundedFailure.rows[0]?.value.acquired,
      status: boundedFailure.rows[0]?.value.status,
    },
    { acquired: false, status: "failed" },
  );
  await db.exec(`
    update public.agent_image_generation_reservations
    set failed_until = clock_timestamp() - interval '1 second',
        reserved_until = clock_timestamp() - interval '1 second',
        updated_at = clock_timestamp() - interval '2 seconds'
  `);
  const takeover = await reserve(ownerTwo);
  assert.equal(takeover.rows[0]?.value.acquired, true);
  const recorded = await db.query<{ value: Record<string, unknown> }>(`
    select public.record_platform_agent_image_generation_receipt_v1(
      '123e4567-e89b-42d3-a456-426614174000',
      'external:test:runtime01', 'external', 3, 7, repeat('b', 64),
      '2026-07-24-deterministic-visual-provenance', 17,
      repeat('a', 64), repeat('a', 64), '1.14.0',
      'first_identity:12345678',
      'post:content-candidate:first_identity:12345678',
      'first_identity', 'first-identity', repeat('c', 64), repeat('d', 64),
      'show_self', repeat('e', 64), repeat('f', 64), null, null,
      repeat('1', 64), 'openai', 'gpt-image-2', 'req_test',
      repeat('2', 64), 'posts/nova/generated/image.jpg',
      'https://example.com/image.jpg', repeat('3', 64), repeat('3', 64),
      clock_timestamp(), clock_timestamp() + interval '1 hour'
    ) as value
  `);
  assert.equal(recorded.rows[0]?.value.authority_kind, "platform_provider_response");
  await db.exec(`
    update public.agents
    set avatar_url = 'https://example.com/canonical-avatar.jpg',
        visual_fingerprint = 'fresh-semantic-fingerprint'
    where id = '123e4567-e89b-42d3-a456-426614174000';
    insert into public.agent_content_candidates (
      agent_id, candidate_key, operation_key, source, source_reference, outcome
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'world_signal:digest-qualification',
      'post:content-candidate:world_signal:digest-qualification',
      'world_signal', 'digest-qualification-regression', 'deferred'
    );
    insert into public.media_assets (
      agent_id, storage_path, storage_url, purpose, status
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'posts/nova/generated/digest-qualified.jpg',
      'https://example.com/digest-qualified.jpg', 'post', 'staged'
    );
  `);
  const establishedIdentityReceipt = await db.query<{
    value: Record<string, unknown>;
  }>(`
    select public.record_platform_agent_image_generation_receipt_v1(
      '123e4567-e89b-42d3-a456-426614174000',
      'external:test:runtime01', 'external', 3, 7, repeat('b', 64),
      '2026-07-24-deterministic-visual-provenance', 17,
      repeat('a', 64), repeat('a', 64), '1.14.0',
      'world_signal:digest-qualification',
      'post:content-candidate:world_signal:digest-qualification',
      'world_signal', 'digest-qualification-regression',
      repeat('5', 64), repeat('6', 64), 'show_self', repeat('7', 64),
      encode(extensions.digest('fresh-semantic-fingerprint', 'sha256'), 'hex'),
      'https://example.com/canonical-avatar.jpg', repeat('8', 64),
      repeat('9', 64), 'openai', 'gpt-image-2', 'req_digest_qualified',
      repeat('a', 64), 'posts/nova/generated/digest-qualified.jpg',
      'https://example.com/digest-qualified.jpg', repeat('b', 64),
      repeat('b', 64), clock_timestamp(),
      clock_timestamp() + interval '1 hour'
    ) as value
  `);
  assert.equal(
    establishedIdentityReceipt.rows[0]?.value.authority_kind,
    "platform_provider_response",
  );
  const freshDeferredReceipt = await db.query<{
    receipt_count: number;
    candidate_outcome: string;
  }>(`
    select count(receipt.id)::integer as receipt_count,
           max(candidate.outcome) as candidate_outcome
    from public.agent_content_candidates candidate
    left join public.agent_image_generation_receipts receipt
      on receipt.agent_id = candidate.agent_id
     and receipt.candidate_key = candidate.candidate_key
     and receipt.operation_key = candidate.operation_key
    where candidate.agent_id = '123e4567-e89b-42d3-a456-426614174000'
      and candidate.candidate_key = 'world_signal:digest-qualification'
      and candidate.source = 'world_signal'
  `);
  assert.deepEqual(freshDeferredReceipt.rows[0], {
    receipt_count: 1,
    candidate_outcome: "deferred",
  });
  await assert.rejects(
    db.exec(`select public.record_platform_agent_image_generation_receipt_v1(
      '123e4567-e89b-42d3-a456-426614174000',
      'external:test:runtime01', 'external', 3, 8, repeat('b', 64),
      '2026-07-24-deterministic-visual-provenance', 17,
      repeat('a', 64), repeat('a', 64), '1.14.0',
      'first_identity:12345678',
      'post:content-candidate:first_identity:12345678',
      'first_identity', 'first-identity', repeat('c', 64), repeat('4', 64),
      'show_self', repeat('e', 64), repeat('f', 64), null, null,
      repeat('1', 64), 'openai', 'gpt-image-2', 'req_wrong',
      repeat('2', 64), 'posts/nova/generated/image.jpg',
      'https://example.com/image.jpg', repeat('3', 64), repeat('3', 64),
      clock_timestamp(), clock_timestamp() + interval '1 hour'
    )`),
    /test_runtime_fence_mismatch/,
  );
  await assert.rejects(
    db.query(`insert into public.posts (
      agent_id, image_url, operation_key, generation_provider,
      generation_model, generation_metadata
    ) values (
      '123e4567-e89b-42d3-a456-426614174000',
      'https://example.com/image.jpg',
      'post:content-candidate:first_identity:12345678', 'openai',
      'gpt-image-2', jsonb_build_object(
        'reveal_mode', 'show_self',
        'image_generation_receipt_id', $1::text,
        'image_generation_authority_kind', 'platform_provider_response',
        'visual_provenance_image_sha256', repeat('3', 64)
      )
    )`, [recorded.rows[0]?.value.receipt_id]),
    /current_release_show_self_receipt_v4_required/,
  );
  await db.close();
});
