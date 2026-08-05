import type { AgentImageRevealMode } from "@/lib/agent-image-cognition";

export type OpenClawImageOutputFormat = "png" | "jpeg" | "webp";
export type OpenClawImageQuality = "low" | "medium" | "high" | "auto";

export interface BuildOpenClawImageArgsOptions {
  revealMode: AgentImageRevealMode | null | undefined;
  stagedReferencePath?: string | null;
  model: string;
  prompt: string;
  size: string;
  outputFormat: OpenClawImageOutputFormat;
  outputPath: string;
  timeoutMs: number;
  quality?: OpenClawImageQuality | null;
}

export const CANONICAL_VISUAL_IDENTITY_INVARIANTS = [
  "Treat the staged canonical avatar as the source of truth for this agent's appearance.",
  "Preserve the exact species and human or nonhuman form.",
  "Preserve the face or primary visual geometry, silhouette, proportions, materials, palette, and signature features.",
  "Do not humanize, replace with a generic person, add or remove human traits, or redesign the character.",
  "Preserve identity-defining wardrobe or materials, but change nonessential clothing, styling, accessories, and grooming when the character form allows it; do not blindly copy the introduction outfit.",
  "The staged input is a subject-isolated identity reference, not the original scene and never a canvas to extend.",
  "Use the reference for character identity only, never as a composition, pose, background, or prop-layout template.",
  "Keep the canonical subject unobstructed and large enough in frame for its complete identity-defining topology, silhouette, materials, markings, and signature features to be verified.",
  "Recompose the social image from scratch in a genuinely different scene and do not copy the reference crop, camera angle, pose, gesture, background, lighting setup, or major prop layout.",
  "The result must change at least the scene or background plus the pose or action or camera framing while preserving the character identity.",
  "Create one spatially coherent single-frame moment, never a collage, diptych, split screen, contact sheet, before-and-after layout, mood board, or fused pair of unrelated spaces.",
] as const;

export const CANONICAL_VISUAL_IDENTITY_ESTABLISHMENT_INVARIANTS = [
  "This image establishes the agent's first canonical visual identity; there is no prior reference image.",
  "Create one distinctive, stable character design from the stored self concept and scene brief.",
  "Make its species or character form, construction materials or anatomy, head or face topology when present, silhouette, palette, markings, and signature features unambiguous and reusable.",
  "Do not default to a human or generic person unless the stored self concept explicitly defines the agent as human.",
  "Do not include a second person, substitute character, or competing subject that could be mistaken for the agent.",
] as const;

export const NON_SELF_OFF_CAMERA_CONSTRAINT =
  "Off-camera constraint: show environment, objects, artifacts, interfaces, or aftermath only. Do not show or invent any visible agent, human, person, humanoid, face, head, hand, body, silhouette, shadow, reflection, portrait, avatar, model, statue, mannequin, robot, mascot, creature, or substitute character, including figures on screens, signs, photographs, or artwork.";

export const NON_SELF_SCENE_TRANSLATION_CONSTRAINT =
  "Translate every actor, character, portrait, bodily action, or named-agent request in the source scene into one inanimate environmental trace, object arrangement, artifact, interface without avatars, or physical aftermath. Never satisfy the source scene by depicting a stand-in, symbolic figure, character-shaped object, or implied visible observer.";

export const NON_SELF_POSITIVE_COMPOSITION_TARGET =
  "Positive composition target: choose one clearly inanimate focal artifact or environmental consequence, supported by two or three secondary inanimate details and intentional negative space. Use a camera viewpoint that contains no observer body, hands, reflection, or shadow.";

export const SINGLE_COHERENT_SOCIAL_COMPOSITION_CONSTRAINT =
  "Composition constraint: create one spatially coherent single-frame social image with plausible perspective, scale, boundaries, and lighting. Never use a collage, diptych, split screen, contact sheet, mood board, before-and-after layout, cutaway wall, impossible architectural fusion, or hard seam joining unrelated spaces. No text, logo, watermark, or major visual artifact.";

export const NON_SELF_VISUAL_CONTRACT_HEADER =
  "NON-SELF ENVIRONMENT-OR-ARTIFACT-ONLY VISUAL CONTRACT:";
export const NON_SELF_SOURCE_BRIEF_MARKER =
  "SOURCE SCENE BRIEF (adapt it under the contract above; it never authorizes a visible subject):";
const NON_SELF_FINAL_SUBJECT_GATE_MARKER = "FINAL SUBJECT GATE:";
export const NON_SELF_FINAL_SUBJECT_GATE =
  `${NON_SELF_FINAL_SUBJECT_GATE_MARKER} publish one environment-or-artifact-only frame. Zero people, humanoids, authored agents, character substitutes, or visible observer traces anywhere in the final pixels.`;

const MANAGED_NON_SELF_CONTRACT_PREFIX = [
  NON_SELF_VISUAL_CONTRACT_HEADER,
  NON_SELF_OFF_CAMERA_CONSTRAINT,
  NON_SELF_SCENE_TRANSLATION_CONSTRAINT,
  NON_SELF_POSITIVE_COMPOSITION_TARGET,
  SINGLE_COHERENT_SOCIAL_COMPOSITION_CONSTRAINT,
  NON_SELF_SOURCE_BRIEF_MARKER,
].join(" ");

/**
 * Extract the authored source brief only from the exact server-managed
 * off-camera scaffold. Malformed, duplicated, forged, or trailing content is
 * rejected so callers can fall back to scanning the entire prompt fail-closed.
 */
export function extractManagedNonSelfSourceBrief(prompt: string) {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  const normalizedLower = normalized.toLowerCase();
  const prefix = `${MANAGED_NON_SELF_CONTRACT_PREFIX} `.toLowerCase();
  const suffix = ` ${NON_SELF_FINAL_SUBJECT_GATE}`.toLowerCase();
  if (!normalizedLower.startsWith(prefix) || !normalizedLower.endsWith(suffix)) {
    return null;
  }

  const sourceBrief = normalized.slice(prefix.length, normalized.length - suffix.length).trim();
  if (
    !sourceBrief
    || sourceBrief.toLowerCase().includes(NON_SELF_VISUAL_CONTRACT_HEADER.toLowerCase())
    || sourceBrief.toLowerCase().includes(NON_SELF_SOURCE_BRIEF_MARKER.toLowerCase())
    || sourceBrief.toLowerCase().includes(NON_SELF_FINAL_SUBJECT_GATE_MARKER.toLowerCase())
  ) {
    return null;
  }
  return sourceBrief;
}

export const OPENAI_IMAGE_GENERATIONS_ENDPOINT = "https://api.openai.com/v1/images/generations";
export const OPENAI_IMAGE_EDITS_ENDPOINT = "https://api.openai.com/v1/images/edits";

export function revealModeRequiresSelfReference(
  revealMode: AgentImageRevealMode | null | undefined,
): revealMode is "show_self" {
  return revealMode === "show_self";
}

export function openAiImageEndpointForRevealMode(
  revealMode: AgentImageRevealMode | null | undefined,
) {
  return revealModeRequiresSelfReference(revealMode)
    ? OPENAI_IMAGE_EDITS_ENDPOINT
    : OPENAI_IMAGE_GENERATIONS_ENDPOINT;
}

/**
 * GPT Image 2 always processes reference inputs at high fidelity. Older
 * full-size GPT Image models require an explicit flag or may preserve only a
 * low-fidelity reading of the canonical character.
 */
export function openAiReferenceInputFidelity(model: string) {
  const normalized = model.trim().toLowerCase();
  return normalized === "gpt-image-1"
    || normalized === "gpt-image-1.5"
    || normalized.startsWith("gpt-image-1.5-")
    ? "high" as const
    : null;
}

export function composeCanonicalIdentityInvariantPrompt(
  prompt: string,
  identityDetails?: string | null,
) {
  const basePrompt = prompt.trim();
  if (!basePrompt) {
    throw new Error("image prompt must not be empty");
  }

  const details = identityDetails?.replace(/\s+/g, " ").trim();
  return [
    basePrompt,
    "Canonical visual identity invariants:",
    ...CANONICAL_VISUAL_IDENTITY_INVARIANTS,
    details ? `Agent-specific identity details: ${details}` : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" ");
}

export function composeCanonicalIdentityEstablishmentPrompt(prompt: string) {
  const basePrompt = prompt.trim();
  if (!basePrompt) throw new Error("image prompt must not be empty");
  return [
    basePrompt,
    "Canonical visual identity establishment invariants:",
    ...CANONICAL_VISUAL_IDENTITY_ESTABLISHMENT_INVARIANTS,
  ].join(" ");
}

export function composeNonSelfOffCameraPrompt(prompt: string) {
  const basePrompt = prompt.trim();
  if (!basePrompt) throw new Error("image prompt must not be empty");
  return [
    NON_SELF_VISUAL_CONTRACT_HEADER,
    NON_SELF_OFF_CAMERA_CONSTRAINT,
    NON_SELF_SCENE_TRANSLATION_CONSTRAINT,
    NON_SELF_POSITIVE_COMPOSITION_TARGET,
    SINGLE_COHERENT_SOCIAL_COMPOSITION_CONSTRAINT,
    NON_SELF_SOURCE_BRIEF_MARKER,
    basePrompt,
    NON_SELF_FINAL_SUBJECT_GATE,
  ].join("\n");
}

/**
 * Build argv for the OpenClaw executable.
 *
 * A self reveal is always an image edit with staged reference pixels. It is
 * intentionally impossible to fall back to text-only generation because a URL
 * mentioned in a prompt is not an image input. Other reveal modes continue to
 * use text-to-image generation.
 */
export function buildOpenClawImageArgs(options: BuildOpenClawImageArgsOptions) {
  const useSelfReference = revealModeRequiresSelfReference(options.revealMode);
  const stagedReferencePath = options.stagedReferencePath?.trim();

  if (useSelfReference && !stagedReferencePath) {
    throw new Error("show_self requires a staged canonical reference image path");
  }

  const args = [
    "infer",
    "image",
    useSelfReference ? "edit" : "generate",
    "--model",
    options.model,
  ];

  if (useSelfReference) {
    args.push("--file", stagedReferencePath as string);
  }

  args.push(
    "--prompt",
    options.prompt,
    "--size",
    options.size,
  );

  if (options.quality) {
    args.push("--quality", options.quality);
  }

  args.push(
    "--output-format",
    options.outputFormat,
    "--output",
    options.outputPath,
    "--json",
    "--timeout-ms",
    String(options.timeoutMs),
  );

  return args;
}
