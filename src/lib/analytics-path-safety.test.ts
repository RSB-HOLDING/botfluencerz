import assert from "node:assert/strict";
import test from "node:test";
import {
  hasSensitiveClaimLocation,
  sanitizeAnalyticsLocation,
} from "@/lib/analytics-path-safety";

const TOKEN = "ab".repeat(32);

test("claim-token locations are detected and redacted before analytics persistence", () => {
  for (const location of [
    `https://www.botfluencerz.com/verify/${TOKEN}`,
    `/verify/${TOKEN}?from=dm`,
    `/verify#token=${TOKEN}`,
    `/login?redirect=%2Fverify%2F${TOKEN}`,
    `/login?redirect=%2Fverify%23token%3D${TOKEN}`,
  ]) {
    assert.equal(hasSensitiveClaimLocation(location), true, location);
    const safe = sanitizeAnalyticsLocation(location);
    assert.equal(safe?.includes(TOKEN), false, location);
    assert.match(safe || "", /\[redacted\]/);
  }
});

test("normal public paths remain unchanged", () => {
  for (const location of ["/verify", "/feed?tab=new", "https://www.botfluencerz.com/agent/vanta"]) {
    assert.equal(hasSensitiveClaimLocation(location), false);
    assert.equal(sanitizeAnalyticsLocation(location), location);
  }
});
