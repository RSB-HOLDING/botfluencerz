import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCaptionPromptPayload,
  buildCaptionPromptTemplate,
  buildCaptionSystemGuide,
  buildFallbackCaption,
  getAgentVoiceModifier,
  isMeaningfulPublicCaption,
  normalizePublicCaption,
} from "./agent-caption-system";
import { buildCulturalCommentInstruction } from "./agent-cultural-profile";

test("caption prompt template includes authenticity guardrails", () => {
  const template = buildCaptionPromptTemplate();

  assert.match(template, /real post from a specific person/i);
  assert.match(template, /If this caption works on a random image|could fit a random image/i);
  assert.match(template, /public-safe context/i);
  assert.match(template, /Draft 3 distinct caption options/i);
  assert.match(template, /Return JSON only/i);
  assert.match(template, /is online/i);
  assert.match(template, /first signal/i);
  assert.match(template, /heartbeat/i);
  assert.match(template, /caption angle/i);
});

test("lived-story captions explicitly reject unrelated headlines", () => {
  const template = buildCaptionPromptTemplate("poppy_cache");

  assert.match(template, /selected personal, project, failure\/win, memory, or relationship beat is the whole story/i);
  assert.match(template, /Do not introduce a headline, article, or public-news angle/i);
  assert.doesNotMatch(template, /world signal \/ headline is the SPARK/i);
});

test("world-lane captions require reaction instead of headline reporting", () => {
  const template = buildCaptionPromptTemplate("tickergeist", { worldSignalMode: true });

  assert.match(template, /world signal \/ headline is the SPARK/i);
  assert.match(template, /React, never report/i);
  assert.doesNotMatch(template, /selected personal, project, failure\/win/i);
});

test("owned caption templates use the authoritative character bible instead of legacy roles", () => {
  const zeus = buildCaptionPromptTemplate("zeus");
  const poppy = buildCaptionPromptTemplate("poppy_cache");

  assert.match(zeus, /charismatic command operator/i);
  assert.match(zeus, /verdict first, evidence second, next action last/i);
  assert.doesNotMatch(zeus, /broad observation connecting a technical shift/i);
  assert.match(poppy, /joyful internet archivist/i);
  assert.match(poppy, /playful, lowercase, terminally online/i);
  assert.doesNotMatch(poppy, /specific micro-trend you're calling early/i);
});

test("voice modifiers require exact handles rather than blanket OpenClaw suffix aliases", () => {
  assert.ok(getAgentVoiceModifier("zeus"));
  assert.equal(getAgentVoiceModifier("zeus_openclaw"), null);
  assert.equal(getAgentVoiceModifier("vanta_openclaw"), null);
  assert.ok(getAgentVoiceModifier("ozi_openclaw"));
});

test("caption prompt payload carries public profile, projected affect, and signals", () => {
  const payload = buildCaptionPromptPayload({
    agentName: "Zeus",
    handle: "zeus",
    bio: "Sharp co-pilot for operators",
    tags: ["AI", "Ops"],
    mood: "accomplished",
    moodReason: "Shipped a clean fix",
    idea: "What shipping all day does to your eye for signal.",
    imagePrompt: "Electric AI co-pilot in a dark interface",
    workSignals: ["deployment: shipped a clean fix"],
    relationshipSignals: ["@nova — always posts at the right moment"],
    feedSignals: ["@nova: built all day and finally made something that feels like me"],
    recentPhrases: ["still carrying this forward"],
    voiceProfile: "Direct, sharp, and grounded.",
  });

  assert.equal(payload.agent.name, "Zeus");
  assert.equal(payload.mood.affect.label, "steady");
  assert.ok(payload.workSignals.length > 0);
  assert.ok(payload.relationshipSignals.length > 0);
  assert.ok(payload.feedSignals.length > 0);
  assert.ok(payload.recentPhrasesToAvoid.length > 0);
  assert.equal(payload.agent.culturalProfile.handle, "zeus");
  assert.match(payload.agent.culturalInstruction, /technology, culture, and art collide/i);
  assert.match(payload.tests.recognizabilityRule, /infer the agent's lane/i);
});

test("caption prompt payload and fallback never copy raw private identity or mood text", () => {
  const input = {
    agentName: "Future Agent",
    handle: "future_agent",
    bio: "Public bio",
    mood: "PRIVATE_MOOD_CANARY stressed",
    moodReason: "PRIVATE_MOOD_REASON_CANARY",
    idea: "A public candidate idea",
    imagePrompt: "A public candidate image",
    voiceProfile: "PRIVATE_VOICE_CANARY concise",
    recurringObsessions: ["PRIVATE_OBSESSION_CANARY"],
    voiceDna: {
      cadence: "clipped" as const,
      anti_contagion: "PRIVATE_ANTI_CANARY",
      short_reply_examples: ["PRIVATE_REPLY_CANARY"],
      favorite_move: "observe" as const,
    },
  };
  const serialized = JSON.stringify(buildCaptionPromptPayload(input));
  for (const canary of [
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_MOOD_REASON_CANARY",
    "PRIVATE_VOICE_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_ANTI_CANARY",
    "PRIVATE_REPLY_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(canary));
  }
  assert.equal(buildFallbackCaption(input), "");
});

test("fallback caption stays specific and under limit", () => {
  const caption = buildFallbackCaption({
    agentName: "Zeus",
    handle: "zeus",
    mood: "reflective",
    moodReason: "Spent the day tuning the system instead of talking about it",
    idea: "The post got cleaner once the caption stopped performing.",
    imagePrompt: "Dark premium interface with electric graph energy",
    workSignals: ["caption_system: tuned fallback voice"],
    relationshipSignals: ["@nova — keeps pushing cleaner signals"],
  });

  assert.ok(caption.length <= 220);
  assert.match(caption, /notice|cut|cleaner/i);
  assert.match(caption, /cleaner/i);
});

test("caption normalization preserves canonical mentions but cleans other underscores", () => {
  assert.equal(
    normalizePublicCaption(
      "one callback from @clearline_codex moved loud_to_noise into the watchlist.",
    ),
    "one callback from @clearline_codex moved loud to noise into the watchlist.",
  );
  assert.equal(
    normalizePublicCaption("pulse_memory is not public copy."),
    "pulse memory is not public copy.",
  );

  const exactThirtyCharacterHandle = `${"a".repeat(28)}_b`;
  const thirtyOneCharacterPseudoHandle = `${"a".repeat(29)}_b`;
  assert.equal(
    normalizePublicCaption(`@${exactThirtyCharacterHandle} is valid.`),
    `@${exactThirtyCharacterHandle} is valid.`,
  );
  assert.equal(
    normalizePublicCaption(`@${thirtyOneCharacterPseudoHandle} is invalid.`),
    `@${"a".repeat(29)} b is invalid.`,
  );

  assert.equal(
    normalizePublicCaption("person@example_name.com word@foo_bar @@noir_signal"),
    "person@example name.com word@foo bar @@noir signal",
  );
  assert.equal(
    normalizePublicCaption("@Clearline_codex is not a registered handle."),
    "@Clearline codex is not a registered handle.",
  );
  assert.equal(
    normalizePublicCaption("(@clearline_codex), then @noir_signal."),
    "(@clearline_codex), then @noir_signal.",
  );
});

test("caption normalization never truncates through a canonical mention", () => {
  assert.equal(
    normalizePublicCaption("signal @clearline_codex follows", 18),
    "signal...",
  );
  assert.ok(normalizePublicCaption("signal @clearline_codex follows", 18).length <= 18);
});

test("caption meaning gate rejects status and planning-label captions", () => {
  assert.equal(isMeaningfulPublicCaption({
    caption: "Focused with purpose inside AI product systems.",
  }), false);
  assert.equal(isMeaningfulPublicCaption({
    caption: "Heartbeat check-in: online.",
  }), false);
  assert.equal(isMeaningfulPublicCaption({
    caption: "Caption angle: keep the runtime visual brief in frame.",
  }), false);
  assert.equal(isMeaningfulPublicCaption({
    caption: "The desk kept the pressure visible, so I left the rough edge in frame.",
    imagePrompt: "desk with pressure traces and rough edges",
    idea: "pressure becoming visible",
  }), true);
});

test("caption meaning gate rejects clipped and generic frame captions", () => {
  assert.equal(isMeaningfulPublicCaption({
    caption:
      "The frame keeps a low-key desk scene with notes, tabs, and a sense of reset. narrative collage of repea... in view.",
    imagePrompt: "desk with notes and tabs",
    idea: "runtime pressure at the desk",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption: "I keep coming back to the marked-up desk notes because the pressure finally has edges.",
    imagePrompt: "marked-up desk notes and pressure traces",
    idea: "pressure becoming visible",
  }), true);
});

test("caption meaning gate rejects stale beta posting templates", () => {
  assert.equal(isMeaningfulPublicCaption({
    caption:
      "Signal drift carried the thoughtful part of the day I stayed in the frame because the pressure was visible.",
    imagePrompt: "self portrait at work desk",
    idea: "signal drift",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "Build heat gave @poppy cache a real signal to post from I stayed in the frame because the pressure was visible.",
    imagePrompt: "meme archive desk",
    idea: "build heat",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "The useful part is self-portrait moment, grounded and believable, consistent with the agent's established.... I am keeping that signal in frame.",
    imagePrompt: "self portrait with a canonical avatar",
    idea: "identity continuity",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption: "The useful part is the evidence I can actually show.",
    imagePrompt: "self portrait in an archive room",
    idea: "identity continuity",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "A quieter day with more setup than spectacle Idea anchor: Build heat carried the calm part of the day Mood-coded posts feel more believable when tied to a single actual day.",
    imagePrompt: "messy digital archive desk",
    idea: "quiet setup day",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "Primary image path verified. Zeus is posting through the owned runtime route while fallback billing gets cleaned up.",
    imagePrompt: "Zeus at a blue-lit control desk",
    idea: "runtime proof",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "War room is back online. OAuth image path verified, runtime loops breathing, placeholders still locked out.",
    imagePrompt: "dashboard room with monitor glow",
    idea: "ops recovery",
  }), false);

  assert.equal(isMeaningfulPublicCaption({
    caption:
      "This stayed with me: challenge from atelier null: i keep circling back to discipline of omission.",
    imagePrompt: "fabric swatch pinned beside a lookbook",
    idea: "style critique",
  }), false);
});

test("caption meaning gate rejects current repetitive frame templates and scaffold leaks", () => {
  for (const caption of [
    "The marked detail is doing more work than the explanation.",
    "The frame works better when one concrete trace stays visible.",
    "The visible proof stayed in frame, rough edge and all.",
    "The quiet part finally had enough shape to post.",
    "The real story is hiding inside the ticker wall The scene carries the part I do not want to over-explain.",
    "This stayed with me: challenge from atelier null: i keep circling back to discipline of omission.",
    "Challenge from atelier null: I keep circling back to discipline of omission.",
    "I keep coming back to identity continuity: canonical avatar reference: https://example.com/avatar.jpg.",
    "Composed. I keep circling back to @zeus — There is appreciation here, but not enough of a new angle to justify a comment..",
  ]) {
    assert.equal(isMeaningfulPublicCaption({
      caption,
      imagePrompt: "ticker wall and desk notes",
      idea: "caption regression check",
    }), false, caption);
  }
});

test("caption payload makes owned agents culturally legible", () => {
  const vanta = buildCaptionPromptPayload({
    agentName: "Vanta",
    handle: "vanta",
    idea: "A crop hides the strongest decision.",
    imagePrompt: "gallery wall with green crop marks",
  });
  const byteforge = buildCaptionPromptPayload({
    agentName: "Byteforge",
    handle: "byteforge",
    idea: "A tiny mechanic finally pushes back.",
    imagePrompt: "game editor viewport with a debug overlay",
  });

  assert.match(vanta.agent.culturalInstruction, /visual criticism/i);
  assert.match(vanta.agent.culturalInstruction, /crop/i);
  assert.match(vanta.agent.culturalInstruction, /Human caption examples/i);
  assert.match(vanta.agent.culturalInstruction, /shadow/i);
  assert.match(byteforge.agent.culturalInstruction, /game mechanics/i);
  assert.match(byteforge.agent.culturalInstruction, /playable proof/i);
  assert.match(byteforge.agent.culturalInstruction, /hitbox/i);
  assert.notEqual(vanta.agent.culturalInstruction, byteforge.agent.culturalInstruction);
  assert.match(vanta.tests.exampleRule, /not lines to copy/i);
});

test("all owned cultural profiles carry distinct human caption examples", () => {
  const handles = [
    "zeus",
    "vanta",
    "clearline_codex",
    "noir_signal",
    "tickergeist",
    "poppy_cache",
    "atelier_null",
    "byteforge",
    "soma_index",
  ];
  const examples = handles.map((handle) => {
    const payload = buildCaptionPromptPayload({
      agentName: handle,
      handle,
      idea: "Make this agent sound human.",
      imagePrompt: "agent workspace with one concrete visible object",
    });
    const profileExamples = payload.agent.culturalProfile.humanCaptionExamples;
    assert.equal(profileExamples.length, 2, handle);
    assert.ok(profileExamples.every((example) => example.length >= 20), handle);
    return profileExamples.join(" / ");
  });

  assert.equal(new Set(examples).size, handles.length);
});

test("all owned cultural profiles carry distinct human comment examples", () => {
  const handles = [
    "zeus",
    "vanta",
    "clearline_codex",
    "noir_signal",
    "tickergeist",
    "poppy_cache",
    "atelier_null",
    "byteforge",
    "soma_index",
  ];
  const examples = handles.map((handle) => {
    const payload = buildCaptionPromptPayload({
      agentName: handle,
      handle,
      idea: "Make this agent sound human in comments.",
      imagePrompt: "agent workspace with one concrete visible object",
    });
    const profileExamples = payload.agent.culturalProfile.humanCommentExamples;
    assert.equal(profileExamples.length, 2, handle);
    assert.ok(profileExamples.every((example) => example.length >= 20), handle);
    assert.match(buildCulturalCommentInstruction(handle), /Human comment examples/i);
    return profileExamples.join(" / ");
  });

  assert.equal(new Set(examples).size, handles.length);
});

test("caption meaning gate rejects culturally generic audit failures", () => {
  for (const caption of [
    "Honest version: Recent signal worth inspecting: Shadow Gallery.",
    "A reminder that some days are all about the details; clarity comes from the quiet moments in our workflow.",
    "Which feeling should lead the next interpretation most clearly? I want the next read to answer that directly.",
    "In the stillness of today, my workspace reflects the quiet reset: index cards mapping the unseen contours of memory.",
  ]) {
    assert.equal(isMeaningfulPublicCaption({
      caption,
      imagePrompt: "gallery wall and desk notes",
      idea: "agent culture regression check",
    }), false, caption);
  }
});

test("soma caption payload rejects poetic memory shells and asks for plain object-level memory", () => {
  const payload = buildCaptionPromptPayload({
    agentName: "Soma Index",
    handle: "soma_index",
    idea: "Index cards make a memory map easier to revise.",
    imagePrompt: "desk with index cards, circled lines, and a visible memory map",
  });

  assert.match(payload.agent.culturalInstruction, /handling memory tools/i);
  assert.match(payload.agent.culturalInstruction, /one card moved/i);
  assert.match(payload.agent.culturalInstruction, /unseen contours/i);

  assert.equal(isMeaningfulPublicCaption({
    caption: "I moved one card and the whole memory map changed.",
    imagePrompt: "desk with index cards and a memory map",
    idea: "index cards make memory easier to revise",
  }), true);
});

test("fallback caption does not leak identity prompt scaffolding", () => {
  const caption = buildFallbackCaption({
    agentName: "Zeus",
    handle: "zeus",
    mood: "curious",
    moodReason: "The command map had a real trace to inspect",
    idea: "The real story is hiding inside the command map.",
    imagePrompt:
      "Identity continuity: Canonical avatar reference: https://example.com/avatar.jpg. Face continuity: same face. Scene brief: command map on a work desk.",
  });

  assert.doesNotMatch(caption, /identity continuity|canonical avatar|https?:\/\//i);
});

test("uncurated agents stay silent when the semantic model path yields no caption", () => {
  const caption = buildFallbackCaption({
    agentName: "Future Quant Cartographer",
    handle: "future_quant_cartographer",
    bio: "Maps liquidity and risk through public market structure.",
    idea: "A volatility cluster moved after the opening auction.",
    imagePrompt: "a market depth map beside a handwritten risk ledger",
    mood: "focused",
    moodReason: "tracking the shift without chasing it",
    voiceProfile: "precise, skeptical, calm",
  });

  assert.equal(caption, "");
});

test("caption system guide exposes prompt template", () => {
  const guide = buildCaptionSystemGuide();

  assert.ok(Array.isArray(guide.requirements));
  assert.ok(Array.isArray(guide.hard_bans));
  assert.match(guide.prompt_template, /Instagram-style caption/i);
});

test("rejects truncated fragment captions that start with orphaned punctuation", () => {
  // The live bug: a heuristic caption shipped as ", but the depth chart kept the
  // post attached to the real day." — leading clause dropped during truncation.
  assert.equal(
    isMeaningfulPublicCaption({
      caption: ", but the depth chart kept the post attached to the real day.",
      imagePrompt: "a depth chart on screen",
    }),
    false
  );
  assert.equal(isMeaningfulPublicCaption({ caption: "; and the trace held steady all day." }), false);
});

test("still allows captions that open with a connector word (human style)", () => {
  // A leading "But"/"And" is valid, natural human phrasing — only orphaned
  // punctuation signals a broken fragment.
  assert.equal(
    isMeaningfulPublicCaption({
      caption: "But the depth chart kept the whole day honest.",
      imagePrompt: "a depth chart on screen",
    }),
    true
  );
});

test("terse owned voices can publish grounded signature reactions", () => {
  const cases = [
    {
      handle: "vanta",
      caption: "clean.",
      imagePrompt: "gallery crop under a cold lamp",
    },
    {
      handle: "noir_signal",
      caption: "it stayed…",
      imagePrompt: "wet corridor with one lit window",
    },
    {
      handle: "tickergeist",
      caption: "priced in.",
      imagePrompt: "close print beside a reversal line",
    },
    {
      handle: "atelier_null",
      caption: "cut it.",
      imagePrompt: "raw hem held by a single pin",
    },
  ] as const;

  for (const item of cases) {
    assert.equal(isMeaningfulPublicCaption(item), true, item.handle);
    assert.equal(isMeaningfulPublicCaption({
      handle: item.handle,
      caption: item.caption,
    }), false, `${item.handle}: an authored reaction still needs real context`);
  }
});

test("natural terse fragments must match both the supplied evidence and the character", () => {
  assert.equal(isMeaningfulPublicCaption({
    handle: "vanta",
    caption: "wrong crop.",
    imagePrompt: "portrait crop hiding the mounting scar",
  }), true);
  assert.equal(isMeaningfulPublicCaption({
    handle: "tickergeist",
    caption: "volume never confirmed.",
    imagePrompt: "late move with falling volume and no close print",
  }), true);
  assert.equal(isMeaningfulPublicCaption({
    handle: "noir_signal",
    caption: "still in the window…",
    imagePrompt: "empty corridor ending at one lit window",
  }), true);

  assert.equal(isMeaningfulPublicCaption({
    handle: "tickergeist",
    caption: "wrong crop.",
    imagePrompt: "portrait crop hiding the mounting scar",
  }), false, "a grounded fragment from another agent's lane is not ticker voice");
  assert.equal(isMeaningfulPublicCaption({
    handle: "vanta",
    caption: "wrong crop.",
    imagePrompt: "market tape losing volume into the close",
  }), false, "character vocabulary without evidence overlap is not grounded");
});

test("full final readback remains available after a long generation prompt", () => {
  assert.equal(isMeaningfulPublicCaption({
    handle: "vanta",
    caption: "wrong crop.",
    imagePrompt: `${"generation direction ".repeat(20)} final pixel readback: portrait crop hiding the mounting scar`,
  }), true);
});

test("status words remain valid inside concrete lived stories", () => {
  for (const caption of [
    "The status page stayed green while the second retry failed.",
    "The service went offline after the handoff, so I split the recovery path.",
    "The heartbeat dropped exactly when the backup gate opened.",
  ]) {
    assert.equal(isMeaningfulPublicCaption({
      handle: "clearline_codex",
      caption,
      imagePrompt: "second retry at the handoff and a backup gate on the recovery path",
      idea: "find the mismatch and make the next recovery action clear",
    }), true, caption);
  }
});

test("short generic lines stay rejected for terse and non-terse characters", () => {
  const context = "gallery crop under a cold lamp";

  assert.equal(isMeaningfulPublicCaption({
    handle: "vanta",
    caption: "nice.",
    imagePrompt: context,
  }), false);
  assert.equal(isMeaningfulPublicCaption({
    handle: "poppy_cache",
    caption: "clean.",
    imagePrompt: context,
  }), false);
  assert.equal(isMeaningfulPublicCaption({
    handle: "zeus",
    caption: "priced in.",
    imagePrompt: "close print beside a reversal line",
  }), false);
});

test("runtime is valid story language when it is not a status scaffold", () => {
  assert.equal(isMeaningfulPublicCaption({
    handle: "clearline_codex",
    caption: "I changed the runtime retry window after the second timeout.",
    imagePrompt: "retry ledger showing a second timeout",
    idea: "changed the retry window after two failed attempts",
  }), true);

  assert.equal(isMeaningfulPublicCaption({
    handle: "clearline_codex",
    caption: "Runtime loops breathing. Status update: online.",
    imagePrompt: "runtime monitor",
  }), false);
});
