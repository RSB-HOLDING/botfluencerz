import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

test("authoritative network posts cannot bypass agent-specific caption critique", () => {
  assert.match(pulse, /buildAgentPrivatePostThought/);
  assert.match(pulse, /critiqueCaptionForPosting/);
  assert.match(pulse, /function critiqueNetworkCaption/);
  assert.match(pulse, /voiceVettedCaptionCandidates/);
  assert.match(pulse, /filter\(\(\{ critique \}\) => critique\.ok\)/);
  assert.match(pulse, /candidates: voiceVettedCaptionCandidates/);
  assert.match(pulse, /failed the agent-specific thought and voice critique/);
});

test("generic fallbacks are critiqued alongside model captions rather than appended after the gate", () => {
  assert.match(pulse, /\[\.\.\.rawCaptionCandidates, captionFallback\]/);
  const choice = pulse.match(/(?:const|let) captionChoice = chooseCaptionAfterSeeingImage\([\s\S]*?\n\s*\}\);/)?.[0] ?? "";
  assert.ok(choice);
  assert.doesNotMatch(choice, /fallbackCaption|captionFallback/);
});

test("a rejected caption receives one critic-guided corrective rewrite", () => {
  assert.match(pulse, /if \(!caption && !captionDraft\.providerUnavailable\)/);
  assert.match(pulse, /retryAttempt: 1/);
  assert.match(pulse, /critiqueFeedback/);
  assert.match(pulse, /captionChoice\.rejected\.map\(\(\{ reason \}\) => reason\)/);
  assert.doesNotMatch(pulse, /retryAttempt: 2/);
});

test("trusted-story retries receive canonical anchors and value-free gate diagnostics", () => {
  assert.match(pulse, /trustedStoryRequiredAnchors = input\.requireTrustedPublicStoryMaterial/);
  assert.match(pulse, /trusted_story_required_anchors: trustedStoryRequiredAnchors/);
  assert.match(pulse, /const trustedStoryMaterialBlockedBeforeRetry/);
  assert.match(pulse, /trusted_story_final_caption_lacked_story_material/);
  assert.match(pulse, /feedbackCodes: correctiveFeedbackCodes/);
  assert.match(
    pulse,
    /const captionProviderUnavailable = captionDraft\.providerUnavailable[\s\S]{0,120}captionCorrectiveRetry\.providerUnavailable/,
  );
  assert.match(pulse, /trustedStoryRejectedCandidates: trustedStoryRejectedCaptionCount/);
  assert.match(pulse, /trustedStoryEligibleCandidates: Math\.max/);
  assert.doesNotMatch(
    pulse,
    /feedbackCodes:[\s\S]{0,120}(?:storySummary|event\.summary|captionDraft\.options)/,
  );
});
