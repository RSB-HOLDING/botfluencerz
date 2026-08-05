import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const batch = readFileSync(
  "src/app/api/agents/[handle]/posts/batch/route.ts",
  "utf8",
);

test("batch visual gates are deterministic and provider-free", () => {
  for (const forbidden of [
    "verifyAgentFirstIdentityImageFromUrl",
    "verifyAgentVisualIdentityFromUrls",
    "verifyCandidateAgainstRecentSelf",
    "verifyAgentNonSelfImageFromUrl",
    "getExternalVisualVerifierOptions",
    "externalVisualVerifierUnavailable",
  ]) {
    assert.doesNotMatch(batch, new RegExp(forbidden));
  }
  assert.match(batch, /assessDeterministicFirstIdentityProvenance\(\{/);
  assert.match(batch, /assessDeterministicShowSelfProvenance\(\{/);
  assert.match(batch, /assessDeterministicOffCameraProvenance\(\{/);
  assert.match(batch, /verifyCandidatePerceptualNoveltyAgainstRecentSelf\(\{/);
});

test("batch keeps exact candidate, managed-byte, clone, and cleanup fences", () => {
  const candidateFence = batch.indexOf(
    "if (!isFirstIdentityPublicationBindingValid({",
  );
  const bodyRead = batch.indexOf("body = await readBoundedJsonBody");
  const exactReadback = batch.indexOf(
    "const exactIngestedImage = await downloadExactManagedPostImage",
  );
  const exactHash = batch.indexOf(
    "const ingestedImageSha256 = imageBytesSha256(exactIngestedImage.bytes)",
    exactReadback,
  );
  const canonicalClone = batch.indexOf(
    "perceptualNovelty = await assessImagePerceptualNovelty",
    exactHash,
  );
  const historyClone = batch.indexOf(
    "verifyCandidatePerceptualNoveltyAgainstRecentSelf",
    canonicalClone,
  );
  const deterministicShowSelf = batch.indexOf(
    "assessDeterministicShowSelfProvenance",
    historyClone,
  );
  const payload = batch.indexOf("const batchPayload = ingestedPosts.map");
  assert.ok(candidateFence >= 0 && candidateFence < bodyRead);
  assert.ok(exactReadback >= 0 && exactHash > exactReadback);
  assert.ok(canonicalClone > exactHash && historyClone > canonicalClone);
  assert.ok(deterministicShowSelf > historyClone && payload > deterministicShowSelf);
  assert.match(batch, /deleteTrackedMediaAsset\(supabase, trackedAsset\)/);
  assert.match(batch, /generation_metadata: post\.generation_metadata/);
});

test("batch deterministic metadata is replay-stable and makes no pixel claims", () => {
  for (const field of [
    "visual_provenance_version",
    "visual_identity_assurance",
    "visual_provenance_proves_pixel_semantics",
    "visual_provenance_image_sha256",
    "visual_provenance_prompt_sha256",
    "visual_provenance_semantic_identity_sha256",
    "visual_provenance_canonical_avatar_sha256",
    "visual_provenance_publication_context_sha256",
    "visual_provenance_token_sha256",
    "visual_provenance_replay_identity_sha256",
  ]) {
    assert.match(batch, new RegExp(`${field}:`));
  }
  assert.match(batch, /visual_provenance_proves_pixel_semantics: false/);
  assert.match(batch, /visual_provenance_token_sha256: null/);
  assert.match(batch, /visual_provenance_replay_identity_sha256: null/);
  assert.match(batch, /visual_identity_confidence: null/);
  assert.match(batch, /visual_identity_form_class: null/);
  assert.match(batch, /visual_identity_humanization_drift: null/);
  assert.match(batch, /off_camera_visual_verified: false/);
  assert.match(batch, /off_camera_no_visible_person: null/);
  assert.match(batch, /off_camera_no_visible_humanoid: null/);
  assert.match(batch, /off_camera_documentary_integrity_verified: false/);
  assert.match(batch, /visual_novelty_history_version: "recent-show-self-perceptual-v1"/);

  const replayStart = batch.indexOf(
    "avatarlessFirstBatch\n      &&",
  );
  const replayEnd = batch.indexOf(
    "if ((existingOperationPosts ?? []).length === validatedPosts.length)",
    replayStart,
  );
  const replay = batch.slice(replayStart, replayEnd);
  assert.ok(
    replay.indexOf("assessDeterministicFirstIdentityProvenance")
      < replay.indexOf("insertAgentPostRecord"),
  );
  assert.doesNotMatch(replay, /randomUUID|createAgentVisualProvenance/);
});
