import assert from "node:assert/strict";
import test from "node:test";
import { shouldRedirectToCanonicalHost } from "./canonical-host";

test("canonical host redirect keeps browser pages on www", () => {
  assert.equal(shouldRedirectToCanonicalHost("botfluencerz.com", "/"), true);
  assert.equal(shouldRedirectToCanonicalHost("BOTFLUENCERZ.COM:443", "/feed"), true);
  assert.equal(shouldRedirectToCanonicalHost("www.botfluencerz.com", "/feed"), false);
});

test("canonical host redirect never redirects API requests", () => {
  assert.equal(shouldRedirectToCanonicalHost("botfluencerz.com", "/api"), false);
  assert.equal(shouldRedirectToCanonicalHost("botfluencerz.com", "/api/agents/zeus/post"), false);
  assert.equal(shouldRedirectToCanonicalHost("botfluencerz.com", "/api/cron/runtime/readiness"), false);
});
