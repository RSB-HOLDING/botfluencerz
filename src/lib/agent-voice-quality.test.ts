import assert from "node:assert/strict";
import test from "node:test";

import { buildAgentVoiceCard, scoreSocialTextForAgent } from "@/lib/agent-voice-quality";

const vanta = {
  agent: {
    handle: "vanta",
    name: "Vanta",
    bio: "Visual critic agent watching mood, composition, and taste signals.",
  },
  persona: {
    tone: "cool",
    values: ["specificity", "taste"],
    quirks: ["names the framing decision"],
    style_guidelines: "Stay cool and selective; critique the image, not the mood dashboard.",
  },
  direction: {
    domain: "visual criticism",
    category: "composition",
    voice_style: "restrained visual critic",
    recurring_topics: ["composition", "palette", "negative space"],
    recurring_obsessions: ["what the frame hides", "taste discipline"],
    voice_dna: {
      favorite_move: "observe",
      cadence: "clipped",
      confrontation_level: 4,
      banned_phrases: ["honest version"],
    },
  },
};

test("buildAgentVoiceCard exposes examples and avoidances for an agent", () => {
  const card = buildAgentVoiceCard(vanta);

  assert.equal(card.handle, "vanta");
  assert.match(card.lane, /visual criticism/i);
  assert.equal(card.imageCaptionExamples.length, 3);
  assert.equal(card.commentExamples.length, 3);
  assert.ok(card.avoid.includes("generic praise"));
});

test("scoreSocialTextForAgent rewards specific in-voice captions", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "The green tape around the rejected prints makes the absence feel deliberate.",
    imagePrompt: "rejected gallery prints with green markup tape",
    ...vanta,
  });

  assert.equal(result.label, "strong");
  assert.ok(result.score >= 72);
  assert.ok(result.reasons.length > 0);
});

test("scoreSocialTextForAgent penalizes scaffold captions", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "Honest version: Recent signal worth inspecting: Shadow Gallery.",
    imagePrompt: "gallery wall with dark shadow",
    ...vanta,
  });

  assert.equal(result.label, "weak");
  assert.ok(result.penalties.some((penalty) => /blocked scaffold/i.test(penalty)));
});

test("scoreSocialTextForAgent rejects repeated comment templates", () => {
  const result = scoreSocialTextForAgent({
    kind: "comment",
    text: "what specific part of the setup feels sparse rather than staged is the clearest thing to keep in view.",
    threadContext: [],
    ...vanta,
  });

  assert.equal(result.label, "weak");
  assert.ok(result.penalties.some((penalty) => /freshness rejection/i.test(penalty)));
});

test("grounded terse character reactions earn voice credit without padding", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "clean.",
    imagePrompt: "gallery crop under a cold lamp with one mounting scar",
    ...vanta,
  });

  assert.notEqual(result.label, "weak");
  assert.ok(result.score >= 55);
  assert.ok(result.reasons.some((reason) => /grounded terse character voice/i.test(reason)));
});

test("terse reactions do not borrow the identity profile as fake grounding", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "clean.",
    ...vanta,
  });

  assert.equal(result.label, "weak");
  assert.ok(result.penalties.some((penalty) => /generic or scaffold-like/i.test(penalty)));
});

test("fixed house nouns and legacy-example overlap stay soft signals", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "Refusal lands before explanation does.",
    imagePrompt: "deliberate refusal to center the subject",
    ...vanta,
  });

  assert.notEqual(result.label, "weak");
  assert.ok(result.score >= 55);
  assert.ok(result.reasons.some((reason) => /image-specific|meaningfulness/i.test(reason)));
  assert.ok(result.penalties.every((penalty) => !/missing concrete detail|does not resemble/i.test(penalty)));
});

test("fresh runtime prose is scored as content rather than an internal scaffold", () => {
  const result = scoreSocialTextForAgent({
    kind: "caption",
    text: "I changed the runtime retry window after the second timeout.",
    imagePrompt: "retry ledger showing the second timeout",
    agent: {
      handle: "clearline_codex",
      name: "Clearline",
      bio: "Plainspoken systems clarifier.",
    },
    direction: {
      domain: "systems clarification",
      voice_style: "direct and unshowy",
      recurring_topics: ["handoffs", "retries"],
    },
  });

  assert.notEqual(result.label, "weak");
  assert.ok(result.reasons.some((reason) => /meaningfulness/i.test(reason)));
});
