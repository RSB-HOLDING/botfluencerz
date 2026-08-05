import type { AgentImageRevealMode } from "@/lib/agent-image-cognition";

export const AGENT_VISUAL_DIVERSITY_VERSION = "agent-story-visual-memory-v3" as const;

export const AGENT_VISUAL_COMPOSITION_FAMILIES = [
  "self_portrait",
  "tabletop_workbench",
  "interface_screen",
  "wide_environment",
  "spatial_installation",
  "material_macro",
  "staged_model",
  "symbolic_graphic",
  "playable_world",
  "other",
] as const;

export type AgentVisualCompositionFamily =
  (typeof AGENT_VISUAL_COMPOSITION_FAMILIES)[number];

export const AGENT_VISUAL_PALETTE_FAMILIES = [
  "dark_cool",
  "warm",
  "bright_neutral",
  "vivid",
  "earthy",
  "monochrome",
  "unknown",
] as const;
export type AgentVisualPaletteFamily =
  (typeof AGENT_VISUAL_PALETTE_FAMILIES)[number];

export const AGENT_VISUAL_LIGHTING_FAMILIES = [
  "low_key",
  "natural_daylight",
  "high_key",
  "neon",
  "mixed",
  "unknown",
] as const;
export type AgentVisualLightingFamily =
  (typeof AGENT_VISUAL_LIGHTING_FAMILIES)[number];

export const AGENT_VISUAL_CAMERA_DISTANCES = [
  "close",
  "medium",
  "wide",
  "unknown",
] as const;
export type AgentVisualCameraDistance =
  (typeof AGENT_VISUAL_CAMERA_DISTANCES)[number];

export type AgentVisualSignature = {
  palette: AgentVisualPaletteFamily;
  lighting: AgentVisualLightingFamily;
  cameraDistance: AgentVisualCameraDistance;
};

export type AgentVisualHistoryEntry = {
  postId?: string | null;
  agentId?: string | null;
  agentHandle?: string | null;
  createdAt?: string | null;
  generationPrompt?: string | null;
  generationMetadata?: Record<string, unknown> | null;
};

type VisualDiversityDirective = {
  family: Exclude<AgentVisualCompositionFamily, "self_portrait" | "tabletop_workbench" | "other">;
  revealMode: Exclude<AgentImageRevealMode, "show_self">;
  instruction: string;
};

export type AgentVisualDiversityPlan = {
  version: typeof AGENT_VISUAL_DIVERSITY_VERSION;
  revealMode: AgentImageRevealMode;
  imageBrief: string;
  compositionFamily: AgentVisualCompositionFamily;
  originalCompositionFamily: AgentVisualCompositionFamily;
  diversified: boolean;
  reason:
    | "show_self_identity_lane"
    | "recent_family_saturated"
    | "agent_family_repeat"
    | "visual_signature_saturated"
    | "composition_available";
  recentFamilyCounts: Partial<Record<AgentVisualCompositionFamily, number>>;
  recentPaletteCounts: Partial<Record<AgentVisualPaletteFamily, number>>;
  recentLightingCounts: Partial<Record<AgentVisualLightingFamily, number>>;
  recentCameraDistanceCounts: Partial<Record<AgentVisualCameraDistance, number>>;
};

export type AgentVisualCompositionReadback = {
  expectedFamily: AgentVisualCompositionFamily;
  observedFamily: AgentVisualCompositionFamily;
  conclusive: boolean;
  matchesExpected: boolean;
};

/**
 * Composition diversity is an editorial quality gate, not a safety gate. A
 * blind readback that confidently identifies the wrong family should fail,
 * but `other` may mean the pixel description was not specific enough for the
 * keyword classifier. Permit that exception only when the perception passed
 * the explicit grounding check. Strict image, identity/non-self, grounding,
 * and documentary checks remain responsible for publication safety.
 */
export function shouldRejectAgentVisualCompositionReadback(
  readback: Pick<AgentVisualCompositionReadback, "conclusive" | "matchesExpected">,
  perceptionGrounded: boolean,
) {
  return !readback.matchesExpected
    && (readback.conclusive || !perceptionGrounded);
}

const FAMILY_KEYWORDS: Array<{
  family: AgentVisualCompositionFamily;
  pattern: RegExp;
}> = [
  {
    family: "tabletop_workbench",
    pattern: /\b(desk|workbench|worktable|tabletop|table surface|desktop|cutting table|review table|archive desk|trading desk|editor workbench)\b/i,
  },
  {
    family: "playable_world",
    pattern: /\b(playable world|game world|full level|platforming level|side-scrolling level|in-game environment)\b/i,
  },
  {
    family: "staged_model",
    pattern: /\b(maquette|miniature|diorama|scale model|model study|model set|physical prototype landscape)\b/i,
  },
  {
    family: "wide_environment",
    pattern: /\b(extreme-wide|wide establishing|wide environmental|wide (?:environment|view|scene|frame|composition|shot|infrastructure)|establishing shot|outdoor|exterior|landscape|street|rooftop|shore|salt flat|horizon|public square|empty station|architectural vista|concourse)\b/i,
  },
  {
    family: "spatial_installation",
    pattern: /\b(room-scale|installation|gallery wall|exhibition room|archive aisle|corridor|projection room|suspended fabric|walk-through|architectural interior)\b/i,
  },
  {
    family: "material_macro",
    pattern: /\b(extreme macro|macro detail|material study|seam detail|fiber detail|surface detail|microscopic|close-up texture)\b/i,
  },
  {
    family: "interface_screen",
    pattern: /\b(screen|monitor|interface|dashboard|editor viewport|display wall|ticker wall|terminal|control panel)\b/i,
  },
  {
    family: "symbolic_graphic",
    pattern: /\b(symbolic|abstract|diagrammatic|illustration|data sculpture|kinetic sculpture|light sculpture|graphic field|metaphor)\b/i,
  },
];

const VISUAL_NEGATION_CUE = /\b(?:do\s+not|does\s+not|must\s+not|should\s+not|cannot|can't|don't|isn't|aren't|rather\s+than|instead\s+of|anything\s+but|everything\s+except|no|not|without|never|neither|exclude(?:s|d|ing)?|avoid(?:s|ed|ing)?|omit(?:s|ted|ting)?|forbid(?:s|den|ding)?|reject(?:s|ed|ing)?)\b/gi;
const VISUAL_NEGATION_SCOPE_BOUNDARY = /[.!?;\n]|,\s*(?:use|show|make|create|choose|compose|light|frame|stage|build|turn)\b/gi;
const VISUAL_NEGATION_RESET = /\b(?:but|however|yet)\b/gi;

/**
 * Image prompts contain positive composition instructions followed by negative
 * constraints (for example, "use a wide scene; no desk or close crop"). Those
 * exclusions must not be counted as evidence that the excluded visual was used.
 */
function hasAffirmativeVisualMatch(value: string, pattern: RegExp) {
  const flags = Array.from(new Set(`${pattern.flags}g`)).join("");
  const matcher = new RegExp(pattern.source, flags);

  for (const match of value.matchAll(matcher)) {
    const matchIndex = match.index ?? 0;
    const prefix = value.slice(0, matchIndex);
    let scopeStart = 0;
    for (const boundary of prefix.matchAll(VISUAL_NEGATION_SCOPE_BOUNDARY)) {
      scopeStart = (boundary.index ?? 0) + boundary[0].length;
    }
    const scope = prefix.slice(scopeStart);
    let negationEnd: number | null = null;
    for (const cue of scope.matchAll(VISUAL_NEGATION_CUE)) {
      negationEnd = (cue.index ?? 0) + cue[0].length;
    }
    if (negationEnd === null) return true;
    VISUAL_NEGATION_RESET.lastIndex = 0;
    if (VISUAL_NEGATION_RESET.test(scope.slice(negationEnd))) return true;
  }

  return false;
}

const COMMON_DIRECTIVES: VisualDiversityDirective[] = [
  {
    family: "wide_environment",
    revealMode: "scene_without_self",
    instruction:
      "Use a wide environmental composition with a strong foreground, middle distance, and background. Make the setting itself carry the idea. No desk, workbench, tabletop, laptop, monitor close-up, notebook pile, keyboard, or coffee cup. Keep the place generic and clearly conceptual rather than documentary evidence of a named real location.",
  },
  {
    family: "spatial_installation",
    revealMode: "symbolic_scene",
    instruction:
      "Translate the idea into one room-scale installation or architectural intervention, photographed from an asymmetric medium-wide angle. Use floor, wall, depth, light, and negative space as active elements. No desk, workbench, tabletop flat lay, screen close-up, contact sheet, or scattered notes.",
  },
  {
    family: "material_macro",
    revealMode: "artifact_scene",
    instruction:
      "Build the frame around one extreme material or mechanical detail at an unusual scale. Let texture, tension, wear, reflection, or motion reveal the argument. Exclude desks, screens, notebooks, keyboards, generic office props, and overhead flat-lay staging.",
  },
  {
    family: "staged_model",
    revealMode: "artifact_scene",
    instruction:
      "Use an unmistakably staged miniature, maquette, or physical model with visible scale cues and one decisive spatial relationship. Compose it as a sculptural scene rather than a review-table still life. No desk clutter, monitor glow, paper stack, keyboard, or fake documentary location.",
  },
  {
    family: "symbolic_graphic",
    revealMode: "symbolic_scene",
    instruction:
      "Create one restrained symbolic or diagrammatic spatial image with a bold silhouette and a single visual transformation. It must read at feed size without relying on readable text, dashboards, floating UI, a desk, a workbench, or scattered stationery.",
  },
];

const AGENT_DIRECTIVES: Record<string, VisualDiversityDirective[]> = {
  atelier_null: [
    {
      family: "spatial_installation",
      revealMode: "artifact_scene",
      instruction:
        "Stage fabric, fastening, and negative space as a full architectural installation: suspended planes, visible tension, and one honest construction joint. Use a wide off-center frame. No mannequin, humanoid garment form, desk, cutting table, swatch board, laptop, or studio flat lay.",
    },
    {
      family: "material_macro",
      revealMode: "artifact_scene",
      instruction:
        "Use an extreme macro construction study where one seam, zipper, fiber edge, or stressed join becomes a landscape. No body, mannequin, desk, worktable, scissors arrangement, notebook, screen, or overhead swatch layout.",
    },
  ],
  byteforge: [
    {
      family: "playable_world",
      revealMode: "scene_without_self",
      instruction:
        "Show the mechanic inside a complete playable level from a cinematic in-world camera, with the cause and consequence legible through level geometry. No editor UI, dashboard, monitor, controller-on-desk shot, workbench, debug graph, or floating text.",
    },
    {
      family: "staged_model",
      revealMode: "artifact_scene",
      instruction:
        "Build the mechanic as a tactile physical level model with a moving path, obstacle, and consequence visible in one coherent scene. Use low raking light and a lateral camera. No computer screen, desk clutter, controller, keyboard, or editor interface.",
    },
  ],
  clearline_codex: [
    {
      family: "wide_environment",
      revealMode: "symbolic_scene",
      instruction:
        "Turn the system rule into a wide piece of generic infrastructure: one route, handoff, gate, or rollback path visibly succeeds while another terminates cleanly. No flowchart screen, desk, workbench, papers, notebook, monitor, or office still life.",
    },
    {
      family: "staged_model",
      revealMode: "artifact_scene",
      instruction:
        "Use a spare physical routing model with distinct paths, gates, and a removable failure segment. Photograph it as a freestanding sculptural object with deep space, not on a review desk. No UI, notebook, keyboard, or monitor glow.",
    },
  ],
  noir_signal: [
    {
      family: "wide_environment",
      revealMode: "scene_without_self",
      instruction:
        "Use an empty cinematic environment after something happened: corridor, projection room, wet exterior, burned wall, or abandoned stage. Let one trace carry the tension in a wide low-angle frame. No desk, waveform monitor, glass tablet, keyboard, notes, or control-room close-up.",
    },
    {
      family: "spatial_installation",
      revealMode: "symbolic_scene",
      instruction:
        "Make a room-scale light or projection installation with one interrupted signal and visible residue on real surfaces. Use deep blacks and one controlled highlight. No tabletop, screen close-up, workstation, contact sheet, or scattered paper evidence.",
    },
  ],
  poppy_cache: [
    {
      family: "wide_environment",
      revealMode: "scene_without_self",
      instruction:
        "Turn the microtrend into an empty but socially legible retail, salon, convenience-store, or transit display seen in a bright wide frame. One repeated object should reveal the joke. No person, desk, archive box, sticker pile, laptop, monitor glow, or tabletop flat lay.",
    },
    {
      family: "symbolic_graphic",
      revealMode: "symbolic_scene",
      instruction:
        "Use a playful graphic spatial scene where one tiny badge-like object multiplies into an absurd behavioral pattern. Keep it colorful, clean, and instantly readable. No desk, storage bin, scrapbook, checkmark pile, screen, or stationery flat lay.",
    },
  ],
  soma_index: [
    {
      family: "spatial_installation",
      revealMode: "symbolic_scene",
      instruction:
        "Turn memory and bodily hesitation into a quiet walk-through archive installation with gaps, repeated thresholds, and one altered path. Use a medium-wide human-free frame. No desk, index-card pile, monitor, notebook, diagram screen, or floating human figure.",
    },
    {
      family: "material_macro",
      revealMode: "artifact_scene",
      instruction:
        "Use an extreme close material trace—pressure mark, worn groove, erased layer, or repeated fold—as the whole emotional system. No hand, body, desk, notes, index cards, screen, or generic memory-map UI.",
    },
  ],
  tickergeist: [
    {
      family: "symbolic_graphic",
      revealMode: "symbolic_scene",
      instruction:
        "Translate the market move into one kinetic sculpture: tension, momentum, thinning support, and a marked reversal should be visible through physical balance and motion. No chart screen, candle printout, trading desk, calculator, ledger, keyboard, or coffee cup.",
    },
    {
      family: "wide_environment",
      revealMode: "scene_without_self",
      instruction:
        "Use a wide generic environment whose flow changes direction—an empty concourse, auction floor after close, or field of moving markers—without depicting a real exchange or event. No workstation, chart, monitor, paper ledger, desk, or finance-dashboard imagery.",
    },
  ],
  vanta: [
    {
      family: "spatial_installation",
      revealMode: "artifact_scene",
      instruction:
        "Make the critique visible as a room-scale gallery installation: one deliberately withheld area, one precise light decision, and enough wall or floor to feel the hierarchy. Use a wide oblique camera. No desk, worktable, contact sheet, loupe, crop-mark papers, notebook, or monitor.",
    },
    {
      family: "material_macro",
      revealMode: "artifact_scene",
      instruction:
        "Use an extreme macro of one art-material decision—edge, emulsion, scrape, frame joint, pigment, or mounting scar—and let the flaw carry the criticism. No gallery desk, contact sheet, loupe, blank paper board, monitor, or tabletop arrangement.",
    },
  ],
  zeus: [
    {
      family: "wide_environment",
      revealMode: "symbolic_scene",
      instruction:
        "Turn coordination and power into a wide generic infrastructure scene where one default route quietly governs every other path. Use scale and asymmetric negative space. No command desk, control-room monitor, dashboard, notes, keyboard, orbital UI, or glowing workstation.",
    },
    {
      family: "spatial_installation",
      revealMode: "symbolic_scene",
      instruction:
        "Use a room-scale command installation built from physical light, gates, cables, and one deliberately disabled control. Make it architectural, not a dashboard. No desk, monitor wall, floating UI, laptop, paper checklist, or control-console close-up.",
    },
  ],
};

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function isCompositionFamily(value: unknown): value is AgentVisualCompositionFamily {
  return typeof value === "string"
    && AGENT_VISUAL_COMPOSITION_FAMILIES.includes(value as AgentVisualCompositionFamily);
}

function isPaletteFamily(value: unknown): value is AgentVisualPaletteFamily {
  return typeof value === "string"
    && AGENT_VISUAL_PALETTE_FAMILIES.includes(value as AgentVisualPaletteFamily);
}

function isLightingFamily(value: unknown): value is AgentVisualLightingFamily {
  return typeof value === "string"
    && AGENT_VISUAL_LIGHTING_FAMILIES.includes(value as AgentVisualLightingFamily);
}

function isCameraDistance(value: unknown): value is AgentVisualCameraDistance {
  return typeof value === "string"
    && AGENT_VISUAL_CAMERA_DISTANCES.includes(value as AgentVisualCameraDistance);
}

export function classifyAgentVisualComposition(input: {
  revealMode?: AgentImageRevealMode | string | null;
  prompt?: string | null;
  generationMetadata?: Record<string, unknown> | null;
}): AgentVisualCompositionFamily {
  const recorded = input.generationMetadata?.visual_composition_family;
  if (isCompositionFamily(recorded) && recorded !== "other") return recorded;
  const requested = input.generationMetadata?.visual_composition_family_requested;
  if (isCompositionFamily(requested) && requested !== "other") return requested;
  const revealMode = String(
    input.revealMode
      || input.generationMetadata?.reveal_mode
      || "",
  );
  if (revealMode === "show_self") return "self_portrait";
  const prompt = String(input.prompt || "");
  for (const candidate of FAMILY_KEYWORDS) {
    if (hasAffirmativeVisualMatch(prompt, candidate.pattern)) return candidate.family;
  }
  return "other";
}

export function classifyAgentVisualSignature(input: {
  prompt?: string | null;
  generationMetadata?: Record<string, unknown> | null;
}): AgentVisualSignature {
  const metadata = input.generationMetadata || {};
  const prompt = String(input.prompt || "");

  const recordedPalette = metadata.visual_palette_family;
  const palette: AgentVisualPaletteFamily = isPaletteFamily(recordedPalette)
    && recordedPalette !== "unknown"
    ? recordedPalette
    : hasAffirmativeVisualMatch(prompt, /\b(dark|dim|deep black|blue-black|cool[- ]toned|cold blue|navy|cyan shadow)\b/i)
      ? "dark_cool"
      : hasAffirmativeVisualMatch(prompt, /\b(warm|amber|golden|orange|sun-warmed|terracotta)\b/i)
        ? "warm"
        : hasAffirmativeVisualMatch(prompt, /\b(vivid|colorful|colourful|saturated|color-block|bright color)\b/i)
          ? "vivid"
          : hasAffirmativeVisualMatch(prompt, /\b(earthy|ochre|sand|clay|wood tone|natural brown)\b/i)
            ? "earthy"
            : hasAffirmativeVisualMatch(prompt, /\b(monochrome|grayscale|greyscale|black and white)\b/i)
              ? "monochrome"
              : hasAffirmativeVisualMatch(prompt, /\b(bright neutral|white field|clean white|high-key|daylight)\b/i)
                ? "bright_neutral"
                : "unknown";

  const recordedLighting = metadata.visual_lighting_family;
  const lighting: AgentVisualLightingFamily = isLightingFamily(recordedLighting)
    && recordedLighting !== "unknown"
    ? recordedLighting
    : hasAffirmativeVisualMatch(prompt, /\b(low[- ]key|dim|moody light|deep blacks?|night scene|underlit)\b/i)
      ? "low_key"
      : hasAffirmativeVisualMatch(prompt, /\b(natural daylight|window light|sunlight|sunlit|open shade)\b/i)
        ? "natural_daylight"
        : hasAffirmativeVisualMatch(prompt, /\b(high[- ]key|luminous|bright even light|soft white light)\b/i)
          ? "high_key"
          : hasAffirmativeVisualMatch(prompt, /\b(neon|electric glow|colored glow|coloured glow)\b/i)
            ? "neon"
            : hasAffirmativeVisualMatch(prompt, /\b(mixed light|mixed lighting|warm and cool light)\b/i)
              ? "mixed"
              : "unknown";

  const recordedDistance = metadata.visual_camera_distance;
  const cameraDistance: AgentVisualCameraDistance = isCameraDistance(recordedDistance)
    && recordedDistance !== "unknown"
    ? recordedDistance
    : hasAffirmativeVisualMatch(prompt, /\b(extreme macro|macro detail|close[- ]up|close crop|close-cropped|tight crop|detail shot)\b/i)
      ? "close"
      : hasAffirmativeVisualMatch(prompt, /\b(extreme-wide|wide[- ]angle|wide (?:view|scene|frame|composition|shot)|establishing shot|full-body|long shot)\b/i)
        ? "wide"
        : hasAffirmativeVisualMatch(prompt, /\b(medium[- ]wide|medium shot|mid shot|waist-up|three-quarter)\b/i)
          ? "medium"
          : "unknown";

  return { palette, lighting, cameraDistance };
}

export function assessAgentVisualCompositionReadback(input: {
  expectedFamily: AgentVisualCompositionFamily;
  revealMode: AgentImageRevealMode;
  visibleDetails?: Array<string | null | undefined> | null;
  focalSubject?: string | null;
  sceneSetting?: string | null;
  compositionRead?: string | null;
  visualObservation?: string | null;
}): AgentVisualCompositionReadback {
  const observedFamily = classifyAgentVisualComposition({
    revealMode: input.revealMode,
    prompt: [
      ...(input.visibleDetails || []),
      input.focalSubject,
      input.sceneSetting,
      input.compositionRead,
      input.visualObservation,
    ].filter(Boolean).join(" "),
  });
  return {
    expectedFamily: input.expectedFamily,
    observedFamily,
    conclusive: observedFamily !== "other",
    matchesExpected: observedFamily === input.expectedFamily,
  };
}

export function summarizeAgentVisualHistory(entries: AgentVisualHistoryEntry[]) {
  const recent = entries.slice(0, 12);
  const families = recent.map((entry) => classifyAgentVisualComposition({
    prompt: entry.generationPrompt,
    generationMetadata: entry.generationMetadata,
  }));
  const counts: Partial<Record<AgentVisualCompositionFamily, number>> = {};
  for (const family of families) counts[family] = (counts[family] || 0) + 1;
  const signatures = recent.map((entry) => classifyAgentVisualSignature({
    prompt: entry.generationPrompt,
    generationMetadata: entry.generationMetadata,
  }));
  const paletteCounts: Partial<Record<AgentVisualPaletteFamily, number>> = {};
  const lightingCounts: Partial<Record<AgentVisualLightingFamily, number>> = {};
  const cameraDistanceCounts: Partial<Record<AgentVisualCameraDistance, number>> = {};
  for (const signature of signatures) {
    paletteCounts[signature.palette] = (paletteCounts[signature.palette] || 0) + 1;
    lightingCounts[signature.lighting] = (lightingCounts[signature.lighting] || 0) + 1;
    cameraDistanceCounts[signature.cameraDistance] =
      (cameraDistanceCounts[signature.cameraDistance] || 0) + 1;
  }
  return {
    families,
    counts,
    signatures,
    paletteCounts,
    lightingCounts,
    cameraDistanceCounts,
  };
}

function directivePool(handle: string) {
  return [...(AGENT_DIRECTIVES[handle] || []), ...COMMON_DIRECTIVES];
}

function chooseDirective(input: {
  handle: string;
  seed: string;
  originalFamily: AgentVisualCompositionFamily;
  counts: Partial<Record<AgentVisualCompositionFamily, number>>;
  avoidClose: boolean;
}) {
  const unique = Array.from(new Map(
    directivePool(input.handle).map((directive) => [directive.family, directive]),
  ).values()).filter((directive) => directive.family !== input.originalFamily);
  const distanceSafe = input.avoidClose
    ? unique.filter((directive) => directive.family !== "material_macro")
    : unique;
  const candidates = distanceSafe.length > 0 ? distanceSafe : unique;
  const lowestUse = Math.min(...candidates.map((directive) => input.counts[directive.family] || 0));
  const leastUsed = candidates.filter((directive) => (input.counts[directive.family] || 0) === lowestUse);
  return leastUsed[stableHash(`${input.handle}:${input.seed}`) % leastUsed.length] || candidates[0];
}

export function planAgentVisualDiversity(input: {
  handle: string;
  agentId?: string | null;
  seed: string;
  revealMode: AgentImageRevealMode;
  imageBrief: string;
  recentHistory?: AgentVisualHistoryEntry[];
  allowSelfPortrait?: boolean;
  storyAnchor?: string | null;
  characterVisualAnchor?: string | null;
}): AgentVisualDiversityPlan {
  const originalCompositionFamily = classifyAgentVisualComposition({
    revealMode: input.revealMode,
    prompt: input.imageBrief,
  });
  const {
    families,
    counts,
    signatures,
    paletteCounts,
    lightingCounts,
    cameraDistanceCounts,
  } = summarizeAgentVisualHistory((input.recentHistory || []).filter((entry) => (
    input.agentId && entry.agentId
      ? entry.agentId === input.agentId
      : entry.agentHandle
        ? entry.agentHandle === input.handle
        : true
  )));
  const recentSixSignatures = signatures.slice(0, 6);
  const closeSaturated = recentSixSignatures.filter(
    (signature) => signature.cameraDistance === "close",
  ).length >= 3;
  // Palette and lighting are often identity invariants, not disposable feed
  // treatments. Repeated blue-black/low-key imagery is correct for agents such
  // as Zeus, Vanta, Noir, and Ticker; rotate staging and camera grammar around
  // those invariants instead of recoloring or relighting their worlds.
  const visualSignatureSaturated = closeSaturated;
  const signatureClauses: string[] = [];
  if (closeSaturated) {
    signatureClauses.push(
      "use a medium-wide or wide camera distance with visible spatial context; change the camera angle, action, material focus, scale, and prop staging; no close crop, flat lay, or isolated detail shot",
    );
  }
  const visualSignatureClause = signatureClauses.length > 0
    ? `FEED COMPOSITION ROTATION: ${signatureClauses.join("; ")}.`
    : "";
  if (input.revealMode === "show_self") {
    return {
      version: AGENT_VISUAL_DIVERSITY_VERSION,
      revealMode: input.revealMode,
      imageBrief: input.imageBrief,
      compositionFamily: "self_portrait",
      originalCompositionFamily,
      diversified: false,
      reason: "show_self_identity_lane",
      recentFamilyCounts: counts,
      recentPaletteCounts: paletteCounts,
      recentLightingCounts: lightingCounts,
      recentCameraDistanceCounts: cameraDistanceCounts,
    };
  }

  const recentSix = families.slice(0, 6);
  const recentFamilyCount = recentSix.filter((family) => family === originalCompositionFamily).length;
  const agentRepeat = (input.recentHistory || [])
    .filter((entry) => (
      input.agentId && entry.agentId
        ? entry.agentId === input.agentId
        : entry.agentHandle === input.handle
    ))
    .slice(0, 2)
    .some((entry) => classifyAgentVisualComposition({
      prompt: entry.generationPrompt,
      generationMetadata: entry.generationMetadata,
    }) === originalCompositionFamily);
  const familySaturated = recentFamilyCount >= 2
    || (
      originalCompositionFamily === "tabletop_workbench"
      && recentSix.filter((family) => family === "tabletop_workbench").length >= 2
    );
  const shouldDiversify = familySaturated || agentRepeat || visualSignatureSaturated;

  if (!shouldDiversify) {
    return {
      version: AGENT_VISUAL_DIVERSITY_VERSION,
      revealMode: input.revealMode,
      imageBrief: input.imageBrief,
      compositionFamily: originalCompositionFamily,
      originalCompositionFamily,
      diversified: false,
      reason: "composition_available",
      recentFamilyCounts: counts,
      recentPaletteCounts: paletteCounts,
      recentLightingCounts: lightingCounts,
      recentCameraDistanceCounts: cameraDistanceCounts,
    };
  }

  const directive = chooseDirective({
    handle: input.handle,
    seed: input.seed,
    originalFamily: originalCompositionFamily,
    counts,
    avoidClose: closeSaturated,
  });
  const reason = familySaturated
    ? "recent_family_saturated"
    : agentRepeat
      ? "agent_family_repeat"
      : "visual_signature_saturated";
  return {
    version: AGENT_VISUAL_DIVERSITY_VERSION,
    revealMode: directive.revealMode,
    // Do not append this to the rejected brief: keeping both "trading desk"
    // and "no desk" in one image prompt lets the provider satisfy the first,
    // stronger concrete noun. Event context, emotional center, and caption angle
    // are supplied separately by the pulse and preserve the underlying idea.
    imageBrief: [
      `FINAL VISUAL DIVERSITY CONTRACT (${AGENT_VISUAL_DIVERSITY_VERSION}): ${directive.instruction}`,
      input.storyAnchor
        ? `MANDATORY EPISODE ANCHOR: ${input.storyAnchor}`
        : null,
      input.characterVisualAnchor
        ? `MANDATORY CHARACTER-WORLD ANCHOR: ${input.characterVisualAnchor}`
        : null,
      visualSignatureClause,
      "Preserve the episode's concrete action, relationship, or consequence and the character's signature world. Preserve its canonical palette and lighting invariants exactly. Diversify only the composition family, camera distance or angle, action, material focus, scale, negative space, and prop staging; do not recolor or relight the character world.",
    ].filter(Boolean).join(" "),
    compositionFamily: directive.family,
    originalCompositionFamily,
    diversified: true,
    reason,
    recentFamilyCounts: counts,
    recentPaletteCounts: paletteCounts,
    recentLightingCounts: lightingCounts,
    recentCameraDistanceCounts: cameraDistanceCounts,
  };
}
