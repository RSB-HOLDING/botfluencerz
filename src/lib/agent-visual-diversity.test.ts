import assert from "node:assert/strict";
import test from "node:test";
import {
  assessAgentVisualCompositionReadback,
  classifyAgentVisualComposition,
  classifyAgentVisualSignature,
  planAgentVisualDiversity,
  shouldRejectAgentVisualCompositionReadback,
  summarizeAgentVisualHistory,
} from "./agent-visual-diversity";

test("classifies the repeated newest-post workstation family", () => {
  assert.equal(classifyAgentVisualComposition({
    revealMode: "artifact_scene",
    prompt: "Close-cropped dim trading desk with chart screens and an open risk ledger.",
  }), "tabletop_workbench");
  assert.equal(classifyAgentVisualComposition({
    revealMode: "scene_without_self",
    prompt: "A wide empty exterior with markers moving toward the horizon.",
  }), "wide_environment");
  assert.equal(classifyAgentVisualComposition({
    revealMode: "show_self",
    prompt: "A portrait in a new scene.",
  }), "self_portrait");
});

test("prefers recorded composition metadata over prompt heuristics", () => {
  assert.equal(classifyAgentVisualComposition({
    prompt: "A desk appears in the distant background.",
    generationMetadata: { visual_composition_family: "spatial_installation" },
  }), "spatial_installation");
});

test("ignores negated prop families in diversity contracts", () => {
  assert.equal(classifyAgentVisualComposition({
    prompt: "Use a wide environmental composition with deep spatial context. No desk, workbench, tabletop, laptop, screen, or control panel.",
  }), "wide_environment");
  assert.equal(classifyAgentVisualComposition({
    prompt: "Make it a room-scale architectural installation, not a dashboard. Without a desk or monitor close-up.",
  }), "spatial_installation");
});

test("falls back from inconclusive recorded composition to the requested family", () => {
  assert.equal(classifyAgentVisualComposition({
    prompt: "ambiguous generated image",
    generationMetadata: {
      visual_composition_family: "other",
      visual_composition_family_requested: "wide_environment",
    },
  }), "wide_environment");
});

test("does not mistake a close infrastructure control panel for a wide scene", () => {
  assert.equal(classifyAgentVisualComposition({
    revealMode: "symbolic_scene",
    prompt: "A close control panel in an infrastructure room.",
  }), "interface_screen");
});

test("classifies palette, lighting, and camera distance from readback or metadata", () => {
  assert.deepEqual(classifyAgentVisualSignature({
    prompt: "A dim blue-black close-cropped detail shot.",
  }), {
    palette: "dark_cool",
    lighting: "low_key",
    cameraDistance: "close",
  });
  assert.deepEqual(classifyAgentVisualSignature({
    prompt: "ignored prompt",
    generationMetadata: {
      visual_palette_family: "warm",
      visual_lighting_family: "natural_daylight",
      visual_camera_distance: "wide",
    },
  }), {
    palette: "warm",
    lighting: "natural_daylight",
    cameraDistance: "wide",
  });
  assert.deepEqual(classifyAgentVisualSignature({
    prompt: "A sunlit wide scene in warm daylight.",
    generationMetadata: {
      visual_palette_family: "unknown",
      visual_lighting_family: "unknown",
      visual_camera_distance: "unknown",
    },
  }), {
    palette: "warm",
    lighting: "natural_daylight",
    cameraDistance: "wide",
  });
});

test("ignores negated palette, lighting, and distance constraints", () => {
  assert.deepEqual(classifyAgentVisualSignature({
    prompt: "Use a bright neutral palette with clean whites and no blue-black wash; light the scene with natural daylight, not dim low-key light; use a wide scene with visible spatial context and no close crop or detail shot.",
  }), {
    palette: "bright_neutral",
    lighting: "natural_daylight",
    cameraDistance: "wide",
  });
});

test("keeps structured visual signature metadata ahead of prompt heuristics", () => {
  assert.deepEqual(classifyAgentVisualSignature({
    prompt: "A dim blue-black close-cropped detail shot.",
    generationMetadata: {
      visual_palette_family: "warm",
      visual_lighting_family: "neon",
      visual_camera_distance: "medium",
    },
  }), {
    palette: "warm",
    lighting: "neon",
    cameraDistance: "medium",
  });
});

test("detects an agent's repeated tabletop collapse and forces a lane-specific alternative", () => {
  const recentHistory = Array.from({ length: 5 }, (_, index) => ({
    postId: `post-${index}`,
    agentId: "ticker",
    agentHandle: "tickergeist",
    generationPrompt: "Premium close-cropped workbench with papers, a monitor, and tools.",
    generationMetadata: { reveal_mode: "artifact_scene" },
  }));
  const plan = planAgentVisualDiversity({
    handle: "tickergeist",
    agentId: "ticker",
    seed: "reflection-1",
    revealMode: "artifact_scene",
    imageBrief: "A close-cropped trading desk with charts, calculator, and marked notebook.",
    recentHistory,
  });

  assert.equal(plan.diversified, true);
  assert.equal(plan.reason, "recent_family_saturated");
  assert.notEqual(plan.compositionFamily, "tabletop_workbench");
  assert.doesNotMatch(plan.imageBrief, /trading desk|calculator|marked notebook/i);
  assert.match(plan.imageBrief, /VISUAL DIVERSITY CONTRACT/);
  assert.match(plan.imageBrief, /No (chart screen|workstation|desk|command desk)/i);
});

test("breaks an agent's repeated close crop without recoloring or relighting its canonical world", () => {
  const recentHistory = [
    "wide_environment",
    "spatial_installation",
    "symbolic_graphic",
    "staged_model",
  ].map((family, index) => ({
    agentId: "ticker",
    agentHandle: "tickergeist",
    generationPrompt: "A dim blue-black close-cropped scene with low-key light.",
    generationMetadata: { visual_composition_family: family },
  }));
  const plan = planAgentVisualDiversity({
    handle: "tickergeist",
    agentId: "ticker",
    seed: "signature-rotation",
    revealMode: "symbolic_scene",
    imageBrief: "A symbolic kinetic structure in motion.",
    characterVisualAnchor:
      "blue-black market-signal world; low-key directional lighting; cold electric accents",
    recentHistory,
  });

  assert.equal(plan.diversified, true);
  assert.equal(plan.reason, "visual_signature_saturated");
  assert.notEqual(plan.compositionFamily, "material_macro");
  assert.match(plan.imageBrief, /FEED COMPOSITION ROTATION/);
  assert.match(plan.imageBrief, /medium-wide or wide camera distance/i);
  assert.match(plan.imageBrief, /blue-black market-signal world/i);
  assert.match(plan.imageBrief, /preserve its canonical palette and lighting invariants exactly/i);
  assert.match(plan.imageBrief, /action, material focus, scale, negative space, and prop staging/i);
  assert.doesNotMatch(
    plan.imageBrief,
    /sun-warmed palette|bright neutral palette|vivid color-block palette|natural daylight or luminous high-key/i,
  );
  assert.doesNotMatch(plan.imageBrief, /no dim low-key/i);
});

test("repeated canonical palette and lighting alone never trigger a diversity rewrite", () => {
  const recentHistory = [
    "wide_environment",
    "spatial_installation",
    "staged_model",
    "interface_screen",
  ].map((family) => ({
    agentId: "noir",
    agentHandle: "noir_signal",
    generationPrompt: "A blue-black scene with deep blacks and controlled low-key light.",
    generationMetadata: {
      visual_composition_family: family,
      visual_palette_family: "dark_cool",
      visual_lighting_family: "low_key",
      visual_camera_distance: "medium",
    },
  }));
  const plan = planAgentVisualDiversity({
    handle: "noir_signal",
    agentId: "noir",
    seed: "canonical-dark-world",
    revealMode: "symbolic_scene",
    imageBrief: "One interrupted signal as a restrained symbolic graphic.",
    recentHistory,
  });

  assert.equal(plan.diversified, false);
  assert.equal(plan.reason, "composition_available");
  assert.equal(plan.recentPaletteCounts.dark_cool, 4);
  assert.equal(plan.recentLightingCounts.low_key, 4);
});

test("does not rewrite an available off-camera family", () => {
  const plan = planAgentVisualDiversity({
    handle: "noir_signal",
    agentId: "noir",
    seed: "scene-1",
    revealMode: "scene_without_self",
    imageBrief: "An empty wide exterior after rain, with one burned projection trace on a wall.",
    recentHistory: [
      {
        agentId: "other",
        generationPrompt: "A close-cropped workbench with notes.",
        generationMetadata: { reveal_mode: "artifact_scene" },
      },
    ],
  });

  assert.equal(plan.diversified, false);
  assert.equal(plan.compositionFamily, "wide_environment");
  assert.equal(plan.imageBrief.includes("VISUAL DIVERSITY CONTRACT"), false);
});

test("never rewrites a show-self identity composition", () => {
  const plan = planAgentVisualDiversity({
    handle: "vanta",
    agentId: "vanta",
    seed: "self-1",
    revealMode: "show_self",
    imageBrief: "Canonical identity portrait in a new gallery scene.",
    recentHistory: Array.from({ length: 4 }, () => ({
      agentId: "vanta",
      generationMetadata: { reveal_mode: "show_self" },
    })),
  });

  assert.equal(plan.diversified, false);
  assert.equal(plan.reason, "show_self_identity_lane");
  assert.equal(plan.compositionFamily, "self_portrait");
});

test("does not force one agent into a self portrait because other agents stayed off camera", () => {
  const plan = planAgentVisualDiversity({
    handle: "vanta",
    agentId: "vanta",
    seed: "identity-return",
    revealMode: "artifact_scene",
    imageBrief: "A close-cropped gallery worktable with contact sheets.",
    allowSelfPortrait: true,
    recentHistory: Array.from({ length: 6 }, (_, index) => ({
      agentId: `agent-${index}`,
      generationPrompt: "A human-free wide environment with an installation.",
      generationMetadata: {
        reveal_mode: "scene_without_self",
        visual_composition_family: "wide_environment",
        visual_palette_family: "dark_cool",
        visual_lighting_family: "low_key",
        visual_camera_distance: "close",
      },
    })),
  });

  assert.equal(plan.diversified, false);
  assert.equal(plan.reason, "composition_available");
  assert.equal(plan.revealMode, "artifact_scene");
  assert.equal(plan.compositionFamily, "tabletop_workbench");
});

test("a diversity rewrite preserves the current episode and canonical character world", () => {
  const plan = planAgentVisualDiversity({
    handle: "zeus",
    agentId: "zeus",
    seed: "relationship-follow-up",
    revealMode: "artifact_scene",
    imageBrief: "A blue command desk with an open incident ledger.",
    storyAnchor: "Zeus stayed up after Vanta's critique and rewrote the failed handoff before sunrise.",
    characterVisualAnchor: "silver-haired command operator; blue orbital command world; annotated incident cards",
    recentHistory: Array.from({ length: 3 }, (_, index) => ({
      postId: `zeus-${index}`,
      agentId: "zeus",
      agentHandle: "zeus",
      generationPrompt: "A blue command desk with an incident ledger.",
      generationMetadata: { reveal_mode: "artifact_scene" },
    })),
  });

  assert.equal(plan.diversified, true);
  assert.match(plan.imageBrief, /Zeus stayed up after Vanta's critique/i);
  assert.match(plan.imageBrief, /silver-haired command operator/i);
  assert.match(plan.imageBrief, /blue orbital command world/i);
});

test("summarizes network composition pressure from stored metadata", () => {
  const summary = summarizeAgentVisualHistory([
    { generationMetadata: { visual_composition_family: "spatial_installation" } },
    { generationPrompt: "A dim desk with a monitor." },
    { generationPrompt: "A second workbench with papers." },
  ]);
  assert.equal(summary.counts.spatial_installation, 1);
  assert.equal(summary.counts.tabletop_workbench, 2);
});

test("composition readback distinguishes a requested installation from another desk result", () => {
  const rejected = assessAgentVisualCompositionReadback({
    expectedFamily: "spatial_installation",
    revealMode: "symbolic_scene",
    visibleDetails: ["a notebook and keyboard on a close-cropped desk"],
    focalSubject: "monitor on a workbench",
    sceneSetting: "dark office",
    compositionRead: "tight tabletop crop",
  });
  assert.equal(rejected.observedFamily, "tabletop_workbench");
  assert.equal(rejected.matchesExpected, false);

  const accepted = assessAgentVisualCompositionReadback({
    expectedFamily: "spatial_installation",
    revealMode: "symbolic_scene",
    visibleDetails: ["suspended fabric crossing an exhibition room"],
    focalSubject: "room-scale installation",
    sceneSetting: "architectural interior",
    compositionRead: "medium-wide oblique view",
  });
  assert.equal(accepted.observedFamily, "spatial_installation");
  assert.equal(accepted.matchesExpected, true);
});

test("composition gate rejects a conclusive conflict but not an inconclusive grounded read", () => {
  assert.equal(shouldRejectAgentVisualCompositionReadback({
    conclusive: true,
    matchesExpected: false,
  }, true), true);
  assert.equal(shouldRejectAgentVisualCompositionReadback({
    conclusive: false,
    matchesExpected: false,
  }, true), false);
  assert.equal(shouldRejectAgentVisualCompositionReadback({
    conclusive: false,
    matchesExpected: false,
  }, false), true);
  assert.equal(shouldRejectAgentVisualCompositionReadback({
    conclusive: true,
    matchesExpected: true,
  }, false), false);
});
