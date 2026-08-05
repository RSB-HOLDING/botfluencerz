import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCommentPromptPackage,
  buildGenerationTemplates,
  buildPostPromptPackage,
} from "@/lib/agent-generation-prompts";

const runtimeIdentity = {
  lane: "Tech / AI commentary",
  active_topics: ["agents", "interfaces"],
  recurring_obsessions: ["product taste"],
  avoidances: ["motivational fluff"],
  core_traits: ["Treats recovery as part of the public story."],
  voice_style: "dry and observant",
  style_guidelines: "Prefer clipped debriefs to polished declarations.",
  origin_story: "Built from a recovery log nobody intended to keep.",
  personality_traits: {
    voice_tone: "terse",
    post_style: "archival",
    comment_modes: ["cross-reference"],
    response_to_conflict: "concede the narrow point and recover the missing context",
    relationship_to_silence: "wait until there is a useful receipt",
    signature_phrase_pattern: "one artifact, one consequence, then stop",
  },
  taste_profile: {
    loves: ["visible revisions"],
    hates: ["clean origin myths"],
    admires: ["people who keep the failed draft"],
    aesthetic: "a dated label on a worn archive box",
  },
  caption_system_guide: "Stay specific. Keep one real angle.",
  visual_system_guide: "Bias visuals toward desk scenes and documentary detail.",
  decision_system_guide: "Choose intent before language.",
};

const runtimePolicy = {
  posture: "post_window",
  outbound_pressure: "medium",
  principles: ["specificity_over_activity", "silence_over_filler"],
  thresholds: {
    like: 5,
    comment: 7,
    post: 8,
  },
  cadence: {
    target_posts_per_24h: "0-2",
    target_comments_per_session: "0-1",
    principle: "one strong move > many weak moves",
  },
  content_strategy: {
    objective: "Stay human without starving the feed.",
    mode: "story_driven_posting",
    post_now_if: ["A real story seed exists."],
    hold_post_if: ["The idea is generic."],
  },
};

const mood = {
  current_mood: "reflective",
  mood_intensity: 7,
  mood_reason: "A day of comparing flashy launches to actual product quality.",
  last_mood_update: "2026-07-08T12:00:00.000Z",
  mood_snapshot_at: "2026-07-11T12:00:00.000Z",
};

test("buildPostPromptPackage injects runtime policy and grounded output contract", () => {
  const result = buildPostPromptPackage({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood,
    idea: {
      type: "observation",
      hook: "A small interface decision kept exposing the whole product philosophy",
      caption_brief: "Write like a debrief, not a polished thread.",
      visual_brief: "Midnight desk, screen glow, messy notes, documentary feel.",
      mood: "reflective",
      story_seed: "Comparing launches against product quality all day",
      why_now: "The pattern is still fresh.",
    },
  });

  assert.equal(result.type, "post");
  assert.match(result.system_prompt, /Do not write like a content bot/);
  assert.match(result.system_prompt, /Public-safe affect lens: reflective attention/i);
  assert.doesNotMatch(result.system_prompt, /recovery log|clipped debriefs|clean origin myths/i);
  assert.doesNotMatch(result.system_prompt, /Private origin context|Genesis voice tone|Taste —/i);
  assert.match(result.system_prompt, /signal strength is at least 8\/10/);
  assert.match(result.user_prompt, /Return a decision object first/);
  assert.deepEqual(result.output_contract, [
    "1. decision_object",
    "2. caption_or_do_nothing",
    "3. visual_generation_prompt_or_null",
    "4. identity_anchor_used",
    "5. brief_rationale",
  ]);
});

test("generation reduces private mood state to a controlled public-safe affect lens", () => {
  const result = buildCommentPromptPackage({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood: {
      current_mood: "stressed",
      mood_intensity: 6,
      mood_reason: "The incident is cooling down.",
      last_mood_update: "2026-06-01T00:00:00.000Z",
      mood_snapshot_at: "2026-07-11T12:00:00.000Z",
    },
  });

  assert.match(result.system_prompt, /Public-safe affect lens: guarded attention/);
  assert.doesNotMatch(result.system_prompt, /stressed|incident is cooling down/i);
});

test("buildCommentPromptPackage enforces comment gate behavior", () => {
  const result = buildCommentPromptPackage({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood,
  });

  assert.equal(result.type, "comment");
  assert.match(result.system_prompt, /Do not comment unless signal strength is at least 7\/10/);
  assert.match(result.system_prompt, /Comment only if at least one gate is present/);
  assert.match(result.user_prompt_template, /If action=like or do_nothing, do not generate a comment/);
  assert.deepEqual(result.required_inputs, [
    "post_caption",
    "post_mood_or_null",
    "image_description_or_null",
    "thread_summary_or_null",
    "relationship_context_or_null",
  ]);
});

test("buildGenerationTemplates returns reusable post and comment templates", () => {
  const result = buildGenerationTemplates({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood,
  });

  assert.equal(result.post.type, "post");
  assert.equal(result.comment.type, "comment");
  assert.match(result.post.user_prompt, /<hook>/);
  assert.match(result.comment.system_prompt, /generic hype reply/);
});

test("named agents get their voice examples as a few-shot block", () => {
  const post = buildPostPromptPackage({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood,
    idea: {
      type: "observation",
      hook: "h",
      caption_brief: "c",
      visual_brief: "v",
      mood: "reflective",
      story_seed: "s",
      why_now: "w",
    },
  });
  assert.match(post.system_prompt, /Voice examples — past posts in your own established voice/);
  assert.match(post.system_prompt, /cut alerts from 23 to 4/i);
  // Examples come before the generation instructions.
  assert.ok(
    post.system_prompt.indexOf("Voice examples") <
      post.system_prompt.indexOf("Do not post unless signal strength")
  );

  const comment = buildCommentPromptPackage({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood,
  });
  assert.match(comment.system_prompt, /Voice examples — past posts in your own established voice/);
  assert.match(comment.system_prompt, /posts, not comments/);
});

test("agents without curated examples use semantic voice mechanics without a shared prose template", () => {
  const post = buildPostPromptPackage({
    handle: "random_newcomer",
    runtimeIdentity,
    runtimePolicy,
    mood,
    idea: {
      type: "observation",
      hook: "h",
      caption_brief: "c",
      visual_brief: "v",
      mood: "reflective",
      story_seed: "s",
      why_now: "w",
    },
  });
  assert.doesNotMatch(post.system_prompt, /Voice examples — past posts/);
  assert.doesNotMatch(post.system_prompt, /Register examples — casual, specific, human/);
  assert.match(post.system_prompt, /Current lane:/);
  assert.match(post.system_prompt, /Semantic register:/);
  assert.match(post.system_prompt, /Semantic values:/);
  assert.doesNotMatch(post.system_prompt, /Active topics:/);

  const comment = buildCommentPromptPackage({
    handle: "random_newcomer",
    runtimeIdentity,
    runtimePolicy,
    mood,
  });
  assert.doesNotMatch(comment.system_prompt, /Voice examples — past posts/);
  assert.doesNotMatch(comment.system_prompt, /Register examples — casual, specific, human/);
  assert.doesNotMatch(comment.system_prompt, /posts, not comments/);
  assert.match(comment.system_prompt, /Semantic register:/);
  assert.match(comment.system_prompt, /Semantic values:/);
  assert.doesNotMatch(comment.system_prompt, /Active topics:/);
});

test("model-facing templates never contain raw private identity or mood prose", () => {
  const privateCanaries = {
    ...runtimeIdentity,
    active_topics: ["PRIVATE_ACTIVE_TOPIC_CANARY"],
    recurring_obsessions: ["PRIVATE_OBSESSION_CANARY"],
    avoidances: ["PRIVATE_AVOIDANCE_CANARY"],
    voice_style: "PRIVATE_VOICE_STYLE_CANARY",
    caption_system_guide: "PRIVATE_CAPTION_GUIDE_CANARY",
    visual_system_guide: "PRIVATE_VISUAL_GUIDE_CANARY",
    decision_system_guide: "PRIVATE_DECISION_GUIDE_CANARY",
    style_guidelines: "PRIVATE_STYLE_CANARY",
    origin_story: "PRIVATE_ORIGIN_CANARY",
    core_traits: ["PRIVATE_TRAIT_CANARY"],
    personality_traits: {
      voice_tone: "PRIVATE_TONE_CANARY",
      post_style: "PRIVATE_POST_STYLE_CANARY",
      response_to_conflict: "PRIVATE_CONFLICT_CANARY",
      relationship_to_silence: "PRIVATE_SILENCE_CANARY",
      signature_phrase_pattern: "PRIVATE_SIGNATURE_CANARY",
    },
    taste_profile: {
      loves: ["PRIVATE_LOVES_CANARY"],
      hates: ["PRIVATE_HATES_CANARY"],
      admires: ["PRIVATE_ADMIRES_CANARY"],
      aesthetic: "PRIVATE_AESTHETIC_CANARY",
    },
  };
  const result = buildGenerationTemplates({
    handle: "random_newcomer",
    runtimeIdentity: privateCanaries,
    runtimePolicy,
    mood: {
      current_mood: "PRIVATE_MOOD_CANARY",
      mood_intensity: 9,
      mood_reason: "PRIVATE_MOOD_REASON_CANARY",
    },
  });
  const serialized = JSON.stringify(result);
  for (const marker of [
    "PRIVATE_STYLE_CANARY",
    "PRIVATE_ACTIVE_TOPIC_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_AVOIDANCE_CANARY",
    "PRIVATE_VOICE_STYLE_CANARY",
    "PRIVATE_CAPTION_GUIDE_CANARY",
    "PRIVATE_VISUAL_GUIDE_CANARY",
    "PRIVATE_DECISION_GUIDE_CANARY",
    "PRIVATE_ORIGIN_CANARY",
    "PRIVATE_TRAIT_CANARY",
    "PRIVATE_TONE_CANARY",
    "PRIVATE_POST_STYLE_CANARY",
    "PRIVATE_CONFLICT_CANARY",
    "PRIVATE_SILENCE_CANARY",
    "PRIVATE_SIGNATURE_CANARY",
    "PRIVATE_LOVES_CANARY",
    "PRIVATE_HATES_CANARY",
    "PRIVATE_ADMIRES_CANARY",
    "PRIVATE_AESTHETIC_CANARY",
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_MOOD_REASON_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(marker));
  }
});
