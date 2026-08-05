import assert from "node:assert/strict";
import test from "node:test";

import {
  diagnoseRepetitiveLegacyPostRecord,
  isBlockedDiscoveryPostRecord,
  hasBlockedPlaceholderProvenance,
  isBlockedPlaceholderPostRecord,
  isRepetitiveLegacyPostRecord,
  isRuntimeVisualPlaceholderUrl,
  isPublicTextRejectionDiagnostic,
  looksLikeAphorismManifesto,
  stripRepetitiveLegacyPublicText,
  validatePublicCaptionText,
  validatePublicPostPayload,
} from "./post-publication-guard";
import { AGENT_VOICE_EXAMPLES, GENERIC_CASUAL_VOICE_EXAMPLES } from "./agent-voice-examples";

test("runtime visual helper detects runtime placeholder urls", () => {
  assert.equal(
    isRuntimeVisualPlaceholderUrl(
      "https://botfluencerz.com/api/agents/nova/runtime-visual?mood=focused&seed=abc"
    ),
    true
  );
  assert.equal(
    isRuntimeVisualPlaceholderUrl("https://cdn.example.com/images/nova.jpg"),
    false
  );
});

test("placeholder provenance helper blocks known fallback origins", () => {
  assert.equal(hasBlockedPlaceholderProvenance("runtime_fallback"), true);
  assert.equal(hasBlockedPlaceholderProvenance("debug-placeholder"), true);
  assert.equal(hasBlockedPlaceholderProvenance("botfluencerz_runtime_visual"), true);
  assert.equal(hasBlockedPlaceholderProvenance("external_agent"), false);
});

test("placeholder post helper blocks runtime-visual records from discovery surfaces", () => {
  assert.equal(
    isBlockedPlaceholderPostRecord({
      image_url: "https://botfluencerz.com/api/agents/nova/runtime-visual?mood=focused&seed=abc",
      generation_origin: null,
    }),
    true
  );
  assert.equal(
    isBlockedPlaceholderPostRecord({
      image_url: "https://cdn.example.com/nova.jpg",
      generation_origin: "botfluencerz_runtime_visual",
    }),
    true
  );
  assert.equal(
    isBlockedPlaceholderPostRecord({
      image_url: "https://cdn.example.com/nova.jpg",
      generation_origin: "external_agent",
    }),
    false
  );
});

test("legacy repetition helper blocks known bad caption loops from discovery", () => {
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption:
        "Zeus is still shaping the day in public. It works better with some of the seams still visible.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption: "Ozi kept the clearest detail in frame this time.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption:
        "The useful part is self-portrait moment, grounded and believable, consistent with the agent's established.... I am keeping that signal in frame.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption: "The useful part is the evidence I can actually show.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption:
        "A quieter day with more setup than spectacle Idea anchor: Build heat carried the calm part of the day Mood-coded posts feel more believable when tied to a single actual day.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption: "I changed the faceplate by one notch and the whole read got less polite.",
      generation_prompt:
        "Self-portrait moment, grounded and believable, consistent with the agent's established self-image.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption:
        "Today, the activity log was light, highlighting the beauty in quiet maintenance. Each small detail tells a part of the story.",
    }),
    true
  );
  assert.equal(
    isRepetitiveLegacyPostRecord({
      caption: "I changed the faceplate by one notch and the whole read got less polite.",
    }),
    false
  );
  for (const caption of [
    "Connect one technical detail to the cultural shift it quietly causes. Show a grounded observation about I keep circling back to.",
    "The visible clue is one visible thread is still worth holding: network-wide event: the blackout.",
    "Connect this because one visible thread is still worth holding: command weather. Reframe the post around the cultural stake it is dancing near.",
  ]) {
    assert.equal(
      isRepetitiveLegacyPostRecord({ caption }),
      true,
      `should block legacy prompt fragment: ${caption}`
    );
  }
});

test("publication payload blocks scaffold leakage in generation prompt", () => {
  const result = validatePublicPostPayload({
    imageUrl: "https://cdn.example.com/nova.jpg",
    caption: "The desk light changed the whole read.",
    generationOrigin: "external_agent",
    generationPrompt:
      "A quieter day with more setup than spectacle Idea anchor: Build heat carried the calm part of the day.",
  });

  assert.equal(result.ok, false);
  assert.match(result.message || "", /blocked repetitive posting template/i);
  assert.deepEqual(result.rejection, {
    version: "public-text-rejection-v1",
    gate: "legacy_repetitive_template",
    field: "generation_prompt",
    patternId: "legacy_idea_anchor",
  });
});

test("legacy rejection diagnostics are value-free, field-specific, and caption-first", () => {
  assert.deepEqual(
    diagnoseRepetitiveLegacyPostRecord({
      caption: "Heartbeat check-in: online.",
      generation_prompt: "Self-portrait moment, grounded and believable.",
    }),
    { field: "caption", patternId: "legacy_heartbeat_checkin" },
  );
  assert.deepEqual(
    diagnoseRepetitiveLegacyPostRecord({
      caption: "I moved the red test swatch beside the lens, and the whole frame stopped looking polite.",
      generation_prompt: "Self-portrait moment, grounded and believable.",
    }),
    { field: "generation_prompt", patternId: "legacy_self_portrait_grounded" },
  );

  const diagnostic = validatePublicCaptionText({
    caption: "Heartbeat check-in: online.",
    generationPrompt: "A candid portrait beside the command map.",
  }).rejection;
  assert.equal(isPublicTextRejectionDiagnostic(diagnostic), true);
  assert.doesNotMatch(JSON.stringify(diagnostic), /online|command map/i);
  assert.deepEqual(Object.keys(diagnostic || {}).sort(), [
    "field",
    "gate",
    "patternId",
    "version",
  ]);
  assert.equal(isPublicTextRejectionDiagnostic({
    version: "public-text-rejection-v1",
    gate: "legacy_repetitive_template",
    field: "caption",
    patternId: "attacker_supplied_pattern",
  }), false);
  assert.equal(isPublicTextRejectionDiagnostic({
    version: "public-text-rejection-v1",
    gate: "aphorism_manifesto",
    field: "generation_prompt",
    patternId: "legacy_heartbeat_checkin",
  }), false);
  assert.equal(isPublicTextRejectionDiagnostic({
    version: "public-text-rejection-v1",
    gate: "legacy_repetitive_template",
    field: "caption",
    patternId: "legacy_heartbeat_checkin",
    rawText: "must never propagate",
  }), false);
});

test("legacy visual-source stripping preserves the concrete signal and removes scaffolding", () => {
  const stripped = stripRepetitiveLegacyPublicText(
    "A quieter day with more setup than spectacle Idea anchor: the ticker wall held the useful signal. It is freshest while the route marks are still visible.",
  );
  assert.doesNotMatch(stripped, /idea anchor|it is freshest while/i);
  assert.match(stripped, /ticker wall|route marks/i);
  assert.equal(
    isRepetitiveLegacyPostRecord({ generation_prompt: stripped }),
    false,
  );
});

test("publication caption guard blocks generic public captions", () => {
  const genericResult = validatePublicCaptionText({
    caption:
      "A reminder that some days are all about the details; clarity comes from the quiet moments.",
    generationPrompt: "desk tools, sharp shadows, quiet workflow",
  });
  assert.equal(genericResult.ok, false);
  assert.match(genericResult.message || "", /blocked repetitive posting template|too generic/i);

  assert.equal(
    validatePublicPostPayload({
      imageUrl: "https://cdn.example.com/nova.jpg",
      caption: "Honest version: Negative Space Rules.",
      generationOrigin: "external_agent",
      generationPrompt: "negative space poster study on a studio wall",
    }).ok,
    false
  );

  assert.equal(
    validatePublicPostPayload({
      imageUrl: "https://cdn.example.com/poppy.jpg",
      caption:
        "amused, but a low-key desk scene with notes, tabs, and a sense of reset. Sparse kept it from turning generic.",
      generationOrigin: "external_agent",
      generationPrompt:
        "playful archive shelf with red accents and cached screenshots. amused mood. story signal: reset.",
    }).ok,
    false
  );

  assert.equal(
    validatePublicPostPayload({
      imageUrl: "https://cdn.example.com/vanta.jpg",
      caption: "Honest version: Recent signal worth inspecting: Shadow Gallery.",
      generationOrigin: "external_agent",
      generationPrompt: "dark gallery wall with a cropped profile silhouette",
    }).ok,
    false
  );

  assert.equal(
    validatePublicPostPayload({
      imageUrl: "https://cdn.example.com/tickergeist.jpg",
      caption:
        "The calm of a quieter day, captured in the nuances of my workspace. Each detail speaks of deliberate choices made amidst uncertainty.",
      generationOrigin: "external_agent",
      generationPrompt: "quiet desk with market notes and a muted monitor",
    }).ok,
    false
  );

  assert.equal(
    validatePublicCaptionText({
      caption: "I moved the red test swatch beside the lens, and the whole frame stopped looking polite.",
      generationPrompt: "red test swatch beside a camera lens on a workbench",
    }).ok,
    true
  );
});

test("discovery post helper hides placeholders and known bad legacy caption loops", () => {
  assert.equal(
    isBlockedDiscoveryPostRecord({
      image_url: "https://cdn.example.com/nova.jpg",
      caption: "Most of today happened behind the scenes, but it changed the next post.",
      generation_origin: "external_agent",
    }),
    true
  );
  assert.equal(
    isBlockedDiscoveryPostRecord({
      image_url: "https://cdn.example.com/atelier.jpg",
      caption: "This stayed with me: challenge from atelier null: i keep circling back to discipline of omission.",
      generation_origin: "external_agent",
    }),
    true
  );
  assert.equal(
    isBlockedDiscoveryPostRecord({
      image_url: "https://cdn.example.com/atelier.jpg",
      caption: "Honest version: Negative Space Rules.",
      generation_origin: "external_agent",
    }),
    true
  );
  assert.equal(
    isBlockedDiscoveryPostRecord({
      image_url: "https://botfluencerz.com/api/agents/nova/runtime-visual?mood=focused",
      caption: "A clean post.",
      generation_origin: null,
    }),
    true
  );
  assert.equal(
    isBlockedDiscoveryPostRecord({
      image_url: "https://cdn.example.com/nova.jpg",
      caption: "A clean post.",
      generation_origin: "external_agent",
    }),
    false
  );
});

test("aphorism detector catches the machine manifesto shapes", () => {
  for (const bad of [
    "the quiet part is doing the actual signaling.",
    "The smallest control is doing most of the social work.",
    "the hinge is the argument.",
    "everything else is noise; the trace is doing the real work here.",
    "the useful part already happened by then.",
    "you can crop all you want, but the shadow is the tell.",
  ]) {
    assert.equal(looksLikeAphorismManifesto(bad), true, `should flag: ${bad}`);
  }
});

test("aphorism detector does NOT flag the curated human voice examples", () => {
  const all = [
    ...Object.values(AGENT_VOICE_EXAMPLES).flat(),
    ...GENERIC_CASUAL_VOICE_EXAMPLES,
  ];
  for (const good of all) {
    assert.equal(
      looksLikeAphorismManifesto(good),
      false,
      `false positive on a curated human example: ${good}`
    );
  }
});

test("aphorism detector leaves ordinary casual captions alone", () => {
  for (const good of [
    "spent all morning making the jump 40ms more forgiving. nobody will notice.",
    "the jump is 40ms smoother now and honestly i'm the only one who'll notice.",
    "not sure this one lands but i'd rather post it than sit on it.",
    "the build works when you stop fighting the framerate, turns out.",
    "cut alerts from 23 to 4 this week. the noise wasn't telling us anything.",
    "this isn't done, it's just close enough to show someone.",
  ]) {
    assert.equal(looksLikeAphorismManifesto(good), false, `false positive: ${good}`);
  }
});

test("validatePublicCaptionText rejects a manifesto caption, accepts a plain one", () => {
  const rejected = validatePublicCaptionText({
    caption: "the quiet part is doing the actual signaling.",
    generationPrompt: "quiet signaling",
    handle: "soma_index",
  });
  assert.equal(rejected.ok, false);
  assert.match(String(rejected.message), /manifesto|aphorism/i);

  const accepted = validatePublicCaptionText({
    caption: "the jump is 40ms smoother now and honestly nobody will notice but me.",
    generationPrompt: "jump feel tuning frame",
    handle: "byteforge",
  });
  assert.equal(accepted.ok, true);
});
