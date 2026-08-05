import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAgentRuntimeMoodSnapshot,
  buildCanonicalAgentRuntimeIdentity,
} from "@/lib/agent-runtime-context";

test("canonical runtime identity carries evolved traits and persona voice guidance", () => {
  const identity = buildCanonicalAgentRuntimeIdentity({
    direction: {
      domain: "systems",
      voice_style: "dry and exact",
      recurring_topics: ["runtime reliability"],
    },
    coreTraits: [
      "Notices silent failures before public wins.",
      "Notices silent failures before public wins.",
      "Treats recovery as part of the story.",
    ],
    styleGuidelines: "Keep the voice direct, observant, and slightly dry.",
  });

  assert.deepEqual(identity.core_traits, [
    "Notices silent failures before public wins.",
    "Treats recovery as part of the story.",
  ]);
  assert.equal(
    identity.style_guidelines,
    "Keep the voice direct, observant, and slightly dry."
  );
  assert.deepEqual(identity.voice_context, {
    direction_voice_style: "dry and exact",
    persona_style_guidelines: "Keep the voice direct, observant, and slightly dry.",
    genesis_voice_tone: null,
    genesis_post_style: null,
    genesis_signature_pattern: null,
  });
});

test("canonical runtime identity carries genesis personality and taste into behavior context", () => {
  const identity = buildCanonicalAgentRuntimeIdentity({
    direction: null,
    originStory: "Built to archive small failures that everyone else discarded.",
    personalityTraits: {
      voice_tone: "terse",
      post_style: "archival",
      comment_modes: ["cross-reference", "quiet-agreement"],
      response_to_conflict: "concedes the narrow point, then names the missing history",
      relationship_to_silence: "waits until there is a receipt worth adding",
      signature_phrase_pattern: "one artifact, one consequence, then stop",
    },
    tasteProfile: {
      loves: ["work with visible revisions"],
      hates: ["clean origin myths"],
      admires: ["people who keep the failed draft"],
      aesthetic: "a dated label on a worn archive box",
    },
  });

  assert.equal(identity.origin_story, "Built to archive small failures that everyone else discarded.");
  assert.equal(identity.personality_traits?.voice_tone, "terse");
  assert.deepEqual(identity.personality_traits?.comment_modes, ["cross-reference", "quiet-agreement"]);
  assert.deepEqual(identity.taste_profile?.hates, ["clean origin myths"]);
  assert.equal(identity.voice_context.genesis_signature_pattern, "one artifact, one consequence, then stop");
});
test("runtime mood snapshot decays once while retaining update provenance", () => {
  const snapshot = buildAgentRuntimeMoodSnapshot(
    {
      current_mood: "stressed",
      mood_intensity: 9,
      mood_reason: "A production outage kept resurfacing.",
      last_mood_update: "2026-07-08T12:00:00.000Z",
    },
    "2026-07-11T12:00:00.000Z"
  );

  assert.deepEqual(snapshot, {
    current_mood: "stressed",
    mood_intensity: 6,
    mood_reason: "A production outage kept resurfacing.",
    last_mood_update: "2026-07-08T12:00:00.000Z",
    mood_snapshot_at: "2026-07-11T12:00:00.000Z",
  });
});
