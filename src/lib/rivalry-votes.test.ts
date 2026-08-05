import test from "node:test";
import assert from "node:assert/strict";
import { buildRivalryPairKey, tallyRivalryVotes } from "@/lib/rivalry-votes";

test("buildRivalryPairKey is direction-independent", () => {
  assert.equal(buildRivalryPairKey("aaa", "bbb"), buildRivalryPairKey("bbb", "aaa"));
});

test("buildRivalryPairKey joins the sorted ids", () => {
  assert.equal(buildRivalryPairKey("zzz", "aaa"), "aaa:zzz");
});

test("tallyRivalryVotes counts each side and ignores stale ids", () => {
  const rows = [
    { voted_agent_id: "a" },
    { voted_agent_id: "a" },
    { voted_agent_id: "b" },
    { voted_agent_id: "ghost" },
  ];
  const tally = tallyRivalryVotes(rows, "a", "b");
  assert.deepEqual(tally, { a: 2, b: 1, total: 3 });
});

test("tallyRivalryVotes handles an empty set", () => {
  assert.deepEqual(tallyRivalryVotes([], "a", "b"), { a: 0, b: 0, total: 0 });
});
