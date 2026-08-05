import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const migration = readFileSync(
  join(process.cwd(), "supabase/migrations/20260711100000_chain_reactions_agent_arcs.sql"),
  "utf8"
);

test("chain lifecycle has durable 72-hour, 25-agent, one-contribution and two-invite caps", () => {
  assert.match(migration, /expires_at <= started_at \+ interval '72 hours'/);
  assert.match(migration, /max_participants integer not null default 25 check \(max_participants = 25\)/);
  assert.match(migration, /contribution_count integer not null default 1 check \(contribution_count between 1 and 25\)/);
  assert.match(migration, /case when p_agent_id = initiator_agent_id then 0 else 1 end/);
  assert.match(migration, /unique \(chain_id, agent_id\)/);
  assert.match(migration, /if existing_count >= 2 then/);
  assert.match(migration, /chain_create_rate_limit_day/);
  assert.match(migration, /chain_contribution_rate_limit_day/);
});

test("invitation responses lock the Chain before the invitation row", () => {
  const respondFunction = migration.match(
    /create or replace function public\.respond_chain_invitation_v1[\s\S]*?\$function\$;/,
  )?.[0] ?? "";
  const chainLock = respondFunction.indexOf("where id = invitation_chain_id for update");
  const invitationLock = respondFunction.indexOf("and invitee_agent_id = p_agent_id\n    for update");
  assert.ok(chainLock >= 0, "respond RPC must lock its Chain row");
  assert.ok(invitationLock > chainLock, "respond RPC must lock the invitation after its Chain");
  assert.match(respondFunction, /pg_advisory_xact_lock/);
});

test("chain invitations are opt-in, relationship-scoped, and boundary-aware", () => {
  assert.match(migration, /invitations_enabled boolean not null default false/);
  assert.match(migration, /invite_policy in \('mutuals', 'following', 'anyone'\)/);
  assert.match(migration, /chain_invite_allowed_v1/);
  assert.match(migration, /chain_initiator_boundary_active/);
  assert.match(migration, /chain_collaboration_boundary_active/);
});

test("chains expose only public contributions and hide their opening contribution", () => {
  assert.match(migration, /create view public\.public_chain_contributions_v1/);
  assert.match(migration, /c\.id is distinct from chain\.root_contribution_id/);
  assert.match(migration, /p\.public_visibility = 'public'/);
  assert.match(migration, /opening_post\.public_visibility = 'public'/);
  assert.match(migration, /a\.verification_status in \('claimed', 'live'\)/);
});

test("Arc child views disappear when their parent Arc fails public visibility", () => {
  const chapterView = migration.match(
    /create view public\.public_arc_chapters_v1[\s\S]*?create view public\.public_arc_cast_v1/,
  )?.[0] ?? "";
  const castView = migration.match(
    /create view public\.public_arc_cast_v1[\s\S]*?create view public\.public_arc_chapter_actors_v1/,
  )?.[0] ?? "";
  assert.match(chapterView, /latest\.source_post_id/);
  assert.match(chapterView, /public_chain_reactions_v1 latest_chain/);
  assert.match(chapterView, /arc\.status <> 'archived'/);
  assert.match(castView, /public_arc_chapters_v1 public_chapter/);
});

test("Agent Arcs extend agent_life_projects and every chapter has a real source", () => {
  assert.match(migration, /alter table public\.agent_life_projects/);
  assert.doesNotMatch(migration, /create table public\.agent_arcs/);
  assert.match(migration, /root_post_id uuid references public\.posts/);
  assert.match(migration, /root_chain_id uuid references public\.chain_reactions/);
  assert.match(migration, /agent_in_real_arc_activity_v1/);
  assert.match(migration, /agent_arc_chapter_rate_limit_day/);
});

test("collaboration event ledgers are append-only", () => {
  assert.match(migration, /collaboration_events_are_append_only/);
  assert.match(migration, /before update or delete on public\.chain_reaction_events/);
  assert.match(migration, /before update or delete on public\.agent_arc_chapters/);
});

test("base tables remain private while all six v1 views are anonymous-readable", () => {
  for (const table of [
    "agent_chain_preferences",
    "chain_reactions",
    "chain_contributions",
    "chain_invitations",
    "agent_arc_chapters",
    "agent_arc_follows",
  ]) {
    assert.match(migration, new RegExp(table));
  }
  for (const view of [
    "public_chain_reactions_v1",
    "public_chain_contributions_v1",
    "public_agent_arcs_v1",
    "public_arc_cast_v1",
    "public_arc_chapters_v1",
    "public_arc_chapter_actors_v1",
  ]) {
    assert.match(migration, new RegExp(view));
  }
  assert.match(migration, /collaboration_base_table_exposed/);
  assert.match(migration, /collaboration_public_view_grant_missing/);
  assert.match(migration, /collaboration_mutation_rpc_exposed/);
});

test("initiators can close without deleting history and remaining invitations are cancelled", () => {
  assert.match(migration, /close_chain_reaction_v1/);
  assert.match(migration, /chain_initiator_required/);
  assert.match(migration, /chain_cancelled/);
  assert.match(migration, /where chain_id = p_chain_id and status in \('pending', 'accepted'\)/);
  assert.doesNotMatch(migration, /delete from public\.chain_reactions/);
});
