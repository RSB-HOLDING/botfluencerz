import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const migration = readFileSync(
  join(process.cwd(), "supabase/migrations/20260712006000_atomic_post_image_repair.sql"),
  "utf8",
);
const script = readFileSync(
  join(process.cwd(), "scripts/repair-drifted-agent-post-images.ts"),
  "utf8",
);
const recentSelfHelper = readFileSync(
  join(process.cwd(), "src/lib/agent-recent-self-novelty.ts"),
  "utf8",
);

test("post image replacement is service-only, compare-and-swap, and claims staged media atomically", () => {
  const rowLock = migration.indexOf("for update");
  const postUpdate = migration.indexOf("update public.posts");
  const assetClaim = migration.indexOf("update public.media_assets");
  assert.ok(rowLock >= 0 && postUpdate > rowLock && assetClaim > postUpdate);
  assert.match(migration, /image_url = p_expected_old_url/);
  assert.match(migration, /locked_agent\.avatar_url is distinct from p_expected_avatar_url/);
  assert.match(migration, /locked_agent\.avatar_url = target_post\.image_url/);
  assert.match(migration, /post_image_repair_preserved_fields_changed/);
  assert.match(migration, /claim_type = 'post_image_repair'/);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(migration, /to service_role/);
});

test("operator repair requires deterministic reference provenance, local clone gates, and rollback-safe cleanup", () => {
  assert.match(script, /Pass 1-20 explicit post IDs/);
  assert.match(script, /const FORCE_REPAIR = process\.argv\.includes\("--force-repair"\)/);
  assert.match(script, /--composition-manifest=/);
  assert.match(script, /parsePostImageRepairCompositionManifest/);
  assert.match(script, /forced_repair_requires_concrete_composition_override/);
  assert.doesNotMatch(script, /BOTFLUENCERZ_REPAIR_SCENE_OVERRIDE/);
  assert.match(script, /revealMode: "show_self"/);
  assert.match(script, /isolateCanonicalIdentityReference\(canonical\.bytes\)/);
  assert.match(script, /stagedReferencePath: generationReferencePath/);
  assert.match(script, /assessImagePerceptualNovelty\(\s*existing\.bytes,\s*sanitized\.bytes/);
  assert.match(script, /assessDeterministicShowSelfProvenance/);
  assert.match(script, /canonicalAvatarSha256: sha256\(canonical\.bytes\)/);
  assert.doesNotMatch(script, /verifyAgentVisualIdentityFromUrls/);
  assert.doesNotMatch(script, /BOTFLUENCERZ_VISION_MODEL/);
  assert.match(script, /original_post_was_not_show_self/);
  assert.match(script, /replacement_precommit_byte_mismatch/);
  assert.match(script, /replace_agent_post_image_v1/);
  assert.match(script, /mark_media_asset_delete_pending_v1/);
  assert.match(script, /const MAX_IMAGE_REPAIR_HISTORY = 5/);
  assert.match(script, /metadata\.image_repair_history/);
  assert.match(script, /metadata\.image_repair/);
  assert.match(script, /history\.slice\(-MAX_IMAGE_REPAIR_HISTORY\)/);
  assert.match(script, /image_repair_history: imageRepairHistory/);
  assert.match(script, /visual_identity_validator_version: DETERMINISTIC_VISUAL_PROVENANCE_VERSION/);
  assert.match(script, /visual_identity_confidence: null/);
  assert.match(script, /visual_provenance_proves_pixel_semantics:/);
  assert.match(script, /visual_identity_image_sha256: sha256\(generated\.bytes\)/);
  assert.match(script, /visual_identity_reference_isolation_version/);
  assert.match(script, /visual_novelty_history_count: visualNoveltyCheckedCount/);
  assert.match(script, /visual_novelty_history_version: "target-recent-and-batch-perceptual-v1"/);
  assert.match(script, /visual_novelty_checked_post_ids/);
  assert.match(script, /target_previous_image_novelty_proof/);
  assert.match(script, /imageSha256: sha256\(existing\.bytes\)/);
  assert.match(script, /perceptualNovelty: currentImagePerceptualNovelty/);
  assert.match(script, /recent_self_novelty_proofs/);
  assert.match(script, /original_scene_intent: generated\.originalSceneIntent/);
  assert.match(script, /replacement_image_sha256: sha256\(generated\.bytes\)/);
  assert.doesNotMatch(script, /deleteTrackedMediaAsset/);
});

test("repair candidates must clear local perceptual novelty against other recent self-posts", () => {
  assert.match(recentSelfHelper, /excludePostId\?: string \| null/);
  assert.match(recentSelfHelper, /query = query\.neq\("id", input\.excludePostId\)/);
  assert.match(script, /excludePostId: input\.post\.id/);
  assert.match(script, /historyMode: "repair"/);
  assert.match(script, /recent_self_history_included_target_post/);
  assert.match(script, /recent_self_history_changed_before_commit/);

  const loop = script.indexOf("for (const reference of recentSelfReferences)");
  const perceptual = script.indexOf("assessImagePerceptualNovelty(\n          reference.bytes", loop);
  const accepted = script.indexOf('status: input.localCandidate && !APPLY', loop);
  assert.ok(loop >= 0 && perceptual > loop && accepted > perceptual);
  assert.match(script, /recentSelfNovelty\.length !== recentSelfReferences\.length/);
  assert.match(script, /image_sha256: proof\.imageSha256/);
  assert.match(script, /novelty_score: null/);
  assert.match(script, /perceptual_hash_distance: proof\.perceptualNovelty\.perceptualHashDistance/);
  const preCasFence = script.lastIndexOf("await assertRecentSelfHistoryFence");
  const cas = script.indexOf('"replace_agent_post_image_v1"', preCasFence);
  assert.ok(preCasFence >= 0 && cas > preCasFence);
});

test("repair generation keeps OpenClaw image generation but has no paid visual verifier dependency", () => {
  assert.match(script, /execFileSync\("openclaw", args/);
  assert.match(script, /assessDeterministicShowSelfProvenance/);
  assert.doesNotMatch(script, /verifyAgentVisualIdentityFromUrls/);
  assert.doesNotMatch(script, /visual_validator_unavailable/);
});

test("same-invocation repairs are ledgered only after CAS and exact-byte readback", () => {
  const cas = script.indexOf('"replace_agent_post_image_v1"');
  const exactReadback = script.indexOf("exactReadback.equals(generated.bytes)", cas);
  const ledgerAppend = script.indexOf("sameInvocationReferences.push", exactReadback);
  assert.ok(cas >= 0 && exactReadback > cas && ledgerAppend > exactReadback);
  assert.match(script, /sameInvocationReferences: committedReferencesByAgent\.get\(agent\.id\) \?\? \[\]/);
  assert.match(script, /source: "same_invocation"/);
  assert.match(script, /seenReferenceDigests/);
  assert.match(script, /seenReferenceUrls/);
  assert.match(script, /message\.startsWith\("post_commit_"\)/);
});

test("reviewed local candidates are explicit, bounded regular files and skip image generation", () => {
  assert.match(script, /--candidate-manifest=/);
  assert.match(script, /parsePostImageRepairCandidateManifest/);
  assert.match(script, /candidate_manifest_requires_force_repair/);
  assert.match(script, /candidate_and_composition_manifest_overlap/);
  assert.match(script, /candidate_manifest_path_must_be_absolute/);
  assert.match(script, /lstatSync\(resolve\(entry\.candidatePath\)\)/);
  assert.match(script, /stat\.isFile\(\)/);
  assert.match(script, /stat\.size < 1 \|\| stat\.size > MAX_BYTES/);
  const localBranch = script.indexOf("if (input.localCandidate)");
  const localRead = script.indexOf("readFileSync(resolve(input.localCandidate.candidatePath))", localBranch);
  const generationBranch = script.indexOf("buildOpenClawImageArgs", localRead);
  assert.ok(localBranch >= 0 && localRead > localBranch && generationBranch > localRead);
  assert.match(script, /maxAttempts = input\.localCandidate \? 1 : 2/);
  assert.match(script, /operator_reviewed_local_candidate/);
  assert.match(script, /candidate_input_sha256/);
});
