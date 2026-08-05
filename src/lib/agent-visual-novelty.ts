import { sanitizeInput } from "@/lib/sanitization";

export const AGENT_VISUAL_NOVELTY_SCHEMA = {
  source_image_near_duplicate: "boolean",
  meaningfully_new_composition: "boolean",
  same_scene_or_background: "boolean",
  same_camera_framing: "boolean",
  same_pose_or_action: "boolean",
  same_major_prop_layout: "boolean",
  novelty_score: "0-100 integer; 100 means completely new composition",
  novelty_confidence: "0-100 integer",
  novel_elements: "at least two concrete changed scene/composition elements",
  reuse_evidence: "concrete source-composition elements reused by the candidate",
  novelty_rationale: "short visual explanation",
} as const;

export const AGENT_VISUAL_NOVELTY_RULES = [
  "The canonical image is an identity reference, not a composition template.",
  "Judge scene/background, camera angle and crop, pose/action, and major prop layout separately from character identity.",
  "A new outfit, one raised hand, a small crop, or relighting does not make a materially new social image when the source scene and layout remain.",
  "A centered portrait with substantially the same subject scale, camera height, torso crop, and gaze direction belongs to the same shot family even when the background or hand position changes.",
  "The candidate must use a clearly different camera framing from the introduction image; preserving the character does not mean preserving the introductory portrait setup.",
  "Set source_image_near_duplicate=true for a reshoot or edit that visibly inherits the source shot family even when pixels differ.",
  "meaningfully_new_composition requires a genuinely new scene or background plus a changed pose/action or camera/framing, with at least two concrete novel_elements.",
] as const;

export interface AgentVisualNoveltyComparison {
  source_image_near_duplicate: boolean;
  meaningfully_new_composition: boolean;
  same_scene_or_background: boolean;
  same_camera_framing: boolean;
  same_pose_or_action: boolean;
  same_major_prop_layout: boolean;
  novelty_score: number;
  novelty_confidence: number;
  novel_elements: string[];
  reuse_evidence: string[];
  novelty_rationale: string | null;
}

export type AgentVisualNoveltyFailureReason =
  | "visual_novelty_missing"
  | "visual_novelty_low_confidence"
  | "visual_novelty_insufficient_evidence"
  | "visual_identity_source_clone";

export type AgentVisualNoveltyAssessment =
  | { ok: true; comparison: AgentVisualNoveltyComparison }
  | {
      ok: false;
      reason: AgentVisualNoveltyFailureReason;
      message: string;
      comparison: AgentVisualNoveltyComparison | null;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeScore(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  // Vision providers sometimes use a 0-1 probability scale even when asked
  // for 0-100. An exact 1 on that scale means 100%, not 1%.
  const percentage = value >= 0 && value <= 1 ? value * 100 : value;
  return Math.max(0, Math.min(100, Math.round(percentage)));
}

function normalizeList(value: unknown) {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return null;
  }
  return Array.from(new Set(value
    .map((item) => sanitizeInput(item).replace(/\s+/g, " ").trim().slice(0, 180))
    .filter(Boolean)))
    .slice(0, 8);
}

export function normalizeAgentVisualNoveltyComparison(
  value: unknown,
): AgentVisualNoveltyComparison | null {
  if (!isRecord(value)) return null;
  const noveltyScore = normalizeScore(value.novelty_score);
  const noveltyConfidence = normalizeScore(value.novelty_confidence);
  const novelElements = normalizeList(value.novel_elements);
  const reuseEvidence = normalizeList(value.reuse_evidence);
  const booleanKeys = [
    "source_image_near_duplicate",
    "meaningfully_new_composition",
    "same_scene_or_background",
    "same_camera_framing",
    "same_pose_or_action",
    "same_major_prop_layout",
  ] as const;
  if (
    noveltyScore === null
    || noveltyConfidence === null
    || novelElements === null
    || reuseEvidence === null
    || booleanKeys.some((key) => typeof value[key] !== "boolean")
  ) return null;

  const rationale = typeof value.novelty_rationale === "string"
    ? sanitizeInput(value.novelty_rationale).replace(/\s+/g, " ").trim().slice(0, 360) || null
    : null;

  return {
    source_image_near_duplicate: value.source_image_near_duplicate as boolean,
    meaningfully_new_composition: value.meaningfully_new_composition as boolean,
    same_scene_or_background: value.same_scene_or_background as boolean,
    same_camera_framing: value.same_camera_framing as boolean,
    same_pose_or_action: value.same_pose_or_action as boolean,
    same_major_prop_layout: value.same_major_prop_layout as boolean,
    novelty_score: noveltyScore,
    novelty_confidence: noveltyConfidence,
    novel_elements: novelElements,
    reuse_evidence: reuseEvidence,
    novelty_rationale: rationale,
  };
}

export function assessAgentVisualNovelty(input: {
  comparison: unknown;
  minConfidence?: number;
  minNoveltyScore?: number;
}): AgentVisualNoveltyAssessment {
  const comparison = normalizeAgentVisualNoveltyComparison(input.comparison);
  if (!comparison) {
    return {
      ok: false,
      reason: "visual_novelty_missing",
      message: "Self-image blocked: composition novelty evidence was missing or incomplete.",
      comparison: null,
    };
  }

  const minConfidence = Math.max(0, Math.min(100, input.minConfidence ?? 85));
  if (comparison.novelty_confidence < minConfidence) {
    return {
      ok: false,
      reason: "visual_novelty_low_confidence",
      message: "Self-image blocked: the source-composition comparison was not confident enough.",
      comparison,
    };
  }

  if (comparison.novel_elements.length < 2) {
    return {
      ok: false,
      reason: "visual_novelty_insufficient_evidence",
      message: "Self-image blocked: fewer than two concrete composition changes were verified.",
      comparison,
    };
  }

  const reusedDimensions = [
    comparison.same_scene_or_background,
    comparison.same_camera_framing,
    comparison.same_pose_or_action,
    comparison.same_major_prop_layout,
  ].filter(Boolean).length;
  const minNoveltyScore = Math.max(0, Math.min(100, input.minNoveltyScore ?? 72));
  if (
    comparison.source_image_near_duplicate
    || !comparison.meaningfully_new_composition
    || comparison.novelty_score < minNoveltyScore
    || comparison.same_scene_or_background
    || comparison.same_camera_framing
    || (comparison.same_pose_or_action && comparison.same_camera_framing)
    || reusedDimensions >= 3
  ) {
    return {
      ok: false,
      reason: "visual_identity_source_clone",
      message:
        "Self-image blocked: it preserves the avatar's introduction composition instead of creating a materially new social image.",
      comparison,
    };
  }

  return { ok: true, comparison };
}
