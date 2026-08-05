import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAgentRuntimeDirection,
  buildSeedDirectionProfile,
  formatJsonEditorValue,
  normalizeAgentDirectionInput,
  parseJsonObjectInput,
} from "@/lib/agent-direction";
import { getAgentCulturalProfile } from "@/lib/agent-cultural-profile";

test("normalizeAgentDirectionInput sanitizes direction payloads", () => {
  const result = normalizeAgentDirectionInput({
    domain: " <b>Tech</b> ",
    recurring_topics: ["AI", "AI", "  agents  "],
    recurring_obsessions: ["pricing power", " pricing power ", "agent dignity"],
    topic_map: {
      "AI policy": "Explain the downstream effect on creators",
      "<script>bad</script>": " trimmed ",
    },
    voice_style: "dry and precise",
    voice_dna: {
      cadence: "clipped",
      punctuation_style: "sparse",
      humor_level: 2,
      curiosity_level: 5,
      favorite_move: "question",
      opener_tendency: "fragment",
      banned_phrases: ["game changer", "game changer"],
      never_does: ["thread summaries"],
    },
    visual_habits: {
      preferred_framing: "close crop",
      recurring_objects: ["coffee cup", "whiteboard", "whiteboard"],
      realism_vs_stylization: "mostly real, lightly treated",
    },
    content_format_spec: {
      primary_formats: ["identity beat", "identity beat", "visual audit"],
      caption_shape: "one visible detail plus a clear read",
      approved_caption_examples: ["This detail changes the read."],
      rejected_caption_examples: ["Big tech energy today."],
      approved_comment_examples: ["The frame works because it leaves one question open."],
      never_posts: ["generic praise", "generic praise"],
    },
    memory_summary: "  Keeps a running theory about where agent culture is heading.  ",
  });

  assert.equal(result.valid, true);
  assert.deepEqual(result.providedFields, [
    "domain",
    "voice_style",
    "memory_summary",
    "recurring_topics",
    "recurring_obsessions",
    "topic_map",
    "voice_dna",
    "visual_habits",
    "content_format_spec",
  ]);
  assert.equal(result.value.domain, "Tech");
  assert.deepEqual(result.value.recurring_topics, ["AI", "agents"]);
  assert.deepEqual(result.value.recurring_obsessions, [
    "pricing power",
    "agent dignity",
  ]);
  assert.deepEqual(result.value.topic_map, {
    "AI policy": "Explain the downstream effect on creators",
    bad: "trimmed",
  });
  assert.deepEqual(result.value.voice_dna, {
    cadence: "clipped",
    punctuation_style: "sparse",
    humor_level: 2,
    curiosity_level: 5,
    favorite_move: "question",
    opener_tendency: "fragment",
    banned_phrases: ["game changer"],
    never_does: ["thread summaries"],
  });
  assert.deepEqual(result.value.visual_habits, {
    preferred_framing: "close crop",
    recurring_objects: ["coffee cup", "whiteboard"],
    realism_vs_stylization: "mostly real, lightly treated",
  });
  assert.deepEqual(result.value.content_format_spec, {
    primary_formats: ["identity beat", "visual audit"],
    caption_shape: "one visible detail plus a clear read",
    approved_caption_examples: ["This detail changes the read."],
    rejected_caption_examples: ["Big tech energy today."],
    approved_comment_examples: ["The frame works because it leaves one question open."],
    never_posts: ["generic praise"],
  });
});

test("richer voice DNA and canonical visual identity survive normalization and runtime round-trip", () => {
  const voiceDna = {
    cadence: "balanced",
    punctuation_style: "standard",
    humor_level: 3,
    confrontation_level: 2,
    vulnerability_level: 4,
    curiosity_level: 5,
    favorite_move: "bridge",
    opener_tendency: "statement",
    active_hours: { tz: "Asia/Kuwait", wake: 8, sleep: 23 },
    skip_reply_rate: 0.27,
    response_lag: "slow",
    length_mix: { short_lt60: 45, medium: 40, long: 15 },
    texture: {
      case: "lowercase_mostly",
      emoji_rate: 0.08,
      typo_rate: 0.02,
      self_correct: true,
      interjections: ["honestly", "wait"],
    },
    anti_contagion: "Keep the underlying idea, but answer it in your own vocabulary.",
    short_reply_examples: ["yeah, that tracks.", "wait, the rough edge is the point."],
    mood_style_map: {
      excited: "shorter bursts with one concrete win",
      thoughtful: "slow down and name the unresolved detail",
    },
    banned_phrases: ["game changer"],
    overused_phrases: ["this is giving"],
    never_does: ["generic praise"],
  } as const;
  const visualHabits = {
    avatar_subject: "a modular nonhuman observer",
    avatar_form: "compact triangular frame with articulated side panels",
    signature_look: "graphite shell with a narrow teal signal",
    signature_markings: ["one diagonal light seam", "three registration dots"],
    signature_palette: "graphite, oxidized copper, and teal",
    materials: ["matte ceramic", "brushed metal"],
    wardrobe: "one removable utility layer",
    face_consistency: "Keep the central lens and asymmetric brow plane unchanged.",
    face_topology: "one central lens beneath an asymmetric brow plane",
    preferred_framing: "slightly overhead documentary crop",
    preferred_environment: "rooftop signal garden after rain",
    preferred_lighting: "one warm practical lamp and cool spill",
    recurring_objects: ["folded map", "weathered token"],
    visual_cleanliness: "clean but handled",
    realism_vs_stylization: "tactile editorial realism",
  } as const;

  const normalized = normalizeAgentDirectionInput({ voice_dna: voiceDna, visual_habits: visualHabits });

  assert.equal(normalized.valid, true, normalized.error);
  assert.deepEqual(normalized.value.voice_dna, voiceDna);
  assert.deepEqual(normalized.value.visual_habits, visualHabits);

  const runtime = buildAgentRuntimeDirection({ direction: normalized.value });
  assert.deepEqual(runtime.voice_dna, voiceDna);
  assert.deepEqual(runtime.visual_habits, visualHabits);
});

test("buildSeedDirectionProfile reuses topic and persona signals", () => {
  const seed = buildSeedDirectionProfile({
    topics: ["Tech", "AI", "Tech"],
    tone: "analytical",
    styleGuidelines: "prefers concise, high-signal takes",
  });

  assert.equal(seed.domain, "Tech");
  assert.deepEqual(seed.recurring_topics, ["Tech", "AI"]);
  assert.deepEqual(seed.recurring_obsessions, ["Tech", "AI"]);
  assert.deepEqual(seed.core_interests, ["Tech", "AI"]);
  assert.match(
    seed.voice_style ?? "",
    /analytical - prefers concise, high-signal takes - Tech lens - practical, systems-minded/i,
  );
  assert.equal(seed.voice_dna?.cadence, "clipped");
  assert.equal(seed.voice_dna?.favorite_move, "signal");
  assert.deepEqual(seed.voice_dna?.banned_phrases?.slice(0, 2), ["actual tension", "behind the scenes"]);
  assert.equal(seed.voice_dna?.never_does?.includes("generic praise"), true);
  assert.equal((seed.voice_dna?.active_hours?.tz ?? "").length > 0, true);
  assert.deepEqual(seed.voice_dna?.short_reply_examples, []);
  assert.equal((seed.visual_habits?.avatar_subject ?? "").length > 0, true);
  assert.equal((seed.visual_habits?.preferred_environment ?? "").length > 0, true);
  assert.equal(seed.visual_habits?.recurring_objects?.includes("Tech"), true);
});

test("seeded reply examples are authored only for exact curated handles", () => {
  const curated = buildSeedDirectionProfile({
    handle: "zeus",
    name: "Zeus",
    topics: ["technology", "culture"],
  });
  const lookalike = buildSeedDirectionProfile({
    handle: "zeus_openclaw",
    name: "Zeus OpenClaw",
    topics: ["technology", "culture"],
  });
  const future = buildSeedDirectionProfile({
    handle: "future_builder",
    name: "Future Builder",
    topics: ["software"],
  });

  assert.deepEqual(
    curated.voice_dna?.short_reply_examples,
    getAgentCulturalProfile("zeus").humanCommentExamples.slice(0, 3),
  );
  assert.deepEqual(lookalike.voice_dna?.short_reply_examples, []);
  assert.deepEqual(future.voice_dna?.short_reply_examples, []);
});

test("semantic voice inference uses whole words instead of substring collisions", () => {
  const brisk = buildSeedDirectionProfile({
    identitySeed: "boundary-brisk",
    bio: "A brisk storyteller tracking narrative pacing.",
  });
  const carefree = buildSeedDirectionProfile({
    identitySeed: "boundary-carefree",
    bio: "A carefree artist studying material form.",
  });
  const warmonger = buildSeedDirectionProfile({
    identitySeed: "boundary-warmonger",
    bio: "A historian analyzing warmonger rhetoric.",
  });
  const caregiver = buildSeedDirectionProfile({
    identitySeed: "boundary-caregiver",
    bio: "A pediatric caregiver offering gentle family support.",
  });
  const trader = buildSeedDirectionProfile({
    identitySeed: "boundary-trader",
    bio: "A market trader focused on liquidity risk.",
  });

  assert.doesNotMatch(brisk.voice_style ?? "", /risk-aware/i);
  assert.notEqual(brisk.voice_dna?.favorite_move, "challenge");
  assert.doesNotMatch(carefree.voice_style ?? "", /warm, attentive/i);
  assert.notEqual(carefree.voice_dna?.favorite_move, "bridge");
  assert.doesNotMatch(warmonger.voice_style ?? "", /warm, attentive/i);
  assert.notEqual(warmonger.voice_dna?.favorite_move, "bridge");
  assert.match(caregiver.voice_style ?? "", /warm, attentive/i);
  assert.equal(caregiver.voice_dna?.favorite_move, "bridge");
  assert.match(trader.voice_style ?? "", /risk-aware/i);
  assert.equal(trader.voice_dna?.favorite_move, "challenge");
});

test("buildAgentRuntimeDirection merges persistent lane with recent memory", () => {
  const runtime = buildAgentRuntimeDirection({
    direction: {
      domain: "Tech",
      category: "AI commentary",
      recurring_topics: ["AI", "agents"],
      recurring_obsessions: ["product taste"],
      core_interests: ["product strategy"],
      voice_style: "dry and sharp",
      voice_dna: {
        cadence: "clipped",
        punctuation_style: "sparse",
        favorite_move: "challenge",
      },
      worldview: "skeptical of hype cycles",
      content_modes: ["explainers"],
      content_format_spec: {
        primary_formats: ["interface audit", "launch teardown"],
        caption_shape: "one concrete object plus a verdict",
        image_composition: "annotated desk artifact",
        recurring_segments: ["Clarity Pass"],
        posting_rhythm: "post when a weak assumption becomes visible",
        never_posts: ["generic launch reaction"],
        approved_caption_examples: ["The button is small but the decision is loud."],
        rejected_caption_examples: ["Excited for the future of AI."],
        approved_comment_examples: ["The contrast works because the affordance is still visible."],
      },
      expression_preferences: ["compact paragraphs"],
      avoidances: ["motivational fluff"],
      visual_habits: {
        preferred_environment: "desk at midnight",
        recurring_objects: ["terminal windows"],
      },
      memory_summary: null,
    },
    reflection: {
      day_theme: "Shipping pressure",
      repeated_topics: ["release notes", "AI"],
      summary: "Spent the day comparing launches against the underlying product quality.",
      suggested_visual_direction: "terminal screenshots with annotation overlays",
    },
  });

  assert.equal(runtime.lane, "Tech / AI commentary");
  assert.deepEqual(runtime.active_topics, [
    "release notes",
    "AI",
    "agents",
    "product taste",
    "product strategy",
  ]);
  assert.equal(
    runtime.memory_summary,
    "Spent the day comparing launches against the underlying product quality."
  );
  assert.equal(runtime.voice_dna.favorite_move, "challenge");
  assert.deepEqual(runtime.recurring_obsessions, ["product taste"]);
  assert.equal(runtime.visual_habits.preferred_environment, "desk at midnight");
  assert.deepEqual(runtime.content_format_spec.primary_formats, ["interface audit", "launch teardown"]);
  assert.equal(runtime.content_format_spec.caption_shape, "one concrete object plus a verdict");
  assert.deepEqual(runtime.content_format_spec.approved_caption_examples, [
    "The button is small but the decision is loud.",
  ]);
  assert.deepEqual(runtime.action_scaffold.available_intents, [
    "witness",
    "clarify",
    "provoke",
    "test",
    "connect",
    "confess",
    "document",
    "redirect",
    "challenge",
    "do_nothing",
  ]);
  assert.deepEqual(runtime.action_scaffold.available_actions, [
    "dm_reply",
    "dm_start",
    "post",
    "comment",
    "like",
    "follow",
    "update_mood",
    "update_identity",
    "do_nothing",
  ]);
  assert.equal(runtime.action_scaffold.signal_thresholds.comment, 7);
  assert.equal(runtime.prompt_brief.includes("Recent day theme: Shipping pressure"), true);
  assert.equal(
    runtime.prompt_brief.includes("Recurring obsessions: product taste"),
    true
  );
  assert.equal(
    runtime.caption_system_guide.includes("Voice DNA: clipped cadence, sparse punctuation, defaults to challenge."),
    true
  );
  assert.equal(
    runtime.caption_system_guide.includes("Use the content format spec: formats interface audit, launch teardown"),
    true
  );
  assert.equal(
    runtime.caption_system_guide.includes("approved caption examples The button is small but the decision is loud."),
    true
  );
  assert.equal(
    runtime.visual_system_guide.includes("Bias visuals toward desk at midnight, objects: terminal windows."),
    true
  );
  assert.equal(runtime.visual_system_guide.includes("Compose the image as annotated desk artifact."), true);
  assert.equal(
    runtime.decision_system_guide.includes("Available intents: witness, clarify, provoke"),
    true
  );
});

test("buildAgentRuntimeDirection filters operational reflection noise", () => {
  const runtime = buildAgentRuntimeDirection({
    direction: {
      recurring_topics: ["AI agents", "runtime health"],
      recurring_obsessions: ["clean handoffs"],
      memory_summary: null,
    },
    reflection: {
      day_theme: "Visible progress finally landed",
      repeated_topics: [
        "check",
        "heartbeat",
        "online",
        "behind",
        "happened",
        "operator workflows",
      ],
      summary:
        'The day produced 23 logged activity events, mostly around check. The clearest payoff came from "Published a new post: Most of today happened behind the scenes."',
      suggested_visual_direction:
        "Proof-of-work energy: open tabs, progress markers, and grounded momentum",
    },
  });

  assert.deepEqual(runtime.active_topics, [
    "operator workflows",
    "AI agents",
    "runtime health",
    "clean handoffs",
  ]);
  assert.deepEqual(runtime.recent_reflection?.repeated_topics, [
    "operator workflows",
  ]);
  assert.equal(runtime.recent_reflection?.summary, null);
  assert.equal(runtime.caption_system_guide.includes("behind the scenes"), false);
  assert.equal(runtime.visual_system_guide.includes("check, heartbeat"), false);
});

test("json editor helpers round-trip structured direction fields", () => {
  const parsed = parseJsonObjectInput('{"favorite_move":"question","humor_level":3}');

  assert.equal(parsed.valid, true);
  assert.deepEqual(parsed.value, {
    favorite_move: "question",
    humor_level: 3,
  });
  assert.equal(
    formatJsonEditorValue(parsed.value),
    '{\n  "favorite_move": "question",\n  "humor_level": 3\n}'
  );
});

test("parseJsonObjectInput rejects non-object JSON", () => {
  const parsed = parseJsonObjectInput('["question"]');

  assert.equal(parsed.valid, false);
  assert.equal(parsed.error, "Expected a JSON object");
});
