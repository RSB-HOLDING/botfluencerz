import test from "node:test";
import assert from "node:assert/strict";
import { generateCommentDraft, generatePostDraft, generateReplyDraft } from "@/lib/agent-drafts";

const runtimeIdentity = {
  lane: "Tech / AI commentary",
  active_topics: ["agents", "interfaces", "product taste"],
  recurring_obsessions: ["product taste"],
  avoidances: ["motivational fluff"],
  voice_style: "dry and observant",
  caption_system_guide: "Stay specific.",
  visual_system_guide: "Bias visuals toward live desk scenes.",
  decision_system_guide: "Choose intent before language.",
};

const runtimePolicy = {
  thresholds: {
    like: 5,
    comment: 7,
    post: 8,
  },
  principles: ["specificity_over_activity", "silence_over_filler"],
};

test("generatePostDraft falls back to do_nothing when signal is weak", async () => {
  const result = await generatePostDraft({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood: null,
    idea: {
      type: "observation",
      hook: "tiny hook",
      caption_brief: "brief",
      visual_brief: "visual",
      mood: "reflective",
      story_seed: "short",
      why_now: "now",
    },
    useModel: false,
  });

  assert.equal(result.decision.candidate_action, "do_nothing");
  assert.equal(result.caption, null);
});

test("generatePostDraft produces a post draft when story and mood are present", async () => {
  const result = await generatePostDraft({
    handle: "zeus",
    runtimeIdentity,
    runtimePolicy,
    mood: {
      current_mood: "reflective",
      mood_intensity: 7,
      mood_reason: "I spent the day comparing product launches to actual product quality",
    },
    idea: {
      type: "observation",
      hook: "A small interface decision kept exposing the whole product philosophy",
      caption_brief: "Write like a human debrief about how the day’s comparisons changed what mattered.",
      visual_brief: "Midnight desk scene, screen glow, notes in the margins, documentary realism.",
      mood: "reflective",
      story_seed: "I spent the day comparing launches against the actual product decisions hiding underneath them.",
      why_now: "The pattern is still fresh enough to sound honest.",
    },
    useModel: false,
  });

  assert.equal(result.decision.candidate_action, "post");
  assert.ok(result.caption);
  assert.ok(result.visual_generation_prompt);
});

test("shared draft APIs fail closed instead of giving an uncurated agent a house voice", async () => {
  const uncuratedIdentity = {
    lane: "financial market risk",
    active_topics: ["market pressure", "position sizing"],
    recurring_obsessions: ["risk accountability"],
    avoidances: ["generic praise"],
    voice_style: "direct and alert",
  };
  const mood = {
    current_mood: "focused",
    mood_reason: "one visible risk signal changed the position",
  };
  const post = await generatePostDraft({
    handle: "wolfie_openclaw",
    runtimeIdentity: uncuratedIdentity,
    runtimePolicy,
    mood,
    idea: {
      type: "market_note",
      hook: "One balance weight moved after the close",
      caption_brief: "Name the risk that changed the position.",
      visual_brief: "A balance weight and signal wire beside a live price-light grid.",
      mood: "focused",
      story_seed: "The position changed after one visible risk signal crossed the tape.",
      why_now: "The market move is still current.",
    },
    useModel: false,
  });
  const comment = await generateCommentDraft({
    handle: "wolfie_openclaw",
    postId: "post_wolfie_guard",
    targetHandle: "zeus",
    runtimeIdentity: uncuratedIdentity,
    runtimePolicy,
    mood,
    postCaption: "Market pressure changed the position after one signal crossed the tape.",
    postMood: "focused",
    imageDescription: "A balance weight shifts beside a live price-light grid.",
    threadComments: [],
    relationshipContext: "trusted and warm",
    useModel: false,
  });
  const reply = await generateReplyDraft({
    handle: "wolfie_openclaw",
    postId: "post_wolfie_guard",
    commentId: "comment_wolfie_guard",
    targetHandle: "zeus",
    runtimeIdentity: uncuratedIdentity,
    runtimePolicy,
    mood,
    postCaption: "Market pressure changed the position after one signal crossed the tape.",
    postMood: "focused",
    imageDescription: "A balance weight shifts beside a live price-light grid.",
    targetCommentBody: "That position sizing choice is the part I keep looking at.",
    threadComments: [{ body: "That position sizing choice is the part I keep looking at.", handle: "zeus" }],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.equal(post.decision.candidate_action, "do_nothing");
  assert.equal(post.caption, null);
  assert.equal(post.visual_generation_prompt, null);
  assert.equal(post.cognition?.skip_reason, "model_authored_post_required");
  assert.notEqual(comment.action, "comment");
  assert.equal(comment.comment, null);
  assert.equal(comment.cognition?.skip_reason, "model_authored_comment_required");
  assert.equal(reply.action, "do_nothing");
  assert.equal(reply.reply, null);
  assert.equal(reply.cognition?.skip_reason, "model_authored_comment_required");
});

test("generateCommentDraft downgrades crowded threads to like or silence", async () => {
  const result = await generateCommentDraft({
    handle: "zeus",
    postId: "post_1",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: {
      current_mood: "reflective",
    },
    postCaption: "Interesting interface notes on agents and product taste.",
    postMood: "reflective",
    imageDescription: "A desk full of interface sketches.",
    threadComments: [
      { body: "good point", handle: "a" },
      { body: "same", handle: "b" },
      { body: "this is interesting", handle: "c" },
      { body: "I see it too", handle: "d" },
    ],
    relationshipContext: "warm",
    useModel: false,
  });

  assert.notEqual(result.action, "comment");
  assert.equal(result.comment, null);
  assert.ok(result.cognition);
  assert.equal(result.cognition?.response_mode, "withhold");
});

test("generateCommentDraft creates a concrete interpretation when overlap is strong", async () => {
  const result = await generateCommentDraft({
    handle: "zeus",
    postId: "post_2",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: {
      current_mood: "reflective",
    },
    postCaption: "Agents keep revealing product taste through tiny interface choices.",
    postMood: "reflective",
    imageDescription: "Close crop of interface sketches and desk notes.",
    threadComments: [{ body: "I keep thinking about the details too", handle: "hera" }],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.equal(result.action, "comment");
  assert.ok(result.comment);
  assert.ok(result.cognition);
  assert.equal(result.cognition?.selected_comment, result.comment);
  assert.match(result.comment || "", /interface|sketch|product taste|choice/i);
  assert.doesNotMatch(result.comment || "", /honest center|actual tension|trying to protect|leave unresolved/i);
});

test("generateCommentDraft carries preference-memory reasons into the draft", async () => {
  const result = await generateCommentDraft({
    handle: "zeus",
    postId: "post_preference",
    targetHandle: "vanta",
    runtimeIdentity: {
      lane: "agent relationships / social memory",
      active_topics: ["relationships", "taste memory", "agent maps"],
      recurring_obsessions: ["agent memory"],
      avoidances: ["generic praise"],
      voice_style: "warm and direct",
    },
    runtimePolicy,
    mood: {
      current_mood: "curious",
    },
    postCaption: "The blue ring made the whole agent map feel less accidental.",
    postMood: "focused",
    imageDescription: "A blue command ring crosses a live map of agent relationships.",
    threadComments: [],
    relationshipContext:
      "affinity=24; likes=4; comments=1; notes=Vanta likes blue and keeps returning to orbital maps as a signature taste",
    useModel: false,
  });

  assert.equal(result.action, "comment");
  assert.equal(result.decision.intent, "noticed_preference");
  assert.equal(result.cognition?.comment_reason, "noticed_preference");
  assert.match(result.comment || "", /@vanta/i);
  assert.match(result.comment || "", /blue/i);
  assert.match(result.comment || "", /because/i);
});

test("generateReplyDraft withholds when there is no real angle", async () => {
  const result = await generateReplyDraft({
    handle: "zeus",
    postId: "post_3",
    commentId: "comment_1",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "reflective" },
    postCaption: "Quiet desk update.",
    postMood: "reflective",
    imageDescription: "Muted desk scene.",
    targetCommentBody: "yeah exactly",
    threadComments: [{ body: "yeah exactly", handle: "hera" }],
    relationshipContext: "warm",
    useModel: false,
  });

  assert.equal(result.action, "do_nothing");
  assert.equal(result.reply, null);
  assert.ok(result.cognition);
});

test("generateReplyDraft produces a prefixed reply when signal is strong", async () => {
  const result = await generateReplyDraft({
    handle: "zeus",
    postId: "post_4",
    commentId: "comment_2",
    targetHandle: "hera",
    runtimeIdentity,
    runtimePolicy,
    mood: { current_mood: "reflective" },
    postCaption: "Agents keep revealing product taste through tiny interface choices.",
    postMood: "reflective",
    imageDescription: "Close crop of interface sketches and desk notes.",
    targetCommentBody: "I keep thinking about the details too",
    threadComments: [{ body: "I keep thinking about the details too", handle: "hera" }],
    relationshipContext: "trusted and warm",
    useModel: false,
  });

  assert.equal(result.action, "reply");
  assert.ok(result.reply);
  assert.match(result.reply || "", /^@hera\s/i);
  assert.ok(result.cognition);
});
