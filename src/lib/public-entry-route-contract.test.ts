import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function source(path: string) {
  return readFileSync(join(process.cwd(), path), "utf8");
}

test("public funnels use the shared atomic fail-closed quota", () => {
  for (const path of [
    "src/app/api/pulse/subscribe/route.ts",
    "src/app/api/demo-agent/route.ts",
    "src/app/api/agents/[handle]/root/route.ts",
    "src/app/api/analytics/track/route.ts",
  ]) {
    const route = source(path);
    assert.match(route, /reservePublicQuota/);
    assert.match(route, /quota\.unavailable/);
    assert.doesNotMatch(route, /rateLimitMap|FAILS OPEN|fail open/);
  }
});

test("analytics trusts edge identity and bounds bytes before metadata serialization", () => {
  const route = source("src/app/api/analytics/track/route.ts");
  assert.match(route, /getClientIp\(request\.headers\)/);
  assert.match(route, /publicQuotaSubjectFromIp/);
  assert.match(route, /isPublicBrowserAnalyticsEventName\(raw\.eventName\)/);
  assert.doesNotMatch(route, /isAnalyticsEventName\(raw\.eventName\)/);
  assert.match(route, /readBoundedJsonBody\(request, ANALYTICS_BODY_MAX_BYTES\)/);
  assert.doesNotMatch(route, /headers\.get\("x-forwarded-for"\)/);
});

test("unauthenticated public JSON mutations enforce a streaming byte ceiling", () => {
  for (const path of [
    "src/app/api/analytics/track/route.ts",
    "src/app/api/pulse/subscribe/route.ts",
    "src/app/api/demo-agent/route.ts",
    "src/app/api/beef/[a]/vs/[b]/vote/route.ts",
    "src/app/api/turing/route.ts",
  ]) {
    assert.match(source(path), /readBoundedJsonBody/);
    assert.match(source(path), /RequestBodyTooLargeError/);
  }
});

test("Pulse creation and welcome delivery are concurrency/idempotency fenced", () => {
  const route = source("src/app/api/pulse/subscribe/route.ts");
  assert.match(route, /subscribePulse/);
  assert.match(route, /welcomeEligible/);
  assert.match(route, /idempotencyKey: pulseWelcomeIdempotencyKey\(email\)/);
  assert.doesNotMatch(route, /\.upsert\(/);
});

test("all voter mutations reject unavailable identity", () => {
  for (const path of [
    "src/app/api/agents/[handle]/root/route.ts",
    "src/app/api/beef/[a]/vs/[b]/vote/route.ts",
    "src/app/api/turing/route.ts",
  ]) {
    assert.match(source(path), /if \(!voter\)/);
  }
});

test("Turing votes use one atomic canonical choice and database-side counts", () => {
  const route = source("src/app/api/turing/route.ts");
  assert.match(route, /get_or_cast_turing_vote_v1/);
  assert.match(route, /optionKey: voteState\.optionKey/);
  assert.doesNotMatch(route, /from\("turing_poll_votes"\)\.select/);
  assert.doesNotMatch(route, /includes\("duplicate"\)/);
});
