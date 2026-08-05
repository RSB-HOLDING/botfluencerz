import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const pulse = readFileSync(
  resolve(process.cwd(), "scripts/run-agent-network-pulse.ts"),
  "utf8",
);

test("central pulse loads and passes recent fleet post context", () => {
  const mainStart = pulse.indexOf("async function main()");
  const selection = pulse.indexOf("const selectedAgentRows = fleetBatch.agents", mainStart);
  const historyRead = pulse.indexOf(
    "const [recentSelectedAgentPostHistoryResults, recentNetworkVisualHistoryResult]",
    selection,
  );
  const historyEnd = pulse.indexOf("const retryAgentIdSet", historyRead);
  const beforeSelection = pulse.slice(mainStart, selection);
  const boundedHistory = pulse.slice(historyRead, historyEnd);

  assert.ok(mainStart >= 0 && selection > mainStart && historyRead > selection);
  assert.doesNotMatch(
    beforeSelection,
    /ownedAgentIds\.map\(\(agentId\)[\s\S]{0,500}\.from\("posts"\)/,
    "fleet-size per-agent history fanout must not happen before batch selection",
  );
  assert.match(boundedHistory, /selectedAgentIds\.map\(\(agentId\)/);
  assert.match(
    boundedHistory,
    /select\("id, agent_id, created_at, source_url, generation_prompt, generation_metadata"\)/,
  );
  assert.match(boundedHistory, /\.eq\("agent_id", agentId\)/);
  assert.match(boundedHistory, /\.limit\(RECENT_POST_HISTORY_PER_AGENT_LIMIT\)/);
  assert.match(
    boundedHistory,
    /select\("id, agent_id, created_at, generation_prompt, generation_metadata"\)[\s\S]{0,500}\.limit\(RECENT_NETWORK_VISUAL_HISTORY_LIMIT\)/,
  );
  const networkVisualQueryStart = boundedHistory.indexOf(
    '.select("id, agent_id, created_at, generation_prompt, generation_metadata")',
  );
  const networkVisualQueryEnd = boundedHistory.indexOf(
    ".limit(RECENT_NETWORK_VISUAL_HISTORY_LIMIT)",
    networkVisualQueryStart,
  );
  assert.ok(networkVisualQueryStart >= 0 && networkVisualQueryEnd > networkVisualQueryStart);
  assert.doesNotMatch(
    boundedHistory.slice(networkVisualQueryStart, networkVisualQueryEnd),
    /source_url|ownedAgentIds|\.in\("agent_id"/,
    "network-wide visual history must have a fleet-size-independent request shape",
  );
  assert.match(pulse, /pulseAgent\(supabase, agent, runBudget, recentPostHistory\)/);
  assert.match(pulse, /recentPostHistory\.unshift\(\{/);
});

test("central pulse applies composition memory and persists the decision", () => {
  assert.match(pulse, /planAgentVisualDiversity\(\{/);
  assert.match(pulse, /recentHistory: recentPostHistory/);
  assert.match(pulse, /visual_composition_family: visualCompositionReadback\.observedFamily/);
  assert.match(pulse, /visual_composition_family_requested: visualDiversityPlan\.compositionFamily/);
  assert.match(pulse, /visual_palette_family: visualSignatureReadback\.palette/);
  assert.match(pulse, /visual_lighting_family: visualSignatureReadback\.lighting/);
  assert.match(pulse, /visual_camera_distance: visualSignatureReadback\.cameraDistance/);
  assert.match(pulse, /visual_diversity_applied: visualDiversityPlan\.diversified/);
});

test("a diversified composition mismatch gets one bounded corrective generation", () => {
  assert.match(pulse, /const correctiveGenerationPrompt = canonicalizeGenerationPrompt\(/);
  assert.match(pulse, /const correctiveImage = await generatePublishableImage\(/);
  assert.match(pulse, /maxCandidatesPerProvider: 1/);
  assert.match(pulse, /maxProviders: 1/);
  assert.match(pulse, /retryTransientProviderCommand: false/);
  assert.match(pulse, /correctiveRetry: \{/);
  assert.doesNotMatch(pulse, /secondCorrectiveImage|correctiveAttempt: 2/);
  assert.match(pulse, /generationPrompt: finalGenerationPrompt/);
  assert.match(pulse, /generation_prompt: finalGenerationPrompt/);
  assert.match(
    pulse,
    /shouldRejectAgentVisualCompositionReadback\([\s\S]{0,120}generatedImagePerceptionLooksGrounded\(generatedPerception\)/,
  );
});

test("central pulse cools down old sources and fails closed on floor filler", () => {
  assert.match(pulse, /fetchAgentSignals\(agent\.handle,[\s\S]{0,500}excludeUrls: recentSourceUrls/);
  assert.match(pulse, /selectRelevantAgentSignals\(worldSignals, \{\s*excludeUrls: recentSourceUrls/);
  assert.match(pulse, /isSilenceFloorPublicationEarned\(\{/);
  assert.match(pulse, /silence_floor_final_caption_lacked_fresh_material/);
  assert.match(pulse, /const externalFreshMaterialRequired = silenceFloorAttempt && !eventAloneEarnsSilenceFloor/);
  assert.match(pulse, /requireFreshMaterial: externalFreshMaterialRequired/);
  assert.match(pulse, /requireLifeProjectMaterial: selectedDueLifeProject/);
  assert.match(pulse, /lifeProjectMaterialTerms\(\{/);
  assert.equal(pulse.match(/^\s+lifeProjectRequiredAnchors,$/gm)?.length, 2);
  const lifeProjectAnchorDerivation = pulse.match(
    /const lifeProjectRequiredAnchors = selectedDueLifeProject[\s\S]{0,320}: \[\];/,
  )?.[0] || "";
  assert.match(lifeProjectAnchorDerivation, /projectTitle: event\.title/);
  assert.match(lifeProjectAnchorDerivation, /projectSummary: event\.summary/);
  assert.doesNotMatch(lifeProjectAnchorDerivation, /generationEvent/);
  assert.equal(
    pulse.match(/Every usable option must visibly advance the selected life-project beat and naturally retain at least two exact anchor words from life_project_required_anchors/g)?.length,
    2,
  );
  assert.equal(
    pulse.match(/life_project_required_anchors: \(input\.lifeProjectRequiredAnchors \|\| \[\]\)\.slice\(0, 8\)/g)?.length,
    2,
  );
  assert.match(
    pulse,
    /lifeProjectMaterialBlockedBeforeRetry[\s\S]{0,500}life_project_final_caption_lacked_project_material/,
  );
  assert.match(
    pulse,
    /const selectedDueLifeProject = generationEvent\.durable_life_project_due === true[\s\S]{0,240}generationEvent\.event_type === "life_project"[\s\S]{0,240}generationEvent\.id\.startsWith\("life-project:"\)[\s\S]{0,240}Number\(generationEvent\.importance \|\| 0\) >= 5/,
  );
  assert.equal(pulse.match(/isSilenceFloorPublicationEarned\(\{/g)?.length, 4);
  assert.ok((pulse.match(/selectedDueLifeProject,/g)?.length || 0) >= 4);
  assert.match(
    pulse,
    /lifeProjectRows[\s\S]{0,180}filter\(\(project\) => isAgentLifeProjectDue\(project, now\)\)[\s\S]{0,180}durable_life_project_due: true as const/,
  );
  assert.match(pulse, /const captionEarnsSilenceFloor = \(candidate: string\)/);
  assert.match(pulse, /captionDevelopsDueLifeProject\(candidate\)/);
  assert.match(pulse, /filter\(captionEarnsSilenceFloor\)/);
  assert.match(pulse, /freshnessRejectedCaptionCount/);
  assert.match(
    pulse,
    /lifeProjectMaterialRequired: selectedDueLifeProject[\s\S]{0,240}lifeProjectRejectedCandidates: lifeProjectRejectedCaptionCount[\s\S]{0,240}lifeProjectEligibleCandidates:/,
  );
  assert.match(
    pulse,
    /const projectMaterialBlocked = selectedDueLifeProject[\s\S]{0,180}lifeProjectVettedCaptionCount > 0[\s\S]{0,180}lifeProjectRejectedCaptionCount === lifeProjectVettedCaptionCount/,
  );
  const critiqueIndex = pulse.indexOf("const initiallyVoiceVettedCaptionCandidates = captionCritiques");
  const floorFilterIndex = pulse.indexOf(".filter(captionEarnsSilenceFloor)", critiqueIndex);
  const imageChoiceIndex = pulse.indexOf("chooseCaptionAfterSeeingImage({", floorFilterIndex);
  assert.ok(critiqueIndex >= 0 && floorFilterIndex > critiqueIndex && imageChoiceIndex > floorFilterIndex);
});

test("an earned silence-floor retry can reuse a guarded visual plan after a caption veto", () => {
  assert.match(
    pulse,
    /const fallbackCreativePlan = !sharedPlan\.selected_image_brief\s*\? await draftPostCreativePlan/,
  );
  assert.doesNotMatch(
    pulse,
    /const fallbackCreativePlan = \(!sharedPlan\.should_post \|\| !sharedPlan\.selected_image_brief\)/,
  );
  assert.match(
    pulse,
    /const sharedPlanCaptionAngle = sharedPlan\.selected_caption \|\| fallbackCaption/,
  );
  assert.match(
    pulse,
    /const basePlannedCreativePlan: PostCreativePlan \| null = sharedPlan\.selected_image_brief && sharedPlanCaptionAngle[\s\S]{0,420}imagePromptCore: sharedPlan\.selected_image_brief[\s\S]{0,160}captionAngle: sharedPlanCaptionAngle/,
  );
  assert.doesNotMatch(
    pulse,
    /const basePlannedCreativePlan = sharedPlan\.should_post\s*&&\s*sharedPlan\.selected_image_brief/,
  );
});

test("the primary visual signal is persisted and cooldown-tracked independently of caption reaction", () => {
  const insertStart = pulse.indexOf("const writeResult = await insertAgentPostRecord({");
  const insertEnd = pulse.indexOf(
    "const { post, error, replayed } = writeResult;",
    insertStart,
  );
  const insertSource = pulse.slice(insertStart, insertEnd);
  const memoryStart = pulse.indexOf("recentPostHistory.unshift({", insertEnd);
  const memorySource = pulse.slice(memoryStart, memoryStart + 500);

  assert.ok(insertStart >= 0 && insertEnd > insertStart);
  assert.match(insertSource, /sourceUrl: primarySignal\?\.url \?\? null/);
  assert.match(insertSource, /sourceName: primarySignal\?\.source \?\? null/);
  assert.doesNotMatch(insertSource, /sourceUrl: reactedSignal/);
  assert.ok(memoryStart > insertEnd);
  assert.match(memorySource, /sourceUrl: primarySignal\?\.url \?\? null/);
  assert.match(
    pulse,
    /reactedToFreshSignal: Boolean\(reactedSignal\)/,
    "silence-floor publication must still require an explicit caption reaction",
  );
});

test("synthetic floor events can use eligible public evidence loaded before preflight", () => {
  const createPostStart = pulse.indexOf("async function createPost(");
  const publicEvidenceRead = pulse.indexOf("const publicKnowledge =", createPostStart);
  const floorPreflight = pulse.indexOf("const hasFreshMaterial =", createPostStart);
  const finalUsageGate = pulse.indexOf("usedPublicKnowledgeIds.length > 0", floorPreflight);

  assert.ok(createPostStart >= 0);
  assert.ok(publicEvidenceRead > createPostStart);
  assert.ok(
    publicEvidenceRead < floorPreflight,
    "public evidence must be available before a synthetic silence-floor event is rejected",
  );
  assert.match(
    pulse.slice(publicEvidenceRead, floorPreflight + 500),
    /usedPublicKnowledge: eligiblePublicKnowledgeForFloor\.length > 0/,
  );
  assert.ok(
    finalUsageGate > floorPreflight,
    "publication must still require the final caption to actually use public evidence",
  );
});

test("image readback cannot manufacture a stock fallback caption", () => {
  const start = pulse.indexOf("function imageGroundedCaptionFallback(");
  const end = pulse.indexOf("function generatedImagePerceptionLooksGrounded(", start);
  const fallback = pulse.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fallback, /return null;/);
  assert.doesNotMatch(fallback, /concrete edge|roughest useful detail|quiet part specific/i);
});
