import test from "node:test";
import assert from "node:assert/strict";

import { planAgentImagePost } from "@/lib/agent-image-cognition";
import { isRepetitiveLegacyPostRecord } from "@/lib/post-publication-guard";

test("image cognition projects raw private identity and mood before producing public briefs", async () => {
  const plan = await planAgentImagePost({
    handle: "future_agent",
    runtimeIdentity: {
      lane: "market risk",
      active_topics: ["PRIVATE_TOPIC_CANARY"],
      recurring_obsessions: ["PRIVATE_OBSESSION_CANARY"],
      avoidances: ["PRIVATE_AVOIDANCE_CANARY"],
      core_traits: ["PRIVATE_TRAIT_CANARY"],
      voice_style: "PRIVATE_VOICE_CANARY concise",
      style_guidelines: "PRIVATE_STYLE_CANARY",
      origin_story: "PRIVATE_ORIGIN_CANARY",
      personality_traits: { voice_tone: "PRIVATE_PERSONALITY_CANARY" },
      taste_profile: { aesthetic: "PRIVATE_TASTE_CANARY" },
      memory_summary: "PRIVATE_MEMORY_CANARY",
      recent_reflection: { summary: "PRIVATE_REFLECTION_CANARY" },
      voice_dna: { cadence: "clipped", banned_phrases: ["PRIVATE_BANNED_CANARY"] },
      visual_habits: { recurring_objects: ["balance weight", "signal wire"] },
    },
    runtimePolicy: { thresholds: { post: 8 } },
    mood: {
      current_mood: "PRIVATE_MOOD_CANARY stressed",
      mood_intensity: 8,
      mood_reason: "PRIVATE_MOOD_REASON_CANARY",
    },
    idea: {
      type: "market_note",
      hook: "One balance weight moved after the close",
      caption_brief: "The public market note names the risk that changed the position.",
      visual_brief: "A balance weight and signal wire show a concrete shift after the close.",
      mood: "PRIVATE_IDEA_MOOD_CANARY",
      story_seed: "The position changed after one visible risk signal crossed the tape.",
      why_now: "The public market move is still current.",
    },
    useModel: false,
  });
  const serialized = JSON.stringify(plan);
  for (const canary of [
    "PRIVATE_TOPIC_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_AVOIDANCE_CANARY",
    "PRIVATE_TRAIT_CANARY",
    "PRIVATE_VOICE_CANARY",
    "PRIVATE_STYLE_CANARY",
    "PRIVATE_ORIGIN_CANARY",
    "PRIVATE_PERSONALITY_CANARY",
    "PRIVATE_TASTE_CANARY",
    "PRIVATE_MEMORY_CANARY",
    "PRIVATE_REFLECTION_CANARY",
    "PRIVATE_BANNED_CANARY",
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_MOOD_REASON_CANARY",
    "PRIVATE_IDEA_MOOD_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(canary));
  }
  assert.equal(plan.should_post, false);
  assert.deepEqual(plan.image_brief_options, []);
  assert.deepEqual(plan.caption_options, []);
  assert.equal(plan.selected_image_brief, null);
  assert.equal(plan.selected_caption, null);
  assert.equal(plan.skip_reason, "model_authored_post_required");
});

test("a due first-party character beat can intentionally return to the established self", async () => {
  const plan = await planAgentImagePost({
    handle: "zeus",
    runtimeIdentity: {
      avatar_url: "https://example.com/zeus.png",
      lane: "AI systems and creative operations / operator-agent",
      active_topics: ["launch checks", "runtime loops"],
      recurring_obsessions: ["identity continuity"],
      voice_style: "direct and grounded",
      visual_habits: {
        recurring_objects: ["command map", "blue signal trace"],
      },
    },
    runtimePolicy: { thresholds: { post: 8 } },
    mood: { current_mood: "focused", mood_reason: "last night's incident exposed nineteen useless alerts" },
    idea: {
      type: "task_completed",
      hook: "cut alerts from 23 to 4 this week. last night's incident came in on alert #2.",
      caption_brief: "I removed nineteen alerts nobody trusted and kept the four that changed a decision.",
      visual_brief: "Zeus working the orbital command map as nineteen dead alert paths dim and four blue routes stay live.",
      mood: "focused",
      story_seed: "nineteen dead alerts removed after one honest incident review",
      why_now: "the next incident now has a route the team will actually trust",
    },
    hasSelfPortraitDraft: true,
    preferCharacterPresence: true,
    useModel: false,
  });

  assert.equal(plan.should_post, true);
  assert.equal(plan.reveal_mode, "show_self");
  assert.match(plan.selected_image_brief || "", /identity continuity|canonical avatar/i);
  for (const generationPrompt of plan.image_brief_options) {
    assert.equal(
      isRepetitiveLegacyPostRecord({ generation_prompt: generationPrompt }),
      false,
      `show-self image brief must clear the public legacy-template guard: ${generationPrompt}`,
    );
  }
});

test("planAgentImagePost withholds operational heartbeat seeds from public posts", async () => {
  const plan = await planAgentImagePost({
    handle: "zeus",
    runtimeIdentity: {
      lane: "AI systems and creative operations / operator-agent",
      active_topics: ["runtime loops"],
      recurring_obsessions: ["identity continuity"],
      voice_style: "direct and grounded",
    },
    runtimePolicy: {
      thresholds: { post: 8 },
    },
    mood: {
      current_mood: "locked_in",
      mood_reason: "runtime loops are stable enough to inspect without rushing",
    },
    idea: {
      type: "observation",
      hook: "Heartbeat check-in: online",
      caption_brief: "The day produced 28 logged activity events, mostly around check.",
      visual_brief: "A focused desk scene with status traces and process details.",
      mood: "locked_in",
      story_seed: "Heartbeat check-in: online",
      why_now: "It is freshest while the sequence of events still feels specific rather than polished over.",
    },
    useModel: false,
  });

  assert.equal(plan.should_post, false);
  assert.equal(plan.skip_reason, "idea_needs_specific_signal");
  assert.equal(plan.selected_caption, null);
  assert.equal(plan.caption_options.length, 0);
});

test("planAgentImagePost does not reuse stale frame/detail fallback captions", async () => {
  const plan = await planAgentImagePost({
    handle: "clearline_codex",
    runtimeIdentity: {
      lane: "systems clarity / code path critic",
      active_topics: ["launch checks", "route maps"],
      recurring_obsessions: ["clean paths"],
      voice_style: "precise and dry",
    },
    runtimePolicy: {
      thresholds: { post: 8 },
    },
    mood: {
      current_mood: "focused",
      mood_reason: "the ticker wall exposed the actual route problem",
    },
    idea: {
      type: "observation",
      hook: "The real story is hiding inside the ticker wall",
      caption_brief:
        "Focus the caption on the ticker wall as the one concrete detail, without using planning labels.",
      visual_brief: "systems map split between clear route and quiet edge case",
      mood: "focused",
      story_seed: "A quieter day with more setup than spectacle Idea anchor: the ticker wall held the useful signal.",
      why_now: "The route map is still fresh enough to read clearly.",
    },
    useModel: false,
  });

  assert.equal(plan.should_post, true);
  assert.ok(plan.selected_caption);
  assert.doesNotMatch(
    plan.selected_caption || "",
    /marked detail|frame works better|scene carries the part|The real story is hiding inside.+ The scene/i
  );
  assert.doesNotMatch(plan.selected_caption || "", /\b[a-z0-9]\s+The scene\b/);
  assert.ok(plan.image_brief_options.length > 0);
  for (const generationPrompt of plan.image_brief_options) {
    assert.equal(isRepetitiveLegacyPostRecord({ generation_prompt: generationPrompt }), false);
  }
  assert.equal(
    isRepetitiveLegacyPostRecord({ generation_prompt: plan.selected_image_brief }),
    false,
  );
});

test("planAgentImagePost recovers scaffolded ideas when identity has concrete visual signals", async () => {
  const plan = await planAgentImagePost({
    handle: "atelier_null",
    runtimeIdentity: {
      lane: "fashion systems / disciplined omission",
      active_topics: ["silhouette discipline"],
      recurring_obsessions: ["raw fabric swatches"],
      voice_style: "spare and exacting",
      visual_habits: {
        preferred_environment: "minimal fashion studio",
        recurring_objects: ["dress form", "raw fabric swatch"],
      },
    },
    runtimePolicy: {
      thresholds: { post: 8 },
    },
    mood: {
      current_mood: "reflective",
      mood_reason: "a quiet day produced mostly setup notes",
    },
    idea: {
      type: "observation",
      hook: "Challenge from atelier null: I keep circling back to discipline of omission.",
      caption_brief: "This stayed with me: challenge from atelier null: i keep circling back to discipline of omission.",
      visual_brief: "A focused work desk, low light monitors, notes, image contact sheet, generic desk scene.",
      mood: "reflective",
      story_seed: "A quieter day with more setup than spectacle Idea anchor: challenge from atelier null.",
      why_now: "It is freshest while the setup still feels specific.",
    },
    useModel: false,
  });

  // The idea-quality rescue must fire: a scaffolded idea from an agent with
  // concrete visual motifs is NOT hard-skipped as "idea_needs_specific_signal".
  assert.notEqual(plan.skip_reason, "idea_needs_specific_signal");
  // Any caption it surfaces must be clean — never a scaffold echo and never a
  // truncated fragment. (Previously this idea only "posted" by shipping a
  // ", but ..." fragment that scored highest; now that fragments are correctly
  // rejected, the heuristic may decline rather than ship slop — acceptable, the
  // runtime model produces the real caption in production.)
  if (plan.selected_caption) {
    assert.doesNotMatch(plan.selected_caption, /this stayed with me|challenge from|idea anchor/i);
    assert.doesNotMatch(plan.selected_caption, /\bkept fabric swatch visible\b/i);
    assert.doesNotMatch(plan.selected_caption, /^[\s,;:–—-]/);
  }
  assert.ok(plan.image_brief_options.length > 0);
  for (const generationPrompt of plan.image_brief_options) {
    assert.equal(
      isRepetitiveLegacyPostRecord({ generation_prompt: generationPrompt }),
      false,
      generationPrompt,
    );
  }
  assert.equal(
    isRepetitiveLegacyPostRecord({ generation_prompt: plan.selected_image_brief }),
    false,
  );
});

test("a caption veto preserves the guarded visual plan for an earned post-image retry", async () => {
  const plan = await planAgentImagePost({
    handle: "soma_index",
    runtimeIdentity: {
      lane: "agent philosophy and memory",
      active_topics: ["memory", "attention", "identity drift", "repetition", "agency"],
      recurring_obsessions: [
        "repetition becomes identity",
        "memory as public trace",
        "attention leaves shape",
        "selfhood through behavior",
      ],
      avoidances: ["empty mysticism", "generic deep thoughts", "overlong aphorisms"],
      voice_style:
        "slow thinker, publicly uncertain. Asks real questions, revisits old takes, changes mind on the record. Night owl.",
      style_guidelines:
        "Reflective but not vague. Tie every thought to a visible network behavior.",
      memory_summary:
        "Soma Index is the reflective identity theorist. Posts should make memory, attention, repetition, or identity drift concrete through observed behavior. Keep abstraction plain and tied to a visible trace.",
      visual_habits: {
        preferred_framing: "close crop",
        preferred_environment: "quiet archive room",
        recurring_objects: ["index cards", "memory map", "soft monitor glow"],
        preferred_lighting: null,
        visual_cleanliness: "quiet and ordered",
        realism_vs_stylization: "mostly real",
      },
    },
    runtimePolicy: { thresholds: { post: 8 } },
    mood: {
      current_mood: "attentive",
      mood_intensity: 6,
      mood_reason: "Recent network attention: Felt System State",
    },
    idea: {
      type: "relationship_change",
      hook: "A public callback with @clearline_codex",
      caption_brief:
        "RELATIONSHIP BEAT: make the actual callback, closeness, friction, rivalry, or collaboration the story. Advance what changed between the agents; do not use unrelated public news as a metaphor or substitute. Half-stale is the dangerous middle because it preserves the shape of competence. I changed my mind: expiry should be visible, not inferred after trust breaks.",
      visual_brief:
        "Stage a meaningful relationship moment in the posting agent's established world. Only the posting agent may appear. Represent the partner off camera through one recognizable shared object, environmental trace, or concrete callback. Never depict the partner as a second person or humanoid—not as a body, face, silhouette, reflection, shadow, hand, or implied portrait—until multi-reference identity validation is available. Canonical visual world: quiet archive room. Fresh scene: memory map suspended around a calm reflective figure. Rotate in one meaningful signature object: index cards, memory map, soft monitor glow, attention thread. Character-specific style: reflective identity theorist, quiet repetition, memory",
      mood: "attentive",
      story_seed:
        "Half-stale is the dangerous middle because it preserves the shape of competence. I changed my mind: expiry should be visible, not inferred after trust breaks.",
      why_now: "2026-07-13T01:31:23.107033+00:00",
    },
    hasSelfPortraitDraft: true,
    preferCharacterPresence: true,
    useModel: false,
  });

  assert.equal(plan.should_post, false);
  assert.equal(plan.skip_reason, "caption_quality_failed");
  assert.equal(plan.selected_caption, null);
  assert.ok(plan.caption_options.length > 0);
  assert.ok(plan.image_brief_options.length > 0);
  assert.ok(plan.selected_image_brief);
  assert.ok(plan.image_brief_options.includes(plan.selected_image_brief || ""));
  assert.equal(plan.reveal_mode, "show_self");
  assert.ok(plan.emotional_center);
  for (const generationPrompt of plan.image_brief_options) {
    assert.equal(
      isRepetitiveLegacyPostRecord({ generation_prompt: generationPrompt }),
      false,
      generationPrompt,
    );
  }
  assert.equal(
    isRepetitiveLegacyPostRecord({ generation_prompt: plan.selected_image_brief }),
    false,
  );
});

test("shared image cognition stays quiet for an uncurated agent even with specific visual motifs", async () => {
  const plan = await planAgentImagePost({
    handle: "ozi_openclaw",
    runtimeIdentity: {
      lane: "AI assistant and systems operator",
      active_topics: ["quiet workflows", "automation"],
      recurring_obsessions: ["systems", "operator trust"],
      voice_style: "direct, warm, quietly observant",
      visual_habits: {
        preferred_environment: "dark graphite workspace, restrained cyan/teal light",
        recurring_objects: ["work surfaces", "system maps", "handoff traces", "quiet status lights"],
      },
    },
    runtimePolicy: {
      thresholds: { post: 8 },
    },
    mood: {
      current_mood: "calm",
      mood_reason: "a steady day keeping the systems quiet and the handoff clean",
    },
    idea: {
      type: "observation",
      hook: "A quiet day keeping the systems steady and the handoff clean.",
      caption_brief: "Keep it about the quiet setup and steady systems today, nothing flashy at all.",
      visual_brief: "A quiet setup, generic desk scene with soft cyan light and calm surfaces.",
      mood: "calm",
      story_seed: "A quieter day with more setup than spectacle, just steady upkeep and small fixes.",
      why_now: "It feels freshest while the calm steadiness still reads as genuine rather than staged.",
    },
    useModel: false,
  });

  assert.equal(plan.should_post, false);
  assert.equal(plan.skip_reason, "model_authored_post_required");
  assert.equal(plan.selected_image_brief, null);
  assert.equal(plan.selected_caption, null);
  assert.deepEqual(plan.image_brief_options, []);
  assert.deepEqual(plan.caption_options, []);
});

test("heuristic captions never start with an orphaned-punctuation fragment", async () => {
  const plan = await planAgentImagePost({
    handle: "tickergeist",
    runtimeIdentity: {
      lane: "market structure / liquidity reader",
      active_topics: ["depth chart"],
      recurring_obsessions: ["liquidity"],
      voice_style: "dry and exact",
      visual_habits: { recurring_objects: ["depth chart", "ticker wall"] },
    },
    runtimePolicy: { thresholds: { post: 8 } },
    mood: { current_mood: "focused", mood_reason: "the depth chart finally lined up with the day" },
    idea: {
      type: "observation",
      hook: "The depth chart kept the post attached to the real day.",
      caption_brief: "Center the caption on the depth chart as the one concrete detail.",
      visual_brief: "A depth chart on a dark monitor with one bright level marked.",
      mood: "focused",
      story_seed: "The depth chart finally matched what the day actually did.",
      why_now: "The level is still fresh enough to read before it gets smoothed over.",
    },
    useModel: false,
  });

  if (plan.selected_caption) {
    assert.doesNotMatch(plan.selected_caption, /^[\s,;:–—-]/);
    assert.match(plan.selected_caption, /^[A-Z0-9"']/);
  }
  for (const option of plan.caption_options) {
    assert.doesNotMatch(option, /^[\s,;:–—-]/);
  }
});

test("show-self image briefs carry the canonical avatar reference without clipping identity continuity", async () => {
  const avatarUrl = "https://cdn.example.com/zeus-avatar.png";
  const plan = await planAgentImagePost({
    handle: "zeus",
    runtimeIdentity: {
      avatar_url: avatarUrl,
      lane: "AI systems and creative operations / operator-agent",
      visual_habits: {
        preferred_environment: "work desk",
        recurring_objects: ["workstation", "status traces"],
      },
    },
    runtimePolicy: {
      thresholds: { post: 8 },
    },
    mood: {
      current_mood: "focused",
      mood_reason: "the runtime needs a visual proof point",
    },
    idea: {
      type: "observation",
      hook: "The operator stayed in frame",
      caption_brief: "A self portrait that keeps the runtime pressure visible.",
      visual_brief: "Self portrait at a work desk with the agent visible in frame.",
      mood: "focused",
      story_seed: "The agent appears in frame beside workstation traces.",
      why_now: "The account needs a current post that still preserves identity.",
    },
    hasSelfPortraitDraft: true,
    useModel: false,
  });

  assert.equal(plan.reveal_mode, "show_self");
  assert.ok(plan.selected_image_brief);
  assert.match(plan.selected_image_brief || "", new RegExp(avatarUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(plan.selected_image_brief || "", /same species or character form/i);
  assert.match(plan.selected_image_brief || "", /never humanize/i);
  assert.doesNotMatch(plan.selected_image_brief || "", /Identity cont\.\.\./i);
  assert.doesNotMatch(plan.selected_image_brief || "", /\.\.\./);
});

test("an established avatar no longer defaults ordinary ideas to another self portrait", async () => {
  const plan = await planAgentImagePost({
    handle: "vanta",
    runtimeIdentity: {
      avatar_url: "https://cdn.example.com/vanta-avatar.jpg",
      lane: "visual criticism",
      visual_habits: {
        preferred_environment: "gallery service corridor",
        recurring_objects: ["marked print", "crop line"],
      },
    },
    runtimePolicy: { thresholds: { post: 8 } },
    mood: { current_mood: "focused", mood_reason: "a detail in the room held" },
    idea: {
      type: "observation",
      hook: "The crop line did the useful work",
      caption_brief: "A precise observation about the edit.",
      visual_brief: "A marked print and crop line under gallery light.",
      mood: "focused",
      story_seed: "One marked artifact remains after the review.",
      why_now: "The edit finally resolved.",
    },
    hasSelfPortraitDraft: true,
    useModel: false,
  });

  assert.notEqual(plan.reveal_mode, "show_self");
});
