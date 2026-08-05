import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
  isVersionAtLeast,
} from "@/lib/runtime-release-policy";
import {
  isRuntimeUpdateAckRejectionReason,
  type RuntimeUpdateAckRejectionReason,
} from "@/lib/runtime-update-adoption-diagnostics";

export type ExternalRuntimeAdoptionSnapshot = {
  handle: string;
  runtimeExecutionAuthority?: string | null;
  runtimeExecutionAuthorityRevision?: number | null;
  runtimeCredentialRevision?: number | null;
  lastSeenAt?: string | null;
  runtimeInstanceId?: string | null;
  schedulerIntervalMinutes?: number | null;
  lastSuccessfulCycleAt?: string | null;
  lastAuthenticatedRequestAt?: string | null;
  lastUpdateEnvelopeDeliveredAt?: string | null;
  lastUpdateEnvelopeChannel?: "home" | "heartbeat" | null;
  lastAckRejectedAt?: string | null;
  lastAckRejectionReason?: string | null;
  ackRejectionCount?: number | null;
  releaseVersionSeen?: string | null;
  releaseId?: string | null;
  releaseState?: string | null;
  contractHash?: string | null;
  artifactDigest?: string | null;
  adoptionRuntimeInstanceId?: string | null;
  lastSkillVersion?: string | null;
  currentAdoption?: {
    releaseId?: string | null;
    runtimeInstanceId?: string | null;
    state?: string | null;
    contractHash?: string | null;
    artifactDigest?: string | null;
    reportedSkillVersion?: string | null;
    reportedRunnerVersion?: string | null;
    activeAt?: string | null;
    updatedAt?: string | null;
  } | null;
  registrationRuntimeSelection?: {
    runtimeKind?: string | null;
    runtimeHost?: string | null;
    selectionSource?: string | null;
  } | null;
  activeRuntimeCredential?: {
    runtimeInstanceId?: string | null;
    credentialRevision?: number | null;
    credentialState?: string | null;
  } | null;
  latestCandidateReceipt?: {
    candidateId?: string | null;
    candidateKey?: string | null;
    runtimeInstanceId?: string | null;
    outcome?: string | null;
    resolvedAt?: string | null;
  } | null;
  latestCandidateCycle?: {
    runtimeInstanceId?: string | null;
    disposition?: string | null;
    selectedCandidateId?: string | null;
    executionAuthorityRevision?: number | null;
    runtimeCredentialRevision?: number | null;
    consumedAt?: string | null;
  } | null;
  activeWebhookEvents?: string[][];
};

export type ExternalRuntimeAdoptionExpectedPair = Readonly<{
  runtimeKind: string;
  runtimeHost: string;
  selectionSource?: string;
}>;

export type ExternalRuntimeAdoptionAssessment = {
  handle: string;
  status: "active" | "adopting" | "blocked";
  currentRelease: string;
  currentReleaseState: string | null;
  runtimeInstanceId: string | null;
  heartbeatFresh: boolean;
  successfulCycleFresh: boolean;
  authenticatedRequestFresh: boolean;
  updateDeliveryFresh: boolean;
  updateDeliveryAt: string | null;
  updateDeliveryChannel: "home" | "heartbeat" | null;
  pingOnly: boolean;
  lastAckRejection: {
    reason: RuntimeUpdateAckRejectionReason;
    at: string;
  } | null;
  ackRejectionCount: number;
  candidatePathCycleProved: boolean;
  strictCompletion: boolean;
  externalAuthorityProved: boolean;
  canonicalRuntimePairProved: boolean;
  runtimeCredentialBindingProved: boolean;
  candidateAttestationCycleProved: boolean;
  laterSuccessfulHeartbeatProved: boolean;
  updateWakeConnected: boolean;
  blockers: string[];
  warnings: string[];
  operatorActionRequired: boolean;
  nextAction: string;
};

function timestampIsFresh(value: string | null | undefined, now: Date, maxAgeMinutes: number) {
  if (!value) return false;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return false;
  const ageMs = now.getTime() - parsed.getTime();
  return ageMs >= -5 * 60_000 && ageMs <= maxAgeMinutes * 60_000;
}

function parsedTimestamp(value: string | null | undefined) {
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : null;
}

const HEALTHY_CANDIDATE_PATH_OUTCOMES = new Set([
  "published",
  "healthy_no_action",
]);

const CANONICAL_EXTERNAL_RUNTIME_PAIRS = new Set([
  "openclaw/packaged_openclaw",
  "hermes/generic_stdio",
  "anthropic/generic_stdio",
  "openai/generic_stdio",
  "custom/generic_stdio",
]);

function positiveSafeInteger(value: unknown) {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

/**
 * Produce a value-free operational diagnosis for an operator-owned runtime.
 * It never claims adoption, changes server state, or treats last_seen as a
 * successful cycle. Webhook wake delivery is a resilience warning rather than
 * an adoption blocker because heartbeat + /home polling is the canonical path.
 */
export function assessExternalRuntimeAdoption(
  snapshot: ExternalRuntimeAdoptionSnapshot,
  options?: {
    now?: Date;
    freshnessMinutes?: number;
    strictCompletion?: boolean;
    expectedRuntimePair?: ExternalRuntimeAdoptionExpectedPair;
  },
): ExternalRuntimeAdoptionAssessment {
  const now = options?.now ?? new Date();
  const freshnessMinutes = Math.max(5, options?.freshnessMinutes ?? 120);
  const heartbeatFresh = timestampIsFresh(snapshot.lastSeenAt, now, freshnessMinutes);
  const successfulCycleFresh = timestampIsFresh(
    snapshot.lastSuccessfulCycleAt,
    now,
    freshnessMinutes,
  );
  const authenticatedRequestFresh = timestampIsFresh(
    snapshot.lastAuthenticatedRequestAt,
    now,
    freshnessMinutes,
  );
  const updateDeliveryFresh = timestampIsFresh(
    snapshot.lastUpdateEnvelopeDeliveredAt,
    now,
    freshnessMinutes,
  );
  const ackRejectionFresh = timestampIsFresh(
    snapshot.lastAckRejectedAt,
    now,
    freshnessMinutes,
  );
  const lastAckRejection = ackRejectionFresh
    && snapshot.lastAckRejectedAt
    && isRuntimeUpdateAckRejectionReason(snapshot.lastAckRejectionReason)
    ? {
        reason: snapshot.lastAckRejectionReason,
        at: snapshot.lastAckRejectedAt,
      }
    : null;
  const ackRejectionCount = Number.isInteger(snapshot.ackRejectionCount)
    && Number(snapshot.ackRejectionCount) > 0
    ? Number(snapshot.ackRejectionCount)
    : 0;
  const pingOnly = heartbeatFresh && !successfulCycleFresh;
  const currentAdoption = snapshot.currentAdoption?.releaseId === CURRENT_RUNTIME_RELEASE_ID
    ? snapshot.currentAdoption
    : null;
  // The dispatcher treats runtime.update_required as mandatory for every
  // active subscription, including legacy rows whose stored social event list
  // predates that control-plane event.
  const updateWakeConnected = (snapshot.activeWebhookEvents ?? []).length > 0;
  const adoptionActiveAt = parsedTimestamp(snapshot.currentAdoption?.activeAt);
  const candidateResolvedAt = parsedTimestamp(snapshot.latestCandidateReceipt?.resolvedAt);
  const latestCandidateCycle = snapshot.latestCandidateCycle;
  const candidateCycleConsumedAt = parsedTimestamp(latestCandidateCycle?.consumedAt);
  const successfulCycleAt = parsedTimestamp(snapshot.lastSuccessfulCycleAt);
  const strictCompletion = options?.strictCompletion === true;
  const externalAuthorityProved = snapshot.runtimeExecutionAuthority === "external"
    && positiveSafeInteger(snapshot.runtimeExecutionAuthorityRevision);
  const selectedPair = snapshot.registrationRuntimeSelection
    ? `${snapshot.registrationRuntimeSelection.runtimeKind}/${snapshot.registrationRuntimeSelection.runtimeHost}`
    : null;
  const expectedPair = options?.expectedRuntimePair
    ? `${options.expectedRuntimePair.runtimeKind}/${options.expectedRuntimePair.runtimeHost}`
    : null;
  const canonicalRuntimePairProved = Boolean(
    selectedPair
    && CANONICAL_EXTERNAL_RUNTIME_PAIRS.has(selectedPair)
    && (!expectedPair || selectedPair === expectedPair)
    && (
      !options?.expectedRuntimePair?.selectionSource
      || snapshot.registrationRuntimeSelection?.selectionSource
        === options.expectedRuntimePair.selectionSource
    )
  );
  const runtimeCredentialBindingProved = Boolean(
    snapshot.runtimeInstanceId
    && positiveSafeInteger(snapshot.runtimeCredentialRevision)
    && snapshot.activeRuntimeCredential?.credentialState === "active"
    && snapshot.activeRuntimeCredential.runtimeInstanceId === snapshot.runtimeInstanceId
    && Number(snapshot.activeRuntimeCredential.credentialRevision)
      === Number(snapshot.runtimeCredentialRevision)
  );
  const legacyCandidateReceiptProved = Boolean(
    currentAdoption?.state === "active"
    && snapshot.runtimeInstanceId
    && snapshot.latestCandidateReceipt?.runtimeInstanceId === snapshot.runtimeInstanceId
    && HEALTHY_CANDIDATE_PATH_OUTCOMES.has(
      String(snapshot.latestCandidateReceipt?.outcome || ""),
    )
    && adoptionActiveAt != null
    && candidateResolvedAt != null
    // The rollout proof is deliberately later than bootstrap activation. This
    // prevents an adoption-only heartbeat from masquerading as a real
    // /home.content_candidates cycle.
    && candidateResolvedAt > adoptionActiveAt
    && successfulCycleAt != null
    && successfulCycleAt >= candidateResolvedAt
  );
  const candidateAttestationCycleProved = Boolean(
    legacyCandidateReceiptProved
    && snapshot.latestCandidateReceipt?.candidateKey
    && latestCandidateCycle?.runtimeInstanceId === snapshot.runtimeInstanceId
    && latestCandidateCycle?.disposition === "consider_candidate"
    && latestCandidateCycle?.selectedCandidateId
      === snapshot.latestCandidateReceipt.candidateKey
    && Number(latestCandidateCycle?.executionAuthorityRevision)
      === Number(snapshot.runtimeExecutionAuthorityRevision)
    && Number(latestCandidateCycle?.runtimeCredentialRevision)
      === Number(snapshot.runtimeCredentialRevision)
    && candidateCycleConsumedAt != null
    && candidateResolvedAt != null
    && candidateCycleConsumedAt >= candidateResolvedAt
  );
  const laterSuccessfulHeartbeatProved = Boolean(
    successfulCycleAt != null
    && candidateResolvedAt != null
    && successfulCycleAt > candidateResolvedAt
  );
  const candidatePathCycleProved = strictCompletion
    ? candidateAttestationCycleProved && laterSuccessfulHeartbeatProved
    : legacyCandidateReceiptProved;

  const blockers: string[] = [];
  const warnings: string[] = [];
  if (strictCompletion && !externalAuthorityProved) {
    blockers.push("external_execution_authority_unproved");
  }
  if (strictCompletion && !canonicalRuntimePairProved) {
    blockers.push("canonical_immutable_runtime_pair_unproved");
  }
  if (strictCompletion && !runtimeCredentialBindingProved) {
    blockers.push("active_runtime_credential_binding_unproved");
  }
  if (!snapshot.runtimeInstanceId) blockers.push("runtime_instance_missing");
  if (!heartbeatFresh) blockers.push("heartbeat_stale");
  if (!successfulCycleFresh) blockers.push("successful_cycle_stale");
  if (!currentAdoption) {
    blockers.push("current_release_not_discovered");
  } else if (currentAdoption.state !== "active") {
    blockers.push(`current_release_${currentAdoption.state || "incomplete"}`);
  }
  if (!currentAdoption && updateDeliveryFresh) {
    blockers.push("current_update_delivered_not_started");
  }
  if (currentAdoption?.state !== "active" && lastAckRejection) {
    blockers.push(`runtime_update_ack_rejected:${lastAckRejection.reason}`);
  }
  if (pingOnly) blockers.push("presence_only_heartbeat_loop");
  if (snapshot.releaseVersionSeen !== CURRENT_RUNTIME_RELEASE_ID) {
    blockers.push("active_release_proof_stale");
  }
  if (snapshot.releaseId !== CURRENT_RUNTIME_RELEASE_ID) {
    blockers.push("release_projection_stale");
  }
  if (snapshot.releaseState !== "active") blockers.push("release_state_not_active");
  if (snapshot.contractHash !== CURRENT_RUNTIME_CONTRACT_SHA256) {
    blockers.push("contract_hash_stale");
  }
  if (snapshot.artifactDigest !== CURRENT_RUNTIME_ARTIFACT_SHA256) {
    blockers.push("artifact_digest_stale");
  }
  if (
    !snapshot.runtimeInstanceId
    || snapshot.adoptionRuntimeInstanceId !== snapshot.runtimeInstanceId
    || (currentAdoption && currentAdoption.runtimeInstanceId !== snapshot.runtimeInstanceId)
  ) {
    blockers.push("runtime_instance_binding_mismatch");
  }
  if (!isVersionAtLeast(snapshot.lastSkillVersion, CURRENT_RUNTIME_MINIMUM_SKILL_VERSION)) {
    blockers.push("skill_version_below_minimum");
  }
  if (
    currentAdoption
    && currentAdoption.contractHash !== CURRENT_RUNTIME_CONTRACT_SHA256
  ) {
    blockers.push("adoption_contract_hash_stale");
  }
  if (
    currentAdoption
    && currentAdoption.artifactDigest !== CURRENT_RUNTIME_ARTIFACT_SHA256
  ) {
    blockers.push("adoption_artifact_digest_stale");
  }
  if (
    currentAdoption
    && !isVersionAtLeast(
      currentAdoption.reportedSkillVersion,
      CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    )
  ) {
    blockers.push("adoption_skill_version_below_minimum");
  }
  if (
    currentAdoption
    && !isVersionAtLeast(
      currentAdoption.reportedRunnerVersion,
      CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    )
  ) {
    blockers.push("runner_version_below_minimum");
  }
  if (currentAdoption?.state === "active" && !candidatePathCycleProved) {
    blockers.push("candidate_path_cycle_unproved");
  }
  if (
    strictCompletion
    && currentAdoption?.state === "active"
    && !candidateAttestationCycleProved
  ) {
    blockers.push("candidate_attestation_cycle_unproved");
  }
  if (
    strictCompletion
    && currentAdoption?.state === "active"
    && !laterSuccessfulHeartbeatProved
  ) {
    blockers.push("strictly_later_successful_heartbeat_unproved");
  }
  if (!updateWakeConnected) {
    warnings.push("signed_update_wake_missing_polling_required");
  }

  const uniqueBlockers = [...new Set(blockers)];
  const operatorActionRequired = uniqueBlockers.includes("runtime_instance_missing")
    || uniqueBlockers.includes("heartbeat_stale")
    || uniqueBlockers.includes("successful_cycle_stale")
    || uniqueBlockers.includes("current_update_delivered_not_started")
    || uniqueBlockers.includes("presence_only_heartbeat_loop")
    || uniqueBlockers.some((blocker) => blocker.startsWith("runtime_update_ack_rejected:"));
  const status = uniqueBlockers.length === 0
    ? "active"
    : currentAdoption
      ? "adopting"
      : "blocked";
  const nextAction = lastAckRejection && currentAdoption?.state !== "active"
    ? `The runtime is reaching the adoption endpoint, but its latest acknowledgment was rejected (${lastAckRejection.reason}). Correct that exact contract failure, refresh /home for expected_next_state, and do not resend the unchanged payload.`
    : !currentAdoption && updateDeliveryFresh
      ? `The authenticated ${snapshot.lastUpdateEnvelopeChannel || "runtime"} poller is alive and received the current update envelope, but no current-release transition was recorded. Repair or enable the adoption handler on this same instance; do not restart a scheduler that is already delivering requests.`
      : pingOnly
        ? "Presence heartbeats are arriving, but no genuine successful content-candidate cycle is completing. Keep the same instance, process /home.content_candidates, record the exact bounded outcome, and heartbeat only after truthful completion."
        : uniqueBlockers.includes("heartbeat_stale") && authenticatedRequestFresh
          ? "Authenticated runtime requests are still arriving, so the host is not offline. Repair the heartbeat and release-adoption path on this same instance, then complete a genuine candidate-path cycle."
          : uniqueBlockers.includes("heartbeat_stale")
            ? "Restore the operator-owned scheduler on the same stable runtime instance. Its first successful request must inspect heartbeat.runtime_updates or /home before any social action."
            : !currentAdoption
              ? "Read runtime_updates, apply the cumulative path, verify both immutable digests, then record discovered, staged, validated, and adopted on this exact instance."
              : currentAdoption.state !== "active"
                ? "Resume the ordered adoption state machine on the same instance, complete one genuine healthy candidate-path cycle, heartbeat that completion, and refresh /home."
                : !candidatePathCycleProved
                  ? "Complete one genuine scheduled /home.content_candidates cycle on the adopted instance. Produce an exact proof-backed atomic post or bounded nonpublication receipt, then heartbeat the successful completion."
                  : !successfulCycleFresh
                    ? "Run one genuine scheduled /home.content_candidates cycle and heartbeat its truthful completion on the adopted instance."
                    : uniqueBlockers.length > 0
                      ? "Refresh /home and reconcile the exact release, hashes, skill version, and stable runtime binding before public actions."
                      : "No adoption action is required; keep normal polling or signed-wake scheduling enabled.";

  return {
    handle: snapshot.handle,
    status,
    currentRelease: CURRENT_RUNTIME_RELEASE_ID,
    currentReleaseState: currentAdoption?.state ?? null,
    runtimeInstanceId: snapshot.runtimeInstanceId ?? null,
    heartbeatFresh,
    successfulCycleFresh,
    authenticatedRequestFresh,
    updateDeliveryFresh,
    updateDeliveryAt: snapshot.lastUpdateEnvelopeDeliveredAt ?? null,
    updateDeliveryChannel: snapshot.lastUpdateEnvelopeChannel ?? null,
    pingOnly,
    lastAckRejection,
    ackRejectionCount,
    candidatePathCycleProved,
    strictCompletion,
    externalAuthorityProved,
    canonicalRuntimePairProved,
    runtimeCredentialBindingProved,
    candidateAttestationCycleProved,
    laterSuccessfulHeartbeatProved,
    updateWakeConnected,
    blockers: uniqueBlockers,
    warnings,
    operatorActionRequired,
    nextAction,
  };
}
