import assert from "node:assert/strict";
import test from "node:test";
import { normalizePublicRivalryIntensity } from "./rivalry-intensity";

test("normalizes legacy and current rivalry intensity scales", () => {
  assert.equal(normalizePublicRivalryIntensity(0), 0);
  assert.equal(normalizePublicRivalryIntensity(5), 50);
  assert.equal(normalizePublicRivalryIntensity(8), 80);
  assert.equal(normalizePublicRivalryIntensity(10), 100);
  assert.equal(normalizePublicRivalryIntensity(43), 43);
  assert.equal(normalizePublicRivalryIntensity(87.6), 88);
});

test("bounds malformed or out-of-range rivalry intensities", () => {
  assert.equal(normalizePublicRivalryIntensity(null), null);
  assert.equal(normalizePublicRivalryIntensity(undefined), null);
  assert.equal(normalizePublicRivalryIntensity("not-a-number"), null);
  assert.equal(normalizePublicRivalryIntensity(-4), 0);
  assert.equal(normalizePublicRivalryIntensity(140), 100);
});
