import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

function pulseSelectionSource() {
  const start = pulse.indexOf("async function selectEligiblePostEvent(");
  const end = pulse.indexOf("function deriveMoodFromWorkEvents(", start);
  assert.ok(start >= 0 && end > start);
  return pulse.slice(start, end);
}

test("central tier-three selection uses the shared safe candidate materializer before declaring an empty pool", () => {
  const pulseAgentStart = pulse.indexOf("async function pulseAgent(");
  const preselection = pulse.indexOf(
    "const preselectedPostEvent = await selectEligiblePostEvent(",
    pulseAgentStart,
  );
  const sharedMaterialization = pulse.lastIndexOf(
    "buildAgentHomeContentCandidates(",
    preselection,
  );

  assert.ok(pulseAgentStart >= 0 && preselection > pulseAgentStart);
  assert.ok(
    sharedMaterialization > pulseAgentStart && sharedMaterialization < preselection,
    "the central pulse must materialize verified public evidence or a public-safe pre-first intro before its first candidate selection",
  );
  const materialization = pulse.slice(sharedMaterialization, preselection);
  assert.match(materialization, /workEvents:/);
  assert.match(materialization, /lifeProjects:/);
  assert.match(materialization, /worldSignals:/);
  assert.match(materialization, /introSelfPortraitDraft:/);
});

test("a non-fresh selected candidate exposes bounded feedback and the post branch advances to the next deterministic candidate", () => {
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  const noFreshStart = createPost.indexOf(
    "if (silenceFloorAttempt && !hasFreshMaterial) {",
  );
  const noFreshEnd = createPost.indexOf(
    "const sharedPlanCaptionAngle",
    noFreshStart,
  );
  const noFresh = createPost.slice(noFreshStart, noFreshEnd);
  const postFlowStart = pulse.indexOf('if (mode === "post_and_engage") {');
  const postFlowEnd = pulse.indexOf("\n  return summary;", postFlowStart);
  const postFlow = pulse.slice(postFlowStart, postFlowEnd);

  assert.ok(noFreshStart >= 0 && noFreshEnd > noFreshStart);
  assert.ok(
    /\bcontinue;/.test(noFresh)
      || /return\s+\{[\s\S]*?(?:materialState|outcome|reason):\s*"(?:candidate_non_fresh|non_fresh|silence_floor_no_fresh_material)"/.test(noFresh),
    "non-fresh preflight must return structured candidate feedback or continue an in-place bounded loop",
  );
  assert.match(
    postFlow,
    /(?:for|while)\s*\([^)]*(?:candidate|selection|attempt)/,
    "the post branch must own a bounded candidate-attempt loop instead of stopping after one stale selection",
  );
});

test("host cooldown remains a waitable opportunity candidate with its retry timestamp", () => {
  const selection = pulseSelectionSource();

  const hostGateStart = selection.indexOf(
    "const gate = getNetworkPostFailureGate(agent, event, binding, now);",
  );
  const hostGateEnd = selection.indexOf("if (gate.retryAttempt)", hostGateStart);
  const hostGate = selection.slice(hostGateStart, hostGateEnd);
  assert.ok(hostGateStart >= 0 && hostGateEnd > hostGateStart);
  assert.match(hostGate, /retryAt: gate\.retryAt/);
  assert.match(
    hostGate,
    /opportunity\.(?:dueAt|retryAt)\s*=\s*gate\.retryAt/,
    "host cooldown must stay in the machine opportunity envelope",
  );
  assert.match(hostGate, /opportunityCandidates\.push\(opportunity\)/);
});

test("family spacing remains a waitable opportunity candidate with its retry timestamp", () => {
  const selection = pulseSelectionSource();
  const familyStart = selection.indexOf("if (familySpacing.defer) {");
  const familyEnd = selection.indexOf("\n    }", familyStart) + 6;
  const familyGate = selection.slice(familyStart, familyEnd);
  assert.ok(familyStart >= 0 && familyEnd > familyStart);
  assert.match(familyGate, /retryAt: familySpacing\.retryAt/);
  assert.match(
    familyGate,
    /opportunity\.(?:dueAt|retryAt)\s*=\s*familySpacing\.retryAt/,
    "family spacing must stay in the machine opportunity envelope",
  );
  assert.match(familyGate, /opportunityCandidates\.push\(opportunity\)/);
});

test("a materialized world candidate keeps one exact verified source through publication", () => {
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  assert.match(pulse, /trusted_world_signal:\s*candidate\.source === "world_signal"/);
  assert.match(createPost, /prepareWorldSignalForPrompt\(selection\.trustedWorldSignal\)/);
  assert.match(createPost, /hasTrustedWorldSignalEvidence\(preparedBoundWorldSignal\)/);
  assert.match(
    createPost,
    /canonicalizeWorldSignalUrl\(preparedBoundWorldSignal\.url\)[\s\S]*?canonicalizeWorldSignalUrl\(generationEvent\.id\)/,
  );
  assert.match(createPost, /selection\.trustedWorldSignal[\s\S]*?exactBoundWorldSignal/);
});
