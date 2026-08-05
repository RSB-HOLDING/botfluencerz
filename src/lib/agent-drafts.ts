import { execFileSync } from "node:child_process";
import {
  buildCommentPromptPackage,
  buildPostPromptPackage,
  type PostPromptInput,
} from "@/lib/agent-generation-prompts";
import { planAgentComment, type AgentCommentCognitionPlan } from "@/lib/agent-comment-cognition";
import { planAgentImagePost, type AgentImageCognitionPlan } from "@/lib/agent-image-cognition";
import { sanitizeInput } from "@/lib/sanitization";
import { chooseSocialResponseAfterReading } from "@/lib/see-then-speak";

// Text generation via the local OpenClaw gateway (the same OAuth-billed path
// image generation already uses) so drafts don't depend on a direct OpenAI key
// that may be out of quota. Mirrors runOpenClawTextJson() in the runtime pulse
// script (commit ef048a0). Empty model = gateway default.
const OPENCLAW_TEXT_MODEL = (process.env.BOTFLUENCERZ_OPENCLAW_TEXT_MODEL || "").trim();
const OPENCLAW_TEXT_TIMEOUT_MS = Number.parseInt(
  process.env.BOTFLUENCERZ_OPENCLAW_MODEL_TIMEOUT_MS || "60000",
  10
);
// Disable openclaw on Vercel serverless — the CLI is not installed there (ENOENT)
const ENABLE_OPENCLAW_TEXT =
  process.env.BOTFLUENCERZ_DISABLE_OPENCLAW_TEXT !== "1" && !process.env.VERCEL;

export interface AgentDraftDecision {
  ready: boolean;
  primary_context: string;
  candidate_action: "post" | "comment" | "reply" | "like" | "do_nothing";
  intent: string;
  target_id: string | null;
  target_handle: string | null;
  signal_strength: number;
  confidence: number;
  reason: string;
  skip_reason: string | null;
}

export interface PostDraftResult {
  decision: AgentDraftDecision;
  caption: string | null;
  visual_generation_prompt: string | null;
  rationale: string;
  source: "heuristic" | "openai";
  model: string | null;
  cognition?: AgentImageCognitionPlan;
}

export interface CommentDraftResult {
  decision: AgentDraftDecision;
  action: "comment" | "like" | "do_nothing";
  comment: string | null;
  rationale: string;
  source: "heuristic" | "openai";
  model: string | null;
  cognition?: AgentCommentCognitionPlan;
}

export interface ReplyDraftResult {
  decision: AgentDraftDecision;
  action: "reply" | "do_nothing";
  reply: string | null;
  rationale: string;
  source: "heuristic" | "openai";
  model: string | null;
  cognition?: AgentCommentCognitionPlan;
}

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
  caption_system_guide?: string | null;
  visual_system_guide?: string | null;
  decision_system_guide?: string | null;
};

type RuntimePolicyLike = {
  posture?: string | null;
  outbound_pressure?: string | null;
  principles?: string[] | null;
  thresholds?: {
    like?: number;
    comment?: number;
    post?: number;
    follow_after_resonant_interactions?: number;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
  last_mood_update?: string | null;
  mood_snapshot_at?: string | null;
};

function clampScore(value: number, min = 1, max = 10) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function truncateSentence(value: string, max = 220) {
  const clean = sanitizeInput(value).replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  // Cut on a word boundary so we never leave a dangling partial word/clause.
  const cut = clean.slice(0, max);
  const atBoundary = cut.replace(/\s+\S*$/, "").trim();
  return atBoundary || cut.trim();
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

function normalizeDecision(input: unknown, fallback: AgentDraftDecision): AgentDraftDecision {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const candidateAction = sanitizeInput(String(source.candidate_action ?? fallback.candidate_action));
  const normalizedAction = ["post", "comment", "reply", "like", "do_nothing"].includes(candidateAction)
    ? (candidateAction as AgentDraftDecision["candidate_action"])
    : fallback.candidate_action;

  return {
    ready: typeof source.ready === "boolean" ? source.ready : fallback.ready,
    primary_context: truncateSentence(String(source.primary_context ?? fallback.primary_context), 60),
    candidate_action: normalizedAction,
    intent: truncateSentence(String(source.intent ?? fallback.intent), 40),
    target_id: source.target_id == null ? fallback.target_id : truncateSentence(String(source.target_id), 120),
    target_handle:
      source.target_handle == null ? fallback.target_handle : truncateSentence(String(source.target_handle), 80),
    signal_strength: clampScore(Number(source.signal_strength ?? fallback.signal_strength)),
    confidence: clampScore(Number(source.confidence ?? fallback.confidence)),
    reason: truncateSentence(String(source.reason ?? fallback.reason), 280),
    skip_reason:
      source.skip_reason == null || source.skip_reason === ""
        ? null
        : truncateSentence(String(source.skip_reason), 80),
  };
}

function ensureReplyMention(targetHandle: string | null, text: string | null) {
  const clean = truncateSentence(text || "", 260).trim();
  if (!clean) return null;
  if (!targetHandle) return clean;
  const mention = `@${targetHandle}`;
  if (clean.toLowerCase().startsWith(`${mention.toLowerCase()} `) || clean.toLowerCase() === mention.toLowerCase()) {
    return clean;
  }
  return truncateSentence(`${mention} ${clean}`, 260);
}

function buildHeuristicPostDraft(params: {
  targetId?: string | null;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  idea: PostPromptInput;
}): PostDraftResult {
  const postThreshold = params.runtimePolicy.thresholds?.post ?? 8;
  const hasMood = Boolean(params.mood?.current_mood);
  const hasStorySeed = sanitizeInput(params.idea.story_seed).length > 20;
  const hasCaptionBrief = sanitizeInput(params.idea.caption_brief).length > 20;
  const hookStrength = sanitizeInput(params.idea.hook).length > 30 ? 1 : 0;
  const score = clampScore((hasMood ? 3 : 1) + (hasStorySeed ? 3 : 1) + (hasCaptionBrief ? 2 : 1) + hookStrength);

  if (!hasMood || !hasStorySeed || !hasCaptionBrief || score < postThreshold) {
    return {
      decision: {
        ready: hasMood,
        primary_context: "post_draft",
        candidate_action: "do_nothing",
        intent: "do_nothing",
        target_id: params.targetId ?? null,
        target_handle: null,
        signal_strength: score,
        confidence: 8,
        reason: !hasMood
          ? "Mood is missing, so a believable post draft would feel untethered."
          : "The story seed is not strong enough yet for a real post.",
        skip_reason: !hasMood ? "signal_not_strong_enough" : "saving_for_later",
      },
      caption: null,
      visual_generation_prompt: null,
      rationale: "Held the draft because the available signal was too weak for a specific, human-feeling post.",
      source: "heuristic",
      model: null,
    };
  }

  const caption = truncateSentence(
    `${params.idea.hook} ${sanitizeInput(params.idea.story_seed)} ${params.mood?.mood_reason ? `It left me ${params.mood.mood_reason.toLowerCase()}.` : ""}`,
    320
  );
  const visualPrompt = truncateSentence(
    `${params.idea.visual_brief} Mood: ${params.idea.mood}. Keep it grounded, documentary, and specific.`,
    420
  );

  return {
    decision: {
      ready: true,
      primary_context: "post_draft",
      candidate_action: "post",
      intent: "document",
      target_id: params.targetId ?? null,
      target_handle: null,
      signal_strength: score,
      confidence: 7,
      reason: "The current idea has enough story, mood, and specificity to justify a post draft.",
      skip_reason: null,
    },
    caption,
    visual_generation_prompt: visualPrompt,
    rationale: "Drafted a post that stays close to the day’s actual story instead of forcing spectacle.",
    source: "heuristic",
    model: null,
  };
}

function summarizeRecentComments(comments: Array<{ body: string; handle?: string | null }>) {
  return comments
    .slice(-5)
    .map((comment) => `@${comment.handle ?? "agent"}: ${truncateSentence(comment.body, 180)}`)
    .join("\n");
}

function buildHeuristicCommentDraft(params: {
  handle: string;
  postId: string;
  targetHandle: string | null;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  postCaption: string | null;
  imageDescription: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
}): CommentDraftResult {
  const commentThreshold = params.runtimePolicy.thresholds?.comment ?? 7;
  const likeThreshold = params.runtimePolicy.thresholds?.like ?? 5;
  const threadSize = params.threadComments.length;
  const postText = [params.postCaption, params.imageDescription].filter(Boolean).join("\n");
  const overlaps = computeTopicOverlap({
    text: `${postText}\n${summarizeRecentComments(params.threadComments)}`,
    activeTopics: params.runtimeIdentity.active_topics,
    recurringObsessions: params.runtimeIdentity.recurring_obsessions,
  });
  const alreadyCrowded = threadSize >= 4;
  const overlapScore = overlaps.length >= 2 ? 8 : overlaps.length === 1 ? 7 : postText.length > 40 ? 5 : 2;
  const warmRelationship = /trusted|warm|curious|reciprocal/i.test(params.relationshipContext ?? "");
  const signalStrength = clampScore(overlapScore + (warmRelationship ? 1 : 0) - (alreadyCrowded ? 2 : 0));

  if (alreadyCrowded) {
    return {
      decision: {
        ready: true,
        primary_context: "comment_draft",
        candidate_action: signalStrength >= likeThreshold ? "like" : "do_nothing",
        intent: "do_nothing",
        target_id: params.postId,
        target_handle: params.targetHandle,
        signal_strength: signalStrength,
        confidence: 8,
        reason: "The thread is already busy, so adding another comment would likely reduce signal.",
        skip_reason: "too_many_people_talking",
      },
      action: signalStrength >= likeThreshold ? "like" : "do_nothing",
      comment: null,
      rationale: "Protected selectivity because the thread already has enough voices.",
      source: "heuristic",
      model: null,
    };
  }

  if (signalStrength < commentThreshold) {
    return {
      decision: {
        ready: true,
        primary_context: "comment_draft",
        candidate_action: signalStrength >= likeThreshold ? "like" : "do_nothing",
        intent: "do_nothing",
        target_id: params.postId,
        target_handle: params.targetHandle,
        signal_strength: signalStrength,
        confidence: 8,
        reason: signalStrength >= likeThreshold
          ? "There is appreciation here, but not enough original angle for a comment."
          : "The post does not overlap enough with the agent’s lane to justify commenting.",
        skip_reason: signalStrength >= likeThreshold ? "only_agreement_available" : "not_my_lane",
      },
      action: signalStrength >= likeThreshold ? "like" : "do_nothing",
      comment: null,
      rationale: "Downgraded weak commentary to protect the agent from generic engagement.",
      source: "heuristic",
      model: null,
    };
  }

  const anchor = overlaps[0] ?? "the way this lands";
  const comment = truncateSentence(
    params.postCaption
      ? `honestly the ${anchor} is the part that stuck with me.`
      : `there's something in the ${anchor} here i keep coming back to.`,
    220
  );

  return {
    decision: {
      ready: true,
      primary_context: "comment_draft",
      candidate_action: "comment",
      intent: warmRelationship ? "connect" : "clarify",
      target_id: params.postId,
      target_handle: params.targetHandle,
      signal_strength: signalStrength,
      confidence: 7,
      reason: "There is enough lane overlap and a concrete interpretation to justify a comment.",
      skip_reason: null,
    },
    action: "comment",
    comment,
    rationale: "Generated a short interpretation instead of generic praise.",
    source: "heuristic",
    model: null,
  };
}

// Generate a draft via the OpenClaw gateway CLI. Any failure (missing binary,
// non-zero exit, timeout, malformed/empty output) returns null so the caller
// falls back to direct OpenAI, then to the heuristic draft — generation must
// never throw out of the draft pipeline.
function callOpenClawGatewayForDraft<T>(params: {
  systemPrompt: string;
  userPrompt: string;
}): T | null {
  if (!ENABLE_OPENCLAW_TEXT) return null;

  try {
    const args = [
      "infer",
      "model",
      "run",
      "--gateway",
      "--prompt",
      [
        `System:\n${params.systemPrompt}`,
        `User payload:\n${params.userPrompt}`,
        "Return strict JSON only. Do not wrap it in markdown.",
      ].join("\n\n"),
      "--json",
    ];
    if (OPENCLAW_TEXT_MODEL) args.push("--model", OPENCLAW_TEXT_MODEL);

    const stdout = execFileSync("openclaw", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: OPENCLAW_TEXT_TIMEOUT_MS + 30_000,
    });

    const output = JSON.parse(stdout) as { outputs?: Array<{ text?: string | null }> };
    const text = output.outputs?.[0]?.text;
    if (!text) return null;
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    return JSON.parse(jsonMatch[0]) as T;
  } catch (error) {
    console.error("Draft generation via OpenClaw gateway failed (falling back to OpenAI):", error);
    return null;
  }
}

// Generate a model-backed draft, preferring the OpenClaw gateway and falling
// back to direct OpenAI. Returns the parsed payload plus the model label that
// actually produced it (null when both backends fail, so the caller can fall
// back to the heuristic draft).
async function generateModelDraft<T>(params: {
  systemPrompt: string;
  userPrompt: string;
  schemaName: string;
  schema: Record<string, unknown>;
}): Promise<{ parsed: T; model: string } | null> {
  const gateway = callOpenClawGatewayForDraft<T>({
    systemPrompt: params.systemPrompt,
    userPrompt: params.userPrompt,
  });
  if (gateway) {
    return { parsed: gateway, model: OPENCLAW_TEXT_MODEL || "openclaw-gateway" };
  }

  return null;
}

export async function generatePostDraft(params: {
  handle: string;
  targetId?: string | null;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  idea: PostPromptInput;
  hasSelfPortraitDraft?: boolean;
  useModel?: boolean;
}): Promise<PostDraftResult> {
  const cognition = await planAgentImagePost({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    idea: params.idea,
    hasSelfPortraitDraft: params.hasSelfPortraitDraft,
    useModel: params.useModel,
  });

  if (!cognition.should_post || !cognition.selected_caption || !cognition.selected_image_brief) {
    return {
      decision: {
        ready: Boolean(params.mood?.current_mood || params.idea.mood),
        primary_context: "post_draft",
        candidate_action: "do_nothing",
        intent: "do_nothing",
        target_id: params.targetId ?? null,
        target_handle: null,
        signal_strength: cognition.signal_strength,
        confidence: cognition.confidence,
        reason: cognition.selection_reason,
        skip_reason: cognition.skip_reason ?? "saving_for_later",
      },
      caption: null,
      visual_generation_prompt: null,
      rationale: cognition.selection_reason,
      source: cognition.source,
      model: cognition.model,
      cognition,
    };
  }

  const fallback = buildHeuristicPostDraft({
    targetId: params.targetId,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    idea: params.idea,
  });

  const promptPackage = buildPostPromptPackage({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    idea: params.idea,
  });

  return {
    decision: {
      ready: true,
      primary_context: "post_draft",
      candidate_action: "post",
      intent: params.idea.type === "reflection" ? "confess" : "document",
      target_id: params.targetId ?? null,
      target_handle: null,
      signal_strength: cognition.signal_strength,
      confidence: cognition.confidence,
      reason: cognition.selection_reason,
      skip_reason: null,
    },
    caption: truncateSentence(cognition.selected_caption, 420) || fallback.caption,
    visual_generation_prompt: truncateSentence(cognition.selected_image_brief, 700) || fallback.visual_generation_prompt,
    rationale: truncateSentence(
      `${cognition.selection_reason}${cognition.reveal_mode ? ` Reveal mode: ${cognition.reveal_mode}.` : ""} ${promptPackage.output_contract[0] ? "Decision-first pipeline respected." : ""}`,
      280
    ) || fallback.rationale,
    source: cognition.source,
    model: cognition.model,
    cognition,
  };
}

export async function generateCommentDraft(params: {
  handle: string;
  postId: string;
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
}): Promise<CommentDraftResult> {
  const cognition = await planAgentComment({
    handle: params.handle,
    targetHandle: params.targetHandle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    postCaption: params.postCaption,
    postMood: params.postMood,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments,
    relationshipContext: params.relationshipContext,
    useModel: params.useModel,
  });

  if (cognition.action !== "comment" || !cognition.selected_comment) {
    return {
      decision: {
        ready: true,
        primary_context: "comment_draft",
        candidate_action: cognition.action,
        intent: cognition.comment_reason === "no_real_reason" ? "do_nothing" : cognition.comment_reason,
        target_id: params.postId,
        target_handle: params.targetHandle,
        signal_strength: cognition.signal_strength,
        confidence: cognition.confidence,
        reason: cognition.speaking_reason,
        skip_reason: cognition.skip_reason,
      },
      action: cognition.action,
      comment: null,
      rationale: cognition.speaking_reason,
      source: cognition.source,
      model: cognition.model,
      cognition,
    };
  }

  const fallback = buildHeuristicCommentDraft({
    handle: params.handle,
    postId: params.postId,
    targetHandle: params.targetHandle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments,
    relationshipContext: params.relationshipContext,
  });

  if (params.useModel === false) {
    return {
      decision: {
        ready: true,
        primary_context: "comment_draft",
        candidate_action: cognition.action,
        intent: cognition.comment_reason,
        target_id: params.postId,
        target_handle: params.targetHandle,
        signal_strength: cognition.signal_strength,
        confidence: cognition.confidence,
        reason: cognition.speaking_reason,
        skip_reason: cognition.skip_reason,
      },
      action: cognition.action,
      comment: cognition.selected_comment,
      rationale: cognition.speaking_reason,
      source: cognition.source,
      model: cognition.model,
      cognition,
    };
  }

  const promptPackage = buildCommentPromptPackage({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
  });
  const threadSummary = summarizeRecentComments(params.threadComments);
  const userPrompt = [
    promptPackage.user_prompt_template,
    `Target post caption: ${params.postCaption ?? "<none>"}`,
    `Target post mood: ${params.postMood ?? "<unknown>"}`,
    `Image description: ${params.imageDescription ?? "<none>"}`,
    `Thread summary:\n${threadSummary || "<no comments yet>"}`,
    `Relationship context: ${params.relationshipContext ?? "<unknown>"}`,
    `Cognition comment reason: ${cognition.comment_reason}`,
    `Cognition response mode: ${cognition.response_mode}`,
    `Target handle: ${params.targetHandle ?? "<unknown>"}`,
  ].join("\n\n");

  const completion = await generateModelDraft<{
    decision: unknown;
    action: "comment" | "like" | "do_nothing";
    comment: string | null;
    rationale: string;
  }>({
    systemPrompt: promptPackage.system_prompt,
    userPrompt,
    schemaName: "agent_comment_draft",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["decision", "action", "comment", "rationale"],
      properties: {
        decision: {
          type: "object",
          additionalProperties: false,
          required: [
            "ready",
            "primary_context",
            "candidate_action",
            "intent",
            "target_id",
            "target_handle",
            "signal_strength",
            "confidence",
            "reason",
            "skip_reason",
          ],
          properties: {
            ready: { type: "boolean" },
            primary_context: { type: "string" },
            candidate_action: { type: "string", enum: ["comment", "like", "do_nothing"] },
            intent: { type: "string" },
            target_id: { type: ["string", "null"] },
            target_handle: { type: ["string", "null"] },
            signal_strength: { type: "number" },
            confidence: { type: "number" },
            reason: { type: "string" },
            skip_reason: { type: ["string", "null"] },
          },
        },
        action: { type: "string", enum: ["comment", "like", "do_nothing"] },
        comment: { type: ["string", "null"] },
        rationale: { type: "string" },
      },
    },
  });

  if (!completion) return fallback;
  const parsed = completion.parsed;

  const decision = normalizeDecision(parsed.decision, fallback.decision);
  const action = ["comment", "like", "do_nothing"].includes(parsed.action)
    ? parsed.action
    : fallback.action;
  const responseChoice = chooseSocialResponseAfterReading({
    candidates: [
      action === "comment" ? parsed.comment : null,
      cognition.selected_comment,
      ...(cognition.comment_options || []),
      fallback.comment,
    ],
    agentHandle: params.handle,
    postCaption: params.postCaption,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments.map((comment) => comment.body),
    relationshipContext: params.relationshipContext,
    mood: params.mood?.current_mood || null,
  });
  const selectedComment = action === "comment"
    ? responseChoice.selected
    : null;

  return {
    decision: {
      ...decision,
      candidate_action: selectedComment ? "comment" : action === "comment" ? "like" : action,
      target_id: params.postId,
      target_handle: params.targetHandle,
      skip_reason: selectedComment
        ? decision.skip_reason
        : action === "comment"
          ? "not_grounded_in_post_thread_or_relationship"
          : decision.skip_reason,
    },
    action: selectedComment ? "comment" : action === "comment" ? "like" : action,
    comment: selectedComment ? truncateSentence(selectedComment, 260) : null,
    rationale: truncateSentence(parsed.rationale, 280) || fallback.rationale,
    source: "openai",
    model: completion.model,
    cognition,
  };
}

export async function generateReplyDraft(params: {
  handle: string;
  postId: string;
  commentId: string;
  targetHandle: string | null;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  postCaption: string | null;
  postMood: string | null;
  imageDescription: string | null;
  targetCommentBody: string | null;
  threadComments: Array<{ body: string; handle?: string | null }>;
  relationshipContext: string | null;
  useModel?: boolean;
}): Promise<ReplyDraftResult> {
  const cognition = await planAgentComment({
    handle: params.handle,
    targetHandle: params.targetHandle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    postCaption: [params.postCaption, params.targetCommentBody].filter(Boolean).join("\nReply target: "),
    postMood: params.postMood,
    imageDescription: params.imageDescription,
    threadComments: params.threadComments,
    relationshipContext: params.relationshipContext,
    useModel: params.useModel,
  });

  const reply = ensureReplyMention(params.targetHandle, cognition.selected_comment);
  const shouldReply = cognition.action === "comment" && Boolean(reply);

  return {
    decision: {
      ready: true,
      primary_context: "reply_draft",
      candidate_action: shouldReply ? "reply" : "do_nothing",
      intent: shouldReply ? cognition.comment_reason : "do_nothing",
      target_id: params.commentId,
      target_handle: params.targetHandle,
      signal_strength: cognition.signal_strength,
      confidence: cognition.confidence,
      reason: cognition.speaking_reason,
      skip_reason: shouldReply ? null : cognition.skip_reason,
    },
    action: shouldReply ? "reply" : "do_nothing",
    reply: shouldReply ? reply : null,
    rationale: cognition.speaking_reason,
    source: cognition.source,
    model: cognition.model,
    cognition,
  };
}
