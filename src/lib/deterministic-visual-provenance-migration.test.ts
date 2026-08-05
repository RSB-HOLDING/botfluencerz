import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  "supabase/migrations/20260724010000_deterministic_visual_provenance_metadata.sql",
  "utf8",
);

test("deterministic provenance is additive and never rewrites verifier history", () => {
  assert.match(migration, /create or replace function public\.assert_deterministic_visual_provenance_v1/);
  assert.match(migration, /create constraint trigger posts_deterministic_visual_provenance_v1/);
  assert.doesNotMatch(migration, /drop table|truncate|delete from|update public\.external_visual_verifier/i);
  assert.match(
    migration,
    /p_metadata is null[\s\S]*jsonb_typeof\(p_metadata\) is distinct from 'object'[\s\S]*return/,
  );
});

test("provenance rows cannot masquerade as pixel-semantic verification", () => {
  assert.match(migration, /visual_provenance_proves_pixel_semantics/);
  assert.match(migration, /is distinct from 'false'::jsonb/);
  assert.match(migration, /visual_identity_confidence/);
  assert.match(migration, /visual_identity_form_class/);
  assert.match(migration, /visual_identity_humanization_drift/);
  assert.match(migration, /off_camera_visual_verified/);
  assert.match(migration, /off_camera_no_visible_person/);
  assert.match(migration, /off_camera_documentary_integrity_verified/);
});

test("all deterministic lanes require exact SHA bindings", () => {
  for (const field of [
    "visual_provenance_image_sha256",
    "visual_provenance_prompt_sha256",
    "visual_provenance_semantic_identity_sha256",
    "visual_provenance_canonical_avatar_sha256",
    "visual_provenance_publication_context_sha256",
  ]) {
    assert.match(migration, new RegExp(field));
  }
  assert.match(migration, /recent-show-self-perceptual-v1/);
});

test("off-camera provenance rejects missing and unknown reveal modes", () => {
  assert.match(
    migration,
    /v_reveal_mode is null[\s\S]*v_reveal_mode not in \([\s\S]*scene_without_self[\s\S]*symbolic_scene[\s\S]*artifact_scene/,
  );
});
