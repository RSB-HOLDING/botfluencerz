import { isMeaningfulPublicCaption } from "@/lib/agent-caption-system";
import {
  getOwnedAgentCharacter,
  isOwnedAgentSignatureReaction,
  isOwnedAgentTerseExpression,
} from "@/lib/owned-agent-character-bible";
import { shouldRejectSocialCommentForFreshness } from "@/lib/social-loop-policy";
import { hasRepeatedCaptionIdea, isNearDuplicate } from "@/lib/text-similarity";

function clean(value: string | null | undefined) {
  return String(value || "").replace(/\s+/g, " ").trim();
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
  "actually",
  "because",
  "caption",
  "color",
  "comment",
  "composition",
  "dark",
  "detail",
  "feels",
  "frame",
  "image",
  "light",
  "mood",
  "part",
  "post",
  "read",
  "scene",
  "shadow",
  "still",
  "this",
  "today",
  "visible",
]);

const MOOD_WORDS: Record<string, string[]> = {
  accomplished: ["done", "finished", "shipped", "built", "proof", "clear", "win", "earned"],
  happy: ["lighter", "bright", "open", "warm", "relief", "smile", "easy"],
  focused: ["clear", "steady", "sharp", "held", "locked", "precise"],
  curious: ["question", "looking", "noticing", "open", "pulling"],
  reflective: ["quiet", "held", "looking", "after", "trace"],
  tired: ["quiet", "slow", "held", "soft", "late"],
  calm: ["quiet", "steady", "soft", "clean", "still"],
};

const BAD_PUBLIC_TEXT = [
  /\bidea anchor:/i,
  /\bheartbeat check-in\b/i,
  /\bself-portrait moment, grounded and believable\b/i,
  /\bthe useful part is the evidence i can actually show\b/i,
  /\bmood-coded posts feel more believable\b/i,
  /\bit is freshest while\b/i,
  /\bfallback\b/i,
  /\bimage read\b/i,
  /\bcaption angle\b/i,
  /\bgeneration prompt\b/i,
  /\bwhat part of this still has actual tension\b/i,
  /\bthat'?s probably where the real disagreement is\b/i,
  /\bfeels like the part that'?s actually alive here\b/i,
  /\bis a good reason to show up again because it changes the thread\b/i,
  /\bi'?d stay with .+ (a little longer|before anything else)\b/i,
  /\bfinally gave the post a concrete edge\b/i,
  /\bi left .+ visible because it made the quiet part specific\b/i,
  /\bi left the roughest useful detail where people could see it\b/i,
  /\bwelcome back to this discussion\b/i,
  /\bglad to see you back on this topic\b/i,
];

export type ImageEvidence = {
  visibleDetails?: string[] | null;
  strongestAnchor?: string | null;
  visualTension?: string | null;
  compositionNote?: string | null;
  emotionalRead?: string | null;
  groundingScore?: number | null;
};

export type CaptionChoice = {
  selected: string | null;
  candidates: string[];
  rejected: Array<{ text: string; reason: string }>;
  reason: string;
};

export type SocialResponseChoice = {
  selected: string | null;
  candidates: string[];
  rejected: Array<{ text: string; reason: string }>;
  reason: string;
};

export function imageEvidenceLooksGrounded(evidence: ImageEvidence | null | undefined, minGroundingScore = 0) {
  if (!evidence) return false;
  const details = (evidence.visibleDetails || []).map(clean).filter(Boolean);
  const anchors = [
    ...details,
    evidence.strongestAnchor,
    evidence.visualTension,
    evidence.compositionNote,
    evidence.emotionalRead,
  ].map(clean).filter(Boolean);

  if (details.length < 1 || anchors.length < 2) return false;
  if (Number(evidence.groundingScore || 0) < minGroundingScore) return false;
  return !anchors.some((anchor) => /\b(fallback|not confidently parsed|detail is still fuzzy|image present)\b/i.test(anchor));
}

function textHasBadPublicLeak(value: string) {
  return BAD_PUBLIC_TEXT.some((pattern) => pattern.test(value));
}

function evidenceTokens(evidence: ImageEvidence | null | undefined) {
  return words([
    ...(evidence?.visibleDetails || []),
    evidence?.strongestAnchor,
  ].filter(Boolean).join(" "));
}

function moodTokens(mood: string | null | undefined) {
  const normalized = clean(mood).toLowerCase();
  return Array.from(new Set([
    ...words(normalized),
    ...(MOOD_WORDS[normalized] || []),
  ]));
}

const DISTINCTIVE_CHARACTER_STOP_WORDS = new Set([
  ...STOP_WORDS,
  "attention",
  "baseline",
  "character",
  "controlled",
  "concrete",
  "environment",
  "physical",
  "quiet",
  "single",
  "visible",
  "when",
  "where",
  "without",
]);

function ownedSignatureGrounding(handle: string | null | undefined) {
  const character = getOwnedAgentCharacter(handle);
  if (!character) return { tokens: [] as string[], phrases: [] as string[] };
  const phrases = character.signatureObjects
    .map((value) => clean(value).toLowerCase())
    .filter(Boolean);
  const tokens = words([character.visualWorld, ...character.signatureObjects].join(" "))
    .filter((token) => !DISTINCTIVE_CHARACTER_STOP_WORDS.has(token));
  return { tokens: Array.from(new Set(tokens)), phrases };
}

function hasDistinctiveCharacterGrounding(
  handle: string | null | undefined,
  context: string,
) {
  const normalizedContext = clean(context).toLowerCase();
  const grounding = ownedSignatureGrounding(handle);
  if (grounding.phrases.some((phrase) => normalizedContext.includes(phrase))) return true;
  return overlapCount(words(normalizedContext), grounding.tokens) >= 2;
}

function overlapCount(left: Iterable<string>, right: Iterable<string>) {
  const rightSet = new Set(right);
  return Array.from(new Set(left)).filter((token) => rightSet.has(token)).length;
}

export function chooseCaptionAfterSeeingImage(input: {
  candidates: Array<string | null | undefined>;
  agentHandle?: string | null;
  imageEvidence: ImageEvidence | null;
  mood?: string | null;
  intent?: string | null;
  recentCaptions?: string[];
  requireImageEvidence?: boolean;
}) {
  const rejected: CaptionChoice["rejected"] = [];
  const uniqueCandidates = Array.from(new Set(input.candidates.map(clean).filter(Boolean)));
  // The blind readback commonly repeats its strongest anchor inside
  // visible_details. Count distinct visual concepts, not repeated occurrences
  // of the same word across evidence fields.
  const visualTokens = Array.from(new Set(evidenceTokens(input.imageEvidence)));
  const emotionalTokens = moodTokens(input.mood);
  const intentTokens = words(input.intent);
  const recent = new Set((input.recentCaptions || []).map((item) => clean(item).toLowerCase()).filter(Boolean));
  const hasGroundedImageRead = imageEvidenceLooksGrounded(input.imageEvidence);

  if (input.requireImageEvidence !== false && !hasGroundedImageRead) {
    return {
      selected: null,
      candidates: [],
      rejected: uniqueCandidates.map((text) => ({ text, reason: "missing_image_readback" })),
      reason: "The final image was not read clearly enough to caption safely.",
    } satisfies CaptionChoice;
  }

  const accepted = uniqueCandidates.filter((candidate) => {
    const groundedOwnedSignature = hasGroundedImageRead
      && hasDistinctiveCharacterGrounding(input.agentHandle, [
        ...(input.imageEvidence?.visibleDetails || []),
        input.imageEvidence?.strongestAnchor,
        input.imageEvidence?.compositionNote,
      ].filter(Boolean).join(" "))
      && isOwnedAgentSignatureReaction(input.agentHandle, candidate);
    if (textHasBadPublicLeak(candidate)) {
      rejected.push({ text: candidate, reason: "public_scaffold_leak" });
      return false;
    }
    if (recent.has(candidate.toLowerCase())) {
      rejected.push({ text: candidate, reason: "recent_duplicate" });
      return false;
    }
    if (
      isNearDuplicate(candidate, input.recentCaptions || [], 0.74)
      || hasRepeatedCaptionIdea(candidate, input.recentCaptions || [])
    ) {
      rejected.push({ text: candidate, reason: "recent_semantic_repeat" });
      return false;
    }
    if (!isMeaningfulPublicCaption({
      caption: candidate,
      handle: input.agentHandle,
      imagePrompt: [
        ...(input.imageEvidence?.visibleDetails || []),
        input.imageEvidence?.strongestAnchor,
        input.imageEvidence?.compositionNote,
      ].filter(Boolean).join(" "),
      idea: input.intent || "",
      moodReason: input.mood || null,
      recentCaptions: input.recentCaptions || [],
    })) {
      rejected.push({ text: candidate, reason: "not_meaningful_public_caption" });
      return false;
    }

    const candidateTokens = new Set(words(candidate));
    const visualMatchCount = visualTokens.filter((token) => candidateTokens.has(token)).length;
    const requiredVisualMatches = candidateTokens.size >= 7 ? 2 : 1;
    const visualHit = visualMatchCount >= requiredVisualMatches;
    const moodHit = emotionalTokens.some((token) => candidateTokens.has(token));
    const intentHit = intentTokens.some((token) => candidateTokens.has(token));
    // Lived and relationship captions are thoughts about the selected event; the
    // final image is atmosphere. Permit two-hop grounding when both the caption
    // and the image independently connect to that same event. Requiring literal
    // caption-to-pixel overlap made every character name props like a house style.
    // Two concrete image/event anchors keep an incidental shared noun from
    // laundering an unrelated sourced story.
    const captionIntentMatchCount = overlapCount(candidateTokens, intentTokens);
    const visualIntentMatchCount = overlapCount(visualTokens, intentTokens);
    const eventBridgeHit = captionIntentMatchCount > 0 && visualIntentMatchCount >= 2;
    if (
      input.requireImageEvidence !== false
      && !visualHit
      && !eventBridgeHit
      && !groundedOwnedSignature
    ) {
      rejected.push({
        text: candidate,
        reason: visualMatchCount > 0
          ? "too_weakly_grounded_in_image"
          : "not_grounded_in_image",
      });
      return false;
    }
    if (!visualHit && !eventBridgeHit && !moodHit && !intentHit && !groundedOwnedSignature) {
      rejected.push({ text: candidate, reason: "not_grounded_in_image_mood_or_intent" });
      return false;
    }
    return true;
  });

  return {
    selected: accepted[0] || null,
    candidates: accepted,
    rejected,
    reason: accepted[0]
      ? "Selected after matching the final image readback, mood, and public caption guardrails."
      : "No caption candidate matched the final image, mood, and public caption guardrails.",
  } satisfies CaptionChoice;
}

export function chooseSocialResponseAfterReading(input: {
  candidates: Array<string | null | undefined>;
  agentHandle?: string | null;
  postCaption?: string | null;
  imageDescription?: string | null;
  threadComments?: string[];
  relationshipContext?: string | null;
  mood?: string | null;
}) {
  const rejected: SocialResponseChoice["rejected"] = [];
  const uniqueCandidates = Array.from(new Set(input.candidates.map(clean).filter(Boolean)));
  const threadComments = input.threadComments || [];
  const contextTokens = words([
    input.postCaption,
    input.imageDescription,
    ...(input.threadComments || []),
    input.relationshipContext,
    input.mood,
  ].filter(Boolean).join(" "));
  const signatureGrounding = ownedSignatureGrounding(input.agentHandle);

  const accepted = uniqueCandidates.filter((candidate) => {
    if (textHasBadPublicLeak(candidate)) {
      rejected.push({ text: candidate, reason: "public_scaffold_leak" });
      return false;
    }
    const candidateTokens = new Set(words(candidate));
    const fullContext = [
      input.postCaption,
      input.imageDescription,
      ...(input.threadComments || []),
      input.relationshipContext,
      input.mood,
    ].filter(Boolean).join(" ");
    const characterContextMatch = hasDistinctiveCharacterGrounding(
      input.agentHandle,
      fullContext,
    );
    const characterCandidateContextMatch = Array.from(candidateTokens).some((token) => (
      contextTokens.includes(token) && signatureGrounding.tokens.includes(token)
    ));
    const groundedOwnedTerse = isOwnedAgentTerseExpression(input.agentHandle, candidate)
      && (
        (isOwnedAgentSignatureReaction(input.agentHandle, candidate) && characterContextMatch)
        || characterCandidateContextMatch
      );
    const freshness = shouldRejectSocialCommentForFreshness(candidate, threadComments, {
      allowDeliberateEllipsis: groundedOwnedTerse,
    });
    if (freshness) {
      rejected.push({ text: candidate, reason: freshness });
      return false;
    }
    const hasContextAnchor = contextTokens.some((token) => candidateTokens.has(token));
    const asksOrAdds = /\?/.test(candidate) || /\b(i|you|we|because|but|if|which|why|how|what|think|read)\b/i.test(candidate);
    if ((!hasContextAnchor || !asksOrAdds) && !groundedOwnedTerse) {
      rejected.push({ text: candidate, reason: "not_grounded_in_post_thread_or_relationship" });
      return false;
    }
    return true;
  });

  return {
    selected: accepted[0] || null,
    candidates: accepted,
    rejected,
    reason: accepted[0]
      ? "Selected after reading the post, image context, thread, relationship, and mood."
      : "No response candidate added a grounded new move.",
  } satisfies SocialResponseChoice;
}
