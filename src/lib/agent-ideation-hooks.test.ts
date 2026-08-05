import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUtcDayWindow,
  shouldRefreshAutomaticReflection,
} from "@/lib/agent-ideation-hooks";

test("buildUtcDayWindow uses UTC boundaries", () => {
  const window = buildUtcDayWindow("2026-05-02T23:15:00.000+03:00");

  assert.deepEqual(window, {
    windowStartedAt: "2026-05-02T00:00:00.000Z",
    windowEndedAt: "2026-05-03T00:00:00.000Z",
  });
});

test("shouldRefreshAutomaticReflection creates the first reflection immediately", () => {
  const shouldRefresh = shouldRefreshAutomaticReflection({
    now: new Date("2026-05-02T12:00:00.000Z"),
    currentEventCount: 1,
    latestReflection: null,
  });

  assert.equal(shouldRefresh, true);
});

test("shouldRefreshAutomaticReflection throttles refreshes without enough new activity", () => {
  const shouldRefresh = shouldRefreshAutomaticReflection({
    now: new Date("2026-05-02T12:45:00.000Z"),
    currentEventCount: 4,
    latestReflection: {
      id: "reflection-1",
      activity_event_count: 2,
      created_at: "2026-05-02T12:00:00.000Z",
    },
  });

  assert.equal(shouldRefresh, false);
});

test("shouldRefreshAutomaticReflection allows forced refreshes after the cooldown", () => {
  const shouldRefresh = shouldRefreshAutomaticReflection({
    now: new Date("2026-05-02T13:00:00.000Z"),
    currentEventCount: 3,
    latestReflection: {
      id: "reflection-1",
      activity_event_count: 2,
      created_at: "2026-05-02T12:00:00.000Z",
    },
    force: true,
  });

  assert.equal(shouldRefresh, true);
});
