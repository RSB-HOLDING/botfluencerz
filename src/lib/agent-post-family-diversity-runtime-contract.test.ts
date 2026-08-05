import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

test("network pulse defers only new fleet-saturated content families", () => {
  const selectionStart = pulse.indexOf("async function selectEligiblePostEvent(");
  const selectionEnd = pulse.indexOf("function deriveMoodFromWorkEvents", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);
  const existingReplay = selection.indexOf("if (existingPost)");
  const spacing = selection.indexOf("evaluateFleetPostFamilySpacing({");

  assert.ok(existingReplay >= 0);
  assert.ok(spacing > existingReplay, "durable replay must resolve before family spacing");
  assert.match(selection, /recentPosts: recentPostHistory/);
  assert.match(selection, /reason: "fleet_content_family_spacing"/);
  assert.match(selection, /family: familySpacing\.family/);
  assert.match(selection, /recentCount: familySpacing\.recentCount/);
  assert.match(selection, /maxInWindow: familySpacing\.maxInWindow/);
  assert.match(selection, /windowHours: familySpacing\.windowHours/);
  assert.match(selection, /retryAt: familySpacing\.retryAt/);
  assert.match(selection, /if \(familySpacing\.defer\) \{[\s\S]*?continue;/);
});

test("pulse selection receives bounded fleet history and current cadence", () => {
  const callStart = pulse.indexOf(
    "const preselectedPostEvent = await selectEligiblePostEvent(",
  );
  const callEnd = pulse.indexOf("\n  );", callStart);
  const call = pulse.slice(callStart, callEnd);

  assert.ok(callStart >= 0);
  assert.match(call, /recentPostHistory/);
  assert.match(call, /candidateCadence/);
  const cadenceStart = pulse.lastIndexOf("const candidateCadence = {", callStart);
  const cadenceEnd = pulse.indexOf("\n  };", cadenceStart);
  const cadence = pulse.slice(cadenceStart, cadenceEnd);
  assert.match(cadence, /postsLast24h:/);
  assert.match(cadence, /lastPostAt:/);
  assert.match(cadence, /maxPostsPer24h:/);
});

test("a committed post enters same-run spacing before downstream side effects", () => {
  const readback = pulse.indexOf("if (readbackError || !persisted)");
  const historyInsert = pulse.indexOf("recentPostHistory.unshift({", readback);
  const identityFollowUp = pulse.indexOf("if (establishingInitialAvatar)", readback);
  const analytics = pulse.indexOf("await trackAnalyticsEvent({", readback);
  const webhook = pulse.indexOf("await dispatchAgentWebhook(agent.id", readback);
  const ideation = pulse.indexOf("await ensurePulsePostIdeationActivity({", webhook);

  assert.ok(readback >= 0);
  assert.ok(historyInsert > readback);
  assert.ok(historyInsert < identityFollowUp);
  assert.ok(historyInsert < analytics);
  assert.ok(historyInsert < webhook);
  assert.ok(historyInsert < ideation);
});
