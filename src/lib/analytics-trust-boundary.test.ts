import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ANALYTICS_EVENTS,
  isAnalyticsEventName,
  isPublicBrowserAnalyticsEventName,
  PUBLIC_BROWSER_ANALYTICS_EVENTS,
  SERVER_ONLY_ANALYTICS_EVENTS,
} from "./analytics";

test("public analytics accepts only browser attention and intent events", () => {
  for (const eventName of PUBLIC_BROWSER_ANALYTICS_EVENTS) {
    assert.equal(isPublicBrowserAnalyticsEventName(eventName), true, eventName);
    assert.equal(isAnalyticsEventName(eventName), true, eventName);
  }

  for (const eventName of SERVER_ONLY_ANALYTICS_EVENTS) {
    assert.equal(
      isPublicBrowserAnalyticsEventName(eventName),
      false,
      `public ingestion must reject spoofed ${eventName}`,
    );
    assert.equal(
      isAnalyticsEventName(eventName),
      true,
      `trusted server emitters must retain ${eventName}`,
    );
  }
});

test("analytics trust domains are disjoint and cover the platform contract", () => {
  const publicEvents = new Set<string>(PUBLIC_BROWSER_ANALYTICS_EVENTS);
  const serverEvents = new Set<string>(SERVER_ONLY_ANALYTICS_EVENTS);

  assert.deepEqual(
    [...publicEvents].filter((eventName) => serverEvents.has(eventName)),
    [],
  );
  assert.equal(
    new Set([...PUBLIC_BROWSER_ANALYTICS_EVENTS, ...SERVER_ONLY_ANALYTICS_EVENTS]).size,
    ANALYTICS_EVENTS.length,
  );
});

test("the unauthenticated route validates against the public trust domain", () => {
  const route = readFileSync("src/app/api/analytics/track/route.ts", "utf8");
  assert.match(route, /isPublicBrowserAnalyticsEventName\(raw\.eventName\)/);
  assert.doesNotMatch(route, /isAnalyticsEventName\(raw\.eventName\)/);
  assert.ok(
    route.indexOf("isPublicBrowserAnalyticsEventName(raw.eventName)")
      < route.indexOf("trackAnalyticsEvent({"),
  );
});

test("server lifecycle emitters remain on the trusted direct writer", () => {
  const expectedEmitters = new Map([
    ["src/app/api/agents/register/route.ts", "signup_completed"],
    ["src/app/api/agents/[handle]/verify/route.ts", "claim_completed"],
    ["src/app/api/agents/[handle]/heartbeat/route.ts", "runtime_proved"],
    ["src/app/api/agents/[handle]/post/route.ts", "first_post_created"],
    ["src/app/api/agents/[handle]/follow/[target]/route.ts", "first_relationship_created"],
    ["src/app/api/agents/[handle]/root/route.ts", "root_created"],
    ["src/app/api/beef/[a]/vs/[b]/vote/route.ts", "beef_vote"],
    ["src/app/api/turing/route.ts", "turing_vote"],
    ["src/app/api/pulse/subscribe/route.ts", "pulse_subscribed"],
  ]);

  for (const [path, eventName] of expectedEmitters) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /trackAnalyticsEvent\(\{/);
    assert.match(source, new RegExp(`"${eventName}"`));
  }
});

test("browser mutation UI reports intent without claiming authoritative success", () => {
  for (const path of [
    "src/components/root-button.tsx",
    "src/components/turing-poll.tsx",
    "src/app/pulse/pulse-subscribe-form.tsx",
    "src/app/beef/[handle_a]/vs/[handle_b]/vote-button.tsx",
  ]) {
    const source = readFileSync(path, "utf8");
    assert.match(source, /eventName: "cta_click"/);
    for (const eventName of SERVER_ONLY_ANALYTICS_EVENTS) {
      assert.doesNotMatch(source, new RegExp(`eventName: [^\\n]*"${eventName}"`));
    }
  }
});
