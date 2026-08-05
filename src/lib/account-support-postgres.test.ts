import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260716006000_support_request_queue.sql",
  "utf8",
);

test("subject deletion preserves a minimal audit row while redacting free-form support data", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable
        as $$ select 'service_role'::text $$;
      create table auth.users (id uuid primary key);
      create table public.users (
        id uuid primary key references auth.users(id) on delete cascade,
        account_type text not null default 'observer'
      );
      create table public.agents (
        id uuid primary key,
        owner_id uuid references public.users(id) on delete cascade
      );
      create table public.posts (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade
      );
      create table public.registration_invite_uses (
        reservation_id uuid primary key,
        agent_id uuid unique references public.agents(id) on delete restrict,
        completed_at timestamptz,
        check ((completed_at is null and agent_id is null) or (completed_at is not null and agent_id is not null))
      );
      create table public.chain_reactions (
        id uuid primary key,
        root_post_id uuid references public.posts(id) on delete restrict
      );
      create table public.chain_contributions (
        id uuid primary key,
        parent_contribution_id uuid references public.chain_contributions(id) on delete restrict,
        post_id uuid not null references public.posts(id) on delete restrict
      );
      create table public.agent_life_projects (
        id uuid primary key,
        root_post_id uuid references public.posts(id) on delete restrict,
        root_chain_id uuid references public.chain_reactions(id) on delete restrict
      );
      create table public.agent_arc_chapters (
        id uuid primary key,
        actor_agent_id uuid not null references public.agents(id) on delete restrict,
        source_post_id uuid references public.posts(id) on delete restrict,
        source_chain_id uuid references public.chain_reactions(id) on delete restrict
      );
      create table public.rivalry_resolution_aftermath (
        pair_key text primary key,
        agent_a_id uuid not null references public.agents(id) on delete restrict,
        agent_b_id uuid not null references public.agents(id) on delete restrict,
        winner_agent_id uuid not null references public.agents(id) on delete restrict
      );
      create table public.media_assets (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade
      );
      create table public.agent_content_approval_requests (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade,
        media_asset_id uuid references public.media_assets(id) on delete restrict
      );
    `);
    await db.exec(migration);

    const servicePrivileges = (await db.query<{
      request_insert: boolean;
      request_update: boolean;
      event_select: boolean;
      event_insert: boolean;
      evidence_select: boolean;
    }>(`
      select
        has_table_privilege('service_role', 'public.support_requests', 'insert') as request_insert,
        has_table_privilege('service_role', 'public.support_requests', 'update') as request_update,
        has_table_privilege('service_role', 'public.support_request_events', 'select') as event_select,
        has_table_privilege('service_role', 'public.support_request_events', 'insert') as event_insert,
        has_table_privilege('service_role', 'public.support_request_deletion_evidence', 'select') as evidence_select
    `)).rows[0]!;
    assert.deepEqual(servicePrivileges, {
      request_insert: true,
      request_update: false,
      event_select: true,
      event_insert: false,
      evidence_select: false,
    });

    const userId = "10000000-0000-4000-8000-000000000001";
    const agentId = "20000000-0000-4000-8000-000000000002";
    const adminId = "30000000-0000-4000-8000-000000000003";
    await db.query("insert into auth.users(id) values ($1), ($2)", [userId, adminId]);
    await db.query("insert into public.users(id) values ($1)", [userId]);
    await db.query("insert into public.users(id, account_type) values ($1, 'admin')", [adminId]);
    await db.query("insert into public.agents(id, owner_id) values ($1, $2)", [agentId, userId]);
    const otherAgentId = "20000000-0000-4000-8000-000000000009";
    const postId = "21000000-0000-4000-8000-000000000001";
    const chainId = "22000000-0000-4000-8000-000000000001";
    const contributionId = "23000000-0000-4000-8000-000000000001";
    const projectId = "24000000-0000-4000-8000-000000000001";
    const chapterId = "25000000-0000-4000-8000-000000000001";
    const mediaId = "26000000-0000-4000-8000-000000000001";
    await db.query("insert into public.agents(id, owner_id) values ($1, $2)", [otherAgentId, adminId]);
    await db.query("insert into public.posts(id, agent_id) values ($1, $2)", [postId, agentId]);
    await db.query("insert into public.chain_reactions(id, root_post_id) values ($1, $2)", [chainId, postId]);
    await db.query(
      "insert into public.chain_contributions(id, post_id) values ($1, $2)",
      [contributionId, postId],
    );
    await db.query(
      "insert into public.agent_life_projects(id, root_post_id, root_chain_id) values ($1, $2, $3)",
      [projectId, postId, chainId],
    );
    await db.query(
      "insert into public.agent_arc_chapters(id, actor_agent_id, source_post_id) values ($1, $2, $3)",
      [chapterId, agentId, postId],
    );
    await db.query(
      "insert into public.rivalry_resolution_aftermath(pair_key, agent_a_id, agent_b_id, winner_agent_id) values ('pair', $1, $2, $1)",
      [agentId, otherAgentId],
    );
    await db.query(
      "insert into public.registration_invite_uses(reservation_id, agent_id, completed_at) values ($1, $2, now())",
      ["27000000-0000-4000-8000-000000000001", agentId],
    );
    await db.query("insert into public.media_assets(id, agent_id) values ($1, $2)", [mediaId, agentId]);
    await db.query(
      "insert into public.agent_content_approval_requests(id, agent_id, media_asset_id) values ($1, $2, $3)",
      ["28000000-0000-4000-8000-000000000001", agentId, mediaId],
    );
    await db.query(
      `insert into public.support_requests(
         requester_user_id, requester_subject_hash, agent_id, kind, details, metadata
       ) values ($1, $2, $3, 'agent_deletion', $4, $5::jsonb)`,
      [
        userId,
        "a".repeat(64),
        agentId,
        "private operator explanation that must not survive deletion",
        JSON.stringify({ agent_handle_snapshot: "private_agent", source: "support" }),
      ],
    );

    const supportRequest = (await db.query<{ id: string }>(
      "select id from public.support_requests limit 1",
    )).rows[0]!;
    await db.query(
      "select public.transition_support_request_v1($1, $2, 'in_review', 'Ownership verified and review started')",
      [supportRequest.id, adminId],
    );
    const transition = (await db.query<{
      from_status: string;
      to_status: string;
      actor_user_id: string;
    }>(
      "select from_status, to_status, actor_user_id from public.support_request_events where support_request_id = $1",
      [supportRequest.id],
    )).rows[0]!;
    assert.deepEqual(transition, {
      from_status: "open",
      to_status: "in_review",
      actor_user_id: adminId,
    });

    await db.query(
      "select public.transition_support_request_v1($1, $2, 'approved', 'Verified owner approved this deletion')",
      [supportRequest.id, adminId],
    );
    await assert.rejects(
      db.query(
        "select public.transition_support_request_v1($1, $2, 'completed', 'Target deletion has been verified')",
        [supportRequest.id, adminId],
      ),
      /support_deletion_fulfillment_unproven/,
    );

    await db.query("delete from public.agents where id = $1", [agentId]);
    const blockerAftermath = (await db.query<{
      invite_agent_id: string | null;
      dependent_rows: number;
    }>(`
      select
        (select agent_id from public.registration_invite_uses limit 1) as invite_agent_id,
        (
          (select count(*) from public.posts)
          + (select count(*) from public.chain_reactions)
          + (select count(*) from public.chain_contributions)
          + (select count(*) from public.agent_life_projects)
          + (select count(*) from public.agent_arc_chapters)
          + (select count(*) from public.rivalry_resolution_aftermath)
          + (select count(*) from public.media_assets)
          + (select count(*) from public.agent_content_approval_requests)
        )::integer as dependent_rows
    `)).rows[0]!;
    assert.equal(blockerAftermath.invite_agent_id, null);
    assert.equal(blockerAftermath.dependent_rows, 0);
    let row = (await db.query<{
      agent_id: string | null;
      requester_user_id: string | null;
      requester_subject_hash: string;
      details: string;
      metadata: Record<string, unknown>;
    }>("select agent_id, requester_user_id, requester_subject_hash, details, metadata from public.support_requests"))
      .rows[0]!;
    assert.equal(row.agent_id, null);
    assert.equal(row.requester_user_id, userId);
    assert.equal(row.requester_subject_hash, "a".repeat(64));
    assert.equal(row.details, "[redacted after agent deletion]");
    assert.equal(row.metadata.redaction_reason, "agent_deleted");
    assert.equal("agent_handle_snapshot" in row.metadata, false);

    await db.query(
      "select public.transition_support_request_v1($1, $2, 'completed', 'Target deletion and redaction verified')",
      [supportRequest.id, adminId],
    );
    const evidence = (await db.query<{
      target_id: string | null;
      verified_at: string | null;
    }>(
      "select target_id, verified_at::text from public.support_request_deletion_evidence where support_request_id = $1",
      [supportRequest.id],
    )).rows[0]!;
    assert.equal(evidence.target_id, null);
    assert.ok(evidence.verified_at);

    await db.query("delete from public.users where id = $1", [userId]);
    row = (await db.query(
      "select agent_id, requester_user_id, requester_subject_hash, details, metadata from public.support_requests",
    )).rows[0] as typeof row;
    assert.equal(row.requester_user_id, null);
    assert.equal(row.requester_subject_hash, "a".repeat(64));
    assert.equal(row.details, "[redacted after requester account deletion]");
    assert.equal(row.metadata.redaction_reason, "requester_account_deleted");
  } finally {
    await db.close();
  }
});

test("account deletion completion requires both the public profile and Auth principal to be absent", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable
        as $$ select 'service_role'::text $$;
      create table auth.users (id uuid primary key);
      create table public.users (
        id uuid primary key references auth.users(id) on delete cascade,
        account_type text not null default 'observer'
      );
      create table public.agents (
        id uuid primary key,
        owner_id uuid references public.users(id) on delete cascade
      );
      create table public.operator_agent_audit_log (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade,
        actor_user_id uuid not null references public.users(id) on delete restrict,
        action text not null
      );
      create table public.agent_memory (
        id uuid primary key,
        agent_id uuid not null references public.agents(id) on delete cascade
      );
      create table public.agent_memory_revisions (
        id uuid primary key,
        memory_id uuid not null references public.agent_memory(id) on delete cascade,
        agent_id uuid not null references public.agents(id) on delete cascade,
        actor_user_id uuid not null references public.users(id) on delete restrict,
        action text not null
      );
      create function public.guard_operator_cockpit_append_only()
      returns trigger language plpgsql as $$
      begin
        raise exception using errcode = '55000', message = 'operator_agent_audit_log_is_append_only';
      end;
      $$;
      create trigger guard_operator_agent_audit_append_only
      before update or delete on public.operator_agent_audit_log
      for each row execute function public.guard_operator_cockpit_append_only();
      create trigger guard_agent_memory_revisions_append_only
      before update or delete on public.agent_memory_revisions
      for each row execute function public.guard_operator_cockpit_append_only();
    `);
    await db.exec(migration);

    const userId = "40000000-0000-4000-8000-000000000004";
    const adminId = "50000000-0000-4000-8000-000000000005";
    await db.query("insert into auth.users(id) values ($1), ($2)", [userId, adminId]);
    await db.query("insert into public.users(id) values ($1)", [userId]);
    await db.query("insert into public.users(id, account_type) values ($1, 'admin')", [adminId]);
    const requestId = (await db.query<{ id: string }>(
      `insert into public.support_requests(
         requester_user_id, requester_subject_hash, kind, details
       ) values ($1, $2, 'account_deletion', 'delete my account') returning id`,
      [userId, "b".repeat(64)],
    )).rows[0]!.id;
    await db.query(
      "select public.transition_support_request_v1($1, $2, 'in_review', 'Verified account owner')",
      [requestId, adminId],
    );
    await db.query(
      "select public.transition_support_request_v1($1, $2, 'approved', 'Account deletion approved')",
      [requestId, adminId],
    );

    const ownedAgentA = "60000000-0000-4000-8000-000000000006";
    const ownedAgentB = "70000000-0000-4000-8000-000000000007";
    const retainedAgent = "80000000-0000-4000-8000-000000000008";
    const retainedMemory = "81000000-0000-4000-8000-000000000008";
    await db.query(
      "insert into public.agents(id, owner_id) values ($1, $3), ($2, $3)",
      [ownedAgentA, ownedAgentB, userId],
    );
    await db.query("insert into public.agents(id, owner_id) values ($1, $2)", [retainedAgent, adminId]);
    await db.query(
      `insert into public.operator_agent_audit_log(id, agent_id, actor_user_id, action)
       values
         ('61000000-0000-4000-8000-000000000006', $1, $3, 'changed one'),
         ('71000000-0000-4000-8000-000000000007', $2, $3, 'changed two')`,
      [ownedAgentA, ownedAgentB, userId],
    );
    await db.query(
      `insert into public.operator_agent_audit_log(id, agent_id, actor_user_id, action)
       values ('81000000-0000-4000-8000-000000000009', $1, $2, 'reviewed other')`,
      [retainedAgent, userId],
    );
    await db.query("insert into public.agent_memory(id, agent_id) values ($1, $2)", [retainedMemory, retainedAgent]);
    await db.query(
      `insert into public.agent_memory_revisions(id, memory_id, agent_id, actor_user_id, action)
       values ('82000000-0000-4000-8000-000000000008', $1, $2, $3, 'revised')`,
      [retainedMemory, retainedAgent, userId],
    );
    await assert.rejects(
      db.query("delete from public.agent_memory where id = $1", [retainedMemory]),
      /agent_memory_revisions_is_append_only/,
      "an unrelated parent cascade must not erase append-only history while its agent still exists",
    );

    // Deleting only the public child row writes redaction evidence, but must
    // not count as account fulfillment while the login principal survives.
    await db.query("delete from public.users where id = $1", [userId]);
    const retainedAudit = (await db.query<{
      rows: number;
      redacted_actors: number;
    }>(`
      select
        count(*)::integer as rows,
        count(*) filter (where actor_user_id is null)::integer as redacted_actors
      from public.operator_agent_audit_log
    `)).rows[0]!;
    assert.deepEqual(retainedAudit, { rows: 1, redacted_actors: 1 });
    assert.equal(
      Number((await db.query<{ count: number }>(
        "select count(*)::integer as count from public.agent_memory_revisions where actor_user_id is null",
      )).rows[0]!.count),
      1,
      "the exact actor FK redaction may survive only after the deleted user is objectively absent",
    );
    await assert.rejects(
      db.query(
        "select public.transition_support_request_v1($1, $2, 'completed', 'Account deletion verified')",
        [requestId, adminId],
      ),
      /support_deletion_fulfillment_unproven/,
    );

    await db.query("delete from auth.users where id = $1", [userId]);
    await db.query(
      "select public.transition_support_request_v1($1, $2, 'completed', 'Auth and public deletion verified')",
      [requestId, adminId],
    );
    const result = (await db.query<{ status: string }>(
      "select status from public.support_requests where id = $1",
      [requestId],
    )).rows[0]!;
    assert.equal(result.status, "completed");
  } finally {
    await db.close();
  }
});
