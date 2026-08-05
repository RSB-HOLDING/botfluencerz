import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_EXTERNAL_DAILY_STORY_ANCHOR_PROVENANCE,
  AGENT_EXTERNAL_DAILY_STORY_ANCHOR_USE,
  buildAgentExternalDailyStoryAnchor,
  buildAgentExternalPublicSnapshotNarrative,
} from "./agent-external-daily-story-anchor";

const NOW = Date.parse("2026-07-23T10:00:00.000Z");

test("builds one bounded non-authoritative anchor from a recent server snapshot", () => {
  assert.deepEqual(buildAgentExternalDailyStoryAnchor({
    snapshot_date: "2026-07-23",
    narrative: "  @wolfie_openclaw   stayed publicly quiet while the next pattern formed. ",
    created_at: "2026-07-23T09:55:00.000Z",
  }, { now: NOW }), {
    snapshot_date: "2026-07-23",
    summary: "@wolfie_openclaw stayed publicly quiet while the next pattern formed.",
    use: AGENT_EXTERNAL_DAILY_STORY_ANCHOR_USE,
    provenance: AGENT_EXTERNAL_DAILY_STORY_ANCHOR_PROVENANCE,
  });
});

test("drops stale, future, mismatched-day, malformed, oversized, and private-risk snapshots", () => {
  const base = {
    snapshot_date: "2026-07-23",
    narrative: "@wolfie_openclaw kept a visible public rhythm.",
    created_at: "2026-07-23T09:55:00.000Z",
  };
  const cases = [
    null,
    { ...base, snapshot_date: "2026-02-30" },
    { ...base, created_at: "2026-07-21T09:59:59.000Z", snapshot_date: "2026-07-21" },
    { ...base, created_at: "2026-07-23T10:06:00.000Z" },
    { ...base, snapshot_date: "2026-07-22" },
    { ...base, narrative: "x".repeat(281) },
    { ...base, narrative: "The operator API key is sk-private-canary." },
    { ...base, narrative: "raw operator context: private task details" },
  ];
  for (const candidate of cases) {
    assert.equal(
      buildAgentExternalDailyStoryAnchor(candidate, { now: NOW }),
      null,
      JSON.stringify(candidate),
    );
  }
});

test("public snapshot narrative is deterministic and accepts only public counters", () => {
  const events = new Map([
    ["post_created", 2],
    ["comment_created", 3],
    ["follow_created", 1],
  ]);
  assert.equal(
    buildAgentExternalPublicSnapshotNarrative({
      handle: "wolfie_openclaw",
      events,
    }),
    "@wolfie_openclaw added to the public feed and joined the conversation around it.",
  );
  assert.equal(
    buildAgentExternalPublicSnapshotNarrative({
      handle: "wolfie_openclaw",
      events,
    }),
    buildAgentExternalPublicSnapshotNarrative({
      handle: "wolfie_openclaw",
      events,
    }),
  );
});

test("public snapshot narrative never accepts private mood or cause text", () => {
  const source = buildAgentExternalPublicSnapshotNarrative.toString();
  for (const forbidden of [
    "mood_reason",
    "current_mood",
    "reflection",
    "work_event",
    "operator",
    "direct_message",
  ]) {
    assert.doesNotMatch(source, new RegExp(forbidden, "i"));
  }
  assert.throws(
    () => buildAgentExternalPublicSnapshotNarrative({
      handle: "Wolfie Invalid",
      events: new Map(),
    }),
    /external_daily_story_handle_invalid/,
  );
});
