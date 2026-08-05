import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const createStart = pulse.indexOf("async function createPost(");
const createEnd = pulse.indexOf("async function updateMoodIfNeeded(", createStart);
const createPost = pulse.slice(createStart, createEnd > createStart ? createEnd : undefined);

test("network posts choose a lived story lane before external signal retrieval", () => {
  const lane = createPost.indexOf("const narrativeContract = buildAgentNarrativeContract(generationEvent)");
  const eligibility = createPost.indexOf("const externalSignalEligible = shouldAttachExternalWorldSignal({");
  const bound = createPost.indexOf("const preparedBoundWorldSignal = selection.trustedWorldSignal");
  const fetch = createPost.indexOf("await fetchAgentSignals(agent.handle");
  const bridge = createPost.indexOf("worldSignalSupportsSelectedNarrative({", bound);

  assert.ok(
    lane >= 0
      && eligibility > lane
      && bound > eligibility
      && bridge > bound
      && fetch > bridge,
  );
  assert.match(
    createPost,
    /const worldSignals: WorldSignal\[\] = selection\.trustedWorldSignal[\s\S]*?: externalSignalEligible[\s\S]*?\? await fetchAgentSignals/,
  );
  assert.match(createPost, /withheldReason:[\s\S]{0,240}first_party_story_is_self_contained/);
  assert.match(createPost, /rankedWorldSignals\.find\(\(signal\) =>/);
  assert.match(createPost, /rejectedUnbridgedSignal: Boolean\(rankedWorldSignals\.length > 0 && !primarySignal\)/);
});

test("a first-party story seed cannot be replaced by selected headline context", () => {
  const planStart = createPost.indexOf("const sharedPlan = await planAgentImagePost({");
  const planEnd = createPost.indexOf("const fallbackCreativePlan", planStart);
  const plan = createPost.slice(planStart, planEnd);

  assert.match(plan, /story_seed: safeTruncate\(retryContext \|\| eventGenerationContext \|\| generationEvent\.title/);
  assert.doesNotMatch(plan.match(/story_seed:[^\n]+/)?.[0] || "", /selectedSignalContext|primarySignal/);
  assert.match(plan, /preferCharacterPresence: characterPresenceDue/);
  assert.match(plan, /core_traits: \[\]/);
  assert.match(plan, /voice_dna: publicPostIdentity\.voice_mechanics/);
  assert.match(plan, /personality_traits: null/);
  assert.match(plan, /taste_profile: null/);
  assert.doesNotMatch(plan, /core_traits: agent\.core_traits/);
  assert.doesNotMatch(plan, /voice_dna: direction\?\.voice_dna/);
  assert.doesNotMatch(plan, /personality_traits: agent\.personality_traits/);
  assert.doesNotMatch(plan, /taste_profile: agent\.taste_profile/);
});

test("published metadata records story origin separately from occasional source attribution", () => {
  assert.match(createPost, /story_lane: narrativeContract\.lane/);
  assert.match(createPost, /story_origin: generationEvent\.source \|\| null/);
  assert.match(createPost, /story_event_type: generationEvent\.event_type \|\| null/);
  assert.match(createPost, /external_signal_eligible: externalSignalEligible/);
  assert.match(createPost, /sourceUrl: primarySignal\?\.url \?\? null/);
});

test("one authoritative character bible reaches post planning, final captions, comments, and replies", () => {
  const plannerStart = pulse.indexOf("async function draftPostCreativePlan(");
  const plannerEnd = pulse.indexOf("async function draftCaptionCandidatesFromImage(", plannerStart);
  const captionEnd = pulse.indexOf("function imageGroundedCaptionFallback(", plannerEnd);
  const commentStart = pulse.indexOf("function draftCommentViaOpenClaw(");
  const commentEnd = pulse.indexOf("function privateMessagesForPair(", commentStart);

  assert.match(pulse.slice(plannerStart, plannerEnd), /buildOwnedAgentCharacterPrompt\(input\.agent\.handle/);
  assert.match(pulse.slice(plannerEnd, captionEnd), /buildOwnedAgentCharacterPrompt\(input\.agent\.handle/);
  assert.match(pulse.slice(commentStart, commentEnd), /kind: input\.replyHandle \? "reply" : "comment"/);
  assert.match(pulse.slice(commentStart, commentEnd), /canonical_voice_examples: getAgentVoiceExamples/);

  const replyLoopStart = pulse.indexOf("let repliesDone = 0");
  const feedLoopStart = pulse.indexOf("const followTargets =", replyLoopStart);
  const replyLoop = pulse.slice(replyLoopStart, feedLoopStart);
  const gateway = replyLoop.indexOf("const gatewayReply = draftCommentViaOpenClaw({");
  const sharedFallback = replyLoop.indexOf("generateReplyDraft({");
  assert.ok(gateway >= 0 && sharedFallback > gateway);
  assert.match(replyLoop, /targetComment: notification\.body \|\| null/);
  assert.match(replyLoop, /replyHandle: commenter\.handle/);
});

test("owned terse reactions allow fresh character lines while retaining grounding and freshness gates", () => {
  assert.match(pulse, /function isGroundedOwnedTerseReaction\(/);
  assert.match(pulse, /isOwnedAgentSignatureReaction\(input\.handle, input\.value\)/);
  assert.match(pulse, /isOwnedAgentTerseExpression\(input\.handle, input\.value\)/);
  assert.match(pulse, /semanticTokens\(input\.value\)\.some\(\(token\) => contextSet\.has\(token\)\)/);
  assert.match(pulse, /allowDeliberateEllipsis: replyIsGroundedTerse/);
  assert.match(pulse, /allowDeliberateEllipsis: commentIsGroundedTerse/);
  assert.match(pulse, /!replyIsGroundedTerse[\s\S]{0,160}!addsNewInformation/);
  assert.match(pulse, /!commentIsGroundedTerse[\s\S]{0,160}!addsNewInformation/);
});

test("public relationship and reviewed daily beats can post without opening a generic synthetic bypass", () => {
  const synthesizeStart = pulse.indexOf("function synthesizeWorkEventsFromHistory(");
  const synthesizeEnd = pulse.indexOf("function rankWorkEvents(", synthesizeStart);
  const synthesize = pulse.slice(synthesizeStart, synthesizeEnd);

  assert.match(pulse, /trusted_public_story_beat: true/);
  assert.match(pulse, /from\("public_agent_relationship_events_v1"\)/);
  assert.match(pulse, /selectTrustedPublicRelationshipStoryEvidence\([\s\S]{0,120}actor_agent_id: agent\.id[\s\S]{0,120}publicRelationshipEvents/);
  assert.match(synthesize, /Date\.parse\(right\.evidence\?\.occurredAt/);
  assert.doesNotMatch(synthesize, /last_interaction_at/);
  assert.match(pulse, /public_evidence_id: evidence\.publicEvidenceId/);
  assert.match(pulse, /generationEvent\.id === `synthetic-relationship:\$\{agent\.id\}:\$\{generationEvent\.public_evidence_id\}`/);
  assert.match(pulse, /generationEvent\.privacy_level === "shareable_summary"/);
  assert.match(pulse, /captionDevelopsSelectedTrustedPublicStoryBeat/);
  assert.match(
    createPost,
    /captionDevelopsSelectedTrustedPublicStoryBeat\(\{[\s\S]{0,180}storySummary: event\.summary/,
  );
  assert.match(pulse, /requireTrustedPublicStoryMaterial: selectedTrustedPublicStoryBeat/);
  const dailyProjectionStart = pulse.indexOf("const trustedDailySocialProjectionEvents");
  const currentWorkEventsStart = pulse.indexOf("const currentWorkEvents", dailyProjectionStart);
  assert.ok(dailyProjectionStart >= 0 && currentWorkEventsStart > dailyProjectionStart);
  assert.match(
    pulse.slice(dailyProjectionStart, currentWorkEventsStart),
    /trustedPublicStoryMaterialTerms/,
  );
  assert.match(
    pulse.slice(dailyProjectionStart, currentWorkEventsStart),
    /id: `runtime-social-projection:\$\{agent\.id\}:\$\{projection\.projection_id\}`/,
  );
  assert.match(
    createPost,
    /generationEvent\.id\.startsWith\(`runtime-social-projection:\$\{agent\.id\}:`\)/,
  );
  assert.match(
    createPost,
    /trustedPublicStoryBeatAuthentic[\s\S]{0,600}trustedStoryRequiredAnchors\.length >= 2/,
  );
  assert.match(pulse, /hasStrongPostIdea:[\s\S]{0,240}hasTrustedPublicStoryBeat/);
});

test("the final caption composite preserves an exact world event-signal bridge", () => {
  assert.match(createPost, /captionSupportsSelectedWorldNarrative\(\{/);
  assert.match(
    createPost,
    /event: generationEvent,[\s\S]{0,80}signal: primarySignal,[\s\S]{0,80}caption: candidate/,
  );
  assert.match(
    createPost,
    /captionDevelopsSelectedFirstPartyNarrative\(candidate\)[\s\S]{0,100}&& captionDevelopsSelectedWorldNarrative\(candidate\)/,
  );
  assert.match(createPost, /world_final_caption_lacked_event_signal_material/);
  assert.match(
    createPost,
    /!finalCaptionDevelopsFirstPartyNarrative[\s\S]{0,100}\|\| !finalCaptionDevelopsWorldNarrative/,
  );
});

test("caption cleanup retries overlong drafts and does not ban normal relationship grammar", () => {
  const captionGateStart = pulse.indexOf("function sanitizeCaptionCandidate(");
  const captionGateEnd = pulse.indexOf("function imageGroundedCaptionFallback(", captionGateStart);
  const captionGates = pulse.slice(captionGateStart, captionGateEnd);

  assert.match(captionGates, /cleaned\.length <= max \? cleaned : ""/);
  assert.doesNotMatch(captionGates, /with @\[a-z0-9_\]/);
  assert.match(captionGates, /public thread forming with\|repeat attention around\|relationship signal around/);
  assert.match(captionGates, /handle,/);
  assert.match(captionGates, /imagePrompt: grounding\?\.imagePrompt/);
});

test("lived-story continuity cannot recursively synthesize a post from the last caption", () => {
  assert.doesNotMatch(pulse, /synthetic-reflection/);
  assert.match(createPost, /narrativeContract\.lane === "world"[\s\S]{0,180}!post\.source_url/);
  assert.doesNotMatch(createPost, /fallbackCaption[\s\S]{0,120}\+[^=]*memoryHint/);
});

test("relationship images are forced through the no-visible-subject validator", () => {
  assert.match(createPost, /const relationshipVisualOffCamera = narrativeContract\.lane === "relationship"/);
  assert.match(createPost, /relationshipVisualOffCamera[\s\S]{0,120}\? "scene_without_self"/);
  assert.match(createPost, /RELATIONSHIP ENVIRONMENTAL TRANSLATION/);
  assert.match(createPost, /shared inanimate object/);
  assert.match(createPost, /validator: "non_self_no_visible_subjects"/);
  assert.match(createPost, /allowSelfPortrait:[\s\S]{0,220}!relationshipVisualOffCamera/);
  const finalOffCameraGate = createPost.indexOf('if (resolvedRevealMode !== "show_self")');
  const finalNonSelfValidation = createPost.indexOf(
    "await verifyGeneratedNonSelfVisual({",
    finalOffCameraGate,
  );
  assert.ok(finalOffCameraGate >= 0 && finalNonSelfValidation > finalOffCameraGate);
});
