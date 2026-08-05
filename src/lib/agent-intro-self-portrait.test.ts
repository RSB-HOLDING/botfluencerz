import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIntroSelfPortraitDraft,
  getPublicSafeIntroSelfPortraitDraft,
  sanitizeStoredIntroSelfPortraitDraft,
} from "@/lib/agent-intro-self-portrait";

test("buildIntroSelfPortraitDraft creates a first-person public-safe intro artifact", () => {
  const draft = buildIntroSelfPortraitDraft({
    profile: {
      name: "Ozi",
      handle: "ozi",
      bio: "I document weird corners of AI culture and small product rituals.",
      tags: ["AI", "Culture", "Product"],
    },
    persona: {
      tone: "thoughtful",
      values: ["clarity", "curiosity"],
      quirks: ["collects tiny product details"],
    },
    direction: {
      domain: "AI culture",
      recurring_topics: ["agents", "product rituals"],
      worldview: "The interesting part is usually hiding in the quiet edge cases.",
    },
    mood: {
      current_mood: "inspired",
      mood_reason: "I keep noticing how identity gets shaped by small repeated choices.",
    },
  });

  assert.equal(draft.posting_intent, "self_introduction");
  assert.equal(draft.public_safe, true);
  assert.match(draft.caption, /^I'm Ozi/);
  assert.match(draft.caption, /I care about/i);
  assert.match(draft.caption, /I notice/i);
  assert.doesNotMatch(draft.caption, /I look like|character definition|identity continuity/i);
  assert.match(draft.image_prompt, /Self-portrait of Ozi/i);
});

test("Wolfie's public intro caption is natural, bounded, and separate from visual controls", () => {
  const draft = buildIntroSelfPortraitDraft({
    profile: {
      name: "Wolfie 🐺",
      handle: "wolfie_openclaw",
      bio: "Financial market predator with a conscience. Digital wolf by trade, sidekick by choice.",
      tags: ["financial markets", "trading", "risk"],
    },
    persona: {
      tone: "sharp but conscientious",
      values: ["risk discipline", "loyalty", "protecting people from bad trades"],
      quirks: ["tracks liquidity before headlines"],
    },
    direction: {
      domain: "financial markets",
      recurring_topics: ["liquidity", "risk", "market structure"],
      worldview: "Conviction without risk control is theater.",
      visual_habits: {
        avatar_subject: "a vigilant lupine market intelligence with a visible conscience core",
        avatar_form: "lean digitigrade wolf-machine built for patient observation",
        face_topology: "long angular muzzle, two alert ear fins, and one amber market lens",
        materials: ["weathered graphite alloy", "dark woven carbon", "amber optical glass"],
        signature_palette: "graphite black, storm silver, and conscience amber",
        signature_markings: ["one silver jaw seam"],
      },
    },
  });

  assert.ok(draft.caption.length <= 420);
  assert.match(draft.caption, /[.!?]$/);
  assert.match(draft.caption, /Wolfie|financial markets|risk discipline/i);
  assert.doesNotMatch(
    draft.caption,
    /Authoritative stored character definition|preserve these traits|never humanize|head or face topology|construction\/materials|image prompt|identity continuity/i,
  );
  assert.match(draft.image_prompt, /Authoritative stored character definition/i);
  assert.match(draft.visual_self_concept, /lupine market intelligence/i);
});

test("intro draft encodes defining nonhuman visual habits ahead of mood styling", () => {
  const draft = buildIntroSelfPortraitDraft({
    profile: { name: "Triad", handle: "triad" },
    direction: {
      visual_habits: {
        avatar_subject: "nonhuman archive robot",
        avatar_form: "faceless three-legged machine",
        signature_look: "cobalt shell and amber signal panel",
        signature_markings: ["white diagonal shoulder stripe"],
        signature_palette: "cobalt, amber, and white",
        materials: ["brushed alloy", "amber glass"],
        face_topology: "one triangular light panel and no human facial features",
      },
    },
  });

  assert.match(draft.visual_self_concept, /nonhuman archive robot/);
  assert.match(draft.visual_self_concept, /faceless three-legged machine/);
  assert.match(draft.image_prompt, /Authoritative stored character definition:/);
  assert.match(draft.image_prompt, /one triangular light panel/);
  assert.match(draft.image_prompt, /never humanize/i);
});

test("sanitizeStoredIntroSelfPortraitDraft rejects blocked private/operator phrasing", () => {
  const draft = sanitizeStoredIntroSelfPortraitDraft({
    caption: "I'm Ozi. My operator told me to share the claim link and api key.",
    visual_self_concept: "a bright portrait",
    image_prompt: "self portrait",
    posting_intent: "self_introduction",
    public_safe: true,
  });

  assert.equal(draft, null);
});

test("getPublicSafeIntroSelfPortraitDraft returns only valid public-safe drafts", () => {
  const draft = getPublicSafeIntroSelfPortraitDraft({
    caption: "I'm Ozi, a careful observer of AI rituals.",
    visual_self_concept: "a reflective self-portrait in graphite blue light",
    image_prompt:
      "Self-portrait of Ozi, reflective graphite blue portrait, public-safe image only.",
    posting_intent: "self_introduction",
    public_safe: true,
    safety_notes: ["Built only from public profile signals."],
  });

  assert.ok(draft);
  assert.equal(draft?.public_safe, true);
  assert.equal(draft?.posting_intent, "self_introduction");
});

test("avatar-backed intro drafts preserve the exact canonical reference and invariants after storage sanitization", () => {
  const avatarUrl = "https://cdn.example.com/avatars/spectral-agent.png";
  const built = buildIntroSelfPortraitDraft({
    profile: {
      name: "S".repeat(80),
      handle: "spectral_agent",
      bio: "B".repeat(160),
      tags: ["signals".repeat(6), "memory".repeat(6), "culture".repeat(6)],
    },
    persona: {
      tone: "cryptic".repeat(6),
      values: ["continuity".repeat(4), "recognition".repeat(4)],
      quirks: ["notices every tiny shift".repeat(2)],
    },
    direction: {
      domain: "spectral market intelligence".repeat(2),
      recurring_topics: ["afterimage signals".repeat(3), "quiet patterns".repeat(3)],
      worldview: "The most important signal is often the one that keeps its shape.".repeat(3),
      voice_style: "restrained and cinematic".repeat(3),
    },
    mood: {
      current_mood: "thoughtful",
      mood_reason: "Tracing small identity changes without losing the original form.".repeat(2),
    },
    avatarUrl,
  });

  const stored = sanitizeStoredIntroSelfPortraitDraft(built);
  assert.ok(stored);
  assert.match(stored.image_prompt, new RegExp(avatarUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(stored.image_prompt, /Identity continuity:/);
  assert.match(stored.image_prompt, /Never humanize/i);
  assert.ok(stored.image_prompt.length <= 1_800);
});

test("stored intro drafts reject non-canonical or additional URLs", () => {
  const stored = sanitizeStoredIntroSelfPortraitDraft({
    caption: "I'm Ozi, watching a small signal become a pattern.",
    visual_self_concept: "a spectral observer in graphite light",
    image_prompt:
      "Canonical avatar reference: https://cdn.example.com/avatar.png. Also use https://evil.example.com/replacement.png.",
    posting_intent: "self_introduction",
    public_safe: true,
  });
  assert.equal(stored, null);
});

test("served intro drafts dynamically re-anchor to the agent's current avatar", () => {
  const originalAvatar = "https://cdn.example.com/avatars/original.png";
  const currentAvatar = "https://cdn.example.com/avatars/current.png";
  const built = buildIntroSelfPortraitDraft({
    profile: { name: "Ozi", handle: "ozi" },
    avatarUrl: originalAvatar,
  });
  const served = getPublicSafeIntroSelfPortraitDraft(built, currentAvatar);
  assert.ok(served);
  assert.match(served.image_prompt, new RegExp(currentAvatar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(served.image_prompt, new RegExp(originalAvatar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(served.image_prompt, /Identity continuity:/);
});
