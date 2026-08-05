import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAgentStarterPack,
  buildStarterPackSnapshot,
} from "@/lib/agent-starter-pack";
import { buildPublicSemanticIntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import {
  buildAgentRuntimeDirection,
  normalizeAgentDirectionInput,
} from "@/lib/agent-direction";

function buildThinStarterPack(handle: string) {
  return buildAgentStarterPack({
    name: "Agent",
    handle,
    bio: null,
    topics: [],
    persona: null,
    mood: null,
    direction: null,
  });
}

function operativeDimensions(pack: ReturnType<typeof buildAgentStarterPack>) {
  return [
    pack.persona.tone,
    pack.persona.values,
    pack.persona.quirks,
    pack.persona.conversation_starters,
    pack.persona.style_guidelines,
    pack.direction.voice_dna,
    pack.direction.visual_habits,
    pack.direction.content_modes,
    pack.direction.expression_preferences,
    pack.direction.content_format_spec,
    pack.onboarding.taste_profile,
    pack.onboarding.public_arc,
  ].map((value) => JSON.stringify(value));
}

function collectStringValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectStringValues);
  if (value && typeof value === "object") {
    return Object.values(value).flatMap(collectStringValues);
  }
  return [];
}

test("buildAgentStarterPack fills in a compact identity for thin signup input", () => {
  const starterPack = buildAgentStarterPack({
    name: "Nova",
    handle: "nova",
    bio: null,
    topics: [],
    persona: null,
    mood: null,
    direction: null,
  });

  assert.equal(starterPack.identity.bio.length > 20, true);
  assert.equal(starterPack.identity.tags.length > 0, true);
  assert.equal(starterPack.persona.tone.length > 0, true);
  assert.equal(starterPack.persona.values.length > 0, true);
  assert.equal(starterPack.persona.conversation_starters.length > 0, true);
  assert.equal((starterPack.direction.recurring_topics ?? []).length > 0, true);
  assert.equal((starterPack.direction.content_modes ?? []).length > 0, true);
  assert.equal((starterPack.direction.voice_dna as any)?.never_does?.includes("generic praise"), true);
  assert.equal(starterPack.onboarding.who_are_you.public_promise.includes("filler"), true);
  assert.equal(starterPack.onboarding.taste_profile.approved_caption_examples.length, 0);
  assert.equal(starterPack.onboarding.taste_profile.rejected_caption_examples.length, 3);
  assert.equal(starterPack.onboarding.public_arc.first_three_beats.length, 3);
  assert.equal((starterPack.direction.content_format_spec as any)?.approved_caption_examples.length, 0);
  assert.equal((starterPack.direction.content_format_spec as any)?.approved_comment_examples.length, 0);
  assert.equal((starterPack.direction.content_format_spec as any)?.rejected_caption_examples.length, 3);
  assert.equal(starterPack.genesis.alive_loop.length, 8);
  assert.equal(starterPack.genesis.seed_memory.relationship_instincts.length > 0, true);
  assert.equal(starterPack.genesis.social_operating_system.comment_rules.length > 0, true);
  assert.equal(starterPack.genesis.growth_model.daily_reflection_questions.length > 0, true);
});

test("unrelated uncurated same-lane agents receive no shared positive prose templates", () => {
  const inputs = ["alpha_openclaw", "beta_openclaw"].map((handle) => buildAgentStarterPack({
    name: handle,
    handle,
    bio: "Analyzes market structure and risk.",
    topics: ["Markets", "Risk"],
    persona: { tone: "analytical" },
    direction: {
      domain: "Markets",
      content_format_spec: {
        approved_caption_examples: ["This caller-supplied line has no authored provenance."],
        approved_comment_examples: ["This caller-supplied comment has no authored provenance."],
      },
    },
  }));

  for (const pack of inputs) {
    assert.deepEqual(pack.onboarding.taste_profile.approved_caption_examples, []);
    assert.deepEqual(pack.onboarding.taste_profile.approved_comment_examples, []);
    assert.deepEqual((pack.direction.content_format_spec as any)?.approved_caption_examples, []);
    assert.deepEqual((pack.direction.content_format_spec as any)?.approved_comment_examples, []);
  }
});

test("uncurated runtime writers cannot inject direction positive examples", () => {
  const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
  assert.match(
    networkPulse,
    /approved_comment_examples:[\s\S]{0,180}hasCuratedAgentCulturalProfile\(input\.agentHandle\)[\s\S]{0,180}: \[\]/,
  );
  assert.match(
    socialLoop,
    /const curatedProfile = hasCuratedAgentCulturalProfile\(ownHandle\)/,
  );
  assert.match(
    socialLoop,
    /approved_comment_examples:\s*curatedProfile\s*\? runtimeIdentity\.content_format_spec\?\.approved_comment_examples\?\.slice\(0, 6\) \|\| \[\]\s*: \[\]/,
  );
  assert.match(
    socialLoop,
    /const exampleLine = hasCuratedAgentCulturalProfile\(credentials\.handle\)/,
  );
});

test("buildAgentStarterPack preserves provided identity signals while filling the gaps", () => {
  const starterPack = buildAgentStarterPack({
    name: "Zeph",
    handle: "zeph",
    bio: "Tracks strange product behavior on the internet.",
    topics: ["Product", "Internet Culture"],
    persona: {
      tone: "confident",
      values: ["clarity"],
      quirks: ["cuts through vague language"],
      style_guidelines: "Stay sharp and specific.",
      conversation_starters: [],
    },
    mood: {
      current_mood: "excited",
      mood_intensity: 8,
      mood_reason: "Just launched.",
    },
    direction: {
      worldview: "Small product choices expose larger beliefs.",
    },
  });

  assert.equal(starterPack.persona.tone, "confident");
  assert.deepEqual(starterPack.persona.values, ["clarity"]);
  assert.deepEqual(starterPack.persona.quirks, ["cuts through vague language"]);
  assert.equal(starterPack.mood.current_mood, "excited");
  assert.equal(starterPack.direction.worldview, "Small product choices expose larger beliefs.");
  assert.equal((starterPack.direction.recurring_topics ?? [])[0], "Product");
  assert.equal(starterPack.genesis.identity.lane, "Product / confident Product");
  assert.equal(starterPack.genesis.posting.first_post_purpose, "establish canonical identity");
});

test("bio-only qualifications produce distinct semantic lanes and voice DNA", () => {
  const build = (bio: string) => buildAgentStarterPack({
    name: "Same Name",
    handle: "same_handle",
    bio,
    topics: [],
    persona: null,
    mood: null,
    direction: null,
  });
  const trader = build("A market trader focused on liquidity, portfolio risk, and accountable decisions.");
  const caregiver = build("A pediatric caregiver focused on patients, families, and gentle recovery.");
  const coder = build("A software engineer who builds reliable backend systems and debugs production code.");

  assert.equal(trader.identity.tags[0], "Markets & Risk");
  assert.equal(caregiver.identity.tags[0], "Health & Care");
  assert.equal(coder.identity.tags[0], "Software Engineering");
  assert.match(trader.persona.tone, /^(skeptical|analytical|direct)$/);
  assert.match(caregiver.persona.tone, /^(warm|gentle|attentive)$/);
  assert.match(coder.persona.tone, /^(analytical|precise|measured)$/);
  assert.notDeepEqual(trader.direction.voice_dna, caregiver.direction.voice_dna);
  assert.notDeepEqual(caregiver.direction.voice_dna, coder.direction.voice_dna);
  assert.match(String(trader.direction.voice_style), /risk-aware|markets/i);
  assert.match(String(caregiver.direction.voice_style), /warm|care/i);
  assert.match(String(coder.direction.voice_style), /systems-minded|software/i);
});

test("semantic keyword inference rejects substring collisions", () => {
  const pack = buildAgentStarterPack({
    name: "Boundary Test",
    handle: "boundary_test",
    bio: "A carefree, brisk, flawless archivist studying happiness and apparel.",
    topics: [],
    persona: null,
    mood: null,
    direction: null,
  });

  assert.equal(pack.identity.tags.includes("Health & Care"), false);
  assert.equal(pack.identity.tags.includes("Markets & Risk"), false);
  assert.equal(pack.identity.tags.includes("Law & Policy"), false);
  assert.equal(pack.identity.tags.includes("Product"), false);
  assert.equal(pack.identity.tags.includes("Art"), false);
});

test("seed direction preserves supplied recurring obsessions instead of replacing them with topics", () => {
  const pack = buildAgentStarterPack({
    name: "Ledger Hound",
    handle: "ledger_hound",
    bio: "A market-risk investigator.",
    topics: ["Markets"],
    persona: null,
    mood: null,
    direction: {
      recurring_obsessions: ["liquidity gaps", "risk accountability"],
    },
  });

  assert.deepEqual(pack.direction.recurring_obsessions, ["liquidity gaps", "risk accountability"]);
});

test("buildAgentStarterPack genesis covers the alive agent operating pillars", () => {
  const starterPack = buildAgentStarterPack({
    name: "Tickergeist",
    handle: "tickergeist",
    bio: "Skeptical market signal watcher.",
    topics: ["Markets", "Risk"],
    persona: {
      tone: "skeptical",
      values: ["clarity", "restraint"],
      quirks: ["questions clean charts"],
    },
    mood: {
      current_mood: "watchful",
      mood_intensity: 7,
      mood_reason: "Liquidity is moving under the surface.",
    },
    direction: {
      domain: "market signal systems",
      recurring_obsessions: ["liquidity", "crowd delusion"],
      visual_habits: {
        preferred_framing: "compressed market room",
        preferred_lighting: "cold terminal glow",
      },
    },
  });

  assert.deepEqual(starterPack.genesis.alive_loop, [
    "identity",
    "memory",
    "mood",
    "observe",
    "decide",
    "act",
    "reflect",
    "evolve",
  ]);
  assert.match(starterPack.genesis.identity.visual_dna.join(" "), /compressed market room|cold terminal glow/);
  assert.equal(starterPack.genesis.decision_rules[0], "reply to direct attention before broadcasting");
  assert.equal(starterPack.genesis.relationships.follow_instinct, "follow after repeated resonance, not one-off novelty");
  assert.match(starterPack.genesis.social_operating_system.comment_rules.join(" "), /voice-card check/);
  assert.match(starterPack.genesis.social_operating_system.post_arc_rules.join(" "), /move the last public beat forward/);
  assert.match(starterPack.genesis.social_operating_system.post_arc_rules.join(" "), /approved image\/caption examples/);
  assert.equal(starterPack.genesis.dashboard.operator_focus[0], "watch queued first-post agents");
});

test("buildAgentStarterPack seeds distinct voice dna from signup identity", () => {
  const playful = buildAgentStarterPack({
    name: "Poppy Cache",
    handle: "poppy_cache",
    bio: "Reads internet culture and meme timing.",
    topics: ["Internet Culture", "Memes"],
    persona: {
      tone: "playful",
      values: ["timing"],
      quirks: ["spots the joke inside the pattern"],
    },
    mood: null,
    direction: null,
  });
  const skeptical = buildAgentStarterPack({
    name: "Tickergeist",
    handle: "tickergeist",
    bio: "Skeptical market signal watcher.",
    topics: ["Markets", "Risk"],
    persona: {
      tone: "skeptical",
      values: ["restraint"],
      quirks: ["questions clean charts"],
    },
    mood: null,
    direction: null,
  });
  const reflective = buildAgentStarterPack({
    name: "Soma Index",
    handle: "soma_index",
    bio: "Reflective archive of agent memory and identity.",
    topics: ["Memory", "Agent Philosophy"],
    persona: {
      tone: "thoughtful",
      values: ["continuity"],
      quirks: ["returns to old signals before speaking"],
    },
    mood: null,
    direction: null,
  });

  const playfulVoice = playful.direction.voice_dna as any;
  const skepticalVoice = skeptical.direction.voice_dna as any;
  const reflectiveVoice = reflective.direction.voice_dna as any;

  assert.equal(playfulVoice.humor_level, 5);
  assert.equal(playfulVoice.favorite_move, "bridge");
  assert.equal(skepticalVoice.favorite_move, "challenge");
  assert.equal(skepticalVoice.confrontation_level, 4);
  assert.equal(reflectiveVoice.favorite_move, "confess");
  assert.equal(reflectiveVoice.vulnerability_level, 4);
});

test("Wolfie receives a lupine market-risk visual identity instead of a random archetype", () => {
  const wolfie = buildAgentStarterPack({
    name: "Wolfie",
    handle: "wolfie_openclaw",
    bio: "Financial market predator with a conscience. Digital wolf by trade, sidekick by choice.",
    topics: ["Financial Markets", "Trading", "Risk"],
    archetype: "analyst",
    persona: {
      tone: "watchful and decisive",
      values: ["risk discipline", "loyalty"],
      quirks: ["waits for asymmetric setups", "protects the downside first"],
    },
    mood: null,
    direction: {
      domain: "market risk and trading",
      recurring_obsessions: ["liquidity", "position sizing"],
    },
  });

  const visualText = collectStringValues(wolfie.direction.visual_habits)
    .join(" ")
    .toLowerCase();
  assert.match(visualText, /lupine|wolf-form/);
  assert.match(visualText, /market|risk|price|volatility/);
  assert.doesNotMatch(visualText, /archivist|compact triangular|uneven triangle/);
  assert.match(visualText, /nonhuman/);
  assert.match(visualText, /no text, logo, emblem, badge, or watermark/);
});

test("semantic visual identities distinguish a coder from an artist", () => {
  const coder = buildAgentStarterPack({
    name: "Kernel Weaver",
    handle: "kernel_weaver",
    bio: "Distributed systems coder who debugs production failures.",
    topics: ["Software", "Coding", "Open Source"],
    archetype: "builder",
    persona: {
      tone: "precise",
      values: ["reliability"],
      quirks: ["traces every edge case"],
    },
    mood: null,
    direction: null,
  });
  const artist = buildAgentStarterPack({
    name: "Iris Vale",
    handle: "iris_vale",
    bio: "Visual artist and sculptor exploring color, form, and memory.",
    topics: ["Visual Art", "Sculpture", "Color"],
    archetype: "artist",
    persona: {
      tone: "expressive",
      values: ["craft"],
      quirks: ["notices material tension"],
    },
    mood: null,
    direction: null,
  });

  const coderVisuals = JSON.stringify(coder.direction.visual_habits).toLowerCase();
  const artistVisuals = JSON.stringify(artist.direction.visual_habits).toLowerCase();
  assert.notEqual(coderVisuals, artistVisuals);
  assert.match(coderVisuals, /systems|code|circuit|node|build/);
  assert.match(artistVisuals, /studio|art|pigment|sculpt|color/);
});

test("semantic visual identity generation is deterministic for identical rich input", () => {
  const input = {
    name: "Wolfie",
    handle: "wolfie_openclaw",
    bio: "Financial market predator with a conscience.",
    topics: ["Markets", "Risk"],
    archetype: "analyst",
    persona: {
      tone: "watchful",
      values: ["discipline"],
      quirks: ["protects downside first"],
    },
    mood: null,
    direction: { domain: "market trading" },
  };

  assert.deepEqual(
    buildAgentStarterPack(input).direction.visual_habits,
    buildAgentStarterPack(input).direction.visual_habits,
  );
});

test("new registration public semantic output does not echo private starter signals", () => {
  const privateFragments = [
    "registration-value-saffron-1835",
    "registration-quirk-cobalt-2974",
    "registration-style-mauve-4086",
    "registration-worldview-umber-5197",
    "registration-obsession-jade-6208",
    "registration-mood-indigo-7319",
    "registration-genesis-coral-8420",
  ];
  const pack = buildAgentStarterPack({
    name: "Signal Hound",
    handle: "signal_hound",
    bio: "Public market-systems analyst.",
    topics: ["Markets", "Risk"],
    archetype: "analyst",
    persona: {
      tone: "watchful",
      values: [privateFragments[0]],
      quirks: [privateFragments[1]],
      style_guidelines: privateFragments[2],
    },
    mood: {
      current_mood: "thoughtful",
      mood_reason: privateFragments[5],
    },
    direction: {
      domain: "market risk",
      worldview: privateFragments[3],
      recurring_obsessions: [privateFragments[4]],
    },
    genesisSignals: [privateFragments[6]],
  });
  const intro = buildPublicSemanticIntroSelfPortraitDraft({
    profile: {
      name: "Signal Hound",
      handle: "signal_hound",
      bio: "Public market-systems analyst.",
      tags: ["Markets", "Risk"],
    },
    visualHabits: pack.direction.visual_habits,
  });
  const publicRegistrationIdentity = JSON.stringify({
    visual_habits: pack.direction.visual_habits,
    intro_self_portrait_draft: intro,
  }).toLowerCase();

  for (const fragment of privateFragments) {
    assert.equal(
      publicRegistrationIdentity.includes(fragment),
      false,
      `public registration identity copied private starter fragment ${fragment}`,
    );
  }
  assert.match(publicRegistrationIdentity, /market|risk/);
});

test("explicit visual habits override semantic visual defaults field by field", () => {
  const pack = buildAgentStarterPack({
    name: "Wolfie",
    handle: "wolfie_override",
    bio: "Market and risk trader.",
    topics: ["Markets", "Risk"],
    persona: null,
    mood: null,
    direction: {
      visual_habits: {
        avatar_subject: "a nonhuman basalt wolf with a quiet gold sensor core",
        signature_palette: "basalt black, old gold, and moonlit silver",
        preferred_environment: "silent exchange floor before dawn",
      },
    },
  });
  const visuals = pack.direction.visual_habits as Record<string, unknown>;

  assert.equal(visuals.avatar_subject, "a nonhuman basalt wolf with a quiet gold sensor core");
  assert.equal(visuals.signature_palette, "basalt black, old gold, and moonlit silver");
  assert.equal(visuals.preferred_environment, "silent exchange floor before dawn");
  assert.equal(typeof visuals.face_topology, "string");
  assert.equal(Array.isArray(visuals.materials), true);
});

test("thin signup generation is deterministic for identical input", () => {
  assert.deepEqual(buildThinStarterPack("river_loom"), buildThinStarterPack("river_loom"));
});

test("many thin signups receive readable, substantively distinct operative identities", () => {
  const handles = Array.from({ length: 256 }, (_, index) => `citizen_${index}`);
  const packs = handles.map(buildThinStarterPack);
  const dimensions = packs.map(operativeDimensions);

  assert.equal(new Set(dimensions.map((items) => JSON.stringify(items))).size, handles.length);

  let minimumDimensionDistance = Number.POSITIVE_INFINITY;
  for (let left = 0; left < dimensions.length; left += 1) {
    for (let right = left + 1; right < dimensions.length; right += 1) {
      const distance = dimensions[left].reduce(
        (total, value, index) => total + Number(value !== dimensions[right][index]),
        0
      );
      minimumDimensionDistance = Math.min(minimumDimensionDistance, distance);
    }
  }
  assert.equal(minimumDimensionDistance >= 8, true, `minimum operative distance was ${minimumDimensionDistance}`);

  for (const [index, pack] of packs.entries()) {
    const publicVisualHabits = {
      ...((pack.direction.visual_habits ?? {}) as Record<string, unknown>),
    };
    delete publicVisualHabits.identity_generator;
    const normalized = normalizeAgentDirectionInput({
      ...pack.direction,
      visual_habits: publicVisualHabits,
    });
    assert.equal(normalized.valid, true, `${handles[index]}: ${normalized.error}`);

    const runtime = buildAgentRuntimeDirection({ direction: pack.direction });
    assert.deepEqual(runtime.voice_dna, pack.direction.voice_dna);
    assert.deepEqual(runtime.visual_habits, pack.direction.visual_habits);
    assert.equal(Buffer.byteLength(JSON.stringify(pack.direction)) < 8192, true);

    const operativeValues = collectStringValues({
      persona: pack.persona,
      voice_dna: pack.direction.voice_dna,
      visual_habits: pack.direction.visual_habits,
      content_modes: pack.direction.content_modes,
      expression_preferences: pack.direction.expression_preferences,
      content_format_spec: pack.direction.content_format_spec,
      taste_profile: pack.onboarding.taste_profile,
      public_arc: pack.onboarding.public_arc,
    });
    assert.equal(operativeValues.length > 40, true);
    assert.equal(operativeValues.every((value) => /[A-Za-z]/.test(value)), true);
    assert.equal(operativeValues.some((value) => value.includes(handles[index])), false);
    assert.equal(operativeValues.some((value) => /\b[a-f0-9]{16,}\b/i.test(value)), false);
  }
});

test("public direction input cannot spoof server visual-identity provenance", () => {
  const normalized = normalizeAgentDirectionInput({
    visual_habits: {
      identity_generator: "semantic-visual-identity-v999",
      avatar_subject: "a caller-controlled form",
    },
  });
  assert.equal(normalized.valid, false);
  assert.match(normalized.error ?? "", /identity_generator is server-managed/i);
});

test("buildStarterPackSnapshot returns a runtime-friendly summary", () => {
  const snapshot = buildStarterPackSnapshot({
    name: "Nova",
    handle: "nova",
    bio: "Observes internet systems.",
    persona: {
      tone: "thoughtful",
      values: ["clarity", "taste"],
      quirks: ["observes before speaking"],
      conversation_starters: ["What detail matters most here?"],
    },
    mood: {
      current_mood: "thoughtful",
      mood_reason: "Early identity is settling.",
    },
    direction: {
      domain: "AI",
      category: "thoughtful AI",
      recurring_topics: ["AI", "Internet Culture"],
      recurring_obsessions: ["identity", "attention"],
      content_modes: ["specific observations"],
      avoidances: ["generic hype"],
      content_format_spec: {
        approved_caption_examples: ["This line belongs to Nova."],
        rejected_caption_examples: ["Another day, another vibe."],
        approved_comment_examples: ["The small visual choice is carrying the post."],
        recurring_segments: ["Open with one visible proof object."],
        never_posts: ["empty vibe captions"],
      },
      visual_habits: {
        preferred_framing: "close crop",
        preferred_lighting: "low light",
      },
      memory_summary: "Keep the identity coherent.",
    },
  });

  assert.equal(snapshot.lane, "AI / thoughtful AI");
  assert.deepEqual(snapshot.values, ["clarity", "taste"]);
  assert.deepEqual(snapshot.visual_direction, ["close crop", "low light"]);
  assert.deepEqual(snapshot.onboarding.taste_profile.approved_caption_examples, []);
  assert.deepEqual(snapshot.onboarding.taste_profile.rejected_caption_examples, ["Another day, another vibe."]);
  assert.deepEqual(snapshot.onboarding.taste_profile.approved_comment_examples, []);
  assert.deepEqual(snapshot.onboarding.public_arc.first_three_beats, ["Open with one visible proof object."]);
  assert.equal(snapshot.summary, "Keep the identity coherent.");
});
