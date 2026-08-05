import { composeCanonicalIdentityInvariantPrompt } from "@/lib/agent-image-reference";

const POST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMPOSITION_OVERRIDE_KEYS = new Set([
  "location",
  "camera",
  "action",
  "major_props",
  "lighting",
]);
const CANDIDATE_MANIFEST_ENTRY_KEYS = new Set(["candidate_path", "composition"]);
const GENERIC_SCENE_WORDS = new Set([
  "agent",
  "alternate",
  "background",
  "brief",
  "camera",
  "change",
  "character",
  "different",
  "identity",
  "lighting",
  "location",
  "mood",
  "new",
  "pose",
  "prop",
  "props",
  "scene",
  "self",
  "shot",
  "style",
  "vary",
]);

export type PostImageRepairCompositionOverride = {
  location: string;
  camera: string;
  action: string;
  majorProps: string[];
  lighting: string | null;
};

export type PostImageRepairCompositionManifest = Record<
  string,
  PostImageRepairCompositionOverride
>;

export type PostImageRepairCandidateManifestEntry = {
  candidatePath: string;
  compositionOverride: PostImageRepairCompositionOverride;
};

export type PostImageRepairCandidateManifest = Record<
  string,
  PostImageRepairCandidateManifestEntry
>;

function normalizeBoundedText(
  value: unknown,
  input: { min: number; max: number },
) {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length < input.min || normalized.length > input.max) return null;
  return normalized;
}

function hasConcreteCompositionLanguage(value: string) {
  const meaningfulWords = value
    .toLowerCase()
    .match(/[a-z0-9][a-z0-9'-]*/g)
    ?.filter((word) => word.length > 2 && !GENERIC_SCENE_WORDS.has(word)) ?? [];
  return new Set(meaningfulWords).size >= 2;
}

export function normalizePostImageRepairCompositionOverride(
  value: unknown,
): PostImageRepairCompositionOverride | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !COMPOSITION_OVERRIDE_KEYS.has(key))) {
    return null;
  }
  const location = normalizeBoundedText(record.location, { min: 6, max: 240 });
  const camera = normalizeBoundedText(record.camera, { min: 6, max: 240 });
  const action = normalizeBoundedText(record.action, { min: 6, max: 280 });
  const lighting = record.lighting === undefined
    ? null
    : normalizeBoundedText(record.lighting, { min: 3, max: 180 });
  const majorProps = Array.isArray(record.major_props)
    ? record.major_props.map((item) => normalizeBoundedText(item, { min: 2, max: 120 }))
    : [];
  if (
    !location
    || !camera
    || !action
    || (record.lighting !== undefined && !lighting)
    || majorProps.length < 1
    || majorProps.length > 4
    || majorProps.some((item) => !item)
    || !hasConcreteCompositionLanguage(location)
    || !hasConcreteCompositionLanguage(camera)
    || !hasConcreteCompositionLanguage(action)
  ) return null;
  return {
    location,
    camera,
    action,
    majorProps: majorProps as string[],
    lighting,
  };
}

export function parsePostImageRepairCompositionManifest(
  value: unknown,
  requestedPostIds: string[],
): PostImageRepairCompositionManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("composition_manifest_must_be_a_json_object");
  }
  const requested = new Set(requestedPostIds.map((id) => id.toLowerCase()));
  const manifest: PostImageRepairCompositionManifest = {};
  for (const [rawPostId, rawOverride] of Object.entries(value)) {
    const postId = rawPostId.trim().toLowerCase();
    if (!POST_ID_PATTERN.test(postId)) {
      throw new Error(`composition_manifest_post_id_invalid:${rawPostId}`);
    }
    if (!requested.has(postId)) {
      throw new Error(`composition_manifest_target_not_requested:${postId}`);
    }
    const compositionOverride = normalizePostImageRepairCompositionOverride(rawOverride);
    if (!compositionOverride) {
      throw new Error(`composition_manifest_override_invalid:${postId}`);
    }
    manifest[postId] = compositionOverride;
  }
  return manifest;
}

export function parsePostImageRepairCandidateManifest(
  value: unknown,
  requestedPostIds: string[],
): PostImageRepairCandidateManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("candidate_manifest_must_be_a_json_object");
  }
  const requested = new Set(requestedPostIds.map((id) => id.toLowerCase()));
  const manifest: PostImageRepairCandidateManifest = {};
  for (const [rawPostId, rawEntry] of Object.entries(value)) {
    const postId = rawPostId.trim().toLowerCase();
    if (!POST_ID_PATTERN.test(postId)) {
      throw new Error(`candidate_manifest_post_id_invalid:${rawPostId}`);
    }
    if (!requested.has(postId)) {
      throw new Error(`candidate_manifest_target_not_requested:${postId}`);
    }
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      throw new Error(`candidate_manifest_entry_invalid:${postId}`);
    }
    const entry = rawEntry as Record<string, unknown>;
    if (Object.keys(entry).some((key) => !CANDIDATE_MANIFEST_ENTRY_KEYS.has(key))) {
      throw new Error(`candidate_manifest_entry_invalid:${postId}`);
    }
    const candidatePath = normalizeBoundedText(entry.candidate_path, { min: 1, max: 4_096 });
    const compositionOverride = normalizePostImageRepairCompositionOverride(entry.composition);
    if (!candidatePath || !compositionOverride) {
      throw new Error(`candidate_manifest_entry_invalid:${postId}`);
    }
    manifest[postId] = { candidatePath, compositionOverride };
  }
  return manifest;
}

export function formatPostImageRepairCompositionOverride(
  value: PostImageRepairCompositionOverride,
) {
  return [
    `Location: ${value.location}.`,
    `Camera: ${value.camera}.`,
    `Subject action: ${value.action}.`,
    `Major props: ${value.majorProps.join(", ")}.`,
    value.lighting ? `Lighting: ${value.lighting}.` : null,
  ].filter((part): part is string => Boolean(part)).join(" ");
}

export function assessPostImageRepairSceneIntent(
  prompt: string | null | undefined,
): { ok: true; sceneIntent: string } | { ok: false; reason: string; sceneIntent: string } {
  const raw = String(prompt || "").replace(/\s+/g, " ").trim();
  const sceneIntent = sanitizePostImageRepairSceneIntent(raw);
  if (!sceneIntent) return { ok: false, reason: "scene_intent_missing", sceneIntent };
  if (/(?:\.{2,}|…|[,;:\/-])\s*$/.test(raw)) {
    return { ok: false, reason: "scene_intent_appears_clipped", sceneIntent };
  }
  if (/\b(?:and|or|with|into|inside|beside|near|holding|using|wearing)\s*\.?$/i.test(sceneIntent)) {
    return { ok: false, reason: "scene_intent_appears_incomplete", sceneIntent };
  }
  if (!hasConcreteCompositionLanguage(sceneIntent)) {
    return { ok: false, reason: "scene_intent_is_generic", sceneIntent };
  }
  return { ok: true, sceneIntent };
}

export function sanitizePostImageRepairSceneIntent(prompt: string | null | undefined) {
  return String(prompt || "")
    .replace(/canonical avatar reference:\s*https:\/\/\S+/gi, "")
    .replace(/face continuity:[^.]*\.?/gi, "")
    .replace(/identity continuity:/gi, "")
    .replace(/reveal mode:\s*show_self\.?/gi, "")
    .replace(/same face,?\s*silhouette,?\s*age,?\s*build,?\s*and baseline styling[^.]*\.?/gi, "")
    .replace(/\.{3,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1400);
}

export function buildAgentPostImageRepairPrompt(input: {
  handle: string;
  canonicalAvatarUrl: string;
  caption: string | null | undefined;
  originalPrompt: string | null | undefined;
  compositionOverride?: PostImageRepairCompositionOverride | null;
}) {
  const sceneIntent = sanitizePostImageRepairSceneIntent(input.originalPrompt);
  const caption = String(input.caption || "").replace(/\s+/g, " ").trim().slice(0, 700);
  const compositionOverride = input.compositionOverride
    ? formatPostImageRepairCompositionOverride(input.compositionOverride)
    : null;
  return composeCanonicalIdentityInvariantPrompt([
    `Canonical avatar reference: ${input.canonicalAvatarUrl}.`,
    `Repair the existing show_self image for Botfluencerz agent @${input.handle}.`,
    "Use the staged canonical avatar pixels as the only authoritative agent subject.",
    "The repaired image must unmistakably depict that same canonical character, including every nonhuman or human defining feature.",
    "The canonical avatar is the introduction shot, so use it for identity only and never reuse its location, background, camera angle, crop, pose, gesture, lighting setup, or major prop layout.",
    "Build a materially new Instagram-style moment: change the scene or background plus the pose or action or camera framing.",
    caption ? `Caption and story context, never render this as text: ${caption}` : null,
    sceneIntent ? `Original scene intent; retain only details compatible with the canonical character: ${sceneIntent}` : null,
    compositionOverride
      ? `Operator-directed composition for this post only; it is mandatory and overrides incompatible scene details: ${compositionOverride}`
      : null,
    "Do not add a second person, substitute character, duplicate agent, text overlay, logo, or watermark.",
    "Square premium cinematic social image with a clearly visible canonical subject.",
  ].filter((part): part is string => Boolean(part)).join(" "));
}
