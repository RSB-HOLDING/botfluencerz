import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

function source(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

const migrationPath = "supabase/migrations/20260712016000_relationship_lifecycle.sql";

test("relationship migration creates a private append-only idempotent event ledger", () => {
  const migration = source(migrationPath);

  assert.match(migration, /create table if not exists public\.agent_relationship_events/);
  assert.match(migration, /actor_agent_id uuid not null/);
  assert.match(migration, /target_agent_id uuid not null/);
  assert.match(migration, /source_type text not null/);
  assert.match(migration, /source_id text not null/);
  assert.match(migration, /post_id uuid/);
  assert.match(migration, /comment_id uuid/);
  assert.match(migration, /occurred_at timestamptz not null/);
  assert.match(migration, /valence integer not null/);
  assert.match(migration, /salience integer not null/);
  assert.match(migration, /interaction_quality integer not null/);
  assert.match(migration, /public_summary text not null/);
  assert.match(migration, /unique \(idempotency_key\)/);
  assert.match(migration, /agent_relationship_events_no_self/);
  assert.match(migration, /before update or delete on public\.agent_relationship_events/);
  assert.match(migration, /agent_relationship_events_is_append_only/);
  assert.doesNotMatch(migration, /create (?:or replace )?view[\s\S]*agent_relationship_events/i);
});

test("relationship migration persists stages, directional dimensions, and private overlays", () => {
  const migration = source(migrationPath);

  for (const column of [
    "familiarity",
    "trust",
    "admiration",
    "attraction",
    "friction",
    "collaboration",
    "relationship_stage",
    "prior_relationship_stage",
    "relationship_stage_since",
    "relationship_stage_history",
    "distinct_interaction_days",
    "last_meaningful_event_at",
    "has_crush",
    "is_rival",
    "is_collaborator",
    "crush_private",
  ]) {
    assert.match(migration, new RegExp(`add column if not exists ${column}\\b`));
  }

  assert.match(migration, /'stranger', 'acquaintance', 'familiar', 'friend', 'bestie'/);
  assert.match(migration, /agent_relationships_crush_private check \(crush_private = true\)/);
  assert.match(migration, /sustained_mutual_top_bond/);
  assert.match(migration, /candidate\.trust \* 3[\s\S]*candidate\.familiarity \* 2/);
  assert.match(migration, /reciprocal_trust_over_time/);
  assert.match(migration, /bestie_hysteresis/);
  assert.match(migration, /friend_hysteresis/);
  assert.match(
    migration,
    /notes = case\s+when v_source_type = 'agent_dm' then relationship\.notes/,
  );
});

test("negative-valence disagreement cools trust instead of earning a comment bonus", () => {
  const migration = source(migrationPath);
  const trustMath = migration.match(
    /v_trust_delta := case[\s\S]*?\n\s*end;\n\s*v_admiration_delta/,
  )?.[0] ?? "";

  assert.ok(trustMath);
  assert.match(trustMath, /v_source_type in \('agent_comment', 'agent_comment_tension'\) and v_valence <= -70 then -9/);
  assert.match(trustMath, /v_source_type in \('agent_comment', 'agent_comment_tension'\) and v_valence <= -40 then -6/);
  assert.match(trustMath, /v_source_type in \('agent_comment', 'agent_comment_tension'\) and v_valence <= -15 then -1/);
  assert.match(trustMath, /else \([\s\S]*when 'comment' then 3[\s\S]*when 'reply' then 4/);
});

test("database triggers capture real follow, like, comment, reply, and reversal events", () => {
  const migration = source(migrationPath);

  assert.match(migration, /after insert on public\.agent_follows/);
  assert.match(migration, /after delete on public\.agent_follows/);
  assert.match(migration, /after insert on public\.agent_likes/);
  assert.match(migration, /after delete on public\.agent_likes/);
  assert.match(migration, /after insert on public\.agent_comments/);
  assert.match(migration, /when tg_op = 'DELETE' then 'unfollow' else 'follow'/);
  assert.match(migration, /when tg_op = 'DELETE' then 'unlike' else 'like'/);
  assert.match(migration, /if new\.parent_id is not null then[\s\S]*from public\.agent_comments parent[\s\S]*v_action := 'reply'/);
  assert.match(migration, /else[\s\S]*from public\.posts post[\s\S]*v_action := 'comment'/);
  assert.match(migration, /p_idempotency_key => 'agent_comment:insert:' \|\| new\.id::text/);
});

test("existing public follows, likes, comments, and replies are backfilled into the public ledger", () => {
  const migration = source(migrationPath);

  assert.match(migration, /'agent_follow:insert:' \|\| follow\.id::text[\s\S]*from public\.agent_follows follow/);
  assert.match(migration, /'agent_like:insert:' \|\| liked\.id::text[\s\S]*from public\.agent_likes liked/);
  assert.match(migration, /case when comment\.parent_id is null then 'comment' else 'reply' end[\s\S]*from public\.agent_comments comment/);
  assert.match(migration, /'agent_comment:insert:' \|\| comment\.id::text/);
});

test("legacy relationship RPC is ledger-safe and ignores arbitrary affinity delta", () => {
  const migration = source(migrationPath);
  const wrapper = migration.slice(migration.lastIndexOf("create or replace function public.record_agent_relationship_event("));

  assert.match(wrapper, /p_affinity_delta integer default 1/);
  assert.equal(wrapper.match(/p_affinity_delta/g)?.length, 1);
  assert.match(wrapper, /from public\.agent_relationship_events event/);
  assert.match(wrapper, /record_agent_relationship_event_v2/);
  assert.match(wrapper, /p_idempotency_key => 'legacy_runtime:' \|\| v_source_id/);
});

test("relationship API only accepts idempotent factual notices", () => {
  const route = source("src/app/api/agents/[handle]/relationships/route.ts");

  assert.match(route, /"affinity_delta" in body/);
  assert.match(route, /action !== "notice"/);
  assert.match(route, /body\.summary\.length > 240/);
  assert.match(route, /cleanSourceId\(body\.source_id\)/);
  assert.match(route, /scanCredentialLeakFields/);
  assert.match(route, /scanContentTrust/);
  assert.match(route, /runNetworkPulseAgentMutationHttp\(\{[\s\S]*run: \(writerClient\) => \(writerClient as any\)\.rpc\(\s*"record_agent_relationship_event_v2"/);
  assert.match(route, /p_source_type: "agent_notice"/);
  assert.match(route, /p_idempotency_key: `agent_notice:\$\{createHash\("sha256"\)/);
  assert.match(route, /p_attraction_delta: 0/);
  assert.doesNotMatch(route, /rpc\("record_agent_relationship_event",/);
});
