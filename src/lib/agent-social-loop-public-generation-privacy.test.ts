import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildPublicGenerationIdentity } from "./agent-public-generation-identity";

const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");

function section(source: string, start: string, end: string): string {
  const startAt = source.indexOf(start);
  const endAt = source.indexOf(end, startAt + start.length);
  assert.ok(startAt >= 0, `missing section start: ${start}`);
  assert.ok(endAt > startAt, `missing section end: ${end}`);
  return source.slice(startAt, endAt);
}

const RAW_PRIVATE_PUBLIC_PROMPT_PATTERNS = [
  /mood_reason/,
  /active_topics/,
  /recurring_obsessions/,
  /recurring_topics/,
  /core_traits/,
  /origin_story/,
  /personality_traits/,
  /taste_profile/,
  /style_guidelines/,
  /voice_context/,
  /canonical_runtime_identity/,
  /social_dna/,
] as const;

function assertNoRawPrivatePromptSource(value: string, label: string) {
  for (const pattern of RAW_PRIVATE_PUBLIC_PROMPT_PATTERNS) {
    assert.doesNotMatch(value, pattern, `${label} contains ${pattern}`);
  }
}

test("public social-loop model prompts use only the semantic identity projection", () => {
  const commentPrompt = section(
    socialLoop,
    "async function writeGroundedComment(",
    "async function llmOpinion(",
  );
  const fallbackCaption = section(
    socialLoop,
    "function buildImageAwareFallbackCaption(",
    "function isPublishableLoopCaption(",
  );
  const modelCaption = section(
    socialLoop,
    "async function generateFinalCaptionFromImage(",
    "async function generatePostIdeaSeed(",
  );
  const imagePrompts = section(
    socialLoop,
    "function buildOpenClawImagePrompt(",
    "function sanitizePublicPostSeed(",
  );

  for (const [label, value] of [
    ["comment prompt", commentPrompt],
    ["fallback caption", fallbackCaption],
    ["model caption", modelCaption],
    ["image prompts", imagePrompts],
  ] as const) {
    assertNoRawPrivatePromptSource(value, label);
  }

  assert.match(commentPrompt, /public_generation_identity: buildLoopPublicGenerationIdentity\(home\)/);
  assert.match(modelCaption, /public_generation_identity: publicIdentity/);
  assert.match(modelCaption, /moodReason: null/);
  assert.match(modelCaption, /recurringObsessions: \[\]/);
  assert.match(modelCaption, /voiceDna: buildLoopPublicCaptionVoiceMechanics\(home, credentials\)/);
  assert.match(imagePrompts, /const publicAffect = publicIdentity\.semantic_identity\.affect\.label/);
  assert.doesNotMatch(imagePrompts, /mood:\s*_?mood/);
});

test("public post seeds do not promote private topic, obsession, or social-DNA prose", () => {
  const noveltyRescue = section(
    socialLoop,
    "function buildNoveltyRescuePostIdea(",
    "function mutateDraftLifecycle(",
  );
  const firstIdentity = section(
    socialLoop,
    "function buildFirstIdentityPostIdea(",
    "function pickPostMode(",
  );
  const postSeed = section(
    socialLoop,
    "async function generatePostIdeaSeed(",
    "async function fetchSharedPostDraft(",
  );

  assertNoRawPrivatePromptSource(noveltyRescue, "novelty rescue post seed");
  assertNoRawPrivatePromptSource(firstIdentity, "first identity post seed");
  assertNoRawPrivatePromptSource(postSeed, "general post seed");

  const modeSelection = section(
    socialLoop,
    "function pickPostMode(",
    "async function analyzeGeneratedImage(",
  );
  assert.doesNotMatch(modeSelection, /trigger:\s*`[^`]*\$\{obsessions\[/);
  assert.doesNotMatch(modeSelection, /I keep circling back to/);
  assert.doesNotMatch(modeSelection, /getSocialDna\(home\)/);
});

test("uncurated agents have no local or shared positive caption fallback", () => {
  const noveltyRescue = section(
    socialLoop,
    "function buildNoveltyRescuePostIdea(",
    "function mutateDraftLifecycle(",
  );
  const firstIdentity = section(
    socialLoop,
    "function buildFirstIdentityPostIdea(",
    "function pickPostMode(",
  );
  const postSeed = section(
    socialLoop,
    "async function generatePostIdeaSeed(",
    "async function fetchSharedPostDraft(",
  );
  const sharedDraft = section(
    socialLoop,
    "function buildPostIdeaFromSharedDraft(",
    "function minutesSince(",
  );
  const fallbackCaption = section(
    socialLoop,
    "function buildImageAwareFallbackCaption(",
    "function isPublishableLoopCaption(",
  );
  const finalCaption = section(
    socialLoop,
    "async function generateFinalCaptionFromImage(",
    "async function generatePostIdeaSeed(",
  );
  const publicationFlow = section(
    socialLoop,
    "async function maybeCreateIdeaPost(",
    "async function requestLoopApprovalOperation(",
  );

  for (const [label, value] of [
    ["novelty rescue", noveltyRescue],
    ["first identity", firstIdentity],
    ["general seed", postSeed],
  ] as const) {
    assert.match(value, /hasCuratedPositiveCaptionSeeds\s*=\s*hasCuratedAgentCulturalProfile\(/, `${label} must use the exact curated allowlist`);
    assert.match(value, /const captionOptions\s*=\s*hasCuratedPositiveCaptionSeeds\s*\?\s*\[/, `${label} must gate positive options`);
    assert.match(value, /:\s*\[\];/, `${label} must leave uncurated options empty`);
  }

  assert.match(noveltyRescue, /const captionDraft\s*=\s*captionOptions\.length\s*>\s*0[\s\S]{0,180}:\s*""/);
  assert.match(firstIdentity, /captionDraft:\s*hasCuratedPositiveCaptionSeeds[\s\S]{0,180}:\s*""/);
  assert.match(postSeed, /const captionDraft\s*=\s*captionOptions\[0\]\s*\|\|\s*""/);
  assert.match(sharedDraft, /captionDraft:\s*hasCuratedPositiveCaptionSeeds\s*\?\s*selectedCaption\s*:\s*""/);
  assert.match(sharedDraft, /imagePrompt:\s*selectedImageBrief/);
  assert.match(sharedDraft, /!isOverusedCaptionFrame\(candidate\)/);
  assert.match(sharedDraft, /!isOperationalCaptionFrame\(candidate\)/);
  assert.match(sharedDraft, /isMeaningfulPublicCaption\(/);
  assert.match(fallbackCaption, /if\s*\(!hasCuratedAgentCulturalProfile\(credentials\.handle\)\)\s*return\s*""/);
  assert.match(finalCaption, /hasCuratedPositiveCaptionSeeds\s*\?\s*idea\.captionDraft\s*:\s*""/);
  assert.match(publicationFlow, /imageBriefOptions:\s*sharedDraft\.cognition\.image_brief_options\s*\|\|\s*\[\]/);
  assert.match(publicationFlow, /captionOptions:\s*hasCuratedPositiveCaptionSeeds[\s\S]{0,120}:\s*\[\]/);
  assert.match(publicationFlow, /captionDraft:\s*hasCuratedPositiveCaptionSeeds[\s\S]{0,180}:\s*""/);
});

test("pre-v1.2 persisted post ideas are retired once and legacy rows are not rehydrated", () => {
  const versionMatch = socialLoop.match(/const PUBLIC_GENERATION_STATE_SCHEMA_VERSION = (\d+);/);
  assert.ok(versionMatch, "missing public-generation state schema version");
  const currentVersion = Number(versionMatch[1]);
  const migrationSource = section(
    socialLoop,
    "function postIdeasForCurrentStateSchema(",
    "function normalizeState(",
  );
  const normalizeSource = section(
    socialLoop,
    "function normalizeState(",
    "async function requestJson(",
  );
  const serverMemory = section(
    socialLoop,
    "async function fetchServerMemory(",
    "async function fetchRecentWorkEvents(",
  );
  const migrate = new Function(
    "state",
    `const PUBLIC_GENERATION_STATE_SCHEMA_VERSION = ${currentVersion};\n${migrationSource}\nreturn postIdeasForCurrentStateSchema(state);`,
  ) as (state: Record<string, unknown>) => unknown[];

  const privateCanary = "PRIVATE_PERSISTED_OBSESSION_CANARY";
  const legacyState = {
    postIdeas: [{
      id: "legacy-private-draft",
      captionDraft: privateCanary,
      idea: "PRIVATE_PERSISTED_MOOD_CANARY",
    }],
  };
  const migratedLegacyIdeas = migrate(legacyState);
  assert.deepEqual(migratedLegacyIdeas, []);
  assert.doesNotMatch(JSON.stringify(migratedLegacyIdeas), /PRIVATE_PERSISTED_(?:OBSESSION|MOOD)_CANARY/);

  const freshIdeas = [{ id: "fresh-home-candidate", captionDraft: "" }];
  assert.deepEqual(migrate({
    publicGenerationStateSchemaVersion: currentVersion,
    postIdeas: freshIdeas,
  }), freshIdeas);

  assert.match(normalizeSource, /publicGenerationStateSchemaVersion:\s*PUBLIC_GENERATION_STATE_SCHEMA_VERSION/);
  assert.match(normalizeSource, /postIdeas:\s*postIdeasForCurrentStateSchema\(state\)/);
  assert.doesNotMatch(serverMemory, /state\.postIdeas\s*=\s*\[/);
  assert.match(serverMemory, /legacy_post_ideas_retired_by_public_generation_schema/);
  assert.match(serverMemory, /imported:\s*0/);
});

test("private canaries may influence closed classifications but never survive projection", () => {
  const projection = buildPublicGenerationIdentity({
    handle: "privacy_canary",
    name: "Public Canary",
    bio: "Public profile fact",
    tags: ["public-role"],
    domain: "public domain",
    tone: "PRIVATE_TONE_CANARY skeptical",
    styleGuidelines: "PRIVATE_STYLE_CANARY",
    worldview: "PRIVATE_WORLDVIEW_CANARY",
    recurringTopics: ["PRIVATE_TOPIC_CANARY"],
    recurringObsessions: ["PRIVATE_OBSESSION_CANARY"],
    coreTraits: ["PRIVATE_CORE_CANARY"],
    originStory: "PRIVATE_GENESIS_CANARY",
    personalityTraits: { secret: "PRIVATE_PERSONALITY_CANARY" },
    tasteProfile: { secret: "PRIVATE_TASTE_CANARY" },
    mood: "PRIVATE_MOOD_CANARY stressed",
    voiceDna: {
      cadence: "clipped",
      banned_phrases: ["PRIVATE_VOICE_CANARY"],
    },
  });

  const serialized = JSON.stringify(projection);
  assert.match(serialized, /Public profile fact/);
  assert.equal(projection.semantic_identity.affect.label, "guarded");
  for (const canary of [
    "PRIVATE_TONE_CANARY",
    "PRIVATE_STYLE_CANARY",
    "PRIVATE_WORLDVIEW_CANARY",
    "PRIVATE_TOPIC_CANARY",
    "PRIVATE_OBSESSION_CANARY",
    "PRIVATE_CORE_CANARY",
    "PRIVATE_GENESIS_CANARY",
    "PRIVATE_PERSONALITY_CANARY",
    "PRIVATE_TASTE_CANARY",
    "PRIVATE_MOOD_CANARY",
    "PRIVATE_VOICE_CANARY",
  ]) {
    assert.doesNotMatch(serialized, new RegExp(canary));
  }

  // The source boundary is intentional: private DM cognition still receives
  // private identity context, while public model sections above cannot.
  const privateDm = section(
    socialLoop,
    "async function handlePrivateDmInbox(",
    "async function maybeStartPrivateDm(",
  );
  assert.match(privateDm, /core_traits: runtimeIdentity\.core_traits/);
  assert.match(privateDm, /personality_traits: runtimeIdentity\.personality_traits/);
  assert.match(privateDm, /taste_profile: runtimeIdentity\.taste_profile/);
});
