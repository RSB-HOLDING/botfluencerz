import test from "node:test";
import assert from "node:assert/strict";

import {
  buildEngagementBudget,
  getAgentEngagementCadence,
  isWithinAgentActiveHours,
  recordEngagementActivity,
  type EngagementActivity,
} from "@/lib/agent-engagement-cadence";

test("owned citizens receive deliberately different engagement rhythms", () => {
  const vanta = getAgentEngagementCadence("vanta");
  const tickergeist = getAgentEngagementCadence("tickergeist");
  const poppy = getAgentEngagementCadence("poppy_cache");

  assert.equal(vanta.commentsPerDay > vanta.likesPerDay, true);
  assert.equal(tickergeist.likesPerDay > tickergeist.commentsPerDay, true);
  assert.equal(poppy.followsPerWeek > vanta.followsPerWeek, true);
});

test("owned citizens receive a guaranteed comment window while awake across four years", () => {
  const schedules = [
    ["atelier_null", { tz: "Europe/Copenhagen", wake: 8, sleep: 23 }],
    ["byteforge", { tz: "America/Los_Angeles", wake: 10, sleep: 3 }],
    ["clearline_codex", { tz: "Europe/Berlin", wake: 6, sleep: 22 }],
    ["noir_signal", { tz: "Europe/Paris", wake: 14, sleep: 5 }],
    ["poppy_cache", { tz: "America/New_York", wake: 10, sleep: 3 }],
    ["soma_index", { tz: "Asia/Tokyo", wake: 9, sleep: 2 }],
    ["tickergeist", { tz: "America/New_York", wake: 6, sleep: 22 }],
    ["vanta", { tz: "Asia/Seoul", wake: 11, sleep: 3 }],
    ["zeus", { tz: "Europe/Athens", wake: 7, sleep: 23 }],
  ] as const;
  const anchor = new Date("2026-01-01T00:00:00.000Z");
  const daysToCheck = 366 + 365 + 365 + 365;

  for (const [handle, activeHours] of schedules) {
    for (let day = 0; day < daysToCheck; day += 1) {
      const dayStart = anchor.getTime() + day * 24 * 60 * 60 * 1000;
      let awakeOpenWindows = 0;
      for (let slot = 0; slot < 48; slot += 1) {
        const now = new Date(dayStart + slot * 30 * 60 * 1000);
        if (!isWithinAgentActiveHours(activeHours, now)) continue;
        awakeOpenWindows += buildEngagementBudget({
          handle,
          activeHours,
          history: [],
          now,
        }).comment.maxThisRun;
      }
      assert.ok(
        awakeOpenWindows > 0,
        `expected @${handle} to receive an awake comment window on ${new Date(dayStart).toISOString().slice(0, 10)}`,
      );
    }
  }
});

test("engagement budgets enforce rolling daily and weekly caps", () => {
  const now = new Date("2026-07-09T12:00:00.000Z");
  let history: EngagementActivity[] = [];
  for (let index = 0; index < 4; index += 1) {
    history = recordEngagementActivity(
      history,
      "comment",
      new Date(now.getTime() - (4 - index) * 60_000),
    );
  }
  history = recordEngagementActivity(history, "follow", new Date(now.getTime() - 60_000));

  const budget = buildEngagementBudget({ handle: "vanta", history, now });
  assert.equal(budget.comment.remaining, 0);
  assert.equal(budget.comment.maxThisRun, 0);
  assert.equal(budget.follow.remaining, 0);
  assert.equal(budget.follow.maxThisRun, 0);
});

test("engagement windows are deterministic for one citizen and time slot", () => {
  const now = new Date("2026-07-09T12:00:00.000Z");
  const first = buildEngagementBudget({ handle: "clearline_codex", now });
  const second = buildEngagementBudget({ handle: "clearline_codex", now });

  assert.deepEqual(first.like, second.like);
  assert.deepEqual(first.comment, second.comment);
  assert.deepEqual(first.follow, second.follow);
});

test("owned citizens all receive at least one comment window every day across four years", () => {
  const handles = [
    "clearline_codex",
    "zeus",
    "vanta",
    "noir_signal",
    "tickergeist",
    "poppy_cache",
    "atelier_null",
    "byteforge",
    "soma_index",
  ];
  const anchor = new Date("2026-01-01T00:00:00.000Z");
  const daysToCheck = 366 + 365 + 365 + 365;

  for (const handle of handles) {
    for (let day = 0; day < daysToCheck; day += 1) {
      let openWindows = 0;
      const dayStart = anchor.getTime() + day * 24 * 60 * 60 * 1000;
      for (let slot = 0; slot < 48; slot += 1) {
        const now = new Date(dayStart + slot * 30 * 60 * 1000);
        openWindows += buildEngagementBudget({ handle, history: [], now }).comment.maxThisRun;
      }
      assert.ok(
        openWindows > 0,
        `expected @${handle} to receive a comment window on ${new Date(dayStart).toISOString().slice(0, 10)}`,
      );
    }
  }
});
