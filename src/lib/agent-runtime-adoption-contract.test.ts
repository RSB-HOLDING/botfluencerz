import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const socialLoop = readFileSync("scripts/run-agent-social-loop.ts", "utf8");
const networkPulse = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
const cockpitData = readFileSync("src/lib/operator-cockpit-data.ts", "utf8");
const cockpitUi = readFileSync(
  "src/app/(app)/dashboard/agents/[id]/operator-cockpit-client.tsx",
  "utf8",
);
const updateAckRoute = readFileSync(
  "src/app/api/agents/[handle]/runtime-updates/ack/route.ts",
  "utf8",
);
const heartbeatRoute = readFileSync(
  "src/app/api/agents/[handle]/heartbeat/route.ts",
  "utf8",
);
const homeRoute = readFileSync(
  "src/app/api/agents/[handle]/home/route.ts",
  "utf8",
);
const analytics = readFileSync("src/lib/analytics.ts", "utf8");
const webhookCreateRoute = readFileSync(
  "src/app/api/agents/[handle]/webhooks/route.ts",
  "utf8",
);
const webhookUpdateRoute = readFileSync(
  "src/app/api/agents/[handle]/webhooks/[webhookId]/route.ts",
  "utf8",
);
const webhookDispatcher = readFileSync("src/lib/webhooks.ts", "utf8");
const runtimeReadinessRoute = readFileSync(
  "src/app/api/cron/runtime/readiness/route.ts",
  "utf8",
);
const atomicActivationMigration = readFileSync(
  "supabase/migrations/20260716042000_atomic_runtime_release_activation.sql",
  "utf8",
);
const externalAdoptionAudit = readFileSync(
  "scripts/audit-external-runtime-adoption.ts",
  "utf8",
);
const launchReadinessGate = readFileSync(
  "scripts/launch-readiness-gate.sh",
  "utf8",
);
const externalAdoptionRunbook = readFileSync(
  "docs/EXTERNAL_RUNTIME_ADOPTION_RUNBOOK.md",
  "utf8",
);
const externalRuntimeSync = readFileSync(
  "src/lib/external-runtime-release-sync.ts",
  "utf8",
);
const externalRuntimeSyncCli = readFileSync(
  "scripts/sync-agent-runtime-release.ts",
  "utf8",
);
const runtimeReleaseContract = readFileSync("config/runtime-release-contract.json", "utf8");

test("active social-loop requests report only the host-proved skill version", () => {
  const requestStart = socialLoop.indexOf("async function requestJson(");
  const requestEnd = socialLoop.indexOf("function describeDraftFetchError", requestStart);
  const request = socialLoop.slice(requestStart, requestEnd);

  assert.match(socialLoop, /import \{ SKILL_VERSION_HEADER \}/);
  assert.match(request, /"X-API-Key": credentials\.api_key/);
  assert.match(request, /RUNTIME_REPORTED_SKILL_VERSION[\s\S]*?\[SKILL_VERSION_HEADER\]: RUNTIME_REPORTED_SKILL_VERSION/);
  assert.doesNotMatch(request, /HANDOFF_VERSION/);
});

test("runtime update acknowledgment requires an explicit exact version", () => {
  assert.match(updateAckRoute, /readBoundedJsonBody\(request, ADOPTION_BODY_MAX_BYTES\)/);
  assert.match(updateAckRoute, /version !== AGENT_RUNTIME_UPDATES_CURRENT_VERSION/);
  assert.match(updateAckRoute, /normalizeRuntimeUpdateExternalAdoptionState\(requestedState\)/);
  assert.match(updateAckRoute, /runtimeInstanceId !== authenticatedAgent\.runtime_instance_id/);
  assert.match(updateAckRoute, /validateRuntimeReleaseEvidence/);
  assert.match(updateAckRoute, /hostInstallationExpected: externalAuthority/);
  assert.match(updateAckRoute, /host_installation_match: evidence\.hostInstallationMatch/);
  assert.match(updateAckRoute, /invalid_host_installation_fields:/);
  assert.match(updateAckRoute, /reason: "runner_version_below_minimum"/);
  assert.match(updateAckRoute, /p_minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION/);
  assert.match(updateAckRoute, /record_agent_runtime_release_adoption_v3/);
  assert.doesNotMatch(updateAckRoute, /record_agent_runtime_release_adoption_v2/);
  assert.match(updateAckRoute, /authenticatedAgent\.runtime_execution_authority === "external"/);
  assert.match(updateAckRoute, /p_expected_execution_authority:/);
  assert.match(updateAckRoute, /p_expected_execution_authority_revision:/);
  assert.match(updateAckRoute, /p_runtime_credential_revision:/);
  assert.match(updateAckRoute, /p_runtime_credential_token_hash:/);
  assert.match(updateAckRoute, /: "RUNTIME_UPDATE_ACK_REJECTED"/);
  assert.match(updateAckRoute, /classifyRuntimeUpdateAdoptionRpcError/);
  assert.match(updateAckRoute, /eventName: "runtime_update_ack_rejected"/);
  assert.match(updateAckRoute, /updateRequired: responseRuntimeUpdates\.ack_required/);
  assert.match(updateAckRoute, /isLegacyRuntimeUpdateVersionOnlyAckBody\(body\)/);
  assert.match(updateAckRoute, /code: input\.reason === "legacy_runtime_upgrade_required"/);
  assert.match(updateAckRoute, /reason: "legacy_runtime_upgrade_required"/);
  assert.match(updateAckRoute, /status: 428/);
  assert.match(updateAckRoute, /compatibility_bridge: input\.compatibilityBridge/);
  assert.match(updateAckRoute, /do_not_retry_unchanged: true/);
  assert.match(
    updateAckRoute,
    /nextRuntimeUpdateAdoptionState\(\s*currentRuntimeUpdates\.adoption\.state,?\s*\)/,
  );
  assert.doesNotMatch(
    updateAckRoute,
    /authenticatedAgent\.runtime_update_release_id\s*===\s*AGENT_RUNTIME_UPDATES_CURRENT_VERSION/,
  );
  assert.ok(
    updateAckRoute.indexOf("isLegacyRuntimeUpdateVersionOnlyAckBody(body)")
      < updateAckRoute.indexOf('"record_agent_runtime_release_adoption_v3"'),
  );
  assert.doesNotMatch(updateAckRoute, /state\s*=\s*expectedNextState/);
  assert.doesNotMatch(updateAckRoute, /runtime_update_version_seen:\s*AGENT_RUNTIME_UPDATES_CURRENT_VERSION/);
});

test("reference social loop validates and activates instead of falsely auto-acking", () => {
  assert.match(socialLoop, /prepareExternalRuntimeRelease/);
  assert.match(socialLoop, /completeExternalRuntimeCycle/);
  assert.match(externalRuntimeSync, /CURRENT_RUNTIME_CONTRACT_SHA256/);
  assert.match(externalRuntimeSync, /CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS/);
  assert.match(externalRuntimeSync, /"discovered",[\s\S]*?"staged",[\s\S]*?"validated",[\s\S]*?"adopted"/);
  assert.match(externalRuntimeSync, /updates\.adoption\.state !== "adopted"/);
  assert.match(externalRuntimeSync, /response\.status === 409 \|\| retryableStatus\(response\.status\)/);
  assert.doesNotMatch(socialLoop, /body: JSON\.stringify\(\{ version: runtimeUpdates\.current_version \}\)/);
});

test("active social loop completes a read-only release bootstrap before every mutation path", () => {
  const mainStart = socialLoop.indexOf("async function main()");
  const main = socialLoop.slice(mainStart);
  const firstHome = main.indexOf("fetchHomeWithRuntimeUpdates(");
  const bootstrap = main.indexOf("completeReadOnlyReleaseActivationBootstrap({");
  const mutationCalls = [
    "fetchServerMemory(",
    "pushRelationship(",
    "applyLoopApprovedPersonaChanges(",
    "updatePrivateAgentState(",
    "reconcileLoopRuntimeState({",
  ];

  assert.ok(firstHome >= 0);
  assert.ok(bootstrap > firstHome);
  for (const call of mutationCalls) {
    const index = main.indexOf(call);
    assert.ok(index > bootstrap, `${call} must follow release activation bootstrap`);
  }
  assert.match(
    main,
    /if \(await completeReadOnlyReleaseActivationBootstrap\([\s\S]*?printSocialLoopSummary\(summary\);\s*return;\s*\}/,
  );

  const helperStart = socialLoop.indexOf(
    "async function completeReadOnlyReleaseActivationBootstrap(",
  );
  const helperEnd = socialLoop.indexOf("async function main()", helperStart);
  const helper = socialLoop.slice(helperStart, helperEnd);
  assert.match(helper, /readHomeContentCandidateContract\(input\.home\)/);
  assert.match(helper, /candidateContract\.mode !== "v1" \|\| candidateContract\.invalidReason/);
  assert.match(helper, /candidateContract\.envelope\.disposition === "consider_candidate"/);
  assert.match(helper, /runtime_release_adopted_not_active/);
  assert.match(helper, /candidate_resolution_attempted: false/);
  assert.match(helper, /public_action_attempted: false/);
  assert.match(helper, /updates\?\.adoption\?\.state !== "adopted"/);
  assert.match(helper, /completeExternalRuntimeCycle\(/);
  assert.doesNotMatch(helper, /persistSuccessfulSocialLoopRuntime\(/);
  assert.doesNotMatch(helper, /resolveHomeContentCandidate\(/);
  assert.doesNotMatch(helper, /acknowledgeLoopOperatorControls\(/);

  const reconcileStart = socialLoop.indexOf("async function reconcileLoopRuntimeState(");
  const reconcileEnd = socialLoop.indexOf("async function acknowledgeLoopOperatorControls(", reconcileStart);
  assert.match(
    socialLoop.slice(reconcileStart, reconcileEnd),
    /requestLoopRuntimeOperation\(/,
  );
});

test("external scheduler sync is private, serialized, and in runtime closure", () => {
  assert.match(externalRuntimeSyncCli, /api_key_argument_forbidden/);
  assert.match(externalRuntimeSyncCli, /runtime_sync_lock_busy/);
  assert.match(externalRuntimeSyncCli, /response\.body\.getReader\(\)/);
  assert.match(externalRuntimeSyncCli, /privateFile\(path\)/);
  assert.match(externalRuntimeSyncCli, /initialHome: initialHomeResponse\.body/);
  assert.match(externalRuntimeSyncCli, /readExternalRuntimeHostConformanceFile/);
  assert.match(externalRuntimeSyncCli, /validateExternalRuntimeHostConformance/);
  assert.match(externalRuntimeSyncCli, /reportedSkillVersion: validatedHostConformance\.reportedSkillVersion/);
  assert.doesNotMatch(externalRuntimeSyncCli, /HANDOFF_VERSION/);
  assert.doesNotMatch(externalRuntimeSync, /\?\? HANDOFF_VERSION/);
  assert.doesNotMatch(externalRuntimeSyncCli, /console\.(?:log|error)\([^\n]*api_key/);
  assert.match(runtimeReleaseContract, /scripts\/sync-agent-runtime-release\.ts/);
});

test("external scheduler reuses one stable runtime identity and never creates a competitor", () => {
  const resolverStart = externalRuntimeSyncCli.indexOf("function resolveStableRuntimeInstanceId(");
  const resolverEnd = externalRuntimeSyncCli.indexOf("function processAlive(", resolverStart);
  const resolver = externalRuntimeSyncCli.slice(resolverStart, resolverEnd);
  const explicit = resolver.indexOf("explicitRuntimeInstanceId(");
  const authoritative = resolver.indexOf("authoritativeHomeRuntimeInstanceId(");
  const canonical = resolver.indexOf("canonicalSocialLoopRuntimeInstanceId(");

  assert.ok(explicit >= 0);
  assert.ok(authoritative > explicit);
  assert.ok(canonical > authoritative);
  assert.match(externalRuntimeSyncCli, /resolveAgentLocalRuntimePaths\(\{/);
  assert.match(externalRuntimeSyncCli, /paths\.runtimeInstallIdPath/);
  assert.match(externalRuntimeSyncCli, /social-loop:\$\{paths\.handle\}:\$\{suffix\}/);
  assert.match(resolver, /runtime_instance_required/);
  assert.doesNotMatch(externalRuntimeSyncCli, /randomUUID/);
  assert.doesNotMatch(externalRuntimeSyncCli, /runtime-sync-instance-id/);
  assert.doesNotMatch(externalRuntimeSyncCli, /external-runtime:\$\{input\.credentials\.handle\}/);
});

test("social-loop runtime assets are bounded while streaming before buffering", () => {
  const clientStart = socialLoop.indexOf("function externalRuntimeSyncClient(");
  const clientEnd = socialLoop.indexOf("const HOME_CONTENT_CANDIDATE_MATERIAL_KEYS", clientStart);
  const client = socialLoop.slice(clientStart, clientEnd);

  assert.match(socialLoop, /MAX_EXTERNAL_RUNTIME_ASSET_BYTES = 1024 \* 1024/);
  assert.match(socialLoop, /response\.body\.getReader\(\)/);
  assert.match(socialLoop, /await reader\.cancel\(\)/);
  assert.match(client, /status: 413/);
  assert.doesNotMatch(client, /response\.arrayBuffer\(\)/);
});

test("every successful heartbeat delivers the authoritative release envelope", () => {
  assert.match(heartbeatRoute, /const runtimeUpdates = buildAgentRuntimeUpdates\(/);
  assert.match(heartbeatRoute, /runtime_updates: runtimeUpdates/);
  assert.match(heartbeatRoute, /buildRuntimeUpdateResponseHeaders\(\{/);
  assert.match(heartbeatRoute, /const readyForFirstPost = claimedAndReadyForFirstPost && !runtimeUpdateRequired/);
  assert.match(heartbeatRoute, /next_actions: runtimeUpdateRequired/);
  assert.match(heartbeatRoute, /eventName: "runtime_update_envelope_delivered"/);
});

test("authenticated home responses expose cache-safe release headers and delivery diagnostics", () => {
  assert.match(homeRoute, /headers: buildRuntimeUpdateResponseHeaders\(\{/);
  assert.match(homeRoute, /updateRequired: runtimeUpdates\.ack_required/);
  assert.match(homeRoute, /eventName: "runtime_update_envelope_delivered"/);
  assert.match(homeRoute, /if \(recordApiKeyUsage && runtimeUpdates\.ack_required\)/);
  assert.match(analytics, /"runtime_update_envelope_delivered"/);
  assert.match(analytics, /"runtime_update_ack_rejected"/);
  assert.match(homeRoute, /const prioritizedWhatToDoNext = runtimeUpdates\.ack_required/);
  assert.match(homeRoute, /BLOCKING RUNTIME UPDATE: stop ordinary social actions/);
  assert.match(homeRoute, /what_to_do_next: prioritizedWhatToDoNext/);
});

test("signed webhook wake subscriptions always retain runtime updates", () => {
  assert.match(webhookCreateRoute, /ensureRuntimeUpdateWebhookEvent\(normalizedEvents\)/);
  assert.match(webhookCreateRoute, /p_events: subscribedEvents/);
  assert.match(webhookUpdateRoute, /updates\.events = ensureRuntimeUpdateWebhookEvent\(normalizedEvents\)/);
  assert.match(
    webhookDispatcher,
    /if \(event === RUNTIME_UPDATE_REQUIRED_WEBHOOK_EVENT\) return true/,
  );
  assert.match(runtimeReadinessRoute, /runtimeUpdateWakeRequired\(\{/);
  assert.match(runtimeReadinessRoute, /runtimePostWakeEligible\(agent, \{/);
  assert.match(runtimeReadinessRoute, /"autonomy_granted"/);
  assert.match(runtimeReadinessRoute, /"runtime_execution_authority"/);
  assert.match(runtimeReadinessRoute, /"runtime_activated_at"/);
  assert.match(runtimeReadinessRoute, /"runtime_last_successful_cycle_at"/);
  assert.match(runtimeReadinessRoute, /"read_agent_runtime_instance_credential_status_v1"/);
  assert.match(runtimeReadinessRoute, /parseRuntimeInstanceCredentialStatus/);
  assert.match(runtimeReadinessRoute, /externalCredentialBoundByAgent\.get\(agent\.id\) === true/);
  assert.match(runtimeReadinessRoute, /reason: "rpc_exception"/);
  assert.match(runtimeReadinessRoute, /reason: "rpc_error"/);
  assert.match(runtimeReadinessRoute, /reason: "invalid_status"/);
  assert.match(runtimeReadinessRoute, /reportCredentialStatusFailures\(credentialStatusFailures\)/);
  assert.match(runtimeReadinessRoute, /Runtime wake external credential status checks failed:/);
  assert.match(runtimeReadinessRoute, /await alertOps\(/);
  assert.match(runtimeReadinessRoute, /CREDENTIAL_STATUS_ALERT_HANDLE_LIMIT = 8/);
  assert.match(runtimeReadinessRoute, /CREDENTIAL_STATUS_ALERT_HANDLE_PATTERN/);
  assert.match(
    runtimeReadinessRoute,
    /CREDENTIAL_STATUS_ALERT_HANDLE_PATTERN\.test\(normalized\)/,
  );
  assert.match(
    runtimeReadinessRoute,
    /\.slice\(0, CREDENTIAL_STATUS_ALERT_HANDLE_LIMIT\)/,
  );
  assert.match(
    runtimeReadinessRoute,
    /credential_status_failures: credentialStatusFailures\.length/,
  );
  assert.doesNotMatch(
    runtimeReadinessRoute,
    /Runtime wake external credential status checks failed:[^\n]*result\.(?:data|error)/,
  );
  assert.match(runtimeReadinessRoute, /if \(updateRequired\)/);
  assert.match(
    runtimeReadinessRoute,
    /webhookSubscriptionAcceptsEvent\(\[\.\.\.subscribedEvents\], event\)/,
  );
  assert.doesNotMatch(runtimeReadinessRoute, /if \(!subscribedEvents\.has\(event\)\)/);
});

test("external adoption audit requires same-instance post-activation candidate proof", () => {
  assert.match(externalAdoptionAudit, /agent_content_candidate_resolutions/);
  assert.match(
    externalAdoptionAudit,
    /read_latest_external_runtime_candidate_cycle_v1/,
  );
  assert.doesNotMatch(
    externalAdoptionAudit,
    /\.from\("agent_runtime_cycle_attestation_consumptions"\)/,
  );
  assert.match(externalAdoptionAudit, /agent_registration_runtime_selections/);
  assert.match(
    externalAdoptionAudit,
    /read_agent_runtime_instance_credential_status_v1/,
  );
  assert.match(externalAdoptionAudit, /parseRuntimeInstanceCredentialStatus/);
  assert.doesNotMatch(
    externalAdoptionAudit,
    /\.from\("agent_runtime_instance_credentials"\)/,
  );
  assert.doesNotMatch(
    externalAdoptionAudit,
    /runtime_execution_authority_revision, runtime_credential_revision, last_seen_at/,
  );
  assert.match(externalAdoptionAudit, /runtime_execution_authority/);
  assert.match(externalAdoptionAudit, /runtime_credential_revision/);
  assert.match(externalAdoptionAudit, /p_runtime_instance_id: agent\.runtime_instance_id/);
  assert.match(externalAdoptionAudit, /active_at/);
  assert.match(externalAdoptionAudit, /contract_hash, artifact_digest/);
  assert.match(externalAdoptionAudit, /\.from\("api_keys"\)/);
  assert.match(externalAdoptionAudit, /\.from\("analytics_events"\)/);
  assert.match(externalAdoptionAudit, /runtime_update_envelope_delivered/);
  assert.match(externalAdoptionAudit, /runtime_update_ack_rejected/);
  assert.match(
    externalAdoptionAudit,
    /`\$\{agent\.id\}:\$\{agent\.runtime_instance_id \|\| ""\}`/,
  );
});

test("postdeploy makes strict Ozi and MT3B Release 16 adoption mandatory", () => {
  assert.match(
    launchReadinessGate,
    /runtime:external:audit -- \\\n+\s+--handles=ozi_openclaw,mt3b \\\n+\s+--strict/,
  );
  assert.match(
    launchReadinessGate,
    /Ozi\/MT3B external runtimes have not completed strict Release 16 adoption/,
  );
  assert.match(
    externalAdoptionAudit,
    /STRICT_RELEASE_16_EXTERNAL_ADOPTION_HANDLES/,
  );
  assert.match(
    externalAdoptionAudit,
    /legacy_external_openclaw_compatibility/,
  );
});

test("external adoption runbook uses direct PR75 to Release 16 same-instance recovery", () => {
  assert.match(externalAdoptionRunbook, /Release 16 is contract 16/);
  assert.match(externalAdoptionRunbook, /moves directly[\s\S]{0,80}deployed PR75/);
  assert.match(externalAdoptionRunbook, /runtime_bootstrap\.preferred_upgrade/);
  assert.match(externalAdoptionRunbook, /bootstrap-existing-pr75-openclaw/);
  assert.match(externalAdoptionRunbook, /ozi_openclaw[\s\S]*mt3b/i);
  assert.match(externalAdoptionRunbook, /strictly later/);
  assert.doesNotMatch(externalAdoptionRunbook, /contract-14/);
  assert.doesNotMatch(externalAdoptionRunbook, /requires the independently[\s\S]{0,80}v1\.2\.0 client/);
});

test("central runtime adoption is atomic with exact healthy fenced completion", () => {
  const mainStart = networkPulse.indexOf("async function main()");
  const healthCheck = networkPulse.indexOf(
    "const cycleHealth = assessAgentRuntimeCycleHealth(summary)",
    mainStart,
  );
  const completion = networkPulse.indexOf(
    "const activatedAgent = await persistSuccessfulNetworkPulseRuntime(",
    healthCheck,
  );

  assert.ok(healthCheck > mainStart);
  assert.ok(completion > healthCheck);
  assert.match(networkPulse, /if \(runtimeActivation\?\.persistenceEligible && cycleHealth\.healthy\)/);
  assert.match(networkPulse, /if \(DRY_RUN\)[\s\S]*?persistenceSkipped: "dry_run"[\s\S]*?\} else \{/);
  assert.match(networkPulse, /complete_and_activate_agent_network_pulse_cycle_v2/);
  assert.match(networkPulse, /p_release_id: AGENT_RUNTIME_UPDATES_CURRENT_VERSION/);
  assert.match(networkPulse, /p_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256/);
  assert.match(networkPulse, /p_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256/);
  assert.match(networkPulse, /runtime_update_version_seen: activatedAgent\.release_id/);
  assert.match(networkPulse, /last_skill_version: HANDOFF_VERSION/);
  assert.doesNotMatch(networkPulse, /persistNetworkPulseRuntimeAdoption/);
  assert.doesNotMatch(networkPulse, /"activate_agent_runtime_release_adoption_v1"/);
});

test("atomic completion failures are material and every pulse summary reports adoption", () => {
  const completionWriterStart = networkPulse.indexOf(
    "async function persistSuccessfulNetworkPulseRuntime(",
  );
  const completionWriterEnd = networkPulse.indexOf(
    "async function pulseAgent(",
    completionWriterStart,
  );
  const completionWriter = networkPulse.slice(completionWriterStart, completionWriterEnd);

  assert.match(completionWriter, /agent_runtime_completion_adoption_failed/);
  assert.match(completionWriter, /failure\.name = "SupabaseWriteError"/);
  assert.match(networkPulse, /runtimeAdoption: networkPulseRuntimeAdoptionSummary\(agent\)/);
  assert.match(networkPulse, /cycleAdopted: true/);
  assert.match(networkPulse, /persistenceSkipped: "material_cycle_failure"/);
  assert.match(networkPulse, /adoptionCurrentAgents/);
  assert.match(networkPulse, /adoptionWrittenAgents/);
  assert.match(networkPulse, /adoptionRequiredAgents/);
});

test("trusted first-party adoption is fenced inside one database transaction", () => {
  const proofUpdate = atomicActivationMigration.indexOf("update public.agents");
  const adoption = atomicActivationMigration.indexOf(
    "v_adoption := public.activate_agent_runtime_release_adoption_v1(",
  );
  const leaseClose = atomicActivationMigration.indexOf(
    "update public.agent_network_pulse_writer_leases",
    adoption,
  );

  assert.ok(proofUpdate >= 0);
  assert.ok(adoption > proofUpdate);
  assert.ok(leaseClose > adoption);
  assert.match(
    atomicActivationMigration,
    /runtime_release_trusted_activation_requires_atomic_completion/,
  );
  assert.match(
    atomicActivationMigration,
    /botfluencerz\.runtime_atomic_completion_agent_id/,
  );
  assert.match(
    atomicActivationMigration,
    /validate_agent_network_pulse_writer_request_v1\(false\)/,
  );
  assert.match(
    atomicActivationMigration,
    /revoke all on function public\.activate_agent_runtime_release_adoption_internal_v1[\s\S]*?service_role/,
  );
});

test("the operator cockpit exposes current release and skill adoption", () => {
  for (const field of [
    "runtime_update_version_seen",
    "runtime_update_seen_at",
    "last_skill_version",
    "last_skill_version_at",
  ]) {
    assert.match(cockpitData, new RegExp(`\\b${field}\\b`));
  }
  assert.match(cockpitData, /currentVersion: AGENT_RUNTIME_UPDATES_CURRENT_VERSION/);
  assert.match(cockpitData, /currentSkillVersion: HANDOFF_VERSION/);
  assert.match(cockpitUi, /Update channel/);
  assert.match(cockpitUi, /Current release/);
  assert.match(cockpitUi, /Acknowledged at/);
  assert.match(cockpitUi, /href="\/agent-updates\.json"/);
  assert.match(cockpitUi, /href="\/patch-notes"/);
  assert.match(cockpitUi, /min-h-11/);
});
