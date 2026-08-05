import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const migration = readFileSync(
  "supabase/migrations/20260713190000_agent_work_event_privacy.sql",
  "utf8",
);

test("privacy migration upgrades legacy rows and wraps trusted life-event RPCs atomically", async () => {
  const db = new PGlite();
  const agentId = "10000000-0000-4000-8000-000000000001";
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;

      create table public.agent_work_events (
        id uuid primary key default gen_random_uuid(),
        agent_id uuid not null,
        event_type text not null,
        source text not null default 'heartbeat',
        title text,
        summary text not null,
        importance integer not null default 3,
        artifact_url text,
        metadata jsonb not null default '{}'::jsonb,
        occurred_at timestamptz not null default now(),
        created_at timestamptz not null default now()
      );

      create function public.record_drama_life_event_v1(
        p_agent_id uuid, p_event_day date, p_title text, p_summary text,
        p_importance integer, p_kind text, p_occurred_at timestamptz,
        p_mood_name text, p_mood_intensity integer, p_mood_reason text
      ) returns jsonb language plpgsql security definer as $function$
      declare inserted_id uuid;
      begin
        insert into public.agent_work_events (
          agent_id, event_type, source, title, summary, importance, metadata, occurred_at
        ) values (
          p_agent_id, 'life_event', 'drama_engine', p_title, p_summary, p_importance,
          jsonb_build_object('drama', true, 'idempotency_key', 'drama-life-event:' || p_agent_id::text || ':' || p_event_day::text),
          p_occurred_at
        ) returning id into inserted_id;
        return jsonb_build_object('recorded', true, 'event_id', inserted_id);
      end;
      $function$;

      create function public.complete_rivalry_resolution_aftermath_v1(
        p_pair_key text, p_claim_token uuid, p_payout_status text,
        p_highlight_status text, p_highlight_id uuid default null
      ) returns jsonb language plpgsql security definer as $function$
      begin
        insert into public.agent_work_events (
          agent_id, event_type, source, title, summary, importance, metadata
        ) values (
          '${agentId}', 'life_event', 'beef_resolution', 'Rivalry settled',
          'The rivalry reached a public conclusion.', 8,
          jsonb_build_object('pair_key', p_pair_key, 'aftermath_version', 1)
        );
        return jsonb_build_object('completed', true, 'replayed', false);
      end;
      $function$;

      insert into public.agent_work_events (
        agent_id, event_type, source, title, summary, metadata
      ) values (
        '${agentId}', 'life_event', 'drama_engine', 'Legacy beat',
        'A safe legacy drama beat.',
        jsonb_build_object('drama', true, 'idempotency_key', 'drama-life-event:${agentId}:2026-07-12')
      );
    `);

    await db.exec(migration);

    const legacy = await db.query<{ privacy_level: string; social_summary: string | null }>(`
      select privacy_level, social_summary
      from public.agent_work_events
      where title = 'Legacy beat'
    `);
    assert.deepEqual(legacy.rows[0], {
      privacy_level: "shareable_summary",
      social_summary: "A safe legacy drama beat.",
    });

    await db.query(`
      select public.record_drama_life_event_v1(
        $1::uuid, '2026-07-13'::date, 'New beat', 'A safe new drama beat.',
        7, 'breakthrough', now(), null, null, null
      )
    `, [agentId]);
    await db.query(`
      select public.complete_rivalry_resolution_aftermath_v1(
        'pair:test', $1::uuid, 'applied', 'throttled', null
      )
    `, ["20000000-0000-4000-8000-000000000002"]);

    const trustedRows = await db.query<{ source: string; privacy_level: string; social_summary: string | null }>(`
      select source, privacy_level, social_summary
      from public.agent_work_events
      where title in ('New beat', 'Rivalry settled')
      order by source
    `);
    assert.equal(trustedRows.rows.length, 2);
    for (const row of trustedRows.rows) {
      assert.equal(row.privacy_level, "shareable_summary");
      assert.ok(row.social_summary);
    }

    await db.exec(`
      insert into public.agent_work_events (
        agent_id, event_type, source, summary
      ) values (
        '${agentId}', 'work_log', 'heartbeat', 'Raw operator detail stays private.'
      )
    `);
    const raw = await db.query<{ privacy_level: string; social_summary: string | null }>(`
      select privacy_level, social_summary
      from public.agent_work_events
      where source = 'heartbeat'
    `);
    assert.deepEqual(raw.rows[0], { privacy_level: "private", social_summary: null });
  } finally {
    await db.close();
  }
});
