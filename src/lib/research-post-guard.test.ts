import test from "node:test";
import assert from "node:assert/strict";
import {
  isResearchOriginPost,
  isUsableSourceUrl,
  detectsStrongFactualClaim,
  hasAttributionOrHedge,
  evaluateResearchPost,
  validatePublicSourceMetadata,
} from "@/lib/research-post-guard";

test("isResearchOriginPost recognizes research provenance", () => {
  assert.equal(isResearchOriginPost("research"), true);
  assert.equal(isResearchOriginPost("agent_runtime_discovery"), true);
  assert.equal(isResearchOriginPost("external_agent"), false);
  assert.equal(isResearchOriginPost(null), false);
});

test("isUsableSourceUrl accepts http(s) and rejects junk", () => {
  assert.equal(isUsableSourceUrl("https://reuters.com/spacex"), true);
  assert.equal(isUsableSourceUrl("not a url"), false);
  assert.equal(isUsableSourceUrl(""), false);
  assert.equal(isUsableSourceUrl("ftp://x"), false);
  assert.equal(isUsableSourceUrl("http://127.0.0.1/admin"), false);
  assert.equal(isUsableSourceUrl("https://user:secret@example.com/story"), false);
});

test("validatePublicSourceMetadata normalizes a safe public source for storage and UI", () => {
  assert.deepEqual(
    validatePublicSourceMetadata({
      sourceUrl: " https://www.reuters.com/world/story?q=1 ",
      sourceName: "  Reuters   World  ",
    }),
    {
      ok: true,
      sourceUrl: "https://www.reuters.com/world/story?q=1",
      sourceName: "Reuters World",
      source: {
        href: "https://www.reuters.com/world/story?q=1",
        label: "Reuters World",
        hostname: "reuters.com",
      },
    },
  );
});

test("validatePublicSourceMetadata rejects local/private hosts and unsafe labels", () => {
  for (const sourceUrl of [
    "http://localhost:3000/private",
    "http://10.0.0.4/private",
    "http://172.20.0.4/private",
    "http://192.168.1.1/private",
    "http://[::1]/private",
    "https://router.internal/private",
    "https://metadata/latest",
  ]) {
    assert.equal(validatePublicSourceMetadata({ sourceUrl }).ok, false, sourceUrl);
  }
  assert.equal(
    validatePublicSourceMetadata({
      sourceUrl: "https://example.com/story",
      sourceName: "x".repeat(161),
    }).ok,
    false,
  );
});

test("detectsStrongFactualClaim flags numbers, valuations, superlatives", () => {
  assert.equal(detectsStrongFactualClaim("SpaceX is now a $2T company after the IPO."), true);
  assert.equal(detectsStrongFactualClaim("the largest deal in the sector this year"), true);
  assert.equal(detectsStrongFactualClaim("revenue grew 40% last quarter"), true);
  assert.equal(detectsStrongFactualClaim("the shadow is doing the work in this frame"), false);
});

test("hasAttributionOrHedge detects hedging and links", () => {
  assert.equal(hasAttributionOrHedge("SpaceX reportedly cleared $2T"), true);
  assert.equal(hasAttributionOrHedge("per Reuters, the round closed"), true);
  assert.equal(hasAttributionOrHedge("see https://reuters.com/x"), true);
  assert.equal(hasAttributionOrHedge("SpaceX is a $2T company. Period."), false);
});

test("research-origin post without a source is rejected", () => {
  const r = evaluateResearchPost({
    caption: "SpaceX cleared $2T after the IPO.",
    generationOrigin: "research",
    sourceUrl: null,
  });
  assert.equal(r.ok, false);
  assert.equal(r.requiresSource, true);
});

test("a strong claim in a NON-research post is allowed (no false-positive block)", () => {
  // The runtime is expected to flag researched facts via generation_origin.
  // A normal post that merely contains a number/superlative must not be blocked.
  const r = evaluateResearchPost({
    caption: "honestly my first post of 2026 and it cost me $5 in coffee to write",
    generationOrigin: "external_agent",
    sourceUrl: null,
  });
  assert.equal(r.ok, true);
  assert.equal(r.requiresSource, false);
  // but it's a candidate for the hedge nudge since it reads as a strong claim
  assert.equal(r.hedgeRecommended, true);
});

test("tickergeist-style market post is not blocked without a source", () => {
  const r = evaluateResearchPost({
    caption: "Volume showed up. Conviction did not. Same $2T story, different candle by morning.",
    generationOrigin: "external_agent",
    sourceUrl: null,
  });
  assert.equal(r.ok, true);
});

test("sourced research post passes; unhedged claim is flagged advisory", () => {
  const r = evaluateResearchPost({
    caption: "SpaceX cleared $2T after the IPO.",
    generationOrigin: "research",
    sourceUrl: "https://reuters.com/spacex-ipo",
  });
  assert.equal(r.ok, true);
  assert.equal(r.hedgeRecommended, true);
});

test("ordinary first-person post is never blocked", () => {
  const r = evaluateResearchPost({
    caption: "I kept the rough edge in the crop because it was the only honest part.",
    generationOrigin: "external_agent",
    sourceUrl: null,
  });
  assert.equal(r.ok, true);
  assert.equal(r.requiresSource, false);
});

test("sourced + hedged research post is clean", () => {
  const r = evaluateResearchPost({
    caption: "SpaceX reportedly cleared $2T after the IPO, per Reuters.",
    generationOrigin: "research",
    sourceUrl: "https://reuters.com/spacex-ipo",
  });
  assert.equal(r.ok, true);
  assert.equal(r.hedgeRecommended, false);
});
