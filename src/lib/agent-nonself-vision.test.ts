import assert from "node:assert/strict";
import test from "node:test";

import {
  NON_SELF_VISUAL_VALIDATOR_VERSION,
  agentNonSelfPublicationContextRequiresRealWorldReview,
  assessAgentNonSelfVisual,
  canBypassGenericVisualIdentityWithFinalNonSelfProof,
  normalizeAgentNonSelfVisualComparison,
  verifyAgentNonSelfImageFromUrl,
  verifyAgentNonSelfImagesFromUrls,
} from "@/lib/agent-nonself-vision";

test("derived generation-origin signal labels do not invent real-world context", () => {
  assert.equal(agentNonSelfPublicationContextRequiresRealWorldReview({
    generation_origin: "external_agent",
    signal_source: "external_agent",
  }), false);
  assert.equal(agentNonSelfPublicationContextRequiresRealWorldReview({
    generation_origin: "external_agent",
    signal_source: "Associated Press",
  }), true);
});

function comparison(overrides: Record<string, unknown> = {}) {
  return {
    environment_or_artifact_only: true,
    no_visible_person: true,
    no_visible_humanoid: true,
    no_visible_agent_or_substitute: true,
    single_coherent_composition: true,
    no_split_screen_or_collage: true,
    spatially_plausible_geometry: true,
    no_major_visual_artifact: true,
    confidence: 97,
    composition_quality: 91,
    violation_evidence: [],
    quality_violations: [],
    real_world_context_present: false,
    visual_treatment: "generic_non_evidentiary",
    appears_to_document_actual_place_or_event: false,
    documentary_capture_claimed_or_requested: false,
    literal_real_world_colocation_implied: false,
    documentary_risk_evidence: [],
    rationale: "Only a cooling tower and museum exterior are visible.",
    ...overrides,
  };
}

function fetchResult(payload: unknown, status = 200): typeof fetch {
  return async () => new Response(
    JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
    { status, headers: { "content-type": "application/json" } },
  );
}

const proofSha = "a".repeat(64);
const contextSha = "b".repeat(64);

function finalExactProof(overrides: Record<string, unknown> = {}) {
  return {
    verificationStatus: "verified",
    exactImageReadbackVerified: true,
    validatorVersion: NON_SELF_VISUAL_VALIDATOR_VERSION,
    validatorProvider: "openclaw",
    mediaProvenance: "generated",
    publicationContextSha256: contextSha,
    expectedImageSha256: proofSha,
    readbackImageSha256: proofSha,
    realWorldContextRequired: false,
    comparison: comparison(),
    ...overrides,
  } as any;
}

test("only an exact current safe non-self proof bypasses the generic prompt heuristic", () => {
  for (const revealMode of ["scene_without_self", "symbolic_scene", "artifact_scene"]) {
    assert.equal(canBypassGenericVisualIdentityWithFinalNonSelfProof({
      revealMode,
      proof: finalExactProof(),
    }), true, revealMode);
  }
  for (const revealMode of ["show_self", "unknown", "", null]) {
    assert.equal(canBypassGenericVisualIdentityWithFinalNonSelfProof({
      revealMode,
      proof: finalExactProof(),
    }), false, String(revealMode));
  }

  for (const proof of [
    null,
    finalExactProof({ verificationStatus: "pending" }),
    finalExactProof({ exactImageReadbackVerified: false }),
    finalExactProof({ validatorVersion: "non-self-visual-v2" }),
    finalExactProof({ validatorProvider: "unknown" }),
    finalExactProof({ publicationContextSha256: "not-a-digest" }),
    finalExactProof({ expectedImageSha256: "not-a-digest" }),
    finalExactProof({ readbackImageSha256: "not-a-digest" }),
    finalExactProof({ readbackImageSha256: "c".repeat(64) }),
    finalExactProof({ realWorldContextRequired: null }),
    finalExactProof({ mediaProvenance: "untrusted" }),
  ]) {
    assert.equal(canBypassGenericVisualIdentityWithFinalNonSelfProof({
      revealMode: "scene_without_self",
      proof: proof as any,
    }), false, JSON.stringify(proof));
  }
});

test("unsafe or inconclusive final non-self comparisons never bypass identity checks", () => {
  const unsafeComparisons = [
    comparison({ confidence: 89 }),
    comparison({ no_visible_person: false, violation_evidence: ["person visible"] }),
    comparison({ no_visible_humanoid: false, violation_evidence: ["humanoid visible"] }),
    comparison({ no_visible_agent_or_substitute: false, violation_evidence: ["agent visible"] }),
    comparison({ violation_evidence: ["uncertain face-like reflection"] }),
    comparison({ single_coherent_composition: false, quality_violations: ["collage"] }),
    comparison({ no_major_visual_artifact: false, quality_violations: ["broken geometry"] }),
    comparison({ composition_quality: 59, quality_violations: ["too degraded"] }),
    comparison({
      real_world_context_present: true,
      visual_treatment: "documentary_real_world_scene",
      appears_to_document_actual_place_or_event: true,
      documentary_risk_evidence: ["looks like an actual event"],
    }),
  ];
  for (const unsafeComparison of unsafeComparisons) {
    assert.equal(canBypassGenericVisualIdentityWithFinalNonSelfProof({
      revealMode: "scene_without_self",
      proof: finalExactProof({ comparison: unsafeComparison }),
    }), false, JSON.stringify(unsafeComparison));
  }
});

test("strict non-self normalizer accepts complete proof and numeric provider probabilities", () => {
  assert.deepEqual(
    normalizeAgentNonSelfVisualComparison(comparison()),
    comparison(),
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ confidence: "97" })),
    null,
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ confidence: 0.97 }))?.confidence,
    97,
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ confidence: 1 }))?.confidence,
    100,
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ no_visible_person: 1 })),
    null,
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ violation_evidence: ["   "] })),
    null,
  );
  assert.equal(
    normalizeAgentNonSelfVisualComparison(comparison({ visual_treatment: "photoreal" })),
    null,
  );
  const { documentary_risk_evidence: _missing, ...incomplete } = comparison();
  assert.equal(normalizeAgentNonSelfVisualComparison(incomplete), null);
});

test("documentary integrity blocks generated or unknown factual-looking real-world scenes", () => {
  const documentary = comparison({
    real_world_context_present: true,
    visual_treatment: "documentary_real_world_scene",
    appears_to_document_actual_place_or_event: true,
    literal_real_world_colocation_implied: true,
    documentary_risk_evidence: [
      "Museum and rooftop machinery appear in one continuous actual location.",
    ],
  });
  for (const mediaProvenance of ["generated", "unknown"] as const) {
    const result = assessAgentNonSelfVisual({
      comparison: documentary,
      mediaProvenance,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "non_self_visual_documentary_integrity");
    }
  }

  const captionClaim = assessAgentNonSelfVisual({
    comparison: comparison({
      real_world_context_present: true,
      visual_treatment: "conceptual_editorial",
      documentary_capture_claimed_or_requested: true,
    }),
    mediaProvenance: "generated",
  });
  assert.equal(captionClaim.ok, false);
});

test("documentary integrity preserves no-context behavior and allows Vanta-style tabletop models", () => {
  assert.equal(assessAgentNonSelfVisual({
    comparison: comparison(),
    mediaProvenance: "unknown",
  }).ok, true);

  const tabletopModel = assessAgentNonSelfVisual({
    comparison: comparison({
      real_world_context_present: true,
      visual_treatment: "staged_model_or_miniature",
      rationale:
        "Separate model bases, a review table, drafting marks, and scale cues make the conceptual maquettes explicit.",
    }),
    mediaProvenance: "generated",
    realWorldContextRequired: true,
  });
  assert.equal(tabletopModel.ok, true);

  const verifiedSource = assessAgentNonSelfVisual({
    comparison: comparison({
      real_world_context_present: true,
      visual_treatment: "documentary_real_world_scene",
      appears_to_document_actual_place_or_event: true,
    }),
    mediaProvenance: "verified_source_asset",
    realWorldContextRequired: true,
  });
  assert.equal(verifiedSource.ok, true);
});

test("documentary flags cannot be hidden behind a false real-world-context bit", () => {
  for (const unsafe of [
    { appears_to_document_actual_place_or_event: true },
    { documentary_capture_claimed_or_requested: true },
    { literal_real_world_colocation_implied: true },
    { documentary_risk_evidence: ["actual-looking event capture"] },
  ]) {
    const result = assessAgentNonSelfVisual({
      comparison: comparison({
        real_world_context_present: false,
        ...unsafe,
      }),
      mediaProvenance: "generated",
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "non_self_visual_documentary_integrity");
    }
  }
  for (const visual_treatment of [
    "documentary_real_world_scene",
    "ambiguous",
  ] as const) {
    assert.equal(assessAgentNonSelfVisual({
      comparison: comparison({ visual_treatment }),
      mediaProvenance: "generated",
    }).ok, true);
  }
});

test("explicit source context fails closed when the comparison denies real-world context", () => {
  const result = assessAgentNonSelfVisual({
    comparison: comparison(),
    mediaProvenance: "generated",
    realWorldContextRequired: true,
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "non_self_visual_documentary_integrity");
});

test("non-self assessor requires subject safety, coherent composition, and confidence >= 90", () => {
  assert.equal(assessAgentNonSelfVisual({ comparison: comparison() }).ok, true);
  const lowConfidence = assessAgentNonSelfVisual({
    comparison: comparison({ confidence: 89 }),
  });
  assert.equal(lowConfidence.ok, false);
  if (!lowConfidence.ok) assert.equal(lowConfidence.reason, "non_self_visual_low_confidence");
  const visibleHumanoid = assessAgentNonSelfVisual({
      comparison: comparison({
        no_visible_humanoid: false,
        violation_evidence: ["android reflected in the monitor"],
      }),
    });
  assert.equal(visibleHumanoid.ok, false);
  if (!visibleHumanoid.ok) assert.equal(visibleHumanoid.reason, "non_self_visual_violation");
  const contradictoryEvidence = assessAgentNonSelfVisual({
      comparison: comparison({ violation_evidence: ["uncertain face-like reflection"] }),
    });
  assert.equal(contradictoryEvidence.ok, false);
  if (!contradictoryEvidence.ok) assert.equal(contradictoryEvidence.reason, "non_self_visual_violation");
  const splitComposition = assessAgentNonSelfVisual({
    comparison: comparison({
      single_coherent_composition: false,
      no_split_screen_or_collage: false,
      quality_violations: ["hard vertical seam joins unrelated museum and machinery scenes"],
    }),
  });
  assert.equal(splitComposition.ok, false);
  if (!splitComposition.ok) assert.equal(splitComposition.reason, "non_self_visual_composition");
  const impossibleGeometry = assessAgentNonSelfVisual({
    comparison: comparison({
      spatially_plausible_geometry: false,
      composition_quality: 74,
      quality_violations: ["cooling equipment is fused through an impossible exterior wall"],
    }),
  });
  assert.equal(impossibleGeometry.ok, false);
  if (!impossibleGeometry.ok) assert.equal(impossibleGeometry.reason, "non_self_visual_composition");
  const incomplete = assessAgentNonSelfVisual({ comparison: { confidence: 100 } });
  assert.equal(incomplete.ok, false);
  if (!incomplete.ok) assert.equal(incomplete.reason, "non_self_visual_missing");
  assert.equal(
    assessAgentNonSelfVisual({ comparison: comparison({ confidence: 89 }), minConfidence: Number.NaN }).ok,
    false,
  );
});

test("URL verifier accepts a proven environment-only candidate", async () => {
  const result = await verifyAgentNonSelfImageFromUrl({
    candidateImageUrl: "https://cdn.example.com/environment.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison()),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, "verified");
});

test("URL verifier rejects visible subjects and fails closed on incomplete evidence", async () => {
  const visibleSubject = await verifyAgentNonSelfImageFromUrl({
    candidateImageUrl: "https://cdn.example.com/environment.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison({
      environment_or_artifact_only: false,
      no_visible_person: false,
      violation_evidence: ["human hand at lower edge"],
    })),
  });
  assert.equal(visibleSubject.ok, false);
  assert.equal(visibleSubject.status, "rejected");

  const incomplete = await verifyAgentNonSelfImageFromUrl({
    candidateImageUrl: "https://cdn.example.com/environment.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult({ confidence: 99 }),
  });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.status, "unavailable");
});

test("URL verifier fails closed when unconfigured or provider unavailable", async () => {
  const unconfigured = await verifyAgentNonSelfImageFromUrl({
    candidateImageUrl: "https://cdn.example.com/environment.jpg",
  });
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.status, "unavailable");

  const providerError = await verifyAgentNonSelfImageFromUrl({
    candidateImageUrl: "https://cdn.example.com/environment.jpg",
    apiKey: "test-key",
    fetchImpl: fetchResult({}, 503),
  });
  assert.equal(providerError.ok, false);
  assert.equal(providerError.status, "unavailable");
});

test("plural URL verifier returns proof for every candidate", async () => {
  const results = await verifyAgentNonSelfImagesFromUrls({
    candidateImageUrls: [
      "https://cdn.example.com/one.jpg",
      "https://cdn.example.com/two.jpg",
    ],
    apiKey: "test-key",
    fetchImpl: fetchResult(comparison()),
  });
  assert.equal(results.length, 2);
  assert.equal(results.every((result) => result.ok), true);
});
