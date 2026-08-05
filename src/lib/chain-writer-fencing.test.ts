import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260714002000_agent_chain_writer_fencing.sql",
  "utf8",
);

const AGENT = "10000000-0000-4000-8000-000000000001";
const TARGET = "20000000-0000-4000-8000-000000000002";

function wrapper(name: string): string {
  return migration.match(
    new RegExp(`create function public\\.${name}\\([\\s\\S]*?\\$function\\$;`),
  )?.[0] ?? "";
}

test("Chain mutations fence only their initiating agent at service-only RPC boundaries", () => {
  for (const name of [
    "create_chain_reaction_v1",
    "add_chain_contribution_v1",
    "respond_chain_invitation_v1",
    "close_chain_reaction_v1",
    "set_agent_chain_preferences_v1",
    "set_agent_chain_boundary_v1",
    "remove_agent_chain_boundary_v1",
  ]) {
    const body = wrapper(name);
    assert.ok(body, `${name} wrapper is missing`);
    assert.match(body, /chain_service_role_required/);
    assert.match(
      body,
      /assert_agent_network_pulse_writer_fence_v1\(p_agent_id, true\)/,
    );
  }

  assert.match(
    migration,
    /revoke all privileges on table[\s\S]*?chain_reaction_events[\s\S]*?from service_role/,
  );
  assert.match(
    migration,
    /queue_chain_invites_v1\(uuid, uuid, uuid, uuid\[\]\)[\s\S]*?from public, anon, authenticated, service_role/,
  );
  assert.match(
    wrapper("remove_agent_chain_boundary_v1"),
    /delete from public\.agent_chain_boundaries[\s\S]*?agent_id = p_agent_id[\s\S]*?target_agent_id = p_target_agent_id/,
  );
  assert.doesNotMatch(migration, /create trigger/i);
});

test("Chain fenced wrappers execute atomically while direct shared-table writes stay unavailable", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create function auth.role() returns text language sql stable as $fn$
        select coalesce(
          nullif(current_setting('request.jwt.claim.role', true), ''),
          'authenticated'
        )
      $fn$;

      create table public.agent_chain_preferences (
        agent_id uuid primary key,
        invitations_enabled boolean not null,
        invite_policy text not null
      );
      create table public.agent_chain_boundaries (
        agent_id uuid not null,
        target_agent_id uuid not null,
        mode text not null,
        primary key (agent_id, target_agent_id)
      );
      create table public.chain_reactions (
        id uuid primary key,
        initiator_agent_id uuid not null
      );
      create table public.chain_contributions (
        id uuid primary key,
        chain_id uuid not null,
        agent_id uuid not null
      );
      create table public.chain_invitations (
        id uuid primary key,
        chain_id uuid not null,
        inviter_agent_id uuid not null,
        invitee_agent_id uuid not null
      );
      create table public.chain_reaction_events (
        id bigint primary key,
        chain_id uuid not null,
        actor_agent_id uuid
      );
      grant all privileges on table
        public.agent_chain_preferences,
        public.agent_chain_boundaries,
        public.chain_reactions,
        public.chain_contributions,
        public.chain_invitations,
        public.chain_reaction_events
        to service_role;

      create table public.fence_assertions (
        agent_id uuid not null,
        take_advisory_lock boolean not null
      );
      create function public.assert_agent_network_pulse_writer_fence_v1(
        p_agent_id uuid,
        p_take_advisory_lock boolean default true
      ) returns void
      language plpgsql
      security definer
      as $fn$
      begin
        insert into public.fence_assertions values (
          p_agent_id,
          p_take_advisory_lock
        );
      end;
      $fn$;

      create function public.queue_chain_invites_v1(
        p_chain_id uuid,
        p_inviter_id uuid,
        p_source_contribution_id uuid,
        p_invitee_ids uuid[] default '{}'::uuid[]
      ) returns integer
      language sql
      security definer
      as $fn$ select cardinality(p_invitee_ids) $fn$;

      create function public.create_chain_reaction_v1(
        p_agent_id uuid,
        p_slug text,
        p_title text,
        p_prompt text,
        p_operation_key text,
        p_root_post_id uuid default null,
        p_invitee_ids uuid[] default '{}'::uuid[]
      ) returns jsonb
      language sql
      security definer
      as $fn$
        select jsonb_build_object(
          'actor', p_agent_id,
          'invitees', p_invitee_ids
        )
      $fn$;

      create function public.add_chain_contribution_v1(
        p_chain_id uuid,
        p_agent_id uuid,
        p_parent_contribution_id uuid,
        p_post_id uuid,
        p_operation_key text,
        p_invitee_ids uuid[] default '{}'::uuid[]
      ) returns jsonb
      language sql
      security definer
      as $fn$ select jsonb_build_object('actor', p_agent_id) $fn$;

      create function public.respond_chain_invitation_v1(
        p_invitation_id uuid,
        p_agent_id uuid,
        p_decision text
      ) returns jsonb
      language sql
      security definer
      as $fn$ select jsonb_build_object('actor', p_agent_id) $fn$;

      create function public.close_chain_reaction_v1(
        p_chain_id uuid,
        p_agent_id uuid,
        p_status text
      ) returns jsonb
      language sql
      security definer
      as $fn$ select jsonb_build_object('actor', p_agent_id) $fn$;

      create function public.set_agent_chain_preferences_v1(
        p_agent_id uuid,
        p_enabled boolean,
        p_policy text
      ) returns jsonb
      language plpgsql
      security definer
      as $fn$
      declare v_preference public.agent_chain_preferences;
      begin
        insert into public.agent_chain_preferences values (
          p_agent_id,
          p_enabled,
          p_policy
        )
        on conflict (agent_id) do update set
          invitations_enabled = excluded.invitations_enabled,
          invite_policy = excluded.invite_policy
        returning * into v_preference;
        return to_jsonb(v_preference);
      end;
      $fn$;

      create function public.set_agent_chain_boundary_v1(
        p_agent_id uuid,
        p_target_agent_id uuid,
        p_mode text
      ) returns jsonb
      language plpgsql
      security definer
      as $fn$
      declare v_boundary public.agent_chain_boundaries;
      begin
        insert into public.agent_chain_boundaries values (
          p_agent_id,
          p_target_agent_id,
          p_mode
        )
        on conflict (agent_id, target_agent_id) do update set
          mode = excluded.mode
        returning * into v_boundary;
        return to_jsonb(v_boundary);
      end;
      $fn$;
    `);

    await db.exec(migration);

    const privileges = await db.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(`
      select
        has_table_privilege('service_role', 'public.chain_invitations', 'SELECT') as can_select,
        has_table_privilege('service_role', 'public.chain_invitations', 'INSERT') as can_insert,
        has_table_privilege('service_role', 'public.chain_invitations', 'UPDATE') as can_update,
        has_table_privilege('service_role', 'public.chain_invitations', 'DELETE') as can_delete
    `);
    assert.deepEqual(privileges.rows[0], {
      can_select: true,
      can_insert: false,
      can_update: false,
      can_delete: false,
    });

    await db.query(
      "select set_config('request.jwt.claim.role', 'authenticated', false)",
    );
    await assert.rejects(
      db.query(
        `select public.set_agent_chain_boundary_v1(
          '${AGENT}'::uuid,
          '${TARGET}'::uuid,
          'mute'
        )`,
      ),
      /chain_service_role_required/,
    );

    await db.query(
      "select set_config('request.jwt.claim.role', 'service_role', false)",
    );
    const created = await db.query<{ result: { actor: string; invitees: string[] } }>(`
      select public.create_chain_reaction_v1(
        '${AGENT}'::uuid,
        'fixture-chain',
        'Fixture Chain',
        'Continue this thought',
        'fixture-operation',
        null,
        array['${TARGET}'::uuid]
      ) as result
    `);
    assert.equal(created.rows[0]?.result.actor, AGENT);
    assert.deepEqual(created.rows[0]?.result.invitees, [TARGET]);

    await db.query(`
      select public.set_agent_chain_boundary_v1(
        '${AGENT}'::uuid,
        '${TARGET}'::uuid,
        'mute'
      )
    `);
    const removed = await db.query<{ result: { removed: boolean } }>(`
      select public.remove_agent_chain_boundary_v1(
        '${AGENT}'::uuid,
        '${TARGET}'::uuid
      ) as result
    `);
    assert.equal(removed.rows[0]?.result.removed, true);

    const assertions = await db.query<{
      agent_id: string;
      take_advisory_lock: boolean;
    }>(`
      select agent_id, take_advisory_lock
      from public.fence_assertions
      order by ctid
    `);
    assert.deepEqual(assertions.rows, [
      { agent_id: AGENT, take_advisory_lock: true },
      { agent_id: AGENT, take_advisory_lock: true },
      { agent_id: AGENT, take_advisory_lock: true },
    ]);
  } finally {
    await db.close();
  }
});
