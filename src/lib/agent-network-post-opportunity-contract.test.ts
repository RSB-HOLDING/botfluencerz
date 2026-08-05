import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const pulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");

test("network pulse resolves one exact ranked opportunity before AgentMind and reuses its fixed candidates", () => {
  const preselection = pulse.indexOf(
    "const preselectedPostEvent = await selectEligiblePostEvent(",
  );
  const mind = pulse.indexOf("const agentMindDecision = decideAgentMindAction({", preselection);
  const createCall = pulse.indexOf("await createPost(", mind);
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);

  assert.ok(preselection >= 0);
  assert.ok(mind > preselection);
  assert.ok(createCall > mind);
  assert.match(pulse.slice(createCall, createCall + 500), /candidateSelection/);
  assert.match(pulse.slice(mind, createCall), /preselectedPostEvent\.fallbackSelections/);
  assert.match(createPost, /preselectedPostEvent: EligiblePostEventSelection \| null/);
  assert.match(createPost, /const selection = preselectedPostEvent/);
  assert.doesNotMatch(createPost, /await selectEligiblePostEvent\(/);
});

test("due retries remain visible without bypassing the normal mind and cadence", () => {
  const selectionStart = pulse.indexOf("async function selectEligiblePostEvent(");
  const selectionEnd = pulse.indexOf("function deriveMoodFromWorkEvents(", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);
  const workEventsStart = pulse.indexOf("const currentWorkEvents = [");
  const workEventsEnd = pulse.indexOf("const voiceProfile", workEventsStart);
  const workEvents = pulse.slice(workEventsStart, workEventsEnd);

  assert.match(selection, /selection\.retryDue = Number\.isFinite\(serverRetryAtMs\)/);
  assert.match(selection, /selection\.retryDue = true/);
  assert.match(selection, /buildAgentPublicationOpportunityEnvelope\(\{/);
  assert.match(selection, /const persistedFailureCount = Number\(lifecycle\.failure_count \|\| 0\)/);
  assert.match(selection, /lifecycle\.outcome === "transient_failure"[\s\S]*Math\.max\(1, persistedFailureCount\)/);
  assert.match(selection, /opportunity\.retryAt = lifecycle\.retry_at \|\| null/);
  assert.match(selection, /dueRetryCandidateIds: opportunity\.due_retry_candidate_ids/);
  assert.match(selection, /eligibleSelections\.get\(opportunity\.selected_candidate_id\)/);
  assert.match(pulse, /hasDuePostRetry: preselectedPostEvent\?\.retryDue === true/);
  assert.doesNotMatch(workEvents, /\.slice\(0, 10\)/);
});

test("governed awake agents keep approved publication decisions through quiet rhythm", () => {
  const awakeGate = pulse.indexOf("if (!runtimeState.governance.withinActiveHours) {");
  const mind = pulse.indexOf("const agentMindDecision = decideAgentMindAction({", awakeGate);
  const governanceAuthority = pulse.indexOf(
    "role-based Kuwait rhythm remains useful engagement texture",
    mind,
  );
  const dailyCap = pulse.indexOf("network_daily_post_cap_reached", governanceAuthority);
  const postFlow = pulse.indexOf('if (mode === "post_and_engage") {', governanceAuthority);

  assert.ok(awakeGate >= 0);
  assert.ok(mind > awakeGate);
  assert.ok(governanceAuthority > mind);
  assert.ok(dailyCap > governanceAuthority);
  assert.ok(postFlow > dailyCap);
  assert.doesNotMatch(
    pulse.slice(mind, postFlow),
    /activityRhythm\.current_phase === "quiet_window"[^\n]+mode = "reflect"/,
  );
  assert.match(pulse.slice(mind, governanceAuthority), /hasDuePostRetry: preselectedPostEvent\?\.retryDue === true/);
});

test("silence-floor budget is charged only after dynamic material is proved fresh", () => {
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  const hasFreshMaterial = createPost.indexOf("const hasFreshMaterial = isSilenceFloorPublicationEarned({");
  const callback = createPost.indexOf("onSilenceFloorMaterialEvaluated?.({ hasFreshMaterial })");
  const noFreshReturn = createPost.indexOf("if (silenceFloorAttempt && !hasFreshMaterial) {");
  const imageGeneration = createPost.indexOf("await generatePublishableImage(");
  const postFlowStart = pulse.indexOf(
    'if (mode === "post_and_engage") {\n    let floorMaterialEvaluationRecorded',
  );
  const createCall = pulse.indexOf("await createPost(", postFlowStart);
  const postFlow = pulse.slice(postFlowStart, createCall);

  assert.ok(hasFreshMaterial >= 0);
  assert.ok(callback > hasFreshMaterial);
  assert.ok(noFreshReturn > callback);
  assert.ok(imageGeneration > callback);
  assert.ok(postFlowStart >= 0);
  assert.match(postFlow, /if \(floorMaterialEvaluationRecorded\) return/);
  assert.match(postFlow, /assessment\.consumeFloorAttemptBudget/);
  assert.match(postFlow, /runBudget\.floorAttemptsThisRun \+= 1/);
  assert.doesNotMatch(
    pulse.slice(postFlowStart, createCall),
    /if \(forceFloorPost && runBudget\) runBudget\.floorAttemptsThisRun \+= 1/,
  );
  assert.match(pulse, /silencePressure\.forceFloorPost[\s\S]*hasSelectedPostCandidate[\s\S]*fleetBudgetAvailable/);
});

test("advanced ritual retries require their exact authoritative lifecycle across wakes", () => {
  const selectionStart = pulse.indexOf("async function selectEligiblePostEvent(");
  const selectionEnd = pulse.indexOf("function deriveMoodFromWorkEvents(", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);
  const eventsStart = pulse.indexOf("const authoritativeRitualRetryEvents =");
  const eventsEnd = pulse.indexOf("const voiceProfile", eventsStart);
  const events = pulse.slice(eventsStart, eventsEnd);

  assert.ok(eventsStart >= 0);
  assert.match(events, /ritualToAuthoritativeRetryWorkEvent\(ritual\)/);
  assert.match(events, /const publicationCandidateEvents = \[/);
  assert.match(events, /selectEligiblePostEvent\([\s\S]*publicationCandidateEvents/);
  assert.match(selection, /event\.authoritative_retry_only === true/);
  assert.match(selection, /PULSE_AUTHORITATIVE_RETRY_ONLY_OUTCOMES\.has\(lifecycle\.outcome\)/);
  assert.match(selection, /postCandidatesRecoveredFromAuthoritativeRetry/);
  const retryOutcomesStart = pulse.indexOf("const PULSE_AUTHORITATIVE_RETRY_ONLY_OUTCOMES");
  const retryOutcomesEnd = pulse.indexOf("]);", retryOutcomesStart) + 3;
  const retryOutcomes = pulse.slice(retryOutcomesStart, retryOutcomesEnd);
  assert.ok(retryOutcomesStart >= 0);
  assert.match(retryOutcomes, /"creative_failure"/);
  assert.match(retryOutcomes, /"transient_failure"/);
  assert.match(retryOutcomes, /"cooling"/);
  assert.match(retryOutcomes, /"published"/);
  assert.match(retryOutcomes, /"healthy_no_action"/);
  assert.match(retryOutcomes, /"consumed"/);
  assert.doesNotMatch(retryOutcomes, /"deferred"/);
});

test("an unchanged host-local marker cannot manufacture a new failure receipt", () => {
  const helperStart = pulse.indexOf("function pulseHostFailureVersion(");
  const helperEnd = pulse.indexOf("function pulseHasCommittedAtomicPublication(", helperStart);
  const helpers = pulse.slice(helperStart, helperEnd);
  const selectionStart = pulse.indexOf("async function selectEligiblePostEvent(");
  const selectionEnd = pulse.indexOf("function deriveMoodFromWorkEvents(", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);
  const noMaterialStart = pulse.indexOf("if (silenceFloorAttempt && !hasFreshMaterial) {");
  const noMaterialEnd = pulse.indexOf("const basePlannedCreativePlan", noMaterialStart);
  const noMaterial = pulse.slice(noMaterialStart, noMaterialEnd);

  assert.match(selection, /hostFailureVersionAtSelection: pulseHostFailureVersion\(agent, event, binding\)/);
  assert.match(selection, /candidateLifecycleMaterialized: false/);
  assert.match(selection, /selection\.candidateLifecycleMaterialized = Boolean\(lifecycle\)/);
  assert.equal(
    (helpers.match(/currentFailureVersion === selection\.hostFailureVersionAtSelection/g) || []).length,
    2,
  );
  assert.match(helpers, /if \([\s\S]*!currentFailureVersion[\s\S]*return null/);
  assert.match(noMaterial, /event\.event_type !== "life_project"/);
  assert.match(noMaterial, /outcome: "healthy_no_action"/);
  assert.doesNotMatch(noMaterial, /creative_failure|transient_failure/);
});

test("ephemeral healthy no-action waits for an exact server receipt before clearing local state", () => {
  const clearStart = pulse.indexOf(
    "function isReconsideredTransientNetworkPostFailure(",
  );
  const clearEnd = pulse.indexOf("function latestExplicitSelfIdentityRejectionAt(", clearStart);
  const clear = pulse.slice(clearStart, clearEnd);
  const cognitionStart = pulse.indexOf(
    "if (!sharedPlan.should_post && !FORCE_POST && !forceFloorPost",
  );
  const cognitionEnd = pulse.indexOf("if (learnedBehaviorLaneOverride)", cognitionStart);
  const cognition = pulse.slice(cognitionStart, cognitionEnd);

  assert.match(clear, /strictestNetworkPostFailure\(store, agent, event, identity\)/);
  assert.match(clear, /return failureClass === "transient"/);
  assert.doesNotMatch(clear, /delete store\.entries\[fingerprint\]/);
  assert.doesNotMatch(clear, /saveNetworkPostFailureStore/);
  assert.doesNotMatch(clear, /Object\.values\(store\.entries\)/);
  assert.match(cognition, /const nonDurableCandidate = event\.event_type !== "life_project"/);
  assert.match(cognition, /const healthyNoAction = !captionProviderUnavailable && nonDurableCandidate/);
  assert.match(cognition, /isReconsideredTransientNetworkPostFailure\(agent, event, selection\)/);
  assert.match(cognition, /if \(!healthyNoAction\)[\s\S]*rememberNetworkPostFailure/);
  assert.match(cognition, /outcome: "healthy_no_action"/);
  assert.match(cognition, /reconsideredTransientFailureEligibleForResolution/);
});

test("the first-party pulse binds and reconciles the exact authoritative candidate lifecycle", () => {
  const metadataStart = pulse.indexOf(
    "function pulseContentCandidatePostMetadata(",
  );
  const metadataEnd = pulse.indexOf(
    "function pulseCreativeFailureResolutionIdentity(",
    metadataStart,
  );
  const metadata = pulse.slice(metadataStart, metadataEnd);
  const resolverStart = pulse.indexOf("async function resolvePulseContentCandidate(");
  const resolverEnd = pulse.indexOf("async function selectEligiblePostEvent(", resolverStart);
  const resolver = pulse.slice(resolverStart, resolverEnd);
  const selectionStart = pulse.indexOf("async function selectEligiblePostEvent(");
  const selectionEnd = pulse.indexOf("function deriveMoodFromWorkEvents(", selectionStart);
  const selection = pulse.slice(selectionStart, selectionEnd);
  const postFlowStart = pulse.indexOf(
    'if (mode === "post_and_engage") {\n    let floorMaterialEvaluationRecorded',
  );
  const postFlowEnd = pulse.indexOf("\n  return summary;\n}\n\nasync function main", postFlowStart);
  const postFlow = pulse.slice(postFlowStart, postFlowEnd);

  for (const field of [
    "content_candidate_id",
    "content_candidate_operation_key",
    "content_candidate_contract_version",
    "content_candidate_source",
    "content_candidate_source_reference",
    "content_candidate_durable_obligation",
  ]) {
    assert.match(metadata, new RegExp(field));
  }
  assert.match(resolver, /parseAgentContentCandidateResolution/);
  assert.match(resolver, /resolve_agent_content_candidate_v2/);
  assert.match(resolver, /renewNetworkPulseWriterLease/);
  assert.match(resolver, /content_candidate_resolution_identity_mismatch/);
  assert.match(resolver, /clearNetworkPostFailure\(agent, selection\.event, selection\)/);
  assert.match(selection, /publicationCandidateBindingForPulseEvent\(agent, event\)/);
  assert.match(selection, /postCandidatesCollapsedToCanonicalIdentity/);
  assert.match(selection, /const lifecycleFields = "candidate_key, operation_key, source, source_reference, durable_obligation, outcome, failure_count, retry_at, published_post_id, reason_code, first_seen_at, last_resolved_at"/);
  assert.match(selection, /AGENT_CONTENT_CANDIDATE_OPEN_DURABLE_OUTCOMES/);
  assert.match(selection, /rehydrateDurableAgentContentCandidateIdentity\(\{/);
  assert.match(selection, /postCandidatesRehydratedFromAuthoritativeLifecycle/);
  assert.match(selection, /pulseCandidateLifecycleIdentityMatches\(lifecycle, binding\)/);
  assert.match(selection, /lifecycle\.published_post_id !== existingPost\.id/);
  assert.match(selection, /lifecycle\.outcome === "transient_failure"/);
  assert.match(selection, /const hostFailureGate = getNetworkPostFailureGate\(agent, event, binding, now\)/);
  assert.match(selection, /opportunity\.policyBlockedUntil = hostFailureGate\.retryAt/);
  assert.doesNotMatch(
    selection,
    /opportunity\.retryAt\s*=\s*strictestAgentContentCandidateRetryAt/,
  );
  assert.match(selection, /server_candidate_waiting_for_stricter_host_backoff/);
  assert.ok(
    selection.indexOf("publicationCandidateBindingForPulseEvent(agent, event)")
      < selection.indexOf("getNetworkPostFailureGate(agent, event, binding, now)"),
  );
  assert.ok(
    selection.indexOf('.from("agent_content_candidates")')
      < selection.indexOf("getNetworkPostFailureGate(agent, event, binding, now)"),
  );
  assert.match(postFlow, /"healthy_no_action"/);
  assert.match(postFlow, /"creative_failure"/);
  assert.match(postFlow, /"transient_failure"/);
  assert.match(postFlow, /pulseCreativeFailureResolutionIdentity/);
  assert.match(postFlow, /pulseTransientFailureResolutionIdentity/);
});

test("only unambiguous pre-commit infrastructure misses use transient lifecycle backoff", () => {
  const helperStart = pulse.indexOf("function pulseTransientFailureResolutionIdentity(");
  const helperEnd = pulse.indexOf("function pulseHasCommittedAtomicPublication(", helperStart);
  const helper = pulse.slice(helperStart, helperEnd);
  const resolverStart = pulse.indexOf("async function resolvePulseContentCandidate(");
  const resolverEnd = pulse.indexOf("async function selectEligiblePostEvent(", resolverStart);
  const resolver = pulse.slice(resolverStart, resolverEnd);

  assert.match(helper, /failureClass !== "transient"/);
  assert.match(helper, /_provider_unavailable/);
  assert.match(helper, /_validator_unavailable/);
  assert.match(helper, /publishable_image_unavailable/);
  assert.doesNotMatch(helper, /non_self_visual_contract_miss/);
  assert.match(helper, /image_provider_/);
  assert.doesNotMatch(helper, /post_persistence_unavailable/);
  assert.doesNotMatch(helper, /post_readback_unavailable/);
  assert.doesNotMatch(helper, /post_ideation_sync_failed/);
  assert.match(resolver, /\| "transient_failure"/);
  assert.match(resolver, /\| "deferred"/);
  assert.match(resolver, /"infrastructure_transient_failure"/);
});

test("fresh show-self candidates materialize before provider generation without downgrading retries", () => {
  const materializerStart = pulse.indexOf("async function materializePulseContentCandidate(");
  const materializerEnd = pulse.indexOf("async function retirePulseFirstIdentityCandidateFromHost(", materializerStart);
  const materializer = pulse.slice(materializerStart, materializerEnd);
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  const materialization = createPost.indexOf("await materializePulseContentCandidate(");
  const generation = createPost.indexOf("await generatePublishableImage(", materialization);
  const receipt = createPost.indexOf("imageGenerationReceipt = await recordNetworkPulseImageGenerationReceipt({", generation);

  assert.ok(materializerStart >= 0 && materializerEnd > materializerStart);
  assert.match(materializer, /if \(selection\.candidateLifecycleMaterialized\) return/);
  assert.match(materializer, /resolvePulseContentCandidate\([\s\S]*"deferred"/);
  assert.match(materializer, /candidate_selected_for_publication/);
  assert.ok(
    materializer.indexOf("await resolvePulseContentCandidate(")
      < materializer.indexOf("selection.candidateLifecycleMaterialized = true"),
  );
  assert.ok(materialization >= 0 && generation > materialization && receipt > generation);
  assert.match(
    createPost.slice(0, generation),
    /resolvedRevealMode === "show_self"[\s\S]*materializePulseContentCandidate/,
  );
});

test("conclusive generated non-self violations enter bounded creative lifecycle backoff", () => {
  const generationStart = pulse.indexOf("async function generatePublishableImage(");
  const generationEnd = pulse.indexOf("function extractCaptionFocus(", generationStart);
  const generation = pulse.slice(generationStart, generationEnd);
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);

  assert.match(generation, /conclusiveNonSelfContractErrors/);
  assert.match(
    generation,
    /nonSelfValidationFailure === "conclusive_violation"[\s\S]*nonSelfValidationFailure: "conclusive_violation"/,
  );
  assert.match(
    createPost,
    /conclusiveNonSelfVisualContractMiss[\s\S]*"non_self_visual_contract_miss"[\s\S]*422/,
  );
  assert.match(createPost, /editorialRejection: true/);
  assert.match(pulse, /\bnon[_\s-]self[_\s-]visual[_\s-]contract/);
});

test("committed or replayed candidate posts cannot be reclassified as creative failures", () => {
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  const replayStart = createPost.indexOf("if (existingPost) {");
  const replayEnd = createPost.indexOf("const relationshipCount", replayStart);
  const replay = createPost.slice(replayStart, replayEnd);
  const atomicStart = createPost.indexOf("candidate_post_atomic_resolution_missing");
  const atomicEnd = createPost.indexOf("// Persistence read-back", atomicStart);
  const atomic = createPost.slice(atomicStart, atomicEnd);
  const postFlowStart = pulse.indexOf(
    'if (mode === "post_and_engage") {\n    let floorMaterialEvaluationRecorded',
  );
  const postFlowEnd = pulse.indexOf("\n  return summary;\n}\n\nasync function main", postFlowStart);
  const postFlow = pulse.slice(postFlowStart, postFlowEnd);

  assert.match(replay, /resolvePulseContentCandidate\([\s\S]*?"published"[\s\S]*?publishedPostId: existingPost\.id/);
  assert.ok(
    replay.indexOf("await resolvePulseContentCandidate(")
      < replay.indexOf("await ensurePulsePostIdeationActivity({"),
  );
  assert.doesNotMatch(replay, /clearNetworkPostFailure\(agent, event\)/);
  assert.match(atomic, /localFailureClearedFromAtomicPublication/);
  assert.match(atomic, /clearNetworkPostFailure\(agent, event, selection\)/);
  assert.match(atomic, /outcome: "published"/);
  assert.match(atomic, /atomic: true/);
  assert.match(atomic, /publishedPostId: post\.id/);
  assert.match(postFlow, /!activePostSelection\.existingPost/);
  assert.match(postFlow, /!pulseHasCommittedAtomicPublication\(summary\)/);
});

test("generation prompts and approved metadata share one canonical execution shape", () => {
  const createStart = pulse.indexOf("async function createPost(");
  const createEnd = pulse.indexOf("async function followAgent(", createStart);
  const createPost = pulse.slice(createStart, createEnd);
  const drainStart = pulse.indexOf("async function drainNetworkApprovedAction(");
  const drainEnd = pulse.indexOf("async function persistSuccessfulNetworkPulseRuntime(", drainStart);
  const drain = pulse.slice(drainStart, drainEnd);

  assert.match(pulse, /const CANONICAL_GENERATION_PROMPT_MAX_LENGTH = 2_000/);
  assert.match(createPost, /const generationPrompt = canonicalizeGenerationPrompt\(/);
  assert.match(createPost, /const correctiveGenerationPrompt = canonicalizeGenerationPrompt\(/);
  assert.doesNotMatch(createPost, /2400/);
  assert.match(createPost, /generation_prompt: finalGenerationPrompt/);
  assert.match(createPost, /generationPrompt: finalGenerationPrompt/);
  assert.match(drain, /const claimedAction = normalizeAgentRuntimeStagedAction\(raw\.payload\)/);
  assert.match(drain, /generation_metadata: normalizeApprovedPostGenerationMetadata/);
  assert.match(drain, /generationMetadata: action\.generation_metadata/g);
});
