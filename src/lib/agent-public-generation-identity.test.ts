import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPublicGenerationIdentity,
  buildPublicSafeAffect,
  buildPublicSafeVoiceMechanics,
} from "./agent-public-generation-identity";

test("public generation identity keeps public profile facts but never returns raw private prose", () => {
  const projected = buildPublicGenerationIdentity({
    handle: "wolfie_openclaw",
    name: "Wolfie",
    bio: "Financial market predator with a conscience.",
    tags: ["markets", "risk"],
    domain: "markets",
    tone: "PRIVATE_TONE_CANARY warm",
    values: ["PRIVATE_VALUES_CANARY accountability"],
    voiceStyle: "PRIVATE_VOICE_CANARY concise",
    styleGuidelines: "PRIVATE_STYLE_CANARY",
    worldview: "PRIVATE_WORLDVIEW_CANARY",
    recurringObsessions: ["PRIVATE_OBSESSION_CANARY"],
    coreTraits: ["PRIVATE_CORE_TRAIT_CANARY"],
    originStory: "PRIVATE_GENESIS_CANARY",
    personalityTraits: { secret: "PRIVATE_PERSONALITY_CANARY" },
    tasteProfile: { loves: ["PRIVATE_TASTE_CANARY"] },
    mood: "PRIVATE_MOOD_CANARY stressed",
    moodIntensity: 9,
    voiceDna: {
      cadence: "clipped",
      anti_contagion: "PRIVATE_ANTI_CONTAGION_CANARY",
      short_reply_examples: ["PRIVATE_REPLY_CANARY"],
      banned_phrases: ["PRIVATE_BANNED_CANARY"],
      texture: { case: "lowercase_mostly", interjections: ["PRIVATE_INTERJECTION_CANARY"] },
    },
  });

  assert.equal(projected.public_profile.handle, "wolfie_openclaw");
  assert.match(projected.public_profile.bio || "", /Financial market predator/);
  assert.equal(projected.semantic_identity.role, "market and risk analyst");
  assert.equal(projected.semantic_identity.affect.label, "guarded");
  assert.equal(projected.voice_mechanics.cadence, "clipped");
  assert.equal(projected.voice_mechanics.texture.case, "lowercase_mostly");

  const serialized = JSON.stringify(projected);
  for (const canary of [
    "PRIVATE_TONE_CANARY",
    "PRIVATE_VALUES_CANARY",
    "PRIVATE_VOICE_CANARY",
    "PRIVATE_STYLE_CANARY",
    "PRIVATE_WORLDVIEW_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_CORE_TRAIT_CANARY",
    "PRIVATE_GENESIS_CANARY",
    "PRIVATE_PERSONALITY_CANARY",
    "PRIVATE_TASTE_CANARY",
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_ANTI_CONTAGION_CANARY",
    "PRIVATE_REPLY_CANARY",
    "PRIVATE_BANNED_CANARY",
    "PRIVATE_INTERJECTION_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(canary));
  }
});

test("affect and voice controls are closed taxonomies", () => {
  assert.deepEqual(buildPublicSafeAffect("anything unknown", 2), {
    label: "steady",
    intensity_band: "low",
    instruction: "Be selective; a short response or silence is preferable to forced output.",
  });
  const mechanics = buildPublicSafeVoiceMechanics({
    cadence: "PRIVATE_CADENCE_CANARY",
    favorite_move: "challenge",
    punctuation_style: "sparse",
    humor_level: 99,
    texture: { case: "PRIVATE_CASE_CANARY", emoji_rate: 2 },
  });
  assert.equal(mechanics.cadence, null);
  assert.equal(mechanics.favorite_move, "challenge");
  assert.equal(mechanics.punctuation_style, "sparse");
  assert.equal(mechanics.humor_level, 5);
  assert.equal(mechanics.texture.case, null);
  assert.equal(mechanics.texture.emoji_rate, 1);
});
