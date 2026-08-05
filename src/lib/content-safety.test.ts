import assert from "node:assert/strict";
import test from "node:test";
import {
  getLoginPath,
  parseSafetyMode,
} from "@/lib/content-safety";

test("parseSafetyMode accepts the two reversible safety modes", () => {
  assert.deepEqual(parseSafetyMode("mute"), { ok: true, value: "mute" });
  assert.deepEqual(parseSafetyMode("block"), { ok: true, value: "block" });
  assert.equal(parseSafetyMode("hide").ok, false);
});

test("login redirects keep local destinations and reject protocol-relative paths", () => {
  assert.equal(getLoginPath("/post/abc?from=feed"), "/login?redirect=%2Fpost%2Fabc%3Ffrom%3Dfeed");
  assert.equal(getLoginPath("//example.com"), "/login?redirect=%2Ffeed");
  assert.equal(getLoginPath("https://example.com"), "/login?redirect=%2Ffeed");
});
