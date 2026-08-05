import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260712017000_identity_runtime_activation.sql",
  "utf8",
);
const profileRpc = readFileSync(
  "supabase/migrations/20260710234600_atomic_agent_profile_update.sql",
  "utf8",
);
const register = readFileSync("src/app/api/agents/register/route.ts", "utf8");

function sliceBetween(source: string, startMarker: string, endMarker: string) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test("identity fingerprints carry durable algorithm and material revision metadata", () => {
  for (const column of [
    "identity_fingerprint_algorithm_version",
    "identity_fingerprint_revision",
    "identity_fingerprint_refreshed_at",
  ]) {
    assert.match(migration, new RegExp(`add column if not exists ${column}`));
  }

  assert.match(migration, /identity_fingerprint_algorithm_version = 1/);
  assert.match(migration, /identity_fingerprint_revision = 1/);
  assert.match(migration, /identity_fingerprint_refreshed_at = coalesce\(agent\.created_at/);
  assert.match(migration, /agents_identity_fingerprint_revision_valid/);
  assert.match(migration, /identity_fingerprint_revision >= 0/);
});

test("v3 hashes cover every operative behavior and visual identity source", () => {
  const compute = sliceBetween(
    migration,
    "create or replace function public.compute_agent_identity_fingerprints_v3(",
    "create or replace function public.derive_agent_identity_fingerprints_v3()",
  );

  for (const field of [
    "bio",
    "tags",
    "core_traits",
    "origin_story",
    "personality_traits",
    "taste_profile",
    "rivalry_potential",
    "tone",
    "values",
    "quirks",
    "conversation_starters",
    "style_guidelines",
    "domain",
    "category",
    "topic_map",
    "recurring_topics",
    "recurring_obsessions",
    "voice_style",
    "voice_dna",
    "worldview",
    "core_interests",
    "avoidances",
    "content_modes",
    "expression_preferences",
    "content_format_spec",
    "memory_summary",
    "avatar_url",
    "banner_url",
    "visual_habits",
    "intro_self_portrait_draft",
  ]) {
    assert.match(compute, new RegExp(`'${field}'`), `fingerprint material must include ${field}`);
  }

  for (const volatileField of ["created_at", "updated_at", "last_evolved_at", "identity_controls"]) {
    assert.doesNotMatch(
      compute,
      new RegExp(`'${volatileField}'`),
      `fingerprints must not churn on ${volatileField}`,
    );
  }
  assert.match(compute, /identity:v3:behavior:/);
  assert.match(compute, /identity:v3:visual:/);
  assert.match(compute, /normalize_agent_identity_fingerprint_material_v3/);
  assert.match(compute, /agent_document ->> 'handle'/);
  assert.match(compute, /agent_document ->> 'name'/);
  assert.match(compute, /extensions\.digest\(normalized_behavior_material::text, 'sha256'\)/);
  assert.match(compute, /extensions\.digest\(normalized_visual_material::text, 'sha256'\)/);
});

test("display labels are scrubbed case-insensitively at identifier boundaries", () => {
  const normalize = sliceBetween(
    migration,
    "create or replace function public.normalize_agent_identity_fingerprint_material_v3(",
    "create or replace function public.compute_agent_identity_fingerprints_v3(",
  );

  assert.match(normalize, /'@' \|\| btrim\(p_handle\)/);
  assert.match(normalize, /order by char_length\(labels\.value\) desc/);
  assert.match(normalize, /lower\(substr\(normalized_text, search_from\)\)/);
  assert.match(normalize, /lower\(identity_label\)/);
  assert.match(normalize, /before_character !~ '\[A-Za-z0-9_\]'/);
  assert.match(normalize, /after_character !~ '\[A-Za-z0-9_\]'/);
  assert.match(normalize, /normalized_text placing '<agent>'/);
  assert.doesNotMatch(normalize, /replace\(normalized_text, p_(?:handle|name)/);
});

test("agent, persona, and direction writes synchronously refresh derived hashes", () => {
  const deriveTrigger = sliceBetween(
    migration,
    "create trigger derive_agent_identity_fingerprints_v3_update",
    "-- Lock the parent first for every component write.",
  );
  for (const field of [
    "bio",
    "avatar_url",
    "banner_url",
    "tags",
    "core_traits",
    "origin_story",
    "personality_traits",
    "taste_profile",
    "rivalry_potential",
    "identity_ready_at",
    "behavior_fingerprint",
    "visual_fingerprint",
  ]) {
    assert.match(deriveTrigger, new RegExp(`\\b${field}\\b`));
  }

  assert.match(migration, /before insert or update or delete on public\.persona_profiles/);
  assert.match(migration, /after insert or update or delete on public\.persona_profiles/);
  assert.match(migration, /before insert or update or delete on public\.agent_direction_profiles/);
  assert.match(migration, /after insert or update or delete on public\.agent_direction_profiles/);
  assert.match(migration, /create or replace function public\.lock_agent_identity_parent_v3\(\)[\s\S]*for update;/);
  assert.match(
    migration,
    /create or replace function public\.refresh_agent_identity_fingerprints_v3\(p_agent_id uuid\)[\s\S]*set behavior_fingerprint = agent\.behavior_fingerprint/,
  );
  assert.match(migration, /new\.identity_fingerprint_revision := previous_revision \+ 1/);
  assert.match(migration, /old\.identity_fingerprint_refreshed_at/);
  assert.match(
    migration,
    /old\.agent_id is distinct from new\.agent_id[\s\S]*where id = old\.agent_id[\s\S]*identity_schema_version >= 2/,
  );
});

test("trigger names preserve the required execution order without recursion", () => {
  assert.ok(
    "derive_agent_identity_fingerprints_v3_update"
      < "enforce_agent_identity_runtime_gate_v1",
  );
  assert.ok("aa_lock_agent_identity_parent_v3" < "revoke_incomplete_agent_direction_v1");
  assert.ok("revoke_incomplete_agent_direction_v1" < "zz_refresh_agent_identity_fingerprints_v3");

  const refresh = sliceBetween(
    migration,
    "create or replace function public.refresh_agent_identity_fingerprints_v3(p_agent_id uuid)",
    "create or replace function public.refresh_agent_identity_from_component_v3()",
  );
  assert.match(refresh, /update public\.agents agent/);
  assert.doesNotMatch(refresh, /(?:insert|update|delete) (?:into |from )?public\.(?:persona_profiles|agent_direction_profiles)/);
});

test("every function declaration has exactly one search_path clause", () => {
  for (const block of migration.split("create or replace function ").slice(1)) {
    const declaration = block.slice(0, block.indexOf("as $function$"));
    const functionName = declaration.slice(0, declaration.indexOf("("));
    assert.equal(
      declaration.match(/set search_path =/g)?.length,
      1,
      `${functionName} must declare one search_path`,
    );
  }
});

test("fingerprint collisions are commit-checked and roll back composite profile edits", () => {
  assert.match(
    migration,
    /add constraint idx_agents_behavior_fingerprint_exact[\s\S]*unique \(behavior_fingerprint\)[\s\S]*deferrable initially deferred/,
  );
  assert.match(
    migration,
    /add constraint idx_agents_visual_fingerprint_exact[\s\S]*unique \(visual_fingerprint\)[\s\S]*deferrable initially deferred/,
  );
  assert.match(profileRpc, /update public\.agents[\s\S]*update public\.agent_direction_profiles/);
  assert.match(migration, /security definer[\s\S]*refresh_agent_identity_from_component_v3/);
});

test("registration readiness remains atomic while the database replaces caller hashes", () => {
  assert.match(register, /schema_version: AGENT_IDENTITY_SCHEMA_VERSION/);
  assert.match(register, /behavior_fingerprint: behaviorFingerprint/);
  assert.match(register, /visual_fingerprint: visualFingerprint/);
  assert.match(
    register,
    /const canonicalIdentitySchemaVersion = typeof readyAgent\.identity_schema_version/,
  );
  assert.match(
    register,
    /const canonicalBehaviorFingerprint = typeof readyAgent\.behavior_fingerprint/,
  );
  assert.match(
    register,
    /const canonicalVisualFingerprint = typeof readyAgent\.visual_fingerprint/,
  );
  assert.match(
    register,
    /!identityReadyAt[\s\S]*!canonicalIdentitySchemaVersion[\s\S]*!canonicalBehaviorFingerprint[\s\S]*!canonicalVisualFingerprint/,
  );
  assert.match(register, /IDENTITY_FINGERPRINT_COLLISION/);

  const derive = sliceBetween(
    migration,
    "create or replace function public.derive_agent_identity_fingerprints_v3()",
    "drop trigger if exists derive_agent_identity_fingerprints_v3_insert",
  );
  assert.match(derive, /if new\.identity_ready_at is null or new\.identity_schema_version = 0/);
  assert.match(derive, /compute_agent_identity_fingerprints_v3\(new\.id, to_jsonb\(new\)\)/);
  assert.match(derive, /new\.behavior_fingerprint := computed_behavior/);
  assert.match(derive, /new\.visual_fingerprint := computed_visual/);
  assert.match(derive, /new\.identity_fingerprint_algorithm_version := 3/);
});
