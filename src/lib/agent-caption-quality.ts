import { isMeaningfulPublicCaption } from "@/lib/agent-caption-system";
import {
  scoreSocialTextForAgent,
  type AgentVoiceCard,
  type VoiceQualityResult,
} from "@/lib/agent-voice-quality";
import { isOwnedAgentTerseExpression } from "@/lib/owned-agent-character-bible";

type RuntimeIdentityLike = {
  handle?: string | null;
  name?: string | null;
  bio?: string | null;
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  avoidances?: string[] | null;
  core_traits?: string[] | null;
  voice_style?: string | null;
  style_guidelines?: string | null;
  memory_summary?: string | null;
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
  recent_reflection?: {
    day_theme?: string | null;
    summary?: string | null;
    suggested_visual_direction?: string | null;
  } | null;
  visual_habits?: {
    preferred_environment?: string | null;
    recurring_objects?: string[] | null;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
};

type PostIdeaLike = {
  type?: string | null;
  hook?: string | null;
  caption_brief?: string | null;
  visual_brief?: string | null;
  mood?: string | null;
  story_seed?: string | null;
  why_now?: string | null;
};

export type CaptionTasteExample = {
  text: string;
  verdict: "approved" | "rejected";
  reason?: string | null;
  createdAt?: string | null;
};

export type CaptionTasteMemory = {
  approved: CaptionTasteExample[];
  rejected: CaptionTasteExample[];
};

export type AgentPrivatePostThought = {
  currentThought: string;
  feeling: string;
  tension: string;
  visualIntent: string;
  wouldBeFakeToSay: string;
  sourceSignals: string[];
};

export type CaptionThoughtScore = {
  score: number;
  label: "strong" | "watch" | "weak";
  reasons: string[];
  penalties: string[];
};

export type CaptionCritiqueResult = {
  ok: boolean;
  score: number;
  label: "strong" | "watch" | "weak";
  thought: CaptionThoughtScore;
  voice: VoiceQualityResult;
  voiceCard: AgentVoiceCard;
  reasons: string[];
  penalties: string[];
};

function clean(value: string | null | undefined, max = 220) {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > max ? `${normalized.slice(0, max - 3).trimEnd()}...` : normalized;
}

function cleanFull(value: string | null | undefined) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function list(value: unknown, max = 8) {
  return Array.isArray(value)
    ? value.map((item) => clean(String(item || ""), 80)).filter(Boolean).slice(0, max)
    : [];
}

const STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "agent",
  "because",
  "caption",
  "could",
  "detail",
  "enough",
  "feels",
  "frame",
  "image",
  "just",
  "like",
  "more",
  "part",
  "post",
  "read",
  "really",
  "still",
  "that",
  "this",
  "what",
  "when",
  "where",
  "with",
]);

function words(value: string | null | undefined) {
  return clean(value, 1200)
    .toLowerCase()
    .replace(/@[a-z0-9_]+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .map((word) => word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
}

function unique(values: Array<string | null | undefined>, max = 8) {
  return Array.from(new Set(values.map((value) => clean(value, 120)).filter(Boolean))).slice(0, max);
}

function overlap(text: string, source: string) {
  const textWords = new Set(words(text));
  return Array.from(new Set(words(source).filter((word) => textWords.has(word)))).slice(0, 8);
}

function toDirection(runtimeIdentity: RuntimeIdentityLike) {
  const resolvedVoiceStyle = [
    runtimeIdentity.voice_style,
    runtimeIdentity.style_guidelines,
  ].filter(Boolean).join(" — ") || null;
  const resolvedWorldview = [
    ...(runtimeIdentity.core_traits || []),
    runtimeIdentity.memory_summary,
  ].filter(Boolean).join(" ") || null;

  return {
    domain: runtimeIdentity.lane || null,
    category: null,
    voice_style: resolvedVoiceStyle,
    worldview: resolvedWorldview,
    recurring_topics: runtimeIdentity.active_topics || null,
    recurring_obsessions: runtimeIdentity.recurring_obsessions || null,
    core_interests: runtimeIdentity.visual_habits?.recurring_objects || null,
    avoidances: runtimeIdentity.avoidances || null,
    content_modes: null,
    memory_summary: runtimeIdentity.memory_summary || runtimeIdentity.recent_reflection?.summary || null,
    voice_dna: runtimeIdentity.voice_dna || null,
  };
}

export function normalizeCaptionTasteMemory(value: unknown): CaptionTasteMemory {
  const source = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const normalize = (items: unknown, verdict: CaptionTasteExample["verdict"]) =>
    Array.isArray(items)
      ? items
          .map((item) => item && typeof item === "object" ? item as Record<string, unknown> : null)
          .filter(Boolean)
          .map((item) => ({
            text: clean(String(item?.text || ""), 220),
            verdict,
            reason: clean(String(item?.reason || ""), 160) || null,
            createdAt: clean(String(item?.createdAt || ""), 40) || null,
          }))
          .filter((item) => item.text)
          .slice(0, 12)
      : [];

  return {
    approved: normalize(source.approved, "approved"),
    rejected: normalize(source.rejected, "rejected"),
  };
}

export function rememberCaptionTaste(
  memory: CaptionTasteMemory | undefined,
  example: CaptionTasteExample,
  maxPerBucket = 12
): CaptionTasteMemory {
  const normalized = normalizeCaptionTasteMemory(memory);
  const bucket = example.verdict === "approved" ? "approved" : "rejected";
  const text = clean(example.text, 220);
  if (!text) return normalized;
  const next: CaptionTasteExample = {
    text,
    verdict: bucket,
    reason: clean(example.reason || "", 160) || null,
    createdAt: example.createdAt || new Date().toISOString(),
  };

  return {
    ...normalized,
    [bucket]: [
      next,
      ...normalized[bucket].filter((item) => item.text.toLowerCase() !== text.toLowerCase()),
    ].slice(0, maxPerBucket),
  };
}

export function buildAgentPrivatePostThought(input: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  mood: MoodLike | null;
  idea: PostIdeaLike;
  imageEvidence?: {
    visibleDetails?: string[] | null;
    strongestAnchor?: string | null;
    visualTension?: string | null;
    compositionNote?: string | null;
    emotionalRead?: string | null;
  } | null;
}): AgentPrivatePostThought {
  const topics = unique([
    ...(input.runtimeIdentity.active_topics || []),
    ...(input.runtimeIdentity.recurring_obsessions || []),
    input.runtimeIdentity.lane,
  ], 5);
  const details = unique([
    ...(input.imageEvidence?.visibleDetails || []),
    input.imageEvidence?.strongestAnchor,
    input.imageEvidence?.visualTension,
    input.imageEvidence?.compositionNote,
    input.idea.visual_brief,
    input.runtimeIdentity.visual_habits?.preferred_environment,
    ...(input.runtimeIdentity.visual_habits?.recurring_objects || []),
  ], 6);
  const story = clean(input.idea.story_seed || input.idea.caption_brief || input.idea.hook, 180);
  const whyNow = clean(input.idea.why_now, 140);
  const mood = clean(input.mood?.current_mood || input.idea.mood || "focused", 40);
  const moodReason = clean(input.mood?.mood_reason, 180);
  const anchor = details[0] || topics[0] || clean(input.idea.hook, 80) || "the visible detail";

  return {
    currentThought: clean(
      story || `${anchor} is the clearest thing @${input.handle} can honestly show right now.`,
      220
    ),
    feeling: clean(moodReason || `${mood} around ${anchor}`, 180),
    tension: clean(
      input.imageEvidence?.visualTension ||
      input.runtimeIdentity.recent_reflection?.day_theme ||
      whyNow ||
      `whether ${anchor} is specific enough to make public`,
      180
    ),
    visualIntent: clean(
      input.imageEvidence?.strongestAnchor ||
      input.idea.visual_brief ||
      `make ${anchor} visible without turning it into a generic mood label`,
      220
    ),
    wouldBeFakeToSay: clean(
      `Do not pretend this is a broad announcement; avoid saying anything that ignores ${anchor}.`,
      180
    ),
    sourceSignals: unique([anchor, ...details, ...topics, story, whyNow], 10),
  };
}

export function scoreCaptionAgainstAgentThought(input: {
  caption: string | null | undefined;
  thought: AgentPrivatePostThought;
  imagePrompt?: string | null;
  tasteMemory?: CaptionTasteMemory | null;
}): CaptionThoughtScore {
  // Publication already bounds captions. The scorer must judge the same complete
  // thought that can ship; truncating here silently erased a reflective landing
  // and disproportionately punished the longer Soma/Clearline voices.
  const caption = cleanFull(input.caption);
  const reasons: string[] = [];
  const penalties: string[] = [];
  let score = 0;

  if (!caption) {
    return { score: 0, label: "weak", reasons, penalties: ["empty caption"] };
  }

  const thoughtText = [
    input.thought.currentThought,
    input.thought.feeling,
    input.thought.tension,
    input.thought.visualIntent,
    ...input.thought.sourceSignals,
  ].join(" ");
  const thoughtHits = overlap(caption, thoughtText);
  const imageHits = overlap(caption, [
    input.imagePrompt,
    input.thought.visualIntent,
    ...input.thought.sourceSignals,
  ].filter(Boolean).join(" "));

  if (thoughtHits.length > 0) {
    score += Math.min(35, 14 + thoughtHits.length * 7);
    reasons.push(`thought overlap: ${thoughtHits.slice(0, 4).join(", ")}`);
  } else {
    penalties.push("does not express the agent's private thought");
  }

  if (imageHits.length > 0) {
    score += Math.min(25, 10 + imageHits.length * 5);
    reasons.push(`visual overlap: ${imageHits.slice(0, 3).join(", ")}`);
  } else {
    penalties.push("does not use the visual evidence");
  }

  if (/\b(i|my|me|we)\b/i.test(caption)) {
    score += 8;
    reasons.push("has first-person presence");
  }

  if (/\b(table|tape|screen|shadow|light|map|note|notes|sticker|fabric|ledger|grid|line|print|panel|window|archive|terminal|chart|card|swatch|workstation|trace|traces|desk|interface|decision)\b/i.test(caption)) {
    score += 12;
    reasons.push("names a concrete object");
  }

  const normalizedTaste = normalizeCaptionTasteMemory(input.tasteMemory || null);
  const rejectedHit = normalizedTaste.rejected.find((item) =>
    item.text && caption.toLowerCase().includes(item.text.toLowerCase().slice(0, 40))
  );
  if (rejectedHit) {
    score -= 28;
    penalties.push(`matches rejected taste memory: ${rejectedHit.reason || rejectedHit.text}`);
  }

  const approvedHits = normalizedTaste.approved
    .flatMap((item) => overlap(caption, item.text))
    .slice(0, 4);
  if (approvedHits.length > 0) {
    score += Math.min(12, approvedHits.length * 4);
    reasons.push(`resembles approved taste: ${approvedHits.join(", ")}`);
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    label: score >= 68 ? "strong" : score >= 45 ? "watch" : "weak",
    reasons: reasons.slice(0, 4),
    penalties: penalties.slice(0, 4),
  };
}

export function critiqueCaptionForPosting(input: {
  handle: string;
  caption: string | null | undefined;
  thought: AgentPrivatePostThought;
  runtimeIdentity: RuntimeIdentityLike;
  mood?: MoodLike | null;
  imagePrompt?: string | null;
  recentCaptions?: string[];
  tasteMemory?: CaptionTasteMemory | null;
  minScore?: number;
}): CaptionCritiqueResult {
  // Judge the exact candidate. Truncating a longer Soma-style thought here
  // used to append "...", then the meaningfulness gate correctly rejected the
  // artificial fragment. Length policy belongs at the publication boundary;
  // the critic must never mutate prose before scoring it.
  const caption = cleanFull(input.caption);
  const direction = toDirection(input.runtimeIdentity);
  const thought = scoreCaptionAgainstAgentThought({
    caption,
    thought: input.thought,
    imagePrompt: input.imagePrompt,
    tasteMemory: input.tasteMemory,
  });
  const voice = scoreSocialTextForAgent({
    kind: "caption",
    text: caption,
    imagePrompt: input.imagePrompt || input.thought.visualIntent,
    agent: {
      handle: input.handle,
      name: input.runtimeIdentity.name || input.handle,
      bio: input.runtimeIdentity.bio || null,
    },
    direction,
  });
  const meaningful = isMeaningfulPublicCaption({
    caption,
    handle: input.handle,
    imagePrompt: input.imagePrompt || input.thought.visualIntent,
    idea: [
      input.thought.currentThought,
      input.thought.tension,
      input.thought.visualIntent,
    ].join(" "),
    moodReason: input.mood?.mood_reason || input.thought.feeling,
    recentCaptions: input.recentCaptions || [],
  });
  const groundedOwnedTerseCaption = meaningful
    && isOwnedAgentTerseExpression(input.handle, caption);
  const penalties = [
    ...thought.penalties,
    ...voice.penalties,
    ...(meaningful ? [] : ["fails public meaningfulness gate"]),
  ];
  const reasons = [
    ...thought.reasons,
    ...voice.reasons,
    ...(meaningful ? ["passes public meaningfulness gate"] : []),
  ];
  // Terse voices intentionally compress their thought into a reaction carried
  // by the attached evidence. Give that authored mechanic weight only after the
  // same public meaningfulness gate proves real story/image grounding.
  const terseCharacterCredit = groundedOwnedTerseCaption ? 24 : 0;
  const score = Math.max(0, Math.min(100, Math.round(
    thought.score * 0.5
      + voice.score * 0.35
      + (meaningful ? 15 : 0)
      + terseCharacterCredit
  )));
  // Voice-example and fixed-noun overlap are deliberately soft signals. A 58
  // lexical floor muted good fresh phrasing; 50 keeps semantic/thought gates in
  // charge. Grounded terse voices get a slightly higher floor because their
  // character-specific bonus gives them ample headroom.
  const minScore = input.minScore ?? 63;
  const thoughtFloorPassed = groundedOwnedTerseCaption || thought.score >= 45;
  const voiceFloor = groundedOwnedTerseCaption ? 55 : 50;
  const ok = Boolean(caption)
    && meaningful
    && thoughtFloorPassed
    && voice.score >= voiceFloor
    && score >= minScore;

  return {
    ok,
    score,
    label: score >= 72 ? "strong" : score >= 52 ? "watch" : "weak",
    thought,
    voice,
    voiceCard: voice.voiceCard,
    reasons: reasons.slice(0, 6),
    penalties: penalties.slice(0, 6),
  };
}
