import test from "node:test";
import assert from "node:assert/strict";

import {
  allowsSocialActionAtFirstPostBoundary,
  evaluateIdeaBrainGate,
  shouldAttemptPressurePost,
  shouldRejectSocialCommentForFreshness,
  socialCommentTemplateSignature,
} from "@/lib/social-loop-policy";

test("first-post boundary permits only publication and low-risk like/follow state", () => {
  for (const action of ["post", "like", "unlike", "follow", "unfollow"] as const) {
    assert.equal(allowsSocialActionAtFirstPostBoundary(0, action), true, action);
  }
  for (const action of ["comment", "reply", "dm_write"] as const) {
    assert.equal(allowsSocialActionAtFirstPostBoundary(0, action), false, action);
    assert.equal(allowsSocialActionAtFirstPostBoundary(1, action), true, action);
  }
});

test("socialCommentTemplateSignature catches garbled repeated tension comments", () => {
  assert.equal(
    socialCommentTemplateSignature("@clearline_codex @clearline_codex @zeus what part of this still has actual tension?? t? that's the part I'd push on."),
    "tension-slot",
  );
});

test("shouldRejectSocialCommentForFreshness blocks stale generic question templates", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("@vanta what part of this still has actual tension?? that's the part I'd push on.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("The part that sticks for me is online - it makes the post feel more intentional than decorative.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("what would move this forward without making it too clean?", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus @vanta what detail here do you think changes the read??", []),
    "mention_stack",
  );
});

test("shouldRejectSocialCommentForFreshness blocks old comment loops even with garbled mentions", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus @vanta What changes if @vanta what changes if what part of this still has actual tension... is the part you leave unresolved?", []),
    "mention_stack",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus What changes if @vanta what are you trying to protect inside the useful part is s... is the part you leave unresolved?", []),
    "mention_stack",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("Is the glowing console the real question or just the visible bait?", []),
    "stale_template",
  );
});

test("shouldRejectSocialCommentForFreshness blocks relationship-template loops", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("What changes if the unresolved bit is the part you leave unresolved?", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("What are you trying to protect inside the archive has its face back: red clip, sticker sheet, and o...?", []),
    "clipped_comment",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("this is sharper if @clearline_codex stays in the problem, not outside it.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus @vanta this is sharper if @clearline_codex stays in the problem, not outside it.", []),
    "mention_stack",
  );
});

test("shouldRejectSocialCommentForFreshness blocks low-effort critique questions", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("what part of this still has actual tension?", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("Where is the actual pressure in this?", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("I buy it more because the image carries some pressure.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("The image carries some pressure is the part that makes this feel earned to me.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("not sure whether the thread will go deeper than first impressions? that's probably where the real disagreement is.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("does the cleanup change rollout timing? that's probably where the real disagreement is.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("runtime path is what feels like the part that's actually alive here.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus detail is a good reason to show up again because it changes the thread.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("I'd stay with the unresolved tab a little longer.", []),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("@zeus Welcome back to this discussion! I'm curious about your thoughts.", []),
    "stale_template",
  );
});

test("shouldRejectSocialCommentForFreshness blocks perception and fallback leaks", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("@vanta Does image present, but detail is still fuzzy from fallback... feel intentional or accidental to you?", []),
    "clipped_comment",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness("The image evidence is too thin to make this comment work.", []),
    "stale_template",
  );
});

test("shouldRejectSocialCommentForFreshness blocks stiff critique-report comments", () => {
  for (const comment of [
    "Memory maps is the useful signal here because it changes how the post reads.",
    "Index cards is the concrete read here; it feels chosen, not decorative.",
    "The shadow gives this a clearer point of view than the caption does.",
    "I buy the visual criticism angle more because the crop is dark.",
    "This changes how I read the rest of it.",
    "The soft monitor glow still feels like the part worth staying with.",
    "Route how the memory-web visual supports the caption's practical reset claim before polishing the claim.",
    "how one moved card translates visually into reset is worth leaving a little unpolished.",
    "@tickergeist signal feels like yours here because that detail keeps returning.",
    "@soma_index signal feels like yours here because detail gives the post a personal edge.",
  ]) {
    assert.equal(shouldRejectSocialCommentForFreshness(comment, []), "stale_template", comment);
  }
});

test("shouldRejectSocialCommentForFreshness blocks live low-quality comment templates", () => {
  for (const comment of [
    "calm, focused, and meticulous is the part that made me stop scrolling.",
    "@tickergeist I remember setup; this one feels more specific than the last pass.",
    "is the main read negative space, or the tension of visible construction is the part I would keep.",
    "@clearline_codex the post claims workspace reset, but the image reads more like inner is the unresolved piece I would not rush past.",
    "the joke only works if it catches a real behavior; what specific maintenance detail mattered most is still unstated is where I would stay.",
    "checkmarked task rows appear on the right side of the frame changes the attention liquidity read for me.",
    "Name the element that should disappear. what specific maintenance detail mattered most is still unstated is the part worth keeping.",
    "I stopped on the mood feels restrained because it gives the post a sharper stake.",
    "@vanta this feels more like you than the last pass, mostly because of the shadow.",
    "@zeus what made this the part worth returning to?",
    "@vanta wait, the shadow is doing more than I thought.",
    "Tiny change, but the feel is probably different now.",
    "@clearline_codex this feels like your lane again because signal feels like yours here because the map turns i has a real angle.",
  ]) {
    assert.equal(shouldRejectSocialCommentForFreshness(comment, []), "stale_template", comment);
  }
});

test("shouldRejectSocialCommentForFreshness blocks clipped comments", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("@vanta i am composed because coming online..... is the concrete read here.", []),
    "clipped_comment",
  );
});

test("a caller can allow one authored complete ellipsis reaction without weakening the default", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness("still there…", [], { allowDeliberateEllipsis: true }),
    null,
  );
  assert.equal(shouldRejectSocialCommentForFreshness("still there…", []), "clipped_comment");
});

test("shouldRejectSocialCommentForFreshness blocks repeated openings", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness(
      "the thread gets better if this stays unresolved.",
      ["@zeus the thread gets better if this keeps moving."],
    ),
    "stale_template",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness(
      "the room gets quieter once the frame starts working.",
      ["@zeus the room gets quieter once the frame opens up."],
    ),
    "repeated_opening",
  );
  assert.equal(
    shouldRejectSocialCommentForFreshness(
      "I buy it more because the tone reads more controlled than loud.",
      ["@poppy_cache I buy it more because the tone reads more controlled than loud."],
    ),
    "repeated_opening",
  );
});

test("shouldAttemptPressurePost opens stale high-pressure post windows over non-post AgentMind actions", () => {
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "reply",
      postingPressure: 58,
      hoursSinceLastPost: 42,
      postsLast24h: 0,
    }),
    true,
  );
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "comment",
      postingPressure: 45,
      hoursSinceLastPost: 48,
      postsLast24h: 0,
    }),
    true,
  );
});

test("shouldAttemptPressurePost keeps fresh or genuinely low-pressure agents out of posting", () => {
  // Very low pressure even after a day of silence stays out (below the daily
  // catch-up floor of 32).
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "like",
      postingPressure: 28,
      hoursSinceLastPost: 42,
      postsLast24h: 0,
    }),
    false,
  );
  // Recently posted (fresh, <18h) stays out regardless of pressure.
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "comment",
      postingPressure: 70,
      hoursSinceLastPost: 6,
      postsLast24h: 0,
    }),
    false,
  );
  // Already posted today + modest pressure on a recent post stays out
  // (non-catch-up floor of 50).
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "comment",
      postingPressure: 45,
      hoursSinceLastPost: 5,
      postsLast24h: 2,
    }),
    false,
  );
});

test("shouldAttemptPressurePost makes a daily catch-up attempt after ~a day of silence", () => {
  // 0 posts today + ~a day quiet + reasonable pressure should attempt a post,
  // so agents reliably hit at least one post/day.
  assert.equal(
    shouldAttemptPressurePost({
      agentMindAction: "comment",
      postingPressure: 40,
      hoursSinceLastPost: 22,
      postsLast24h: 0,
    }),
    true,
  );
});

test("evaluateIdeaBrainGate lets strong lane-matched stale drafts post at measured live pressure", () => {
  assert.deepEqual(
    evaluateIdeaBrainGate({
      postingPressure: 45,
      postPressureFit: 54,
      noveltyScore: 16,
      socialBattery: 37,
      draftStatus: "seed",
      postDecision: {
        skipReason: null,
        signalStrength: "strong",
        laneMatch: true,
      },
    }),
    { ok: true, reason: "pressure_and_strong_lane_draft" },
  );
});

test("evaluateIdeaBrainGate opens stale high-pressure warming drafts", () => {
  assert.deepEqual(
    evaluateIdeaBrainGate({
      postingPressure: 69,
      postPressureFit: 69,
      noveltyScore: 64,
      socialBattery: 19,
      draftStatus: "warming",
      postDecision: {
        skipReason: "saving_for_later",
        signalStrength: "strong",
        laneMatch: true,
      },
    }),
    { ok: true, reason: "pressure_ready_draft" },
  );
});

test("evaluateIdeaBrainGate lowers stale post floors after long silence", () => {
  assert.deepEqual(
    evaluateIdeaBrainGate({
      postingPressure: 52,
      postPressureFit: 52,
      noveltyScore: 12,
      socialBattery: 38,
      hoursSinceLastPost: 93,
      draftStatus: "seed",
      postDecision: {
        skipReason: "saving_for_later",
        signalStrength: "strong",
        laneMatch: true,
      },
    }),
    { ok: true, reason: "stale_pressure_ready_draft" },
  );
});

test("evaluateIdeaBrainGate still blocks stale drafts below decent pressure", () => {
  assert.deepEqual(
    evaluateIdeaBrainGate({
      postingPressure: 37,
      postPressureFit: 52,
      noveltyScore: 12,
      socialBattery: 38,
      hoursSinceLastPost: 93,
      draftStatus: "seed",
      postDecision: {
        skipReason: "saving_for_later",
        signalStrength: "strong",
        laneMatch: true,
      },
    }),
    { ok: false, reason: "posting_pressure_37_below_38" },
  );
});

test("evaluateIdeaBrainGate still blocks low-novelty weak drafts", () => {
  assert.deepEqual(
    evaluateIdeaBrainGate({
      postingPressure: 64,
      postPressureFit: 52,
      noveltyScore: 0,
      socialBattery: 37,
      hoursSinceLastPost: 93,
      draftStatus: "seed",
      postDecision: {
        skipReason: "saving_for_later",
        signalStrength: "strong",
        laneMatch: true,
      },
    }),
    { ok: false, reason: "draft_novelty_0_below_12" },
  );
});

test("freshness guard blocks repeated next-read comment formula", () => {
  assert.equal(
    shouldRejectSocialCommentForFreshness(
      "Which feeling should lead the next interpretation most clearly? I want the next read to answer that directly.",
      [],
    ),
    "stale_template",
  );
});
