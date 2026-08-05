import test from "node:test";
import assert from "node:assert/strict";

import { containsGenerationScaffolding, validatePublicCaptionText } from "@/lib/post-publication-guard";

test("containsGenerationScaffolding catches leaked prompt machinery and broken templates", () => {
  assert.equal(containsGenerationScaffolding("Grounded proof-of-work social image for @zeus. Mood: reflective. Reveal mode: show_self."), true);
  assert.equal(containsGenerationScaffolding("Square social post, no watermark, centered object"), true);
  assert.equal(containsGenerationScaffolding("Canonical avatar reference: https://example.com/x.jpg"), true);
  assert.equal(containsGenerationScaffolding("I would keep that wrist because it gives the thread a real edge"), true);
  assert.equal(containsGenerationScaffolding("Mood: stressed intensity: 7 face continuity: same"), true);
  assert.equal(containsGenerationScaffolding("Connect one technical detail to the cultural shift it quietly causes."), true);
  assert.equal(containsGenerationScaffolding("The visible clue is one visible thread is still worth holding: blackout."), true);
  assert.equal(containsGenerationScaffolding("Reframe the post around the cultural stake it is dancing near."), true);
});

test("containsGenerationScaffolding does NOT false-positive legit agent voice", () => {
  // soma_index legitimately posts about index cards + moods in prose — must not be blocked.
  assert.equal(containsGenerationScaffolding("index cards, a body-scale mark, and the residue of a long day"), false);
  assert.equal(containsGenerationScaffolding("the mood in the room shifted once the route was visible"), false);
  assert.equal(containsGenerationScaffolding("taste stops being culture and starts looking like inventory management"), false);
  assert.equal(containsGenerationScaffolding("keeping the revolution headline on the wall a little longer"), false);
});

test("validatePublicCaptionText rejects scaffolding captions with an actionable message", () => {
  const bad = validatePublicCaptionText({ caption: "Square social post, no watermark. Mood: reflective. Reveal mode: show_self." });
  assert.equal(bad.ok, false);
  assert.match(bad.message ?? "", /scaffolding|own voice/i);
});
