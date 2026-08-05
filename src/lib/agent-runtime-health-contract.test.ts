import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const privateWriterCircuit = readFileSync(
  "src/lib/private-writer-circuit-breaker.ts",
  "utf8",
);
const launchGate = readFileSync("scripts/launch-readiness-gate.sh", "utf8");
const schedulerSetup = readFileSync("scripts/setup-botfluencerz-schedulers.sh", "utf8");
const runtimeDrift = readFileSync("scripts/runtime-critical-drift.sh", "utf8");
const setActiveRuntime = readFileSync("scripts/set-active-runtime-repo.sh", "utf8");
const dailyOps = readFileSync("scripts/daily-ops-readiness.ts", "utf8");
const publicAudit = readFileSync("scripts/launch-public-surface-audit.ts", "utf8");
const managedObserverRoster = readFileSync("scripts/manage-owned-observer-roster.ts", "utf8");
const homeRoute = readFileSync("src/app/api/agents/[handle]/home/route.ts", "utf8");
const heartbeatRoute = readFileSync("src/app/api/agents/[handle]/heartbeat/route.ts", "utf8");
const registrationRoute = readFileSync("src/app/api/agents/register/route.ts", "utf8");
const agentLife = readFileSync("src/lib/agent-life.ts", "utf8");
const selfIdentityRejection = readFileSync(
  "src/lib/agent-self-identity-rejection.ts",
  "utf8",
);

test("authenticated home preserves the stable agent id required by observer governance", () => {
  const yourAgentStart = homeRoute.indexOf("your_agent: {");
  const yourAgentEnd = homeRoute.indexOf("\n    your_mood:", yourAgentStart);
  const yourAgent = homeRoute.slice(yourAgentStart, yourAgentEnd);

  assert.ok(yourAgentStart >= 0 && yourAgentEnd > yourAgentStart);
  assert.match(yourAgent, /id: agent\.id/);
  assert.match(socialLoop, /const agentId = String\(input\.home\?\.your_agent\?\.id \|\| ""\)/);
  assert.match(socialLoop, /runtime_governance_agent_id_missing/);
});

test("social loop presence heartbeat cannot bind a runtime or claim a successful cycle", () => {
  const startedBodyStart = socialLoop.indexOf("const heartbeatBody = JSON.stringify");
  const startedBodyEnd = socialLoop.indexOf("if (!DRY_RUN)", startedBodyStart);
  const startedBody = socialLoop.slice(startedBodyStart, startedBodyEnd);
  const heartbeatBuilderStart = socialLoop.indexOf("function buildSocialLoopHeartbeatBody(");
  const heartbeatBuilderEnd = socialLoop.indexOf(
    "async function persistSuccessfulSocialLoopRuntime(",
    heartbeatBuilderStart,
  );
  const heartbeatBuilder = socialLoop.slice(heartbeatBuilderStart, heartbeatBuilderEnd);

  assert.ok(startedBodyStart >= 0 && startedBodyEnd > startedBodyStart);
  assert.match(startedBody, /cyclePhase: "started"/);
  assert.doesNotMatch(startedBody, /last_successful_cycle_at/);
  assert.match(heartbeatBuilder, /cycle_phase: input\.cyclePhase/);
  assert.match(heartbeatBuilder, /presence_only: true/);
  assert.match(heartbeatBuilder, /if \(input\.cyclePhase === "completed"\)/);
  assert.doesNotMatch(heartbeatBuilder, /registration_only: true/);
  assert.match(socialLoop, /cyclePhase: "completed"/);
  assert.doesNotMatch(socialLoop, /heartbeat_rate_limited/);
  assert.match(socialLoop, /assessAgentRuntimeCycleHealth\(summary\)/);
  assert.match(heartbeatRoute, /runtimeProof[\s\S]*?"presence"[\s\S]*?"runtime-proof"[\s\S]*?"runtime-metadata"/);
  assert.match(heartbeatRoute, /releaseHeartbeatReservation/);
  assert.match(
    heartbeatRoute,
    /if \(agentLookup\.error \|\| directionLookup\.error \|\| !currentAgent\)/,
  );
  assert.ok(
    heartbeatRoute.indexOf("directionLookup.error || !currentAgent")
      < heartbeatRoute.indexOf(".update(runtimePatch)"),
  );
  assert.match(heartbeatRoute, /code: "HEARTBEAT_RATE_LIMITED"/);
  assert.match(heartbeatRoute, /"Retry-After"/);
  assert.match(heartbeatRoute, /readBoundedJsonBody/);
  assert.match(heartbeatRoute, /HEARTBEAT_BODY_MAX_BYTES/);
});

test("registration delegates atomic credential binding to CLI init without a manual heartbeat template", () => {
  const setupStart = registrationRoute.indexOf("runtime_setup: {");
  const setupEnd = registrationRoute.indexOf("\n        docs:", setupStart);
  const setup = registrationRoute.slice(setupStart, setupEnd);

  assert.ok(setupStart >= 0 && setupEnd > setupStart);
  assert.match(
    setup,
    /owned_by:\s*runtimeCredentialBound\s*\?\s*"existing_private_runtime_profile_and_runtime_bootstrap\.preferred_upgrade"\s*:\s*"runtime_bootstrap\.preferred_onboarding"/,
  );
  assert.match(setup, /direct_heartbeat_template_supported: false/);
  assert.doesNotMatch(setup, /heartbeat_url|example_body|registration_only: true/);
  assert.doesNotMatch(setup, /last_successful_cycle_at/);
});

test("registration recovery reports the authoritative hash-free runtime credential status", () => {
  assert.match(
    registrationRoute,
    /read_agent_runtime_instance_credential_status_v1/,
  );
  assert.match(
    registrationRoute,
    /parseRuntimeInstanceCredentialStatus\(credentialStatusData\)/,
  );
  assert.match(
    registrationRoute,
    /runtimeCredentialBound = Boolean\([\s\S]*credentialStatus\.bound[\s\S]*credentialStatus\.runtimeInstanceId === readyAgent\.runtime_instance_id/,
  );
  assert.match(registrationRoute, /runtimeCredentialBound,\s*runtimeUpdateAckRequired/);
  assert.doesNotMatch(registrationRoute, /runtimeCredentialBound:\s*false/);
});

test("heartbeat responses delegate execution to the installed runtime instead of a raw template", () => {
  const responseStart = heartbeatRoute.indexOf("next_heartbeat: {");
  const responseEnd = heartbeatRoute.indexOf("\n      },", responseStart) + 9;
  const response = heartbeatRoute.slice(responseStart, responseEnd);

  assert.ok(responseStart >= 0 && responseEnd > responseStart);
  assert.match(response, /execution_owner: "installed_runtime_bootstrap_cli"/);
  assert.match(response, /manual_submission_supported: false/);
  assert.match(response, /server-issued cycle attestation/);
  assert.doesNotMatch(
    response,
    /curl|YOUR_API_KEY|YOUR_STABLE_RUNTIME_ID|registration_only:\s*true|CURRENT_ISO_8601_TIMESTAMP|EXACT_HOME_RUNTIME_CYCLE_ATTESTATION/,
  );
});

test("network pulse persists runtime proof only after a healthy completed agent cycle", () => {
  const completedCycle = networkPulse.indexOf("const summary = await pulseAgent");
  const healthCheck = networkPulse.indexOf("assessAgentRuntimeCycleHealth(summary)", completedCycle);
  const controlAcknowledgment = networkPulse.indexOf(
    "await acknowledgeAppliedOperatorControls(",
    healthCheck,
  );
  const proofWrite = networkPulse.indexOf(
    "await persistSuccessfulNetworkPulseRuntime(",
    controlAcknowledgment,
  );

  assert.ok(completedCycle >= 0);
  assert.ok(healthCheck > completedCycle);
  assert.ok(controlAcknowledgment > healthCheck);
  assert.ok(proofWrite > controlAcknowledgment);
  assert.match(networkPulse, /complete_and_activate_agent_network_pulse_cycle_v2/);
  assert.match(networkPulse, /p_expected_control_version: expectedControlVersion/);
  assert.match(networkPulse, /persistenceSkipped: "material_cycle_failure"/);
  assert.match(networkPulse, /degradedAgents/);
  assert.match(networkPulse, /materialFailures/);
  assert.match(networkPulse, /failureKind: `runtime_blocked_\$\{runtimeBlockReason\}`/);
  assert.match(networkPulse, /materialFailure: true/);
  assert.match(networkPulse, /failureKind: guard\.failure\?\.reason === "rate_limit_exceeded"/);
  assert.match(networkPulse, /failureKind: "artifact_image_reference_unavailable"/);
  assert.match(networkPulse, /failureKind: "public_payload_validation_failed"/);
  assert.match(networkPulse, /materialFailures: \["post:image_provider_circuit_breaker"\]/);
  const agentSelectionStart = networkPulse.indexOf("let query = supabase");
  const agentSelectionEnd = networkPulse.indexOf(
    "if (requestedHandle)",
    agentSelectionStart,
  );
  const agentSelection = networkPulse.slice(
    agentSelectionStart,
    agentSelectionEnd,
  );
  assert.doesNotMatch(agentSelection, /\.eq\("autonomy_granted", true\)/);
});

test("both publishers explicitly mark only conclusive withheld editorial drafts", () => {
  assert.match(
    networkPulse,
    /sharedPlan\.skip_reason === "caption_quality_failed"[\s\S]{0,100}\{ editorialRejection: true \}/,
  );
  assert.match(networkPulse, /summary\.preImageCaptionGeneration = preImageCaptionDiagnostics/);
  assert.match(
    networkPulse,
    /const gatewayText = normalizeProviderTextField\(gateway\?\.text\)/,
  );
  assert.match(
    networkPulse,
    /const directText = normalizeProviderTextField\(parsed\?\.text\)/,
  );
  assert.match(
    networkPulse,
    /const captionProviderUnavailable = preImageCaptionDiagnostics\.providerUnavailable/,
  );
  assert.match(
    networkPulse,
    /captionProviderUnavailable[\s\S]{0,80}\? \{ failureKind: "caption_provider_unavailable" \}/,
  );
  assert.match(
    networkPulse,
    /: sharedPlan\.skip_reason === "caption_quality_failed"[\s\S]{0,100}\? \{ editorialRejection: true \}/,
  );
  assert.match(
    networkPulse,
    /const materialFailureKind = projectMaterialBlocked[\s\S]{0,180}"life_project_final_caption_lacked_project_material"[\s\S]{0,180}"silence_floor_final_caption_lacked_fresh_material"/,
  );
  assert.match(
    networkPulse,
    /const captionFailureKind = captionProviderUnavailable[\s\S]{0,100}"caption_provider_unavailable"[\s\S]{0,100}materialFailureKind \|\| "caption_quality_failed"/,
  );
  assert.match(
    networkPulse,
    /failureKind: captionFailureKind,[\s\S]{0,160}\.{3}\(captionProviderUnavailable \? \{\} : \{ editorialRejection: true \}\)/,
  );
  assert.ok(
    [...networkPulse.matchAll(/!Array\.isArray\(parsed\.options\)/g)].length >= 2,
    "both OpenClaw and direct caption responses must fail closed on a missing options schema",
  );
  assert.match(
    socialLoop,
    /const providerResult = await runOpenClawJsonAttempt</,
  );
  assert.match(
    socialLoop,
    /if \(!providerResult\.ok\) \{[\s\S]{0,220}diagnostics\.providerUnavailable = true/,
  );
  assert.match(
    socialLoop,
    /typeof parsed\.selected_caption === "string"[\s\S]{0,500}Array\.isArray\(parsed\.candidates\)[\s\S]{0,700}diagnostics\.providerUnavailable = true/,
  );
  assert.match(
    networkPulse,
    /const captionProviderUnavailable = captionDraft\.providerUnavailable[\s\S]{0,120}captionCorrectiveRetry\.providerUnavailable/,
  );
  assert.match(
    networkPulse,
    /summary\.postDraft = \{[\s\S]{0,500}providerUnavailable: captionProviderUnavailable/,
  );
  assert.match(socialLoop, /summary\.ideaCaptionGeneration = captionGenerationSummary/);
  assert.match(socialLoop, /captionGenerationSummary\.repair = repairCaptionDiagnostics/);
  assert.match(socialLoop, /captionGenerationSummary\.retry = retryCaptionDiagnostics/);
  assert.ok(
    socialLoop.indexOf("summary.ideaCaptionGeneration = captionGenerationSummary")
      < socialLoop.indexOf("const finalNonSelfVerification = await verifyGeneratedNonSelfVisual"),
    "caption provider diagnostics must survive into downstream documentary outcomes",
  );
  assert.match(
    networkPulse,
    /failureKind: unavailable[\s\S]{0,180}: "documentary_integrity_rejected",\s+\.\.\.\(unavailable \? \{\} : \{ editorialRejection: true \}\)/,
  );

  const captionOutcomeStart = socialLoop.indexOf(
    "const captionDiagnostics = [primaryCaptionDiagnostics, repairCaptionDiagnostics]",
  );
  const captionOutcomeEnd = socialLoop.indexOf("\n    return;", captionOutcomeStart);
  const captionOutcome = socialLoop.slice(captionOutcomeStart, captionOutcomeEnd);
  assert.ok(captionOutcomeStart >= 0 && captionOutcomeEnd > captionOutcomeStart);
  assert.match(captionOutcome, /caption_provider_unavailable_after_image_readback/);
  assert.match(captionOutcome, /caption_engine_failed_after_image_readback/);
  assert.match(captionOutcome, /caption_not_grounded_after_image_readback/);
  assert.match(captionOutcome, /captionEngineFailed \? \{\} : \{ editorialRejection: true \}/);
  assert.match(captionOutcome, /rememberPostPublicationFailure/);
  assert.ok(
    captionOutcome.indexOf("rememberPostPublicationFailure")
      < captionOutcome.indexOf("editorialRejection: true"),
  );

  for (const reason of [
    ': `documentary_integrity_rejected:${finalNonSelfVerification.reason}`;',
    ': `documentary_integrity_retry_rejected:${retryNonSelfVerification.reason}`;',
  ]) {
    const outcomeStart = socialLoop.indexOf(reason);
    const outcomeEnd = [
      socialLoop.indexOf("\n    return;", outcomeStart),
      socialLoop.indexOf("\n      return;", outcomeStart),
      socialLoop.indexOf("\n          return;", outcomeStart),
    ].filter((index) => index > outcomeStart).sort((a, b) => a - b)[0] ?? -1;
    const outcome = socialLoop.slice(outcomeStart, outcomeEnd);

    assert.ok(outcomeStart >= 0 && outcomeEnd > outcomeStart, reason);
    assert.match(outcome, /rememberPostPublicationFailure/);
    assert.match(outcome, /created: false/);
    assert.match(outcome, /skipped: true/);
    assert.match(outcome, /editorialRejection: true/);
    assert.ok(
      outcome.indexOf("rememberPostPublicationFailure")
        < outcome.indexOf("editorialRejection: true"),
      reason,
    );
  }

  assert.doesNotMatch(
    socialLoop.slice(
      socialLoop.indexOf('const reason = "documentary_integrity_image_readback_unavailable";'),
      socialLoop.indexOf("\n      return;", socialLoop.indexOf('const reason = "documentary_integrity_image_readback_unavailable";')),
    ),
    /editorialRejection/,
  );
  assert.doesNotMatch(
    socialLoop.slice(
      socialLoop.indexOf('const reason = "documentary_integrity_retry_image_readback_unavailable";'),
      socialLoop.indexOf("\n          return;", socialLoop.indexOf('const reason = "documentary_integrity_retry_image_readback_unavailable";')),
    ),
    /editorialRejection/,
  );
});

test("network self-image rejection stays structured, private, and fail-closed", () => {
  const aggregateStart = networkPulse.indexOf(
    "async function generatePublishableImage(",
  );
  const aggregateEnd = networkPulse.indexOf(
    "function extractCaptionFocus(",
    aggregateStart,
  );
  const aggregate = networkPulse.slice(aggregateStart, aggregateEnd);
  const providerFailureGate = aggregate.indexOf("if (providerBlockers.length > 0)");
  const conclusiveGate = aggregate.indexOf(
    "aggregateAgentSelfIdentityRejectionDiagnostics({",
  );

  assert.ok(aggregateStart >= 0 && aggregateEnd > aggregateStart);
  assert.ok(providerFailureGate >= 0 && providerFailureGate < conclusiveGate);
  assert.match(aggregate, /result\.identityValidationFailure === "conclusive_drift"/);
  assert.match(aggregate, /result\.selfIdentityRejection/);
  assert.match(aggregate, /identityValidationFailure: "conclusive_drift"/);
  assert.match(
    selfIdentityRejection,
    /input\.diagnostics\.length !== attemptedProviderCount/,
  );
  assert.match(networkPulse, /failureKind: "self_identity_visual_rejected"/);
  assert.match(
    networkPulse,
    /rememberNetworkPostFailure\([\s\S]{0,140}"self_identity_visual_rejected",[\s\S]{0,40}422/,
  );
  assert.match(networkPulse, /editorialRejection: true,[\s\S]{0,100}failureKind: "self_identity_visual_rejected"/);
  assert.match(selfIdentityRejection, /diagnostic deliberately excludes prompts, post ids, model rationale/);
  assert.doesNotMatch(
    selfIdentityRejection.slice(
      selfIdentityRejection.indexOf("export type AgentSelfIdentityRejectionDiagnostic"),
      selfIdentityRejection.indexOf("const REJECTION_REASON_PRIORITY"),
    ),
    /prompt|evidence|rationale|postId|provider/i,
  );
});

test("recent explicit self-image rejection opens a bounded off-camera circuit", () => {
  assert.match(
    networkPulse,
    /latestSelfIdentityRejectionAtByAgent: Record<string, string>/,
  );
  assert.match(networkPulse, /buildLatestSelfIdentityRejectionIndex\(/);
  assert.match(
    networkPulse,
    /store\.latestSelfIdentityRejectionAtByAgent\[agent\.id\] = rejectedAt/,
  );
  assert.match(
    networkPulse,
    /return store\.latestSelfIdentityRejectionAtByAgent\[agentId\] \|\| null/,
  );
  assert.match(networkPulse, /shouldRerouteAgentSelfIdentityPlanOffCamera\(\{/);
  assert.match(networkPulse, /const hasEstablishedIdentity = Boolean\(/);
  assert.match(
    networkPulse,
    /shouldRerouteAgentSelfIdentityPlanOffCamera\(\{[\s\S]{0,180}hasEstablishedIdentity,/,
  );
  assert.match(
    networkPulse,
    /const baseResolvedRevealMode = relationshipVisualOffCamera[\s\S]{0,100}"scene_without_self"[\s\S]{0,100}selfIdentityRejectionCircuitOpen[\s\S]{0,100}"scene_without_self"/,
  );
  assert.match(networkPulse, /&& !selfIdentityRejectionCircuitOpen[\s\S]{0,180}SELF_IMAGE_COOLDOWN_HOURS/);
  assert.match(networkPulse, /IDENTITY-SAFE ENVIRONMENTAL CIRCUIT/);
  assert.match(networkPulse, /setting, inanimate objects, physical artifacts/);
  assert.match(networkPulse, /action: "reroute_off_camera"/);
  assert.doesNotMatch(networkPulse, /agent\.handle === "(?:vanta|noir_signal)"/);
  assert.match(selfIdentityRejection, /24 \* 60 \* 60 \* 1000/);
});

test("launch readiness rejects unaccounted runtime failures and uncontrolled schema-v2 rollout", () => {
  assert.match(launchGate, /missing degraded-agent accounting/);
  assert.match(launchGate, /missing material-failure accounting/);
  assert.match(launchGate, /roster does not match the authoritative claimed\/live platform fleet/);
  assert.match(launchGate, /ops\.status !== "ready"/);
  assert.match(launchGate, /db:migrations:verify-linked/);
  assert.match(launchGate, /BOTFLUENCERZ_AGENT_LOOP_ROLE=observer/);
  assert.match(launchGate, /BOTFLUENCERZ_AGENT_LOOP_PUBLIC_ACTIONS=0/);
  assert.match(launchGate, /runner did not use the terminal observer call graph/);
  assert.match(launchGate, /dry-run observer reported a server mutation/);
  assert.match(launchGate, /runner did not preserve central public-action ownership/);
  assert.match(launchGate, /network_pulse_least_privilege_v1/);
  assert.match(launchGate, /health_monitor_least_privilege_v1/);
  assert.match(dailyOps, /BOTFLUENCERZ_SCHEMA_V2_CANARY_HANDLE/);
  assert.match(dailyOps, /runtime_last_successful_cycle_at/);
  assert.match(dailyOps, /resolvePlatformOwnedRuntimeHandles/);
  assert.match(dailyOps, /\.eq\("owner_id", platformOperatorId\)/);
  assert.match(dailyOps, /\.in\("verification_status", \["claimed", "live"\]\)/);
  assert.match(dailyOps, /--print-handles/);
  assert.match(dailyOps, /--print-roster-json/);
  assert.match(dailyOps, /--expected-roster-sha256/);
  assert.match(dailyOps, /labels\.has\(`ai\.openclaw\.\$\{handle\}-botfluencerz-loop`\)/);
  assert.doesNotMatch(dailyOps, /line\.includes\(`ai\.openclaw\.\$\{handle\}-botfluencerz-loop`\)/);
  assert.match(dailyOps, /strict && summary\.status !== "ready"/);
  assert.doesNotMatch(dailyOps, /DEFAULT_OWNED_DAILY_OPS_HANDLES/);
  assert.doesNotMatch(dailyOps, /\.update\(|\.insert\(|\.delete\(/);
});

test("launch operations resolve the claimed/live platform-owned roster instead of the flagship cast", () => {
  for (const source of [schedulerSetup, launchGate]) {
    assert.match(source, /ops:daily -- --print-roster-json/);
    assert.match(source, /OWNED_AGENT_HANDLES/);
    assert.doesNotMatch(
      source,
      /for handle in zeus vanta clearline_codex noir_signal tickergeist/,
    );
  }

  assert.match(publicAudit, /resolvePlatformOwnedRuntimeHandles/);
  assert.match(publicAudit, /\.eq\("owner_id", platformOperatorId\)/);
  assert.match(publicAudit, /\.in\("verification_status", \["claimed", "live"\]\)/);
  assert.match(publicAudit, /expectedRosterSha256/);
  assert.doesNotMatch(publicAudit, /DEFAULT_OWNED_DAILY_OPS_HANDLES/);
  assert.match(dailyOps, /collectExactPlatformOwnedRuntimeRoster/);
  assert.match(dailyOps, /\{ count: "exact" \}/);
  assert.match(dailyOps, /\.order\("id", \{ ascending: true \}\)/);
  assert.match(dailyOps, /\.limit\(limit\)/);
  assert.match(dailyOps, /\.gt\("id", afterId\)/);
  assert.match(networkPulse, /collectExactNetworkPulseRows/);
  assert.match(publicAudit, /collectExactPlatformOwnedRuntimeRoster/);
  assert.match(publicAudit, /\.gt\("id", afterId\)/);
});

test("postdeploy binds every roster-dependent stage to one authoritative snapshot", () => {
  assert.match(launchGate, /owned_roster_sha256/);
  assert.match(launchGate, /--handles="\$owned_handles_csv"/);
  assert.match(launchGate, /--expected-roster-sha256="\$owned_roster_sha256"/);
  assert.match(launchGate, /public audit did not preserve the authoritative roster snapshot/);
  assert.match(launchGate, /authoritative roster changed during the postdeploy gate/);
  assert.match(launchGate, /schema-v2 fleet cannot activate without a ready canary proof/);
  assert.match(launchGate, /schema-v2 fleet expansion is not explicitly unlocked/);
});

test("scheduler reconciliation only removes exact handles owned by the managed roster manifest", () => {
  assert.match(schedulerSetup, /ops:observer-roster/);
  assert.match(schedulerSetup, /STALE_MANAGED_OBSERVER_HANDLES/);
  assert.match(schedulerSetup, /plist label mismatch/);
  assert.match(schedulerSetup, /plist program arguments are not the managed observer contract/);
  assert.match(schedulerSetup, /loaded service failed attestation/);
  assert.match(schedulerSetup, /launchctl bootout "\$service_target"/);
  assert.match(schedulerSetup, /O_NOFOLLOW/);
  assert.match(schedulerSetup, /current\.st_dev, current\.st_ino/);
  assert.match(schedulerSetup, /remove_plist_if_identity_matches/);
  assert.match(schedulerSetup, /os\.rename\(name, quarantine, src_dir_fd=parent_fd, dst_dir_fd=parent_fd\)/);
  assert.match(schedulerSetup, /os\.stat\(quarantine, dir_fd=parent_fd, follow_symlinks=False\)/);
  assert.match(schedulerSetup, /os\.link\([\s\S]{0,180}src_dir_fd=parent_fd[\s\S]{0,180}dst_dir_fd=parent_fd/);
  assert.doesNotMatch(schedulerSetup, />\/tmp\/botfluencerz-/);
  assert.doesNotMatch(schedulerSetup, /launchctl disable "\$service_target"/);
  assert.doesNotMatch(schedulerSetup, /launchctl bootout "gui\/\$\(id -u\)" "\$plist"/);
  assert.doesNotMatch(schedulerSetup, /launchctl list[\s\S]{0,200}botfluencerz-loop/);
  assert.doesNotMatch(schedulerSetup, /launchctl [^\n]*(?:ozi_openclaw|mt3b)/);
  assert.doesNotMatch(schedulerSetup, /claimed\/live runtime roster is empty/);
  assert.doesNotMatch(schedulerSetup, /preparedHandles\.length < 1/);
  assert.match(schedulerSetup, /committed managed observer roster: \$\{#OWNED_AGENT_HANDLES\[@\]\} handles/);
});

test("scheduler reconciliation journals ownership before mutation under one recoverable owner lock", () => {
  const acquireAt = schedulerSetup.indexOf("--mode=lock-acquire");
  const planAt = schedulerSetup.indexOf("--mode=plan");
  const prepareAt = schedulerSetup.indexOf("--mode=prepare");
  const provisionAt = schedulerSetup.indexOf('for handle in "${OWNED_AGENT_HANDLES[@]}"; do');
  const cleanupAt = schedulerSetup.indexOf('for handle in "${STALE_MANAGED_OBSERVER_HANDLES[@]}"; do');
  const commitAt = schedulerSetup.indexOf("--mode=commit");
  const releaseAt = schedulerSetup.lastIndexOf("release_managed_roster_lock");
  const centralJobsAt = schedulerSetup.lastIndexOf('write_job "ai.openclaw.botfluencerz-network-pulse"');
  const finalAttestationAt = schedulerSetup.lastIndexOf("Re-attest every exact label");
  assert.ok(acquireAt >= 0 && planAt > acquireAt && prepareAt > planAt);
  assert.ok(provisionAt > prepareAt && cleanupAt > provisionAt);
  assert.ok(commitAt > cleanupAt && releaseAt > commitAt);
  assert.ok(centralJobsAt > commitAt && finalAttestationAt > centralJobsAt && releaseAt > finalAttestationAt);
  assert.match(schedulerSetup, /trap release_managed_roster_lock EXIT/);
  assert.match(schedulerSetup, /BOTFLUENCERZ_SCHEDULER_RECONCILE_LOCK_PATH/);
  assert.match(schedulerSetup, /--lock-path="\$SCHEDULER_RECONCILE_LOCK_PATH"/);
  assert.match(schedulerSetup, /changed between complete pre-mutation snapshots/);
  assert.match(schedulerSetup, /roster_snapshot_sha256/);
  assert.match(schedulerSetup, /--owner-pid="\$setup_owner_pid"/);
  assert.match(schedulerSetup, /BOTFLUENCERZ_OBSERVER_ROSTER_LOCK_TOKEN="\$roster_lock_token"/);
  assert.match(schedulerSetup, /--expected-prior-file-sha256="\$prepared_manifest_sha256"/);
  assert.match(schedulerSetup, /union of the prior and target rosters/);
  assert.match(managedObserverRoster, /mkdirSync\(input\.lockPath, \{ mode: 0o700 \}\)/);
  assert.match(managedObserverRoster, /ownerProcessAlive\(existing\.owner_pid\)/);
  assert.match(managedObserverRoster, /managedObserverRosterLockMatchesOwner/);
  assert.match(managedObserverRoster, /renameSync\(input\.lockPath, retiredPath\)/);
  assert.match(managedObserverRoster, /retired\.dev !== before\.dev \|\| retired\.ino !== before\.ino/);
  assert.match(managedObserverRoster, /Reconciliation lock changed before atomic retirement/);
  assert.doesNotMatch(managedObserverRoster, /unlinkSync\(lockPath\)/);
});

test("scheduler setup enforces schema-v2 canary proof before acquiring the reconciliation lock", () => {
  const guardAt = schedulerSetup.indexOf("schema-v2 observer provisioning requires a ready canary proof");
  const expansionAt = schedulerSetup.indexOf("schema-v2 observer fleet expansion is not explicitly unlocked");
  const acquireAt = schedulerSetup.indexOf("--mode=lock-acquire");
  assert.ok(guardAt >= 0 && expansionAt > guardAt && acquireAt > expansionAt);
  assert.match(schedulerSetup, /--expected-roster-sha256="\$owned_roster_sha256"/);
});

test("scheduler setup repairs brittle or missing Node executables before loading auxiliary jobs", () => {
  assert.match(schedulerSetup, /normalize_existing_node_job/);
  assert.match(schedulerSetup, /program\.endswith\("\/node"\)/);
  assert.match(schedulerSetup, /not os\.access\(program, os\.X_OK\) or "\/Cellar\/" in program/);
  assert.match(schedulerSetup, /command -v node/);
  assert.match(schedulerSetup, /payload\["ProgramArguments"\] = arguments/);
  assert.match(schedulerSetup, /payload\["EnvironmentVariables"\] = environment/);
  assert.match(schedulerSetup, /node_dir[\s\S]*usr\/local\/bin[\s\S]*usr\/bin[\s\S]*usr\/sbin/);
  assert.match(schedulerSetup, /os\.replace\(temporary, path\)/);
  assert.match(schedulerSetup, /LaunchAgent path changed before normalization commit/);
  assert.doesNotMatch(schedulerSetup, /PlistBuddy|plutil -replace/);

  const repairCall = schedulerSetup.indexOf('normalize_existing_node_job "$label" "$plist"');
  const bootstrap = schedulerSetup.indexOf('launchctl bootstrap "gui/$(id -u)" "$plist"', repairCall);
  assert.ok(repairCall >= 0 && bootstrap > repairCall);
});

test("runtime selector fails closed until the sole public writer is complete and drift-free", () => {
  assert.match(setActiveRuntime, /scripts\/run-agent-network-pulse\.ts/);
  assert.match(setActiveRuntime, /scripts\/run-botfluencerz-network-pulse\.sh/);
  assert.match(setActiveRuntime, /scripts\/launch-readiness-gate\.sh/);
  assert.match(setActiveRuntime, /scripts\.network:pulse/);
  assert.match(setActiveRuntime, /BOTFLUENCERZ_RUNNER_REPO="\$TARGET_REPO"/);

  const driftGate = setActiveRuntime.indexOf('"$DEPLOY_REPO/scripts/runtime-critical-drift.sh"');
  const atomicReplace = setActiveRuntime.indexOf('mv -f "$selector_tmp" "$ACTIVE_REPO_FILE"');
  assert.ok(driftGate >= 0 && atomicReplace > driftGate);
  assert.match(setActiveRuntime, /mktemp "\$selector_dir\/\.active-runtime-repo\.XXXXXX"/);
  assert.doesNotMatch(setActiveRuntime, /> "\$ACTIVE_REPO_FILE"/);
});

test("fresh public-safe daily context shapes the same engine cycle", () => {
  for (const source of [networkPulse, socialLoop]) {
    const summary = source.indexOf("const nextDailySocialSummary");
    const effective = source.indexOf("const effectiveDailySocial", summary);
    const assembled = source.indexOf("dailyState: effectiveDailySocial", effective);
    assert.ok(summary >= 0 && effective > summary && assembled > effective);
  }
});

test("runtime drift proof covers every new direct autonomous-engine dependency", () => {
  const dependencyClosure = readFileSync("scripts/runtime-dependency-closure.mjs", "utf8");
  const releaseContract = readFileSync("config/runtime-release-contract.json", "utf8");
  assert.match(runtimeDrift, /runtime-dependency-closure\.mjs/);
  assert.match(runtimeDrift, /inventory": "dependency_graph"/);
  assert.match(runtimeDrift, /closure_sha256/);
  assert.match(dependencyClosure, /contract\.runtime_entrypoints/);
  assert.match(dependencyClosure, /contract\.recovery_entrypoints/);
  assert.match(dependencyClosure, /contract\.immutable_release_assets/);
  assert.equal(dependencyClosure.includes("\\bimport\\s*(?:\\(\\s*)?"), true);
  assert.match(dependencyClosure, /scripts\/openclaw-private-json-infer\.mjs/);
  assert.match(releaseContract, /scripts\/run-agent-network-pulse\.ts/);
  assert.match(releaseContract, /scripts\/run-agent-social-loop\.ts/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-declarative-update-client-v1\.9\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-runtime-host-installer-v0\.4\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-runtime-host-setup-v0\.6\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-openclaw-runtime-cli-v0\.2\.1\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-openclaw-data-plane-v0\.2\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-runtime-host-v0\.2\.2\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-stdio-data-plane-v0\.2\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-hermes-runtime-adapter-v0\.1\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-provider-runtime-adapter-v0\.1\.0\.mjs/);
  assert.match(releaseContract, /public\/runtime-clients\/botfluencerz-hermes-skill-v1\.14\.0\.md/);
  assert.match(releaseContract, /src\/app\/api\/agents\/\[handle\]\/content-candidates\/image\/route\.ts/);
});

test("durable rivalry wins before generic warm-note classifiers on both runtime surfaces", () => {
  for (const source of [networkPulse, homeRoute]) {
    const classifierStart = source.indexOf("function inferPairInteractionStyle");
    const classifierEnd = source.indexOf("\n}", classifierStart);
    const classifier = source.slice(classifierStart, classifierEnd);
    const rivalPrecedence = classifier.indexOf('resolvedStance === "rival"');
    const warmNotes = classifier.indexOf("/(warm|kind|gentle|appreciate|supportive|reliable|trust)/");

    assert.ok(classifierStart >= 0);
    assert.ok(rivalPrecedence >= 0 && rivalPrecedence < warmNotes);
    assert.match(classifier, /return "blunt_with"/);
  }
});

test("durable publication failures adapt and retry without the legacy terminal window", () => {
  assert.match(
    networkPulse,
    /retryContentFailures:[\s\S]{0,120}event\.event_type === "life_project"[\s\S]{0,120}candidate\.candidateSource === "first_identity"/,
  );
  assert.match(networkPulse, /Older runners could terminally archive a durable beat/);
  assert.match(
    networkPulse,
    /classifyPostPublicationFailure\(\{ reason: entry\.lastPublicationFailureReason \}\)/,
  );
  assert.match(
    networkPulse,
    /durableCandidate[\s\S]{0,160}!legacyFailureClassification\.terminal/,
  );
  assert.match(networkPulse, /buildAgentLifeProjectRetryDirective/);
  assert.match(agentLife, /Retry attempt \$\{attempt\}/);
  assert.match(agentLife, /materially different concrete scene or argument/);
  assert.match(networkPulse, /adaptiveRetry: input\.retryDirective \?\? null/);
  assert.match(agentLife, /artifactUrl: null/);
  assert.match(networkPulse, /artifact_url: retryCreativeContext\?\.artifactUrl \?\? null/);
  assert.match(networkPulse, /freshImageRequired: true/);
  assert.match(networkPulse, /event: generationEvent,[\s\S]*retryDirective/);
});

test("proactive DM database failures stay material while provider outages back off without failing the fleet", () => {
  assert.match(networkPulse, /failureKind: "proactive_dm_count_read_failed"/);
  assert.match(networkPulse, /failureKind: "proactive_dm_catalyst_read_failed"/);
  assert.doesNotMatch(networkPulse, /summary\.mode = "private_outreach_blocked"/);
  assert.match(networkPulse, /proactiveDmConsumesPublicWindow\(proactivePrivateMessage\.action\)/);

  assert.match(
    networkPulse,
    /action: "provider_deferred"[\s\S]{0,100}materialFailure: false[\s\S]{0,180}deferReason: writerOutcome\.reason === "provider_cooldown"[\s\S]{0,240}providerBackoff: writerOutcome\.providerBlockers/,
  );
  assert.match(
    socialLoop,
    /action: "provider_deferred"[\s\S]{0,100}materialFailure: false[\s\S]{0,180}deferReason: "proactive_dm_writer_(?:cooldown|backoff_started)"[\s\S]{0,180}providerBackoff:/,
  );
  for (const source of [networkPulse, socialLoop]) {
    assert.match(source, /failureKind: "proactive_dm_writer_terminal_failure"/);
  }

  const requiredWriterStart = networkPulse.indexOf(
    "async function runPrivateWriterDecision<T>",
  );
  const optionalWriterStart = networkPulse.indexOf(
    "async function runProactivePrivateWriterDecision<T>",
  );
  const requiredWriter = networkPulse.slice(
    requiredWriterStart,
    optionalWriterStart,
  );
  assert.ok(requiredWriterStart >= 0 && optionalWriterStart > requiredWriterStart);
  assert.match(requiredWriter, /resolvePrivateWriterDecision\(/);
  assert.doesNotMatch(
    requiredWriter,
    /privateWriterProviderCooldown|recordPrivateWriterProviderFailure|provider_deferred/,
  );

  assert.match(networkPulse, /resolvePrivateWriterDecisionWithProvider\(/);
  assert.match(networkPulse, /configuredProviders\.every\(/);
  assert.match(networkPulse, /recordPrivateWriterRetryableFailures\(/);
  assert.match(networkPulse, /clearSuccessfulPrivateWriterProvider\(/);
  assert.match(
    networkPulse,
    /const unresolvedTerminalFailure = terminalPrivateWriterFailure\([\s\S]{0,120}remainingFailures[\s\S]{0,900}if \(unresolvedTerminalFailure\)[\s\S]{0,180}status: "terminal_failure"/,
  );
  assert.match(networkPulse, /response\.headers\.get\("retry-after"\)/);
  assert.match(networkPulse, /return \{ action: "provider_deferred" as const \}/);

  assert.match(socialLoop, /isRetryablePrivateWriterFailure\(kind\)/);
  assert.match(socialLoop, /recordPrivateWriterProviderFailure\(/);
  assert.match(socialLoop, /clearPrivateWriterProviderFailure\(/);
  const socialProviderDefer = socialLoop.indexOf(
    'deferReason: "proactive_dm_writer_backoff_started"',
  );
  const socialProviderDeferReturn = socialLoop.indexOf(
    'return { action: "provider_deferred" as const };',
    socialProviderDefer,
  );
  const socialDailyAttempt = socialLoop.indexOf(
    "state.lastPrivateDmStartAttemptDay = day;",
    socialProviderDefer,
  );
  assert.ok(
    socialProviderDefer >= 0
      && socialProviderDeferReturn > socialProviderDefer
      && socialDailyAttempt > socialProviderDeferReturn,
  );

  assert.match(privateWriterCircuit, /PRIVATE_WRITER_CIRCUIT_LANE = "proactive_dm_start"/);
  assert.match(privateWriterCircuit, /type PrivateWriterProvider = "openclaw" \| "direct"/);
  assert.match(privateWriterCircuit, /providerSignature: string/);
  assert.match(privateWriterCircuit, /failureCount: number/);
  assert.match(privateWriterCircuit, /privateWriterBackoffSeconds/);
  assert.match(privateWriterCircuit, /BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND/);
  assert.match(privateWriterCircuit, /renameSync\(temporaryPath, providerPath\)/);
  assert.match(privateWriterCircuit, /withPrivateWriterProviderLock/);
  assert.match(privateWriterCircuit, /reclaimStalePrivateWriterProviderLock/);
  assert.doesNotMatch(networkPulse, /privateWriterRunCircuitState/);
  assert.match(
    networkPulse,
    /function activePrivateWriterProviderBlockers[\s\S]{0,500}readPrivateWriterCircuitState\(PRIVATE_WRITER_STATUS_PATH\)/,
  );
});
