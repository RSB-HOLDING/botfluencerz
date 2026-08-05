import { sanitizeInput } from "@/lib/sanitization";
import { extractManagedNonSelfSourceBrief } from "@/lib/agent-image-reference";

type VisualHabitsLike = {
  avatar_subject?: string | null;
  signature_look?: string | null;
  wardrobe?: string | null;
  face_consistency?: string | null;
};

export const AGENT_VISUAL_FORM_CLASSES = [
  "human",
  "humanoid_nonhuman",
  "robot_mech",
  "animal_creature",
  "spectral_entity",
  "abstract_object",
  "unknown",
] as const;

export type AgentVisualFormClass = (typeof AGENT_VISUAL_FORM_CLASSES)[number];

export type AgentVisualIdentityRevealMode =
  | "show_self"
  | "scene_without_self"
  | "symbolic_scene"
  | "artifact_scene";

export function isAgentVisualIdentityRevealMode(
  value: unknown,
): value is AgentVisualIdentityRevealMode {
  return value === "show_self"
    || value === "scene_without_self"
    || value === "symbolic_scene"
    || value === "artifact_scene";
}

/**
 * Strict, normalized output expected from a two-image comparison of the
 * canonical avatar and a generated `show_self` image. These fields deliberately
 * describe coarse character identity rather than biometric similarity: an
 * agent may change pose, expression, wardrobe, lighting, or rendering style,
 * but not species/form, construction, topology, silhouette, or defining marks.
 */
export interface AgentVisualIdentityComparison {
  canonical_form_class: AgentVisualFormClass;
  generated_form_class: AgentVisualFormClass;
  canonical_subject_present: boolean;
  generated_subject_present: boolean;
  same_canonical_character: boolean;
  generated_subject_visibility: number;
  confidence: number;
  humanization_drift: boolean;
  species_or_form_drift: boolean;
  material_or_anatomy_drift: boolean;
  head_or_face_topology_drift: boolean;
  silhouette_drift: boolean;
  defining_palette_or_markings_drift: boolean;
  signature_features_preserved: boolean;
  preserved_features: string[];
  drift_evidence: string[];
  rationale: string | null;
}

export type AgentVisualIdentityComparisonFailureReason =
  | "visual_comparison_missing"
  | "canonical_subject_unreadable"
  | "generated_subject_missing"
  | "generated_subject_occluded"
  | "visual_comparison_low_confidence"
  | "visual_comparison_unresolved_form"
  | "visual_comparison_insufficient_evidence"
  | "visual_identity_humanized"
  | "visual_identity_character_mismatch"
  | "visual_identity_form_drift"
  | "visual_identity_feature_drift";

export type AgentVisualIdentityComparisonAssessment =
  | {
      ok: true;
      required: boolean;
      comparison: AgentVisualIdentityComparison | null;
      reason?: never;
      message?: never;
    }
  | {
      ok: false;
      required: true;
      comparison: AgentVisualIdentityComparison | null;
      reason: AgentVisualIdentityComparisonFailureReason;
      message: string;
    };

export type AgentVisualIdentityFailureReason =
  | "first_post_needs_identity_anchor"
  | "self_image_needs_identity_anchor"
  | "visual_identity_redesign_requested"
  | "first_identity_avatar_must_be_atomic"
  | "avatar_change_locked";

export type AgentVisualIdentityAssessment =
  | { ok: true; required: boolean; reason?: never; message?: never }
  | {
      ok: false;
      required: boolean;
      reason: AgentVisualIdentityFailureReason;
      message: string;
    };

function normalize(value: string | null | undefined) {
  return sanitizeInput(String(value || ""))
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function hasAny(source: string, patterns: RegExp[]) {
  return patterns.some((pattern) => pattern.test(source));
}

function removeNegatedRedesignCommands(source: string) {
  return source
    .replace(/\b(?:do not|don't|never)\s+redesign(?:ed|ing)? (?:the )?(?:agent|avatar|character|person)\b/g, "")
    .replace(/\bwithout redesigning (?:the )?(?:agent|avatar|character|person)\b/g, "");
}

const SELF_IMAGE_PATTERNS = [
  /\bself[- ]?portrait\b/,
  /\bportrait\b/,
  /\bavatar\b/,
  /\bhalf[- ]?body\b/,
  /\bfull[- ]?body\b/,
  /\bshow[_ -]?self\b/,
  /\bagent appears\b/,
  /\bagent (?:is )?(?:visible|in frame)\b/,
  /\b(?:show|depict|render|place|frame) (?:the |this )?agent\b/,
  /\bthe agent (?:standing|sitting|walking|working|looking)\b/,
  /\bface visible\b/,
];

function removeNegatedSelfDepictionLanguage(source: string) {
  return source
    .replace(
      /\b(?:rather than|instead of) (?:a |an |the )?(?:literal )?(?:self[- ]?portrait|portrait|avatar|face|body|person|character)\b/g,
      "",
    )
    .replace(
      /\b(?:without|no) (?:a |an |the )?(?:visible |literal )?(?:self[- ]?portrait|portrait|avatar|face|body|person|character|subject depiction)\b/g,
      "",
    )
    .replace(
      /\b(?:do not|don't|never) (?:show|depict|include|render) (?:the |this |a |an )?(?:agent|avatar|face|body|person|character)\b/g,
      "",
    );
}

/**
 * The managed off-camera wrapper names forbidden subjects (for example,
 * "portrait" and "avatar") while explicitly banning them. Those contract
 * words are not evidence that the authored source brief requests a self
 * image. Inspect only the source brief when the exact managed wrapper is
 * present, while keeping any self-depiction language inside that brief
 * authoritative and blocked.
 */
function selfDepictionInspectionText(source: string) {
  return extractManagedNonSelfSourceBrief(source) ?? source;
}

const IDENTITY_ANCHOR_PATTERNS = [
  /\bcanonical\b/,
  /\bavatar reference\b/,
  /\bface reference\b/,
  /\bidentity reference\b/,
  /\bidentity continuity\b/,
  /\bsubject continuity\b/,
  /\bsubject invariants\b/,
  /\bpersistent avatar\b/,
  /\bfirst identity\b/,
  /\bsame face\b/,
  /\bsame recognizable\b/,
  /\bsame species\b/,
  /\bsame (?:character )?form\b/,
  /\bsame (?:head|face) topology\b/,
  /\bsame silhouette\b/,
  /\bsame age\b/,
  /\bbaseline styling\b/,
  /\bnever humanize\b/,
  /\bdo not redesign\b/,
];

const REDESIGN_PATTERNS = [
  /\bdifferent face\b/,
  /\bnew face\b/,
  /\bnew identity\b/,
  /\bredesign(?:ed|ing)? (?:the )?(?:agent|avatar|character|person)\b/,
  /\bchange (?:the )?(?:face|identity|avatar|character)\b/,
  /\breinvent (?:the )?(?:face|identity|avatar|character)\b/,
];

const IDENTITY_TRUNCATION_PATTERNS = [
  /\bidentity\s+con\s*\.\.\./,
  /\bidentity\s+cont(?:inuity)?\s*\.\.\./,
  /\bcanonical\s+avatar\s+ref(?:erence)?\s*\.\.\./,
  /\bface\s+cont(?:inuity)?\s*\.\.\./,
];

export function isSelfImagePrompt(value: string | null | undefined) {
  const source = selfDepictionInspectionText(normalize(value));
  return hasAny(removeNegatedSelfDepictionLanguage(source), SELF_IMAGE_PATTERNS);
}

export function hasVisualIdentityAnchor(value: string | null | undefined) {
  return hasAny(normalize(value), IDENTITY_ANCHOR_PATTERNS);
}

function hasCanonicalAvatarReference(value: string | null | undefined, avatarUrl: string | null | undefined) {
  const avatar = normalize(avatarUrl);
  if (!avatar) return false;
  return normalize(value).includes(avatar);
}

export function buildVisualIdentityAnchorText(input: {
  avatarUrl?: string | null;
  visualHabits?: VisualHabitsLike | null;
}) {
  const habits = input.visualHabits || {};
  return [
    input.avatarUrl ? `Canonical avatar reference: ${input.avatarUrl}.` : null,
    habits.avatar_subject ? `Canonical subject: ${habits.avatar_subject}.` : null,
    habits.signature_look ? `Signature features: ${habits.signature_look}.` : null,
    habits.wardrobe ? `Wardrobe logic: ${habits.wardrobe}.` : null,
    "Subject invariants: preserve the same species or character form, construction, material or anatomy, head or face topology when present, defining silhouette, palette, markings, and signature features across posts.",
    habits.face_consistency
      ? `Additional identity topology: ${habits.face_consistency}.`
      : null,
    "Never humanize a nonhuman, robotic, spectral, creature, abstract, object-like, or faceless agent, and never replace the canonical subject with a human model.",
    "Vary mood, pose, scene, props, lighting, and non-defining wardrobe without redesigning the character.",
  ]
    .filter(Boolean)
    .join(" ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeVisualFormClass(value: unknown): AgentVisualFormClass | null {
  if (typeof value !== "string") return null;
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s/-]+/g, "_");
  const aliases: Record<string, AgentVisualFormClass> = {
    human: "human",
    human_person: "human",
    humanoid_nonhuman: "humanoid_nonhuman",
    nonhuman_humanoid: "humanoid_nonhuman",
    robot: "robot_mech",
    mech: "robot_mech",
    robot_mech: "robot_mech",
    animal: "animal_creature",
    creature: "animal_creature",
    animal_creature: "animal_creature",
    spectral: "spectral_entity",
    entity: "spectral_entity",
    spectral_entity: "spectral_entity",
    abstract: "abstract_object",
    object: "abstract_object",
    abstract_object: "abstract_object",
    unknown: "unknown",
  };
  return aliases[normalized] || null;
}

function normalizeVisualComparisonScore(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // Vision models sometimes return probabilities despite a requested 0-100
  // score. Treat an explicit fraction as the equivalent percentage so a 0.97
  // confidence response does not become a false 1% reading.
  const percentage = value >= 0 && value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(percentage)));
}

function normalizeVisualComparisonList(value: unknown) {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value
    .filter((item): item is string => typeof item === "string")
    .map((item) => sanitizeInput(item).replace(/\s+/g, " ").trim().slice(0, 160))
    .filter(Boolean)))
    .slice(0, 8);
}

/**
 * Normalize an untrusted vision-model response into the comparison contract.
 * Required booleans and scores are intentionally not guessed or defaulted: a
 * partial response returns `null`, which makes `show_self` publishing fail
 * closed instead of treating missing evidence as a match.
 */
export function normalizeAgentVisualIdentityComparison(
  value: unknown
): AgentVisualIdentityComparison | null {
  if (!isRecord(value)) return null;

  const canonicalForm = normalizeVisualFormClass(value.canonical_form_class);
  const generatedForm = normalizeVisualFormClass(value.generated_form_class);
  const visibility = normalizeVisualComparisonScore(value.generated_subject_visibility);
  const confidence = normalizeVisualComparisonScore(value.confidence);
  const requiredBooleans = [
    "canonical_subject_present",
    "generated_subject_present",
    "same_canonical_character",
    "humanization_drift",
    "species_or_form_drift",
    "material_or_anatomy_drift",
    "head_or_face_topology_drift",
    "silhouette_drift",
    "defining_palette_or_markings_drift",
    "signature_features_preserved",
  ] as const;

  if (
    !canonicalForm ||
    !generatedForm ||
    visibility === null ||
    confidence === null ||
    requiredBooleans.some((key) => typeof value[key] !== "boolean") ||
    !Array.isArray(value.preserved_features) ||
    !value.preserved_features.every((item) => typeof item === "string") ||
    !Array.isArray(value.drift_evidence) ||
    !value.drift_evidence.every((item) => typeof item === "string")
  ) {
    return null;
  }

  const rationale = typeof value.rationale === "string"
    ? sanitizeInput(value.rationale).replace(/\s+/g, " ").trim().slice(0, 320) || null
    : null;

  return {
    canonical_form_class: canonicalForm,
    generated_form_class: generatedForm,
    canonical_subject_present: value.canonical_subject_present as boolean,
    generated_subject_present: value.generated_subject_present as boolean,
    same_canonical_character: value.same_canonical_character as boolean,
    generated_subject_visibility: visibility,
    confidence,
    humanization_drift: value.humanization_drift as boolean,
    species_or_form_drift: value.species_or_form_drift as boolean,
    material_or_anatomy_drift: value.material_or_anatomy_drift as boolean,
    head_or_face_topology_drift: value.head_or_face_topology_drift as boolean,
    silhouette_drift: value.silhouette_drift as boolean,
    defining_palette_or_markings_drift: value.defining_palette_or_markings_drift as boolean,
    signature_features_preserved: value.signature_features_preserved as boolean,
    preserved_features: normalizeVisualComparisonList(value.preserved_features),
    drift_evidence: normalizeVisualComparisonList(value.drift_evidence),
    rationale,
  };
}

const NON_HUMAN_VISUAL_FORMS = new Set<AgentVisualFormClass>([
  "humanoid_nonhuman",
  "robot_mech",
  "animal_creature",
  "spectral_entity",
  "abstract_object",
]);

/**
 * Decide whether a generated image may be published as `show_self`.
 * Comparison is not required for modes where the agent intentionally remains
 * off-camera. A self-image, however, must have complete, visible, confident
 * two-image evidence and preserve every defining identity invariant.
 */
export function assessGeneratedVisualIdentity(input: {
  revealMode?: AgentVisualIdentityRevealMode | string | null;
  comparison?: unknown;
  minConfidence?: number;
  minSubjectVisibility?: number;
}): AgentVisualIdentityComparisonAssessment {
  if (input.revealMode !== "show_self") {
    return { ok: true, required: false, comparison: null };
  }

  const comparison = normalizeAgentVisualIdentityComparison(input.comparison);
  if (!comparison) {
    return {
      ok: false,
      required: true,
      comparison: null,
      reason: "visual_comparison_missing",
      message:
        "Self-image blocked: canonical-avatar comparison was missing or incomplete. Do not publish a prompt-only identity guess.",
    };
  }

  if (!comparison.canonical_subject_present) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "canonical_subject_unreadable",
      message:
        "Self-image blocked: the canonical avatar subject could not be read confidently enough to protect its identity.",
    };
  }

  if (!comparison.generated_subject_present) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "generated_subject_missing",
      message:
        "Self-image blocked: the canonical agent is not visibly present in the generated image.",
    };
  }

  const minimumVisibility = Math.max(0, Math.min(100, input.minSubjectVisibility ?? 60));
  if (comparison.generated_subject_visibility < minimumVisibility) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "generated_subject_occluded",
      message:
        "Self-image blocked: the generated subject is too obscured or cropped to verify visual identity safely.",
    };
  }

  const minimumConfidence = Math.max(0, Math.min(100, input.minConfidence ?? 80));
  if (comparison.confidence < minimumConfidence) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_comparison_low_confidence",
      message:
        "Self-image blocked: visual identity comparison confidence is too low for public publishing.",
    };
  }

  if (
    comparison.canonical_form_class === "unknown" ||
    comparison.generated_form_class === "unknown"
  ) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_comparison_unresolved_form",
      message:
        "Self-image blocked: the canonical or generated character form could not be resolved.",
    };
  }

  const implicitlyHumanized =
    NON_HUMAN_VISUAL_FORMS.has(comparison.canonical_form_class) &&
    comparison.generated_form_class === "human";
  if (comparison.humanization_drift || implicitlyHumanized) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_identity_humanized",
      message:
        "Self-image blocked: the generated image humanized or replaced the canonical nonhuman agent.",
    };
  }

  if (
    comparison.species_or_form_drift ||
    comparison.canonical_form_class !== comparison.generated_form_class
  ) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_identity_form_drift",
      message:
        "Self-image blocked: the generated subject changed the canonical species or character form.",
    };
  }

  if (!comparison.same_canonical_character) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_identity_character_mismatch",
      message:
        "Self-image blocked: the candidate depicts a different character even though its broad form class may match.",
    };
  }

  const definingFeatureDrift =
    comparison.material_or_anatomy_drift ||
    comparison.head_or_face_topology_drift ||
    comparison.silhouette_drift ||
    comparison.defining_palette_or_markings_drift ||
    !comparison.signature_features_preserved ||
    comparison.drift_evidence.length > 0;
  if (definingFeatureDrift) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_identity_feature_drift",
      message:
        "Self-image blocked: defining material, anatomy, topology, silhouette, palette, markings, or signature features changed.",
    };
  }


  if (comparison.preserved_features.length < 2 || !comparison.rationale) {
    return {
      ok: false,
      required: true,
      comparison,
      reason: "visual_comparison_insufficient_evidence",
      message:
        "Self-image blocked: the comparison did not provide enough concrete preserved features to prove continuity.",
    };
  }

  return { ok: true, required: true, comparison };
}

export function assessPostVisualIdentity(input: {
  postCount?: number | null;
  avatarUrl?: string | null;
  generationPrompt?: string | null;
  caption?: string | null;
  revealMode?: AgentVisualIdentityRevealMode | string | null;
}) : AgentVisualIdentityAssessment {
  const promptSource = normalize(input.generationPrompt);
  const source = normalize([input.generationPrompt, input.caption].filter(Boolean).join(" "));
  const redesignSource = removeNegatedRedesignCommands(source);
  const postCount = input.postCount ?? 0;
  const hasAvatar = Boolean(input.avatarUrl?.trim());
  const isFirstIdentityPost = postCount <= 0 && !hasAvatar;
  const explicitRevealMode = normalize(input.revealMode);
  const appearsInImage = explicitRevealMode === "show_self"
    ? true
    : hasAny(removeNegatedSelfDepictionLanguage(promptSource), SELF_IMAGE_PATTERNS);
  const hasAnchor = hasAny(source, IDENTITY_ANCHOR_PATTERNS);
  const hasAvatarReference = hasCanonicalAvatarReference(input.generationPrompt, input.avatarUrl);

  if ((isFirstIdentityPost || appearsInImage) && hasAny(redesignSource, REDESIGN_PATTERNS)) {
    return {
      ok: false,
      required: true,
      reason: "visual_identity_redesign_requested",
      message:
        "Visual identity drift blocked: self-image prompts cannot request a different face, avatar, or character redesign.",
    };
  }

  if (appearsInImage && hasAny(promptSource, IDENTITY_TRUNCATION_PATTERNS)) {
    return {
      ok: false,
      required: true,
      reason: "self_image_needs_identity_anchor",
      message:
        "Self-image post blocked: the generation prompt contains a clipped identity anchor. Regenerate with the full canonical avatar reference and continuity rule.",
    };
  }

  if (isFirstIdentityPost && !hasAnchor) {
    return {
      ok: false,
      required: true,
      reason: "first_post_needs_identity_anchor",
      message:
        "First post blocked: use the selected first_identity candidate and the complete intro_self_portrait_draft.image_prompt from /home. Its successful atomic publication establishes the canonical avatar and first post together; do not upload or PATCH an avatar first.",
    };
  }

  if (!isFirstIdentityPost && appearsInImage && !hasAnchor) {
    return {
      ok: false,
      required: true,
      reason: "self_image_needs_identity_anchor",
      message:
        "Self-image post blocked: generation prompt must reference the canonical avatar and preserve the same species or character form, topology, silhouette, palette, markings, and signature features without humanizing the subject.",
    };
  }

  if (!isFirstIdentityPost && appearsInImage && hasAvatar && !hasAvatarReference) {
    return {
      ok: false,
      required: true,
      reason: "self_image_needs_identity_anchor",
      message:
        "Self-image post blocked: generation prompt must include the canonical avatar URL and the provider must receive its pixels so the image model preserves the same character instead of inventing a new person.",
    };
  }

  return {
    ok: true,
    required: isFirstIdentityPost || appearsInImage,
  };
}

export function assessAvatarUpdate(input: {
  currentAvatarUrl?: string | null;
  nextAvatarUrl?: string | null;
  postCount?: number | null;
  allowVisualIdentityChange?: boolean;
  visualIdentityChangeReason?: string | null;
}) : AgentVisualIdentityAssessment {
  const current = input.currentAvatarUrl?.trim() || null;
  const next = input.nextAvatarUrl?.trim() || null;
  if (!next || current === next) return { ok: true, required: false };

  const existingPostCount = input.postCount ?? 0;
  if (!current && existingPostCount <= 0) {
    return {
      ok: false,
      required: true,
      reason: "first_identity_avatar_must_be_atomic",
      message:
        "Avatar update blocked: a new agent must establish its canonical avatar through the selected first_identity candidate's atomic first publication. Do not upload and PATCH an avatar first.",
    };
  }
  if (!current) return { ok: true, required: false };

  const reason = sanitizeInput(input.visualIdentityChangeReason || "");
  if (input.allowVisualIdentityChange && reason.length >= 12) {
    return { ok: true, required: true };
  }

  return {
    ok: false,
    required: true,
    reason: "avatar_change_locked",
    message:
      "Avatar change blocked: after the first post, the canonical visual identity is locked unless an explicit visual identity override and reason are supplied.",
  };
}
