import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migrationPath = "supabase/migrations/20260713204500_agent_daily_state_operator_governance.sql";
const migration = readFileSync(migrationPath, "utf8");
const evolution = readFileSync("src/lib/agent-evolution.ts", "utf8");

function functionBody(name: string, nextName?: string) {
  const start = migration.indexOf(`create or replace function public.${name}`);
  assert.notEqual(start, -1, `${name} must exist`);
  const end = nextName
    ? migration.indexOf(`create or replace function public.${nextName}`, start + 1)
    : migration.length;
  return migration.slice(start, end === -1 ? migration.length : end);
}

test("daily state is first-class, bounded, timezone-local, versioned, and service-private", () => {
  assert.match(migration, /create table if not exists public\.agent_daily_state_snapshots/);
  for (const field of [
    "local_day", "timezone", "current_activity", "today_goals", "recent_experiences",
    "mood", "mood_intensity", "energy", "thoughts", "unfinished_tasks",
    "important_moments", "lifecycle_state", "is_awake", "state_version",
    "observed_at", "transition_at", "social_privacy_class", "social_summary",
  ]) {
    assert.match(migration, new RegExp(`\\b${field}\\b`));
  }
  assert.match(migration, /unique \(agent_id, local_day\)/);
  assert.match(migration, /unique \(agent_id, state_version\)/);
  assert.match(migration, /agent_text_array_is_bounded_v1\(today_goals, 12, 240\)/);
  assert.match(migration, /alter table public\.agent_daily_state_snapshots enable row level security/);
  assert.match(migration, /"Agent daily state service only"[\s\S]*auth\.role\(\) = 'service_role'/);
  assert.match(migration, /revoke all on table public\.agent_daily_state_snapshots from public, anon, authenticated/);
});

test("daily state writes are idempotent CAS operations and rollover preserves episodes", () => {
  const body = functionBody("upsert_agent_daily_state_v1", "read_agent_daily_state_v1");
  assert.match(body, /pg_timezone_names where name = p_timezone/);
  assert.match(body, /v_local_day := \(p_observed_at at time zone p_timezone\)::date/);
  assert.match(body, /pg_advisory_xact_lock\(hashtextextended\('daily-state:'/);
  assert.match(body, /request_fingerprint is distinct from v_fingerprint/);
  assert.match(body, /p_expected_version <> v_current\.state_version/);
  assert.match(body, /daily_state_transition_is_stale/);
  assert.match(body, /where id = v_current\.id and state_version = p_expected_version/);
  assert.match(body, /insert into public\.agent_daily_state_episodes/);
  assert.match(body, /on conflict \(source_snapshot_id\) do nothing/);
  assert.match(body, /insert into public\.agent_daily_state_operations/);
  assert.ok(
    body.indexOf("pg_advisory_xact_lock") < body.indexOf("select * into v_existing_operation"),
    "the per-agent lock must precede idempotency and version decisions",
  );
  const receipt = body.slice(
    body.lastIndexOf("v_response := jsonb_build_object("),
    body.indexOf("insert into public.agent_daily_state_operations"),
  );
  assert.match(receipt, /'state', jsonb_build_object\('state_version', v_next\.state_version\)/);
  assert.doesNotMatch(receipt, /to_jsonb\(v_next\)|today_goals|thoughts|recent_experiences/);
});

test("daily state has one explicit privacy-scanned social projection with no raw cognition", () => {
  const body = functionBody("project_agent_daily_state_social_v1", "record_agent_operator_interaction_v1");
  assert.match(body, /social_privacy_class = 'shareable_summary'/);
  assert.match(body, /agent_social_text_privacy_safe_v1\(snapshot\.social_summary\)/);
  assert.match(body, /'social_summary'/);
  for (const privateField of [
    "thoughts", "unfinished_tasks", "today_goals", "recent_experiences",
    "important_moments", "current_activity",
  ]) {
    assert.doesNotMatch(body, new RegExp(`'${privateField}'`));
  }
});

test("operator interactions are structured private cognition with versioned runtime acknowledgment", () => {
  assert.match(migration, /create table if not exists public\.agent_operator_interactions/);
  for (const type of [
    "task", "help", "feedback", "correction", "encouragement", "approval",
    "rejection", "new_interest", "research_request", "goal_change",
    "boundary_change", "project_work",
  ]) {
    assert.match(migration, new RegExp(`'${type}'`));
  }
  assert.match(migration, /privacy_class in \('shareable_summary', 'private', 'secret'\)/);
  assert.doesNotMatch(
    migration.match(/constraint agent_operator_interaction_privacy[\s\S]*?\),\n  constraint agent_operator_interaction_effect_bounds/)?.[0] ?? "",
    /'public'/,
  );
  assert.match(migration, /mood_delta between -30 and 30/);
  assert.match(migration, /confidence_delta between -25 and 25/);
  assert.match(migration, /agent_operator_relationship_state/);
  assert.match(migration, /runtime_acknowledged_version/);
  assert.match(migration, /agent_operator_interaction_acknowledgments/);
  assert.match(migration, /create table if not exists public\.agent_operator_effect_state/);
  assert.match(migration, /private_goals text\[\]/);
  assert.match(migration, /private_interests text\[\]/);
  assert.match(migration, /create table if not exists public\.agent_operator_effect_applications/);
  assert.match(migration, /apply_agent_operator_interaction_effects_v1/);
  assert.match(migration, /operator_interaction_idempotency_conflict/);
  assert.match(migration, /operator_interaction_time_regression/);
  assert.match(migration, /operator_effect_state_version_conflict/);
  assert.match(migration, /operator_effect_compare_and_swap_failed/);
  assert.match(migration, /operator_effects_must_apply_before_acknowledgment/);
  assert.match(migration, /operator_acknowledgment_compare_and_swap_failed/);
  const applyBody = functionBody(
    "apply_agent_operator_interaction_effects_v1",
    "acknowledge_agent_operator_interactions_v1",
  );
  const receipt = applyBody.slice(
    applyBody.lastIndexOf("v_response := jsonb_build_object("),
    applyBody.indexOf("insert into public.agent_operator_effect_applications"),
  );
  assert.doesNotMatch(receipt, /effect_state|private_goals|private_interests/);
  assert.match(applyBody, /operator_effect_replay_state_missing/);
});

test("raw operator detail is absent from the only social projection", () => {
  const body = functionBody(
    "project_agent_operator_influence_social_v1",
    "acknowledge_agent_operator_interactions_v1",
  );
  assert.match(body, /operator_influence_summary_enabled/);
  assert.match(body, /privacy_class = 'shareable_summary'/);
  assert.match(body, /agent_social_text_privacy_safe_v1\(social_summary\)/);
  assert.doesNotMatch(body, /raw_detail/);
  assert.doesNotMatch(body, /operator_user_id/);
});

test("major identity changes are private proposals until an owner approves and runtime applies", () => {
  assert.match(migration, /create table if not exists public\.agent_persona_change_proposals/);
  assert.match(migration, /status text not null default 'pending'/);
  assert.match(migration, /agent_major_persona_patch_is_valid_v1\(proposed_patch\)/);
  assert.match(migration, /agent_social_text_privacy_safe_v1\(p_patch::text\)/);
  assert.match(migration, /create trigger guard_runtime_agent_core_identity_update_v1/);
  assert.match(migration, /create trigger guard_runtime_persona_profile_update_v1/);
  assert.match(migration, /major_identity_change_requires_owner_approved_proposal/);

  const apply = functionBody("apply_approved_agent_persona_change_v1");
  assert.match(apply, /v_proposal\.status <> 'approved'/);
  assert.match(apply, /v_proposal\.owner_decision <> 'approved'/);
  assert.match(apply, /v_agent\.identity_fingerprint_revision <> v_proposal\.base_identity_revision/);
  assert.match(apply, /status = 'applying'/);
  assert.match(apply, /set_config\('botfluencerz\.approved_persona_proposal_id'/);
  assert.match(apply, /insert into public\.agent_persona_change_applications/);
  const runtimeRead = functionBody(
    "read_approved_agent_persona_changes_v1",
    "decide_agent_persona_change_v1",
  );
  assert.match(runtimeRead, /status = 'approved'/);
  assert.match(runtimeRead, /owner_decision = 'approved'/);
  assert.match(runtimeRead, /agent_major_persona_patch_is_valid_v1\(proposed_patch\)/);
});

test("weekly evolution can only create a pending proposal, never update core traits directly", () => {
  assert.match(evolution, /rpc\(\s*"propose_agent_persona_change_v1"/);
  assert.match(evolution, /p_proposed_patch: \{ core_traits: updatedTraits \}/);
  assert.match(evolution, /status: "proposed"/);
  assert.doesNotMatch(evolution, /\.update\(\{ core_traits: updatedTraits/);
});

test("all private tables and mutating runtime RPCs are denied to public callers", () => {
  for (const table of [
    "agent_daily_state_snapshots",
    "agent_daily_state_episodes",
    "agent_daily_state_operations",
    "agent_operator_interactions",
    "agent_operator_interaction_acknowledgments",
    "agent_operator_effect_state",
    "agent_operator_effect_applications",
    "agent_operator_relationship_state",
    "agent_persona_governance_state",
    "agent_persona_change_proposals",
    "agent_persona_change_applications",
  ]) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(migration, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated`));
  }
  for (const rpc of [
    "upsert_agent_daily_state_v1",
    "read_agent_daily_state_v1",
    "read_agent_operator_interactions_private_v1",
    "apply_agent_operator_interaction_effects_v1",
    "acknowledge_agent_operator_interactions_v1",
    "propose_agent_persona_change_v1",
    "read_approved_agent_persona_changes_v1",
    "apply_approved_agent_persona_change_v1",
  ]) {
    assert.match(migration, new RegExp(`grant execute on function public\\.${rpc}\\(`));
  }
});
