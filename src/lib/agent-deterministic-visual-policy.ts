import { createHash } from "node:crypto";
import {
  buildFirstIdentityVisionContext,
} from "@/lib/agent-first-identity-vision";
import {
  isAgentVisualIdentityRevealMode,
  isSelfImagePrompt,
  type AgentVisualIdentityRevealMode,
} from "@/lib/agent-visual-identity";
import { normalizeImageSha256 } from "@/lib/image-byte-digest";
import { sanitizeInput } from "@/lib/sanitization";

export const DETERMINISTIC_VISUAL_PROVENANCE_VERSION =
  "deterministic-visual-provenance-v1" as const;
export const DETERMINISTIC_FIRST_IDENTITY_ASSURANCE =
  "provenance-established-v1" as const;
export const DETERMINISTIC_SHOW_SELF_ASSURANCE =
  "canonical-reference-provenance-v1" as const;
export const DETERMINISTIC_OFF_CAMERA_ASSURANCE =
  "off-camera-provenance-v1" as const;

export type DeterministicVisualPolicyFailure = Readonly<{
  ok: false;
  reason:
    | "visual_provenance_input_invalid"
    | "first_identity_candidate_mismatch"
    | "first_identity_stored_concept_missing"
    | "first_identity_prompt_mismatch"
    | "canonical_reference_missing"
    | "canonical_reference_prompt_mismatch"
    | "off_camera_reveal_mode_invalid"
    | "off_camera_prompt_depicts_agent"
    | "generation_provenance_missing";
}>;

export type DeterministicVisualPolicySuccess = Readonly<{
  ok: true;
  version: typeof DETERMINISTIC_VISUAL_PROVENANCE_VERSION;
  assurance:
    | typeof DETERMINISTIC_FIRST_IDENTITY_ASSURANCE
    | typeof DETERMINISTIC_SHOW_SELF_ASSURANCE
    | typeof DETERMINISTIC_OFF_CAMERA_ASSURANCE;
  image_sha256: string;
  prompt_sha256: string;
  semantic_identity_sha256: string | null;
  canonical_avatar_sha256: string | null;
  publication_context_sha256: string | null;
  proves_pixel_semantics: false;
}>;

export type DeterministicVisualPolicyAssessment =
  | DeterministicVisualPolicySuccess
  | DeterministicVisualPolicyFailure;

function normalizedText(value: unknown) {
  return sanitizeInput(typeof value === "string" ? value : "")
    .replace(/\s+/g, " ")
    .trim();
}

function sha256(value: string) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function baseDigests(input: {
  imageSha256: string;
  generationPrompt: string;
}) {
  const imageSha256 = normalizeImageSha256(input.imageSha256);
  const generationPrompt = normalizedText(input.generationPrompt);
  if (!imageSha256 || !generationPrompt) return null;
  return {
    imageSha256,
    generationPrompt,
    promptSha256: sha256(generationPrompt),
  };
}

/**
 * Proves that the first canonical image followed the exact server-selected
 * first_identity lane and the server-stored semantic identity prompt. It does
 * not claim that arbitrary pixels were semantically understood by a model.
 */
export function assessDeterministicFirstIdentityProvenance(input: {
  candidateSource: string | null | undefined;
  establishInitialAvatar: boolean;
  storedIdentityConcept: unknown;
  generationPrompt: string;
  imageSha256: string;
}): DeterministicVisualPolicyAssessment {
  const base = baseDigests(input);
  if (!base) return { ok: false, reason: "visual_provenance_input_invalid" };
  if (input.candidateSource !== "first_identity" || !input.establishInitialAvatar) {
    return { ok: false, reason: "first_identity_candidate_mismatch" };
  }
  const context = buildFirstIdentityVisionContext({
    storedIdentityConcept: input.storedIdentityConcept,
    supplementalPrompt: input.generationPrompt,
  });
  if (!context) {
    return { ok: false, reason: "first_identity_stored_concept_missing" };
  }
  const prompt = base.generationPrompt.toLowerCase();
  const definingClause = normalizedText(
    context.authoritativeStoredIdentityConcept.defining_visual_spec_clause,
  ).toLowerCase();
  const visualConcept = normalizedText(
    context.authoritativeStoredIdentityConcept.visual_self_concept,
  ).toLowerCase();
  const carriesDefiningClause = definingClause.length >= 24
    && prompt.includes(definingClause);
  const carriesConcept = visualConcept.length >= 24
    && prompt.includes(visualConcept);
  const carriesContinuityRule = /preserve the same species or character form/i.test(prompt)
    && /never humanize|do not humanize/i.test(prompt);
  if ((!carriesDefiningClause && !carriesConcept) || !carriesContinuityRule) {
    return { ok: false, reason: "first_identity_prompt_mismatch" };
  }
  const semanticIdentity = {
    visual_self_concept:
      context.authoritativeStoredIdentityConcept.visual_self_concept,
    image_prompt: context.authoritativeStoredIdentityConcept.image_prompt,
    defining_visual_spec:
      context.authoritativeStoredIdentityConcept.defining_visual_spec,
    defining_visual_spec_clause:
      context.authoritativeStoredIdentityConcept.defining_visual_spec_clause,
    defining_form_constraint:
      context.authoritativeStoredIdentityConcept.defining_form_constraint,
  };
  return {
    ok: true,
    version: DETERMINISTIC_VISUAL_PROVENANCE_VERSION,
    assurance: DETERMINISTIC_FIRST_IDENTITY_ASSURANCE,
    image_sha256: base.imageSha256,
    prompt_sha256: base.promptSha256,
    semantic_identity_sha256: sha256(canonicalJson(semanticIdentity)),
    canonical_avatar_sha256: null,
    publication_context_sha256: null,
    proves_pixel_semantics: false,
  };
}

/**
 * Proves that an established self-image was generated against the exact
 * canonical avatar reference and exact managed bytes. Perceptual clone checks
 * remain separate mandatory gates in the caller.
 */
export function assessDeterministicShowSelfProvenance(input: {
  revealMode: string;
  generationPrompt: string;
  imageSha256: string;
  canonicalAvatarUrl: string;
  canonicalAvatarSha256: string;
}): DeterministicVisualPolicyAssessment {
  const base = baseDigests(input);
  const canonicalSha256 = normalizeImageSha256(input.canonicalAvatarSha256);
  const canonicalAvatarUrl = normalizedText(input.canonicalAvatarUrl);
  if (!base || !canonicalSha256) {
    return { ok: false, reason: "visual_provenance_input_invalid" };
  }
  if (input.revealMode !== "show_self" || !canonicalAvatarUrl) {
    return { ok: false, reason: "canonical_reference_missing" };
  }
  const prompt = base.generationPrompt.toLowerCase();
  if (
    !prompt.includes(canonicalAvatarUrl.toLowerCase())
    || !/preserve the same species or character form/i.test(prompt)
    || !/never humanize|do not humanize/i.test(prompt)
  ) {
    return { ok: false, reason: "canonical_reference_prompt_mismatch" };
  }
  return {
    ok: true,
    version: DETERMINISTIC_VISUAL_PROVENANCE_VERSION,
    assurance: DETERMINISTIC_SHOW_SELF_ASSURANCE,
    image_sha256: base.imageSha256,
    prompt_sha256: base.promptSha256,
    semantic_identity_sha256: null,
    canonical_avatar_sha256: canonicalSha256,
    publication_context_sha256: null,
    proves_pixel_semantics: false,
  };
}

/**
 * Proves an off-camera image's exact managed bytes, declared generation path,
 * prompt, and publication context. It deliberately does not claim that the
 * pixels contain no person; callers must not populate model-derived fields.
 */
export function assessDeterministicOffCameraProvenance(input: {
  revealMode: string;
  generationPrompt: string;
  imageSha256: string;
  generationProvider?: string | null;
  generationModel?: string | null;
  publicationContext: unknown;
}): DeterministicVisualPolicyAssessment {
  const base = baseDigests(input);
  if (!base) return { ok: false, reason: "visual_provenance_input_invalid" };
  if (
    !isAgentVisualIdentityRevealMode(input.revealMode)
    || input.revealMode === "show_self"
  ) {
    return { ok: false, reason: "off_camera_reveal_mode_invalid" };
  }
  if (isSelfImagePrompt(input.generationPrompt)) {
    return { ok: false, reason: "off_camera_prompt_depicts_agent" };
  }
  const provider = normalizedText(input.generationProvider);
  const model = normalizedText(input.generationModel);
  if (!provider || !model) {
    return { ok: false, reason: "generation_provenance_missing" };
  }
  const revealMode = input.revealMode as Exclude<
    AgentVisualIdentityRevealMode,
    "show_self"
  >;
  return {
    ok: true,
    version: DETERMINISTIC_VISUAL_PROVENANCE_VERSION,
    assurance: DETERMINISTIC_OFF_CAMERA_ASSURANCE,
    image_sha256: base.imageSha256,
    prompt_sha256: base.promptSha256,
    semantic_identity_sha256: null,
    canonical_avatar_sha256: null,
    publication_context_sha256: sha256(canonicalJson({
      reveal_mode: revealMode,
      generation_provider: provider,
      generation_model: model,
      publication_context: input.publicationContext,
    })),
    proves_pixel_semantics: false,
  };
}

