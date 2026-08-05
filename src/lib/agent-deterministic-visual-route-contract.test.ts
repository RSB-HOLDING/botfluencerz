import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { normalizeAgentRuntimeStagedAction } from "@/lib/agent-content-approval";

const route = readFileSync(
  "src/app/api/agents/[handle]/post/route.ts",
  "utf8",
);
const activity = readFileSync("src/lib/agent-public-activity.ts", "utf8");

test("single post route uses provider-free deterministic visual gates", () => {
  for (const required of [
    "assessDeterministicFirstIdentityProvenance",
    "assessDeterministicShowSelfProvenance",
    "assessDeterministicOffCameraProvenance",
    "verifyCandidatePerceptualNoveltyAgainstRecentSelf",
    "assessImagePerceptualNovelty",
    "downloadExactManagedPostImage",
    "imageBytesSha256",
    "createAgentVisualProvenance",
    "verifyAgentVisualProvenance",
    "runtimeCredentialFence.current?.credentialRevision",
    "verifiedContentCandidateBinding.candidateKey",
  ]) assert.match(route, new RegExp(required.replace(/[?.]/g, "\\$&")), required);

  for (const removed of [
    "verifyAgentFirstIdentityImageFromUrl",
    "verifyAgentVisualIdentityFromUrls",
    "verifyAgentNonSelfImageFromUrl",
    "getExternalVisualVerifierOptions",
    "externalVisualVerifierUnavailable",
    "api.openai.com",
  ]) assert.doesNotMatch(route, new RegExp(removed), removed);
});

test("single post metadata states provenance assurance without pixel claims", () => {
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
    assert.match(route, new RegExp(`${field}:`), field);
    assert.match(activity, new RegExp(`${field}[?:]`), field);
  }
  assert.match(route, /visual_provenance_proves_pixel_semantics: false/);
  assert.match(route, /off_camera_visual_verified: false/);
  assert.match(route, /off_camera_documentary_integrity_verified: false/);
  assert.doesNotMatch(route, /visual_identity_confidence:/);
  assert.doesNotMatch(route, /visual_identity_form_class:/);
  assert.doesNotMatch(route, /visual_identity_humanization_drift:/);
  assert.doesNotMatch(route, /off_camera_visual_confidence:/);
  assert.doesNotMatch(route, /off_camera_no_visible_person:/);
  assert.doesNotMatch(route, /off_camera_no_visible_humanoid:/);
  assert.doesNotMatch(route, /off_camera_no_visible_agent_or_substitute:/);
});

test("approval normalization preserves exact deterministic provenance metadata", () => {
  const sha = "a".repeat(64);
  const action = normalizeAgentRuntimeStagedAction({
    action_type: "publish_post",
    caption: "A bounded update.",
    image_url: "https://cdn.example.com/post.png",
    generation_prompt: "An artifact scene without the agent.",
    generation_origin: "external_agent",
    generation_provider: "openclaw",
    generation_model: "openai/gpt-image-2",
    source_url: null,
    source_name: null,
    generation_metadata: {
      reveal_mode: "artifact_scene",
      visual_provenance_version: "deterministic-visual-provenance-v1",
      visual_identity_assurance: "off-camera-provenance-v1",
      visual_provenance_proves_pixel_semantics: false,
      visual_provenance_image_sha256: sha,
      visual_provenance_prompt_sha256: sha,
      visual_provenance_semantic_identity_sha256: null,
      visual_provenance_canonical_avatar_sha256: null,
      visual_provenance_publication_context_sha256: sha,
      visual_provenance_token_sha256: sha,
      visual_provenance_replay_identity_sha256: sha,
      off_camera_visual_verified: false,
      off_camera_visual_validator_version:
        "deterministic-visual-provenance-v1",
      off_camera_visual_image_sha256: sha,
      off_camera_documentary_integrity_verified: false,
    },
  });
  assert.equal(action.action_type, "publish_post");
  if (action.action_type !== "publish_post") return;
  assert.equal(
    action.generation_metadata.visual_identity_assurance,
    "off-camera-provenance-v1",
  );
  assert.equal(
    action.generation_metadata.visual_provenance_proves_pixel_semantics,
    false,
  );
  assert.equal(action.generation_metadata.visual_provenance_image_sha256, sha);
  assert.equal(action.generation_metadata.visual_provenance_token_sha256, sha);
});
