import assert from "node:assert/strict";
import test from "node:test";

import { verifyAgentVisualIdentityFromUrls } from "@/lib/agent-visual-identity-vision";

function comparison(overrides: Record<string, unknown> = {}) {
  return {
    canonical_form_class: "spectral_entity",
    generated_form_class: "spectral_entity",
    canonical_subject_present: true,
    generated_subject_present: true,
    same_canonical_character: true,
    generated_subject_visibility: 96,
    confidence: 97,
    humanization_drift: false,
    species_or_form_drift: false,
    material_or_anatomy_drift: false,
    head_or_face_topology_drift: false,
    silhouette_drift: false,
    defining_palette_or_markings_drift: false,
    signature_features_preserved: true,
    preserved_features: ["same pale mask", "same spectral cloak"],
    drift_evidence: [],
    rationale: "The same spectral character is present in a new scene.",
    source_image_near_duplicate: false,
    meaningfully_new_composition: true,
    same_scene_or_background: false,
    same_camera_framing: false,
    same_pose_or_action: false,
    same_major_prop_layout: false,
    novelty_score: 86,
    novelty_confidence: 94,
    novel_elements: ["new rooftop scene", "wide walking pose"],
    reuse_evidence: [],
    novelty_rationale: "The same character appears in a materially new composition.",
    ...overrides,
  };
}

function fetchResult(payload: unknown, status = 200): typeof fetch {
  return async () => new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    { status, headers: { "content-type": "application/json" } },
  );
}

test("URL verifier accepts the same canonical character with concrete evidence", async () => {
  const result = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison()),
  });

  assert.equal(result.ok, true);
  assert.equal(result.status, "verified");
});

test("URL verifier rejects humanization and same-form character replacement", async () => {
  const humanized = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison({
      generated_form_class: "human",
      same_canonical_character: false,
      humanization_drift: true,
      species_or_form_drift: true,
      signature_features_preserved: false,
      drift_evidence: ["spectral mask became a human face"],
    })),
  });
  assert.equal(humanized.ok, false);
  assert.equal(humanized.status, "rejected");

  const replacement = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison({
      canonical_form_class: "human",
      generated_form_class: "human",
      same_canonical_character: false,
      drift_evidence: ["different face and defining marks"],
    })),
  });
  assert.equal(replacement.ok, false);
  assert.equal(replacement.status, "rejected");
});

test("URL verifier rejects a same-character near-clone of the introduction shot", async () => {
  const result = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison({
      source_image_near_duplicate: true,
      meaningfully_new_composition: false,
      same_scene_or_background: true,
      same_camera_framing: true,
      same_pose_or_action: true,
      novelty_score: 20,
      novel_elements: ["raised hand", "slightly wider crop"],
      reuse_evidence: ["same wall", "same portrait framing"],
    })),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, "rejected");
  assert.equal(result.reason, "visual_identity_source_clone");
});

test("URL verifier fails closed when its provider or evidence is unavailable", async () => {
  const unconfigured = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
  });
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.status, "unavailable");

  const providerError = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult({}, 503),
  });
  assert.equal(providerError.ok, false);
  assert.equal(providerError.status, "unavailable");

  const incompleteOutput = await verifyAgentVisualIdentityFromUrls({
    canonicalAvatarUrl: "https://cdn.example.com/avatar.jpg",
    candidateImageUrl: "https://cdn.example.com/post.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult({ story: "no comparison fields" }),
  });
  assert.equal(incompleteOutput.ok, false);
  assert.equal(incompleteOutput.status, "unavailable");
  assert.equal(incompleteOutput.reason, "visual_comparison_missing");
});
