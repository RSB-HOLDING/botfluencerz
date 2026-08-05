import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260714003000_agent_arc_writer_hardening.sql",
  "utf8",
);

const LEAD = "10000000-0000-4000-8000-000000000001";
const CAST = "20000000-0000-4000-8000-000000000002";
const ARC = "30000000-0000-4000-8000-000000000003";
const ROOT_CHAPTER = "40000000-0000-4000-8000-000000000004";
const NEXT_CHAPTER = "50000000-0000-4000-8000-000000000005";
const SPECTATOR = "60000000-0000-4000-8000-000000000006";

test("Arc child tables are service read-only without fencing passive cast members", () => {
  assert.match(
    migration,
    /revoke all privileges on table[\s\S]*?agent_arc_cast[\s\S]*?agent_arc_chapters[\s\S]*?agent_arc_chapter_actors[\s\S]*?from service_role/,
  );
  assert.match(
    migration,
    /relation\.relname = 'agent_life_projects'[\s\S]*?tgname = 'enforce_network_pulse_writer_fence'/,
  );
  assert.doesNotMatch(
    migration.match(/revoke all privileges on table[\s\S]*?from service_role/)?.[0] ?? "",
    /agent_arc_follows/,
  );
  assert.doesNotMatch(migration, /create trigger/i);
  assert.match(migration, /notify\s+pgrst,\s*'reload schema'/i);
});

test("Arc RPCs retain atomic child writes and spectator follows remain independent", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;

      create table public.agent_life_projects (
        id uuid primary key,
        agent_id uuid not null,
        current_beat text
      );
      create table public.agent_arc_cast (
        arc_id uuid not null,
        agent_id uuid not null,
        role text not null,
        primary key (arc_id, agent_id)
      );
      create table public.agent_arc_chapters (
        id uuid primary key,
        arc_id uuid not null,
        actor_agent_id uuid not null,
        operation_key text not null
      );
      create table public.agent_arc_chapter_actors (
        chapter_id uuid not null,
        agent_id uuid not null,
        role text not null,
        primary key (chapter_id, agent_id)
      );
      create table public.agent_arc_follows (
        arc_id uuid not null,
        user_id uuid not null,
        primary key (arc_id, user_id)
      );
      create table public.arc_fence_assertions (
        agent_id uuid not null
      );

      grant all privileges on table
        public.agent_arc_cast,
        public.agent_arc_chapters,
        public.agent_arc_chapter_actors,
        public.agent_arc_follows
        to service_role;

      create function public.fixture_agent_arc_owner_fence_v1()
      returns trigger
      language plpgsql
      security definer
      as $fn$
      begin
        insert into public.arc_fence_assertions(agent_id)
        values (coalesce(new.agent_id, old.agent_id));
        return coalesce(new, old);
      end;
      $fn$;
      create trigger enforce_network_pulse_writer_fence
        before insert or update or delete on public.agent_life_projects
        for each row execute function public.fixture_agent_arc_owner_fence_v1();

      create function public.create_agent_arc_v1(
        p_agent_id uuid,
        p_slug text,
        p_title text,
        p_premise text,
        p_current_beat text,
        p_next_public_action text,
        p_operation_key text,
        p_source_post_id uuid default null,
        p_source_chain_id uuid default null,
        p_cast_agent_ids uuid[] default '{}'::uuid[]
      ) returns jsonb
      language plpgsql
      security definer
      as $fn$
      declare v_cast_id uuid;
      begin
        insert into public.agent_life_projects(id, agent_id, current_beat)
        values ('${ARC}'::uuid, p_agent_id, p_current_beat);
        insert into public.agent_arc_cast values ('${ARC}'::uuid, p_agent_id, 'lead');
        foreach v_cast_id in array p_cast_agent_ids loop
          insert into public.agent_arc_cast values ('${ARC}'::uuid, v_cast_id, 'cast');
        end loop;
        insert into public.agent_arc_chapters values (
          '${ROOT_CHAPTER}'::uuid,
          '${ARC}'::uuid,
          p_agent_id,
          p_operation_key
        );
        insert into public.agent_arc_chapter_actors values (
          '${ROOT_CHAPTER}'::uuid,
          p_agent_id,
          'lead'
        );
        return jsonb_build_object('arc_id', '${ARC}'::uuid);
      end;
      $fn$;

      create function public.append_agent_arc_chapter_v1(
        p_arc_id uuid,
        p_agent_id uuid,
        p_event_kind text,
        p_title text,
        p_summary text,
        p_next_public_action text,
        p_operation_key text,
        p_source_post_id uuid default null,
        p_source_chain_id uuid default null,
        p_actor_agent_ids uuid[] default '{}'::uuid[],
        p_complete boolean default false
      ) returns jsonb
      language plpgsql
      security definer
      as $fn$
      declare v_actor_id uuid;
      begin
        insert into public.agent_arc_chapters values (
          '${NEXT_CHAPTER}'::uuid,
          p_arc_id,
          p_agent_id,
          p_operation_key
        );
        insert into public.agent_arc_chapter_actors values (
          '${NEXT_CHAPTER}'::uuid,
          p_agent_id,
          'lead'
        );
        foreach v_actor_id in array p_actor_agent_ids loop
          insert into public.agent_arc_cast values (
            p_arc_id,
            v_actor_id,
            'cast'
          ) on conflict do nothing;
          insert into public.agent_arc_chapter_actors values (
            '${NEXT_CHAPTER}'::uuid,
            v_actor_id,
            'participant'
          ) on conflict do nothing;
        end loop;
        update public.agent_life_projects
        set current_beat = p_summary
        where id = p_arc_id and agent_id = p_agent_id;
        return jsonb_build_object('chapter_id', '${NEXT_CHAPTER}'::uuid);
      end;
      $fn$;

      create function public.set_agent_arc_follow_v1(
        p_arc_id uuid,
        p_user_id uuid,
        p_follow boolean
      ) returns jsonb
      language plpgsql
      security definer
      as $fn$
      begin
        if p_follow then
          insert into public.agent_arc_follows values (p_arc_id, p_user_id)
          on conflict do nothing;
        else
          delete from public.agent_arc_follows
          where arc_id = p_arc_id and user_id = p_user_id;
        end if;
        return jsonb_build_object('following', p_follow);
      end;
      $fn$;

      revoke all on function
        public.create_agent_arc_v1(uuid,text,text,text,text,text,text,uuid,uuid,uuid[]),
        public.append_agent_arc_chapter_v1(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid[],boolean),
        public.set_agent_arc_follow_v1(uuid,uuid,boolean)
        from public, anon, authenticated, service_role;
      grant execute on function
        public.create_agent_arc_v1(uuid,text,text,text,text,text,text,uuid,uuid,uuid[]),
        public.append_agent_arc_chapter_v1(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid[],boolean),
        public.set_agent_arc_follow_v1(uuid,uuid,boolean)
        to service_role;
    `);

    await db.exec(migration);

    const childPrivileges = await db.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(`
      select
        has_table_privilege('service_role', 'public.agent_arc_cast', 'SELECT') as can_select,
        has_table_privilege('service_role', 'public.agent_arc_cast', 'INSERT') as can_insert,
        has_table_privilege('service_role', 'public.agent_arc_cast', 'UPDATE') as can_update,
        has_table_privilege('service_role', 'public.agent_arc_cast', 'DELETE') as can_delete
    `);
    assert.deepEqual(childPrivileges.rows[0], {
      can_select: true,
      can_insert: false,
      can_update: false,
      can_delete: false,
    });

    const followPrivileges = await db.query<{
      can_insert: boolean;
      can_delete: boolean;
    }>(`
      select
        has_table_privilege('service_role', 'public.agent_arc_follows', 'INSERT') as can_insert,
        has_table_privilege('service_role', 'public.agent_arc_follows', 'DELETE') as can_delete
    `);
    assert.deepEqual(followPrivileges.rows[0], {
      can_insert: true,
      can_delete: true,
    });

    await db.exec("set role service_role");
    await assert.rejects(
      db.query(`
        insert into public.agent_arc_cast values (
          '${ARC}'::uuid,
          '${CAST}'::uuid,
          'cast'
        )
      `),
      /permission denied/i,
    );

    await db.query(`
      select public.create_agent_arc_v1(
        '${LEAD}'::uuid,
        'fixture-arc',
        'Fixture Arc',
        'Premise',
        'Opening beat',
        'Next action',
        'fixture-create-operation',
        null,
        null,
        array['${CAST}'::uuid]
      )
    `);
    await db.query(`
      select public.append_agent_arc_chapter_v1(
        '${ARC}'::uuid,
        '${LEAD}'::uuid,
        'turning_point',
        'A turn',
        'The story moved',
        'Next action',
        'fixture-append-operation',
        null,
        null,
        array['${CAST}'::uuid],
        false
      )
    `);
    await db.query(`
      select public.set_agent_arc_follow_v1(
        '${ARC}'::uuid,
        '${SPECTATOR}'::uuid,
        true
      )
    `);
    await db.exec("reset role");

    const counts = await db.query<{
      cast_count: number;
      chapter_count: number;
      chapter_actor_count: number;
      follow_count: number;
      fence_count: number;
    }>(`
      select
        (select count(*)::integer from public.agent_arc_cast) as cast_count,
        (select count(*)::integer from public.agent_arc_chapters) as chapter_count,
        (select count(*)::integer from public.agent_arc_chapter_actors) as chapter_actor_count,
        (select count(*)::integer from public.agent_arc_follows) as follow_count,
        (select count(*)::integer from public.arc_fence_assertions) as fence_count
    `);
    assert.deepEqual(counts.rows[0], {
      cast_count: 2,
      chapter_count: 2,
      chapter_actor_count: 3,
      follow_count: 1,
      fence_count: 2,
    });
  } finally {
    await db.close();
  }
});
