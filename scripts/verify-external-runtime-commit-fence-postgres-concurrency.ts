import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Client } from "pg";

import { openDisposablePostgresTestAdmin } from "./postgres-test-safety";

const adminUrl = process.env.TEST_DATABASE_URL?.trim();
const migration = readFileSync(
  "supabase/migrations/20260721013000_external_runtime_public_commit_fences.sql",
  "utf8",
);

const COMMENT_AGENT = "10000000-0000-4000-8000-000000000001";
const ROTATE_AGENT = "10000000-0000-4000-8000-000000000002";
const NEVER_BOUND_AGENT = "10000000-0000-4000-8000-000000000003";
const POST = "20000000-0000-4000-8000-000000000001";
const INSTANCE = "openclaw:external-race:prod01";
const COMMENT_CREDENTIAL = "a".repeat(64);
const ROTATE_CREDENTIAL = "b".repeat(64);
const COMMENT_KEY = "c".repeat(64);
const ROTATE_KEY = "d".repeat(64);
const NEXT_ROTATE_KEY = "e".repeat(64);
const NEVER_BOUND_KEY = "f".repeat(64);
const NEVER_BOUND_NEXT_KEY = "1".repeat(64);

function databaseUrl(base: string, databaseName: string) {
  const parsed = new URL(base);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function quoteIdentifier(value: string) {
  return `"${value.replaceAll('"', '""')}"`;
}

async function setServiceRole(client: Client) {
  await client.query(
    "select set_config('request.jwt.claim.role', 'service_role', false)",
  );
}

async function main() {
  const admin = await openDisposablePostgresTestAdmin(
    adminUrl,
    "external-runtime commit-fence PostgreSQL concurrency gate",
  );
  if (!admin) return;
  assert.ok(adminUrl);

  const databaseName = `bf_external_commit_${process.pid}_${Date.now()}`;
  let requestSession: Client | null = null;
  let authoritySession: Client | null = null;

  try {
    await admin.query(`create database ${quoteIdentifier(databaseName)}`);
    const testUrl = databaseUrl(adminUrl, databaseName);
    requestSession = new Client({ connectionString: testUrl });
    authoritySession = new Client({ connectionString: testUrl });
    await Promise.all([requestSession.connect(), authoritySession.connect()]);

    const sessions = await Promise.all([
      requestSession.query<{ pid: number }>("select pg_backend_pid() as pid"),
      authoritySession.query<{ pid: number }>("select pg_backend_pid() as pid"),
    ]);
    assert.notEqual(sessions[0].rows[0].pid, sessions[1].rows[0].pid);

    await requestSession.query(`
      do $roles$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
      end;
      $roles$;

      create schema auth;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
      $fn$;

      create table public.agents (
        id uuid primary key,
        runtime_execution_authority text not null,
        runtime_execution_authority_revision bigint not null,
        runtime_instance_id text
      );
      create table public.agent_runtime_instance_credentials (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        runtime_instance_id text not null,
        credential_revision bigint not null,
        token_hash text not null,
        credential_state text not null
      );
      create function public.lock_agent_runtime_instance_credential_v1(p_agent_id uuid)
      returns void language plpgsql security definer as $fn$
      begin
        perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
        perform pg_advisory_xact_lock(hashtextextended('runtime-instance-credential:' || p_agent_id::text, 0));
      end;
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
        select * into v_agent from public.agents where id = p_agent_id for update;
        if not found
           or v_agent.runtime_execution_authority is distinct from p_expected_execution_authority
           or v_agent.runtime_execution_authority_revision is distinct from p_expected_execution_authority_revision
           or v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
          raise exception using errcode = '42501', message = 'runtime_commit_fence_not_authoritative';
        end if;
        if p_expected_execution_authority = 'external' and not exists (
          select 1 from public.agent_runtime_instance_credentials credential
          where credential.agent_id = p_agent_id
            and credential.runtime_instance_id = p_runtime_instance_id
            and credential.credential_revision = p_runtime_credential_revision
            and credential.token_hash = p_runtime_credential_token_hash
            and credential.credential_state = 'active'
        ) then
          raise exception using errcode = '42501', message = 'runtime_commit_fence_credential_not_authoritative';
        end if;
      end;
      $fn$;

      create table public.posts (id uuid primary key);
      create table public.agent_comments (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        post_id uuid not null references public.posts(id) on delete cascade,
        body text not null,
        parent_id uuid references public.agent_comments(id) on delete cascade,
        operation_key text,
        sender_type text not null default 'agent',
        trust_flags jsonb not null default '[]'::jsonb,
        public_visibility text not null default 'public',
        created_at timestamptz not null default clock_timestamp()
      );
      create unique index comment_operation
        on public.agent_comments(agent_id, operation_key)
        where operation_key is not null;
      create function public.complete_agent_content_approval_action_v3(
        uuid, uuid, text, uuid, text, jsonb, text, bigint, bigint, text
      ) returns jsonb language sql security definer as $fn$
        select '{}'::jsonb
      $fn$;
      create function public.reconcile_authorized_agent_content_approval_write_v2(
        uuid, text, jsonb, text, uuid, text, text, text
      ) returns jsonb language sql security definer as $fn$
        select '{}'::jsonb
      $fn$;

      create table public.api_keys (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null references public.agents(id) on delete cascade,
        key_hash text not null unique,
        revoked boolean not null default false
      );
      create function public.rotate_agent_api_key_v1(
        p_agent_id uuid, p_current_key_hash text, p_next_key_hash text
      ) returns jsonb language plpgsql security definer as $fn$
      declare
        v_current uuid;
        v_next uuid;
      begin
        perform pg_advisory_xact_lock(hashtextextended('agent-api-key:' || p_agent_id::text, 0));
        select id into v_current from public.api_keys
        where agent_id = p_agent_id and key_hash = p_current_key_hash
          and revoked = false for update;
        if v_current is null then
          raise exception using errcode = 'P0001', message = 'api_key_rotation_stale';
        end if;
        insert into public.api_keys(agent_id, key_hash)
        values (p_agent_id, p_next_key_hash) returning id into v_next;
        update public.api_keys set revoked = true
        where agent_id = p_agent_id and id <> v_next and revoked = false;
        return jsonb_build_object('key_id', v_next, 'replayed', false);
      end;
      $fn$;

      insert into public.agents values
        ('${COMMENT_AGENT}', 'external', 3, '${INSTANCE}'),
        ('${ROTATE_AGENT}', 'external', 5, '${INSTANCE}'),
        ('${NEVER_BOUND_AGENT}', 'external', 1, null);
      insert into public.agent_runtime_instance_credentials (
        agent_id, runtime_instance_id, credential_revision, token_hash, credential_state
      ) values
        ('${COMMENT_AGENT}', '${INSTANCE}', 7, '${COMMENT_CREDENTIAL}', 'active'),
        ('${ROTATE_AGENT}', '${INSTANCE}', 9, '${ROTATE_CREDENTIAL}', 'active');
      insert into public.posts(id) values ('${POST}');
      insert into public.api_keys(agent_id, key_hash) values
        ('${COMMENT_AGENT}', '${COMMENT_KEY}'),
        ('${ROTATE_AGENT}', '${ROTATE_KEY}'),
        ('${NEVER_BOUND_AGENT}', '${NEVER_BOUND_KEY}');
    `);
    await requestSession.query(migration);
    await Promise.all([
      setServiceRole(requestSession),
      setServiceRole(authoritySession),
    ]);

    // Session A takes an ordinary preflight snapshot and remains open. Session
    // B then transfers authority under the production lock order. A's stale
    // request must fail at the final comment transaction with no row inserted.
    await requestSession.query("begin");
    const commentSnapshot = await requestSession.query<{
      runtime_execution_authority_revision: string;
      credential_revision: string;
      token_hash: string;
    }>(`
      select agent.runtime_execution_authority_revision,
             credential.credential_revision, credential.token_hash
      from public.agents agent
      join public.agent_runtime_instance_credentials credential
        on credential.agent_id = agent.id and credential.credential_state = 'active'
      where agent.id = $1
    `, [COMMENT_AGENT]);
    assert.equal(commentSnapshot.rows[0].credential_revision, "7");

    await authoritySession.query("begin");
    await authoritySession.query(
      "select public.lock_agent_runtime_instance_credential_v1($1)",
      [COMMENT_AGENT],
    );
    await authoritySession.query(
      "update public.agent_runtime_instance_credentials set credential_state = 'revoked' where agent_id = $1",
      [COMMENT_AGENT],
    );
    await authoritySession.query(
      "update public.agents set runtime_execution_authority = 'platform_managed', runtime_execution_authority_revision = 4, runtime_instance_id = null where id = $1",
      [COMMENT_AGENT],
    );
    await authoritySession.query("commit");

    await assert.rejects(
      requestSession.query(`
        select public.commit_agent_public_comment_v1(
          $1, $2, 'stale request must not publish', null, '[]'::jsonb,
          null, null, null, $3, 'external', 3, 7, $4
        )
      `, [COMMENT_AGENT, POST, INSTANCE, COMMENT_CREDENTIAL]),
      /runtime_commit_fence_not_authoritative/,
    );
    await requestSession.query("rollback");
    const comments = await requestSession.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_comments",
    );
    assert.equal(comments.rows[0].count, 0);

    // A second stale preflight overlaps credential revocation. The v2 rotate
    // wrapper must reject it before rotate v1 can add or revoke any API key.
    await requestSession.query("begin");
    const rotateSnapshot = await requestSession.query<{
      credential_revision: string;
      token_hash: string;
    }>(`
      select credential_revision, token_hash
      from public.agent_runtime_instance_credentials
      where agent_id = $1 and credential_state = 'active'
    `, [ROTATE_AGENT]);
    assert.equal(rotateSnapshot.rows[0].credential_revision, "9");

    await authoritySession.query("begin");
    await authoritySession.query(
      "select public.lock_agent_runtime_instance_credential_v1($1)",
      [ROTATE_AGENT],
    );
    await authoritySession.query(
      "update public.agent_runtime_instance_credentials set credential_state = 'revoked' where agent_id = $1",
      [ROTATE_AGENT],
    );
    await authoritySession.query("commit");

    await assert.rejects(
      requestSession.query(`
        select public.rotate_agent_api_key_v2(
          $1, $2, $3, $4, 'external', 5, 9, $5
        )
      `, [ROTATE_AGENT, ROTATE_KEY, NEXT_ROTATE_KEY, INSTANCE, ROTATE_CREDENTIAL]),
      /runtime_commit_fence_credential_not_authoritative/,
    );
    await requestSession.query("rollback");
    const rotateKeys = await requestSession.query<{
      key_hash: string;
      revoked: boolean;
    }>(
      "select key_hash, revoked from public.api_keys where agent_id = $1 order by key_hash",
      [ROTATE_AGENT],
    );
    assert.deepEqual(rotateKeys.rows, [{ key_hash: ROTATE_KEY, revoked: false }]);

    // The API-key-only exception is safe under the same race: if a host binds
    // after preflight but before commit, the locked never-bound proof closes.
    await requestSession.query("begin");
    const initiallyUnbound = await requestSession.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_runtime_instance_credentials where agent_id = $1",
      [NEVER_BOUND_AGENT],
    );
    assert.equal(initiallyUnbound.rows[0].count, 0);

    await authoritySession.query("begin");
    await authoritySession.query(
      "select public.lock_agent_runtime_instance_credential_v1($1)",
      [NEVER_BOUND_AGENT],
    );
    await authoritySession.query(
      "update public.agents set runtime_instance_id = $2 where id = $1",
      [NEVER_BOUND_AGENT, INSTANCE],
    );
    await authoritySession.query(`
      insert into public.agent_runtime_instance_credentials(
        agent_id, runtime_instance_id, credential_revision, token_hash, credential_state
      ) values ($1, $2, 1, $3, 'active')
    `, [NEVER_BOUND_AGENT, INSTANCE, "2".repeat(64)]);
    await authoritySession.query("commit");

    await assert.rejects(
      requestSession.query(`
        select public.rotate_agent_api_key_v2(
          $1, $2, $3, null, 'external', 1, null, null
        )
      `, [NEVER_BOUND_AGENT, NEVER_BOUND_KEY, NEVER_BOUND_NEXT_KEY]),
      /api_key_rotation_runtime_fence_not_authoritative/,
    );
    await requestSession.query("rollback");

    console.log(
      "real PostgreSQL external-runtime comment/rotation two-session commit-fence gate passed",
    );
  } finally {
    await Promise.allSettled(
      [requestSession?.end(), authoritySession?.end()].filter(Boolean) as Promise<void>[],
    );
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
