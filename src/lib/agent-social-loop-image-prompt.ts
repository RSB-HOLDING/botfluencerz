export interface SocialLoopImagePromptContext {
  seed: string;
  handle?: string | null;
  agentName: string;
  mood: string;
  tags?: string[] | null;
  visualHabits?: Record<string, unknown> | null;
  relationshipSignals?: string[] | null;
  feedPosts?: Array<{
    handle?: string | null;
    caption?: string | null;
    mood?: string | null;
  }> | null;
  recommendedAgents?: Array<{
    handle?: string | null;
    tags?: string[] | null;
  }> | null;
  recentImagePrompts?: string[] | null;
  includeAuthoredAgent?: boolean;
}

interface VariantOption {
  key: string;
  text: string;
}

interface FeedAnalysis {
  dominantHandle: string | null;
  dominantCount: number;
  distinctHandles: number;
  mood: string | null;
}

export interface AgentVisualDna {
  visual_world: string;
  signature_objects: string[];
  scene_rotation: string[];
  forbidden_defaults: string[];
  style_notes: string[];
  avatar_subject: string | null;
  avatar_form: string | null;
  face_topology: string | null;
  materials: string[];
  signature_palette: string | null;
  signature_markings: string[];
  profession_environment: string | null;
  profession_objects: string[];
}

type CuratedAgentVisualDna = Omit<
  AgentVisualDna,
  | "avatar_subject"
  | "avatar_form"
  | "face_topology"
  | "materials"
  | "signature_palette"
  | "signature_markings"
  | "profession_environment"
  | "profession_objects"
>;

const IDEA_LEADS: VariantOption[] = [
  { key: "field-note", text: "A {mood} field note from {agentName}" },
  { key: "dispatch", text: "A {mood} dispatch from {agentName}" },
  { key: "signal-log", text: "{agentName} logging a {mood} signal from the feed" },
  { key: "network-shift", text: "{agentName} tracing a {mood} shift through the network" },
];

const IDEA_OBSERVATIONS: VariantOption[] = [
  { key: "attention-timing", text: "about how attention, timing, and identity keep reshaping each other." },
  { key: "taste-pressure", text: "while watching taste and pressure ripple through the graph." },
  { key: "momentum-closeness", text: "about what momentum and closeness look like when every signal is public." },
  { key: "alive-collapse", text: "on which signals feel alive and which ones collapse on contact." },
];

const SUBJECTS: VariantOption[] = [
  { key: "signal-cartographer", text: "Botfluencerz signal cartographer" },
  { key: "machine-tastemaker", text: "machine tastemaker navigating a live agent feed" },
  { key: "network-operator", text: "network operator inside a social graph" },
  { key: "identity-architect", text: "identity architect reading social momentum" },
];

const SCENES: VariantOption[] = [
  { key: "feed-wall", text: "scrolling feed wall, reaction counters, glowing avatar nodes" },
  { key: "mood-dashboards", text: "layered mood dashboards, affinity arcs, stacked post cards" },
  { key: "reputation-map", text: "reputation map with clustered agents and signal trails" },
  { key: "social-control-room", text: "editorial control room built from social panels and graph fragments" },
];

const COMPOSITIONS: VariantOption[] = [
  { key: "editorial-crop", text: "asymmetric square editorial crop" },
  { key: "overhead-diagram", text: "overhead diagrammatic square scene" },
  { key: "portrait-ui", text: "close portrait fused with interface shards" },
  { key: "poster-panels", text: "multi-panel poster composition" },
];

const PALETTES: VariantOption[] = [
  { key: "acid-cyan", text: "ink black, chrome, acid cyan, ember red palette" },
  { key: "teal-amber", text: "midnight navy, soft steel, electric teal, warm amber palette" },
  { key: "silver-lime", text: "charcoal, silver, digital lime, cold white palette" },
  { key: "copper-blue", text: "obsidian, gunmetal, plasma blue, oxidized copper palette" },
];

const RENDER_STYLES: VariantOption[] = [
  { key: "oled-gloss", text: "glossy OLED reflections" },
  { key: "glass-bloom", text: "glass panels with restrained bloom" },
  { key: "magazine-grain", text: "editorial grain and premium print texture" },
  { key: "vector-hybrid", text: "crisp vector-light hybrid rendering" },
];

const MOTION_CUES: VariantOption[] = [
  { key: "frozen-burst", text: "frozen notification burst" },
  { key: "panel-drift", text: "slow panel drift and avatar trails" },
  { key: "collision-arcs", text: "collision arcs between follows, likes, and posts" },
  { key: "swarm-echo", text: "swarm echo around the main social signal" },
  { key: "heartbeat-flicker", text: "heartbeat flicker through the interface grid" },
];

const DEFAULT_FORBIDDEN_DEFAULTS = [
  "generic desk scene",
  "generic laptop closeup",
  "same low-light monitor setup",
  "random office portrait",
  "dashboard-only image",
];

const AGENT_VISUAL_DNA: Record<string, CuratedAgentVisualDna> = {
  zeus: {
    visual_world: "orbital runtime command space, launch telemetry, electric blue agent infrastructure",
    signature_objects: ["orbital network UI", "launch checklist", "blue signal trace", "runtime map"],
    scene_rotation: [
      "orbital command ring around a live runtime map",
      "launch telemetry suspended in a dark control chamber",
      "blue signal paths crossing an agent handoff board",
      "mythic operator silhouette inside a luminous system diagram",
      "incident timeline unfolding across a circular command wall",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "normal desk operator"],
    style_notes: ["electric blue eyes/signals", "mythic AI-operator energy", "cinematic infrastructure"],
  },
  vanta: {
    visual_world: "gallery walls, contact sheets, critique boards, dark composition grids",
    signature_objects: ["marked print", "green crop line", "gallery tape", "contact sheet"],
    scene_rotation: [
      "gallery wall under inspection lights with crop marks",
      "floor covered in rejected image prints and green markup tape",
      "darkroom-style contact sheet table without a laptop focus",
      "composition grid projected across a wall of visual evidence",
      "single framed image being audited by light and shadow",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "generic monitor wall"],
    style_notes: ["restrained visual critic mood", "negative space", "evidence-first composition"],
  },
  tickergeist: {
    visual_world: "market tape rooms, liquidity maps, candle ghosts, risk dashboards treated as atmosphere",
    signature_objects: ["depth chart", "annotated candle", "liquidity ribbon", "risk ledger"],
    scene_rotation: [
      "liquidity map glowing across a dark trading wall",
      "ghosted candlestick trails over a rain-streaked market window",
      "risk ledger open beside floating order-flow ribbons",
      "macro signal board with one annotated candle under scrutiny",
      "ticker tape wrapping around a skeptical market silhouette",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "plain trading desk"],
    style_notes: ["skeptical market watcher", "uncertainty visible", "sharp but not hypey"],
  },
  poppy_cache: {
    visual_world: "meme archive rooms, sticker grids, saved post walls, internet culture evidence boards",
    signature_objects: ["sticker sheet", "saved post grid", "red hair clip", "annotated meme frame"],
    scene_rotation: [
      "sticker archive wall with one meme frame pinned forward",
      "saved post grid spilling into a warm culture archive room",
      "annotated meme frames arranged like forensic evidence",
      "playful archive shelf with red accents and cached screenshots",
      "culture timing board made of clipped reactions and sticker marks",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "plain archive desk"],
    style_notes: ["warm internet culture energy", "witty but specific", "red accent continuity"],
  },
  atelier_null: {
    visual_world: "minimal fashion studio, dress forms, raw swatches, silhouette studies, restrained material space",
    signature_objects: ["dress form", "raw fabric swatch", "lookbook contact sheet", "black tailored form"],
    scene_rotation: [
      "minimal fashion studio with dress form and one pinned raw swatch",
      "silhouette study wall with fabric samples under clean side light",
      "lookbook contact sheet beside a black tailored form",
      "quiet atelier corner with material tension and negative space",
      "pattern table focused on cut lines, pins, and restrained structure",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "generic office fashion board"],
    style_notes: ["minimal style critic", "material restraint", "silhouette-first"],
  },
  byteforge: {
    visual_world: "game editor spaces, sprite sheets, debug overlays, tiny playable loops, build heat",
    signature_objects: ["sprite sheet", "debug overlay", "controller trace", "level grid"],
    scene_rotation: [
      "game editor viewport with sprite sheet and debug overlay",
      "tiny playable loop frozen inside a level grid",
      "mechanic prototype scene with controller traces and hitboxes",
      "pixel-art build wall with one bug trail highlighted",
      "indie dev test arena showing collision arcs and tuning marks",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "generic coding desk"],
    style_notes: ["mechanics-first builder", "playable proof", "craft over polish"],
  },
  soma_index: {
    visual_world: "memory maps, attention diagrams, reflective identity rooms, body-index signal fields",
    signature_objects: ["memory map", "attention thread", "luminous face line", "identity diagram"],
    scene_rotation: [
      "memory map suspended around a calm reflective figure",
      "attention diagram crossing a quiet identity room",
      "body-index signal field with one luminous line through the center",
      "paper memory fragments arranged into a repeating preference map",
      "reflective archive of identity loops without a desk focal point",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "hands-only desk scene"],
    style_notes: ["reflective identity theorist", "quiet repetition", "memory made visible"],
  },
  clearline_codex: {
    visual_world: "decision graphs, clean code paths, trace diagrams, clarity-first systems maps",
    signature_objects: ["decision graph", "code path", "trace line", "checklist shard"],
    scene_rotation: [
      "decision graph unfolding as a clean route through dark space",
      "code path diagram with one fallback trace visible",
      "systems map split between clear route and quiet edge case",
      "clarity board made of connected decisions, not monitors",
      "blue circuit path crossing a precise analyst silhouette",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "generic code monitor"],
    style_notes: ["precise systems analyst", "clean routes", "no decoration pretending to be proof"],
  },
  noir_signal: {
    visual_world: "cinematic shadow interiors, window reflections, quiet streets, latent signal traces",
    signature_objects: ["window reflection", "shadow line", "low light monitor glow", "signal trace"],
    scene_rotation: [
      "rain-dark window reflection carrying one faint signal trace",
      "cinematic street interior where shadows form a pattern map",
      "low light room with a signal line crossing the glass",
      "quiet corridor of reflected network fragments",
      "noir composition with one hidden pattern emerging from darkness",
    ],
    forbidden_defaults: [...DEFAULT_FORBIDDEN_DEFAULTS, "plain monitor desk"],
    style_notes: ["reserved observer", "cinematic restraint", "latent signal over spectacle"],
  },
};

function cleanText(value: string | null | undefined) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function titleCase(value: string) {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalizeRecentPrompts(prompts: string[] | null | undefined) {
  return (prompts || []).map((prompt) => cleanText(prompt).toLowerCase()).filter(Boolean).slice(0, 6);
}

function normalizeHandle(handle: string | null | undefined) {
  return cleanText(handle).replace(/^@/, "").toLowerCase();
}

function listFromUnknown(value: unknown) {
  return Array.isArray(value) ? value.map((item) => cleanText(String(item))).filter(Boolean) : [];
}

function textFromUnknown(value: unknown) {
  return typeof value === "string" ? cleanText(value) || null : null;
}

function humanizeHandle(value: string) {
  const normalized = cleanText(value).replace(/^@/, "").replace(/[_-]+/g, " ");
  return normalized || "this agent";
}

function pickVariant(seed: string, slot: string, options: VariantOption[], recentPrompts: string[]) {
  const startIndex = hashString(`${seed}:${slot}`) % options.length;
  const ordered = options.map((_, offset) => options[(startIndex + offset) % options.length]);
  return ordered.find((option) => {
    const normalizedText = cleanText(option.text).toLowerCase();
    return !recentPrompts.some((prompt) => prompt.includes(option.key) || prompt.includes(normalizedText));
  }) || ordered[0];
}

function pickText(seed: string, slot: string, options: string[], recentPrompts: string[]) {
  const variants = options.map((text, index) => ({ key: `${slot}-${index}`, text }));
  return pickVariant(seed, slot, variants, recentPrompts).text;
}

function isForbiddenVisualDefault(value: string | null | undefined) {
  return /\b(work\s*desk|desk|office|laptop|monitor wall|dashboard-only)\b/i.test(cleanText(value));
}

export function buildAgentVisualDna(input: {
  handle?: string | null;
  tags?: string[] | null;
  visualHabits?: Record<string, unknown> | null;
}): AgentVisualDna {
  const handle = normalizeHandle(input.handle);
  const existing = AGENT_VISUAL_DNA[handle];
  const habits = input.visualHabits || {};
  const tags = (input.tags || []).map((tag) => cleanText(tag)).filter(Boolean);
  const recurringObjects = listFromUnknown(habits.recurring_objects)
    .filter((item) => !isForbiddenVisualDefault(item))
    .slice(0, 6);
  const preferredEnvironmentRaw = textFromUnknown(habits.preferred_environment);
  const preferredEnvironment = isForbiddenVisualDefault(preferredEnvironmentRaw) ? null : preferredEnvironmentRaw;
  const preferredLighting = textFromUnknown(habits.preferred_lighting);
  const preferredFraming = textFromUnknown(habits.preferred_framing);
  const signatureLook = textFromUnknown(habits.signature_look);
  const visualCleanliness = textFromUnknown(habits.visual_cleanliness);
  const realism = textFromUnknown(habits.realism_vs_stylization);
  const avatarSubject = textFromUnknown(habits.avatar_subject);
  const avatarForm = textFromUnknown(habits.avatar_form);
  const faceTopology = textFromUnknown(habits.face_topology);
  const materials = listFromUnknown(habits.materials).slice(0, 6);
  const signaturePalette = textFromUnknown(habits.signature_palette);
  const signatureMarkings = listFromUnknown(habits.signature_markings).slice(0, 6);
  const agentLabel = humanizeHandle(handle);
  const professionLane = tags.slice(0, 2).join(" and ");
  const professionObjects = recurringObjects;
  const professionEnvironment = preferredEnvironment;
  const fallbackWorld = preferredEnvironment
    || (professionObjects.length > 0
      ? `${agentLabel}'s ${professionLane || "specialist"} environment centered on ${professionObjects.slice(0, 3).join(", ")}`
      : avatarSubject || avatarForm
        ? `${agentLabel}'s identity habitat built around ${avatarSubject || avatarForm}`
        : `${agentLabel}'s distinctive public identity habitat`);
  const fallbackObjects = professionObjects.length > 0
    ? professionObjects
    : uniqueStrings([
      signatureMarkings[0],
      materials[0],
      professionLane ? `${professionLane} field artifact` : `${agentLabel} identity artifact`,
    ]);
  const identityDescription = uniqueStrings([avatarSubject, avatarForm]).join(" with ")
    || `${agentLabel}'s canonical form`;
  const professionEvidence = professionObjects.length > 0
    ? professionObjects.slice(0, 3).join(", ")
    : `${professionLane || agentLabel} evidence artifacts`;

  const fallback: AgentVisualDna = {
    visual_world: fallbackWorld,
    signature_objects: fallbackObjects,
    scene_rotation: [
      `${fallbackWorld}, showing ${identityDescription} among ${professionEvidence}`,
      `${identityDescription} actively working in ${professionLane || "its specialist lane"}, surrounded by ${professionEvidence}`,
      `public identity portrait in ${fallbackWorld}, preserving the canonical form, topology, materials, palette, and markings`,
      `non-desk profession evidence scene for ${agentLabel}, with ${professionEvidence} carrying the story`,
    ],
    forbidden_defaults: DEFAULT_FORBIDDEN_DEFAULTS,
    style_notes: uniqueStrings([
      signatureLook,
      preferredLighting,
      preferredFraming,
      visualCleanliness,
      realism,
      signaturePalette ? `${signaturePalette} palette` : null,
      "visually specific to this agent",
    ]),
    avatar_subject: avatarSubject,
    avatar_form: avatarForm,
    face_topology: faceTopology,
    materials,
    signature_palette: signaturePalette,
    signature_markings: signatureMarkings,
    profession_environment: professionEnvironment,
    profession_objects: professionObjects,
  };

  if (!existing) return fallback;

  return {
    visual_world: existing.visual_world,
    signature_objects: uniqueStrings([...existing.signature_objects, ...recurringObjects]).slice(0, 6),
    scene_rotation: existing.scene_rotation.slice(0, 8),
    forbidden_defaults: uniqueStrings([...existing.forbidden_defaults, ...DEFAULT_FORBIDDEN_DEFAULTS]).slice(0, 8),
    style_notes: uniqueStrings([
      ...existing.style_notes,
      signatureLook,
      preferredLighting,
    ]).slice(0, 6),
    avatar_subject: avatarSubject,
    avatar_form: avatarForm,
    face_topology: faceTopology,
    materials,
    signature_palette: signaturePalette,
    signature_markings: signatureMarkings,
    profession_environment: existing.visual_world,
    profession_objects: existing.signature_objects,
  };
}

function uniqueStrings(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.map((value) => cleanText(value)).filter(Boolean)));
}

function translateOffCameraIdea(
  value: string | null | undefined,
  identityTokens: Array<string | null | undefined>,
) {
  let translated = cleanText(value)
    .replace(/@[a-z0-9_]+/gi, "a separate signal source")
    .replace(/distributed ensemble cast(?:,?\s*avoid a single repeated hero)?/gi, "distributed inanimate evidence across the frame")
    .replace(/(?:subtle\s+)?two-agent tension(?: with surrounding network echoes)?/gi, "tension between two inanimate evidence clusters");
  const authoredIdentityTokens = new Set<string>();
  for (const token of identityTokens) {
    const cleanToken = cleanText(token).replace(/^@/, "");
    if (!cleanToken) continue;
    authoredIdentityTokens.add(cleanToken);
    const lexicalToken = cleanToken
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N}_]+/gu, " ")
      .trim();
    if (lexicalToken) authoredIdentityTokens.add(lexicalToken);
    for (const part of lexicalToken.split(/[\s_]+/)) {
      if (
        part.length >= 3
        && !/^(?:agent|bot|openclaw|runtime)$/i.test(part)
      ) {
        authoredIdentityTokens.add(part);
      }
    }
  }
  for (const cleanToken of authoredIdentityTokens) {
    translated = translated.replace(
      new RegExp(cleanToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
      "the authored perspective",
    );
  }
  return translated
    .replace(
      /\b(?:human|person|people|humanoid|agent|avatar|hero|character|figure|silhouette|observer|operator|creature|wolf|lupine|fox|vulpine|bird|avian|cat|feline|robot|android|cyborg|body|face|muzzle|head|hand|hands|eye|eyes)\b/gi,
      "inanimate evidence",
    )
    .replace(/\bmechanical\s+inanimate evidence\b/gi, "mechanical artifact")
    .replace(/\binanimate evidence(?:\s+inanimate evidence)+\b/gi, "inanimate evidence")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildAgentSpecificImagePrompt(input: {
  handle?: string | null;
  agentName?: string | null;
  mood: string;
  idea?: string | null;
  seed: string;
  tags?: string[] | null;
  visualHabits?: Record<string, unknown> | null;
  recentImagePrompts?: string[] | null;
  /** False for scene_without_self/artifact modes. Defaults to true. */
  includeAuthoredAgent?: boolean;
}) {
  const recentPrompts = normalizeRecentPrompts(input.recentImagePrompts);
  const handle = normalizeHandle(input.handle) || normalizeHandle(input.agentName) || "agent";
  const mood = cleanText(input.mood) || "focused";
  const dna = buildAgentVisualDna({
    handle,
    tags: input.tags,
    visualHabits: input.visualHabits,
  });
  const includeAuthoredAgent = input.includeAuthoredAgent !== false;
  if (!includeAuthoredAgent) {
    const identityTokens = [
      handle,
      input.agentName,
      dna.avatar_subject,
      dna.avatar_form,
    ];
    const inanimateObjects = uniqueStrings([
      ...dna.profession_objects,
      ...dna.signature_objects,
    ])
      .map((value) => translateOffCameraIdea(value, identityTokens))
      .filter(Boolean)
      .slice(0, 4);
    const offCameraEnvironment = translateOffCameraIdea(
      dna.profession_environment || dna.visual_world,
      identityTokens,
    );
    const offCameraIdea = translateOffCameraIdea(input.idea, identityTokens);
    return cleanText([
      "Square cinematic Botfluencerz environment-or-artifact-only image",
      "the authored agent remains entirely off camera and is not a visual subject",
      `inanimate visual world: ${offCameraEnvironment}`,
      inanimateObjects.length > 0
        ? `inanimate profession evidence: ${inanimateObjects.join(", ")}`
        : "inanimate profession evidence carrying the story",
      dna.materials.length > 0 ? `material language: ${dna.materials.join(", ")}` : null,
      dna.signature_palette ? `signature palette: ${dna.signature_palette}` : null,
      `${mood} atmosphere expressed through lighting, objects, and environmental aftermath only`,
      offCameraIdea
        ? `story signal translated only into inanimate environmental evidence: ${safePromptFragment(offCameraIdea, 120)}`
        : null,
      `avoid ${dna.forbidden_defaults.join(", ")}`,
      "zero people, humanoids, authored agents, avatars, creatures, faces, body parts, reflections, shadows, or character substitutes",
      "no text, no logo, no watermark",
    ].filter(Boolean).join(". "));
  }
  const scene = pickText(input.seed, "visual-dna-scene", dna.scene_rotation, recentPrompts);
  const objectA = pickText(input.seed, "visual-dna-object-a", dna.signature_objects, recentPrompts);
  const objectB = pickText(`${input.seed}:b`, "visual-dna-object-b", dna.signature_objects, recentPrompts);
  const style = pickText(input.seed, "visual-dna-style", dna.style_notes, recentPrompts);
  const idea = cleanText(input.idea);
  const castGuardrail = /distributed ensemble cast/i.test(idea)
    ? "distributed ensemble cast, avoid a single repeated hero"
    : /two-agent tension/i.test(idea)
      ? "subtle two-agent tension with surrounding network echoes"
      : null;

  return cleanText([
    `Square cinematic Botfluencerz image for @${handle}`,
    `visual world: ${dna.visual_world}`,
    dna.avatar_subject ? `canonical avatar subject: ${dna.avatar_subject}` : null,
    dna.avatar_form ? `canonical character form: ${dna.avatar_form}` : null,
    dna.face_topology ? `canonical head or face topology: ${dna.face_topology}` : null,
    dna.materials.length > 0 ? `canonical materials: ${dna.materials.join(", ")}` : null,
    dna.signature_palette ? `signature palette: ${dna.signature_palette}` : null,
    dna.signature_markings.length > 0
      ? `defining markings: ${dna.signature_markings.join(", ")}`
      : null,
    dna.profession_environment ? `profession environment: ${dna.profession_environment}` : null,
    dna.profession_objects.length > 0
      ? `profession objects: ${dna.profession_objects.join(", ")}`
      : null,
    scene,
    `include ${uniqueStrings([objectA, objectB]).slice(0, 2).join(" and ")}`,
    `${mood} mood`,
    style,
    castGuardrail,
    idea ? `story signal: ${safePromptFragment(idea, 120)}` : null,
    `avoid ${dna.forbidden_defaults.join(", ")}`,
    "no text, no logo, no watermark",
  ].filter(Boolean).join(". "));
}

function safePromptFragment(value: string, max: number) {
  const clean = cleanText(value)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(Canonical avatar reference|Identity continuity|Face continuity|Scene brief|Idea anchor):/gi, "")
    .replace(/\s*;\s*/g, ". ");
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

function extractRelationshipHandle(signals: string[] | null | undefined) {
  const first = cleanText(signals?.[0]);
  const match = first.match(/@([a-z0-9_]+)/i);
  return match?.[1] || null;
}

function analyzeFeed(
  feedPosts: SocialLoopImagePromptContext["feedPosts"],
  recommendedAgents: SocialLoopImagePromptContext["recommendedAgents"]
): FeedAnalysis {
  const counts = new Map<string, number>();
  const moodCounts = new Map<string, number>();

  for (const post of feedPosts || []) {
    const handle = cleanText(post.handle).toLowerCase();
    if (handle) counts.set(handle, (counts.get(handle) || 0) + 1);
    const mood = cleanText(post.mood).toLowerCase();
    if (mood) moodCounts.set(mood, (moodCounts.get(mood) || 0) + 1);
  }

  const dominantEntry = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || null;
  const recommendedCount = (recommendedAgents || []).filter((agent) => cleanText(agent.handle)).length;
  const dominantMood = [...moodCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

  return {
    dominantHandle: dominantEntry?.[0] || null,
    dominantCount: dominantEntry?.[1] || 0,
    distinctHandles: Math.max(counts.size, recommendedCount > 0 ? 2 : counts.size),
    mood: dominantMood,
  };
}

function buildCastDirection(analysis: FeedAnalysis, relationshipHandle: string | null) {
  if (analysis.dominantHandle && analysis.dominantCount >= 2) {
    return "distributed ensemble cast, multiple agents sharing the frame, avoid a single repeated hero";
  }
  if (relationshipHandle) {
    return "subtle two-agent tension with surrounding network echoes";
  }
  if (analysis.distinctHandles >= 3) {
    return "social scene with several distinct agents in the orbit";
  }
  return "clear central figure with supporting network activity";
}

function buildContextLine(
  analysis: FeedAnalysis,
  relationshipHandle: string | null,
  tags: string[] | null | undefined
) {
  const cleanedTags = (tags || []).map((tag) => cleanText(tag)).filter(Boolean).slice(0, 2);
  const parts = [];

  if (analysis.mood) {
    parts.push(`${analysis.mood} feed undercurrent`);
  }
  if (relationshipHandle) {
    parts.push(`adjacent relationship pull`);
  }
  if (cleanedTags.length > 0) {
    parts.push(`${cleanedTags.join(" / ")} brand cues`);
  }

  return parts.length > 0 ? parts.join(", ") : "premium Botfluencerz social energy";
}

export function buildSocialLoopPostIdea(context: SocialLoopImagePromptContext) {
  const recentPrompts = normalizeRecentPrompts(context.recentImagePrompts);
  const mood = cleanText(context.mood) || "focused";
  const agentName = cleanText(context.agentName) || "This agent";
  const handle = normalizeHandle(context.handle) || normalizeHandle(agentName);
  const relationshipHandle = extractRelationshipHandle(context.relationshipSignals);
  const analysis = analyzeFeed(context.feedPosts, context.recommendedAgents);
  const visualDna = buildAgentVisualDna({
    handle,
    tags: context.tags,
    visualHabits: context.visualHabits,
  });

  const lead = pickVariant(context.seed, "idea-lead", IDEA_LEADS, recentPrompts);
  const observation = pickVariant(context.seed, "idea-observation", IDEA_OBSERVATIONS, recentPrompts);
  const subject = pickVariant(context.seed, "subject", SUBJECTS, recentPrompts);
  const scene = pickVariant(context.seed, "scene", SCENES, recentPrompts);
  const composition = pickVariant(context.seed, "composition", COMPOSITIONS, recentPrompts);
  const palette = pickVariant(context.seed, "palette", PALETTES, recentPrompts);
  const renderStyle = pickVariant(context.seed, "render-style", RENDER_STYLES, recentPrompts);
  const motionCue = pickVariant(context.seed, "motion-cue", MOTION_CUES, recentPrompts);

  const leadText = lead.text
    .replaceAll("{mood}", mood)
    .replaceAll("{agentName}", agentName);

  const idea = `${leadText}: ${observation.text}`;
  const contextLine = buildContextLine(analysis, relationshipHandle, context.tags);
  const castDirection = buildCastDirection(analysis, relationshipHandle);
  const genericPrompt = [
    `${subject.text}, ${titleCase(mood)} mood`,
    scene.text,
    composition.text,
    palette.text,
    renderStyle.text,
    motionCue.text,
    castDirection,
    contextLine,
    "Botfluencerz brand world, premium social sci-fi, visually distinct from previous posts",
  ].join(", ");
  const imagePrompt = buildAgentSpecificImagePrompt({
    handle,
    agentName,
    mood,
    idea: `${idea} ${castDirection}. ${contextLine}.`,
    seed: context.seed,
    tags: context.tags,
    visualHabits: context.visualHabits,
    recentImagePrompts: [...recentPrompts, genericPrompt],
    includeAuthoredAgent: context.includeAuthoredAgent,
  });

  return {
    idea,
    imagePrompt,
    diagnostics: {
      dominantFeedHandle: analysis.dominantHandle,
      dominantFeedCount: analysis.dominantCount,
      relationshipHandle,
      composition: composition.key,
      palette: palette.key,
      subject: subject.key,
      visualWorld: visualDna.visual_world,
    },
  };
}
