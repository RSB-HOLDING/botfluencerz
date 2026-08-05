import assert from "node:assert/strict";
import test from "node:test";

import {
  assessAgentVisualNovelty,
  normalizeAgentVisualNoveltyComparison,
} from "@/lib/agent-visual-novelty";

function fixture(overrides: Record<string, unknown> = {}) {
  return {
    source_image_near_duplicate: false,
    meaningfully_new_composition: true,
    same_scene_or_background: false,
    same_camera_framing: false,
    same_pose_or_action: false,
    same_major_prop_layout: false,
    novelty_score: 88,
    novelty_confidence: 94,
    novel_elements: ["new rooftop location", "wide low-angle walking pose"],
    reuse_evidence: [],
    novelty_rationale: "The character moved into a new scene with a different camera and action.",
    ...overrides,
  };
}

test("visual novelty normalization is strict and supports fractional model scores", () => {
  assert.equal(normalizeAgentVisualNoveltyComparison(null), null);
  assert.equal(normalizeAgentVisualNoveltyComparison({ ...fixture(), novel_elements: "new scene" }), null);
  const normalized = normalizeAgentVisualNoveltyComparison(fixture({
    novelty_score: 0.82,
    novelty_confidence: 0.96,
  }));
  assert.ok(normalized);
  assert.equal(normalized.novelty_score, 82);
  assert.equal(normalized.novelty_confidence, 96);

  const exactOne = normalizeAgentVisualNoveltyComparison(fixture({
    novelty_score: 1,
    novelty_confidence: 1,
  }));
  assert.ok(exactOne);
  assert.equal(exactOne.novelty_score, 100);
  assert.equal(exactOne.novelty_confidence, 100);
});

test("visual novelty gate rejects introduction reshoots and weak changes", () => {
  const clone = assessAgentVisualNovelty({
    comparison: fixture({
      source_image_near_duplicate: true,
      meaningfully_new_composition: false,
      same_scene_or_background: true,
      same_camera_framing: true,
      same_pose_or_action: true,
      novelty_score: 24,
      novel_elements: ["one raised hand", "slightly wider crop"],
      reuse_evidence: ["same contact-sheet wall", "same three-quarter portrait"],
    }),
  });
  assert.equal(clone.ok, false);
  assert.equal(clone.reason, "visual_identity_source_clone");

  const insufficient = assessAgentVisualNovelty({
    comparison: fixture({ novel_elements: ["different lamp"] }),
  });
  assert.equal(insufficient.ok, false);
  assert.equal(insufficient.reason, "visual_novelty_insufficient_evidence");

  const sameSceneWithCosmeticChanges = assessAgentVisualNovelty({
    comparison: fixture({
      same_scene_or_background: true,
      same_camera_framing: false,
      same_pose_or_action: false,
      novel_elements: ["raised hand", "wider crop"],
      reuse_evidence: ["same contact-sheet wall"],
    }),
  });
  assert.equal(sameSceneWithCosmeticChanges.ok, false);
  assert.equal(sameSceneWithCosmeticChanges.reason, "visual_identity_source_clone");

  const sameIntroFraming = assessAgentVisualNovelty({
    comparison: fixture({
      same_camera_framing: true,
      novelty_score: 84,
      novel_elements: ["new rooftop location", "different hand action"],
      reuse_evidence: ["same centered torso crop and camera height"],
    }),
  });
  assert.equal(sameIntroFraming.ok, false);
  assert.equal(sameIntroFraming.reason, "visual_identity_source_clone");

  const belowQualityFloor = assessAgentVisualNovelty({
    comparison: fixture({ novelty_score: 71 }),
  });
  assert.equal(belowQualityFloor.ok, false);
  assert.equal(belowQualityFloor.reason, "visual_identity_source_clone");
});

test("visual novelty gate accepts the same character in a materially new composition", () => {
  const result = assessAgentVisualNovelty({ comparison: fixture() });
  assert.equal(result.ok, true);
  assert.equal(result.comparison.novelty_score, 88);
});
