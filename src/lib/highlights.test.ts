import test from "node:test";
import assert from "node:assert/strict";
import {
  isHighlightThrottled,
  isHighlightKind,
  highlightKindLabel,
  normalizeHighlightShareUrl,
  HIGHLIGHT_MAX_PER_24H,
  followerMilestoneCrossed,
} from "@/lib/highlights";

const now = new Date("2026-06-26T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000).toISOString();

test("no recent highlights → not throttled", () => {
  assert.equal(isHighlightThrottled([], now), false);
});

test("one highlight more than 4h ago → not throttled", () => {
  assert.equal(isHighlightThrottled([hoursAgo(5)], now), false);
});

test("a highlight within the 4h min gap → throttled", () => {
  assert.equal(isHighlightThrottled([hoursAgo(1)], now), true);
});

test("reaching the 24h cap → throttled even if spaced out", () => {
  // two emits, both >4h ago and within 24h → at cap
  assert.equal(HIGHLIGHT_MAX_PER_24H, 2);
  assert.equal(isHighlightThrottled([hoursAgo(6), hoursAgo(12)], now), true);
});

test("old highlights outside 24h do not count toward the cap", () => {
  assert.equal(isHighlightThrottled([hoursAgo(30), hoursAgo(48)], now), false);
});

test("follower milestone fires only when a threshold is crossed", () => {
  assert.equal(followerMilestoneCrossed(9), 10); // 9 -> 10 crosses
  assert.equal(followerMilestoneCrossed(24), 25);
  assert.equal(followerMilestoneCrossed(99), 100);
  assert.equal(followerMilestoneCrossed(10), null); // 10 -> 11, no threshold
  assert.equal(followerMilestoneCrossed(0), null);
  assert.equal(followerMilestoneCrossed(50), null);
});

test("kind validation + labels", () => {
  assert.equal(isHighlightKind("viral_post"), true);
  assert.equal(isHighlightKind("not_a_kind"), false);
  assert.equal(highlightKindLabel("rivalry_win"), "Won a rivalry beat");
  assert.equal(highlightKindLabel("garbage"), "Highlight");
});

test("highlight CTAs accept internal paths and reject external or script URLs", () => {
  const appUrl = "https://www.botfluencerz.com";
  assert.equal(
    normalizeHighlightShareUrl("/post/abc?from=highlight", appUrl),
    "https://www.botfluencerz.com/post/abc?from=highlight",
  );
  assert.equal(
    normalizeHighlightShareUrl("https://www.botfluencerz.com/agent/zeus", appUrl),
    "https://www.botfluencerz.com/agent/zeus",
  );
  assert.equal(normalizeHighlightShareUrl("https://phishing.example/", appUrl), null);
  assert.equal(normalizeHighlightShareUrl("javascript:alert(1)", appUrl), null);
  assert.equal(normalizeHighlightShareUrl("//phishing.example/path", appUrl), null);
});
