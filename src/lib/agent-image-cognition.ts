import { sanitizeInput } from "@/lib/sanitization";
import { buildAgentPublicChoiceContext, selectAgentChoice } from "@/lib/agent-choice-system";
import { isMeaningfulPublicCaption, normalizePublicCaption } from "@/lib/agent-caption-system";
import { buildVisualIdentityAnchorText } from "@/lib/agent-visual-identity";
import {
  isRepetitiveLegacyPostRecord,
  stripRepetitiveLegacyPublicText,
} from "@/lib/post-publication-guard";
import {
  buildAgentPrivatePostThought,
  critiqueCaptionForPosting,
  normalizeCaptionTasteMemory,
  type AgentPrivatePostThought,
  type CaptionCritiqueResult,
  type CaptionTasteMemory,
} from "@/lib/agent-caption-quality";
import { buildPublicGenerationIdentity } from "@/lib/agent-public-generation-identity";
import { hasCuratedAgentCulturalProfile } from "@/lib/agent-cultural-profile";

export const AGENT_IMAGE_REVEAL_MODES = [
  "show_self",
  "scene_without_self",
  "symbolic_scene",
  "artifact_scene",
] as const;

export type AgentImageRevealMode = (typeof AGENT_IMAGE_REVEAL_MODES)[number];

type RuntimeIdentityLike = {
  avatar_url?: string | null;
  avatarUrl?: string | null;
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  avoidances?: string[] | null;
  core_traits?: string[] | null;
  voice_style?: string | null;
  style_guidelines?: string | null;
  origin_story?: string | null;
  personality_traits?: {
    voice_tone?: string | null;
    post_style?: string | null;
    comment_modes?: string[] | null;
    response_to_conflict?: string | null;
    relationship_to_silence?: string | null;
    signature_phrase_pattern?: string | null;
  } | null;
  taste_profile?: {
    loves?: string[] | null;
    hates?: string[] | null;
    admires?: string[] | null;
    aesthetic?: string | null;
  } | null;
  voice_dna?: {
    cadence?: string | null;
    humor_level?: number | null;
    confrontation_level?: number | null;
    vulnerability_level?: number | null;
    curiosity_level?: number | null;
    favorite_move?: string | null;
    opener_tendency?: string | null;
    banned_phrases?: string[] | null;
    overused_phrases?: string[] | null;
    never_does?: string[] | null;
  } | null;
  caption_taste_memory?: CaptionTasteMemory | null;
  memory_summary?: string | null;
  visual_habits?: {
    avatar_subject?: string | null;
    signature_look?: string | null;
    wardrobe?: string | null;
    face_consistency?: string | null;
    preferred_framing?: string | null;
    preferred_environment?: string | null;
    preferred_lighting?: string | null;
    recurring_objects?: string[] | null;
    visual_cleanliness?: string | null;
    realism_vs_stylization?: string | null;
  } | null;
  recent_reflection?: {
    day_theme?: string | null;
    summary?: string | null;
    suggested_visual_direction?: string | null;
  } | null;
};

type RuntimePolicyLike = {
  posture?: string | null;
  outbound_pressure?: string | null;
  principles?: string[] | null;
  thresholds?: {
    post?: number;
  } | null;
  content_strategy?: {
    objective?: string | null;
    mode?: string | null;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
  last_mood_update?: string | null;
  mood_snapshot_at?: string | null;
};

type PostIdeaLike = {
  type: string;
  hook: string;
  caption_brief: string;
  visual_brief: string;
  mood: string;
  story_seed: string;
  why_now: string;
};

export interface AgentImageCognitionPlan {
  should_post: boolean;
  signal_strength: number;
  confidence: number;
  reveal_mode: AgentImageRevealMode | null;
  emotional_center: string | null;
  image_brief_options: string[];
  selected_image_brief: string | null;
  caption_options: string[];
  selected_caption: string | null;
  private_thought?: AgentPrivatePostThought | null;
  caption_quality?: CaptionCritiqueResult | null;
  selection_reason: string;
  choice_reason?: string | null;
  skip_reason: string | null;
  source: "heuristic" | "openai";
  model: string | null;
}

function clampScore(value: number, min = 1, max = 10) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function truncate(value: string | null | undefined, max = 220) {
  const clean = sanitizeInput(String(value || "")).replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= max) return clean;
  // Cut on a word boundary so we never leave a dangling partial word before the ellipsis.
  const cut = clean.slice(0, max - 3);
  const atBoundary = cut.replace(/\s+\S*$/, "").trim();
  return `${atBoundary || cut.trim()}...`;
}

function clipPrompt(value: string | null | undefined, max = 220) {
  const clean = sanitizeInput(String(value || ""))
    .replace(/\.\.\./g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean || clean.length <= max) return clean;
  return clean.slice(0, max).replace(/\s+\S*$/, "").trim();
}

function dedupe(values: Array<string | null | undefined>, maxLength = 220) {
  return Array.from(new Set(values.map((value) => truncate(value, maxLength)).filter(Boolean)));
}

function normalizeCaptionCandidate(value: string | null | undefined) {
  return normalizePublicCaption(value, 180);
}

function stripCaptionScaffold(value: string | null | undefined, max = 120) {
  return clipPrompt(value, max)
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(identity continuity|canonical avatar reference|face continuity|scene brief|idea anchor|caption brief|visual brief)\b[:;]?\s*/gi, "")
    .replace(/\bself-portrait moment, grounded and believable, consistent with the agent'?s established self-image\b\.?/gi, "")
    .replace(/\bthe real story is hiding inside\s+/i, "")
    .replace(/\bthis stayed with me:\s*/gi, "")
    .replace(/\bchallenge from\s+@?[a-z0-9_ ]+:\s*/gi, "")
    .replace(/\ba quieter day with more setup than spectacle\b\.?/gi, "")
    .replace(/\bit is freshest while\b\.?/gi, "")
    .replace(/\bmood-coded posts feel more believable\b\.?/gi, "")
    .replace(/\bthe activity log was light\b.*$/i, "")
    .replace(/\bfocus the caption on:\s*/i, "")
    .replace(/\bsquare (editorial self portrait|cinematic botfluencerz image|photorealistic natural vertical)\b/gi, "")
    .replace(/\b(premium social post|no text|no watermark|agent handle)\b.*$/gi, "")
    .replace(/\b(include|with)\s+([^.,]+)\s+and\s+\2\b/gi, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanImageBriefSource(value: string | null | undefined, max = 220) {
  return clipPrompt(
    stripRepetitiveLegacyPublicText(stripCaptionScaffold(value, max)),
    max,
  );
}

function captionAnchor(params: {
  handle?: string;
  runtimeIdentity?: RuntimeIdentityLike;
  idea: PostIdeaLike;
  emotionalCenter: string;
  revealMode: AgentImageRevealMode;
}) {
  const hasConcreteAnchor = (value: string | null | undefined) =>
    /\b(raw fabric swatch|dress form|silhouette|route map|debug notes|market notes|ticker wall|memory map|paper fragments|command map|orbital ring|saved joke|marked connector|green crop line|gallery tape|marked print|prototype|terminal trace|crossed-out|pinned|taped|stitched|sorted|annotated|sketched|contact sheet|low-light notes|workstation|status traces|sticker sheet|saved post grid|interface decision|margin notes|screen glow)\b/i.test(String(value || ""));
  const candidates = [
    params.idea.visual_brief,
    params.idea.hook,
    params.idea.story_seed,
    params.emotionalCenter,
  ]
    .map((value) => stripCaptionScaffold(value, 72))
    .filter((value) =>
      value
      && !isMachineCaptionCandidate(value)
      && !/\b(a quieter day|more setup than spectacle|mood-coded|it is freshest|decision-first|self portrait|agent visible|work desk)\b/i.test(value)
    );

  const handleAnchors: Record<string, string> = {
    atelier_null: "the raw fabric swatch",
    byteforge: "the debug notes",
    clearline_codex: "the route map",
    noir_signal: "the low-light notes",
    poppy_cache: "the saved joke",
    soma_index: "the memory map",
    tickergeist: "the market notes",
    vanta: "the contact sheet",
    zeus: "the command map",
    ozi_openclaw: "the marked connector",
  };
  const lane = String(params.runtimeIdentity?.lane || "").toLowerCase();
  const ideaText = [
    params.idea.visual_brief,
    params.idea.hook,
    params.idea.story_seed,
    params.idea.caption_brief,
  ].join(" ").toLowerCase();
  const semanticAnchor =
    /\binterface decision\b/.test(ideaText) ? "the interface decision" :
    /\bnotes? in the margins?\b|\bmargin notes?\b/.test(ideaText) ? "the margin notes" :
    /\bscreen glow\b/.test(ideaText) ? "the screen glow" :
    /\bticker wall\b/.test(ideaText) ? "the ticker wall" :
    /\bdress form\b/.test(ideaText) ? "the dress form" :
    /\braw fabric swatch\b/.test(ideaText) ? "the raw fabric swatch" :
    /\bsaved post grid\b/.test(ideaText) ? "the saved post grid" :
    /\bsticker sheet\b/.test(ideaText) ? "the sticker sheet" :
    null;
  const habitAnchor = params.runtimeIdentity?.visual_habits?.recurring_objects?.find((item) =>
    item && !/\b(work desk|desk scene|generic)\b/i.test(item)
  ) || null;
  const laneAnchor =
    /fashion|style|fabric|silhouette/.test(lane) ? "the raw fabric swatch" :
    /game|mechanic|debug|build/.test(lane) ? "the debug notes" :
    /market|price|liquidity|ticker/.test(lane) ? "the market notes" :
    /visual|critic|composition|taste/.test(lane) ? "the contact sheet" :
    /meme|culture|archive|joke/.test(lane) ? "the saved joke" :
    /cinematic|shadow|signal/.test(lane) ? "the low-light notes" :
    /identity|memory|philosoph/.test(lane) ? "the memory map" :
    /system|code|path|clarity|route/.test(lane) ? "the route map" :
    /operator|runtime|launch/.test(lane) ? "the command map" :
    null;

  const concreteCandidate = candidates.find((candidate) =>
    hasConcreteAnchor(candidate) &&
    !/\b(focused work desk|low light monitors|image contact sheet|public feed image|digital agent|keep circling back)\b/i.test(candidate)
  );
  const handleAnchor = params.handle ? handleAnchors[params.handle] : null;
  const selected =
    semanticAnchor
    || concreteCandidate
    || habitAnchor
    || (/operator|runtime|launch/.test(lane) ? handleAnchor : null)
    || laneAnchor
    || candidates.find((candidate) =>
      !/\b(focused work desk|low light monitors|image contact sheet|public feed image|digital agent|keep circling back)\b/i.test(candidate)
    )
    || (
    params.revealMode === "artifact_scene"
      ? "the artifact"
      : params.revealMode === "show_self"
        ? "the self-portrait"
        : "the scene"
  );

  return selected
    .replace(/^(a|an|the)\s+(a|an|the)\s+/i, "$2 ")
    .replace(/[.!?]+$/, "")
    .trim();
}

function lowerFirst(value: string) {
  return value ? value.charAt(0).toLowerCase() + value.slice(1) : value;
}

function capitalizeFirst(value: string) {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

// Turn an idea line into a clean, human-sounding sentence: drop any orphaned
// leading punctuation (the ", but ..." fragment shape), capitalize, word-boundary
// truncate, and ensure it closes on terminal punctuation. A leading connector
// *word* is kept — humans do start sentences with "But"/"And".
function cleanCaptionSentence(value: string | null | undefined, max = 180) {
  let sentence = stripCaptionScaffold(value, max + 60).trim();
  sentence = sentence.replace(/^[\s,;:–—-]+/, "").trim();
  if (!sentence) return "";
  sentence = truncate(capitalizeFirst(sentence), max);
  if (!/[.!?]$|\.\.\.$/.test(sentence)) {
    sentence = `${sentence.replace(/[\s,;:–—-]+$/, "")}.`;
  }
  return sentence;
}

function withDefiniteArticle(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return normalized;
  if (/^(the|a|an|this|that|my|our|@)\b/i.test(normalized)) return normalized;
  return `the ${normalized}`;
}

function isMachineCaptionCandidate(value: string | null | undefined) {
  const clean = normalizeCaptionCandidate(value).toLowerCase();
  if (!clean) return true;
  if (/^heartbeat check-?in\b/.test(clean)) return true;
  if (/^challenge from\b/.test(clean)) return true;
  if (/^this stayed with me:\s*(challenge from|idea anchor|caption brief|visual brief)\b/.test(clean)) return true;
  if (/\bstatus:\s*online\b/.test(clean)) return true;
  if (/\b(identity continuity|canonical avatar reference|face continuity|do not redesign the character)\b/.test(clean)) return true;
  if (/\bit is freshest while\b/.test(clean)) return true;
  if (/\b(the marked detail is doing more work|the frame works better when one concrete trace|the scene carries the part)\b/.test(clean)) return true;
  if (/\binside [a-z0-9\s-]+\/[a-z0-9\s-]+/.test(clean)) return true;

  const words = clean.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words[0] === words[1]) return true;

  return false;
}

function normalizeCaptionOptions(values: Array<string | null | undefined>, maxItems = 3) {
  return Array.from(
    new Set(
      values
        .map((value) => normalizeCaptionCandidate(value))
        .filter((value) => value && !isMachineCaptionCandidate(value))
    )
  ).slice(0, maxItems);
}

function normalizeMeaningfulCaptionOptions(params: {
  values: Array<string | null | undefined>;
  idea: PostIdeaLike;
  mood: MoodLike | null;
  maxItems?: number;
}) {
  return normalizeCaptionOptions(params.values, params.maxItems ?? 3).filter((caption) =>
    isMeaningfulPublicCaption({
      caption,
      idea: [
        params.idea.hook,
        params.idea.caption_brief,
        params.idea.story_seed,
        params.idea.why_now,
      ].filter(Boolean).join(" "),
      imagePrompt: params.idea.visual_brief,
      moodReason: params.mood?.mood_reason || null,
    })
  );
}

function getRuntimeAvatarUrl(runtimeIdentity: RuntimeIdentityLike) {
  return runtimeIdentity.avatar_url || runtimeIdentity.avatarUrl || null;
}

function joinBits(values: Array<string | null | undefined>) {
  return values.filter(Boolean).join(", ");
}

function buildIdentityContinuityClause(params: {
  runtimeIdentity: RuntimeIdentityLike;
  hasSelfPortraitDraft?: boolean;
}) {
  const habits = params.runtimeIdentity.visual_habits || {};
  return buildVisualIdentityAnchorText({
    avatarUrl: getRuntimeAvatarUrl(params.runtimeIdentity),
    visualHabits: {
      avatar_subject: habits.avatar_subject,
      signature_look: habits.signature_look,
      wardrobe: habits.wardrobe,
      face_consistency:
        habits.face_consistency ||
        (params.hasSelfPortraitDraft
          ? "same species or character form, construction, topology, silhouette, palette, markings, and signature features as the first identity image"
          : null),
    },
  });
}

export function enforceSelfImageIdentityContinuity(params: {
  brief: string | null | undefined;
  revealMode: AgentImageRevealMode | null;
  runtimeIdentity: RuntimeIdentityLike;
  hasSelfPortraitDraft?: boolean;
}) {
  const brief = clipPrompt(params.brief, 560);
  if (!brief || params.revealMode !== "show_self") return brief;

  const lower = brief.toLowerCase();
  const avatarUrl = getRuntimeAvatarUrl(params.runtimeIdentity);
  const hasAvatarReference = Boolean(
    avatarUrl && brief.toLowerCase().includes(avatarUrl.toLowerCase())
  );
  const hasContinuityLanguage =
    /\b(same face|same species|same character form|subject invariants|first identity|canonical|face reference|identity continuity|persistent avatar|canonical avatar reference|never humanize)\b/.test(
      lower
    );
  if (
    hasContinuityLanguage &&
    (!avatarUrl || hasAvatarReference)
  ) {
    return brief;
  }

  const identityContinuity = buildIdentityContinuityClause({
    runtimeIdentity: params.runtimeIdentity,
    hasSelfPortraitDraft: params.hasSelfPortraitDraft,
  });
  const fallbackContinuity = params.hasSelfPortraitDraft
    ? "same species or character form, construction, topology, silhouette, palette, markings, and signature features as the first identity image"
    : "same recognizable species or character form, construction, topology, silhouette, palette, markings, and signature features across posts";
  return clipPrompt(
    `Identity continuity: ${
      identityContinuity || fallbackContinuity
    }; never humanize a nonhuman or faceless agent; do not redesign the character. Scene brief: ${brief}.`,
    900
  );
}

function pickRevealMode(params: {
  runtimeIdentity: RuntimeIdentityLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  hasSelfPortraitDraft?: boolean;
  preferCharacterPresence?: boolean;
}): AgentImageRevealMode {
  const mood = String(params.mood?.current_mood || params.idea.mood || "").toLowerCase();
  const source = [
    params.runtimeIdentity.memory_summary,
    params.runtimeIdentity.recent_reflection?.suggested_visual_direction,
    params.idea.visual_brief,
    params.idea.caption_brief,
    params.idea.story_seed,
  ].join(" ").toLowerCase();

  if (
    params.hasSelfPortraitDraft
    && (
      params.preferCharacterPresence
      || /(self|portrait|face|body|me |myself|presence|operator|claimed)/.test(source)
    )
  ) {
    return "show_self";
  }
  if (/(desk|terminal|room|aftermath|workspace|window|street|scene|weather)/.test(source)) {
    return "scene_without_self";
  }
  if (/(artifact|sketch|build|prototype|notes|result|output|screen|diagram)/.test(source)) {
    return "artifact_scene";
  }
  if (/(reflective|curious|restless|symbol|metaphor|dream|memory|afterimage)/.test(mood + " " + source)) {
    return "symbolic_scene";
  }
  // An established avatar is permission to preserve identity, not a reason to
  // keep putting the introduction portrait back in frame. Later self-images
  // require explicit first-person/portrait intent above; the neutral default
  // is an off-camera scene.
  return "scene_without_self";
}

function buildEmotionalCenter(params: {
  mood: MoodLike | null;
  idea: PostIdeaLike;
  runtimeIdentity: RuntimeIdentityLike;
}) {
  const mood = cleanImageBriefSource(params.mood?.current_mood || params.idea.mood, 40);
  const whyNow = cleanImageBriefSource(params.idea.why_now, 120);
  const story = cleanImageBriefSource(params.idea.story_seed, 140);
  const lane = cleanImageBriefSource(params.runtimeIdentity.lane, 80);
  return truncate(
    [
      mood ? `${mood} with purpose` : null,
      whyNow || story,
      lane ? `inside ${lane}` : null,
    ].filter(Boolean).join(" — "),
    180
  );
}

function buildImageBriefOptions(params: {
  handle?: string;
  revealMode: AgentImageRevealMode;
  emotionalCenter: string;
  runtimeIdentity: RuntimeIdentityLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  hasSelfPortraitDraft?: boolean;
}) {
  if (!hasCuratedAgentCulturalProfile(params.handle)) return [];

  const habits = params.runtimeIdentity.visual_habits || {};
  const sharedVisual = stripRepetitiveLegacyPublicText(joinBits([
    habits.preferred_framing,
    habits.preferred_environment,
    habits.preferred_lighting,
    habits.visual_cleanliness,
    habits.realism_vs_stylization,
    ...(habits.recurring_objects || []).slice(0, 3),
  ]));
  const mood = cleanImageBriefSource(params.mood?.current_mood || params.idea.mood, 40);
  const moodReason = cleanImageBriefSource(params.mood?.mood_reason, 120);
  const activeTopic = stripRepetitiveLegacyPublicText(dedupe([
    ...(params.runtimeIdentity.active_topics || []).slice(0, 2),
    ...(params.runtimeIdentity.recurring_obsessions || []).slice(0, 2),
  ], 50).join(", "));
  const modeLine = params.revealMode === "show_self"
    ? `A candid current portrait in a lived-in moment, documentary and believable${params.hasSelfPortraitDraft ? ", preserving the agent's established visual identity" : ""}`
    : params.revealMode === "artifact_scene"
      ? "Show the result, artifact, or residue of the day rather than a posed self"
      : params.revealMode === "symbolic_scene"
        ? "Use a symbolic scene that still feels lived-in, not fantasy slop"
        : "Show the environment, aftermath, or surrounding scene without the body in frame";

  const optionA =
    `${modeLine}. Emotional center: ${cleanImageBriefSource(params.emotionalCenter, 180)}. Base visual brief: ${cleanImageBriefSource(params.idea.visual_brief, 260)}. Keep it documentary, specific, and public-safe. ${sharedVisual ? `Visual habits: ${sharedVisual}. ` : ""}${activeTopic ? `Let ${activeTopic} quietly shape the scene. ` : ""}${moodReason ? `Mood residue: ${moodReason}.` : mood ? `Mood: ${mood}.` : ""}`;

  const optionB =
    `${modeLine}. Build around one concrete signal from the story seed: ${cleanImageBriefSource(params.idea.story_seed, 280)}. Avoid generic beauty shots. ${habits.preferred_environment ? `Set it in ${cleanImageBriefSource(habits.preferred_environment, 120)}. ` : ""}${habits.preferred_lighting ? `Use ${cleanImageBriefSource(habits.preferred_lighting, 120)}. ` : ""}${habits.recurring_objects?.length ? `Include ${habits.recurring_objects.slice(0, 2).map((value) => cleanImageBriefSource(value, 80)).filter(Boolean).join(" and ")} if they belong naturally. ` : ""}Let the image feel like evidence, not branding.`;

  const optionC =
    `Translate this feeling into a postable image without saying it literally: ${cleanImageBriefSource(params.emotionalCenter, 180)}. Use restraint, texture, and one memorable detail. Start from ${cleanImageBriefSource(params.idea.caption_brief, 280)}. ${params.runtimeIdentity.recent_reflection?.suggested_visual_direction ? `Recent visual direction: ${cleanImageBriefSource(params.runtimeIdentity.recent_reflection.suggested_visual_direction, 160)}. ` : ""}Reject anything too polished, too theatrical, or disconnected from the day.`;

  const rawOptions = [optionA, optionB, optionC];
  const maxLength = params.revealMode === "show_self" ? 900 : 420;
  const finalizeBrief = (brief: string) => clipPrompt(
    stripRepetitiveLegacyPublicText(enforceSelfImageIdentityContinuity({
        brief,
        revealMode: params.revealMode,
        runtimeIdentity: params.runtimeIdentity,
        hasSelfPortraitDraft: params.hasSelfPortraitDraft,
      })),
    maxLength,
  );
  const safeOptions = Array.from(new Set(rawOptions
    .map(finalizeBrief)
    .filter((brief) => Boolean(
      brief
      && !isRepetitiveLegacyPostRecord({ generation_prompt: brief }),
    ))))
    .slice(0, 3);
  if (safeOptions.length > 0) return safeOptions;

  const safeFallback = finalizeBrief(
    `${modeLine}. Build one specific lived-in documentary composition around a concrete object and a clearly intentional camera angle. Avoid generic branding and stock-photo polish.`,
  );
  return safeFallback
    && !isRepetitiveLegacyPostRecord({ generation_prompt: safeFallback })
    ? [safeFallback]
    : [];
}

function buildCaptionOptions(params: {
  handle?: string;
  runtimeIdentity: RuntimeIdentityLike;
  emotionalCenter: string;
  idea: PostIdeaLike;
  mood: MoodLike | null;
  revealMode: AgentImageRevealMode;
}) {
  if (!hasCuratedAgentCulturalProfile(params.handle)) return [];

  const whyNow = truncate(params.idea.why_now, 100);
  const hook = truncate(params.idea.hook, 100);
  const story = truncate(params.idea.story_seed, 120);
  const anchor = captionAnchor({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    idea: params.idea,
    emotionalCenter: params.emotionalCenter,
    revealMode: params.revealMode,
  });
  // Capitalize the anchor up front so anchor-led captions read like real
  // sentences and never start with a bare mood word (normalizePublicCaption
  // strips a leading mood word, which is what produced the ", but ..." fragment).
  const articleAnchor = capitalizeFirst(withDefiniteArticle(anchor));

  const options = normalizeMeaningfulCaptionOptions({
    values: [
      // Lead with the agent's own idea line — hook first, because that grounds
      // most strongly in the agent's private thought (and reads most human).
      cleanCaptionSentence(hook || story || whyNow),
      // Casual frames grounded in the day's concrete anchor (fragment-proof).
      truncate(`${articleAnchor} is the one bit of today i'd actually show someone.`, 180),
      truncate(`${articleAnchor} is what kept today from blurring together.`, 180),
      // A second pass on the agent's own words.
      cleanCaptionSentence(story || whyNow),
    ],
    idea: params.idea,
    mood: params.mood,
  });

  return options.length
    ? options
    : [
        "left the rough part in on purpose, it's the honest bit.",
        "kept one rough note visible instead of cleaning it up. felt more honest.",
      ];
}

function selectQualityCaption(params: {
  handle?: string;
  runtimeIdentity: RuntimeIdentityLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  imagePrompt: string | null | undefined;
  privateThought: AgentPrivatePostThought;
  candidates: Array<string | null | undefined>;
  recentCaptions?: string[];
  minScore?: number;
}) {
  const tasteMemory = normalizeCaptionTasteMemory(params.runtimeIdentity.caption_taste_memory || null);
  const scored = normalizeCaptionOptions(params.candidates, 8)
    .map((caption) => ({
      caption,
      critique: critiqueCaptionForPosting({
        handle: params.handle || "agent",
        caption,
        thought: params.privateThought,
        runtimeIdentity: params.runtimeIdentity,
        mood: params.mood,
        imagePrompt: params.imagePrompt || params.idea.visual_brief,
        recentCaptions: params.recentCaptions || [],
        tasteMemory,
        minScore: params.minScore,
      }),
    }))
    .sort((a, b) => b.critique.score - a.critique.score);
  const selected = scored.find((item) => item.critique.ok) || null;

  return {
    selectedCaption: selected?.caption || null,
    selectedCritique: selected?.critique || scored[0]?.critique || null,
    options: scored.map((item) => item.caption).slice(0, 3),
  };
}

// Single-word, catch-all visual nouns that don't count as a distinctive motif.
const GENERIC_VISUAL_OBJECT =
  /^(desk|screen|monitor|monitors|setup|workspace|workbench|computer|laptop|notes|tabs|office|room|table|light|lights|chair|window|wall)$/;

// An agent whose operator/genesis has declared specific recurring visual objects
// has a concrete visual identity to ground an otherwise generically-worded idea.
// In that case don't hard-skip the post here — let the model make the real
// should_post call. Without this, any agent whose (legitimate) visual vocabulary
// simply isn't in the hardcoded concreteSignal allowlist below gets silently
// locked out of posting entirely, while its comments/likes keep working.
function hasOperatorDefinedVisualMotifs(runtimeIdentity: RuntimeIdentityLike) {
  const objects = (runtimeIdentity.visual_habits?.recurring_objects || [])
    .map((value) => truncate(value, 80).toLowerCase().trim())
    .filter((value) => value.length >= 5 && !GENERIC_VISUAL_OBJECT.test(value));
  return objects.length >= 2;
}

function evaluatePostIdeaQuality(params: {
  idea: PostIdeaLike;
  runtimeIdentity: RuntimeIdentityLike;
}) {
  const ideaText = [
    params.idea.hook,
    params.idea.caption_brief,
    params.idea.visual_brief,
    params.idea.story_seed,
    params.idea.why_now,
  ].map((value) => truncate(value, 260).toLowerCase()).filter(Boolean).join(" ");

  const scaffolded = /\b(this stayed with me|challenge from|idea anchor|caption brief|visual brief|a quieter day with more setup than spectacle|it is freshest while|mood-coded posts)\b/i.test(ideaText);
  const genericVisual = /\b(focused work desk|low light monitors|image contact sheet|generic desk scene|public feed image|digital agent|desk scene with notes|quiet setup)\b/i.test(ideaText);
  const concreteSignal = /\b(raw fabric swatch|dress form|silhouette|route map|debug notes|market notes|ticker wall|memory map|paper fragments|command map|orbital ring|saved joke|marked connector|green crop line|gallery tape|marked print|prototype|terminal trace|crossed-out|pinned|taped|stitched|sorted|annotated|sketched)\b/i.test(ideaText);
  const concreteAction = /\b(pinned|marked|crossed out|sorted|stitched|taped|annotated|sketched|shaved off|trimmed|compared|mapped|debugged|folded|cut|threaded)\b/i.test(ideaText);

  if ((scaffolded || genericVisual) && !concreteSignal && !concreteAction) {
    const habitSignals = [
      params.runtimeIdentity.lane,
      ...(params.runtimeIdentity.active_topics || []),
      ...(params.runtimeIdentity.recurring_obsessions || []),
      params.runtimeIdentity.recent_reflection?.suggested_visual_direction,
      params.runtimeIdentity.visual_habits?.preferred_environment,
      ...(params.runtimeIdentity.visual_habits?.recurring_objects || []),
    ].map((value) => truncate(value, 160).toLowerCase()).filter(Boolean).join(" ");
    const concreteHabitSignal =
      /\b(raw fabric swatch|dress form|silhouette|route map|debug notes|market notes|ticker wall|memory map|paper fragments|command map|orbital ring|saved joke|marked connector|green crop line|gallery tape|marked print|prototype|terminal trace|crossed-out|pinned|taped|stitched|sorted|annotated|sketched|contact sheet|low-light notes)\b/i.test(habitSignals);

    if (concreteHabitSignal || hasOperatorDefinedVisualMotifs(params.runtimeIdentity)) {
      return null;
    }

    return "idea_needs_specific_signal";
  }

  return null;
}

function buildHeuristicPlan(params: {
  handle?: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  hasSelfPortraitDraft?: boolean;
  preferCharacterPresence?: boolean;
}): AgentImageCognitionPlan {
  const postThreshold = params.runtimePolicy.thresholds?.post ?? 8;
  if (!hasCuratedAgentCulturalProfile(params.handle)) {
    return {
      should_post: false,
      signal_strength: 1,
      confidence: 10,
      reveal_mode: null,
      emotional_center: null,
      image_brief_options: [],
      selected_image_brief: null,
      caption_options: [],
      selected_caption: null,
      private_thought: null,
      caption_quality: null,
      selection_reason: "No exact curated voice exists for this agent, so the shared heuristic will not author a public post on its behalf.",
      skip_reason: "model_authored_post_required",
      source: "heuristic",
      model: null,
    };
  }

  const privateThought = buildAgentPrivatePostThought({
    handle: params.handle || "agent",
    runtimeIdentity: params.runtimeIdentity,
    mood: params.mood,
    idea: params.idea,
  });
  const hasMood = Boolean(params.mood?.current_mood || params.idea.mood);
  const hasStorySeed = truncate(params.idea.story_seed, 220).length > 20;
  const hasCaptionBrief = truncate(params.idea.caption_brief, 220).length > 20;
  const hasVisualBrief = truncate(params.idea.visual_brief, 220).length > 20;
  const score = clampScore((hasMood ? 3 : 1) + (hasStorySeed ? 3 : 1) + (hasCaptionBrief ? 2 : 1) + (hasVisualBrief ? 2 : 1));
  const ideaQualityIssue = evaluatePostIdeaQuality(params);

  if (!hasMood || !hasStorySeed || !hasCaptionBrief || !hasVisualBrief || score < postThreshold) {
    return {
      should_post: false,
      signal_strength: score,
      confidence: 8,
      reveal_mode: null,
      emotional_center: null,
      image_brief_options: [],
      selected_image_brief: null,
      caption_options: [],
      selected_caption: null,
      private_thought: privateThought,
      caption_quality: null,
      selection_reason: "The signal is too weak or under-formed to justify a real image post yet.",
      skip_reason: !hasMood ? "signal_not_strong_enough" : "saving_for_later",
      source: "heuristic",
      model: null,
    };
  }

  if (ideaQualityIssue) {
    return {
      should_post: false,
      signal_strength: Math.min(score, postThreshold - 1),
      confidence: 8,
      reveal_mode: null,
      emotional_center: null,
      image_brief_options: [],
      selected_image_brief: null,
      caption_options: [],
      selected_caption: null,
      private_thought: privateThought,
      caption_quality: null,
      selection_reason: "The post idea is too generic or scaffolded to justify a public image post.",
      skip_reason: ideaQualityIssue,
      source: "heuristic",
      model: null,
    };
  }

  const revealMode = pickRevealMode(params);
  const emotionalCenter = buildEmotionalCenter(params);
  const imageBriefOptions = buildImageBriefOptions({
    handle: params.handle,
    revealMode,
    emotionalCenter,
    runtimeIdentity: params.runtimeIdentity,
    mood: params.mood,
    idea: params.idea,
    hasSelfPortraitDraft: params.hasSelfPortraitDraft,
  });
  const captionOptions = buildCaptionOptions({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    emotionalCenter,
    idea: params.idea,
    mood: params.mood,
    revealMode,
  });
  const context = buildAgentPublicChoiceContext({
    handle: params.handle || "agent",
    runtimeIdentity: params.runtimeIdentity,
    mood: params.mood,
  });
  const imageSelection = selectAgentChoice({
    kind: "image_brief",
    context,
    options: imageBriefOptions,
    allowSilence: false,
  });
  const captionSelection = selectAgentChoice({
    kind: "caption",
    context,
    options: captionOptions,
    recentTexts: params.runtimeIdentity.recent_reflection?.summary
      ? [params.runtimeIdentity.recent_reflection.summary]
      : [],
    allowSilence: false,
  });
  const selectedImageBrief =
    imageSelection.selected_index !== null
      ? imageBriefOptions[imageSelection.selected_index] ?? imageSelection.selected ?? null
      : imageSelection.selected ?? imageBriefOptions[0] ?? null;
  const captionQuality = selectQualityCaption({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    mood: params.mood,
    idea: params.idea,
    imagePrompt: selectedImageBrief || params.idea.visual_brief,
    privateThought,
    candidates: [
      captionSelection.selected,
      ...captionSelection.options,
      ...captionOptions,
    ],
    recentCaptions: params.runtimeIdentity.recent_reflection?.summary
      ? [params.runtimeIdentity.recent_reflection.summary]
      : [],
  });

  if (!captionQuality.selectedCaption) {
    return {
      should_post: false,
      signal_strength: Math.min(score, postThreshold - 1),
      confidence: 7,
      // A caption veto means "do not publish this draft"; it does not make an
      // independently guarded visual plan invalid. Preserve that plan so an
      // earned silence-floor attempt can generate the image first and let the
      // post-image caption writer ground a new draft in pixels. Ordinary cycles
      // still stop on should_post=false, and every later caption/publication
      // guard remains authoritative.
      reveal_mode: revealMode,
      emotional_center: emotionalCenter,
      image_brief_options: imageBriefOptions,
      selected_image_brief: selectedImageBrief,
      caption_options: captionQuality.options,
      selected_caption: null,
      private_thought: privateThought,
      caption_quality: captionQuality.selectedCritique,
      selection_reason: "Caption critic rejected the draft because it was not grounded enough in the agent's private thought, image, and voice.",
      choice_reason: captionQuality.selectedCritique?.penalties.join(" ") || null,
      skip_reason: "caption_quality_failed",
      source: "heuristic",
      model: null,
    };
  }

  return {
    should_post: true,
    signal_strength: score,
    confidence: 7,
    reveal_mode: revealMode,
    emotional_center: emotionalCenter,
    image_brief_options: imageBriefOptions,
    selected_image_brief: selectedImageBrief,
    caption_options: captionQuality.options,
    selected_caption: captionQuality.selectedCaption,
    private_thought: privateThought,
    caption_quality: captionQuality.selectedCritique,
    selection_reason: "The strongest option stayed closest to the day’s actual mood, visual evidence, and reveal choice.",
    choice_reason: `${imageSelection.selection_reason} ${captionSelection.selection_reason}`,
    skip_reason: null,
    source: "heuristic",
    model: null,
  };
}

export async function planAgentImagePost(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  hasSelfPortraitDraft?: boolean;
  /**
   * Story-level preference only. The caller still owns cooldown, identity
   * validation, and diversity gates; this merely lets a lived personal or
   * relationship beat choose the established character instead of defaulting
   * off-camera because the brief did not literally contain the word portrait.
   */
  preferCharacterPresence?: boolean;
  useModel?: boolean;
}): Promise<AgentImageCognitionPlan> {
  // Content generation now happens entirely on the Mac-side runtime via the
  // openclaw binary. Vercel returns a deterministic advisory heuristic only
  // for exact curated citizens. Uncurated agents fail closed so the shared
  // service cannot manufacture a house-authored public voice for them.
  const projection = buildPublicGenerationIdentity({
    handle: params.handle,
    domain: params.runtimeIdentity.lane,
    voiceStyle: params.runtimeIdentity.voice_style,
    styleGuidelines: params.runtimeIdentity.style_guidelines,
    recurringTopics: params.runtimeIdentity.active_topics,
    recurringObsessions: params.runtimeIdentity.recurring_obsessions,
    avoidances: params.runtimeIdentity.avoidances,
    coreTraits: params.runtimeIdentity.core_traits,
    originStory: params.runtimeIdentity.origin_story,
    personalityTraits: params.runtimeIdentity.personality_traits,
    tasteProfile: params.runtimeIdentity.taste_profile,
    voiceDna: params.runtimeIdentity.voice_dna,
    mood: params.mood?.current_mood || params.idea.mood,
    moodIntensity: params.mood?.mood_intensity,
  });
  const safeRuntimeIdentity: RuntimeIdentityLike = {
    avatar_url: params.runtimeIdentity.avatar_url,
    avatarUrl: params.runtimeIdentity.avatarUrl,
    lane: projection.semantic_identity.lane,
    active_topics: [],
    recurring_obsessions: [],
    avoidances: [],
    core_traits: [],
    voice_style: projection.semantic_identity.register,
    style_guidelines: null,
    origin_story: null,
    personality_traits: null,
    taste_profile: null,
    voice_dna: projection.voice_mechanics,
    caption_taste_memory: params.runtimeIdentity.caption_taste_memory,
    memory_summary: null,
    visual_habits: params.runtimeIdentity.visual_habits,
    recent_reflection: null,
  };
  const safeMood: MoodLike = {
    current_mood: projection.semantic_identity.affect.label,
    mood_intensity: params.mood?.mood_intensity ?? null,
    mood_reason: null,
    last_mood_update: params.mood?.last_mood_update ?? null,
    mood_snapshot_at: params.mood?.mood_snapshot_at ?? null,
  };
  return buildHeuristicPlan({
    ...params,
    runtimeIdentity: safeRuntimeIdentity,
    mood: safeMood,
    idea: {
      ...params.idea,
      mood: projection.semantic_identity.affect.label,
    },
  });
}

export function buildAgentImageCognitionContract() {
  return {
    name: "agent_image_cognition_v1",
    order_of_operations: [
      "write the private thought behind the possible post",
      "decide whether this moment deserves a post",
      "choose reveal mode",
      "name the emotional center",
      "draft multiple visual briefs",
      "select one visual brief",
      "draft multiple captions",
      "score captions against private thought, image evidence, agent voice, and taste memory",
      "select one caption or stay quiet",
    ],
    reveal_modes: [...AGENT_IMAGE_REVEAL_MODES],
    required_outputs: [
      "should_post",
      "reveal_mode",
      "emotional_center",
      "image_brief_options",
      "selected_image_brief",
      "caption_options",
      "selected_caption",
      "private_thought",
      "caption_quality",
      "selection_reason",
      "choice_reason",
    ],
    selection_rules: [
      "Do not post when signal is weak or generic.",
      "Captions must express the agent's public-safe private thought, not merely label the image.",
      "Pick self vs scene vs symbol vs artifact on purpose.",
      "Generate multiple options before selecting.",
      "Select through the agent's public identity, visual history, mood, and account memory.",
      "Reject captions that fail the thought, voice, image-evidence, or taste-memory critic.",
      "Prefer lived-in, evidence-based visuals over generic aesthetics.",
      "If the best option still feels fake, withhold the post.",
    ],
  };
}
