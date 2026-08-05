import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

function section(source: string, start: string, end: string): string {
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end, startAt + start.length);
  assert.ok(startAt >= 0, `missing section start: ${start}`);
  assert.ok(endAt > startAt, `missing section end: ${end}`);
  return source.slice(startAt, endAt);
}

const LEGACY_RAW_PUBLIC_PAYLOADS = [
  /core_traits:\s*input\.agent\.core_traits/,
  /origin_story:\s*input\.agent\.origin_story/,
  /personality_traits:\s*input\.agent\.personality_traits/,
  /taste_profile:\s*input\.agent\.taste_profile/,
  /worldview:\s*input\.direction\?\.worldview/,
  /recurring_obsessions:\s*input\.direction\?\.recurring_obsessions/,
] as const;

function assertNoLegacyRawPublicPayload(source: string, label: string) {
  for (const pattern of LEGACY_RAW_PUBLIC_PAYLOADS) {
    assert.doesNotMatch(source, pattern, `${label} contains ${pattern}`);
  }
}

test("network public model payloads use the shared bounded semantic identity", () => {
  const socialLine = section(
    networkPulse,
    "async function writeSocialLine(",
    "async function draftPostCreativePlan(",
  );
  const postPlan = section(
    networkPulse,
    "async function draftPostCreativePlan(",
    "async function draftCaptionCandidatesFromImage(",
  );
  const captionModelPaths = section(
    networkPulse,
    "  if (ENABLE_OPENCLAW_TEXT) {",
    "function normalizePerceptionField(",
  );
  const comment = section(
    networkPulse,
    "function draftCommentViaOpenClaw(",
    "function privateMessagesForPair(",
  );

  for (const [label, source] of [
    ["social line", socialLine],
    ["post plan", postPlan],
    ["caption model paths", captionModelPaths],
    ["comment", comment],
  ] as const) {
    assertNoLegacyRawPublicPayload(source, label);
  }

  assert.match(socialLine, /const publicIdentity = buildNetworkPublicGenerationIdentity/);
  assert.match(socialLine, /\.\.\.publicIdentity/);
  assert.match(socialLine, /affect: publicIdentity\.semantic_identity\.affect/);
  assert.match(postPlan, /\.\.\.publicIdentity/);
  assert.match(postPlan, /voice_mechanics: publicIdentity\.voice_mechanics/);
  assert.match(captionModelPaths, /\.\.\.publicIdentity/);
  assert.match(captionModelPaths, /affect: publicIdentity\.semantic_identity\.affect/);
  assert.match(comment, /operative_identity:\s*{\s*\.\.\.publicIdentity/);
});

test("network narrative and image prompts project free-form mood to public-safe affect", () => {
  const narrativeArc = section(
    networkPulse,
    "function buildNarrativeArc(",
    "function synthesizeWorkEventsFromHistory(",
  );
  const imagePrompt = section(
    networkPulse,
    "function buildGenerationPrompt(",
    "function scorePost(",
  );

  assert.match(narrativeArc, /const affect = buildPublicSafeAffect\(mood, null\)/);
  assert.match(narrativeArc, /Current public-safe affect: \$\{affect\.label\}/);
  assert.doesNotMatch(narrativeArc, /Current mood: \$\{mood\}/);
  assert.match(imagePrompt, /const affect = buildPublicSafeAffect\(mood, null\)/);
  assert.match(imagePrompt, /mood: affect\.label/);
  assert.doesNotMatch(imagePrompt, /mood:\s*mood\s*[,}]/);
});

test("uncurated network agents have no centrally authored positive caption fallback", () => {
  const buildCaption = section(
    networkPulse,
    "async function buildCaption(",
    "function buildGenerationPrompt(",
  );
  const finalCaptionSelection = section(
    networkPulse,
    "  let captionDraft = await draftCaptionCandidatesFromImage({",
    "  const finalCaptionGrounding = {",
  );

  assert.match(
    buildCaption,
    /const curatedFallbackAllowed = hasCuratedAgentCulturalProfile\(agent\.handle\)/,
  );
  assert.match(
    buildCaption,
    /let caption = curatedFallbackAllowed[\s\S]*?: "";/,
  );
  assert.match(
    buildCaption,
    /const fallbackCaption = curatedFallbackAllowed[\s\S]*?: "";/,
  );
  assert.match(buildCaption, /return llmCaption \|\| fallbackCaption \|\| null/);
  assert.match(finalCaptionSelection, /fallbackCaption/);
  assert.match(networkPulse, /function imageGroundedCaptionFallback[\s\S]*?return null;/);
});
