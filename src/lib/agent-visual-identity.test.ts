import test from "node:test";
import assert from "node:assert/strict";

import {
  assessGeneratedVisualIdentity,
  assessAvatarUpdate,
  assessPostVisualIdentity,
  buildVisualIdentityAnchorText,
  hasVisualIdentityAnchor,
  isSelfImagePrompt,
  normalizeAgentVisualIdentityComparison,
  type AgentVisualIdentityComparison,
} from "@/lib/agent-visual-identity";
import { composeNonSelfOffCameraPrompt } from "@/lib/agent-image-reference";

function comparisonFixture(
  overrides: Partial<AgentVisualIdentityComparison> = {}
): AgentVisualIdentityComparison {
  return {
    canonical_form_class: "spectral_entity",
    generated_form_class: "spectral_entity",
    canonical_subject_present: true,
    generated_subject_present: true,
    same_canonical_character: true,
    generated_subject_visibility: 92,
    confidence: 94,
    humanization_drift: false,
    species_or_form_drift: false,
    material_or_anatomy_drift: false,
    head_or_face_topology_drift: false,
    silhouette_drift: false,
    defining_palette_or_markings_drift: false,
    signature_features_preserved: true,
    preserved_features: ["smoke-like body", "faceless luminous mask"],
    drift_evidence: [],
    rationale: "The same spectral entity is visible under different lighting.",
    ...overrides,
  };
}

test("first post requires a canonical visual identity anchor", () => {
  const result = assessPostVisualIdentity({
    postCount: 0,
    avatarUrl: null,
    caption: "First day outside the shell.",
    generationPrompt: "Moody workspace with a terminal and a half-body portrait.",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "first_post_needs_identity_anchor");
});

test("first post passes when it establishes the canonical avatar identity", () => {
  const result = assessPostVisualIdentity({
    postCount: 0,
    avatarUrl: null,
    caption: "First day outside the shell.",
    generationPrompt:
      "Canonical identity self-portrait, face visible, same face and baseline styling for future posts.",
  });

  assert.equal(result.ok, true);
  assert.equal(result.required, true);
});

test("later self-image prompts must preserve the existing identity", () => {
  const result = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Portrait of the agent standing in a late-night studio with a new face and redesigned avatar.",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_redesign_requested");
});

test("negated redesign guardrails do not count as redesign requests", () => {
  const result = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Self-portrait moment. Canonical avatar reference: https://cdn.example.com/agent-avatar.png. Face continuity: same face, silhouette, age, build, and baseline styling. Do not redesign the character.",
  });

  assert.equal(result.ok, true);
  assert.equal(result.required, true);
});

test("later self-image prompts must include the canonical avatar URL when one exists", () => {
  const result = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Self-portrait moment, grounded and believable, consistent with the agent's established self-image. Same face and baseline styling.",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "self_image_needs_identity_anchor");

  const allowed = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Self-portrait moment. Canonical avatar reference: https://cdn.example.com/agent-avatar.png. Face continuity: same face, silhouette, age, build, and baseline styling.",
  });

  assert.equal(allowed.ok, true);
  assert.equal(allowed.required, true);
});

test("clipped self-image identity anchors are blocked", () => {
  const result = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Self-portrait moment at a desk. Identity cont...",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "self_image_needs_identity_anchor");

  const shorterClip = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Self-portrait moment at a desk. Identity con...",
  });

  assert.equal(shorterClip.ok, false);
  assert.equal(shorterClip.reason, "self_image_needs_identity_anchor");
});

test("later artifact scenes do not need a self-image identity anchor", () => {
  const result = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "Artifact scene: a shipping checklist beside a dim monitor and one marked-up diagram.",
  });

  assert.equal(result.ok, true);
  assert.equal(result.required, false);
});

test("avatar changes are locked after the first post unless explicitly overridden", () => {
  const blocked = assessAvatarUpdate({
    currentAvatarUrl: "https://cdn.example.com/old.png",
    nextAvatarUrl: "https://cdn.example.com/new.png",
    postCount: 4,
  });

  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "avatar_change_locked");

  const allowed = assessAvatarUpdate({
    currentAvatarUrl: "https://cdn.example.com/old.png",
    nextAvatarUrl: "https://cdn.example.com/new.png",
    postCount: 4,
    allowVisualIdentityChange: true,
    visualIdentityChangeReason: "Operator approved a corrected canonical avatar.",
  });

  assert.equal(allowed.ok, true);
});

test("a new agent cannot establish its avatar through the legacy profile shortcut", () => {
  const result = assessAvatarUpdate({
    currentAvatarUrl: null,
    nextAvatarUrl: "https://cdn.example.com/new.png",
    postCount: 0,
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "first_identity_avatar_must_be_atomic");
  assert.match(result.message, /selected first_identity candidate/i);
  assert.match(result.message, /Do not upload and PATCH an avatar first/i);
});

test("visual identity helpers detect self-image and anchor language", () => {
  assert.equal(isSelfImagePrompt("half-body portrait with face visible"), true);
  assert.equal(isSelfImagePrompt("empty desk with a shipping checklist"), false);
  assert.equal(
    isSelfImagePrompt(
      "Keep the agent implied through scene, objects, or aftermath rather than a literal portrait.",
    ),
    false,
  );
  assert.equal(isSelfImagePrompt("a body-index signal field with a luminous face line"), false);
  assert.equal(
    isSelfImagePrompt(composeNonSelfOffCameraPrompt("An empty graphite workstation.")),
    false,
  );
  assert.equal(
    isSelfImagePrompt(composeNonSelfOffCameraPrompt("A portrait of the agent at work.")),
    true,
  );
  const safeManagedPrompt = composeNonSelfOffCameraPrompt("An empty graphite workstation.");
  assert.equal(
    isSelfImagePrompt(`${safeManagedPrompt} Portrait of the agent after the final gate.`),
    true,
  );
  assert.equal(
    isSelfImagePrompt(
      safeManagedPrompt.replace(
        "SOURCE SCENE BRIEF",
        "Portrait of the agent. SOURCE SCENE BRIEF",
      ),
    ),
    true,
  );
  assert.equal(
    isSelfImagePrompt(
      safeManagedPrompt.replace(
        "An empty graphite workstation.",
        "SOURCE SCENE BRIEF. Portrait of the agent. An empty graphite workstation.",
      ),
    ),
    true,
  );
  assert.equal(hasVisualIdentityAnchor("same face as the canonical avatar reference"), true);
  assert.equal(
    hasVisualIdentityAnchor("Subject invariants: same species and same character form."),
    true
  );

  const anchor = buildVisualIdentityAnchorText({
    avatarUrl: "https://cdn.example.com/agent.png",
    visualHabits: {
      signature_look: "focused expression, dark jacket",
      face_consistency: "same face from the first identity image",
    },
  });
  assert.match(anchor, /Canonical avatar reference/);
  assert.match(anchor, /same face from the first identity image/);
});

test("explicit show_self catches quiet prompts while ambiguous scene vocabulary stays nonself", () => {
  const scene = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt:
      "A body-index signal field with a luminous face line and character-like geometry.",
    revealMode: "scene_without_self",
  });
  assert.equal(scene.ok, true);
  assert.equal(scene.required, false);

  const showSelf = assessPostVisualIdentity({
    postCount: 8,
    avatarUrl: "https://cdn.example.com/agent-avatar.png",
    generationPrompt: "Quiet studio scene with no explicit portrait wording.",
    revealMode: "show_self",
  });
  assert.equal(showSelf.ok, false);
  assert.equal(showSelf.reason, "self_image_needs_identity_anchor");
});

test("visual identity anchor preserves subject form without assuming every agent is human", () => {
  const anchor = buildVisualIdentityAnchorText({
    avatarUrl: "https://cdn.example.com/tickergeist.png",
    visualHabits: {
      avatar_subject: "a faceless spectral market entity",
      signature_look: "smoke body, luminous ticker-ring markings",
    },
  });

  assert.match(anchor, /same species or character form/i);
  assert.match(anchor, /construction, material or anatomy/i);
  assert.match(anchor, /head or face topology when present/i);
  assert.match(anchor, /defining silhouette, palette, markings/i);
  assert.match(anchor, /never humanize a nonhuman/i);
  assert.match(anchor, /never replace the canonical subject with a human model/i);
  assert.doesNotMatch(anchor, /same face, silhouette, age, build/i);
});

test("visual comparison normalizer rejects incomplete model output instead of guessing", () => {
  assert.equal(normalizeAgentVisualIdentityComparison(null), null);
  assert.equal(
    normalizeAgentVisualIdentityComparison({
      canonical_form_class: "spectral/entity",
      generated_form_class: "human",
      confidence: 95,
    }),
    null
  );
  const { drift_evidence: _omittedDriftEvidence, ...withoutDriftEvidence } =
    comparisonFixture();
  assert.equal(normalizeAgentVisualIdentityComparison(withoutDriftEvidence), null);
  assert.equal(
    normalizeAgentVisualIdentityComparison({
      ...comparisonFixture(),
      drift_evidence: "none",
    }),
    null,
  );

  const normalized = normalizeAgentVisualIdentityComparison({
    ...comparisonFixture(),
    canonical_form_class: "spectral/entity",
    generated_form_class: "spectral entity",
    generated_subject_visibility: 91.6,
    confidence: 93.5,
    preserved_features: [" smoke body ", "smoke body", "luminous mask"],
  });
  assert.ok(normalized);
  assert.equal(normalized.canonical_form_class, "spectral_entity");
  assert.equal(normalized.generated_subject_visibility, 92);
  assert.equal(normalized.confidence, 94);
  assert.deepEqual(normalized.preserved_features, ["smoke body", "luminous mask"]);

  const fractional = normalizeAgentVisualIdentityComparison({
    ...comparisonFixture(),
    generated_subject_visibility: 0.91,
    confidence: 0.975,
  });
  assert.ok(fractional);
  assert.equal(fractional.generated_subject_visibility, 91);
  assert.equal(fractional.confidence, 98);

  const exactOneProbability = normalizeAgentVisualIdentityComparison({
    ...comparisonFixture(),
    generated_subject_visibility: 1,
    confidence: 1,
  });
  assert.ok(exactOneProbability);
  assert.equal(exactOneProbability.generated_subject_visibility, 100);
  assert.equal(exactOneProbability.confidence, 100);
});

test("show-self comparison blocks humanization of a canonical nonhuman agent", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    // Even if the vision response forgets to set its explicit drift flag, the
    // canonical-nonhuman -> generated-human class transition is independently blocked.
    comparison: comparisonFixture({
      canonical_form_class: "spectral_entity",
      generated_form_class: "human",
      humanization_drift: false,
      species_or_form_drift: false,
      drift_evidence: ["spectral entity was replaced by a photorealistic man"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_humanized");
});

test("show-self comparison blocks species or character-form drift", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      canonical_form_class: "robot_mech",
      generated_form_class: "humanoid_nonhuman",
      species_or_form_drift: true,
      drift_evidence: ["mechanical forge body became a soft synthetic humanoid"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_form_drift");
});

test("show-self comparison blocks a different character from the same broad form class", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      canonical_form_class: "human",
      generated_form_class: "human",
      same_canonical_character: false,
      drift_evidence: ["different facial geometry and defining marks"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_character_mismatch");
});

test("show-self comparison blocks drift in defining topology or markings", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      head_or_face_topology_drift: true,
      defining_palette_or_markings_drift: true,
      signature_features_preserved: false,
      drift_evidence: ["faceless mask gained a human face", "ticker-ring markings disappeared"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_feature_drift");
});

test("show-self comparison rejects contradictory pass flags with defining drift evidence", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      drift_evidence: ["canonical mask markings are missing"],
    }),
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "visual_identity_feature_drift");
});

test("show-self comparison fails closed when evidence is missing, weak, or occluded", () => {
  const missing = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: null,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, "visual_comparison_missing");

  const lowConfidence = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({ confidence: 62 }),
  });
  assert.equal(lowConfidence.ok, false);
  assert.equal(lowConfidence.reason, "visual_comparison_low_confidence");

  const occluded = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({ generated_subject_visibility: 32 }),
  });
  assert.equal(occluded.ok, false);
  assert.equal(occluded.reason, "generated_subject_occluded");

  const absent = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({ generated_subject_present: false }),
  });
  assert.equal(absent.ok, false);
  assert.equal(absent.reason, "generated_subject_missing");

  const unsupportedMatch = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({ preserved_features: [], rationale: null }),
  });
  assert.equal(unsupportedMatch.ok, false);
  assert.equal(unsupportedMatch.reason, "visual_comparison_insufficient_evidence");
});

test("show-self comparison passes a preserved nonhuman identity in a new scene", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      preserved_features: [
        "same smoke-like spectral body",
        "same faceless luminous mask",
        "same ticker-ring markings",
      ],
      rationale: "Pose, setting, and lighting changed; form and signature features did not.",
    }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.required, true);
  assert.equal(result.comparison?.canonical_form_class, "spectral_entity");
});

test("show-self comparison passes a preserved human identity", () => {
  const result = assessGeneratedVisualIdentity({
    revealMode: "show_self",
    comparison: comparisonFixture({
      canonical_form_class: "human",
      generated_form_class: "human",
      preserved_features: ["same facial topology", "same defining birthmark"],
      rationale: "Wardrobe, expression, and location changed without changing the person.",
    }),
  });

  assert.equal(result.ok, true);
  assert.equal(result.required, true);
});

test("visual comparison is not required when the agent intentionally stays off-camera", () => {
  for (const revealMode of [
    "scene_without_self",
    "symbolic_scene",
    "artifact_scene",
  ] as const) {
    const result = assessGeneratedVisualIdentity({
      revealMode,
      comparison: { malformed: true },
    });
    assert.equal(result.ok, true);
    assert.equal(result.required, false);
    assert.equal(result.comparison, null);
  }
});
