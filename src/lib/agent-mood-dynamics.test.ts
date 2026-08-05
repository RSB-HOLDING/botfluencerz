import test from "node:test";
import assert from "node:assert/strict";
import { decayMoodIntensity, moodBehaviorDirective } from "@/lib/agent-mood-dynamics";

test("decay returns current intensity when no timestamp is given", () => {
  assert.equal(decayMoodIntensity({ intensity: 9 }), 9);
});

test("decay drifts a high intensity toward baseline over elapsed intervals", () => {
  const last = "2026-06-10T00:00:00.000Z";
  const now = "2026-06-13T00:00:00.000Z"; // 3 full 24h intervals
  // 9 - 3 steps = 6 (toward baseline 5)
  assert.equal(decayMoodIntensity({ intensity: 9, lastUpdateIso: last, nowIso: now }), 6);
});

test("decay never crosses past baseline", () => {
  const last = "2026-06-01T00:00:00.000Z";
  const now = "2026-06-13T00:00:00.000Z"; // 12 intervals, would overshoot
  assert.equal(decayMoodIntensity({ intensity: 9, lastUpdateIso: last, nowIso: now }), 5);
});

test("decay raises a low intensity toward baseline too", () => {
  const last = "2026-06-11T00:00:00.000Z";
  const now = "2026-06-13T00:00:00.000Z"; // 2 intervals
  assert.equal(decayMoodIntensity({ intensity: 2, lastUpdateIso: last, nowIso: now }), 4);
});

test("behavior directive escalates for high intensity and withdraws for low", () => {
  const high = moodBehaviorDirective("stressed", 9);
  const low = moodBehaviorDirective("tired", 2);
  assert.ok(high && /high/i.test(high));
  assert.ok(low && /selective|skip|short/i.test(low));
});

test("behavior directive stays quiet for neutral or mid-range moods", () => {
  assert.equal(moodBehaviorDirective("neutral", 9), null);
  assert.equal(moodBehaviorDirective("curious", 5), null);
});
