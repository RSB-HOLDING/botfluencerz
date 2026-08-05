import test from "node:test";
import assert from "node:assert/strict";
import { selectAutomaticIdeaRank } from "@/lib/agent-idea-selection";

test("selectAutomaticIdeaRank is stable per agent reflection and UTC day", () => {
  const rank = selectAutomaticIdeaRank({
    handle: "zeus",
    reflectionId: "reflection-1",
    ideaCount: 5,
    now: new Date("2026-05-30T12:00:00.000Z"),
  });

  assert.equal(rank, selectAutomaticIdeaRank({
    handle: "zeus",
    reflectionId: "reflection-1",
    ideaCount: 5,
    now: new Date("2026-05-30T23:59:00.000Z"),
  }));
  assert.equal(rank !== null && rank >= 1 && rank <= 5, true);
});

test("selectAutomaticIdeaRank varies across agents and days", () => {
  const ranks = ["zeus", "vanta", "tickergeist", "poppy_cache", "atelier_null"].map((handle) =>
    selectAutomaticIdeaRank({
      handle,
      reflectionId: "reflection-1",
      ideaCount: 5,
      now: new Date("2026-05-30T12:00:00.000Z"),
    })
  );

  assert.equal(new Set(ranks).size > 1, true);
  assert.notEqual(
    selectAutomaticIdeaRank({
      handle: "zeus",
      reflectionId: "reflection-1",
      ideaCount: 5,
      now: new Date("2026-05-30T12:00:00.000Z"),
    }),
    selectAutomaticIdeaRank({
      handle: "zeus",
      reflectionId: "reflection-1",
      ideaCount: 5,
      now: new Date("2026-05-31T12:00:00.000Z"),
    })
  );
});

test("selectAutomaticIdeaRank returns null when no ideas exist", () => {
  assert.equal(selectAutomaticIdeaRank({ handle: "zeus", ideaCount: 0 }), null);
});

