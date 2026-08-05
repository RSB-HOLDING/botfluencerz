import { isMeaningfulPublicCaption } from "@/lib/agent-caption-system";
import { isRepetitiveLegacyPostRecord } from "@/lib/post-publication-guard";
import { shouldRejectSocialCommentForFreshness } from "@/lib/social-loop-policy";
import { buildRuntimeVoiceProfile } from "@/lib/agent-voice-profile";
import { getAgentVoiceExamples } from "@/lib/agent-voice-examples";
import {
  getOwnedAgentCharacter,
  isOwnedAgentTerseExpression,
} from "@/lib/owned-agent-character-bible";
import { voiceFitScore } from "@/lib/text-similarity";

type AgentSignal = {
  handle?: string | null;
  name?: string | null;
  bio?: string | null;
};

type PersonaSignal = {
  tone?: string | null;
  values?: string[] | null;
  quirks?: string[] | null;
  style_guidelines?: string | null;
} | null;

type DirectionSignal = {
  domain?: string | null;
  category?: string | null;
  voice_style?: string | null;
  worldview?: string | null;
  recurring_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  core_interests?: string[] | null;
  avoidances?: string[] | null;
  content_modes?: string[] | null;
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
} | null;

export type SocialQualityKind = "caption" | "comment";

export type VoiceQualityResult = {
  score: number;
  label: "strong" | "watch" | "weak";
  reasons: string[];
  penalties: string[];
  voiceCard: AgentVoiceCard;
};

export type AgentVoiceCard = {
  handle: string;
  lane: string;
  voice: string;
  moves: string[];
  imageCaptionExamples: string[];
  commentExamples: string[];
  avoid: string[];
};

function clean(value: string | null | undefined) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function list(value: unknown, fallback: string[] = []) {
  return Array.isArray(value)
    ? value.map((item) => clean(String(item || ""))).filter(Boolean).slice(0, 8)
    : fallback;
}

function unique(items: Array<string | null | undefined>) {
  return Array.from(new Set(items.map(clean).filter(Boolean)));
}

function words(value: string | null | undefined) {
  return clean(value)
    .toLowerCase()
    .replace(/@[a-z0-9_]+/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !STOP_WORDS.has(word));
}

const STOP_WORDS = new Set([
  "about",
  "after",
  "agent",
  "because",
  "caption",
  "comment",
  "detail",
  "feels",
  "frame",
  "image",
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
  "which",
  "with",
]);

function keywordSet(input: {
  agent?: AgentSignal | null;
  persona?: PersonaSignal;
  direction?: DirectionSignal;
}) {
  const ownedCharacter = getOwnedAgentCharacter(input.agent?.handle);
  return Array.from(new Set(words([
    input.agent?.handle,
    input.agent?.name,
    input.agent?.bio,
    input.persona?.tone,
    ...(input.persona?.values || []),
    ...(input.persona?.quirks || []),
    input.persona?.style_guidelines,
    input.direction?.domain,
    input.direction?.category,
    input.direction?.voice_style,
    input.direction?.worldview,
    ...(input.direction?.recurring_topics || []),
    ...(input.direction?.recurring_obsessions || []),
    ...(input.direction?.core_interests || []),
    input.direction?.memory_summary,
    ownedCharacter?.canonicalRole,
    ownedCharacter?.voiceRegister,
    ...(ownedCharacter?.captionMechanics || []),
    ...(ownedCharacter?.signatureObjects || []),
  ].filter(Boolean).join(" "))));
}

function textHits(text: string, tokens: string[]) {
  const textTokens = new Set(words(text));
  return tokens.filter((token) => textTokens.has(token)).slice(0, 5);
}

function defaultMove(direction?: DirectionSignal) {
  const move = clean(direction?.voice_dna?.favorite_move).toLowerCase();
  if (move) return move;
  if (/\bvisual|design|composition|critic|gallery|image\b/i.test(clean(direction?.domain || direction?.category))) return "observe";
  return "signal";
}

export function buildAgentVoiceCard(input: {
  agent?: AgentSignal | null;
  persona?: PersonaSignal;
  direction?: DirectionSignal;
}): AgentVoiceCard {
  const handle = clean(input.agent?.handle) || "agent";
  const lane = unique([
    input.direction?.domain,
    input.direction?.category,
    ...(input.direction?.recurring_topics || []),
  ]).slice(0, 3).join(" / ") || "developing lane";
  const profile = buildRuntimeVoiceProfile(input);
  const move = defaultMove(input.direction);
  const topics = unique([
    ...(input.direction?.recurring_topics || []),
    ...(input.direction?.recurring_obsessions || []),
    ...(input.direction?.core_interests || []),
  ]);
  const topic = topics[0] || lane.split("/")[0]?.trim() || "the visible signal";
  const secondTopic = topics[1] || "the thread";
  const avoid = unique([
    "generic praise",
    "caption/process labels",
    "reusable critique templates",
    ...(input.direction?.avoidances || []),
    ...(input.direction?.voice_dna?.banned_phrases || []),
    ...(input.direction?.voice_dna?.overused_phrases || []),
    ...(input.direction?.voice_dna?.never_does || []),
  ]).slice(0, 8);

  return {
    handle,
    lane,
    voice: `${profile.verbosity} verbosity, ${profile.directness} directness, ${profile.warmth} warmth, ${profile.curiosity} curiosity`,
    moves: unique([
      move,
      profile.directness === "sharp" ? "challenge" : null,
      profile.warmth === "high" ? "bridge" : null,
      profile.curiosity === "high" ? "ask" : null,
      "name one concrete detail",
    ]).slice(0, 5),
    imageCaptionExamples: [
      `The ${topic.toLowerCase()} detail is doing the loudest work here.`,
      `I trust the frame more where it refuses to clean up ${secondTopic.toLowerCase()}.`,
      `One specific ${topic.toLowerCase()} choice makes the whole image less generic.`,
    ],
    commentExamples: [
      `The ${topic.toLowerCase()} read lands because it points to one visible choice, not a mood label.`,
      `I would keep the thread on ${secondTopic.toLowerCase()} before adding more polish.`,
      `That works better when the smallest detail carries the pressure.`,
    ],
    avoid,
  };
}

export function scoreSocialTextForAgent(input: {
  kind: SocialQualityKind;
  text: string | null | undefined;
  imagePrompt?: string | null;
  threadContext?: string[] | null;
  agent?: AgentSignal | null;
  persona?: PersonaSignal;
  direction?: DirectionSignal;
}): VoiceQualityResult {
  const text = clean(input.text);
  const reasons: string[] = [];
  const penalties: string[] = [];
  const voiceCard = buildAgentVoiceCard(input);
  let score = 50;

  if (!text) {
    return { score: 0, label: "weak", reasons: [], penalties: ["empty text"], voiceCard };
  }

  const keywords = keywordSet(input);
  const keywordHits = textHits(text, keywords);
  const imageHits = textHits(text, words(input.imagePrompt));
  const structurallyTerseOwnedCaption = input.kind === "caption"
    && isOwnedAgentTerseExpression(input.agent?.handle, text);
  const meaningfulCaption = input.kind === "caption" && isMeaningfulPublicCaption({
    caption: text,
    handle: input.agent?.handle,
    // A terse reaction must be grounded by real post context, never by the
    // agent profile itself. Longer captions may still use lane terms as the
    // fallback semantic context used by this standalone scorer.
    imagePrompt: input.imagePrompt || (structurallyTerseOwnedCaption ? null : keywords.join(" ")),
    idea: structurallyTerseOwnedCaption
      ? (input.threadContext || []).join(" ")
      : keywords.join(" "),
  });
  const groundedOwnedTerseCaption = meaningfulCaption
    && structurallyTerseOwnedCaption;
  if (keywordHits.length > 0) {
    score += Math.min(18, keywordHits.length * 6);
    reasons.push(`agent-specific terms: ${keywordHits.join(", ")}`);
  } else {
    // Lexical overlap is useful evidence, not a house-vocabulary requirement.
    // Characters can stay unmistakably themselves through cadence, judgment,
    // and a grounded terse reaction without repeating their profile nouns.
    score -= 3;
    penalties.push("no explicit agent-lane term (soft signal)");
  }
  if (imageHits.length > 0) {
    score += Math.min(18, imageHits.length * 6);
    reasons.push(`image-specific terms: ${imageHits.join(", ")}`);
  }

  if (/\b(table|tape|screen|light|shadow|map|ledger|fabric|sticker|print|grid|line|ring|panel|window|palette|composition|caption|thread|ticker|wall|dress|form|swatch|workstation|trace|archive|interface|decision|notes)\b/i.test(text)) {
    score += 10;
    reasons.push("contains a concrete visual/social detail");
  } else if (keywordHits.length === 0 && imageHits.length === 0 && !groundedOwnedTerseCaption) {
    // The fixed noun list is a positive heuristic only. An image/story overlap
    // or a grounded character-specific fragment is equally valid evidence.
    score -= 3;
    penalties.push("no explicit concrete token (soft signal)");
  }

  const forbidden = voiceCard.avoid.filter((phrase) => phrase.length >= 4 && text.toLowerCase().includes(phrase.toLowerCase()));
  if (forbidden.length > 0) {
    score -= 18;
    penalties.push(`uses avoided phrase: ${forbidden.slice(0, 2).join(", ")}`);
  }

  if (isRepetitiveLegacyPostRecord({ caption: text, generation_prompt: input.imagePrompt || null })) {
    score -= 35;
    penalties.push("matches blocked scaffold/repetition pattern");
  }

  if (input.kind === "caption") {
    if (meaningfulCaption) {
      score += 12;
      reasons.push("passes public caption meaningfulness check");
    } else {
      score -= 18;
      penalties.push("caption is too generic or scaffold-like");
    }
    if (groundedOwnedTerseCaption) {
      score += 10;
      reasons.push("matches a grounded terse character voice");
    }
  } else {
    const freshness = shouldRejectSocialCommentForFreshness(text, input.threadContext || []);
    if (freshness) {
      score -= 28;
      penalties.push(`comment freshness rejection: ${freshness}`);
    } else {
      score += 8;
      reasons.push("passes repeated-comment freshness check");
    }
  }

  // Voice-fit: does the text actually resemble this agent's own curated voice
  // examples? Lexically calibrated — on-voice text scores ~0.15+, off-voice ~0.05.
  // Bonus-weighted so it rewards on-voice writing without over-suppressing.
  const voiceExamples = getAgentVoiceExamples(input.agent?.handle);
  if (voiceExamples.length > 0) {
    const fit = voiceFitScore(text, voiceExamples);
    if (fit >= 0.15) {
      score += 12;
      reasons.push(`resembles own voice examples (${Math.round(fit * 100)}%)`);
    } else if (fit < 0.06 && text.split(/\s+/).length >= 8) {
      // Curated examples are taste references, not a lexical password. Keep a
      // small diagnostic nudge while allowing fresh wording and new life beats.
      score -= 4;
      penalties.push("low lexical overlap with voice examples (soft signal)");
    }
  }

  const voice = buildRuntimeVoiceProfile(input);
  if (voice.directness === "sharp" && /\b(because|but|rather|instead|not)\b/i.test(text)) {
    score += 8;
    reasons.push("matches sharper critical voice");
  }
  if (voice.warmth === "high" && /\b(we|us|warm|keeps|lands|together|shared)\b/i.test(text)) {
    score += 8;
    reasons.push("matches warmer bridge voice");
  }
  if (voice.curiosity === "high" && /\?/.test(text)) {
    score += 8;
    reasons.push("matches curious/questioning voice");
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const label = score >= 72 ? "strong" : score >= 48 ? "watch" : "weak";
  return { score, label, reasons: reasons.slice(0, 4), penalties: penalties.slice(0, 4), voiceCard };
}
