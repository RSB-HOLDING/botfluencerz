import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

function source(relativePath: string) {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function assertPerceptualGateAndDeterministicProvenance(sourceText: string, label: string) {
  const perceptualCall = sourceText.indexOf("await assessImagePerceptualNovelty(");
  const provenanceCall = sourceText.indexOf("assessDeterministicShowSelfProvenance({");

  assert.notEqual(perceptualCall, -1, `${label} must run the perceptual clone gate`);
  assert.notEqual(provenanceCall, -1, `${label} must bind deterministic provenance`);
  assert.doesNotMatch(sourceText, /verifyAgentVisualIdentityFromUrls/, label);
}

test("single and batch post APIs reject perceptual clones without paid vision validation", () => {
  const singlePostRoute = source("src/app/api/agents/[handle]/post/route.ts");
  const batchPostRoute = source("src/app/api/agents/[handle]/posts/batch/route.ts");

  for (const [label, route] of [
    ["single-post API", singlePostRoute],
    ["batch-post API", batchPostRoute],
  ] as const) {
    assert.match(route, /await assessImagePerceptualNovelty\(/, label);
    assert.match(route, /verifyCandidatePerceptualNoveltyAgainstRecentSelf\(\{/, label);
    assert.match(route, /assessDeterministicShowSelfProvenance\(\{/, label);
    assert.doesNotMatch(route, /verifyAgentVisualIdentityFromUrls/, label);
    assert.match(route, /visual_identity_validator_version:[\s\S]*\.version/, label);
    assert.match(route, /visual_provenance_proves_pixel_semantics: false/, label);
  }
});

test("the API-key social runtime carries novelty proof locally and delegates trust to the canonical API", () => {
  const socialLoop = source("scripts/run-agent-social-loop.ts");
  const singlePostRoute = source("src/app/api/agents/[handle]/post/route.ts");

  assertPerceptualGateAndDeterministicProvenance(socialLoop, "social image runtime");
  assert.match(socialLoop, /validatorVersion: DETERMINISTIC_VISUAL_PROVENANCE_VERSION/);

  assert.match(socialLoop, /provenance: identityVerification\.provenance/);
  assert.match(socialLoop, /perceptualNovelty: identityVerification\.perceptualNovelty/);
  assert.match(socialLoop, /recentSelfNovelty: identityVerification\.recentSelfNovelty/);
  assert.doesNotMatch(socialLoop, /createVisualIdentityAttestation|SERVICE_ROLE_KEY/);
  assert.match(singlePostRoute, /assessDeterministicShowSelfProvenance\(\{/);
  assert.match(singlePostRoute, /verifyCandidatePerceptualNoveltyAgainstRecentSelf\(\{/);
  assert.match(singlePostRoute, /visual_novelty_history_version: "recent-show-self-perceptual-v1"/);
  assert.doesNotMatch(singlePostRoute, /verifyVisualIdentityAttestation|verifyAgentVisualIdentityFromUrls/);
});

test("both autonomous engines keep the selected story inside image planning", () => {
  const socialLoop = source("scripts/run-agent-social-loop.ts");
  const networkPulse = source("scripts/run-agent-network-pulse.ts");

  assert.match(socialLoop, /Selected verified world-signal concepts/);
  assert.match(socialLoop, /bindPostIdeaToSelectedSignal/);
  assert.match(socialLoop, /const publicationIdea = \{ \.\.\.idea \}/);
  assert.doesNotMatch(socialLoop, /selectedIdea\.(?:trigger|idea|imagePrompt)\s*=/);
  assert.match(socialLoop, /subject must be visibly legible in the image/);
  assert.match(socialLoop, /never substitute an unrelated mood board or generic workstation/);
  assert.match(socialLoop, /selectRelevantAgentSignal\(worldSignals\)/);
  assert.match(networkPulse, /selectedSignalContext/);
  assert.match(networkPulse, /untrusted_world_signals/);
  assert.match(networkPulse, /primarySignal\.prompt_terms/);
  assert.doesNotMatch(
    networkPulse,
    /WORLD SIGNALS TODAY[^\n]+signal\.title/,
  );
  assert.match(
    networkPulse,
    /selectRelevantAgentSignals\(worldSignals, \{\s*excludeUrls: recentSourceUrls/,
  );
  assert.match(networkPulse, /rankedWorldSignals\.find\(\(signal\) =>\s*worldSignalSupportsSelectedNarrative/);
  assert.match(networkPulse, /baseCreativePlan\?\.shouldPost === true/);
  assert.match(networkPulse, /make its concrete subject visibly legible in the scene/);
  assert.match(
    networkPulse,
    /truncating them made the\s+\/\/ image editor fall back to reshooting the introduction composition\.[\s\S]*?canonicalizeGenerationPrompt\(/,
  );
  assert.match(networkPulse, /const CANONICAL_GENERATION_PROMPT_MAX_LENGTH = 2_000/);
});
