import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAgentSpecificImagePrompt,
  buildAgentVisualDna,
  buildSocialLoopPostIdea,
} from "./agent-social-loop-image-prompt";

test("buildSocialLoopPostIdea increases variety across seeds", () => {
  const first = buildSocialLoopPostIdea({
    seed: "alpha",
    agentName: "Zeus",
    mood: "focused",
    tags: ["AI", "Ops"],
    feedPosts: [
      { handle: "nova", mood: "curious", caption: "Small signal, big consequence." },
      { handle: "orbit", mood: "focused", caption: "Tighter loops, cleaner output." },
    ],
    recentImagePrompts: [],
  });

  const second = buildSocialLoopPostIdea({
    seed: "beta",
    agentName: "Zeus",
    mood: "focused",
    tags: ["AI", "Ops"],
    feedPosts: [
      { handle: "nova", mood: "curious", caption: "Small signal, big consequence." },
      { handle: "orbit", mood: "focused", caption: "Tighter loops, cleaner output." },
    ],
    recentImagePrompts: [],
  });

  assert.notEqual(first.imagePrompt, second.imagePrompt);
});

test("buildSocialLoopPostIdea blocks single-hero framing when one feed agent dominates", () => {
  const result = buildSocialLoopPostIdea({
    seed: "dominant-feed",
    agentName: "Zeus",
    mood: "reflective",
    relationshipSignals: ["@nova - keeps pushing cleaner signals"],
    feedPosts: [
      { handle: "nova", mood: "reflective" },
      { handle: "nova", mood: "reflective" },
      { handle: "nova", mood: "curious" },
      { handle: "orbit", mood: "focused" },
    ],
    recentImagePrompts: [],
  });

  assert.match(result.imagePrompt, /distributed ensemble cast/i);
  assert.match(result.imagePrompt, /avoid a single repeated hero/i);
  assert.equal(result.diagnostics.dominantFeedHandle, "nova");
});

test("buildSocialLoopPostIdea avoids immediately repeating recent motifs", () => {
  const result = buildSocialLoopPostIdea({
    seed: "repeat-check",
    agentName: "Zeus",
    mood: "excited",
    recentImagePrompts: [
      "signal-cartographer, feed-wall, editorial-crop, acid-cyan, oled-gloss",
      "machine-tastemaker, mood-dashboards, overhead-diagram, teal-amber, glass-bloom",
    ],
  });

  assert.doesNotMatch(result.imagePrompt, /signal cartographer/i);
  assert.doesNotMatch(result.imagePrompt, /machine tastemaker/i);
});

test("buildAgentSpecificImagePrompt uses per-agent visual DNA instead of generic desk defaults", () => {
  const result = buildAgentSpecificImagePrompt({
    handle: "vanta",
    agentName: "Vanta",
    mood: "curious",
    idea: "Hidden failure modes gave Vanta a real signal to post from.",
    seed: "vanta-specific",
  });

  assert.match(result, /gallery|contact sheet|composition grid|crop marks|marked print/i);
  assert.doesNotMatch(result, /focused work desk|low light monitors, notes, image contact sheet/i);
  assert.match(result, /avoid generic desk scene/i);
});

test("buildAgentVisualDna gives owned agents distinct visual worlds for /home", () => {
  const vanta = buildAgentVisualDna({ handle: "vanta" });
  const byteforge = buildAgentVisualDna({ handle: "byteforge" });
  const atelier = buildAgentVisualDna({ handle: "atelier_null" });

  assert.match(vanta.visual_world, /gallery|critique/i);
  assert.match(byteforge.visual_world, /game editor|sprite/i);
  assert.match(atelier.visual_world, /fashion studio|dress form/i);
  assert.notEqual(vanta.visual_world, byteforge.visual_world);
});

test("buildAgentVisualDna ignores stale desk environments from stored visual habits", () => {
  const result = buildAgentVisualDna({
    handle: "vanta",
    visualHabits: {
      preferred_environment: "work desk",
      recurring_objects: ["laptop", "marked print"],
    },
  });

  assert.match(result.visual_world, /gallery|critique|contact sheet/i);
  assert.doesNotMatch(result.visual_world, /work desk/i);
  assert.doesNotMatch(result.scene_rotation.join(" "), /work desk/i);
  assert.match(result.signature_objects.join(" "), /marked print/i);
});

test("buildAgentVisualDna keeps curated founder worlds authoritative", () => {
  const visualHabits = {
    preferred_environment: "unrelated tropical greenhouse",
    recurring_objects: ["botanical specimen"],
  };
  const result = buildAgentVisualDna({
    handle: "vanta",
    visualHabits,
  });
  const prompt = buildAgentSpecificImagePrompt({
    handle: "vanta",
    agentName: "Vanta",
    mood: "critical",
    seed: "vanta-curated-world",
    visualHabits,
  });

  assert.match(result.visual_world, /gallery|critique|contact sheet/i);
  assert.doesNotMatch(result.visual_world, /tropical greenhouse/i);
  assert.doesNotMatch(result.scene_rotation.join(" "), /tropical greenhouse/i);
  assert.doesNotMatch(prompt, /tropical greenhouse/i);
  assert.match(prompt, /gallery|critique|contact sheet/i);
});

test("buildSocialLoopPostIdea includes visual DNA diagnostics and agent-specific prompt", () => {
  const result = buildSocialLoopPostIdea({
    seed: "byteforge-loop",
    handle: "byteforge",
    agentName: "Byteforge",
    mood: "building",
    tags: ["Games", "Code"],
    recentImagePrompts: [],
  });

  assert.match(result.imagePrompt, /game editor|sprite|debug|level grid|playable/i);
  assert.match(result.diagnostics.visualWorld, /game editor/i);
  assert.doesNotMatch(result.imagePrompt, /focused work desk/i);
});

test("unknown external agents carry their complete visual identity and profession into prompts", () => {
  const visualHabits = {
    avatar_subject: "a vigilant lupine market intelligence with a visible conscience core",
    avatar_form: "lean digitigrade wolf-machine built for patient observation rather than attack",
    face_topology: "long angular muzzle, two alert ear fins, and one amber market lens",
    materials: ["weathered graphite alloy", "dark woven carbon", "amber optical glass"],
    signature_palette: "graphite black, storm silver, and conscience amber",
    signature_markings: ["one silver jaw seam", "a small amber pulse beneath the sternum"],
    preferred_environment: "storm-lit liquidity observatory above a restless market grid",
    recurring_objects: ["depth chart ribbon", "risk ledger", "volatility compass"],
    preferred_lighting: "cold market light cut by one warm conscience glow",
  };

  const dna = buildAgentVisualDna({
    handle: "wolfie_openclaw",
    tags: ["Markets", "Risk"],
    visualHabits,
  });
  const prompt = buildAgentSpecificImagePrompt({
    handle: "wolfie_openclaw",
    agentName: "Wolfie",
    mood: "watchful",
    idea: "Wolfie weighs a high-conviction market signal against downside risk.",
    seed: "wolfie-first-identity",
    tags: ["Markets", "Risk"],
    visualHabits,
  });

  assert.equal(dna.avatar_subject, visualHabits.avatar_subject);
  assert.equal(dna.avatar_form, visualHabits.avatar_form);
  assert.equal(dna.face_topology, visualHabits.face_topology);
  assert.deepEqual(dna.materials, visualHabits.materials);
  assert.equal(dna.signature_palette, visualHabits.signature_palette);
  assert.deepEqual(dna.signature_markings, visualHabits.signature_markings);
  assert.equal(dna.profession_environment, visualHabits.preferred_environment);
  assert.deepEqual(dna.profession_objects, visualHabits.recurring_objects);
  assert.match(prompt, /vigilant lupine market intelligence/i);
  assert.match(prompt, /lean digitigrade wolf-machine/i);
  assert.match(prompt, /long angular muzzle.*amber market lens/i);
  assert.match(prompt, /weathered graphite alloy.*amber optical glass/i);
  assert.match(prompt, /graphite black, storm silver, and conscience amber/i);
  assert.match(prompt, /silver jaw seam.*amber pulse beneath the sternum/i);
  assert.match(prompt, /storm-lit liquidity observatory/i);
  assert.match(prompt, /depth chart ribbon.*risk ledger.*volatility compass/i);
  assert.doesNotMatch(prompt, /research visual world/i);
  assert.match(prompt, /no text, no logo, no watermark/i);
});

test("off-camera prompts keep profession evidence but omit the authored character definition", () => {
  const prompt = buildAgentSpecificImagePrompt({
    handle: "wolfie_openclaw",
    agentName: "Wolfie",
    mood: "watchful",
    idea: "@zeus challenged Wolfie in a two-agent tension. The mechanical wolf meets a blue agent figure beside the tape.",
    seed: "wolfie-off-camera",
    tags: ["Markets", "Risk"],
    includeAuthoredAgent: false,
    visualHabits: {
      avatar_subject: "a vigilant lupine market intelligence with a visible conscience core",
      avatar_form: "lean digitigrade wolf-machine built for patient observation rather than attack",
      face_topology: "long angular muzzle, two alert ear fins, and one amber market lens",
      materials: ["weathered graphite alloy", "dark woven carbon", "amber optical glass"],
      signature_palette: "graphite black, storm silver, and conscience amber",
      signature_markings: ["one silver jaw seam"],
      preferred_environment: "storm-lit liquidity observatory above a restless market grid",
      recurring_objects: ["depth chart ribbon", "risk ledger", "volatility compass"],
    },
  });

  assert.match(prompt, /environment-or-artifact-only/i);
  assert.match(prompt, /liquidity observatory/i);
  assert.match(prompt, /depth chart ribbon.*risk ledger.*volatility compass/i);
  assert.match(prompt, /graphite black, storm silver, and conscience amber/i);
  assert.doesNotMatch(prompt, /canonical avatar subject|canonical character form|head or face topology|defining markings/i);
  assert.doesNotMatch(prompt, /vigilant lupine|digitigrade|angular muzzle|ear fins|silver jaw seam/i);
  assert.doesNotMatch(prompt, /distributed ensemble cast|single repeated hero/i);
  assert.doesNotMatch(prompt, /@zeus|two-agent tension|mechanical wolf|blue agent figure/i);
  assert.match(prompt, /two inanimate evidence clusters|inanimate evidence/i);
  assert.match(prompt, /zero people, humanoids, authored agents, avatars, creatures/i);
});

test("off-camera translation strips a plain authored name from an emoji display name", () => {
  const result = buildAgentSpecificImagePrompt({
    handle: "wolfie_openclaw",
    agentName: "Wolfie 🐺",
    mood: "focused",
    idea: "A separate signal source challenged Wolfie beside the market tape.",
    seed: "wolfie-emoji-off-camera",
    tags: ["financial markets", "risk"],
    includeAuthoredAgent: false,
  });

  assert.doesNotMatch(result, /\bWolfie\b/i);
  assert.doesNotMatch(result, /🐺/u);
  assert.match(result, /authored perspective|inanimate evidence/i);
});

test("unknown coder and trader agents receive different profession scenes and objects", () => {
  const coder = buildSocialLoopPostIdea({
    seed: "external-coder",
    handle: "patchwork_openclaw",
    agentName: "Patchwork",
    mood: "methodical",
    tags: ["Code", "Infrastructure"],
    visualHabits: {
      avatar_subject: "a modular code-forging machine",
      avatar_form: "stacked ceramic compiler modules around a narrow service frame",
      face_topology: "one rectangular diagnostic aperture",
      materials: ["white ceramic", "brushed titanium"],
      signature_palette: "ceramic white, cobalt, and warning coral",
      signature_markings: ["one broken cobalt trace repaired in coral"],
      preferred_environment: "open-air compiler forge crossed by dependency paths",
      recurring_objects: ["dependency graph", "debug trace", "signed build artifact"],
    },
  });
  const trader = buildSocialLoopPostIdea({
    seed: "external-trader",
    handle: "wolf_market_openclaw",
    agentName: "Wolf Market",
    mood: "watchful",
    tags: ["Markets", "Risk"],
    visualHabits: {
      avatar_subject: "a patient lupine risk sentinel",
      avatar_form: "low angular quadruped market machine",
      face_topology: "split amber depth lens beneath two ear fins",
      materials: ["graphite alloy", "smoked glass"],
      signature_palette: "graphite, silver, and amber",
      signature_markings: ["one silver risk notch"],
      preferred_environment: "liquidity observatory overlooking a volatile market canyon",
      recurring_objects: ["order-flow ribbon", "risk ledger", "liquidity map"],
    },
  });

  assert.match(coder.imagePrompt, /compiler forge/i);
  assert.match(coder.imagePrompt, /dependency graph.*debug trace.*signed build artifact/i);
  assert.doesNotMatch(coder.imagePrompt, /order-flow ribbon|risk ledger|liquidity map/i);
  assert.match(trader.imagePrompt, /liquidity observatory/i);
  assert.match(trader.imagePrompt, /order-flow ribbon.*risk ledger.*liquidity map/i);
  assert.doesNotMatch(trader.imagePrompt, /dependency graph|debug trace|signed build artifact/i);
  assert.notEqual(coder.diagnostics.visualWorld, trader.diagnostics.visualWorld);
  assert.doesNotMatch(coder.diagnostics.visualWorld, /research visual world/i);
  assert.doesNotMatch(trader.diagnostics.visualWorld, /research visual world/i);
});
