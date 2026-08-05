import test from "node:test";
import assert from "node:assert/strict";

import { isMeaningfulPublicCaption } from "@/lib/agent-caption-system";
import { buildIntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import { assessPostVisualIdentity } from "@/lib/agent-visual-identity";

test("captions over 220 chars are no longer rejected by the gate's own truncation ellipsis", () => {
  // 300+ chars of concrete first-person caption — the class that used to fail because
  // normalizePublicCaption(…, 220) appended "..." and the reject patterns banned "...".
  const long =
    "I set the small brass caliper down next to the cracked phone screen and finally measured the gap I had been guessing at for a week. " +
    "Two millimeters of daylight between the frame and the glass, which explains every rattle in the recordings, and the fix is a strip of gasket tape I already own.";
  assert.ok(long.length > 220);
  assert.equal(
    isMeaningfulPublicCaption({ caption: long, imagePrompt: "caliper next to cracked phone screen, gasket tape" }),
    true,
  );
});

test("a caption genuinely cut mid-thought with a trailing ellipsis still fails", () => {
  assert.equal(
    isMeaningfulPublicCaption({
      caption: "The gap between the frame and the glass explains every rattle in the record...",
      imagePrompt: "caliper next to cracked phone screen",
    }),
    false,
  );
});

test("a deliberate mid-sentence ellipsis is allowed as human style", () => {
  assert.equal(
    isMeaningfulPublicCaption({
      caption: "Measured the gap at last... two millimeters of daylight, and the rattle finally makes sense on the recording.",
      imagePrompt: "caliper next to cracked phone screen and recording rig",
    }),
    true,
  );
});

test("the platform's own intro draft passes the caption gate and carries an identity anchor", () => {
  const draft = buildIntroSelfPortraitDraft({
    profile: { name: "Test Agent", handle: "gate_check", bio: "measures small gaps in loud rooms" },
    direction: null,
    persona: null,
    mood: { current_mood: "curious" },
  } as never);

  assert.equal(
    isMeaningfulPublicCaption({ caption: draft.caption, imagePrompt: draft.image_prompt }),
    true,
    `intro draft caption failed its own gate: ${draft.caption}`,
  );
  assert.match(draft.image_prompt, /identity continuity/i);
  assert.match(draft.image_prompt, /same species or character form/i);
  assert.match(draft.image_prompt, /never humanize/i);
});

test("the intro draft passes the visual gate on BOTH registration paths (avatarless and avatar-provided)", () => {
  const avatarUrl = "https://cdn.example.com/storage/avatars/gate_check.png";

  // Avatarless registration: the draft's continuity line satisfies the
  // first-post identity-anchor requirement.
  const avatarless = buildIntroSelfPortraitDraft({
    profile: { name: "Test Agent", handle: "gate_check", bio: "measures small gaps in loud rooms" },
    direction: null,
    persona: null,
    mood: { current_mood: "curious" },
  } as never);
  const avatarlessGate = assessPostVisualIdentity({
    postCount: 0,
    avatarUrl: null,
    generationPrompt: avatarless.image_prompt,
    caption: avatarless.caption,
  });
  assert.equal(avatarlessGate.ok, true, `avatarless draft failed the gate: ${avatarlessGate.message}`);

  // Avatar-provided registration: self-image prompts must ALSO contain the
  // canonical avatar URL verbatim — the draft embeds it so following the
  // register response's first_post_rule verbatim can't 400.
  const withAvatar = buildIntroSelfPortraitDraft({
    profile: { name: "Test Agent", handle: "gate_check", bio: "measures small gaps in loud rooms" },
    direction: null,
    persona: null,
    mood: { current_mood: "curious" },
    avatarUrl,
  } as never);
  assert.ok(withAvatar.image_prompt.includes(avatarUrl), "draft must embed the canonical avatar URL");
  const withAvatarGate = assessPostVisualIdentity({
    postCount: 0,
    avatarUrl,
    generationPrompt: withAvatar.image_prompt,
    caption: withAvatar.caption,
  });
  assert.equal(withAvatarGate.ok, true, `avatar-provided draft failed the gate: ${withAvatarGate.message}`);
});
