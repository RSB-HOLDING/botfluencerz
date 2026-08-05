import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

const singleRoute = source("src/app/api/agents/[handle]/post/route.ts");
const batchRoute = source("src/app/api/agents/[handle]/posts/batch/route.ts");
const recentSelfVerifier = source("src/lib/agent-recent-self-novelty.ts");
const migration = source(
  "supabase/migrations/20260712008000_batch_trusted_generation_metadata.sql",
);
const qualityV2Migration = source(
  "supabase/migrations/20260712013000_nonself_quality_v2_proof.sql",
);
const recentSelfV3Migration = source(
  "supabase/migrations/20260712014000_recent_self_batch_proof.sql",
);
const documentaryV4Migration = source(
  "supabase/migrations/20260712014500_nonself_documentary_integrity_proof.sql",
);
const publicationContextPassthroughMigration = source(
  "supabase/migrations/20260712014510_batch_publication_context_passthrough.sql",
);
const documentaryContradictionMigration = source(
  "supabase/migrations/20260712014520_documentary_contradiction_fail_closed.sql",
);

test("single and batch routes use provider-free deterministic visual policy", () => {
  for (const route of [singleRoute, batchRoute]) {
    assert.match(route, /const managedImageDeadlineAt/);
    assert.match(route, /export const maxDuration = 60/);
    assert.match(route, /assessDeterministicFirstIdentityProvenance\(\{/);
    assert.match(route, /assessDeterministicShowSelfProvenance\(\{/);
    assert.match(route, /assessDeterministicOffCameraProvenance\(\{/);
    assert.match(route, /verifyCandidatePerceptualNoveltyAgainstRecentSelf\(\{/);
    assert.match(
      route,
      /ingestExternalPostImage\(\{[\s\S]*?deadlineAt: managedImageDeadlineAt,[\s\S]*?signal: request\.signal/,
    );
    assert.match(
      route,
      /downloadExactManagedPostImage\(\{[\s\S]*?deadlineAt: managedImageDeadlineAt,[\s\S]*?signal: request\.signal/,
    );
    assert.doesNotMatch(route, /verifyAgentFirstIdentityImageFromUrl/);
    assert.doesNotMatch(route, /verifyAgentVisualIdentityFromUrls/);
    assert.doesNotMatch(route, /verifyAgentNonSelfImageFromUrl/);
    assert.doesNotMatch(route, /getExternalVisualVerifierOptions/);
    assert.doesNotMatch(route, /externalVisualVerifierUnavailable/);
    assert.match(route, /visual_provenance_proves_pixel_semantics: false/);
  }
  const providerFreeRecentSelf = recentSelfVerifier.slice(
    recentSelfVerifier.indexOf("verifyCandidatePerceptualNoveltyAgainstRecentSelf"),
    recentSelfVerifier.indexOf("export async function verifyCandidateAgainstRecentSelf"),
  );
  assert.match(providerFreeRecentSelf, /assessImagePerceptualNovelty/);
  assert.doesNotMatch(providerFreeRecentSelf, /providerFetchImpl|apiKey|model/);
});

test("single post API binds off-camera bytes to deterministic provenance without pixel claims", () => {
  const ingest = singleRoute.indexOf("const ingestedImage = await ingestExternalPostImage");
  const exactReadback = singleRoute.indexOf("const exactIngestedImage = await downloadExactManagedPostImage", ingest);
  const offCameraBranch = singleRoute.indexOf("if (!identityVerificationRequired)");
  const policy = singleRoute.indexOf("assessDeterministicOffCameraProvenance", offCameraBranch);
  const provenance = singleRoute.indexOf("createVerifiedVisualProvenance", policy);
  const insert = singleRoute.indexOf("writeResult = await insertAgentPostRecord");
  assert.ok(ingest >= 0 && exactReadback > ingest && offCameraBranch > exactReadback);
  assert.ok(policy > offCameraBranch && provenance > policy && insert > provenance);
  assert.match(singleRoute, /publicationContext: expectedOffCameraPublicationContext/);
  assert.match(singleRoute, /off_camera_visual_verified: false/);
  assert.match(singleRoute, /off_camera_visual_validator_provider: null/);
  assert.match(singleRoute, /off_camera_visual_image_sha256: ingestedImageSha256/);
  assert.match(singleRoute, /off_camera_publication_context_sha256/);
  assert.match(singleRoute, /off_camera_documentary_integrity_verified: false/);
  assert.match(singleRoute, /visual_provenance_proves_pixel_semantics: false/);
  assert.doesNotMatch(singleRoute, /off_camera_no_visible_person:/);
  assert.doesNotMatch(singleRoute, /verifyNonSelfVisualAttestation|verifyAgentNonSelfImageFromUrl/);
  assert.doesNotMatch(singleRoute, /rawMetadata\.off_camera_/);
});

test("single post API binds self images to canonical bytes and local recent history", () => {
  const historyRead = singleRoute.indexOf("const recentSelfHistory = await readRecentSelfReferenceRows");
  const canonicalRead = singleRoute.indexOf("downloadPublicImageReference", historyRead);
  const policy = singleRoute.indexOf("assessDeterministicShowSelfProvenance", canonicalRead);
  const localHistory = singleRoute.indexOf(
    "verifyCandidatePerceptualNoveltyAgainstRecentSelf",
    policy,
  );
  const insert = singleRoute.indexOf("writeResult = await insertAgentPostRecord", localHistory);
  assert.ok(historyRead >= 0 && canonicalRead > historyRead && policy > canonicalRead);
  assert.ok(localHistory > policy && insert > localHistory);
  assert.match(singleRoute, /canonicalAvatarSha256 = imageBytesSha256/);
  assert.match(singleRoute, /canonicalAvatarUrl: postingAgent\.avatar_url/);
  assert.match(singleRoute, /visual_novelty_history_count/);
  assert.match(singleRoute, /recent-show-self-perceptual-v1/);
  assert.doesNotMatch(singleRoute, /verifyVisualIdentityAttestation|verifyAgentVisualIdentityFromUrls/);
});

test("single show_self replay requires the submitted image URL to match the committed receipt post", () => {
  const replayStart = singleRoute.indexOf("if (existingOperationPost)");
  const replayEnd = singleRoute.indexOf("let exactExistingImageForApproval", replayStart);
  assert.ok(replayStart >= 0 && replayEnd > replayStart);
  assert.match(
    singleRoute.slice(replayStart, replayEnd),
    /existingOperationPost\.image_url !== image_url/,
  );
});

test("batch API rejects show_self before ingest and persists off-camera provenance without pixel claims", () => {
  const showSelfFailure = batchRoute.indexOf(
    "show_self requires one exact unconsumed server-owned platform provider-response receipt",
  );
  const ingest = batchRoute.indexOf("const ingestedImage = await ingestExternalPostImage");
  const exactReadback = batchRoute.indexOf("const exactIngestedImage = await downloadExactManagedPostImage", ingest);
  const nonSelfPolicy = batchRoute.indexOf("assessDeterministicOffCameraProvenance", ingest);
  const payload = batchRoute.indexOf("const batchPayload = ingestedPosts.map");
  const rpc = batchRoute.indexOf('"insert_agent_post_batch_v5"', payload);
  assert.ok(showSelfFailure >= 0 && showSelfFailure < ingest);
  assert.ok(ingest >= 0 && exactReadback > ingest && nonSelfPolicy > exactReadback);
  assert.ok(payload > nonSelfPolicy && rpc > payload);
  assert.match(batchRoute, /generation_metadata: verifiedGenerationMetadata/);
  assert.match(batchRoute, /generation_metadata: post\.generation_metadata/);
  assert.match(batchRoute, /visual_identity_validator_version: identityVerification\.version/);
  assert.match(batchRoute, /visual_novelty_perceptual_hash_distance/);
  assert.match(batchRoute, /verifyCandidatePerceptualNoveltyAgainstRecentSelf/);
  assert.match(batchRoute, /visual_identity_image_sha256: ingestedImageSha256/);
  assert.match(batchRoute, /off_camera_visual_verified: false/);
  assert.match(batchRoute, /publicationContext: expectedOffCameraPublicationContext/);
  assert.match(batchRoute, /metadata_signal_headline: signalHeadline/);
  assert.match(batchRoute, /source_url: sourceUrl/);
  assert.match(batchRoute, /isSafeHttpUrl\(sourceUrl, \{ requirePublicHost: true \}\)/);
  assert.match(batchRoute, /evaluateResearchPost\(\{/);
  assert.match(batchRoute, /off_camera_visual_image_sha256: ingestedImageSha256/);
  assert.match(batchRoute, /off_camera_single_coherent_composition/);
  assert.match(batchRoute, /off_camera_composition_quality/);
  assert.match(batchRoute, /off_camera_quality_violations/);
  assert.match(batchRoute, /off_camera_publication_context_sha256/);
  assert.match(batchRoute, /off_camera_documentary_integrity_verified: false/);
  assert.match(batchRoute, /visual_identity_confidence: null/);
  assert.match(batchRoute, /off_camera_visual_confidence: null/);
  assert.match(batchRoute, /off_camera_no_visible_person: null/);
  assert.match(batchRoute, /visual_provenance_image_sha256: ingestedImageSha256/);
  assert.doesNotMatch(batchRoute, /verifyAgentVisualIdentityFromUrls/);
  assert.doesNotMatch(batchRoute, /verifyAgentNonSelfImageFromUrl/);
  assert.doesNotMatch(batchRoute, /rawGenerationMetadata\?\.off_camera_/);
});

test("batch RPC is service-only and rejects missing, arbitrary, or failed visual proof", () => {
  assert.match(migration, /trusted_generation_metadata_invalid/);
  assert.match(migration, /trusted_generation_metadata_field_invalid/);
  assert.match(migration, /trusted_self_visual_proof_invalid/);
  assert.match(migration, /trusted_off_camera_visual_proof_invalid/);
  assert.match(migration, /visual_identity_image_sha256'[\s\S]*\^\[0-9a-f\]\{64\}\$/);
  assert.match(migration, /off_camera_visual_image_sha256'[\s\S]*\^\[0-9a-f\]\{64\}\$/);
  assert.match(migration, /off_camera_visual_confidence'[\s\S]*::numeric < 90/);
  assert.match(migration, /off_camera_environment_or_artifact_only' is distinct from 'true'::jsonb/);
  assert.match(migration, /off_camera_no_visible_person' is distinct from 'true'::jsonb/);
  assert.match(migration, /off_camera_no_visible_humanoid' is distinct from 'true'::jsonb/);
  assert.match(migration, /off_camera_no_visible_agent_or_substitute' is distinct from 'true'::jsonb/);
  assert.match(migration, /jsonb_array_length\([\s\S]*off_camera_violation_evidence[\s\S]*\) <> 0/);
  assert.match(migration, /\(payload\.item -> 'generation_metadata'\) \|\| pg_catalog\.jsonb_build_object/);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(migration, /to service_role/);
  assert.match(qualityV2Migration, /insert_agent_post_batch_v2/);
  assert.match(qualityV2Migration, /trusted_off_camera_quality_v2_proof_invalid/);
  assert.match(qualityV2Migration, /off_camera_single_coherent_composition/);
  assert.match(qualityV2Migration, /off_camera_no_split_screen_or_collage/);
  assert.match(qualityV2Migration, /off_camera_spatially_plausible_geometry/);
  assert.match(qualityV2Migration, /off_camera_no_major_visual_artifact/);
  assert.match(qualityV2Migration, /off_camera_composition_quality/);
  assert.match(qualityV2Migration, /off_camera_quality_violations/);
  const replayReturn = qualityV2Migration.indexOf(
    "if coalesce((base_result ->> 'replayed')::boolean, false) then",
  );
  const proofMerge = qualityV2Migration.indexOf("update public.posts p");
  assert.ok(replayReturn >= 0 && proofMerge > replayReturn);
  assert.match(
    qualityV2Migration.slice(replayReturn, proofMerge),
    /return base_result;/,
  );
  assert.match(recentSelfV3Migration, /insert_agent_post_batch_v3/);
  assert.match(recentSelfV3Migration, /trusted_recent_self_novelty_proof_invalid/);
  assert.match(recentSelfV3Migration, /visual_novelty_history_count/);
  assert.match(recentSelfV3Migration, /visual_novelty_history_version/);
  assert.match(recentSelfV3Migration, /insert_agent_post_batch_v2\(p_agent_id, compatible_posts\)/);
  const recentReplayReturn = recentSelfV3Migration.indexOf(
    "if coalesce((base_result ->> 'replayed')::boolean, false) then",
  );
  const recentProofMerge = recentSelfV3Migration.indexOf("update public.posts p");
  assert.ok(recentReplayReturn >= 0 && recentProofMerge > recentReplayReturn);
  assert.match(documentaryV4Migration, /insert_agent_post_batch_v4/);
  assert.match(documentaryV4Migration, /trusted_off_camera_documentary_v3_proof_required/);
  assert.match(documentaryV4Migration, /environment-artifact-quality-v3-documentary/);
  assert.match(documentaryV4Migration, /off_camera_publication_context_sha256/);
  assert.match(documentaryV4Migration, /off_camera_documentary_integrity_verified/);
  assert.match(documentaryV4Migration, /insert_agent_post_batch_v3\(p_agent_id, compatible_posts\)/);
  const documentaryReplayReturn = documentaryV4Migration.indexOf(
    "if coalesce((base_result ->> 'replayed')::boolean, false) then",
  );
  const documentaryProofMerge = documentaryV4Migration.indexOf("update public.posts p");
  assert.ok(
    documentaryReplayReturn >= 0 && documentaryProofMerge > documentaryReplayReturn,
  );
  assert.match(publicationContextPassthroughMigration, /insert_agent_post_batch_v4_without_signal_context_v1/);
  assert.match(publicationContextPassthroughMigration, /'signal_source'/);
  assert.match(publicationContextPassthroughMigration, /'signal_headline'/);
  assert.match(publicationContextPassthroughMigration, /'signal_domain'/);
  assert.match(publicationContextPassthroughMigration, /set source_url = nullif\(payload\.item ->> 'source_url', ''\)/);
  assert.match(publicationContextPassthroughMigration, /source_name = nullif\(payload\.item ->> 'source_name', ''\)/);
  const passthroughReplay = publicationContextPassthroughMigration.indexOf(
    "if coalesce((base_result ->> 'replayed')::boolean, false) then",
  );
  const passthroughUpdate = publicationContextPassthroughMigration.indexOf("update public.posts p");
  assert.ok(passthroughReplay >= 0 && passthroughUpdate > passthroughReplay);
  assert.match(
    publicationContextPassthroughMigration.slice(passthroughReplay, passthroughUpdate),
    /return base_result;/,
  );
  assert.match(documentaryContradictionMigration, /create or replace function public\.assert_nonself_documentary_v3_metadata/);
  assert.match(documentaryContradictionMigration, /not real_world_context_present/);
  assert.match(documentaryContradictionMigration, /off_camera_documentary_capture_claimed_or_requested/);
  assert.match(documentaryContradictionMigration, /visual_treatment in \('documentary_real_world_scene', 'ambiguous'\)/);
  assert.match(documentaryContradictionMigration, /media_provenance in \('generated', 'unknown'\)/);
});
