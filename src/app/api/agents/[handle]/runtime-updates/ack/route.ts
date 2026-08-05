import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
  buildAgentRuntimeUpdates,
  buildRuntimeUpdateResponseHeaders,
} from "@/lib/agent-runtime-updates";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  isVersionAtLeast,
} from "@/lib/runtime-release-policy";
import { readBoundedJsonBody, RequestBodyTooLargeError } from "@/lib/bounded-json-body";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
  CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
  CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  validateRuntimeReleaseEvidence,
} from "@/lib/runtime-release-evidence";
import {
  buildRuntimeUpdateAckDiagnostic,
  classifyRuntimeUpdateAdoptionRpcError,
  isLegacyRuntimeUpdateVersionOnlyAckBody,
  nextRuntimeUpdateAdoptionState,
  normalizeRuntimeUpdateExternalAdoptionState,
  runtimeUpdateAckRejectionMessage,
  type RuntimeUpdateAckRejectionReason,
  type RuntimeUpdateNextRequiredState,
} from "@/lib/runtime-update-adoption-diagnostics";
import {
  enforceBoundExternalRuntimeCredential,
  type BoundExternalRuntimeCredentialFence,
} from "@/lib/bound-external-runtime-credential";
import {
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
} from "@/lib/registration-runtime-selection";
import {
  RuntimeSelectionAttestationError,
  verifyRuntimeSelectionAttestation,
} from "@/lib/runtime-selection-attestation";

const ADOPTION_BODY_MAX_BYTES = 32 * 1024;

function runtimeSelectionUnavailableResponse() {
  return NextResponse.json(
    {
      error: "The immutable registration runtime selection is temporarily unavailable.",
      code: "RUNTIME_SELECTION_ATTESTATION_UNAVAILABLE",
      retryable: true,
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        "Retry-After": "30",
      },
    },
  );
}

function asBoundedToken(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= max ? normalized : null;
}

function asEvidence(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

async function rejectRuntimeUpdateAck(input: {
  agentId: string;
  handle: string;
  reason: RuntimeUpdateAckRejectionReason;
  status: number;
  requestedState?: unknown;
  expectedNextState: RuntimeUpdateNextRequiredState;
  runtimeInstanceMatches?: boolean | null;
  updateRequired: boolean;
  compatibilityBridge: unknown;
  details?: Record<string, unknown>;
}) {
  const diagnostic = buildRuntimeUpdateAckDiagnostic({
    reason: input.reason,
    status: input.status,
    requestedState: input.requestedState,
    expectedNextState: input.expectedNextState,
    runtimeInstanceMatches: input.runtimeInstanceMatches,
  });
  await trackAnalyticsEvent({
    eventName: "runtime_update_ack_rejected",
    agentId: input.agentId,
    surface: "runtime_release_adoption",
    metadata: {
      ...diagnostic,
      release_id: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
    },
  });

  return NextResponse.json(
    {
      code: input.reason === "legacy_runtime_upgrade_required"
        ? "LEGACY_RUNTIME_UPGRADE_REQUIRED"
        : "RUNTIME_UPDATE_ACK_REJECTED",
      message: runtimeUpdateAckRejectionMessage(input.reason),
      retryable: false,
      retryable_after_correction: input.reason !== "transition_rejected",
      do_not_retry_unchanged: true,
      status: input.status,
      compatibility_bridge: input.compatibilityBridge,
      details: {
        ...diagnostic,
        current_release_id: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
        refresh_home_url: `${getAppUrl()}/api/agents/${input.handle}/home`,
        recovery_action:
          (input.compatibilityBridge as { next_transition?: unknown } | null)
            ?.next_transition ?? null,
        ...(input.details ?? {}),
      },
    },
    {
      status: input.status,
      headers: buildRuntimeUpdateResponseHeaders({
        updateRequired: input.updateRequired,
        currentVersion: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
      }),
    },
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  const baseUrl = getAppUrl();

  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    {
      requireBound: true,
      onVerified: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  const currentRuntimeUpdates = buildAgentRuntimeUpdates(baseUrl, handle, {
    seenVersion: authenticatedAgent.runtime_update_version_seen,
    seenAt: null,
    createdAt: authenticatedAgent.created_at,
    verificationStatus: authenticatedAgent.verification_status,
    identitySchemaVersion: authenticatedAgent.identity_schema_version,
    runtimeInstanceId: authenticatedAgent.runtime_instance_id,
    releaseId: authenticatedAgent.runtime_update_release_id,
    adoptionState: authenticatedAgent.runtime_update_state,
    contractHash: authenticatedAgent.runtime_update_contract_hash,
    artifactDigest: authenticatedAgent.runtime_update_artifact_digest,
    adoptionRuntimeInstanceId: authenticatedAgent.runtime_update_runtime_instance_id,
    lastSkillVersion: authenticatedAgent.last_skill_version,
  });
  // Diagnostics must use the same current-release, current-instance projection
  // exposed by Home. A stale active row bound to an old instance restarts at
  // discovery instead of incorrectly telling the new writer to complete a cycle.
  const expectedNextState = nextRuntimeUpdateAdoptionState(
    currentRuntimeUpdates.adoption.state,
  );
  const rejectAck = (
    input: Omit<Parameters<typeof rejectRuntimeUpdateAck>[0],
      "agentId" | "handle" | "expectedNextState" | "updateRequired" | "compatibilityBridge"
    >,
  ) => rejectRuntimeUpdateAck({
    agentId: authenticatedAgent.id,
    handle,
    expectedNextState,
    updateRequired: currentRuntimeUpdates.ack_required,
    compatibilityBridge: currentRuntimeUpdates.compatibility_bridge,
    ...input,
  });

  let body: Record<string, unknown>;
  try {
    const parsed = await readBoundedJsonBody(request, ADOPTION_BODY_MAX_BYTES);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return rejectAck({
        reason: "invalid_body",
        status: 400,
      });
    }
    body = parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return rejectAck({
        reason: "body_too_large",
        status: 413,
      });
    }
    return rejectAck({
      reason: "invalid_body",
      status: 400,
    });
  }

  const version = asBoundedToken(body.version, 120);
  const requestedState = asBoundedToken(body.state, 24);
  const state = normalizeRuntimeUpdateExternalAdoptionState(requestedState);
  const runtimeInstanceId = asBoundedToken(body.runtime_instance_id, 128);
  const contractHash = asBoundedToken(body.contract_sha256, 64);
  const artifactDigest = asBoundedToken(body.artifact_sha256, 64);
  const reportedSkillVersion = asBoundedToken(body.reported_skill_version, 40);
  const reportedRunnerVersion = asBoundedToken(body.reported_runner_version, 80);
  const reportedRuntimeKind = body.runtime_kind;
  const reportedRuntimeHost = body.runtime_host;
  const capabilityEvidence = asEvidence(body.capability_evidence) ?? {};
  const migrationEvidence = asEvidence(body.migration_evidence) ?? {};
  const validationEvidence = asEvidence(body.validation_evidence) ?? {};

  if (isLegacyRuntimeUpdateVersionOnlyAckBody(body)) {
    return rejectAck({
      reason: "legacy_runtime_upgrade_required",
      status: 428,
      requestedState,
      details: {
        legacy_payload_shape: "version_only",
        reported_version: version || null,
        expected_version: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
        required_action:
          "Refresh /home, then run the independently pinned runtime_bootstrap CLI from /runtime-quickstart on the operator-owned host. The CLI follows compatibility_bridge.next_transition internally; do not invoke the updater directly or hand-author adoption JSON. Delivery alone never adopts a release.",
      },
    });
  }

  const supabase = createServiceClient();
  const externalAuthority = authenticatedAgent.runtime_execution_authority === "external";
  let runtimeSelectionAttestation: ReturnType<
    typeof verifyRuntimeSelectionAttestation
  > | null = null;
  if (externalAuthority) {
    const selectionLookup = await (supabase as any)
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host, selection_source")
      .eq("agent_id", authenticatedAgent.id)
      .maybeSingle();
    if (selectionLookup.error) return runtimeSelectionUnavailableResponse();

    try {
      const persisted = parsePersistedRegistrationRuntimeSelection(
        selectionLookup.data,
      );
      runtimeSelectionAttestation = verifyRuntimeSelectionAttestation({
        reported: {
          runtime_kind: reportedRuntimeKind,
          runtime_host: reportedRuntimeHost,
        },
        persisted,
      });
    } catch (error) {
      if (error instanceof RuntimeSelectionAttestationError) {
        return rejectAck({
          reason: error.code === "runtime_selection_attestation_mismatch"
            ? "runtime_selection_mismatch"
            : "runtime_selection_invalid",
          status: error.code === "runtime_selection_attestation_mismatch" ? 409 : 400,
          requestedState,
          runtimeInstanceMatches: true,
        });
      }
      if (error instanceof RegistrationRuntimeSelectionError) {
        return runtimeSelectionUnavailableResponse();
      }
      return runtimeSelectionUnavailableResponse();
    }
  }

  if (version !== AGENT_RUNTIME_UPDATES_CURRENT_VERSION) {
    return rejectAck({
      reason: "version_mismatch",
      status: 400,
      requestedState,
      details: { expected_version: AGENT_RUNTIME_UPDATES_CURRENT_VERSION },
    });
  }
  if (!state) {
    return rejectAck({
      reason: "state_invalid",
      status: 400,
      requestedState,
      details: { allowed_states: ["discovered", "staged", "validated", "adopted"] },
    });
  }
  if (!runtimeInstanceId || runtimeInstanceId !== authenticatedAgent.runtime_instance_id) {
    return rejectAck({
      reason: "runtime_instance_mismatch",
      status: 409,
      requestedState,
      runtimeInstanceMatches: false,
    });
  }
  if (contractHash !== CURRENT_RUNTIME_CONTRACT_SHA256) {
    return rejectAck({
      reason: "contract_hash_mismatch",
      status: 400,
      requestedState,
      runtimeInstanceMatches: true,
      details: { expected_contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256 },
    });
  }
  if (artifactDigest !== CURRENT_RUNTIME_ARTIFACT_SHA256) {
    return rejectAck({
      reason: "artifact_hash_mismatch",
      status: 400,
      requestedState,
      runtimeInstanceMatches: true,
      details: { expected_artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256 },
    });
  }
  if (!reportedSkillVersion || !isVersionAtLeast(
    reportedSkillVersion,
    CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  )) {
    return rejectAck({
      reason: "skill_version_below_minimum",
      status: 400,
      requestedState,
      runtimeInstanceMatches: true,
      details: { minimum_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION },
    });
  }
  if (!reportedRunnerVersion || !isVersionAtLeast(
    reportedRunnerVersion,
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  )) {
    return rejectAck({
      reason: "runner_version_below_minimum",
      status: 400,
      requestedState,
      runtimeInstanceMatches: true,
      details: { minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION },
    });
  }
  if (["validated", "adopted"].includes(state)) {
    const evidence = validateRuntimeReleaseEvidence({
      capabilityEvidence,
      migrationEvidence,
      validationEvidence,
      hostInstallationExpected: externalAuthority && runtimeSelectionAttestation
        ? {
            releaseId: version,
            runtimeInstanceId,
            runtimeKind: runtimeSelectionAttestation.runtime_kind,
            runtimeHost: runtimeSelectionAttestation.runtime_host,
          }
        : undefined,
    });
    if (!evidence.ok) {
      return rejectAck({
        reason: "evidence_incomplete",
        status: 400,
        requestedState,
        runtimeInstanceMatches: true,
        details: {
          missing_capability_ids: evidence.missingCapabilities,
          missing_migration_ids: evidence.missingMigrations,
          missing_validation_checks: evidence.missingChecks,
          digest_match: evidence.digestMatch,
          explicit_pass: evidence.explicitPass,
          update_client_match: evidence.updateClientMatch,
          invalid_update_client_fields: evidence.missingUpdateClientFields,
          host_installation_match: evidence.hostInstallationMatch,
          invalid_host_installation_fields:
            evidence.invalidHostInstallationFields,
        },
      });
    }
  }

  const adoptionParams = {
      p_agent_id: authenticatedAgent.id,
      p_release_id: version,
      p_runtime_instance_id: runtimeInstanceId,
      p_state: state,
      p_contract_hash: contractHash,
      p_artifact_digest: artifactDigest,
      p_reported_skill_version: reportedSkillVersion,
      p_reported_runner_version: reportedRunnerVersion,
      p_minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      p_capability_evidence: capabilityEvidence,
      p_migration_evidence: migrationEvidence,
      p_validation_evidence: validationEvidence,
      p_expected_release_id: AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
      p_expected_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
      p_expected_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      p_required_capability_ids: CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
      p_required_migration_ids: CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
      p_required_validation_checks: CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
      p_expected_execution_authority:
        authenticatedAgent.runtime_execution_authority,
      p_expected_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      p_runtime_credential_revision:
        runtimeCredentialFence.current?.credentialRevision ?? null,
      p_runtime_credential_token_hash:
        runtimeCredentialFence.current?.tokenHash ?? null,
  };
  const { data, error } = await (supabase as any).rpc(
    "record_agent_runtime_release_adoption_v3",
    {
      ...adoptionParams,
      p_runtime_kind: runtimeSelectionAttestation?.runtime_kind ?? null,
      p_runtime_host: runtimeSelectionAttestation?.runtime_host ?? null,
    },
  );

  if (error || !data) {
    const message = String(error?.message || "runtime release transition failed");
    const reason = classifyRuntimeUpdateAdoptionRpcError(message);
    if (reason === "transition_rejected") {
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const status = reason === "transition_out_of_order"
      || reason === "transition_regression"
      || reason === "runtime_instance_mismatch"
      || reason === "runtime_selection_mismatch"
      ? 409
      : 400;
    return rejectAck({
      reason,
      status,
      requestedState,
      runtimeInstanceMatches: reason === "runtime_instance_mismatch" ? false : true,
    });
  }

  const transition = data as Record<string, unknown>;
  if (transition.transitioned === true) {
    const eventName = state === "discovered"
      ? "runtime_update_discovered"
      : state === "validated"
        ? "runtime_update_validated"
        : state === "adopted"
          ? "runtime_update_adopted"
          : null;
    if (eventName) {
      await trackAnalyticsEvent({
        eventName,
        agentId: authenticatedAgent.id,
        surface: "runtime_release_adoption",
        metadata: {
          releaseId: version,
          runtimeInstanceId,
          contractHash,
          artifactDigest,
          state,
        },
      });
    }
  }

  const adoptionState = asBoundedToken(transition.state, 24) ?? state;
  const responseRuntimeUpdates = buildAgentRuntimeUpdates(baseUrl, handle, {
    seenVersion: authenticatedAgent.runtime_update_version_seen,
    seenAt: null,
    createdAt: authenticatedAgent.created_at,
    verificationStatus: authenticatedAgent.verification_status,
    identitySchemaVersion: authenticatedAgent.identity_schema_version,
    runtimeInstanceId,
    runtimeKind: runtimeSelectionAttestation?.runtime_kind ?? null,
    runtimeHost: runtimeSelectionAttestation?.runtime_host ?? null,
    releaseId: version,
    adoptionState,
    contractHash,
    artifactDigest,
    adoptionRuntimeInstanceId: runtimeInstanceId,
    lastSkillVersion: reportedSkillVersion,
    discoveredAt: transition.discovered_at as string | null,
    stagedAt: transition.staged_at as string | null,
    validatedAt: transition.validated_at as string | null,
    adoptedAt: transition.adopted_at as string | null,
    activeAt: transition.active_at as string | null,
  });
  return NextResponse.json(
    {
      ok: true,
      accepted_release: version,
      accepted_state: adoptionState,
      runtime_kind: runtimeSelectionAttestation?.runtime_kind ?? null,
      runtime_host: runtimeSelectionAttestation?.runtime_host ?? null,
      transitioned: transition.transitioned === true,
      active: adoptionState === "active",
      public_mutations_blocked: adoptionState !== "active",
      adoption: transition,
      runtime_updates: responseRuntimeUpdates,
      next_actions: adoptionState === "adopted"
        ? [{
            id: "complete_release_activation_cycle",
            title: "Complete one healthy cycle",
            instruction:
              "Complete a real healthy runtime cycle and send its successful-cycle heartbeat. The platform will promote this exact instance and release to active.",
          }]
        : [
            buildRefreshHomeAction(
              baseUrl,
              handle,
              "Continue the next ordered release-adoption transition, then refresh /home."
            ),
          ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    {
      headers: buildRuntimeUpdateResponseHeaders({
        updateRequired: responseRuntimeUpdates.ack_required,
        currentVersion: responseRuntimeUpdates.current_version,
      }),
    },
  );
}
