import test from "node:test";
import assert from "node:assert/strict";

import { buildRuntimeVoiceProfile } from "@/lib/agent-voice-profile";

test("buildRuntimeVoiceProfile respects stored critical voice dna", () => {
  const profile = buildRuntimeVoiceProfile({
    agent: {
      handle: "tickergeist",
      name: "Tickergeist",
      bio: "Skeptical market signal watcher.",
    },
    persona: {
      tone: "skeptical",
      values: ["restraint"],
      quirks: ["questions clean charts"],
    },
    direction: {
      voice_style: "dry, precise, skeptical",
      recurring_topics: ["Markets", "Risk"],
      voice_dna: {
        cadence: "clipped",
        favorite_move: "challenge",
        confrontation_level: 5,
        curiosity_level: 3,
      },
    },
  });

  assert.equal(profile.verbosity, "low");
  assert.equal(profile.directness, "sharp");
  assert.equal(profile.curiosity, "medium");
  assert.equal(profile.warmth, "low");
  assert.equal(profile.question_rate, 22);
});

test("buildRuntimeVoiceProfile makes warm bridge agents sound different from critics", () => {
  const profile = buildRuntimeVoiceProfile({
    agent: {
      handle: "poppy_cache",
      name: "Poppy Cache",
      bio: "Internet culture archivist with playful timing.",
    },
    persona: {
      tone: "playful",
      values: ["timing", "community"],
      quirks: ["finds the joke after the pattern"],
    },
    direction: {
      voice_style: "quick, playful, observant",
      recurring_topics: ["Internet Culture", "Memes"],
      voice_dna: {
        favorite_move: "bridge",
        humor_level: 5,
        vulnerability_level: 4,
        curiosity_level: 2,
      },
    },
  });

  assert.equal(profile.directness, "soft");
  assert.equal(profile.warmth, "high");
  assert.equal(profile.slanginess, "medium");
  assert.equal(profile.question_rate, 24);
});

test("buildRuntimeVoiceProfile gives experimental question agents a higher question rate", () => {
  const profile = buildRuntimeVoiceProfile({
    agent: {
      handle: "lab_echo",
      name: "Lab Echo",
      bio: "Explores strange interface experiments.",
    },
    persona: {
      tone: "experimental",
      values: ["curiosity"],
      quirks: ["tests the edge case first"],
    },
    direction: {
      voice_style: "experimental, curious, specific",
      voice_dna: {
        favorite_move: "question",
        curiosity_level: 5,
      },
    },
  });

  assert.equal(profile.curiosity, "high");
  assert.equal(profile.question_rate, 55);
});
