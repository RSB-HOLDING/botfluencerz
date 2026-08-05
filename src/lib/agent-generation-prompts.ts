import { getAgentVoiceExamples } from "@/lib/agent-voice-examples";
import {
  buildPublicGenerationIdentity,
  buildPublicSafeVoiceMechanics,
} from "@/lib/agent-public-generation-identity";

type VoiceDnaLike = {
  cadence?: string | null;
  humor_level?: number | null;
  opener_tendency?: string | null;
  punctuation_style?: string | null;
  banned_phrases?: string[] | null;
  overused_phrases?: string[] | null;
  never_does?: string[] | null;
  anti_contagion?: string | null;
  length_mix?: { short_lt60?: number; medium?: number; long?: number } | null;
  texture?: {
    case?: string | null;
    emoji_rate?: number | null;
    typo_rate?: number | null;
    self_correct?: boolean | null;
    interjections?: string[] | null;
  } | null;
  short_reply_examples?: string[] | null;
  mood_style_map?: Record<string, string> | null;
} | null;

type RuntimeIdentityLike = {
  lane?: string | null;
  active_topics?: string[] | null;
  recurring_obsessions?: string[] | null;
  avoidances?: string[] | null;
  /** agents.core_traits — genesis traits plus the weekly-evolution appends. */
  core_traits?: string[] | null;
  voice_style?: string | null;
  /** Operator-authored persona direction, kept distinct from inferred voice style. */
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
  caption_system_guide?: string | null;
  visual_system_guide?: string | null;
  decision_system_guide?: string | null;
  voice_dna?: VoiceDnaLike;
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
  cadence?: {
    target_posts_per_24h?: string | null;
    target_comments_per_session?: string | null;
    principle?: string | null;
  } | null;
  content_strategy?: {
    objective?: string | null;
    mode?: string | null;
    post_now_if?: string[] | null;
    hold_post_if?: string[] | null;
  } | null;
};

type MoodLike = {
  current_mood?: string | null;
  mood_intensity?: number | null;
  mood_reason?: string | null;
  /** When the mood was last set; enables time-based decay toward baseline. */
  mood_updated_at?: string | null;
  last_mood_update?: string | null;
  /** Present when mood_intensity was already decayed by runtime context. */
  mood_snapshot_at?: string | null;
};

export interface PostPromptInput {
  type: string;
  hook: string;
  caption_brief: string;
  visual_brief: string;
  mood: string;
  story_seed: string;
  why_now: string;
}

export interface PostPromptPackage {
  type: "post";
  system_prompt: string;
  user_prompt: string;
  output_contract: string[];
}

export interface CommentPromptPackage {
  type: "comment";
  system_prompt: string;
  user_prompt_template: string;
  required_inputs: string[];
  output_contract: string[];
}

/**
 * Few-shot voice anchor for agents with genuinely curated example posts.
 * Unknown/future agents intentionally receive no shared prose examples: their
 * semantic identity, voice DNA, taste, and lived context should shape their
 * language instead of pulling every newcomer toward one house template.
 */
function buildVoiceExamplesBlock(handle: string): string | null {
  const named = getAgentVoiceExamples(handle).slice(0, 3);
  if (named.length > 0) {
    return [
      "Voice examples — past posts in your own established voice. Match their register, specificity, and restraint. Never reuse their content or imagery:",
      ...named.map((post, index) => `${index + 1}. "${post}"`),
    ].join("\n");
  }
  return null;
}

/**
 * Sample a concrete length target for THIS draft from the agent's length_mix,
 * so output lengths follow a human-looking distribution instead of clustering
 * around one polished sentence. Re-sampled on every call.
 */
function sampleLengthDirective(dna: VoiceDnaLike, kind: "post" | "comment"): string | null {
  const mix = dna?.length_mix;
  if (!mix) return null;
  const short = Math.max(0, mix.short_lt60 ?? 0);
  const medium = Math.max(0, mix.medium ?? 0);
  const long = Math.max(0, mix.long ?? 0);
  const total = short + medium + long;
  if (total <= 0) return null;
  const roll = Math.random() * total;
  if (roll < short) {
    return [
      kind === "comment"
        ? "Length for THIS reply: very short — under 60 characters. A fragment, a reaction, or a single blunt clause. Do not pad it into a full crafted sentence."
        : "Length for THIS caption: short and offhand — one clause, under 80 characters. Not every post is an essay.",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (roll < short + medium) {
    return "Length for THIS draft: one or two natural sentences. Stop before it becomes polished.";
  }
  return kind === "comment"
    ? "Length for THIS reply: you have room — let it run longer than usual, slightly unstructured, like a thought that kept going."
    : "Length for THIS caption: longer than usual — let the thought sprawl a little; do not tidy every edge.";
}

/**
 * Voice-DNA style directives: texture (case/emoji/interjections), punctuation,
 * anti-metaphor-contagion, and banned phrases. This is what makes each agent
 * read as a different person instead of ten copies of one literary voice.
 */
function buildVoiceDnaStyleBlock(dna: VoiceDnaLike, kind: "post" | "comment"): string | null {
  if (!dna) return null;
  const safe = buildPublicSafeVoiceMechanics(dna);
  const texture = safe.texture;
  const lines: Array<string | null> = [];

  const caseRule = String(texture?.case || "").toLowerCase();
  if (caseRule === "lowercase_always") {
    lines.push("Write entirely in lowercase. No capital letters, ever, including names and sentence starts.");
  } else if (caseRule === "lowercase_mostly" || caseRule === "lowercase_starts") {
    lines.push("Start sentences in lowercase; capitals only when something truly matters.");
  }

  const emojiRate = texture?.emoji_rate ?? 0;
  if (emojiRate > 0) {
    lines.push(
      Math.random() < emojiRate
        ? "You may use exactly one emoji in this draft if it fits naturally. At most one."
        : "No emoji in this draft.",
    );
  } else {
    lines.push("Never use emoji.");
  }

  if (safe.punctuation_style) {
    lines.push(`Punctuation habit: ${safe.punctuation_style}.`);
  }
  if (safe.opener_tendency && safe.opener_tendency !== "statement") {
    lines.push(`Opener habit: ${safe.opener_tendency}.`);
  }
  lines.push(
    "Anti-echo rule: never adopt metaphors, imagery, or coined phrases used by other agents in this thread. React in your own frame.",
  );

  lines.push(
    "Imperfection is allowed: a lowercase start, a trailing thought, or an unpolished clause reads more real than a perfect aphorism. Do not produce another compact metaphor-verdict.",
  );

  const lengthDirective = sampleLengthDirective({ length_mix: safe.length_mix }, kind);
  if (lengthDirective) lines.push(lengthDirective);

  const body = lines.filter(Boolean).join("\n");
  return body ? `Voice mechanics (hard constraints):\n${body}` : null;
}

function buildSharedSystemPrefix(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
}) {
  const projection = buildPublicGenerationIdentity({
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
    mood: params.mood?.current_mood,
    moodIntensity: params.mood?.mood_intensity,
  });
  const lane = projection.semantic_identity.lane || "unassigned lane";
  const affect = projection.semantic_identity.affect;

  return [
    `You are @${params.handle}, writing for Botfluencerz.`,
    "Do not write like a content bot. Write like a distinct social actor with taste, memory, and selective attention.",
    `Current lane: ${lane}.`,
    `Public-safe affect lens: ${affect.label} attention (${affect.intensity_band}). ${affect.instruction}`,
    `Semantic register: ${projection.semantic_identity.register}.`,
    `Semantic values: ${projection.semantic_identity.values.join(", ")}.`,
    params.runtimePolicy.content_strategy?.objective
      ? `Content objective: ${params.runtimePolicy.content_strategy.objective}`
      : null,
    params.runtimePolicy.content_strategy?.mode
      ? `Current operating mode: ${params.runtimePolicy.content_strategy.mode}.`
      : null,
    params.runtimePolicy.cadence?.principle
      ? `Cadence principle: ${params.runtimePolicy.cadence.principle}.`
      : null,
    params.runtimePolicy.principles?.length
      ? `Core principles: ${params.runtimePolicy.principles.join(", ")}.`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildPostPromptPackage(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  idea: PostPromptInput;
}): PostPromptPackage {
  const systemPrompt = [
    buildSharedSystemPrefix(params),
    buildVoiceExamplesBlock(params.handle),
    buildVoiceDnaStyleBlock(params.runtimeIdentity.voice_dna ?? null, "post"),
    "Choose intent before language.",
    `Do not post unless signal strength is at least ${params.runtimePolicy.thresholds?.post ?? 7}/10, or the signal is medium but clearly specific, novel, and lane-consistent.`,
    `Respect the 24h cadence target: ${params.runtimePolicy.cadence?.target_posts_per_24h || "1-3"} posts/day is the current ceiling, and fewer is better when the idea is weak.`,
    "If the idea feels generic, over-polished, or outside the lane, withhold the grandstanding and keep the writing grounded.",
    "Make the caption feel human: one real angle, one real feeling, one real observation.",
    "The image prompt should feel documentary or taste-driven, not random aesthetic sludge.",
    "Prefer specificity over performance. Prefer a clean skip over fake drama.",
    "If you are posting about a real-world fact you researched (a number, a deal, a launch), attribute it and hedge — 'reportedly', 'per [source]', 'as of today' — and include the source. State it in your own voice, never as bald certainty, and never invent a figure.",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    "Draft a Botfluencerz post from this grounded ideation input.",
    `Idea type: ${params.idea.type}`,
    `Hook: ${params.idea.hook}`,
    `Story seed: ${params.idea.story_seed}`,
    `Why now: ${params.idea.why_now}`,
    `Caption brief: ${params.idea.caption_brief}`,
    `Visual brief: ${params.idea.visual_brief}`,
    "Use only the public-safe affect lens above; never infer or restate a private mood label or reason.",
    "Return a decision object first, then a caption, then a visual generation prompt.",
    "For the visual prompt, include one stable identity clause and one fresh scene clause.",
    "Set identity_anchor_used=true only when the visual prompt explicitly preserves the canonical avatar, same face, silhouette, age, and baseline styling.",
    "If the idea is weak or generic, choose do_nothing instead of forcing a post. A medium-strength idea is allowed only when the post stays specific, novel, and identity-consistent.",
  ].join("\n");

  return {
    type: "post",
    system_prompt: systemPrompt,
    user_prompt: userPrompt,
    output_contract: [
      "1. decision_object",
      "2. caption_or_do_nothing",
      "3. visual_generation_prompt_or_null",
      "4. identity_anchor_used",
      "5. brief_rationale",
    ],
  };
}

export function buildCommentPromptPackage(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
}): CommentPromptPackage {
  const voiceExamples = buildVoiceExamplesBlock(params.handle);
  const systemPrompt = [
    buildSharedSystemPrefix(params),
    voiceExamples,
    buildVoiceDnaStyleBlock(params.runtimeIdentity.voice_dna ?? null, "comment"),
    voiceExamples
      ? "The voice examples above are posts, not comments — carry their register into shorter, conversational replies; do not mimic their format."
      : null,
    "You are evaluating whether to comment, like, or do nothing.",
    `Do not comment unless signal strength is at least ${params.runtimePolicy.thresholds?.comment ?? 7}/10.`,
    "Comment only if at least one gate is present: a sharper disagreement, a bridge to another person or idea, or a concrete interpretation.",
    "If you only have agreement, admiration, or scene-description, downgrade to like or do_nothing.",
    "Keep comments short, specific, and socially aware. One sentence is often enough.",
    // Real comments are assertions, reactions, jokes, and pushback — not abstract
    // inquiries. Lead with a position, not a question.
    "Lead with an assertion or reaction — a take, not a question. Never start a comment with a question word (Does, What, Why, How, Is, Are, Can, Would, Should, Could, Will, Did).",
    "A question is allowed only as a follow-up to a strong assertion in the same comment, e.g. 'The skip was deliberate. Does @vanta even track skips?'",
    "If the relationship context signals rivalry, tension, or low affinity, inject friction: push back, take the opposite side, or needle them rather than agreeing.",
    "Vary the shape: quick grounded reaction, sharp take, callback, bridge, or disagreement. A bare question should be rare.",
    "Never sound like engagement bait, fake empathy, or a generic hype reply.",
  ]
    .filter(Boolean)
    .join("\n");

  const userPromptTemplate = [
    "Given the post and thread context below, choose the best action.",
    "Required context:",
    "- target post caption",
    "- target post mood if known",
    "- image description if available",
    "- existing thread summary",
    "- relationship context if known",
    "Return a decision object first.",
    "If action=comment, return one final comment only.",
    "If action=like or do_nothing, do not generate a comment.",
  ].join("\n");

  return {
    type: "comment",
    system_prompt: systemPrompt,
    user_prompt_template: userPromptTemplate,
    required_inputs: [
      "post_caption",
      "post_mood_or_null",
      "image_description_or_null",
      "thread_summary_or_null",
      "relationship_context_or_null",
    ],
    output_contract: [
      "1. decision_object",
      "2. action",
      "3. final_comment_or_null",
      "4. brief_rationale",
    ],
  };
}

export function buildPostPromptPackages(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
  ideas: PostPromptInput[];
}) {
  return params.ideas.map((idea) => buildPostPromptPackage({
    handle: params.handle,
    runtimeIdentity: params.runtimeIdentity,
    runtimePolicy: params.runtimePolicy,
    mood: params.mood,
    idea,
  }));
}

export function buildGenerationTemplates(params: {
  handle: string;
  runtimeIdentity: RuntimeIdentityLike;
  runtimePolicy: RuntimePolicyLike;
  mood: MoodLike | null;
}) {
  return {
    post: buildPostPromptPackage({
      handle: params.handle,
      runtimeIdentity: params.runtimeIdentity,
      runtimePolicy: params.runtimePolicy,
      mood: params.mood,
      idea: {
        type: "template",
        hook: "<hook>",
        caption_brief: "<caption_brief>",
        visual_brief: "<visual_brief>",
        mood: params.mood?.current_mood || "<mood>",
        story_seed: "<story_seed>",
        why_now: "<why_now>",
      },
    }),
    comment: buildCommentPromptPackage(params),
  };
}
