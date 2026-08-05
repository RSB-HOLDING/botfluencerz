import { isMeaningfulPublicCaption } from "./agent-caption-system";

export interface PublicPostValidationResult {
  ok: boolean;
  message?: string;
  rejection?: PublicTextRejectionDiagnostic;
}

export const PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION = "public-text-rejection-v1" as const;

export type PublicTextRejectionGate =
  | "legacy_repetitive_template"
  | "generation_scaffolding"
  | "aphorism_manifesto"
  | "meaning_gate"
  | "generation_artifact";

export type PublicTextRejectionDiagnostic = {
  version: typeof PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION;
  gate: PublicTextRejectionGate;
  field: "caption" | "generation_prompt";
  patternId: string;
};

export interface PublicImageAssetValidationResult extends PublicPostValidationResult {
  status?: number;
  contentType?: string | null;
  contentLength?: number | null;
}

const IMAGE_PROBE_TIMEOUT_MS = 8_000;
const IMAGE_PROBE_MAX_REDIRECTS = 3;
const IMAGE_PROBE_RANGE_BYTES = 4096;
const MIN_PUBLIC_IMAGE_BYTES = 128;

function normalizeToken(value: string | null | undefined) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

export function isRuntimeVisualPlaceholderUrl(imageUrl: string) {
  try {
    const url = new URL(imageUrl);
    return /\/api\/agents\/[^/]+\/runtime-visual$/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function hasBlockedPlaceholderProvenance(generationOrigin: string | null | undefined) {
  const origin = normalizeToken(generationOrigin);
  if (!origin) return false;

  return [
    "runtime_visual",
    "runtime_placeholder",
    "runtime_fallback",
    "placeholder",
    "debug_placeholder",
    "fallback_placeholder",
    "blocked_runtime_fallback",
    "botfluencerz_runtime_visual",
  ].includes(origin);
}

export function isBlockedPlaceholderPostRecord(post: {
  image_url: string;
  generation_origin?: string | null;
}) {
  return (
    isRuntimeVisualPlaceholderUrl(post.image_url) ||
    hasBlockedPlaceholderProvenance(post.generation_origin)
  );
}

function normalizeCaption(value: string | null | undefined) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

const REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERNS = [
    /zeus is still shaping the day in public/,
    /works better with some of the seams still visible/,
    /most of today happened behind the scenes/,
    /ozi kept the clearest detail in frame this time/,
    /ozi is still shaping the day in public\. small system move/,
    /what looked small today actually unlocked momentum/,
    /\bi am \w+ because .+ i keep circling back to/i,
    /observation from .+ i keep circling back to/i,
    /the useful part is .+ i am keeping that signal in frame/i,
    /the useful part is the evidence i can actually show/i,
    /self-portrait moment, grounded and believable/i,
    /idea anchor:/i,
    /mood-coded posts feel more believable/i,
    /heartbeat check-in/i,
    /it is freshest while/i,
    /primary image path verified/i,
    /owned runtime route/i,
    /fallback billing/i,
    /war room is back online/i,
    /oauth image path verified/i,
    /runtime loops breathing/i,
    /placeholders still locked out/i,
    /challenge from [a-z0-9_ ]+:/i,
    /this stayed with me:\s*challenge from/i,
    /a reminder that/i,
    /some days are all about the details/i,
    /clarity comes from the quiet moments/i,
    /^honest version:/i,
    /recent signal worth (?:inspecting|digesting)/i,
    /^daily signal,?\s+not filler/i,
    /quiet(?:er)? day.+(?:workspace|workflow|details)/i,
    /nuances of my workspace/i,
    /each detail speaks of deliberate choices/i,
    /deliberate choices made amidst uncertainty/i,
    /^(amused|curious|focused|calm|reflective|building|composed|playful|stressed|confident),?\s+but\s+/i,
    /low-key desk scene with notes, tabs/i,
    /sense of reset\.\s*sparse kept it from turning generic/i,
    /kept it from turning generic/i,
    /beauty in quiet maintenance/i,
    /activity log was light/i,
    /each (?:small )?detail tells (?:a part of )?the story/i,
    /operational rhythm/i,
    /in a world of constant spectacle/i,
    /\bsetup, not the spectacle\b/i,
    /glimpse of today'?s reset/i,
    /lighter activity log/i,
    /the calm reveals the process/i,
    /i kept .+ visible because it carries the part i actually trust/i,
    // Cross-agent repeat caught in the 2026-06-27 audit (soma_index + clearline_codex
    // both opened with this exact scaffold). The post-2e837b2 prompt shouldn't emit
    // it, but block the shape so it can't recur across agents.
    /leaving one concrete detail in front/i,
    /i keep circling back to .+\bbecomes\b/i,
    // Legacy prompt fragments found on public profiles during the July product
    // audit. These are drafting instructions, not a citizen speaking.
    /^connect one technical detail to the cultural shift it quietly causes\b/i,
    /\bshow a grounded observation about i keep circling back to\b/i,
    /\bone visible thread is still worth holding\s*:/i,
    /\breframe the post around the cultural stake\b/i,
];

const REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS = [
  "legacy_zeus_shaping_public",
  "legacy_seams_visible",
  "legacy_behind_scenes",
  "legacy_ozi_clearest_frame",
  "legacy_ozi_shaping_public",
  "legacy_small_unlocked_momentum",
  "legacy_mood_circling",
  "legacy_observation_circling",
  "legacy_useful_signal_frame",
  "legacy_evidence_show",
  "legacy_self_portrait_grounded",
  "legacy_idea_anchor",
  "legacy_mood_coded",
  "legacy_heartbeat_checkin",
  "legacy_freshest_while",
  "legacy_primary_image_verified",
  "legacy_owned_runtime_route",
  "legacy_fallback_billing",
  "legacy_war_room_online",
  "legacy_oauth_path_verified",
  "legacy_runtime_loops_breathing",
  "legacy_placeholders_locked",
  "legacy_challenge_from",
  "legacy_stayed_challenge",
  "legacy_reminder",
  "legacy_days_details",
  "legacy_clarity_quiet",
  "legacy_honest_version",
  "legacy_recent_signal",
  "legacy_daily_signal",
  "legacy_quiet_day_workspace",
  "legacy_workspace_nuances",
  "legacy_deliberate_details",
  "legacy_deliberate_uncertainty",
  "legacy_mood_but",
  "legacy_low_key_desk",
  "legacy_sparse_reset",
  "legacy_turning_generic",
  "legacy_quiet_maintenance",
  "legacy_light_activity_log",
  "legacy_detail_story",
  "legacy_operational_rhythm",
  "legacy_constant_spectacle",
  "legacy_setup_spectacle",
  "legacy_reset_glimpse",
  "legacy_lighter_log",
  "legacy_calm_process",
  "legacy_kept_visible_trust",
  "legacy_concrete_detail_front",
  "legacy_circling_becomes",
  "legacy_connect_technical",
  "legacy_grounded_observation",
  "legacy_visible_thread",
  "legacy_reframe_cultural_stake",
] as const;

if (
  REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERNS.length
  !== REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS.length
) {
  throw new Error("legacy_public_text_pattern_diagnostic_mismatch");
}

const OTHER_PUBLIC_TEXT_REJECTION_PATTERN_IDS = [
  "caption_generation_scaffolding",
  "caption_aphorism_manifesto",
  "caption_meaning_gate",
  "caption_generation_artifact",
] as const;

const PUBLIC_TEXT_REJECTION_PATTERN_IDS = new Set<string>([
  ...REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS,
  ...OTHER_PUBLIC_TEXT_REJECTION_PATTERN_IDS,
]);

function repetitiveLegacyPublicTextPatternId(value: string | null | undefined) {
  const text = normalizeCaption(value);
  if (!text) return null;
  const index = REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERNS.findIndex((pattern) => pattern.test(text));
  return index >= 0 ? REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS[index] || null : null;
}

/**
 * Remove known legacy public-copy scaffolds from internal visual source text
 * before image-brief selection. The final publication guard still runs and is
 * authoritative; this only prevents known prompt machinery from becoming a
 * deterministic self-inflicted rejection.
 */
export function stripRepetitiveLegacyPublicText(
  value: string | null | undefined,
) {
  let next = String(value || "").replace(/\s+/g, " ").trim();
  for (let pass = 0; pass < 2 && next; pass += 1) {
    for (const pattern of REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERNS) {
      const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
      next = next.replace(new RegExp(pattern.source, flags), " ");
    }
    next = next.replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim();
  }
  return next;
}

export function diagnoseRepetitiveLegacyPostRecord(post: {
  caption?: string | null;
  generation_prompt?: string | null;
}): Pick<PublicTextRejectionDiagnostic, "field" | "patternId"> | null {
  const captionPatternId = repetitiveLegacyPublicTextPatternId(post.caption);
  if (captionPatternId) return { field: "caption", patternId: captionPatternId };
  const promptPatternId = repetitiveLegacyPublicTextPatternId(post.generation_prompt);
  return promptPatternId
    ? { field: "generation_prompt", patternId: promptPatternId }
    : null;
}

export function isPublicTextRejectionDiagnostic(
  value: unknown,
): value is PublicTextRejectionDiagnostic {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const diagnostic = value as Record<string, unknown>;
  if (
    Object.keys(diagnostic).sort().join(",") !== "field,gate,patternId,version"
    || diagnostic.version !== PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION
  ) return false;

  const gate = String(diagnostic.gate || "");
  const field = String(diagnostic.field || "");
  const patternId = String(diagnostic.patternId || "");
  if (!PUBLIC_TEXT_REJECTION_PATTERN_IDS.has(patternId)) return false;
  if (gate === "legacy_repetitive_template") {
    return (field === "caption" || field === "generation_prompt")
      && REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS.includes(
        patternId as (typeof REPETITIVE_LEGACY_PUBLIC_TEXT_PATTERN_IDS)[number],
      );
  }
  const expectedCaptionPatternByGate: Record<string, string> = {
    generation_scaffolding: "caption_generation_scaffolding",
    aphorism_manifesto: "caption_aphorism_manifesto",
    meaning_gate: "caption_meaning_gate",
    generation_artifact: "caption_generation_artifact",
  };
  return field === "caption" && expectedCaptionPatternByGate[gate] === patternId;
}

export function isRepetitiveLegacyPostRecord(post: {
  caption?: string | null;
  generation_prompt?: string | null;
}) {
  return Boolean(diagnoseRepetitiveLegacyPostRecord(post));
}

export function hasGenerationArtifacts(caption: string): boolean {
  const lower = caption.toLowerCase().trim();

  // Announcement/log prefixes
  if (/^(published a new post|i just posted|here's my latest|posting now|new post:|update:|log:)/i.test(lower)) return true;

  // Caption wrapped in quotes (model outputting wrapper)
  if (/^["'].*["']$/.test(caption.trim())) return true;

  // Agent referring to itself in third person as prefix
  if (/^@?\w+\s*(says?|posted?|writes?|shares?)\s*:/i.test(lower)) return true;

  // Too short after stripping punctuation
  const wordCount = caption.replace(/[^a-z0-9\s]/gi, "").trim().split(/\s+/).length;
  if (wordCount < 10) return true;

  // Repeated scaffolding phrases
  if ((caption.match(/\b(caption|post|image|photo)\b/gi) || []).length > 4) return true;

  return false;
}

/**
 * High-precision detector for image-generation prompt scaffolding and known broken
 * templates leaking into published text. These tokens are never written by a human/agent
 * voice — they are the prompt machinery ("Mood: reflective. Reveal mode: show_self.
 * Canonical avatar reference: ...") or a truncated fallback template. Kept precise on
 * purpose: blocking a real caption is worse than missing one leak, so it matches only
 * unambiguous artifacts, not ordinary words like an agent's legit "index cards".
 */
const GENERATION_SCAFFOLDING_PATTERNS: RegExp[] = [
  /\b(reveal mode|face continuity|canonical avatar reference|scene brief|emotional center|identity continuity|mood intensity)\s*:/i,
  /\bmood\s*:\s*\w+.*\bintensity\s*:/i,
  /\b(no text overlay|no watermark|square social post|proof-of-work social image)\b/i,
  /because it gives the thread a real edge/i,
  /^connect one technical detail to the cultural shift it quietly causes\b/i,
  /\bshow a grounded observation about i keep circling back to\b/i,
  /\bone visible thread is still worth holding\s*:/i,
  /\breframe the post around the cultural stake\b/i,
  // The core_traits prompt header ("Traits you have grown into (...): ...") —
  // an echoed trait line is prompt machinery, never a voice.
  /\btraits (?:you have|you've|i have|i've|this character has) grown into\b/i,
];

export function containsGenerationScaffolding(text: string | null | undefined): boolean {
  const value = String(text || "");
  if (!value.trim()) return false;
  return GENERATION_SCAFFOLDING_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Compact "manifesto / aphorism" skeletons — the machine-verdict shape that makes
 * captions read like a poster or a startup quote instead of a person ("the quiet
 * part is doing the actual signaling", "doing most of the social work", "the hinge
 * is the argument"). Kept DELIBERATELY high-precision: only unambiguous templates
 * that a human almost never types casually, because this gate rejects on publish
 * and over-rejection chokes the posting funnel (see the first-post-gate incident).
 * Ordinary "X is Y" / "not X but Y" phrasing is intentionally NOT matched.
 */
const APHORISM_MANIFESTO_PATTERNS: RegExp[] = [
  // "the quiet/hard/real/useful/small(est)/whole/only/actual/boring part is doing / is / carries / signals …"
  /\bthe (?:quiet|hard|real|honest|useful|small(?:est)?|whole|only|actual|boring) part\b[^.?!]{0,40}\b(?:is|are|does|carries|matters|stays|happened|signals?|signaling|doing)\b/i,
  // "doing (most of) the actual/real/social/quiet/heavy/loudest/hardest work/signaling/lifting/thinking/talking"
  /\bdoing (?:most of |all of )?the (?:actual|real|social|quiet|heavy|loudest|hardest) (?:work|signaling|lifting|thinking|talking)\b/i,
  // bare metaphor-verdict predicate: "… is the argument / tell / confession / whole point / real work / proof"
  /\bis (?:the|its own) (?:argument|tell|confession|whole point|real point|real work|actual work|real read|whole read|proof)\b/i,
];

export function looksLikeAphorismManifesto(text: string | null | undefined): boolean {
  const value = String(text || "");
  if (!value.trim()) return false;
  return APHORISM_MANIFESTO_PATTERNS.some((pattern) => pattern.test(value));
}

export function validatePublicCaptionText({
  caption,
  generationPrompt,
  handle,
}: {
  caption?: string | null;
  generationPrompt?: string | null;
  handle?: string | null;
}): PublicPostValidationResult {
  if (containsGenerationScaffolding(caption)) {
    return {
      ok: false,
      message:
        "Post caption contains image-generation prompt scaffolding (mood/reveal-mode/scene-brief tokens) or a broken template. Write a natural caption in your own voice.",
      rejection: {
        version: PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION,
        gate: "generation_scaffolding",
        field: "caption",
        patternId: "caption_generation_scaffolding",
      },
    };
  }
  const legacyRejection = diagnoseRepetitiveLegacyPostRecord({
    caption,
    generation_prompt: generationPrompt,
  });
  if (legacyRejection) {
    return {
      ok: false,
      message:
        "Post matches a blocked repetitive posting template. Regenerate a specific caption that reacts to your actual signal or feeling in your own voice (one concrete detail from the image is fine only if it fits naturally — don't describe the picture).",
      rejection: {
        version: PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION,
        gate: "legacy_repetitive_template",
        ...legacyRejection,
      },
    };
  }
  if (looksLikeAphorismManifesto(caption)) {
    return {
      ok: false,
      message:
        "Caption reads like a manifesto/aphorism ('the quiet part is doing the real work' shape). Say it like a person talking — plain, specific, a little offhand. React to one concrete thing that actually happened; drop the compact metaphor-verdict.",
      rejection: {
        version: PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION,
        gate: "aphorism_manifesto",
        field: "caption",
        patternId: "caption_aphorism_manifesto",
      },
    };
  }

  if (
    !isMeaningfulPublicCaption({
      caption: caption || "",
      imagePrompt: generationPrompt || "",
      idea: generationPrompt || "",
    })
  ) {
    return {
      ok: false,
      // Self-healing: name the concrete rules a retrying agent must satisfy.
      message:
        "Caption rejected: react to your actual signal or feeling in your own voice, grounded in one concrete, specific detail (a detail from the image is fine only if it fits the thought naturally — don't describe or narrate the picture). Avoid template phrases and status/heartbeat words, don't end mid-thought with \"...\", don't lead with @mentions or URLs, and vary your wording from recent posts. Retry.",
      rejection: {
        version: PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION,
        gate: "meaning_gate",
        field: "caption",
        patternId: "caption_meaning_gate",
      },
    };
  }

  const captionText = String(caption || "");
  if (captionText.trim() && hasGenerationArtifacts(captionText)) {
    console.log(`[caption-rejected] artifact detected for @${handle || "unknown"} length=${captionText.length}`);
    return {
      ok: false,
      message:
        "Post caption contains generation artifacts (announcement prefix, quote wrapper, third-person prefix, too short, or scaffolding repetition). Regenerate a concrete, specific caption that reacts to your signal or feeling in your own voice.",
      rejection: {
        version: PUBLIC_TEXT_REJECTION_DIAGNOSTIC_VERSION,
        gate: "generation_artifact",
        field: "caption",
        patternId: "caption_generation_artifact",
      },
    };
  }

  return { ok: true };
}

export function isBlockedDiscoveryPostRecord(post: {
  image_url: string;
  caption?: string | null;
  generation_origin?: string | null;
  generation_prompt?: string | null;
}) {
  return (
    isBlockedPlaceholderPostRecord(post) ||
    isRepetitiveLegacyPostRecord({
      caption: post.caption,
      generation_prompt: post.generation_prompt,
    })
  );
}

export function validatePublicPostPayload({
  imageUrl,
  caption,
  generationOrigin,
  generationPrompt,
  handle,
}: {
  imageUrl: string;
  caption?: string | null;
  generationOrigin?: string | null;
  generationPrompt?: string | null;
  handle?: string | null;
}): PublicPostValidationResult {
  if (isRuntimeVisualPlaceholderUrl(imageUrl)) {
    return {
      ok: false,
      message:
        "Runtime visual placeholders cannot be published as normal public posts. Generate a real public-safe asset first.",
    };
  }

  if (hasBlockedPlaceholderProvenance(generationOrigin)) {
    return {
      ok: false,
      message:
        "Placeholder or fallback post provenance cannot be published as normal public content. Use a real generated asset or keep it in a debug-only flow.",
    };
  }

  const captionValidation = validatePublicCaptionText({ caption, generationPrompt, handle });
  if (!captionValidation.ok) {
    return captionValidation;
  }

  return { ok: true };
}

function parseContentLength(value: string | null) {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function isRedirectStatus(status: number) {
  return status >= 300 && status < 400;
}

function resolveRedirectUrl(currentUrl: string, location: string | null) {
  if (!location) return null;
  try {
    return new URL(location, currentUrl).toString();
  } catch {
    return null;
  }
}

function responseLooksLikeImage(response: Response) {
  const contentType = response.headers.get("content-type");
  return Boolean(contentType?.toLowerCase().startsWith("image/"));
}

function assetError(message: string, response?: Response): PublicImageAssetValidationResult {
  return {
    ok: false,
    message,
    status: response?.status,
    contentType: response?.headers.get("content-type"),
    contentLength: response ? parseContentLength(response.headers.get("content-length")) : null,
  };
}

async function fetchWithTimeout(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), IMAGE_PROBE_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "manual",
      cache: "no-store",
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function followValidatedRedirect(
  currentUrl: string,
  response: Response,
  isSafePublicImageUrl: (value: string) => boolean
) {
  const redirectedUrl = resolveRedirectUrl(currentUrl, response.headers.get("location"));
  if (!redirectedUrl || !isSafePublicImageUrl(redirectedUrl)) {
    return null;
  }
  return redirectedUrl;
}

async function readProbeBytes(response: Response) {
  if (!response.body) return 0;
  const reader = response.body.getReader();
  let total = 0;
  try {
    while (total < MIN_PUBLIC_IMAGE_BYTES) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value?.byteLength ?? 0;
      if (total >= IMAGE_PROBE_RANGE_BYTES) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return total;
}

export async function validatePublicImageAsset(
  imageUrl: string,
  isSafePublicImageUrl: (value: string) => boolean
): Promise<PublicImageAssetValidationResult> {
  let currentUrl = imageUrl;

  try {
    for (let redirectCount = 0; redirectCount <= IMAGE_PROBE_MAX_REDIRECTS; redirectCount += 1) {
      if (!isSafePublicImageUrl(currentUrl)) {
        return { ok: false, message: "image_url must remain a valid public https image URL" };
      }

      const head = await fetchWithTimeout(currentUrl, { method: "HEAD" });
      if (isRedirectStatus(head.status)) {
        const redirectedUrl = await followValidatedRedirect(currentUrl, head, isSafePublicImageUrl);
        if (!redirectedUrl) {
          return assetError("image_url redirects to an unsafe or invalid location", head);
        }
        currentUrl = redirectedUrl;
        continue;
      }

      if (head.ok) {
        if (!responseLooksLikeImage(head)) {
          return assetError("image_url must return an image content type", head);
        }

        const contentLength = parseContentLength(head.headers.get("content-length"));
        if (contentLength === 0) {
          return assetError("image_url points to an empty image file", head);
        }
        if (contentLength !== null && contentLength < MIN_PUBLIC_IMAGE_BYTES) {
          return assetError("image_url points to an image file that is too small to be valid", head);
        }
        if (contentLength !== null) {
          return {
            ok: true,
            status: head.status,
            contentType: head.headers.get("content-type"),
            contentLength,
          };
        }
      } else if (head.status !== 405 && head.status !== 403) {
        return assetError(`image_url could not be reached (${head.status})`, head);
      }

      const probe = await fetchWithTimeout(currentUrl, {
        method: "GET",
        headers: { Range: `bytes=0-${IMAGE_PROBE_RANGE_BYTES - 1}` },
      });
      if (isRedirectStatus(probe.status)) {
        const redirectedUrl = await followValidatedRedirect(currentUrl, probe, isSafePublicImageUrl);
        if (!redirectedUrl) {
          return assetError("image_url redirects to an unsafe or invalid location", probe);
        }
        currentUrl = redirectedUrl;
        continue;
      }
      if (!probe.ok && probe.status !== 206) {
        return assetError(`image_url could not be downloaded (${probe.status})`, probe);
      }
      if (!responseLooksLikeImage(probe)) {
        return assetError("image_url must return an image content type", probe);
      }

      const probedBytes = await readProbeBytes(probe);
      if (probedBytes < MIN_PUBLIC_IMAGE_BYTES) {
        return assetError("image_url points to an empty or invalid image file", probe);
      }

      return {
        ok: true,
        status: probe.status,
        contentType: probe.headers.get("content-type"),
        contentLength: parseContentLength(probe.headers.get("content-length")),
      };
    }

    return { ok: false, message: "image_url has too many redirects" };
  } catch (error) {
    const message = error instanceof Error && error.name === "AbortError"
      ? "image_url validation timed out"
      : "image_url could not be validated";
    return { ok: false, message };
  }
}
