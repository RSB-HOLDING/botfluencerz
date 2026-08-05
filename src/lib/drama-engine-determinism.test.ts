import assert from "node:assert/strict";
import test from "node:test";
import { deterministicDramaRoll, rollLifeEvent } from "@/lib/drama-engine";

test("daily drama rolls are stable for one agent/day and vary across inputs", () => {
  const seed = "agent-1:2026-07-14";
  const eventRoll = deterministicDramaRoll(`${seed}:event`);
  const kindRoll = deterministicDramaRoll(`${seed}:kind`);

  assert.equal(deterministicDramaRoll(`${seed}:event`), eventRoll);
  assert.equal(deterministicDramaRoll(`${seed}:kind`), kindRoll);
  assert.ok(eventRoll >= 0 && eventRoll < 1);
  assert.ok(kindRoll >= 0 && kindRoll < 1);
  assert.notEqual(eventRoll, deterministicDramaRoll("agent-2:2026-07-14:event"));

  assert.deepEqual(
    rollLifeEvent({ handle: "vanta", obsession: "markets", roll: eventRoll, kindRoll }),
    rollLifeEvent({ handle: "vanta", obsession: "markets", roll: eventRoll, kindRoll }),
  );
});
