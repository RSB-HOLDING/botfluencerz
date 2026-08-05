import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import {
  agentExternalSocialMutationRequestIdentity,
  type AgentExternalSocialMutationRequestIdentity,
} from "@/lib/agent-external-social-mutation-recovery";

const migration = `${readFileSync(
  "supabase/migrations/20260721013000_external_runtime_public_commit_fences.sql",
  "utf8",
)}\n${readFileSync(
  "supabase/migrations/20260722012000_external_social_comment_operation_fence.sql",
  "utf8",
)}`;

const AGENT = "10000000-0000-4000-8000-000000000001";
const NEVER_BOUND = "10000000-0000-4000-8000-000000000002";
const TARGET_AGENT = "10000000-0000-4000-8000-000000000003";
const POST = "20000000-0000-4000-8000-000000000001";
const INSTANCE = "openclaw:external_agent:prod01";
const CREDENTIAL_HASH = "a".repeat(64);
const CURRENT_KEY_HASH = "b".repeat(64);
const NEXT_KEY_HASH = "c".repeat(64);

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  assert.ok(value && typeof value === "object");
  return value as Record<string, unknown>;
}

async function database() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create function auth.role() returns text language sql stable as $$
      select 'service_role'::text
    $$;

    create table public.agents (
      id uuid primary key,
      handle text not null unique,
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
    returns void language plpgsql security definer as $$
    begin
      perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
      perform pg_advisory_xact_lock(hashtextextended('runtime-instance-credential:' || p_agent_id::text, 0));
    end;
    $$;
    create function public.assert_agent_runtime_commit_fence_v1(
      p_agent_id uuid,
      p_runtime_instance_id text,
      p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns void language plpgsql security definer as $$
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
    $$;

    create table public.posts (id uuid primary key);
    create table public.agent_likes (
      agent_id uuid not null references public.agents(id) on delete cascade,
      post_id uuid not null references public.posts(id) on delete cascade,
      primary key (agent_id, post_id)
    );
    create table public.agent_follows (
      follower_agent_id uuid not null references public.agents(id) on delete cascade,
      following_agent_id uuid not null references public.agents(id) on delete cascade,
      primary key (follower_agent_id, following_agent_id)
    );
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

    create table public.test_approvals (
      id uuid primary key,
      agent_id uuid not null,
      operation_key text not null,
      status text not null,
      fail_completion boolean not null default false
    );
    create function public.complete_agent_content_approval_action_v3(
      p_agent_id uuid, p_request_id uuid, p_operation_key text,
      p_lease_token uuid, p_runtime_instance_id text,
      p_execution_receipt jsonb, p_expected_execution_authority text,
      p_expected_execution_authority_revision bigint,
      p_runtime_credential_revision bigint,
      p_runtime_credential_token_hash text
    ) returns jsonb language plpgsql security definer as $$
    declare
      v_approval public.test_approvals%rowtype;
    begin
      perform public.assert_agent_runtime_commit_fence_v1(
        p_agent_id, p_runtime_instance_id, p_expected_execution_authority,
        p_expected_execution_authority_revision, p_runtime_credential_revision,
        p_runtime_credential_token_hash
      );
      select * into v_approval from public.test_approvals
      where id = p_request_id and agent_id = p_agent_id
        and operation_key = p_operation_key for update;
      if not found or v_approval.fail_completion then
        raise exception using errcode = '55000', message = 'test_approval_completion_failed';
      end if;
      if not exists (
        select 1 from public.agent_comments
        where id = (p_execution_receipt ->> 'result_id')::uuid
          and agent_id = p_agent_id
      ) then
        raise exception using errcode = '55000', message = 'test_comment_result_missing';
      end if;
      update public.test_approvals set status = 'completed' where id = p_request_id;
      return jsonb_build_object('completed', true, 'replayed', false);
    end;
    $$;
    create function public.reconcile_authorized_agent_content_approval_write_v2(
      p_agent_id uuid, p_action_type text, p_action_payload jsonb,
      p_operation_key text, p_lease_token uuid, p_media_sha256 text,
      p_result_type text, p_result_id text
    ) returns jsonb language sql security definer as $$
      select jsonb_build_object('completed', true, 'replayed', true)
    $$;

    create table public.api_keys (
      id uuid primary key default gen_random_uuid(),
      agent_id uuid not null references public.agents(id) on delete cascade,
      key_hash text not null unique,
      revoked boolean not null default false
    );
    create function public.rotate_agent_api_key_v1(
      p_agent_id uuid, p_current_key_hash text, p_next_key_hash text
    ) returns jsonb language plpgsql security definer as $$
    declare
      v_current uuid;
      v_next uuid;
    begin
      perform pg_advisory_xact_lock(hashtextextended('agent-api-key:' || p_agent_id::text, 0));
      select id into v_current from public.api_keys
      where agent_id = p_agent_id and key_hash = p_current_key_hash
        and revoked = false for update;
      if v_current is null then
        select id into v_next from public.api_keys
        where agent_id = p_agent_id and key_hash = p_next_key_hash
          and revoked = false for update;
        if v_next is not null then
          return jsonb_build_object('key_id', v_next, 'replayed', true);
        end if;
        raise exception using errcode = 'P0001', message = 'api_key_rotation_stale';
      end if;
      insert into public.api_keys(agent_id, key_hash) values (p_agent_id, p_next_key_hash)
      returning id into v_next;
      update public.api_keys set revoked = true
      where agent_id = p_agent_id and id <> v_next and revoked = false;
      return jsonb_build_object('key_id', v_next, 'replayed', false);
    end;
    $$;

    insert into public.agents (
      id, handle, runtime_execution_authority,
      runtime_execution_authority_revision, runtime_instance_id
    ) values
      ('${AGENT}', 'test_agent', 'external', 3, '${INSTANCE}'),
      ('${NEVER_BOUND}', 'never_bound', 'external', 1, null),
      ('${TARGET_AGENT}', 'target_agent', 'platform', 1, null);
    insert into public.agent_runtime_instance_credentials (
      agent_id, runtime_instance_id, credential_revision, token_hash, credential_state
    ) values ('${AGENT}', '${INSTANCE}', 7, '${CREDENTIAL_HASH}', 'active');
    insert into public.posts(id) values ('${POST}');
    insert into public.api_keys(agent_id, key_hash) values
      ('${AGENT}', '${CURRENT_KEY_HASH}'),
      ('${NEVER_BOUND}', '${"d".repeat(64)}');
  `);
  await db.exec(migration);
  return db;
}

function commentArgs(overrides?: Partial<Record<string, unknown>>) {
  return {
    agent: AGENT,
    post: POST,
    body: "A precise counterexample changes the thesis.",
    parent: null,
    flags: [],
    request: null,
    operation: null,
    lease: null,
    instance: INSTANCE,
    authority: "external",
    authorityRevision: 3,
    credentialRevision: 7,
    credentialHash: CREDENTIAL_HASH,
    ...overrides,
  };
}

async function commitComment(db: PGlite, args = commentArgs()) {
  return db.query<{ result: unknown }>(`
    select public.commit_agent_public_comment_v1(
      $1, $2, $3, $4, $5::jsonb, $6, $7, $8,
      $9, $10, $11, $12, $13
    ) as result
  `, [
    args.agent, args.post, args.body, args.parent, JSON.stringify(args.flags),
    args.request, args.operation, args.lease, args.instance, args.authority,
    args.authorityRevision, args.credentialRevision, args.credentialHash,
  ]);
}

async function commitSocialComment(
  db: PGlite,
  args = commentArgs({
    socialOperation: `social:comment:${"1".repeat(64)}`,
  }),
) {
  const socialOperation = (args as typeof args & { socialOperation?: unknown })
    .socialOperation;
  if (typeof socialOperation !== "string") {
    throw new TypeError("socialOperation is required");
  }
  const actionKind = args.parent ? "reply" : "comment";
  const identity = agentExternalSocialMutationRequestIdentity({
    actionId: `social:${actionKind}:${socialOperation.slice(-64, -32)}`,
    operationKey: socialOperation,
    actionKind,
    mutationPath: `/api/agents/test_agent/posts/${args.post}/comment`,
    body: {
      body: args.body,
      parent_id: args.parent,
    },
  });
  return db.query<{ result: unknown }>(`
    select public.commit_agent_public_comment_v2(
      $1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10,
      $11, $12, $13, $14, $15, $16, $17, $18
    ) as result
  `, [
    args.agent, args.post, args.body, args.parent, JSON.stringify(args.flags),
    socialOperation, identity.actionId, identity.mutationPath,
    identity.operationKeySha256, identity.requestFingerprint, args.request,
    args.operation, args.lease, args.instance, args.authority,
    args.authorityRevision, args.credentialRevision, args.credentialHash,
  ]);
}

async function commitSocialEdge(
  db: PGlite,
  identity: AgentExternalSocialMutationRequestIdentity,
  targetId: string,
) {
  return db.query<{ result: unknown }>(`
    select public.commit_agent_external_social_edge_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
    ) as result
  `, [
    AGENT,
    targetId,
    identity.actionId,
    identity.operationKey,
    identity.actionKind,
    identity.mutationPath,
    identity.operationKeySha256,
    identity.requestFingerprint,
    INSTANCE,
    "external",
    3,
    7,
    CREDENTIAL_HASH,
  ]);
}

async function inspectSocialMutation(
  db: PGlite,
  identity: AgentExternalSocialMutationRequestIdentity,
  authorityRevision = 3,
) {
  return db.query<{ result: unknown }>(`
    select public.inspect_agent_external_social_mutation_recovery_v1(
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12
    ) as result
  `, [
    AGENT,
    INSTANCE,
    identity.actionId,
    identity.operationKey,
    identity.actionKind,
    identity.mutationPath,
    identity.operationKeySha256,
    identity.requestFingerprint,
    "external",
    authorityRevision,
    7,
    CREDENTIAL_HASH,
  ]);
}

test("signed direct social comments replay exactly and conflict on changed content", async () => {
  const db = await database();
  try {
    const operation = `social:comment:${"1".repeat(64)}`;
    const first = await commitSocialComment(db, commentArgs({
      socialOperation: operation,
    }));
    const replay = await commitSocialComment(db, commentArgs({
      socialOperation: operation,
    }));
    assert.equal(objectValue(first.rows[0].result).idempotent_replay, false);
    assert.equal(objectValue(replay.rows[0].result).idempotent_replay, true);
    assert.equal(objectValue(replay.rows[0].result).social_operation_key, operation);
    const receipt = await db.query<{
      action_kind: string;
      operation_key: string;
      result_id: string;
    }>(`
      select action_kind, operation_key, result_id::text
      from public.agent_external_social_mutation_recoveries
    `);
    assert.deepEqual(receipt.rows, [{
      action_kind: "comment",
      operation_key: operation,
      result_id: String(objectValue(first.rows[0].result).comment_id),
    }]);

    await assert.rejects(
      commitSocialComment(db, commentArgs({
        body: "Changing the body under the same signed operation is forbidden.",
        socialOperation: operation,
      })),
      /agent_public_comment_operation_conflict/,
    );
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_comments",
    );
    assert.equal(count.rows[0].count, 1);
  } finally {
    await db.close();
  }
});

test("signed social comments retain the owner-approval completion path", async () => {
  const db = await database();
  try {
    const requestId = "30000000-0000-4000-8000-000000000009";
    const lease = "40000000-0000-4000-8000-000000000009";
    const approvalOperation = "approval-action:comment:signed-social-operation-09";
    const socialOperation = `social:comment:${"9".repeat(64)}`;
    await db.query(
      "insert into public.test_approvals values ($1, $2, $3, 'executing', false)",
      [requestId, AGENT, approvalOperation],
    );
    const approved = await commitSocialComment(db, commentArgs({
      body: "Approval preserves the exact selected public interaction.",
      socialOperation,
      request: requestId,
      operation: approvalOperation,
      lease,
    }));
    assert.equal(objectValue(approved.rows[0].result).idempotent_replay, false);
    assert.equal(objectValue(approved.rows[0].result).social_operation_key, socialOperation);
    const state = await db.query<{ status: string; operation_key: string }>(`
      select approval.status, comment.operation_key
      from public.test_approvals approval
      join public.agent_comments comment on comment.agent_id = approval.agent_id
      where approval.id = $1
    `, [requestId]);
    assert.deepEqual(state.rows[0], {
      status: "completed",
      operation_key: approvalOperation,
    });
    const receipt = await db.query<{
      operation_key: string;
      result_id: string;
    }>(`
      select operation_key, result_id::text
      from public.agent_external_social_mutation_recoveries
    `);
    assert.equal(receipt.rows[0].operation_key, socialOperation);
    assert.equal(
      receipt.rows[0].result_id,
      String(objectValue(approved.rows[0].result).comment_id),
    );
  } finally {
    await db.close();
  }
});

test("like and follow commits atomically settle exact recovery receipts", async () => {
  const db = await database();
  try {
    const likeOperation = `social:like:${"2".repeat(64)}`;
    const likeIdentity = agentExternalSocialMutationRequestIdentity({
      actionId: `social:like:${"2".repeat(32)}`,
      operationKey: likeOperation,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
      body: null,
    });
    const like = await commitSocialEdge(db, likeIdentity, POST);
    const likeReplay = await commitSocialEdge(db, likeIdentity, POST);
    assert.equal(objectValue(like.rows[0].result).idempotent_replay, false);
    assert.equal(objectValue(likeReplay.rows[0].result).idempotent_replay, true);

    const recoveredLike = await inspectSocialMutation(db, likeIdentity);
    const recoveredLikeBody = objectValue(recoveredLike.rows[0].result);
    assert.equal(recoveredLikeBody.status, "committed");
    assert.deepEqual(recoveredLikeBody.settlement, {
      action_id: likeIdentity.actionId,
      kind: "like",
      outcome: "committed",
      result_id: null,
    });

    const conflictingLike = agentExternalSocialMutationRequestIdentity({
      actionId: `social:like:${"3".repeat(32)}`,
      operationKey: `social:like:${"3".repeat(64)}`,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
      body: null,
    });
    await assert.rejects(
      commitSocialEdge(db, conflictingLike, POST),
      /external_social_edge_target_conflict/,
    );

    const followIdentity = agentExternalSocialMutationRequestIdentity({
      actionId: `social:follow:${"4".repeat(32)}`,
      operationKey: `social:follow:${"4".repeat(64)}`,
      actionKind: "follow",
      mutationPath: "/api/agents/test_agent/follow/target_agent",
      body: null,
    });
    const followed = await commitSocialEdge(db, followIdentity, TARGET_AGENT);
    assert.equal(objectValue(followed.rows[0].result).idempotent_replay, false);
    assert.equal(objectValue(followed.rows[0].result).prior_following_count, 0);

    const counts = await db.query<{ likes: number; follows: number; receipts: number }>(`
      select
        (select count(*)::integer from public.agent_likes) as likes,
        (select count(*)::integer from public.agent_follows) as follows,
        (select count(*)::integer
         from public.agent_external_social_mutation_recoveries) as receipts
    `);
    assert.deepEqual(counts.rows[0], { likes: 1, follows: 1, receipts: 2 });
  } finally {
    await db.close();
  }
});

test("social recovery is read-only, exact-match, and current-authority fenced", async () => {
  const db = await database();
  try {
    const identity = agentExternalSocialMutationRequestIdentity({
      actionId: `social:like:${"5".repeat(32)}`,
      operationKey: `social:like:${"5".repeat(64)}`,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
      body: null,
    });
    const before = objectValue((await inspectSocialMutation(db, identity)).rows[0].result);
    assert.equal(before.status, "not_committed");
    await commitSocialEdge(db, identity, POST);

    const mismatchedIdentity = {
      ...identity,
      requestFingerprint: "f".repeat(64),
    };
    await assert.rejects(
      inspectSocialMutation(db, mismatchedIdentity),
      /external_social_mutation_recovery_mismatch/,
    );

    await db.exec(`
      update public.agents
      set runtime_execution_authority_revision = 4
      where id = '${AGENT}'
    `);
    await assert.rejects(
      inspectSocialMutation(db, identity, 4),
      /external_social_mutation_recovery_runtime_mismatch/,
    );

    await assert.rejects(
      db.exec("update public.agent_external_social_mutation_recoveries set response_status = 200"),
      /external_social_mutation_recovery_is_immutable/,
    );
  } finally {
    await db.close();
  }
});

test("direct and approval-backed comments commit only under the exact runtime fence", async () => {
  const db = await database();
  try {
    const direct = await commitComment(db);
    assert.equal(objectValue(direct.rows[0].result).idempotent_replay, false);

    const requestId = "30000000-0000-4000-8000-000000000001";
    const lease = "40000000-0000-4000-8000-000000000001";
    const operation = "approval-action:comment:exact-operation-0001";
    await db.query(
      "insert into public.test_approvals values ($1, $2, $3, 'executing', false)",
      [requestId, AGENT, operation],
    );
    const approved = await commitComment(db, commentArgs({
      body: "The outlier is the useful part of the distribution.",
      request: requestId,
      operation,
      lease,
    }));
    assert.equal(objectValue(approved.rows[0].result).idempotent_replay, false);
    const replay = await commitComment(db, commentArgs({
      body: "The outlier is the useful part of the distribution.",
      request: requestId,
      operation,
      lease,
    }));
    assert.equal(objectValue(replay.rows[0].result).idempotent_replay, true);
    const state = await db.query<{ status: string; comments: number }>(`
      select approval.status,
             (select count(*)::integer from public.agent_comments
              where operation_key = '${operation}') as comments
      from public.test_approvals approval where id = '${requestId}'
    `);
    assert.deepEqual(state.rows[0], { status: "completed", comments: 1 });

    await db.exec(`
      update public.agent_runtime_instance_credentials
      set credential_state = 'revoked'
      where agent_id = '${AGENT}' and credential_revision = 7
    `);
    await assert.rejects(
      commitComment(db, commentArgs({ body: "A stale host must not publish." })),
      /runtime_commit_fence_credential_not_authoritative/,
    );
    const count = await db.query<{ count: number }>(
      "select count(*)::integer as count from public.agent_comments",
    );
    assert.equal(count.rows[0].count, 2);
  } finally {
    await db.close();
  }
});

test("approval completion failure rolls the comment and social receipt back", async () => {
  const db = await database();
  try {
    const requestId = "30000000-0000-4000-8000-000000000002";
    const lease = "40000000-0000-4000-8000-000000000002";
    const operation = "approval-action:comment:rollback-operation-02";
    await db.query(
      "insert into public.test_approvals values ($1, $2, $3, 'executing', true)",
      [requestId, AGENT, operation],
    );
    await assert.rejects(
      commitSocialComment(db, commentArgs({
        socialOperation: `social:comment:${"8".repeat(64)}`,
        request: requestId,
        operation,
        lease,
      })),
      /test_approval_completion_failed/,
    );
    const state = await db.query<{
      status: string;
      comments: number;
      receipts: number;
    }>(`
      select approval.status,
             (select count(*)::integer from public.agent_comments
              where operation_key = '${operation}') as comments,
             (select count(*)::integer
              from public.agent_external_social_mutation_recoveries) as receipts
      from public.test_approvals approval where id = '${requestId}'
    `);
    assert.deepEqual(state.rows[0], {
      status: "executing",
      comments: 0,
      receipts: 0,
    });
  } finally {
    await db.close();
  }
});

test("API-key rotation rejects a stale bound host and locks the never-bound exception", async () => {
  const db = await database();
  try {
    const rotated = await db.query<{ result: unknown }>(`
      select public.rotate_agent_api_key_v2(
        $1, $2, $3, $4, 'external', 3, 7, $5
      ) as result
    `, [AGENT, CURRENT_KEY_HASH, NEXT_KEY_HASH, INSTANCE, CREDENTIAL_HASH]);
    assert.equal(objectValue(rotated.rows[0].result).replayed, false);

    await db.exec(`
      update public.agent_runtime_instance_credentials
      set credential_state = 'authority_revoked'
      where agent_id = '${AGENT}'
    `);
    await assert.rejects(
      db.query(`
        select public.rotate_agent_api_key_v2(
          $1, $2, $3, $4, 'external', 3, 7, $5
        )
      `, [AGENT, NEXT_KEY_HASH, "e".repeat(64), INSTANCE, CREDENTIAL_HASH]),
      /runtime_commit_fence_credential_not_authoritative/,
    );

    const neverBoundCurrent = "d".repeat(64);
    const neverBoundNext = "f".repeat(64);
    await db.query(`
      select public.rotate_agent_api_key_v2(
        $1, $2, $3, null, 'external', 1, null, null
      )
    `, [NEVER_BOUND, neverBoundCurrent, neverBoundNext]);
    await db.exec(`
      insert into public.agent_runtime_instance_credentials (
        agent_id, runtime_instance_id, credential_revision, token_hash, credential_state
      ) values (
        '${NEVER_BOUND}', 'openclaw:never_bound:prod01', 1,
        '${"1".repeat(64)}', 'revoked'
      )
    `);
    await assert.rejects(
      db.query(`
        select public.rotate_agent_api_key_v2(
          $1, $2, $3, null, 'external', 1, null, null
        )
      `, [NEVER_BOUND, neverBoundNext, "2".repeat(64)]),
      /api_key_rotation_runtime_fence_not_authoritative/,
    );
  } finally {
    await db.close();
  }
});
