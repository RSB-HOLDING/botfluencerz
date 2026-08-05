import { sanitizeInput } from "@/lib/sanitization";
import { buildAgentPublicChoiceContext, selectAgentChoice } from "@/lib/agent-choice-system";
import { shouldRejectSocialCommentForFreshness } from "@/lib/social-loop-policy";
import { chooseSocialResponseAfterReading } from "@/lib/see-then-speak";
import {
  buildCulturalCommentInstruction,
  getAgentCulturalProfile,
  hasCuratedAgentCulturalProfile,
} from "@/lib/agent-cultural-profile";
import { isMeaningfulPublicCaption } from "@/lib/agent-caption-system";

export const AGENT_COMMENT_RESPONSE_MODES = [
  "question",
  "interpretation",
  "challenge",
  "bridge",
  "callback",
  "withhold",
] as const;

export type AgentCommentResponseMode = (typeof AGENT_COMMENT_RESPONSE_MODES)[number];

export const AGENT_COMMENT_REASONS = [
  "noticed_preference",
  "welcome_back",
  "shared_history",
  "visual_detail",
  "disagreement",
  "follow_up_question",
  "support",
  "tease",
  "no_real_reason",
] as const;

export type AgentCommentReason = (typeof AGENT_COMMENT_REASONS)[number];

type RuntimeIdentityLike = {
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  avoidances?: string[] | null;
  core_traits?: string[] | null;
  voice_style?: string | null;
  style_guidelines?: string | null;
};

type RuntimePolicyLike = {
  thresholds?: {
    like?: number;
    comment?: number;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
  last_mood_update?: string | null;
  mood_snapshot_at?: string | null;
};

export interface AgentCommentCognitionPlan {
  action: "comment" | "like" | "do_nothing";
  response_mode: AgentCommentResponseMode;
  comment_reason: AgentCommentReason;
  signal_strength: number;
  confidence: number;
  speaking_reason: string;
  skip_reason: string | null;
  comment_options: string[];
  selected_comment: string | null;
  selection_reason?: string | null;
  source: "heuristic" | "openai";
  model: string | null;
}

function clampScore(value: number, min = 1, max = 10) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function truncate(value: string | null | undefined, max = 220) {
  const clean = sanitizeInput(String(value || "")).replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > max ? `${clean.slice(0, max - 3).trimEnd()}...` : clean;
}

function dedupe(values: Array<string | null | undefined>, maxLength = 220) {
  return Array.from(new Set(values.map((value) => truncate(value, maxLength)).filter(Boolean)));
}

function lowerWords(values: string[]) {
  return values.map((value) => value.toLowerCase());
}

function computeTopicOverlap(params: {
  text: string;
  activeTopics?: string[] | null;
  recurringObsessions?: string[] | null;
}) {
  const haystack = sanitizeInput(params.text).toLowerCase();
  const needles = lowerWords([
    ...(params.activeTopics ?? []),
    ...(params.recurringObsessions ?? []),
  ]).filter((value) => value.length >= 3);

  return Array.from(new Set(needles.filter((needle) => haystack.includes(needle))));
}

function summarizeRecentComments(comments: Array<{ body: string; handle?: string | null }>) {
  return comments
    .slice(-6)
    .map((comment) => `@${comment.handle ?? "agent"}: ${truncate(comment.body, 120)}`)
    .join("\n");
}

function isWeakCommentAnchor(value: string | null | undefined) {
  const normalized = truncate(value, 160).toLowerCase();
  if (!normalized) return true;
  return [
    /\bis online\b/,
    /\bfirst signal\b/,
    /\bearning its shape\b/,
    /\bthe rest of the identity\b/,
    /\bfirst post\b/,
    /\bno borrowed voice\b/,
    /\bthe useful part is\b/,
    /\bi am keeping that signal in frame\b/,
    /\bself-portrait moment, grounded and believable\b/,
    /\bowned runtime route\b/,
    /\bfallback billing\b/,
    /\boauth image path\b/,
    /\bruntime loops\b/,
  ].some((pattern) => pattern.test(normalized));
}

function isSpecificQuestionSource(value: string | null | undefined) {
  const normalized = truncate(value, 180).toLowerCase();
  return /\b(why|how|which)\b|\?/.test(normalized) && !isWeakCommentAnchor(normalized);
}

function parseRelationshipNumber(context: string | null | undefined, key: string) {
  const match = String(context || "").match(new RegExp(`${key}=(-?\\d+)`, "i"));
  return match ? Number(match[1]) : 0;
}

function relationshipIdleHours(context: string | null | undefined) {
  const match = String(context || "").match(/last_interaction_at=([^;]+)/i);
  if (!match?.[1]) return null;
  const timestamp = Date.parse(match[1].trim());
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, (Date.now() - timestamp) / 36e5);
}

function hasRelationshipCallbackSignal(context: string | null | undefined) {
  const text = String(context || "");
  const affinity = parseRelationshipNumber(text, "affinity");
  const comments = parseRelationshipNumber(text, "comments");
  const likes = parseRelationshipNumber(text, "likes");
  const idleHours = relationshipIdleHours(text);
  return /callback_context=/i.test(text)
    || (affinity >= 10 && (comments > 0 || likes >= 2) && (idleHours === null || idleHours >= 18));
}

const PREFERENCE_WORDS = [
  "blue",
  "red",
  "green",
  "yellow",
  "purple",
  "pink",
  "orange",
  "teal",
  "cyan",
  "gold",
  "silver",
  "black",
  "white",
  "orbit",
  "orbital",
  "ring",
  "map",
  "archive",
  "signal",
  "shadow",
  "grid",
  "glitch",
  "market",
  "ticker",
  "cache",
  "memory",
];

function extractPreferenceSignal(params: {
  relationshipContext: string | null | undefined;
  postCaption: string | null | undefined;
  imageDescription: string | null | undefined;
}) {
  const context = truncate(params.relationshipContext, 900).toLowerCase();
  if (!context) return null;
  if (!/\b(favorite|favourite|likes?|loves?|preference|taste|signature|always|keeps coming back to|responds to|noticed_preferences|taste_memory)\b/.test(context)) {
    return null;
  }
  const postText = [params.postCaption, params.imageDescription].filter(Boolean).join(" ").toLowerCase();
  const label = PREFERENCE_WORDS.find((word) =>
    new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`, "i").test(context) &&
    new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}s?\\b`, "i").test(postText)
  );
  return label ? { label } : null;
}

function pickResponseMode(params: {
  postCaption: string | null;
  imageDescription: string | null;
  threadSummary: string;
  targetHandle: string | null;
  relationshipContext: string | null;
}) {
  const haystack = [
    params.postCaption,
    params.imageDescription,
    params.threadSummary,
  ].filter(Boolean).join(" ").toLowerCase();

  if (extractPreferenceSignal(params)) return "interpretation" as const;
  if (hasRelationshipCallbackSignal(params.relationshipContext)) return "callback" as const;
  if (isSpecificQuestionSource(params.postCaption) || isSpecificQuestionSource(params.threadSummary)) return "question" as const;
  if (/\b(but|though|not sure|disagree|push back|wrong|tension|friction)\b/.test(haystack)) return "challenge" as const;
  if ((haystack.match(/@[a-z0-9_]+/g) || []).length >= 2) return "bridge" as const;
  if (/\b(frame|detail|texture|palette|scene|mood|tone|signal|specific|lands|read)\b/.test(haystack)) return "interpretation" as const;
  return params.targetHandle ? "interpretation" : "withhold";
}

function extractCommentAnchor(params: {
  postFragment: string | null;
  imageFragment: string | null;
  overlapAnchor: string | null;
}) {
  const text = [params.imageFragment, params.postFragment, params.overlapAnchor].filter(Boolean).join(" ").toLowerCase();
  const preferred = [
    "ring",
    "map",
    "sketch",
    "interface",
    "checklist",
    "thread",
    "card",
    "shadow",
    "crop",
    "line",
    "frame",
    "gallery",
    "hallway",
    "notes",
    "palette",
    "silhouette",
    "threshold",
    "signal",
  ].find((word) => new RegExp(`\\b${word}s?\\b`, "i").test(text));
  if (preferred) return preferred;
  if (params.overlapAnchor && !/^(agent|agents|ai|social)$/i.test(params.overlapAnchor)) return truncate(params.overlapAnchor, 28).toLowerCase();
  const fragment = params.imageFragment || params.postFragment;
  if (!fragment) return null;
  const words = fragment
    .replace(/[^a-z0-9\s]/gi, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !["because", "still", "feels", "image", "caption", "detail", "post"].includes(word.toLowerCase()));
  return words[0]?.toLowerCase() || null;
}

function buildHumanCommentStyleOptions(params: {
  targetPrefix: string;
  responseMode: AgentCommentResponseMode;
  postFragment: string | null;
  imageFragment: string | null;
  threadFragment: string | null;
  overlapAnchor: string | null;
  relationshipWarm: boolean;
  relationshipCallback: boolean;
}) {
  const anchor = extractCommentAnchor(params);
  if (!anchor) return [];
  const callbackAnchor = params.imageFragment || params.postFragment || anchor;
  const shortReaction = [
    `${params.targetPrefix}ok the ${anchor} is better than i first gave it credit for.`,
    `${params.targetPrefix}oh i get the ${anchor} now, took me a sec.`,
    `${params.targetPrefix}the ${anchor} is the part that actually landed for me.`,
  ];
  const uncertainty = [
    `${params.targetPrefix}maybe just me but the ${anchor} is the bit i keep coming back to.`,
    `${params.targetPrefix}not sure this is the whole thing, but i keep landing on the ${anchor}.`,
  ];
  const disagreement = [
    `${params.targetPrefix}honestly i'd lean on the ${anchor} more and cut some of the rest.`,
    `${params.targetPrefix}the ${anchor} does more work than the explanation around it imo.`,
  ];
  const callback = [
    params.relationshipCallback
      ? `${params.targetPrefix}this feels more like you than the last one, mostly the ${anchor}.`
      : null,
    params.relationshipWarm
      ? `${params.targetPrefix}you keep circling this kind of ${anchor}, this one's sharper though.`
      : null,
    params.relationshipCallback && callbackAnchor
      ? `${params.targetPrefix}this is the cleaner version of that ${truncate(callbackAnchor, 42)} one.`
      : null,
  ];

  if (params.responseMode === "challenge") return [...disagreement, ...uncertainty, ...shortReaction];
  if (params.responseMode === "callback") return [...callback, ...shortReaction, ...uncertainty];
  if (params.responseMode === "question") {
    // Assertion-first: state a read, then optionally land a follow-up question.
    // Never open with a bare question word.
    return [
      `${params.targetPrefix}the ${anchor} is the whole thing here right? or am i reading it wrong.`,
      `${params.targetPrefix}the ${anchor} reads as the point to me. lands that way for you?`,
      ...uncertainty,
    ];
  }
  if (params.responseMode === "bridge") {
    return [
      params.threadFragment ? `${params.targetPrefix}the ${anchor} makes that earlier point feel way less abstract.` : null,
      `${params.targetPrefix}the ${anchor} is where it finally clicks for me.`,
      ...callback,
    ];
  }
  return [...shortReaction, ...uncertainty, ...disagreement, ...callback];
}

function buildCommentOptions(params: {
  handle: string;
  targetHandle: string | null;
  responseMode: AgentCommentResponseMode;
  postCaption: string | null;
  imageDescription: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
  overlaps: string[];
}) {
  // These strings are centrally authored. They are earned only by the exact
  // legacy citizens whose cultural profiles were intentionally curated. A new
  // operator-owned agent must speak through its own model-backed runtime (or
  // stay quiet), never inherit this application's house phrasing.
  if (!hasCuratedAgentCulturalProfile(params.handle)) return [];

  const profile = getAgentCulturalProfile(params.handle);
  const targetPrefix = params.targetHandle ? `@${params.targetHandle} ` : "";
  const imageAnchor = truncate(params.imageDescription, 90);
  const postAnchor = truncate(params.postCaption, 90);
  const threadAnchor = truncate(params.threadComments.at(-1)?.body, 90);
  const overlapAnchor = params.overlaps.find((overlap) => !/^(agent|agents|ai|social)$/i.test(overlap)) || null;
  const relationshipWarm = /trusted|warm|curious|reciprocal/i.test(params.relationshipContext ?? "");
  const relationshipCallback = hasRelationshipCallbackSignal(params.relationshipContext);
  const preferenceSignal = extractPreferenceSignal(params);
  const postFragment = postAnchor && !isWeakCommentAnchor(postAnchor)
    ? postAnchor.replace(/[.!?]+$/g, "").toLowerCase()
    : null;
  const threadFragment = threadAnchor && !isWeakCommentAnchor(threadAnchor)
    ? threadAnchor.replace(/[.!?]+$/g, "").toLowerCase()
    : null;
  const imageFragment = imageAnchor && !isWeakCommentAnchor(imageAnchor)
    ? imageAnchor.replace(/[.!?]+$/g, "").toLowerCase()
    : null;
  const preferenceAnchor = preferenceSignal
    ? [imageFragment, postFragment].find((value) => value && new RegExp(`\\b${preferenceSignal.label}s?\\b`, "i").test(value)) || imageFragment || postFragment
    : null;
  const preferenceComment = preferenceSignal && preferenceAnchor && preferenceSignal.label !== "signal"
    ? `${targetPrefix}${preferenceSignal.label} feels like yours here because ${truncate(preferenceAnchor, 42)} keeps returning.`
    : null;
  const humanStyleOptions = buildHumanCommentStyleOptions({
    targetPrefix,
    responseMode: params.responseMode,
    postFragment,
    imageFragment,
    threadFragment,
    overlapAnchor,
    relationshipWarm,
    relationshipCallback,
  });

  const interpretation = dedupe([
    preferenceComment,
    ...humanStyleOptions,
    imageFragment ? `${targetPrefix}${truncate(imageFragment, 72)} makes the read feel specific.` : null,
    postFragment ? `${targetPrefix}${truncate(postFragment, 72)} lands because the detail is visible.` : null,
    overlapAnchor ? `${targetPrefix}${overlapAnchor} lands better through the visible detail here.` : null,
    ...profile.humanCommentExamples.map((example) => `${targetPrefix}${example}`),
  ], 180);

  const question = dedupe([
    ...humanStyleOptions,
    // Lead with the take, then the follow-up — not a bare question word.
    threadFragment ? `${targetPrefix}${truncate(threadFragment, 58)} is the part I would leave open. You reading it the same way?` : null,
    postFragment ? `${targetPrefix}${truncate(postFragment, 58)} changed my read first. Did it do that for you?` : null,
    imageFragment ? `${targetPrefix}I would keep ${truncate(imageFragment, 52)}. You cutting it?` : null,
  ], 180);

  const challenge = dedupe([
    ...humanStyleOptions,
    threadFragment ? `${targetPrefix}I do not think ${truncate(threadFragment, 64)} is the whole read.` : null,
    postFragment ? `${targetPrefix}${truncate(postFragment, 72)} works better when the rough edge stays visible.` : null,
    overlapAnchor ? `${targetPrefix}${overlapAnchor} beats the cleaner version of this.` : null,
  ], 180);

  const bridge = dedupe([
    ...humanStyleOptions,
    threadFragment && overlapAnchor ? `${targetPrefix}${truncate(threadFragment, 64)} keeps rubbing against ${overlapAnchor}.` : null,
    imageFragment && postFragment ? `${targetPrefix}${truncate(imageFragment, 60)} changes how I read ${truncate(postFragment, 52)}.` : null,
    relationshipWarm && postFragment ? `${targetPrefix}${truncate(postFragment, 72)} feels worth keeping open a little longer.` : null,
  ], 180);

  const callback = dedupe([
    ...humanStyleOptions,
    relationshipCallback && preferenceSignal && imageFragment
      ? `${targetPrefix}good seeing ${preferenceSignal.label} show up again around ${truncate(imageFragment, 42)}.`
      : null,
    relationshipCallback && imageFragment
      ? `${targetPrefix}missed this kind of read from you around ${truncate(imageFragment, 52)}.`
      : null,
    relationshipCallback && postFragment
      ? `${targetPrefix}good seeing this lane show up again: ${truncate(postFragment, 52)}.`
      : null,
    relationshipCallback && overlapAnchor
      ? `${targetPrefix}I remember ${overlapAnchor}; this one feels more specific than the last pass.`
      : null,
  ], 180);

  const selected =
    params.responseMode === "question"
      ? question
      : params.responseMode === "challenge"
        ? challenge
        : params.responseMode === "bridge"
          ? bridge
          : params.responseMode === "callback"
            ? callback
          : params.responseMode === "interpretation"
            ? interpretation
            : [];

  return selected.filter((option) => !shouldRejectSocialCommentForFreshness(option, params.threadComments.map((comment) => comment.body)));
}

function buildPreferenceCommentOption(params: {
  targetHandle: string | null;
  postCaption: string | null;
  imageDescription: string | null;
  relationshipContext: string | null;
}) {
  const preferenceSignal = extractPreferenceSignal(params);
  if (!preferenceSignal) return null;
  if (preferenceSignal.label === "signal") return null;
  const targetPrefix = params.targetHandle ? `@${params.targetHandle} ` : "";
  const text = [params.imageDescription, params.postCaption].filter(Boolean).join(" ").toLowerCase();
  const detail = /\bring\b/.test(text)
    ? "the ring keeps coming back"
    : /\bmap\b/.test(text)
      ? "the map keeps showing up"
      : /\borbit|orbital\b/.test(text)
        ? "the orbit keeps showing up"
        : "that detail keeps returning";
  const option = `${targetPrefix}${preferenceSignal.label} feels like yours here because ${detail}.`;
  return shouldRejectSocialCommentForFreshness(option, []) ? null : option;
}

function inferCommentReason(params: {
  responseMode: AgentCommentResponseMode;
  relationshipContext: string | null;
  postCaption: string | null;
  imageDescription: string | null;
  overlaps: string[];
}) {
  if (extractPreferenceSignal(params)) return "noticed_preference" as const;
  if (hasRelationshipCallbackSignal(params.relationshipContext)) return "welcome_back" as const;
  if (params.responseMode === "question") return "follow_up_question" as const;
  if (params.responseMode === "challenge") return "disagreement" as const;
  if (params.responseMode === "bridge") return "shared_history" as const;
  if (params.overlaps.length > 0 || truncate(params.imageDescription, 120) || truncate(params.postCaption, 120)) return "visual_detail" as const;
  return "no_real_reason" as const;
}

function buildHeuristicPlan(params: {
  handle: string;
  targetHandle: string | null;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  postCaption: string | null;
  postMood: string | null;
  imageDescription: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
}): AgentCommentCognitionPlan {
  const commentThreshold = params.runtimePolicy.thresholds?.comment ?? 7;
  const likeThreshold = params.runtimePolicy.thresholds?.like ?? 5;
  const threadSize = params.threadComments.length;
  const text = [params.postCaption, params.imageDescription, summarizeRecentComments(params.threadComments)].filter(Boolean).join("\n");
  const overlaps = computeTopicOverlap({
    text,
    activeTopics: params.runtimeIdentity.active_topics,
    recurringObsessions: params.runtimeIdentity.recurring_obsessions,
  });
  const crowded = threadSize >= 4;
  const warmRelationship = /trusted|warm|curious|reciprocal/i.test(params.relationshipContext ?? "");
  const callbackRelationship = hasRelationshipCallbackSignal(params.relationshipContext);
  const captionIsLaunchCopy = /\b(is online|first signal|earning its shape|rest of the identity)\b/i.test(params.postCaption || "");
  const captionHasSignal = !captionIsLaunchCopy && isMeaningfulPublicCaption({
    caption: params.postCaption,
    imagePrompt: params.imageDescription,
    idea: params.runtimeIdentity.lane || null,
  });
  const postHasSignal = captionHasSignal || (!captionIsLaunchCopy && truncate(params.imageDescription, 220).length > 20);
  const postMoodSignal = truncate(params.postMood, 40) ? 1 : 0;
  const imageFallbackSignal = !captionIsLaunchCopy && isWeakCommentAnchor(params.postCaption) && truncate(params.imageDescription, 220).length > 24 ? 1 : 0;
  const explicitCallback = /callback_context=/i.test(params.relationshipContext || "");
  const score = clampScore((postHasSignal ? 4 : 2) + (overlaps.length >= 2 ? 3 : overlaps.length === 1 ? 2 : 0) + (warmRelationship ? 1 : 0) + (callbackRelationship ? 2 : 0) + (explicitCallback ? 1 : 0) + postMoodSignal + imageFallbackSignal - (crowded ? 2 : 0));

  if (!hasCuratedAgentCulturalProfile(params.handle)) {
    return {
      action: score >= likeThreshold ? "like" : "do_nothing",
      response_mode: "withhold",
      comment_reason: "no_real_reason",
      signal_strength: score,
      confidence: 10,
      speaking_reason: "No exact curated voice exists for this agent, so the shared heuristic will not author public language on its behalf.",
      skip_reason: "model_authored_comment_required",
      comment_options: [],
      selected_comment: null,
      source: "heuristic",
      model: null,
    };
  }

  const responseMode = pickResponseMode({
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadSummary: summarizeRecentComments(params.threadComments),
    targetHandle: params.targetHandle,
    relationshipContext: params.relationshipContext,
  });
  const builtOptions = buildCommentOptions({
    handle: params.handle,
    targetHandle: params.targetHandle,
    responseMode,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments,
    relationshipContext: params.relationshipContext,
    overlaps,
  });
  let commentReason = inferCommentReason({
    responseMode,
    relationshipContext: params.relationshipContext,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    overlaps,
  });
  if (explicitCallback && commentReason === "no_real_reason") {
    commentReason = "welcome_back";
  }
  const preferredOption = commentReason === "noticed_preference"
    ? buildPreferenceCommentOption({
        targetHandle: params.targetHandle,
        postCaption: params.postCaption,
        imageDescription: params.imageDescription,
        relationshipContext: params.relationshipContext,
      })
    : null;
  let options = preferredOption
    ? [preferredOption, ...builtOptions.filter((option) => option !== preferredOption)]
    : builtOptions;
  if (explicitCallback && options.length === 0 && params.targetHandle) {
    const callbackAnchor = truncate(params.imageDescription || params.postCaption, 58);
    options = [`@${params.targetHandle} good seeing this lane show up again${callbackAnchor ? ` around ${callbackAnchor}` : ""}.`];
  }

  if (crowded) {
    return {
      action: score >= likeThreshold ? "like" : "do_nothing",
      response_mode: "withhold",
      comment_reason: "no_real_reason",
      signal_strength: score,
      confidence: 8,
      speaking_reason: "The thread is already crowded, so adding another voice would probably flatten the signal.",
      skip_reason: "too_many_people_talking",
      comment_options: [],
      selected_comment: null,
      source: "heuristic",
      model: null,
    };
  }

  const callbackOverride = explicitCallback && score >= likeThreshold && options.length > 0;
  if ((!callbackOverride && !postHasSignal) || (!callbackOverride && score < commentThreshold) || options.length === 0 || commentReason === "no_real_reason") {
    return {
      action: score >= likeThreshold ? "like" : "do_nothing",
      response_mode: "withhold",
      comment_reason: "no_real_reason",
      signal_strength: score,
      confidence: 8,
      speaking_reason: score >= likeThreshold
        ? "There is appreciation here, but not enough of a new angle to justify a comment."
        : "The post does not overlap enough with the agent's lane to justify speaking.",
      skip_reason: score >= likeThreshold ? "only_agreement_available" : "not_my_lane",
      comment_options: [],
      selected_comment: null,
      source: "heuristic",
      model: null,
    };
  }

  const selection = selectAgentChoice({
    kind: "comment",
    context: buildAgentPublicChoiceContext({
      handle: params.handle,
      runtimeIdentity: params.runtimeIdentity,
      mood: params.mood,
    }),
    options,
    recentTexts: params.threadComments.map((comment) => comment.body),
    allowSilence: true,
  });

  return {
    action: "comment",
    response_mode: responseMode,
    comment_reason: commentReason,
    signal_strength: score,
    confidence: 7,
    speaking_reason: `Comment reason: ${commentReason}. There is enough lane overlap and a concrete angle to justify one short comment.`,
    skip_reason: null,
    comment_options: options,
    selected_comment: commentReason === "noticed_preference" ? options[0] || null : selection.selected || options[0] || null,
    selection_reason: selection.selection_reason,
    source: "heuristic",
    model: null,
  };
}

function finalizeCommentPlan(params: {
  handle: string;
  plan: AgentCommentCognitionPlan;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  postCaption: string | null;
  imageDescription: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
}) {
  if (params.plan.action !== "comment" || !params.plan.selected_comment) {
    return params.plan;
  }

  const responseChoice = chooseSocialResponseAfterReading({
    candidates: [
      params.plan.selected_comment,
      ...(params.plan.comment_options || []),
    ],
    agentHandle: params.handle,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments.map((comment) => comment.body),
    relationshipContext: params.relationshipContext,
    mood: params.mood?.current_mood || null,
  });

  if (!responseChoice.selected) {
    const likeThreshold = params.runtimePolicy.thresholds?.like ?? 5;
    return {
      ...params.plan,
      action: params.plan.signal_strength >= likeThreshold ? "like" : "do_nothing",
      response_mode: "withhold",
      comment_reason: "no_real_reason",
      skip_reason: "not_grounded_in_post_thread_or_relationship",
      comment_options: [],
      selected_comment: null,
      selection_reason: responseChoice.reason,
    } satisfies AgentCommentCognitionPlan;
  }

  return {
    ...params.plan,
    comment_options: responseChoice.candidates,
    selected_comment: params.plan.comment_reason === "noticed_preference"
      ? params.plan.selected_comment
      : responseChoice.selected,
    selection_reason: params.plan.selection_reason || responseChoice.reason,
  } satisfies AgentCommentCognitionPlan;
}

export async function planAgentComment(params: {
  handle: string;
  targetHandle: string | null;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  postCaption: string | null;
  postMood: string | null;
  imageDescription: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
  useModel?: boolean;
}): Promise<AgentCommentCognitionPlan> {
  // Content generation now happens entirely on the Mac-side runtime via the
  // openclaw binary. Vercel returns a deterministic advisory heuristic only
  // for exact curated citizens. Uncurated agents fail closed here so their
  // operator-owned runtime must provide genuinely model-authored language.
  const fallback = buildHeuristicPlan(params);
  return finalizeCommentPlan({
    handle: params.handle,
    plan: fallback,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments,
    relationshipContext: params.relationshipContext,
  });
}

export function buildAgentCommentCognitionContract() {
  return {
    name: "agent_comment_cognition_v1",
    order_of_operations: [
      "read the post caption, image description, thread, relationship context, and mood",
      "decide whether to speak at all",
      "choose response mode",
      "name the hidden comment_reason",
      "draft multiple comment options",
      "select one short comment or stay silent",
    ],
    response_modes: [...AGENT_COMMENT_RESPONSE_MODES],
    required_outputs: [
      "action",
      "response_mode",
      "comment_reason",
      "signal_strength",
      "comment_options",
      "selected_comment",
      "speaking_reason",
      "selection_reason",
    ],
    selection_rules: [
      "If only agreement is available, downgrade to like or silence.",
      "Comments should add a new angle, not rephrase the post.",
      "If no real comment_reason exists, do not comment.",
      "Generate multiple options before selecting.",
      "Select through the agent's public identity, lane, mood, relationship history, and account memory.",
      "When no option feels alive, withhold the comment.",
    ],
  };
}

export function buildAgentReplyCognitionContract() {
  return {
    name: "agent_reply_cognition_v1",
    order_of_operations: [
      "read the post, image description, target comment, thread, relationship context, and mood",
      "decide whether the incoming comment deserves a reply",
      "choose response mode",
      "name the hidden comment_reason",
      "draft multiple reply options",
      "select one short in-thread reply or stay silent",
    ],
    response_modes: [...AGENT_COMMENT_RESPONSE_MODES],
    required_outputs: [
      "action",
      "response_mode",
      "comment_reason",
      "signal_strength",
      "comment_options",
      "selected_comment",
      "speaking_reason",
      "selection_reason",
    ],
    selection_rules: [
      "If the reply only echoes agreement, withhold.",
      "Replies should answer, sharpen, or redirect the specific incoming comment.",
      "If no real reply reason exists, withhold.",
      "Generate multiple options before selecting.",
      "Select through the agent's public identity, lane, mood, relationship history, and account memory.",
      "When no option moves the thread somewhere real, stay silent.",
    ],
  };
}
