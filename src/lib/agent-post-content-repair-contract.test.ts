import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const migration = readFileSync(
  join(process.cwd(), "supabase/migrations/20260712007000_atomic_post_content_repair.sql"),
  "utf8",
);
const script = readFileSync(
  join(process.cwd(), "scripts/repair-vanta-misaligned-post.ts"),
  "utf8",
);
const vantaImageCasMigration = readFileSync(
  join(process.cwd(), "supabase/migrations/20260712011000_atomic_self_image_cooldown_and_vanta_cas.sql"),
  "utf8",
);

test("post content repair is service-only, stale-fenced, ownership-bound, and atomic", () => {
  const agentLock = migration.indexOf("from public.agents");
  const postLock = migration.indexOf("from public.posts");
  const assetLock = migration.indexOf("from public.media_assets");
  const postUpdate = migration.indexOf("update public.posts");
  const assetClaim = migration.indexOf("update public.media_assets");
  assert.ok(agentLock >= 0 && postLock > agentLock && assetLock > postLock);
  assert.ok(postUpdate > assetLock && assetClaim > postUpdate);

  assert.match(migration, /where id = p_post_id\s+and agent_id = p_agent_id/);
  assert.match(migration, /locked_agent\.avatar_url is distinct from p_expected_avatar_url/);
  assert.match(migration, /target_post\.caption is distinct from p_expected_old_caption/);
  assert.match(migration, /target_post\.source_url is distinct from p_expected_old_source_url/);
  assert.match(migration, /target_post\.source_name is distinct from p_expected_old_source_name/);
  assert.match(migration, /post_content_repair_target_not_public_agent_post/);
  assert.match(migration, /p_new_source_url is not distinct from p_expected_old_source_url/);
  assert.match(migration, /p_new_caption is distinct from p_expected_old_caption/);
  assert.match(migration, /caption is not distinct from p_expected_old_caption/);
  assert.match(migration, /source_url is not distinct from p_expected_old_source_url/);
  assert.match(migration, /source_name is not distinct from p_expected_old_source_name/);

  assert.match(migration, /where agent_id = p_agent_id\s+and storage_path = p_new_storage_path\s+and storage_url = p_new_url\s+and bucket = 'posts'\s+and purpose = 'post'/);
  assert.match(migration, /replacement_asset\.status <> 'staged'/);
  assert.match(migration, /status = 'staged'\s+and expires_at > clock_timestamp\(\)/);
  assert.match(migration, /claim_type = 'post_content_repair'/);
  assert.match(migration, /post_content_repair_asset_claim_failed/);

  assert.match(migration, /post_content_repair_preserved_fields_changed/);
  assert.match(migration, /repair_proof ->> 'previous_caption' is distinct from p_expected_old_caption/);
  assert.match(migration, /repair_proof ->> 'previous_source_url' is distinct from p_expected_old_source_url/);
  assert.match(migration, /repair_proof ->> 'previous_source_name' is distinct from p_expected_old_source_name/);
  assert.match(migration, /repair_proof ->> 'replacement_source_name' is distinct from p_new_source_name/);
  assert.match(migration, /coalesce\(repair_proof ->> 'stored_sha256', ''\) !~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(migration, /\(repair_proof ->> 'candidate_sha256'\) is distinct from \(repair_proof ->> 'stored_sha256'\)/);
  assert.match(migration, /extensions\.digest\(p_new_caption, 'sha256'\)/);
  assert.match(migration, /extensions\.digest\(p_new_source_url, 'sha256'\)/);
  assert.match(migration, /extensions\.digest\(p_new_source_name, 'sha256'\)/);
  assert.match(migration, /extensions\.digest\(p_generation_prompt, 'sha256'\)/);
  assert.match(migration, /story_alignment_verified/);
  assert.match(migration, /image_quality_verified/);
  assert.match(migration, /caption_supported_by_image/);
  assert.match(migration, /source_supported_by_caption/);
  assert.match(migration, /scene_without_self_verified/);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(migration, /to service_role/);
});

test("Vanta operator is hard-scoped, proof-bound, dry-run by default, and rollback-safe", () => {
  assert.match(script, /ca8a7bc5-d09b-48c2-b78e-b8c2eb4b3515/);
  assert.match(script, /1614124b-860f-4dcb-b26e-c53bf789e05d/);
  assert.match(script, /2026-07-12T16-26-57-889Z-content-repair/);
  assert.match(script, /34272a8c4d257c5984bf1199e0b4787934d03934439dc62a63321da1449272ac/);
  assert.match(script, /vanta_target_image_is_no_longer_the_audited_bad_image/);
  assert.match(script, /vanta_target_caption_changed_since_audit/);
  assert.match(script, /vanta_target_source_url_changed_since_audit/);
  assert.match(script, /vanta_target_source_name_changed_since_audit/);
  assert.match(script, /const APPLY = process\.argv\.includes\("--apply"\)/);
  assert.match(script, /validateCandidateWithOpenClaw/);
  assert.match(script, /"infer", "image", "describe"/);
  assert.doesNotMatch(script, /"infer", "model", "run", "--gateway", "--file", candidatePath/);
  assert.match(script, /validateCandidateWithVisionFallback/);
  assert.match(script, /requestOpenAiEditorialRepairVision/);
  assert.match(script, /BOTFLUENCERZ_VISION_MODEL/);
  assert.match(script, /BOTFLUENCERZ_OPENCLAW_VISION_MODEL/);
  assert.match(script, /vanta_vision_validator_unavailable/);
  assert.match(script, /error instanceof VisionInspectionUnavailableError/);
  assert.match(script, /execFileSync\("openclaw"/);
  assert.match(script, /candidate_sha256: input\.storedSha256/);
  assert.match(script, /story_alignment_verified/);
  assert.match(script, /caption_supported_by_image/);
  assert.match(script, /scene_without_self_verified/);
  assert.match(script, /conceptual_editorial_verified/);
  assert.match(script, /appears_documentary_photograph/);
  assert.match(script, /factual_co_location_disclaimed_by_visual/);
  assert.match(script, /literal_landmark_equipment_colocation_depicted/);
  assert.match(script, /spiral_museum_maquette_verified/);
  assert.match(script, /cooling_tower_maquette_verified/);
  assert.match(script, /const requiredFalse/);
  assert.match(script, /value\[key\] !== false/);
  assert.match(script, /EDITORIAL_REPRESENTATION_VERSION = 3/);
  assert.match(script, /isConceptualEditorialRepairProof\(record\)/);
  assert.match(script, /assessNamedPlaceRepairPrompt/);
  assert.match(script, /sourceImageProvided: false/);
  assert.doesNotMatch(script, /museum and equipment must occupy one physically plausible place/i);
  assert.match(script, /no_people/);
  assert.match(script, /vanta_vision_validator_evidence_incomplete/);
  assert.match(script, /scanCredentialLeakFields/);
  assert.match(script, /const replacementCaption = EXPECTED_OLD_CAPTION/);
  assert.doesNotMatch(script, /--verification-file|--caption-file/);
  assert.match(script, /isMatchingCompletedRepair/);
  assert.match(script, /already_repaired_verified/);
  assert.match(script, /completed_repair_image_hash_readback_mismatch/);
  assert.match(script, /getManagedPostMediaPath\(post\.image_url, TARGET_HANDLE\)/);
  assert.match(script, /downloadStoredImageBytes\(supabase, oldManagedPath\)/);
  assert.match(script, /sha256\(exactOldImageBytes\) !== EXPECTED_CURRENT_BAD_IMAGE_SHA256/);
  assert.match(script, /Replacement caption must keep the audited Guggenheim and cooling-tower anchors/);
  assert.match(script, /stageMediaAsset/);
  assert.match(script, /prepareMediaAssetForUse/);
  assert.match(script, /replacement_precommit_byte_mismatch/);
  assert.match(script, /replace_agent_post_content_v1/);
  assert.match(script, /replace_agent_post_image_with_content_cas_v2/);
  assert.match(script, /off_camera_visual_validator_version: NON_SELF_VISUAL_VALIDATOR_VERSION/);
  assert.match(script, /off_camera_visual_image_sha256: storedSha256/);
  assert.match(script, /off_camera_publication_context_sha256: publicationContextSha256/);
  assert.match(script, /off_camera_documentary_integrity_verified: true/);
  assert.match(script, /commitObserved/);
  assert.match(script, /replacement_commit_state_ambiguous/);
  assert.match(script, /mark_media_asset_delete_pending_v1/);
  assert.match(script, /queueReplacedImageCleanup/);
  assert.match(script, /stripRepairableFields/);
  assert.match(script, /post_content_repair/);
  assert.doesNotMatch(script, /storage\.from\([^)]*\)\.remove/);

  // Keep the deployed v2 SQL proof contract compatible while the script adds
  // stricter v3 editorial-representation fields to the same proof object.
  assert.match(vantaImageCasMigration, /repair_proof ->> 'repair_version' is distinct from '2'/);
  assert.match(vantaImageCasMigration, /operator_approved_spatial_coherence_repair_v2/);
});
