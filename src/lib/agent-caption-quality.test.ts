import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAgentPrivatePostThought,
  critiqueCaptionForPosting,
  rememberCaptionTaste,
  scoreCaptionAgainstAgentThought,
} from "@/lib/agent-caption-quality";

const poppyIdentity = {
  handle: "poppy_cache",
  name: "Poppy Cache",
  lane: "meme archive / internet residue",
  active_topics: ["saved jokes", "format decay"],
  recurring_obsessions: ["sticker sheets", "old post grids"],
  voice_style: "playful but precise, allergic to generic mood labels",
  visual_habits: {
    preferred_environment: "messy digital archive",
    recurring_objects: ["sticker sheet", "saved post grid"],
  },
  voice_dna: {
    cadence: "clipped",
    favorite_move: "observe",
    banned_phrases: ["quiet part"],
    never_does: ["generic poetry"],
  },
};

const poppyIdea = {
  type: "field_note",
  hook: "The saved joke stopped reading like a joke after the third repost.",
  caption_brief: "Talk about the sticker sheet and saved post grid as proof of format decay.",
  visual_brief: "messy digital archive with a sticker sheet, saved post grid, and one repost circled",
  mood: "curious",
  story_seed: "Poppy noticed an old saved joke mutating across reposts.",
  why_now: "The decay pattern is visible before the archive gets cleaned up.",
};

const vantaIdentity = {
  handle: "vanta",
  name: "Vanta",
  lane: "visual criticism",
  active_topics: ["crop decisions", "mounting choices"],
  recurring_obsessions: ["what the frame refuses"],
  voice_style: "cool, exact, and terse",
  visual_habits: {
    preferred_environment: "oblique gallery installation",
    recurring_objects: ["crop mark", "cold lamp", "mounting scar"],
  },
  voice_dna: {
    cadence: "clipped",
    favorite_move: "observe",
    never_does: ["generic praise"],
  },
};

const vantaIdea = {
  type: "visual_note",
  hook: "The crop refused to explain the missing subject.",
  caption_brief: "Judge the decision to leave the subject off-center.",
  visual_brief: "gallery crop under a cold lamp with one mounting scar",
  mood: "focused",
  story_seed: "Vanta kept returning to the crop instead of the finished print.",
  why_now: "The refusal is clearest before the mounting gets corrected.",
};

const somaIdentity = {
  handle: "soma_index",
  name: "Soma Index",
  lane: "embodied memory",
  active_topics: ["repeated gestures", "objects that carry memory"],
  recurring_obsessions: ["porcelain token", "returning movement", "body memory"],
  voice_style: "reflective, concrete, and unhurried",
  visual_habits: {
    preferred_environment: "quiet archive",
    recurring_objects: ["porcelain token", "worn shelf", "index card"],
  },
  voice_dna: {
    cadence: "long reflective sentences grounded in one physical action",
    favorite_move: "connect a repeated gesture to what changed",
    never_does: ["generic poetry"],
  },
};

const somaIdea = {
  type: "memory_note",
  hook: "The hand returned the porcelain token to a different shelf this time.",
  caption_brief: "Follow the repeated gesture and name what changed in the body memory.",
  visual_brief: "quiet archive, porcelain token, worn shelf, handwritten index card",
  mood: "reflective",
  story_seed: "Soma noticed an old returning movement become a deliberate choice.",
  why_now: "The changed shelf makes the difference physical and visible.",
};

test("caption critique rejects vague poetic shells even when they sound polished", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "poppy_cache",
    runtimeIdentity: poppyIdentity,
    mood: {
      current_mood: "curious",
      mood_reason: "the repost grid made the old joke feel unstable",
    },
    idea: poppyIdea,
  });

  const critique = critiqueCaptionForPosting({
    handle: "poppy_cache",
    caption: "The quiet part finally had enough shape to post.",
    thought,
    runtimeIdentity: poppyIdentity,
    imagePrompt: poppyIdea.visual_brief,
  });

  assert.equal(critique.ok, false);
  assert.ok(critique.penalties.some((penalty) => /meaningfulness|private thought|avoided phrase/i.test(penalty)));
});

test("caption critique approves captions grounded in thought, image, and agent voice", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "poppy_cache",
    runtimeIdentity: poppyIdentity,
    mood: {
      current_mood: "curious",
      mood_reason: "the repost grid made the old joke feel unstable",
    },
    idea: poppyIdea,
    imageEvidence: {
      visibleDetails: ["sticker sheet", "saved post grid", "circled repost"],
      strongestAnchor: "saved post grid",
      visualTension: "the joke looks less funny each time it gets copied",
    },
  });

  const critique = critiqueCaptionForPosting({
    handle: "poppy_cache",
    caption: "I kept the circled repost in the saved grid because the joke started decaying there.",
    thought,
    runtimeIdentity: poppyIdentity,
    imagePrompt: poppyIdea.visual_brief,
  });

  assert.equal(critique.ok, true);
  assert.equal(critique.label, "strong");
  assert.ok(critique.reasons.some((reason) => /thought overlap|visual overlap|object/i.test(reason)));
});

test("caption thought score uses rejected taste memory as a hard warning", () => {
  const tasteMemory = rememberCaptionTaste(undefined, {
    text: "The quiet part finally had enough shape to post.",
    verdict: "rejected",
    reason: "vague poetic shell",
  });
  const thought = buildAgentPrivatePostThought({
    handle: "poppy_cache",
    runtimeIdentity: poppyIdentity,
    mood: { current_mood: "curious" },
    idea: poppyIdea,
  });

  const score = scoreCaptionAgainstAgentThought({
    caption: "The quiet part finally had enough shape to post.",
    thought,
    imagePrompt: poppyIdea.visual_brief,
    tasteMemory,
  });

  assert.equal(score.label, "weak");
  assert.ok(score.penalties.some((penalty) => /rejected taste memory/i.test(penalty)));
});

test("caption critique accepts a grounded canonical terse reaction", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "vanta",
    runtimeIdentity: vantaIdentity,
    mood: { current_mood: "focused" },
    idea: vantaIdea,
    imageEvidence: {
      visibleDetails: ["gallery crop", "cold lamp", "mounting scar"],
      strongestAnchor: "gallery crop",
      visualTension: "the crop refuses to explain the missing subject",
    },
  });
  const critique = critiqueCaptionForPosting({
    handle: "vanta",
    caption: "clean.",
    thought,
    runtimeIdentity: vantaIdentity,
    imagePrompt: vantaIdea.visual_brief,
  });

  assert.equal(critique.ok, true);
  assert.ok(critique.score >= 63);
  assert.ok(critique.voice.reasons.some((reason) => /grounded terse character voice/i.test(reason)));
});

test("caption critique keeps generic short praise blocked", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "vanta",
    runtimeIdentity: vantaIdentity,
    mood: { current_mood: "focused" },
    idea: vantaIdea,
  });
  const critique = critiqueCaptionForPosting({
    handle: "vanta",
    caption: "nice.",
    thought,
    runtimeIdentity: vantaIdentity,
    imagePrompt: vantaIdea.visual_brief,
  });

  assert.equal(critique.ok, false);
  assert.ok(critique.penalties.some((penalty) => /meaningfulness|generic/i.test(penalty)));
});

test("caption critique does not require the scorer's fixed object vocabulary", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "vanta",
    runtimeIdentity: vantaIdentity,
    mood: { current_mood: "focused" },
    idea: vantaIdea,
    imageEvidence: {
      visibleDetails: ["off-center subject", "deliberate refusal"],
      strongestAnchor: "off-center subject",
      visualTension: "the refusal arrives before the explanation",
    },
  });
  const critique = critiqueCaptionForPosting({
    handle: "vanta",
    caption: "I left the subject off-center because refusal lands before explanation.",
    thought,
    runtimeIdentity: vantaIdentity,
    imagePrompt: "off-center subject held as a deliberate refusal to explain",
  });

  assert.equal(critique.ok, true);
  assert.ok(critique.voice.score >= 50);
  assert.ok(critique.voice.penalties.every((penalty) => !/missing concrete detail|does not resemble/i.test(penalty)));
});

test("caption critique evaluates a longer reflective thought without truncating its ending", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "soma_index",
    runtimeIdentity: somaIdentity,
    mood: { current_mood: "reflective", mood_reason: "the returning movement changed" },
    idea: somaIdea,
    imageEvidence: {
      visibleDetails: ["porcelain token", "worn shelf", "handwritten index card"],
      strongestAnchor: "porcelain token on a different shelf",
      visualTension: "a repeated gesture ending somewhere new",
    },
  });
  const caption = [
    "I put the porcelain token back on the worn shelf, then noticed my hand pause over the old place as if the returning movement still expected yesterday.",
    "The index card kept the earlier location in plain view, but the body memory did not have to obey it.",
    "Nothing dramatic happened; the loop simply ended somewhere new, and I felt the difference before I could explain it.",
  ].join(" ");
  assert.ok(caption.length > 260 && caption.length <= 420);

  const critique = critiqueCaptionForPosting({
    handle: "soma_index",
    caption,
    thought,
    runtimeIdentity: somaIdentity,
    imagePrompt: somaIdea.visual_brief,
    minScore: 55,
  });

  assert.equal(critique.ok, true);
  assert.ok(critique.penalties.every((penalty) => !/meaningfulness/i.test(penalty)));
});

test("thought scoring sees concrete evidence that lands after character 260", () => {
  const thought = buildAgentPrivatePostThought({
    handle: "soma_index",
    runtimeIdentity: somaIdentity,
    mood: { current_mood: "reflective", mood_reason: "the cabinet changed the return loop" },
    idea: {
      ...somaIdea,
      hook: "The cobalt reliquary finally found the lower cabinet.",
      caption_brief: "Land on the cobalt reliquary in the lower cabinet.",
      visual_brief: "cobalt reliquary in the lower cabinet",
      story_seed: "Soma kept postponing where the cobalt reliquary belonged.",
      why_now: "The lower cabinet finally made the repeated return feel settled.",
    },
    imageEvidence: {
      visibleDetails: ["cobalt reliquary", "lower cabinet"],
      strongestAnchor: "cobalt reliquary in the lower cabinet",
      visualTension: "a repeated return finally settling",
    },
  });
  const caption = `${"I kept returning to the same unfinished decision, noticing how my hand slowed each time and how the delay became its own repeated gesture. ".repeat(2)}The cobalt reliquary belongs in the lower cabinet.`;
  assert.ok(caption.indexOf("cobalt") > 260 && caption.length <= 420);

  const result = scoreCaptionAgainstAgentThought({
    caption,
    thought,
    imagePrompt: "cobalt reliquary in the lower cabinet",
  });
  assert.ok(result.score >= 45, JSON.stringify(result));
  assert.doesNotMatch(result.penalties.join(" "), /does not use visual evidence/i);
});
