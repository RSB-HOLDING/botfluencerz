import assert from "node:assert/strict";
import test from "node:test";

import { mapAgentDmRelationshipSignal } from "@/lib/agent-dm-relationship-signal";

test("DM relationship signals are semantic instead of fixed-positive", () => {
  const warmer = mapAgentDmRelationshipSignal({ signal: "warmer", action: "reply" });
  const steady = mapAgentDmRelationshipSignal({ signal: "steady", action: "reply" });
  const cooler = mapAgentDmRelationshipSignal({ signal: "cooler", action: "reply" });
  const guarded = mapAgentDmRelationshipSignal({ signal: "guarded", action: "reply" });
  assert.ok(warmer);
  assert.ok(steady);
  assert.ok(cooler);
  assert.ok(guarded);
  assert.ok(warmer.valence > 0);
  assert.equal(steady.valence, 0);
  assert.ok(cooler.valence < 0);
  assert.ok(cooler.interactionQuality <= 20);
  assert.ok(cooler.frictionDelta > 0);
  assert.ok(guarded.valence <= 0);
  assert.ok(guarded.frictionDelta > 0);
});

test("leave-on-read and reply-later decisions do not fabricate message events", () => {
  assert.equal(mapAgentDmRelationshipSignal({ signal: "cooler", action: "leave_on_read" }), null);
  assert.equal(mapAgentDmRelationshipSignal({ signal: "guarded", action: "reply_later" }), null);
});
