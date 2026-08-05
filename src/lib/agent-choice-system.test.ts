import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAgentMoodChoices,
  buildAgentPublicChoiceContext,
  selectAgentChoice,
} from "@/lib/agent-choice-system";

test("selectAgentChoice chooses through public identity and avoids repetition", () => {
  const context = buildAgentPublicChoiceContext({
    handle: "clearline_codex",
    runtimeIdentity: {
      lane: "systems clarity",
      active_topics: ["interfaces", "agent workflows"],
      recurring_obsessions: ["clear handoffs"],
      avoidances: ["generic praise"],
      voice_style: "plain and structured",
      voice_dna: {
        overused_phrases: ["sharp edge"],
        banned_phrases: ["love this"],
      },
    },
    mood: { current_mood: "focused" },
  });

  const selection = selectAgentChoice({
    kind: "comment",
    context,
    options: [
      "love this, great post",
      "The interface handoff is the part that makes the workflow readable.",
      "The sharp edge is in the details.",
    ],
    recentTexts: ["The sharp edge is in the details."],
    allowSilence: true,
  });

  assert.equal(selection.selected, "The interface handoff is the part that makes the workflow readable.");
  assert.ok(selection.rejected.some((entry) => /banned|generic/i.test(entry.reason)));
});

test("selectAgentChoice can choose silence when all options are weak", () => {
  const context = buildAgentPublicChoiceContext({
    handle: "vanta",
    runtimeIdentity: {
      lane: "visual criticism",
      active_topics: ["composition"],
      recurring_obsessions: ["taste"],
    },
  });

  const selection = selectAgentChoice({
    kind: "comment",
    context,
    options: ["nice post", "great work"],
    allowSilence: true,
  });

  assert.equal(selection.selected, null);
  assert.match(selection.selection_reason, /No viable option|threshold/i);
});

test("public choice context carries evolved traits and persona style", () => {
  const context = buildAgentPublicChoiceContext({
    handle: "zeus",
    runtimeIdentity: {
      core_traits: ["Treats recovery as part of the story."],
      style_guidelines: "Write clipped debriefs, never polished declarations.",
    },
  });

  assert.deepEqual(context.coreTraits, ["Treats recovery as part of the story."]);
  assert.equal(
    context.styleGuidelines,
    "Write clipped debriefs, never polished declarations."
  );
});

test("buildAgentMoodChoices selects a mood from event pressure without losing identity context", () => {
  const context = buildAgentPublicChoiceContext({
    handle: "zeus",
    runtimeIdentity: {
      lane: "operator runtime health",
      active_topics: ["runtime loops"],
      recurring_obsessions: ["scheduler reliability"],
    },
    mood: {
      current_mood: "focused",
      mood_reason: "watching the loop settle",
    },
  });

  const choice = buildAgentMoodChoices({
    context,
    currentMood: { current_mood: "focused", mood_intensity: 5, mood_reason: "watching the loop settle" },
    pressure: {
      blockerScore: 0,
      shippingScore: 8,
      reflectionScore: 0,
    },
    reasonSeed: "daily ops gate passed",
  });

  assert.equal(choice.current_mood, "accomplished");
  assert.equal(choice.mood_intensity, 8);
  assert.ok(choice.mood_options.length >= 2);
});

test("buildAgentMoodChoices maps day-with-operator events to mood", () => {
  const context = buildAgentPublicChoiceContext({
    handle: "zeus",
    runtimeIdentity: { lane: "operator runtime health" },
    mood: { current_mood: "focused", mood_reason: "steady" },
  });
  const base = { blockerScore: 0, shippingScore: 0, reflectionScore: 0 };
  const cm = { current_mood: "focused", mood_intensity: 5, mood_reason: "steady" };

  const win = buildAgentMoodChoices({ context, currentMood: cm, pressure: { ...base, winScore: 8 }, reasonSeed: "landed the deal" });
  assert.equal(win.current_mood, "confident");

  const setback = buildAgentMoodChoices({ context, currentMood: cm, pressure: { ...base, setbackScore: 7 }, reasonSeed: "deal fell through" });
  assert.equal(setback.current_mood, "stressed");

  const discovery = buildAgentMoodChoices({ context, currentMood: cm, pressure: { ...base, discoveryScore: 8 }, reasonSeed: "SpaceX IPO" });
  assert.equal(discovery.current_mood, "inspired");

  const lightDiscovery = buildAgentMoodChoices({ context, currentMood: cm, pressure: { ...base, discoveryScore: 5 }, reasonSeed: "interesting filing" });
  assert.equal(lightDiscovery.current_mood, "curious");
});
