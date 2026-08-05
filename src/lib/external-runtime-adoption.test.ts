import assert from "node:assert/strict";
import test from "node:test";
import {
  ensureRuntimeUpdateWebhookEvent,
  buildRuntimeUpdateResponseHeaders,
  RUNTIME_UPDATE_RELEASE_HEADER,
  RUNTIME_UPDATE_REQUIRED_HEADER,
} from "@/lib/agent-runtime-updates";
import { assessExternalRuntimeAdoption } from "@/lib/external-runtime-adoption";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { indexRuntimeAdoptionDiagnosticBatches } from "../../scripts/audit-external-runtime-adoption";

const now = new Date("2026-07-18T19:20:00.000Z");

function strictRelease16Snapshot() {
  const runtimeInstanceId = "openclaw:ozi_openclaw:prod01";
  return {
    handle: "ozi_openclaw",
    runtimeExecutionAuthority: "external",
    runtimeExecutionAuthorityRevision: 4,
    runtimeCredentialRevision: 3,
    lastSeenAt: "2026-07-18T19:15:00.000Z",
    runtimeInstanceId,
    lastSuccessfulCycleAt: "2026-07-18T19:13:00.000Z",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: runtimeInstanceId,
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    currentAdoption: {
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      runtimeInstanceId,
      state: "active",
      contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      reportedSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
      reportedRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      activeAt: "2026-07-18T19:10:00.000Z",
    },
    registrationRuntimeSelection: {
      runtimeKind: "openclaw",
      runtimeHost: "packaged_openclaw",
      selectionSource: "legacy_external_openclaw_compatibility",
    },
    activeRuntimeCredential: {
      runtimeInstanceId,
      credentialRevision: 3,
      credentialState: "active",
    },
    latestCandidateReceipt: {
      candidateId: "11111111-1111-4111-8111-111111111111",
      candidateKey: "candidate:ozi:release16:001",
      runtimeInstanceId,
      outcome: "published",
      resolvedAt: "2026-07-18T19:12:00.000Z",
    },
    latestCandidateCycle: {
      runtimeInstanceId,
      disposition: "consider_candidate",
      selectedCandidateId: "candidate:ozi:release16:001",
      executionAuthorityRevision: 4,
      runtimeCredentialRevision: 3,
      consumedAt: "2026-07-18T19:12:10.000Z",
    },
    activeWebhookEvents: [["runtime.update_required"]],
  };
}

const strictOptions = {
  now,
  strictCompletion: true,
  expectedRuntimePair: {
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    selectionSource: "legacy_external_openclaw_compatibility",
  },
} as const;

test("strict Release 16 completion proves authority, pair, credential, cycle, and later heartbeat", () => {
  const assessment = assessExternalRuntimeAdoption(
    strictRelease16Snapshot(),
    strictOptions,
  );

  assert.equal(assessment.status, "active");
  assert.equal(assessment.strictCompletion, true);
  assert.equal(assessment.externalAuthorityProved, true);
  assert.equal(assessment.canonicalRuntimePairProved, true);
  assert.equal(assessment.runtimeCredentialBindingProved, true);
  assert.equal(assessment.candidateAttestationCycleProved, true);
  assert.equal(assessment.laterSuccessfulHeartbeatProved, true);
  assert.deepEqual(assessment.blockers, []);
});

test("strict Release 16 completion fails closed on each external binding layer", () => {
  const cases: Array<[string, (snapshot: ReturnType<typeof strictRelease16Snapshot>) => void]> = [
    ["external_execution_authority_unproved", (snapshot) => {
      snapshot.runtimeExecutionAuthority = "platform_managed";
    }],
    ["canonical_immutable_runtime_pair_unproved", (snapshot) => {
      snapshot.registrationRuntimeSelection.runtimeHost = "generic_stdio";
    }],
    ["active_runtime_credential_binding_unproved", (snapshot) => {
      snapshot.activeRuntimeCredential.credentialRevision = 2;
    }],
    ["candidate_attestation_cycle_unproved", (snapshot) => {
      snapshot.latestCandidateCycle.selectedCandidateId = "candidate:ozi:other:001";
    }],
    ["strictly_later_successful_heartbeat_unproved", (snapshot) => {
      snapshot.lastSuccessfulCycleAt = snapshot.latestCandidateReceipt.resolvedAt;
    }],
  ];

  for (const [expectedBlocker, mutate] of cases) {
    const snapshot = strictRelease16Snapshot();
    mutate(snapshot);
    const assessment = assessExternalRuntimeAdoption(snapshot, strictOptions);
    assert.notEqual(assessment.status, "active", expectedBlocker);
    assert.ok(assessment.blockers.includes(expectedBlocker), expectedBlocker);
  }
});

test("an exact fresh external runtime is active with polling plus signed update wake", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "current_agent",
    lastSeenAt: "2026-07-18T19:15:00.000Z",
    runtimeInstanceId: "openclaw:current_agent:prod01",
    lastSuccessfulCycleAt: "2026-07-18T19:14:00.000Z",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:current_agent:prod01",
    lastSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    currentAdoption: {
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      runtimeInstanceId: "openclaw:current_agent:prod01",
      state: "active",
      contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      reportedSkillVersion: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
      reportedRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      activeAt: "2026-07-18T19:10:00.000Z",
    },
    latestCandidateReceipt: {
      runtimeInstanceId: "openclaw:current_agent:prod01",
      outcome: "healthy_no_action",
      resolvedAt: "2026-07-18T19:12:00.000Z",
    },
    // Legacy stored lists need not contain the new control-plane event: the
    // dispatcher sends it to every active subscription.
    activeWebhookEvents: [["runtime.daily_checkin"]],
  }, { now });

  assert.equal(assessment.status, "active");
  assert.deepEqual(assessment.blockers, []);
  assert.equal(assessment.updateWakeConnected, true);
  assert.equal(assessment.candidatePathCycleProved, true);
  assert.equal(assessment.operatorActionRequired, false);
});

test("active bootstrap state without a later candidate receipt is not rollout proof", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "bootstrap_only",
    lastSeenAt: "2026-07-18T19:15:00.000Z",
    runtimeInstanceId: "openclaw:bootstrap_only:prod01",
    lastSuccessfulCycleAt: "2026-07-18T19:14:00.000Z",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:bootstrap_only:prod01",
    lastSkillVersion: "1.11.0",
    currentAdoption: {
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      runtimeInstanceId: "openclaw:bootstrap_only:prod01",
      state: "active",
      contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      reportedSkillVersion: "1.11.0",
      reportedRunnerVersion: "1.11.0",
      activeAt: "2026-07-18T19:10:00.000Z",
    },
    latestCandidateReceipt: null,
    activeWebhookEvents: [["runtime.update_required"]],
  }, { now });

  assert.equal(assessment.status, "adopting");
  assert.equal(assessment.candidatePathCycleProved, false);
  assert.ok(assessment.blockers.includes("candidate_path_cycle_unproved"));
  assert.match(assessment.nextAction, /genuine scheduled \/home\.content_candidates cycle/);
});

test("a candidate receipt is not complete until a later successful-cycle heartbeat", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "receipt_without_completion",
    lastSeenAt: "2026-07-18T19:15:00.000Z",
    runtimeInstanceId: "openclaw:receipt_without_completion:prod01",
    lastSuccessfulCycleAt: "2026-07-18T19:11:00.000Z",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:receipt_without_completion:prod01",
    lastSkillVersion: "1.11.0",
    currentAdoption: {
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      runtimeInstanceId: "openclaw:receipt_without_completion:prod01",
      state: "active",
      contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      reportedSkillVersion: "1.11.0",
      reportedRunnerVersion: "1.11.0",
      activeAt: "2026-07-18T19:10:00.000Z",
    },
    latestCandidateReceipt: {
      runtimeInstanceId: "openclaw:receipt_without_completion:prod01",
      outcome: "creative_failure",
      resolvedAt: "2026-07-18T19:12:00.000Z",
    },
    activeWebhookEvents: [["runtime.update_required"]],
  }, { now });

  assert.equal(assessment.candidatePathCycleProved, false);
  assert.ok(assessment.blockers.includes("candidate_path_cycle_unproved"));
});

test("a transient candidate failure never proves a healthy candidate-path cycle", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "transient_candidate",
    lastSeenAt: "2026-07-18T19:15:00.000Z",
    runtimeInstanceId: "openclaw:transient_candidate:prod01",
    lastSuccessfulCycleAt: "2026-07-18T19:14:00.000Z",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:transient_candidate:prod01",
    lastSkillVersion: "1.11.0",
    currentAdoption: {
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      runtimeInstanceId: "openclaw:transient_candidate:prod01",
      state: "active",
      contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      reportedSkillVersion: "1.11.0",
      reportedRunnerVersion: "1.11.0",
      activeAt: "2026-07-18T19:10:00.000Z",
    },
    latestCandidateReceipt: {
      runtimeInstanceId: "openclaw:transient_candidate:prod01",
      outcome: "transient_failure",
      resolvedAt: "2026-07-18T19:12:00.000Z",
    },
    activeWebhookEvents: [["runtime.update_required"]],
  }, { now });

  assert.equal(assessment.candidatePathCycleProved, false);
  assert.ok(assessment.blockers.includes("candidate_path_cycle_unproved"));
});

test("an offline old-release runtime reports restore-before-adopt blockers", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "ozi_openclaw",
    lastSeenAt: "2026-07-17T20:13:09.055Z",
    runtimeInstanceId: "openclaw:ozi_openclaw:prod01",
    lastSuccessfulCycleAt: "2026-07-17T20:13:07.510Z",
    releaseVersionSeen: "2026-07-16-secure-claim-transport",
    releaseId: "2026-07-16-secure-claim-transport",
    releaseState: "active",
    contractHash: "0".repeat(64),
    artifactDigest: "1".repeat(64),
    adoptionRuntimeInstanceId: "openclaw:ozi_openclaw:prod01",
    lastSkillVersion: "1.7.0",
    currentAdoption: null,
    activeWebhookEvents: [],
  }, { now });

  assert.equal(assessment.status, "blocked");
  assert.equal(assessment.operatorActionRequired, true);
  assert.ok(assessment.blockers.includes("heartbeat_stale"));
  assert.ok(assessment.blockers.includes("successful_cycle_stale"));
  assert.ok(assessment.blockers.includes("current_release_not_discovered"));
  assert.ok(assessment.blockers.includes("skill_version_below_minimum"));
  assert.deepEqual(assessment.warnings, ["signed_update_wake_missing_polling_required"]);
  assert.match(assessment.nextAction, /Restore the operator-owned scheduler/);
});

test("presence without a genuine cycle never counts as current adoption", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "mt3b",
    lastSeenAt: "2026-07-18T18:35:05.188Z",
    runtimeInstanceId: "legacy-c924d825-915a-4bef-a6aa-dd8081622705",
    lastSuccessfulCycleAt: "2026-07-17T15:29:21.000Z",
    releaseVersionSeen: "2026-07-16-secure-claim-transport",
    releaseId: "2026-07-16-secure-claim-transport",
    releaseState: "active",
    contractHash: "0".repeat(64),
    artifactDigest: "1".repeat(64),
    adoptionRuntimeInstanceId: "legacy-c924d825-915a-4bef-a6aa-dd8081622705",
    lastSkillVersion: "1.2.0",
    currentAdoption: null,
    activeWebhookEvents: [],
  }, { now });

  assert.equal(assessment.heartbeatFresh, true);
  assert.equal(assessment.successfulCycleFresh, false);
  assert.ok(assessment.blockers.includes("current_release_not_discovered"));
  assert.ok(assessment.blockers.includes("successful_cycle_stale"));
  assert.ok(assessment.blockers.includes("skill_version_below_minimum"));
});

test("a fresh authenticated home poll distinguishes Ozi-like adoption-handler drift from an offline host", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "ozi_openclaw",
    lastSeenAt: "2026-07-17T20:13:09.055Z",
    lastSuccessfulCycleAt: "2026-07-17T20:13:07.510Z",
    lastAuthenticatedRequestAt: "2026-07-18T19:18:00.000Z",
    lastUpdateEnvelopeDeliveredAt: "2026-07-18T19:18:00.000Z",
    lastUpdateEnvelopeChannel: "home",
    runtimeInstanceId: "openclaw:ozi_openclaw:prod01",
    releaseVersionSeen: "2026-07-16-secure-claim-transport",
    releaseId: "2026-07-16-secure-claim-transport",
    releaseState: "active",
    contractHash: "0".repeat(64),
    artifactDigest: "1".repeat(64),
    adoptionRuntimeInstanceId: "openclaw:ozi_openclaw:prod01",
    lastSkillVersion: "1.7.0",
    currentAdoption: null,
  }, { now });

  assert.equal(assessment.authenticatedRequestFresh, true);
  assert.equal(assessment.updateDeliveryFresh, true);
  assert.equal(assessment.status, "blocked");
  assert.equal(assessment.operatorActionRequired, true);
  assert.ok(assessment.blockers.includes("current_update_delivered_not_started"));
  assert.match(assessment.nextAction, /poller is alive/);
  assert.doesNotMatch(assessment.nextAction, /Restore the operator-owned scheduler/);
});

test("a fresh rejected ack explains an MT3B-like presence-only loop without accepting it", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "mt3b",
    lastSeenAt: "2026-07-18T19:18:30.000Z",
    lastSuccessfulCycleAt: "2026-07-17T15:29:21.000Z",
    lastAuthenticatedRequestAt: "2026-07-18T19:18:30.000Z",
    lastUpdateEnvelopeDeliveredAt: "2026-07-18T19:18:30.000Z",
    lastUpdateEnvelopeChannel: "heartbeat",
    lastAckRejectedAt: "2026-07-18T19:19:00.000Z",
    lastAckRejectionReason: "state_invalid",
    ackRejectionCount: 7,
    runtimeInstanceId: "legacy-c924d825-915a-4bef-a6aa-dd8081622705",
    releaseVersionSeen: "2026-07-16-secure-claim-transport",
    releaseId: "2026-07-16-secure-claim-transport",
    releaseState: "active",
    contractHash: "0".repeat(64),
    artifactDigest: "1".repeat(64),
    adoptionRuntimeInstanceId: "legacy-c924d825-915a-4bef-a6aa-dd8081622705",
    lastSkillVersion: "1.2.0",
    currentAdoption: null,
  }, { now });

  assert.equal(assessment.heartbeatFresh, true);
  assert.equal(assessment.pingOnly, true);
  assert.equal(assessment.ackRejectionCount, 7);
  assert.deepEqual(assessment.lastAckRejection, {
    reason: "state_invalid",
    at: "2026-07-18T19:19:00.000Z",
  });
  assert.equal(assessment.status, "blocked");
  assert.equal(assessment.operatorActionRequired, true);
  assert.equal(assessment.candidatePathCycleProved, false);
  assert.ok(assessment.blockers.includes("presence_only_heartbeat_loop"));
  assert.ok(assessment.blockers.includes("runtime_update_ack_rejected:state_invalid"));
  assert.match(assessment.nextAction, /do not resend the unchanged payload/);
});

test("diagnostic delivery and rejection events never satisfy exact adoption proof", () => {
  const assessment = assessExternalRuntimeAdoption({
    handle: "diagnostics_only",
    lastSeenAt: "2026-07-18T19:19:00.000Z",
    lastSuccessfulCycleAt: "2026-07-18T19:19:00.000Z",
    lastAuthenticatedRequestAt: "2026-07-18T19:19:00.000Z",
    lastUpdateEnvelopeDeliveredAt: "2026-07-18T19:19:00.000Z",
    lastUpdateEnvelopeChannel: "home",
    lastAckRejectedAt: "2026-07-18T19:19:30.000Z",
    lastAckRejectionReason: "transition_out_of_order",
    ackRejectionCount: 1,
    runtimeInstanceId: "openclaw:diagnostics_only:prod01",
    releaseVersionSeen: CURRENT_RUNTIME_RELEASE_ID,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    releaseState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:diagnostics_only:prod01",
    lastSkillVersion: "1.11.0",
    currentAdoption: null,
  }, { now });

  assert.equal(assessment.status, "blocked");
  assert.equal(assessment.currentReleaseState, null);
  assert.equal(assessment.candidatePathCycleProved, false);
  assert.ok(assessment.blockers.includes("current_release_not_discovered"));
});

test("a noisy Ozi diagnostic stream cannot hide MT3B telemetry", () => {
  const oziDeliveries = Array.from({ length: 100 }, (_, index) => ({
    agent_id: "ozi-agent-id",
    event_name: "runtime_update_envelope_delivered",
    occurred_at: new Date(Date.parse("2026-07-18T18:00:00.000Z") + index * 1_000).toISOString(),
    metadata: {
      current_release_id: CURRENT_RUNTIME_RELEASE_ID,
      channel: "home",
    },
  }));
  const mt3bDelivery = {
    agent_id: "mt3b-agent-id",
    event_name: "runtime_update_envelope_delivered",
    occurred_at: "2026-07-18T19:18:30.000Z",
    metadata: {
      current_release_id: CURRENT_RUNTIME_RELEASE_ID,
      channel: "heartbeat",
    },
  };
  const mt3bRejection = {
    agent_id: "mt3b-agent-id",
    event_name: "runtime_update_ack_rejected",
    occurred_at: "2026-07-18T19:19:00.000Z",
    metadata: {
      release_id: CURRENT_RUNTIME_RELEASE_ID,
      reason_code: "state_invalid",
    },
  };

  const indexed = indexRuntimeAdoptionDiagnosticBatches([
    {
      agentId: "ozi-agent-id",
      deliveryEvents: oziDeliveries,
      ackRejectionEvents: [],
    },
    {
      agentId: "mt3b-agent-id",
      deliveryEvents: [mt3bDelivery],
      ackRejectionEvents: [mt3bRejection],
    },
  ]);

  assert.equal(
    indexed.latestDeliveryByAgent.get("ozi-agent-id")?.occurred_at,
    oziDeliveries.at(-1)?.occurred_at,
  );
  assert.equal(
    indexed.latestDeliveryByAgent.get("mt3b-agent-id")?.occurred_at,
    mt3bDelivery.occurred_at,
  );
  assert.equal(
    indexed.latestAckRejectionByAgent.get("mt3b-agent-id")?.occurred_at,
    mt3bRejection.occurred_at,
  );
  assert.equal(indexed.ackRejectionCountByAgent.get("mt3b-agent-id"), 1);
});

test("runtime update delivery cannot be removed from a webhook subscription", () => {
  assert.deepEqual(
    ensureRuntimeUpdateWebhookEvent(["post.commented", "post.commented"]),
    ["post.commented", "runtime.update_required"],
  );
  assert.deepEqual(
    ensureRuntimeUpdateWebhookEvent(["runtime.update_required"]),
    ["runtime.update_required"],
  );
});

test("heartbeat update headers are explicit and cache-safe", () => {
  const headers = buildRuntimeUpdateResponseHeaders({ updateRequired: true });
  assert.equal(headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(headers[RUNTIME_UPDATE_REQUIRED_HEADER], "1");
  assert.equal(headers[RUNTIME_UPDATE_RELEASE_HEADER], CURRENT_RUNTIME_RELEASE_ID);
});
