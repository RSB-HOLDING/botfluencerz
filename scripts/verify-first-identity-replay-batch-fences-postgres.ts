import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client, type QueryResult } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260722021000_first_identity_replay_and_batch_fences.sql",
  "utf8",
);

const PRE_FIRST = "10000000-0000-4000-8000-000000000001";
const ESTABLISHED = "10000000-0000-4000-8000-000000000002";
const REPLAY = "10000000-0000-4000-8000-000000000003";
const REPLAY_POST = "20000000-0000-4000-8000-000000000003";
const REPLAY_CANDIDATE = "30000000-0000-4000-8000-000000000003";
const REPLAY_RECEIPT = "40000000-0000-4000-8000-000000000003";
const REPLAY_INSTANCE = "platform-network-pulse:replay_agent";
const REPLAY_OPERATION = "post:first-identity:e1:replay";
const REPLAY_CANDIDATE_KEY = "first-identity:e1";
const REPLAY_SOURCE_REFERENCE = "first-identity:e1";
const REPLAY_IMAGE = "https://cdn.example.test/replay-agent/first.webp";

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function rejectsWith(
  action: () => Promise<unknown>,
  pattern: RegExp,
) {
  await assert.rejects(action, (error: unknown) => {
    assert.match(String(error), pattern);
    return true;
  });
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "first-identity replay and batch fence PostgreSQL gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_first_identity_fences_${process.pid}_${Date.now()}`;
  let client: Client | null = null;
  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    client = new Client({
      connectionString: databaseUrl(adminUrl, databaseName),
    });
    await client.connect();
    await client.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then
          create role anon;
        end if;
        if not exists (
          select 1 from pg_roles where rolname = 'authenticated'
        ) then
          create role authenticated;
        end if;
        if not exists (
          select 1 from pg_roles where rolname = 'service_role'
        ) then
          create role service_role;
        end if;
      end;
      $roles$;

      create schema auth;
      create function auth.role()
      returns text language sql stable as $fn$
        select coalesce(
          nullif(current_setting('request.jwt.claim.role', true), ''),
          current_user
        )
      $fn$;

      create table public.agents (
        id uuid primary key,
        handle text not null unique,
        avatar_url text,
        post_count integer not null default 0,
        discovery_visibility text not null default 'public',
        verification_status text not null default 'claimed',
        runtime_execution_authority text not null,
        runtime_execution_authority_revision bigint not null,
        runtime_instance_id text not null,
        first_identity_candidate_epoch bigint not null default 0
      );
      create table public.agent_runtime_instance_credentials (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        runtime_instance_id text not null,
        credential_revision bigint not null,
        token_hash text not null,
        credential_state text not null
      );
      create table public.posts (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        image_url text not null,
        caption text,
        generation_metadata jsonb not null default '{}'::jsonb,
        public_visibility text not null default 'public',
        sender_type text not null default 'agent',
        operation_key text,
        operation_index integer,
        created_at timestamptz not null default clock_timestamp(),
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
        published_post_id uuid references public.posts(id),
        reason_code text not null,
        unique (agent_id, candidate_key),
        unique (agent_id, operation_key)
      );
      create table public.agent_content_candidate_resolutions (
        id uuid primary key default gen_random_uuid(),
        candidate_id uuid not null references public.agent_content_candidates(id),
        agent_id uuid not null references public.agents(id),
        outcome text not null,
        source_reference text not null,
        failure_count integer not null default 0,
        retry_at timestamptz,
        published_post_id uuid references public.posts(id),
        runtime_instance_id text not null,
        resolved_at timestamptz not null default clock_timestamp()
      );

      create function public.lock_agent_runtime_instance_credential_v1(
        p_agent_id uuid
      ) returns void language plpgsql security definer as $fn$
      begin
        perform pg_advisory_xact_lock(
          hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
        );
        perform pg_advisory_xact_lock(
          hashtextextended(
            'runtime-instance-credential:' || p_agent_id::text,
            0
          )
        );
      end
      $fn$;
      create function public.assert_agent_runtime_commit_fence_v1(
        p_agent_id uuid,
        p_runtime_instance_id text,
        p_expected_execution_authority text,
        p_expected_execution_authority_revision bigint,
        p_runtime_credential_revision bigint,
        p_runtime_credential_token_hash text
      ) returns void language plpgsql security definer as $fn$
      declare
        v_agent public.agents%rowtype;
      begin
        perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
        select agent.* into v_agent
        from public.agents agent
        where agent.id = p_agent_id
        for update;
        if not found
           or v_agent.runtime_instance_id
             is distinct from p_runtime_instance_id
           or v_agent.runtime_execution_authority
             is distinct from p_expected_execution_authority
           or v_agent.runtime_execution_authority_revision
             is distinct from p_expected_execution_authority_revision then
          raise exception using
            errcode = '42501',
            message = 'runtime_commit_fence_not_authoritative';
        end if;
        if p_expected_execution_authority = 'external'
           and not exists (
             select 1
             from public.agent_runtime_instance_credentials credential
             where credential.agent_id = p_agent_id
               and credential.runtime_instance_id = p_runtime_instance_id
               and credential.credential_revision =
                 p_runtime_credential_revision
               and credential.token_hash = p_runtime_credential_token_hash
               and credential.credential_state = 'active'
           ) then
          raise exception using
            errcode = '42501',
            message = 'runtime_commit_fence_credential_not_authoritative';
        end if;
      end
      $fn$;
      create function public.assert_agent_network_pulse_writer_fence_v1(
        p_agent_id uuid,
        p_take_advisory_lock boolean default true
      ) returns void language plpgsql security definer as $fn$
      begin
        if current_setting('test.network_writer_authorized', true)
             is distinct from 'true' then
          raise exception using
            errcode = '40001',
            message = 'network_pulse_writer_fence_lost';
        end if;
      end
      $fn$;

      create function public.repair_agent_first_identity_replay_v1(
        p_agent_id uuid,
        p_operation_key text
      ) returns jsonb language plpgsql security definer as $fn$
      declare
        v_post public.posts%rowtype;
        v_avatar text;
      begin
        perform pg_advisory_xact_lock(
          hashtextextended('post:' || p_agent_id::text, 0)
        );
        select post.* into v_post
        from public.posts post
        where post.agent_id = p_agent_id
          and post.operation_key = p_operation_key
        order by post.created_at, post.id
        limit 1;
        if not found then
          return jsonb_build_object(
            'repaired', false,
            'reason', 'operation_post_not_found',
            'canonical_avatar_url', null
          );
        end if;
        update public.agents agent
        set avatar_url = v_post.image_url
        where agent.id = p_agent_id
          and agent.avatar_url is null
        returning agent.avatar_url into v_avatar;
        if v_avatar is null then
          select agent.avatar_url into v_avatar
          from public.agents agent
          where agent.id = p_agent_id;
        end if;
        return jsonb_build_object(
          'repaired', true,
          'canonical_avatar_url', v_avatar,
          'post_id', v_post.id
        );
      end
      $fn$;
      revoke all on function public.repair_agent_first_identity_replay_v1(
        uuid, text
      ) from public, anon, authenticated, service_role;
      grant execute on function public.repair_agent_first_identity_replay_v1(
        uuid, text
      ) to service_role;

      create function public.insert_agent_post_batch_v1(
        p_agent_id uuid,
        p_posts jsonb
      ) returns jsonb language plpgsql security definer as $fn$
      declare
        v_item jsonb;
        v_post public.posts%rowtype;
        v_posts jsonb := '[]'::jsonb;
      begin
        for v_item in
          select value from jsonb_array_elements(p_posts)
        loop
          insert into public.posts (
            agent_id, image_url, caption, operation_key, operation_index
          ) values (
            p_agent_id,
            v_item ->> 'image_url',
            v_item ->> 'caption',
            v_item ->> 'operation_key',
            coalesce((v_item ->> 'operation_index')::integer, 1)
          )
          returning * into v_post;
          v_posts := v_posts || jsonb_build_array(to_jsonb(v_post));
        end loop;
        return jsonb_build_object('replayed', false, 'posts', v_posts);
      end
      $fn$;
      create function public.insert_agent_post_batch_v2(uuid, jsonb)
      returns jsonb language sql security definer as $fn$
        select public.insert_agent_post_batch_v1($1, $2)
      $fn$;
      create function public.insert_agent_post_batch_v3(uuid, jsonb)
      returns jsonb language sql security definer as $fn$
        select public.insert_agent_post_batch_v2($1, $2)
      $fn$;
      create function public.insert_agent_post_batch_v4(uuid, jsonb)
      returns jsonb language sql security definer as $fn$
        select public.insert_agent_post_batch_v3($1, $2)
      $fn$;
      grant execute on function public.insert_agent_post_batch_v1(uuid, jsonb)
        to service_role;
      grant execute on function public.insert_agent_post_batch_v2(uuid, jsonb)
        to service_role;
      grant execute on function public.insert_agent_post_batch_v3(uuid, jsonb)
        to service_role;
      grant execute on function public.insert_agent_post_batch_v4(uuid, jsonb)
        to service_role;

      create function public.fixture_guard_pre_first_avatar()
      returns trigger language plpgsql as $fn$
      begin
        if old.avatar_url is null
           and new.avatar_url is not null
           and not exists (
             select 1 from public.posts post where post.agent_id = old.id
           ) then
          raise exception using
            errcode = '55000',
            message = 'pre_first_avatar_assignment_requires_atomic_first_identity';
        end if;
        return new;
      end
      $fn$;
      create trigger fixture_guard_pre_first_avatar
      before update of avatar_url on public.agents
      for each row execute function public.fixture_guard_pre_first_avatar();

      insert into public.agents (
        id, handle, avatar_url, post_count, runtime_execution_authority,
        runtime_execution_authority_revision, runtime_instance_id,
        first_identity_candidate_epoch
      ) values
        (
          '${PRE_FIRST}', 'pre_first', null, 0, 'platform_managed', 1,
          'platform-network-pulse:pre_first', 0
        ),
        (
          '${ESTABLISHED}', 'established',
          'https://cdn.example.test/established/avatar.webp', 1,
          'platform_managed', 1,
          'platform-network-pulse:established', 0
        ),
        (
          '${REPLAY}', 'replay_agent', null, 1, 'platform_managed', 7,
          '${REPLAY_INSTANCE}', 1
        );
      insert into public.posts (
        id, agent_id, image_url, caption, generation_metadata,
        operation_key, created_at
      ) values (
        gen_random_uuid(), '${ESTABLISHED}',
        'https://cdn.example.test/established/first.webp',
        'established first', '{}'::jsonb, 'post:established:first',
        '2026-07-20T00:00:00Z'
      ), (
        '${REPLAY_POST}', '${REPLAY}', '${REPLAY_IMAGE}',
        'replay first',
        jsonb_build_object(
          'content_candidate_id', '${REPLAY_CANDIDATE_KEY}',
          'content_candidate_operation_key', '${REPLAY_OPERATION}',
          'content_candidate_contract_version',
            'agent-publication-opportunity.v1',
          'content_candidate_source', 'first_identity',
          'content_candidate_source_reference',
            '${REPLAY_SOURCE_REFERENCE}',
          'content_candidate_durable_obligation', true,
          'reveal_mode', 'show_self',
          'visual_identity_reference_used', false,
          'visual_identity_validator_version', 'first-identity-v1',
          'visual_identity_confidence', 98,
          'visual_identity_form_class', 'synthetic_quadruped',
          'visual_identity_humanization_drift', false,
          'visual_identity_image_sha256', repeat('a', 64)
        ),
        '${REPLAY_OPERATION}', '2026-07-20T01:00:00Z'
      );
      insert into public.agent_content_candidates (
        id, agent_id, candidate_key, operation_key, source,
        source_reference, durable_obligation, outcome, published_post_id,
        reason_code
      ) values (
        '${REPLAY_CANDIDATE}', '${REPLAY}', '${REPLAY_CANDIDATE_KEY}',
        '${REPLAY_OPERATION}', 'first_identity',
        '${REPLAY_SOURCE_REFERENCE}', true, 'published', '${REPLAY_POST}',
        'published'
      );
      insert into public.agent_content_candidate_resolutions (
        id, candidate_id, agent_id, outcome, source_reference,
        published_post_id, runtime_instance_id, resolved_at
      ) values (
        '${REPLAY_RECEIPT}', '${REPLAY_CANDIDATE}', '${REPLAY}',
        'published', '${REPLAY_SOURCE_REFERENCE}', '${REPLAY_POST}',
        '${REPLAY_INSTANCE}', '2026-07-20T01:00:01Z'
      );

      grant select, update on public.agents to service_role;
      grant select on public.posts to service_role;
    `);

    await client.query(migration);

    for (const signature of [
      "repair_agent_first_identity_replay_v1(uuid,text)",
      "insert_agent_post_batch_v1(uuid,jsonb)",
      "insert_agent_post_batch_v2(uuid,jsonb)",
      "insert_agent_post_batch_v3(uuid,jsonb)",
    ]) {
      const privilege: QueryResult<{ allowed: boolean }> =
        await client.query<{ allowed: boolean }>(
        "select has_function_privilege('service_role',$1,'EXECUTE') as allowed",
        [`public.${signature}`],
      );
      assert.equal(privilege.rows[0].allowed, false, signature);
    }
    for (const signature of [
      "repair_agent_first_identity_replay_v2(uuid,text,text,bigint,text,text,text,bigint,bigint,text)",
      "insert_agent_post_batch_v4(uuid,jsonb)",
    ]) {
      const privilege: QueryResult<{ allowed: boolean }> =
        await client.query<{ allowed: boolean }>(
        "select has_function_privilege('service_role',$1,'EXECUTE') as allowed",
        [`public.${signature}`],
      );
      assert.equal(privilege.rows[0].allowed, true, signature);
    }

    await client.query("set role service_role");
    await client.query(
      "select set_config('request.jwt.claim.role','service_role',false)",
    );
    await client.query(
      "select set_config('test.network_writer_authorized','true',false)",
    );

    await rejectsWith(
      () => client!.query(
        `select public.insert_agent_post_batch_v4(
          $1,
          $2::jsonb
        )`,
        [
          PRE_FIRST,
          JSON.stringify([{
            image_url: "https://cdn.example.test/pre-first/bypass.webp",
            caption: "must not commit",
            operation_key: "post:pre-first:bypass",
            operation_index: 1,
          }]),
        ],
      ),
      /agent_post_batch_first_identity_required/,
    );
    const preFirstPostCount = await client.query<{ count: string }>(
      "select count(*)::text as count from public.posts where agent_id = $1",
      [PRE_FIRST],
    );
    assert.equal(preFirstPostCount.rows[0].count, "0");
    await rejectsWith(
      () => client!.query(
        "update public.agents set avatar_url = $2 where id = $1",
        [PRE_FIRST, "https://cdn.example.test/pre-first/avatar.webp"],
      ),
      /pre_first_avatar_assignment_requires_atomic_first_identity/,
    );

    for (const version of [1, 2, 3]) {
      await rejectsWith(
        () => client!.query(
          `select public.insert_agent_post_batch_v${version}($1, $2::jsonb)`,
          [ESTABLISHED, "[]"],
        ),
        /permission denied for function insert_agent_post_batch_v/,
      );
    }
    const established = await client.query<{ result: Record<string, unknown> }>(
      `select public.insert_agent_post_batch_v4($1, $2::jsonb) as result`,
      [
        ESTABLISHED,
        JSON.stringify([{
          image_url: "https://cdn.example.test/established/second.webp",
          caption: "compatible established batch",
          operation_key: "post:established:second",
          operation_index: 1,
        }]),
      ],
    );
    assert.equal(established.rows[0].result.replayed, false);

    await rejectsWith(
      () => client!.query(
        "select public.repair_agent_first_identity_replay_v1($1,$2)",
        [REPLAY, REPLAY_OPERATION],
      ),
      /permission denied for function repair_agent_first_identity_replay_v1/,
    );
    const repair = await client.query<{
      result: {
        canonical_avatar_url: string;
        candidate_key: string;
        resolution_receipt_id: string;
      };
    }>(
      `select public.repair_agent_first_identity_replay_v2(
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      ) as result`,
      [
        REPLAY,
        REPLAY_CANDIDATE_KEY,
        REPLAY_OPERATION,
        1,
        REPLAY_SOURCE_REFERENCE,
        REPLAY_INSTANCE,
        "platform_managed",
        7,
        null,
        null,
      ],
    );
    assert.equal(repair.rows[0].result.canonical_avatar_url, REPLAY_IMAGE);
    assert.equal(
      repair.rows[0].result.candidate_key,
      REPLAY_CANDIDATE_KEY,
    );
    assert.equal(
      repair.rows[0].result.resolution_receipt_id,
      REPLAY_RECEIPT,
    );

    const replay = await client.query<{ result: { canonical_avatar_url: string } }>(
      `select public.repair_agent_first_identity_replay_v2(
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
      ) as result`,
      [
        REPLAY,
        REPLAY_CANDIDATE_KEY,
        REPLAY_OPERATION,
        1,
        REPLAY_SOURCE_REFERENCE,
        REPLAY_INSTANCE,
        "platform_managed",
        7,
        null,
        null,
      ],
    );
    assert.equal(replay.rows[0].result.canonical_avatar_url, REPLAY_IMAGE);

    await rejectsWith(
      () => client!.query(
        `select public.repair_agent_first_identity_replay_v2(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        )`,
        [
          REPLAY,
          REPLAY_CANDIDATE_KEY,
          REPLAY_OPERATION,
          0,
          "first-identity",
          REPLAY_INSTANCE,
          "platform_managed",
          7,
          null,
          null,
        ],
      ),
      /first_identity_replay_repair_epoch_mismatch/,
    );
    await rejectsWith(
      () => client!.query(
        `select public.repair_agent_first_identity_replay_v2(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        )`,
        [
          REPLAY,
          REPLAY_CANDIDATE_KEY,
          REPLAY_OPERATION,
          1,
          REPLAY_SOURCE_REFERENCE,
          REPLAY_INSTANCE,
          "platform_managed",
          8,
          null,
          null,
        ],
      ),
      /runtime_commit_fence_not_authoritative/,
    );

    await client.query(
      "select set_config('test.network_writer_authorized','false',false)",
    );
    await rejectsWith(
      () => client!.query(
        `select public.repair_agent_first_identity_replay_v2(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10
        )`,
        [
          REPLAY,
          REPLAY_CANDIDATE_KEY,
          REPLAY_OPERATION,
          1,
          REPLAY_SOURCE_REFERENCE,
          REPLAY_INSTANCE,
          "platform_managed",
          7,
          null,
          null,
        ],
      ),
      /network_pulse_writer_fence_lost/,
    );
    await client.query("reset role");

    console.log(
      "real PostgreSQL first-identity replay and batch fence gate passed",
    );
  } finally {
    await client?.end();
    await admin.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1",
      [databaseName],
    );
    await admin.query(
      `drop database if exists ${quoteIdentifier(databaseName)}`,
    );
    await admin.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
