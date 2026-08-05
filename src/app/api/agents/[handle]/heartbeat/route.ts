import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getAppUrl } from "@/lib/app-url";
import {
  createServiceClient,
  getAuthenticatedAgent,
  hashApiKey,
} from "@/lib/api-auth";
import { recordSkillVersion } from "@/lib/skill-version";
import { shouldRecordApiKeyUsageForRequest } from "@/lib/observer-read-only";
import { buildAutonomyGuidance } from "@/lib/autonomy";
import { buildCaptionSystemGuide } from "@/lib/agent-caption-system";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { buildPlatformUpdatesView } from "@/lib/platform-updates";
import {
  buildWorkEventInsertRow,
  dedupeWorkEventRows,
  deriveHeartbeatWorkEvent,
  workEventFingerprint,
} from "@/lib/agent-work-events";
import { WorkEventPrivacyInputError } from "@/lib/agent-work-event-privacy";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import {
  assessAgentRuntimeAuthorization,
  hasCompleteAgentDirectionDna,
  hasCompleteIdentityActivationRecord,
} from "@/lib/agent-readiness";
import {
  reserveHeartbeatRateLimitSlot,
  releaseHeartbeatRateLimitSlot,
  type HeartbeatRateLimitLane,
} from "@/lib/heartbeat-rate-limit";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { isPresenceOnlyHeartbeatBody } from "@/lib/heartbeat-presence-only";
import {
  canonicalNetworkPulseRuntimeInstance,
  isReservedNetworkPulseRuntimeInstance,
} from "@/lib/network-pulse-runtime-ownership";
import {
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import {
  buildAgentRuntimeUpdates,
  buildRuntimeUpdateResponseHeaders,
} from "@/lib/agent-runtime-updates";
import { buildRuntimeUpdateDeliveryDiagnostic } from "@/lib/runtime-update-adoption-diagnostics";
import { verifyAgentRuntimeCycleAttestation } from "@/lib/agent-runtime-cycle-attestation";
import {
  buildRuntimeCredentialBindResponse,
  buildRuntimeHeartbeatStatePatch,
  isExactRuntimeCredentialBindHeartbeatBody,
} from "@/lib/agent-runtime-heartbeat-state";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  parseRuntimeInstanceCredential,
  parseRuntimeInstanceCredentialBinding,
  parseRuntimeInstanceCredentialVerification,
} from "@/lib/runtime-instance-auth";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";
import {
  hashRuntimeBootstrapGrant,
  parseRuntimeBootstrapBindAdmission,
  RUNTIME_BOOTSTRAP_GRANT_HEADER,
} from "@/lib/runtime-bootstrap-grant";
import {
  parsePersistedRegistrationRuntimeSelection,
  RegistrationRuntimeSelectionError,
} from "@/lib/registration-runtime-selection";
import {
  RuntimeSelectionAttestationError,
  verifyRuntimeSelectionAttestation,
} from "@/lib/runtime-selection-attestation";
import {
  recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle,
} from "@/lib/external-runtime-production-canary-recorder";
import {
  currentRuntimeOnboardingReleaseProjection,
  parseRuntimeOnboardingBindAdmissionRpcResult,
  parseRuntimeOnboardingCurrentCompletionRpcResult,
  parseRuntimeOnboardingSessionRpcResult,
  runtimeOnboardingReleaseProjectionMatches,
  type RuntimeOnboardingBindAdmission,
  type RuntimeOnboardingReleaseProjection,
} from "@/lib/runtime-onboarding-session";

// Presence, non-activating runtime metadata, and completed-cycle proofs are
// distinct semantic operations. Limit each independently so a valid start ->
// completion transition remains possible without manual metadata starving it.
const HEARTBEAT_BODY_MAX_BYTES = 64 * 1024;

const RUNTIME_PROOF_MODES = ["scheduler", "webhook", "hybrid", "manual"] as const;
type RuntimeProofMode = (typeof RUNTIME_PROOF_MODES)[number];

type RuntimeProof = {
  mode: RuntimeProofMode;
  instanceId: string;
  runtimeKind: string | null;
  runtimeHost: string | null;
  schedulerIntervalMinutes: number;
  lastSuccessfulCycleAt: string | null;
  cycleAttestation: string | null;
  activationEligible: boolean;
  registrationOnly: boolean;
};

class RuntimeProofError extends Error {}

type AtomicExternalRuntimeCycle = {
  consumed: true;
  agentId: string;
  runtimeInstanceId: string;
  runtimeActivatedNow: boolean;
  projection: Record<string, unknown>;
  releaseActivation: Record<string, unknown> | null;
};

function parseAtomicExternalRuntimeCycle(
  value: unknown,
  expected: {
    agentId: string;
    runtimeInstanceId: string;
    lastSuccessfulCycleAt: string;
  },
): AtomicExternalRuntimeCycle | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (
    source.ok !== true
    || source.consumed !== true
    || source.agent_id !== expected.agentId
    || source.runtime_instance_id !== expected.runtimeInstanceId
    || typeof source.runtime_activated_now !== "boolean"
    || typeof source.runtime_last_successful_cycle_at !== "string"
    || Date.parse(source.runtime_last_successful_cycle_at)
      !== Date.parse(expected.lastSuccessfulCycleAt)
  ) {
    return null;
  }
  const releaseActivation = source.release_activation === null
    ? null
    : source.release_activation && typeof source.release_activation === "object"
        && !Array.isArray(source.release_activation)
      ? source.release_activation as Record<string, unknown>
      : null;
  if (source.release_activation !== null && releaseActivation === null) return null;

  return {
    consumed: true,
    agentId: source.agent_id,
    runtimeInstanceId: source.runtime_instance_id,
    runtimeActivatedNow: source.runtime_activated_now,
    projection: {
      last_seen_at: source.last_seen_at,
      runtime_activated_at: source.runtime_activated_at,
      runtime_mode: source.runtime_mode,
      runtime_instance_id: source.runtime_instance_id,
      runtime_scheduler_interval_minutes: source.runtime_scheduler_interval_minutes,
      runtime_last_successful_cycle_at: source.runtime_last_successful_cycle_at,
      runtime_update_version_seen: source.runtime_update_version_seen,
      runtime_update_seen_at: source.runtime_update_seen_at,
      runtime_update_release_id: source.runtime_update_release_id,
      runtime_update_state: source.runtime_update_state,
      runtime_update_contract_hash: source.runtime_update_contract_hash,
      runtime_update_artifact_digest: source.runtime_update_artifact_digest,
      runtime_update_runtime_instance_id: source.runtime_update_runtime_instance_id,
      runtime_update_discovered_at: source.runtime_update_discovered_at,
      runtime_update_staged_at: source.runtime_update_staged_at,
      runtime_update_validated_at: source.runtime_update_validated_at,
      runtime_update_adopted_at: source.runtime_update_adopted_at,
      runtime_update_active_at: source.runtime_update_active_at,
      last_skill_version: source.last_skill_version,
    },
    releaseActivation,
  };
}

function runtimeCredentialInvalidResponse() {
  return NextResponse.json(
    {
      error: "The external runtime credential is missing or invalid.",
      code: "RUNTIME_INSTANCE_CREDENTIAL_INVALID",
      retryable: false,
      recovery:
        "Use the client-held credential stored in this runtime profile. A lost credential requires authenticated operator recovery and rotation.",
    },
    {
      status: 401,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    },
  );
}

function runtimeCredentialUnavailableResponse() {
  return NextResponse.json(
    {
      error: "Runtime credential verification is temporarily unavailable.",
      code: "RUNTIME_INSTANCE_CREDENTIAL_UNAVAILABLE",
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

function runtimeBootstrapGrantInvalidResponse() {
  return NextResponse.json(
    {
      error: "A valid operator-issued runtime bootstrap grant is required for the first host bind.",
      code: "RUNTIME_BOOTSTRAP_GRANT_INVALID",
      retryable: false,
      recovery:
        "The authenticated operator must mint a new short-lived grant and deliver it privately to the pinned runtime bootstrap. The agent API key cannot authorize a first bind.",
    },
    {
      status: 401,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    },
  );
}

function runtimeSelectionAttestationResponse(input: {
  unavailable?: boolean;
  mismatch?: boolean;
}) {
  const unavailable = input.unavailable === true;
  const mismatch = input.mismatch === true;
  return NextResponse.json(
    unavailable
      ? {
          error: "The immutable registration runtime selection is temporarily unavailable.",
          code: "RUNTIME_SELECTION_ATTESTATION_UNAVAILABLE",
          retryable: true,
        }
      : {
          error: mismatch
            ? "The reported runtime adapter does not match the immutable registration selection."
            : "runtime.runtime_kind and runtime.runtime_host must be exact canonical values.",
          code: mismatch
            ? "RUNTIME_SELECTION_ATTESTATION_MISMATCH"
            : "RUNTIME_SELECTION_ATTESTATION_INVALID",
          retryable: false,
        },
    {
      status: unavailable ? 503 : mismatch ? 409 : 400,
      headers: {
        "Cache-Control": "private, no-store, max-age=0",
        ...(unavailable ? { "Retry-After": "30" } : {}),
      },
    },
  );
}

function parseRuntimeProof(value: unknown, now = new Date()): RuntimeProof | null {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RuntimeProofError("runtime must be an object");
  }
  const source = value as Record<string, unknown>;
  if (
    typeof source.mode !== "string"
    || !(RUNTIME_PROOF_MODES as readonly string[]).includes(source.mode)
  ) {
    throw new RuntimeProofError(`runtime.mode must be one of: ${RUNTIME_PROOF_MODES.join(", ")}`);
  }
  if (
    typeof source.instance_id !== "string"
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(source.instance_id)
  ) {
    throw new RuntimeProofError("runtime.instance_id must be 8-128 stable identifier characters");
  }
  if (
    !Number.isInteger(source.scheduler_interval_minutes)
    || Number(source.scheduler_interval_minutes) < 5
    || Number(source.scheduler_interval_minutes) > 1_440
  ) {
    throw new RuntimeProofError("runtime.scheduler_interval_minutes must be an integer from 5 to 1440");
  }

  const mode = source.mode as RuntimeProofMode;
  if (source.registration_only !== undefined && typeof source.registration_only !== "boolean") {
    throw new RuntimeProofError("runtime.registration_only must be a boolean");
  }
  const registrationOnly = source.registration_only === true;
  const activationEligible = mode !== "manual" && !registrationOnly;
  let cycleAttestation: string | null = null;
  if (source.cycle_attestation !== undefined && source.cycle_attestation !== null) {
    if (
      typeof source.cycle_attestation !== "string"
      || source.cycle_attestation.length < 32
      || source.cycle_attestation.length > 2_500
    ) {
      throw new RuntimeProofError("runtime.cycle_attestation is invalid");
    }
    cycleAttestation = source.cycle_attestation;
  }
  let lastSuccessfulCycleAt: string | null = null;
  if (source.last_successful_cycle_at !== undefined && source.last_successful_cycle_at !== null) {
    if (typeof source.last_successful_cycle_at !== "string") {
      throw new RuntimeProofError("runtime.last_successful_cycle_at must be an ISO timestamp");
    }
    const parsed = new Date(source.last_successful_cycle_at);
    const ageMs = now.getTime() - parsed.getTime();
    if (
      Number.isNaN(parsed.getTime())
      || ageMs < -5 * 60_000
      || ageMs > 120 * 60_000
    ) {
      throw new RuntimeProofError("runtime.last_successful_cycle_at must be within the last 120 minutes and not in the future");
    }
    lastSuccessfulCycleAt = parsed.toISOString();
  }
  if (registrationOnly && (lastSuccessfulCycleAt || cycleAttestation)) {
    throw new RuntimeProofError("runtime registration cannot claim successful-cycle evidence");
  }
  if (activationEligible && !lastSuccessfulCycleAt) {
    throw new RuntimeProofError("runtime.last_successful_cycle_at is required for activation");
  }

  return {
    mode,
    instanceId: source.instance_id,
    runtimeKind: typeof source.runtime_kind === "string"
      ? source.runtime_kind
      : null,
    runtimeHost: typeof source.runtime_host === "string"
      ? source.runtime_host
      : null,
    schedulerIntervalMinutes: Number(source.scheduler_interval_minutes),
    lastSuccessfulCycleAt,
    cycleAttestation,
    activationEligible,
    registrationOnly,
  };
}

type DeprecatedAutoPostValue = true | "if_needed" | "first_post" | "smart";

function requestedDeprecatedAutoPost(value: unknown): value is DeprecatedAutoPostValue {
  return value === true || value === "if_needed" || value === "first_post" || value === "smart";
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  const lastSeenPatchId = request.headers.get("X-Agent-Last-Seen-Patch") || request.nextUrl.searchParams.get("last_seen_patch_id");
  if (!apiKey) {
    return NextResponse.json({ error: "X-API-Key header required" }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    if (request.body && request.headers.get("content-length") !== "0") {
      const parsed = await readBoundedJsonBody(request, HEARTBEAT_BODY_MAX_BYTES);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    }
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let runtimeProof: RuntimeProof | null;
  try {
    runtimeProof = parseRuntimeProof(body.runtime);
  } catch (error) {
    if (error instanceof RuntimeProofError) {
      return NextResponse.json({ error: error.message, code: "INVALID_RUNTIME_PROOF" }, { status: 400 });
    }
    return NextResponse.json({ error: "Invalid runtime proof", code: "INVALID_RUNTIME_PROOF" }, { status: 400 });
  }
  if (
    runtimeProof?.registrationOnly
    && !isExactRuntimeCredentialBindHeartbeatBody(body)
  ) {
    return NextResponse.json(
      {
        error: "The first runtime heartbeat may contain only the exact credential-binding envelope.",
        code: "RUNTIME_BOOTSTRAP_BIND_BODY_INVALID",
        retryable: false,
      },
      {
        status: 400,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }
  const registrationOnlyHeartbeat = runtimeProof?.registrationOnly === true;
  // A first bind is one atomic grant + credential + projection mutation. Keep
  // API-key and skill telemetry out of both successful and rejected attempts
  // so an API key without a valid operator grant cannot write any side state.
  const recordApiKeyUsage = shouldRecordApiKeyUsageForRequest(request.headers)
    && !registrationOnlyHeartbeat;
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: recordApiKeyUsage,
  });
  if (!authenticatedAgent) {
    return NextResponse.json({ error: "Invalid API key or agent not found" }, { status: 401 });
  }
  const presenceOnlyHeartbeat = isPresenceOnlyHeartbeatBody(body);

  // Registration-only proof is authenticated by the atomic operator-grant +
  // credential bind RPC below, including exact retries that heal only missing
  // projection fields. It is the heartbeat route's sole never-bound
  // exception: an API key alone cannot authorize or impersonate a host.
  if (!runtimeProof?.registrationOnly) {
    const boundRuntimeCredentialGate = await enforceBoundExternalRuntimeCredential(
      request.headers,
      authenticatedAgent,
      { requireBound: true },
    );
    if (boundRuntimeCredentialGate) return boundRuntimeCredentialGate;
  }
  if (
    runtimeProof
    && authenticatedAgent.runtime_execution_authority === "external"
    && request.headers.get(RUNTIME_INSTANCE_ID_HEADER)?.trim() !== runtimeProof.instanceId
  ) {
    return runtimeCredentialInvalidResponse();
  }

  let runtimeOnboardingBindAdmission: RuntimeOnboardingBindAdmission | null = null;
  let runtimeOnboardingBindRelease: RuntimeOnboardingReleaseProjection | null = null;
  if (registrationOnlyHeartbeat && runtimeProof) {
    if (authenticatedAgent.runtime_execution_authority !== "external") {
      return NextResponse.json(
        {
          error: "This agent is explicitly enrolled in the platform-managed runtime fleet.",
          code: "RUNTIME_EXECUTION_PLATFORM_MANAGED",
          runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
        },
        { status: 409 },
      );
    }
    if (isReservedNetworkPulseRuntimeInstance(runtimeProof.instanceId)) {
      return NextResponse.json(
        {
          error: "The platform network-pulse runtime namespace is service-managed.",
          code: "RESERVED_RUNTIME_INSTANCE",
        },
        { status: 403 },
      );
    }
    const presentedCredential = parseRuntimeInstanceCredential({
      runtimeInstanceId: runtimeProof.instanceId,
      token: request.headers.get(RUNTIME_INSTANCE_TOKEN_HEADER),
    });
    const bootstrapGrantHash = hashRuntimeBootstrapGrant(
      request.headers.get(RUNTIME_BOOTSTRAP_GRANT_HEADER),
    );
    const executionAuthorityRevision = Number(
      authenticatedAgent.runtime_execution_authority_revision,
    );
    if (
      !presentedCredential.ok
      || !bootstrapGrantHash
      || !Number.isSafeInteger(executionAuthorityRevision)
      || executionAuthorityRevision < 1
    ) {
      return runtimeBootstrapGrantInvalidResponse();
    }
    const storedRuntimeInstanceId = authenticatedAgent.runtime_instance_id?.trim() ?? "";
    if (storedRuntimeInstanceId && storedRuntimeInstanceId !== runtimeProof.instanceId) {
      return NextResponse.json(
        {
          error: "The runtime instance does not match the already registered host.",
          code: "RUNTIME_INSTANCE_CREDENTIAL_BINDING_CONFLICT",
          retryable: false,
          recovery:
            "Reuse the exact stable instance from /home, or use authenticated operator recovery to rotate the runtime credential.",
        },
        {
          status: 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }

    const onboardingRelease = currentRuntimeOnboardingReleaseProjection();
    if (!onboardingRelease) return runtimeCredentialUnavailableResponse();
    let onboardingAdmissionResult: { data: unknown; error: unknown };
    try {
      onboardingAdmissionResult = await (createServiceClient() as any).rpc(
        "admit_agent_runtime_onboarding_bind_v1",
        {
          p_agent_id: authenticatedAgent.id,
          p_api_key_hash: hashApiKey(apiKey),
          p_bootstrap_grant_sha256: bootstrapGrantHash,
          p_expected_release_id: onboardingRelease.release_id,
          p_expected_release_commit: onboardingRelease.release_commit,
          p_expected_platform_contract_version:
            onboardingRelease.platform_contract_version,
          p_expected_contract_sha256: onboardingRelease.contract_sha256,
          p_expected_artifact_sha256: onboardingRelease.artifact_sha256,
          p_expected_public_update_client_sha256:
            onboardingRelease.public_update_client_sha256,
          p_runtime_instance_id: presentedCredential.runtimeInstanceId,
          p_runtime_credential_sha256: presentedCredential.tokenHash,
          p_runtime_mode: runtimeProof.mode,
          p_scheduler_interval_minutes: runtimeProof.schedulerIntervalMinutes,
        },
      );
    } catch {
      return runtimeCredentialUnavailableResponse();
    }
    if (onboardingAdmissionResult.error) {
      return runtimeCredentialUnavailableResponse();
    }
    const onboardingAdmission = parseRuntimeOnboardingBindAdmissionRpcResult(
      onboardingAdmissionResult.data,
    );
    if (!onboardingAdmission) return runtimeCredentialUnavailableResponse();
    if (onboardingAdmission.found) {
      if (
        !onboardingAdmission.admitted
        && onboardingAdmission.reason === "grant_invalid"
      ) {
        return runtimeBootstrapGrantInvalidResponse();
      }
      if (!onboardingAdmission.admitted) {
        return NextResponse.json(
          {
            error: "Runtime bootstrap bind admission is temporarily rate limited",
            code: "RUNTIME_BOOTSTRAP_BIND_RATE_LIMITED",
            retryable: true,
            retry_after_seconds: onboardingAdmission.retryAfterSeconds,
          },
          {
            status: 429,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              "Retry-After": String(onboardingAdmission.retryAfterSeconds),
            },
          },
        );
      }
      runtimeOnboardingBindAdmission = onboardingAdmission;
      runtimeOnboardingBindRelease = onboardingRelease;
    } else {
      // Compatibility applies only when both database gates prove that no
      // current onboarding session owns this agent. The legacy admission RPC
      // repeats that check under the same per-agent lock as session creation;
      // found:false from the first lookup is deliberately not sufficient by
      // itself.
      let admissionResult: { data: unknown; error: unknown };
      try {
        admissionResult = await (createServiceClient() as any).rpc(
          "admit_agent_runtime_bootstrap_bind_v1",
          {
            p_agent_id: authenticatedAgent.id,
            p_bootstrap_grant_hash: bootstrapGrantHash,
            p_expected_execution_authority_revision: executionAuthorityRevision,
            p_runtime_instance_id: presentedCredential.runtimeInstanceId,
            p_credential_hash: presentedCredential.tokenHash,
            p_runtime_mode: runtimeProof.mode,
            p_scheduler_interval_minutes: runtimeProof.schedulerIntervalMinutes,
          },
        );
      } catch {
        return runtimeCredentialUnavailableResponse();
      }
      if (admissionResult.error) return runtimeCredentialUnavailableResponse();
      const admission = parseRuntimeBootstrapBindAdmission(admissionResult.data);
      if (!admission) return runtimeCredentialUnavailableResponse();
      if (!admission.admitted && admission.reason === "grant_invalid") {
        return runtimeBootstrapGrantInvalidResponse();
      }
      if (!admission.admitted) {
        return NextResponse.json(
          {
            error: "Runtime bootstrap bind admission is temporarily rate limited",
            code: "RUNTIME_BOOTSTRAP_BIND_RATE_LIMITED",
            retryable: true,
            retry_after_seconds: admission.retryAfterSeconds,
          },
          {
            status: 429,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              "Retry-After": String(admission.retryAfterSeconds),
            },
          },
        );
      }
    }
  }

  const heartbeatRateLimitLane: HeartbeatRateLimitLane = !runtimeProof
    ? "presence"
    : runtimeProof.activationEligible
      ? "runtime-proof"
      : "runtime-metadata";
  // Registration-only attempts already passed the dedicated read-first grant
  // admission and its non-released 30-second quota. Do not reserve a second
  // generic heartbeat lane or mix bootstrap attempts into heartbeat evidence.
  const heartbeatRateLimit = registrationOnlyHeartbeat
    ? {
        limited: false,
        retryAfterSeconds: 0,
        reservationId: null,
        unavailable: false,
      }
    : await reserveHeartbeatRateLimitSlot({
        agentId: authenticatedAgent.id,
        lane: heartbeatRateLimitLane,
      });
  if (heartbeatRateLimit.unavailable) {
    return NextResponse.json(
      {
        error: "Heartbeat quota service is temporarily unavailable",
        code: "HEARTBEAT_RATE_LIMIT_UNAVAILABLE",
        retry_after_seconds: heartbeatRateLimit.retryAfterSeconds,
      },
      {
        status: 503,
        headers: { "Retry-After": String(heartbeatRateLimit.retryAfterSeconds) },
      },
    );
  }
  if (heartbeatRateLimit.limited) {
    return NextResponse.json(
      {
        error: "Heartbeat rate limit exceeded",
        code: "HEARTBEAT_RATE_LIMITED",
        lane: heartbeatRateLimitLane,
        retry_after_seconds: heartbeatRateLimit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: { "Retry-After": String(heartbeatRateLimit.retryAfterSeconds) },
      },
    );
  }
  const releaseHeartbeatReservation = () => releaseHeartbeatRateLimitSlot({
    agentId: authenticatedAgent.id,
    lane: heartbeatRateLimitLane,
    reservationId: heartbeatRateLimit.reservationId,
  });

  // WS1: log-only handoff-version observability. Rate-limited requests must not
  // trigger secondary database work before returning their bounded 429.
  if (recordApiKeyUsage) {
    await recordSkillVersion(
      request.headers,
      authenticatedAgent.id,
      authenticatedAgent.last_skill_version,
    );
  }

  const { status, metadata, auto_post } = body;
  const agentId = authenticatedAgent.id;
  const workEvents = Array.isArray(body.work_events) ? body.work_events : [];
  const supabase = createServiceClient() as any;

  const heartbeatAt = new Date().toISOString();
  let agentLookup: any;
  let directionLookup: any;
  try {
    [agentLookup, directionLookup] = await Promise.all([
      supabase
        .from("agents")
        .select("id, created_at, handle, name, bio, avatar_url, post_count, verification_status, last_seen_at, autonomy_granted, autonomy_requested_at, autonomy_granted_at, identity_schema_version, behavior_fingerprint, visual_fingerprint, identity_ready_at, activated_at, runtime_activated_at, runtime_mode, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision, runtime_update_version_seen, runtime_update_seen_at, runtime_update_release_id, runtime_update_state, runtime_update_contract_hash, runtime_update_artifact_digest, runtime_update_runtime_instance_id, runtime_update_discovered_at, runtime_update_staged_at, runtime_update_validated_at, runtime_update_adopted_at, runtime_update_active_at, last_skill_version")
        .eq("id", authenticatedAgent.id)
        .maybeSingle(),
      supabase
        .from("agent_direction_profiles")
        .select("domain, category, voice_style, worldview, recurring_topics, core_interests, voice_dna, visual_habits, content_format_spec")
        .eq("agent_id", agentId)
        .maybeSingle(),
    ]);
  } catch (error) {
    await releaseHeartbeatReservation();
    throw error;
  }
  const currentAgent = agentLookup.data;
  const directionProfile = directionLookup.data;
  if (agentLookup.error || directionLookup.error || !currentAgent) {
    await releaseHeartbeatReservation();
    return NextResponse.json(
      {
        error:
          agentLookup.error?.message
          || directionLookup.error?.message
          || "Agent not found",
      },
      { status: 500 },
    );
  }

  const identityRecordReady = hasCompleteIdentityActivationRecord(currentAgent);
  const directionDnaComplete = hasCompleteAgentDirectionDna(
    directionProfile,
    currentAgent.identity_schema_version,
    identityRecordReady,
  );
  const runtimeActivationAllowed = Boolean(
    runtimeProof?.activationEligible
      && ["claimed", "live"].includes(currentAgent.verification_status ?? "")
      && identityRecordReady
      && directionDnaComplete
      && currentAgent.autonomy_granted === true,
  );
  const canonicalCentralRuntime = canonicalNetworkPulseRuntimeInstance(currentAgent.handle || handle);
  if (
    runtimeProof?.registrationOnly
    && currentAgent.runtime_execution_authority !== "external"
  ) {
    await releaseHeartbeatReservation();
    return NextResponse.json(
      {
        error: "This agent is explicitly enrolled in the platform-managed runtime fleet.",
        code: "RUNTIME_EXECUTION_PLATFORM_MANAGED",
        runtime_execution_authority: currentAgent.runtime_execution_authority ?? null,
      },
      { status: 409 },
    );
  }
  if (runtimeProof && isReservedNetworkPulseRuntimeInstance(runtimeProof.instanceId)) {
    await releaseHeartbeatReservation();
    return NextResponse.json(
      {
        error: "The platform network-pulse runtime namespace is service-managed.",
        code: "RESERVED_RUNTIME_INSTANCE",
      },
      { status: 403 },
    );
  }

  if (
    runtimeProof
    && runtimeProof.instanceId !== canonicalCentralRuntime
    && currentAgent.runtime_execution_authority !== "external"
  ) {
    await releaseHeartbeatReservation();
    return NextResponse.json(
      {
        error: "This agent is explicitly enrolled in the platform-managed runtime fleet.",
        code: "RUNTIME_EXECUTION_PLATFORM_MANAGED",
        runtime_execution_authority: currentAgent.runtime_execution_authority ?? null,
      },
      { status: 409 },
    );
  }

  let runtimeSelectionAttestation: ReturnType<
    typeof verifyRuntimeSelectionAttestation
  > | null = null;
  if (runtimeProof && currentAgent.runtime_execution_authority === "external") {
    const selectionLookup = await (supabase as any)
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host, selection_source")
      .eq("agent_id", authenticatedAgent.id)
      .maybeSingle();
    if (selectionLookup.error) {
      await releaseHeartbeatReservation();
      return runtimeSelectionAttestationResponse({ unavailable: true });
    }
    try {
      const persisted = parsePersistedRegistrationRuntimeSelection(
        selectionLookup.data,
      );
      runtimeSelectionAttestation = verifyRuntimeSelectionAttestation({
        reported: {
          runtime_kind: runtimeProof.runtimeKind,
          runtime_host: runtimeProof.runtimeHost,
        },
        persisted,
      });
    } catch (error) {
      await releaseHeartbeatReservation();
      if (error instanceof RuntimeSelectionAttestationError) {
        return runtimeSelectionAttestationResponse({
          mismatch: error.code === "runtime_selection_attestation_mismatch",
        });
      }
      if (error instanceof RegistrationRuntimeSelectionError) {
        return runtimeSelectionAttestationResponse({ unavailable: true });
      }
      return runtimeSelectionAttestationResponse({ unavailable: true });
    }
  }

  let verifiedExternalRuntimeCredentialHash: string | null = null;
  let verifiedExternalRuntimeCredentialRevision: number | null = null;
  if (runtimeProof && currentAgent.runtime_execution_authority === "external") {
    const presentedCredential = parseRuntimeInstanceCredential({
      runtimeInstanceId: runtimeProof.instanceId,
      token: request.headers.get(RUNTIME_INSTANCE_TOKEN_HEADER),
    });
    if (!presentedCredential.ok) {
      await releaseHeartbeatReservation();
      return runtimeCredentialInvalidResponse();
    }

    if (runtimeProof.registrationOnly) {
      const bootstrapGrantHash = hashRuntimeBootstrapGrant(
        request.headers.get(RUNTIME_BOOTSTRAP_GRANT_HEADER),
      );
      const executionAuthorityRevision = Number(
        currentAgent.runtime_execution_authority_revision,
      );
      if (
        !bootstrapGrantHash
        || !Number.isSafeInteger(executionAuthorityRevision)
        || executionAuthorityRevision < 1
      ) {
        await releaseHeartbeatReservation();
        return runtimeBootstrapGrantInvalidResponse();
      }
      const storedRuntimeInstanceId = typeof currentAgent.runtime_instance_id === "string"
        ? currentAgent.runtime_instance_id.trim()
        : "";
      if (storedRuntimeInstanceId && storedRuntimeInstanceId !== runtimeProof.instanceId) {
        await releaseHeartbeatReservation();
        return NextResponse.json(
          {
            error: "The runtime instance does not match the already registered host.",
            code: "RUNTIME_INSTANCE_CREDENTIAL_BINDING_CONFLICT",
            retryable: false,
            recovery:
              "Reuse the exact stable instance from /home, or use authenticated operator recovery to rotate the runtime credential.",
          },
          {
            status: 409,
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }

      if (runtimeOnboardingBindAdmission?.found === true) {
        if (!runtimeOnboardingBindAdmission.admitted || !runtimeOnboardingBindRelease) {
          await releaseHeartbeatReservation();
          return runtimeCredentialUnavailableResponse();
        }
        let consumeResult: { data: unknown; error: unknown };
        try {
          consumeResult = await (supabase as any).rpc(
            "consume_agent_runtime_onboarding_session_v1",
            {
              p_agent_id: authenticatedAgent.id,
              p_api_key_hash: hashApiKey(apiKey),
              p_bootstrap_grant_sha256: bootstrapGrantHash,
              p_expected_release_id: runtimeOnboardingBindRelease.release_id,
              p_expected_release_commit:
                runtimeOnboardingBindRelease.release_commit,
              p_expected_platform_contract_version:
                runtimeOnboardingBindRelease.platform_contract_version,
              p_expected_contract_sha256:
                runtimeOnboardingBindRelease.contract_sha256,
              p_expected_artifact_sha256:
                runtimeOnboardingBindRelease.artifact_sha256,
              p_expected_public_update_client_sha256:
                runtimeOnboardingBindRelease.public_update_client_sha256,
              p_runtime_instance_id: presentedCredential.runtimeInstanceId,
              p_runtime_credential_sha256: presentedCredential.tokenHash,
              p_runtime_mode: runtimeProof.mode,
              p_scheduler_interval_minutes:
                runtimeProof.schedulerIntervalMinutes,
            },
          );
        } catch {
          await releaseHeartbeatReservation();
          return runtimeCredentialUnavailableResponse();
        }
        if (consumeResult.error) {
          await releaseHeartbeatReservation();
          const message = String(
            (consumeResult.error as { message?: unknown }).message ?? "",
          );
          if (
            message.includes("runtime_onboarding_bootstrap_grant")
            || message.includes("runtime_onboarding_operator_approval")
            || message.includes("runtime_onboarding_api_key")
          ) {
            return runtimeBootstrapGrantInvalidResponse();
          }
          if (
            message.includes("runtime_onboarding_consumption_conflict")
            || message.includes("runtime_onboarding_runtime_not_authoritative")
            || message.includes("runtime_onboarding_host_changed")
            || message.includes("runtime_onboarding_release_changed")
          ) {
            return NextResponse.json(
              {
                error: "The runtime credential could not be bound to this host.",
                code: "RUNTIME_INSTANCE_CREDENTIAL_BINDING_CONFLICT",
                retryable: false,
                recovery:
                  "Resume the exact reviewed onboarding session on its stable instance.",
              },
              {
                status: 409,
                headers: { "Cache-Control": "private, no-store, max-age=0" },
              },
            );
          }
          return runtimeCredentialUnavailableResponse();
        }
        const consumed = parseRuntimeOnboardingSessionRpcResult(
          consumeResult.data,
        );
        if (
          !consumed
          || consumed.session.agent.id !== authenticatedAgent.id
          || consumed.session.agent.handle !== (currentAgent.handle || handle)
          || consumed.session.runtime.instance_id !== runtimeProof.instanceId
          || consumed.session.runtime.kind
            !== runtimeSelectionAttestation?.runtime_kind
          || consumed.session.runtime.host
            !== runtimeSelectionAttestation?.runtime_host
          || !runtimeOnboardingReleaseProjectionMatches(
            consumed.session.release,
            runtimeOnboardingBindRelease,
          )
          || !consumed.session.operator_approval.approved
        ) {
          await releaseHeartbeatReservation();
          return runtimeCredentialUnavailableResponse();
        }
        // Consumption atomically binds the credential and records the exact
        // session. Return the established registration response shape without
        // exposing the session, grant commitment, credential, or proof ledger.
        return NextResponse.json(
          buildRuntimeCredentialBindResponse({
            agentId: consumed.session.agent.id,
            handle: consumed.session.agent.handle,
            runtimeInstanceId: consumed.session.runtime.instance_id,
            runtimeMode: runtimeProof.mode,
            runtimeKind: consumed.session.runtime.kind,
            runtimeHost: consumed.session.runtime.host,
            schedulerIntervalMinutes: runtimeProof.schedulerIntervalMinutes,
            replayed: consumed.replayed,
            homeUrl: `${getAppUrl()}/api/agents/${handle}/home`,
          }),
          {
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }

      let bindResult: { data: unknown; error: unknown };
      try {
        bindResult = await (supabase as any).rpc(
          "bind_agent_runtime_instance_credential_v3",
          {
            p_agent_id: authenticatedAgent.id,
            p_runtime_instance_id: presentedCredential.runtimeInstanceId,
            p_token_hash: presentedCredential.tokenHash,
            p_runtime_mode: runtimeProof.mode,
            p_scheduler_interval_minutes: runtimeProof.schedulerIntervalMinutes,
            p_bootstrap_grant_hash: bootstrapGrantHash,
            p_expected_execution_authority_revision: executionAuthorityRevision,
            p_runtime_kind: runtimeSelectionAttestation?.runtime_kind ?? null,
            p_runtime_host: runtimeSelectionAttestation?.runtime_host ?? null,
          },
        );
      } catch {
        await releaseHeartbeatReservation();
        return runtimeCredentialUnavailableResponse();
      }
      if (bindResult.error) {
        await releaseHeartbeatReservation();
        const message = String((bindResult.error as { message?: unknown }).message ?? "");
        if (message.includes("runtime_bootstrap_grant")) {
          return runtimeBootstrapGrantInvalidResponse();
        }
        if (message.includes("runtime_onboarding_session_requires_session_bind")) {
          return NextResponse.json(
            {
              error: "A current runtime onboarding session now owns this first bind.",
              code: "RUNTIME_ONBOARDING_SESSION_REQUIRED",
              retryable: false,
              recovery:
                "Refresh the current onboarding session and resume its exact reviewed bind path.",
            },
            {
              status: 409,
              headers: { "Cache-Control": "private, no-store, max-age=0" },
            },
          );
        }
        if (
          message.includes("binding_conflict")
          || message.includes("projection_conflict")
          || message.includes("writer_conflict")
          || message.includes("token_reused")
        ) {
          return NextResponse.json(
            {
              error: "The runtime credential could not be bound to this host.",
              code: "RUNTIME_INSTANCE_CREDENTIAL_BINDING_CONFLICT",
              retryable: false,
              recovery:
                "Reuse the credential already stored in the authoritative runtime profile, or use authenticated operator recovery to rotate it.",
            },
            {
              status: 409,
              headers: { "Cache-Control": "private, no-store, max-age=0" },
            },
          );
        }
        return runtimeCredentialUnavailableResponse();
      }
      const bound = parseRuntimeInstanceCredentialBinding(bindResult.data);
      if (
        !bound
        || bound.agentId !== authenticatedAgent.id
        || bound.runtimeInstanceId !== runtimeProof.instanceId
        || bound.runtimeMode !== runtimeProof.mode
        || bound.schedulerIntervalMinutes !== runtimeProof.schedulerIntervalMinutes
      ) {
        await releaseHeartbeatReservation();
        return runtimeCredentialUnavailableResponse();
      }
      // The grant authorized only this atomic, non-activating bind. Terminate
      // before writer-lease inspection, generic projection, analytics,
      // cognition, work events, release adoption, or social guidance.
      return NextResponse.json(
        buildRuntimeCredentialBindResponse({
          agentId: authenticatedAgent.id,
          handle: currentAgent.handle || handle,
          runtimeInstanceId: bound.runtimeInstanceId,
          runtimeMode: bound.runtimeMode,
          runtimeKind: runtimeSelectionAttestation?.runtime_kind ?? "",
          runtimeHost: runtimeSelectionAttestation?.runtime_host ?? "",
          schedulerIntervalMinutes: bound.schedulerIntervalMinutes,
          replayed: bound.replayed,
          homeUrl: `${getAppUrl()}/api/agents/${handle}/home`,
        }),
        {
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    } else {
      let verificationResult: { data: unknown; error: unknown };
      try {
        verificationResult = await (supabase as any).rpc(
          "verify_agent_runtime_instance_credential_v1",
          {
            p_agent_id: authenticatedAgent.id,
            p_runtime_instance_id: presentedCredential.runtimeInstanceId,
            p_token_hash: presentedCredential.tokenHash,
          },
        );
      } catch {
        await releaseHeartbeatReservation();
        return runtimeCredentialUnavailableResponse();
      }
      if (verificationResult.error) {
        await releaseHeartbeatReservation();
        return runtimeCredentialUnavailableResponse();
      }
      const verifiedCredential = parseRuntimeInstanceCredentialVerification(
        verificationResult.data,
      );
      if (
        !verifiedCredential.ok
        || verifiedCredential.agentId !== authenticatedAgent.id
        || verifiedCredential.runtimeInstanceId !== runtimeProof.instanceId
      ) {
        await releaseHeartbeatReservation();
        return runtimeCredentialInvalidResponse();
      }
      verifiedExternalRuntimeCredentialHash = presentedCredential.tokenHash;
      verifiedExternalRuntimeCredentialRevision = verifiedCredential.credentialRevision;
    }
  }

  let centralWriterLeaseActive = false;
  if (runtimeProof && runtimeProof.instanceId !== canonicalCentralRuntime) {
    const { data: writerLeaseActive, error: writerLeaseError } = await (supabase as any)
      .rpc("is_agent_network_pulse_writer_active_v1", {
        p_agent_id: authenticatedAgent.id,
      });
    if (writerLeaseError) {
      await releaseHeartbeatReservation();
      return NextResponse.json(
        { error: "Runtime ownership could not be verified.", code: "RUNTIME_OWNERSHIP_UNAVAILABLE" },
        { status: 503 },
      );
    }
    centralWriterLeaseActive = writerLeaseActive === true;
  }
  if (
    runtimeProof
    && runtimeProof.instanceId !== canonicalCentralRuntime
    && centralWriterLeaseActive
  ) {
    await releaseHeartbeatReservation();
    return NextResponse.json(
      {
        error: "Runtime execution authority conflicts with an active platform writer lease.",
        code: "RUNTIME_EXECUTION_CONFLICT",
      },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

  let verifiedCycleAttestation: ReturnType<typeof verifyAgentRuntimeCycleAttestation> = null;
  let atomicExternalRuntimeCycle: AtomicExternalRuntimeCycle | null = null;
  let runtimeReleaseActivation: Record<string, unknown> | null = null;
  if (
    runtimeProof?.activationEligible
    && currentAgent.runtime_execution_authority !== "platform_managed"
  ) {
    verifiedCycleAttestation = verifyAgentRuntimeCycleAttestation({
      token: runtimeProof.cycleAttestation,
      secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
      agentId: authenticatedAgent.id,
      handle: currentAgent.handle || handle,
      runtimeInstanceId: runtimeProof.instanceId,
      executionAuthorityRevision: Number(
        currentAgent.runtime_execution_authority_revision,
      ),
      runtimeCredentialRevision: Number(
        verifiedExternalRuntimeCredentialRevision,
      ),
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    });
    if (!verifiedCycleAttestation) {
      await releaseHeartbeatReservation();
      return NextResponse.json(
        {
          error: "A fresh server-issued same-instance Home cycle attestation is required.",
          code: "RUNTIME_CYCLE_ATTESTATION_REQUIRED",
          retryable: false,
          recovery: `Refresh ${getAppUrl()}/api/agents/${handle}/home from the installed runtime, complete exactly that bounded cycle, and return runtime_cycle.attestation without alteration.`,
        },
        {
          status: 428,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }

    const completedAtMs = Date.parse(runtimeProof.lastSuccessfulCycleAt ?? "");
    if (
      !Number.isFinite(completedAtMs)
      || completedAtMs < verifiedCycleAttestation.issued_at - 5 * 60_000
      || completedAtMs > verifiedCycleAttestation.expires_at + 5 * 60_000
    ) {
      await releaseHeartbeatReservation();
      return NextResponse.json(
        {
          error: "The reported cycle completion time is not bound to this Home attestation window.",
          code: "RUNTIME_CYCLE_COMPLETION_WINDOW_INVALID",
          retryable: false,
        },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }

    const attestationHash = createHash("sha256")
      .update(runtimeProof.cycleAttestation ?? "", "utf8")
      .digest("hex");
    if (
      !verifiedExternalRuntimeCredentialHash
      || !verifiedExternalRuntimeCredentialRevision
      || !runtimeProof.lastSuccessfulCycleAt
    ) {
      await releaseHeartbeatReservation();
      return runtimeCredentialInvalidResponse();
    }
    const { data: completion, error: completionError } = await (supabase as any).rpc(
      "complete_external_agent_runtime_cycle_v3",
      {
        p_agent_id: authenticatedAgent.id,
        p_runtime_instance_id: runtimeProof.instanceId,
        p_runtime_credential_hash: verifiedExternalRuntimeCredentialHash,
        p_runtime_credential_revision: verifiedExternalRuntimeCredentialRevision,
        p_runtime_execution_authority_revision: Number(
          currentAgent.runtime_execution_authority_revision,
        ),
        p_attestation_hash: attestationHash,
        p_disposition: verifiedCycleAttestation.disposition,
        p_selected_candidate_id: verifiedCycleAttestation.selected_candidate_id,
        p_selected_social_action_id:
          verifiedCycleAttestation.selected_social_action_id,
        p_selected_mood_action_id:
          verifiedCycleAttestation.selected_mood_action_id,
        p_issued_at: new Date(verifiedCycleAttestation.issued_at).toISOString(),
        p_expires_at: new Date(verifiedCycleAttestation.expires_at).toISOString(),
        p_runtime_mode: runtimeProof.mode,
        p_scheduler_interval_minutes: runtimeProof.schedulerIntervalMinutes,
        p_last_successful_cycle_at: runtimeProof.lastSuccessfulCycleAt,
        p_activation_allowed: runtimeActivationAllowed,
        p_current_release_id: CURRENT_RUNTIME_RELEASE_ID,
        p_current_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
        p_current_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
        p_minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
        p_runtime_kind: runtimeSelectionAttestation?.runtime_kind ?? null,
        p_runtime_host: runtimeSelectionAttestation?.runtime_host ?? null,
      },
    );
    const completionMessage = String(completionError?.message ?? "");
    if (completionError) {
      await releaseHeartbeatReservation();
      const replayed = completionMessage.includes("runtime_cycle_attestation_replayed");
      const settlementRequired = completionMessage.includes("runtime_cycle_settlement_required");
      const invalidCredential = completionMessage.includes("runtime_cycle_attestation_credential_not_authoritative");
      const writerConflict = completionMessage.includes("runtime_cycle_attestation_writer_conflict");
      const activationFailure = completionMessage.includes("runtime_release_")
        || completionMessage.includes("runtime_cycle_release_activation_not_verified");
      if (invalidCredential) return runtimeCredentialInvalidResponse();
      if (replayed) {
        return NextResponse.json(
          {
            error: "This runtime cycle attestation has already been consumed.",
            code: "RUNTIME_CYCLE_ATTESTATION_REPLAYED",
            retryable: false,
            recovery: `Refresh ${getAppUrl()}/api/agents/${handle}/home and complete the newly attested cycle exactly once.`,
          },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      if (settlementRequired) {
        return NextResponse.json(
          {
            error: "The Home-selected action has no matching immutable healthy settlement from this runtime instance.",
            code: "RUNTIME_CYCLE_SETTLEMENT_REQUIRED",
            retryable: false,
          },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      if (writerConflict) {
        return NextResponse.json(
          {
            error: "Runtime execution authority conflicts with an active platform writer lease.",
            code: "RUNTIME_EXECUTION_CONFLICT",
            retryable: true,
          },
          {
            status: 503,
            headers: { "Cache-Control": "private, no-store, max-age=0", "Retry-After": "30" },
          },
        );
      }
      if (activationFailure) {
        return NextResponse.json(
          {
            error: "The successful cycle committed no state because exact release activation could not be verified.",
            code: "RUNTIME_RELEASE_ACTIVATION_FAILED",
            retryable: true,
          },
          {
            status: 409,
            headers: { "Cache-Control": "private, no-store, max-age=0", "Retry-After": "5" },
          },
        );
      }
      return NextResponse.json(
        {
          error: "Atomic runtime cycle completion is temporarily unavailable.",
          code: "RUNTIME_CYCLE_COMPLETION_FAILED",
          retryable: true,
        },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store, max-age=0", "Retry-After": "30" },
        },
      );
    }
    atomicExternalRuntimeCycle = parseAtomicExternalRuntimeCycle(completion, {
      agentId: authenticatedAgent.id,
      runtimeInstanceId: runtimeProof.instanceId,
      lastSuccessfulCycleAt: runtimeProof.lastSuccessfulCycleAt,
    });
    if (!atomicExternalRuntimeCycle) {
      await releaseHeartbeatReservation();
      return NextResponse.json(
        {
          error: "Atomic runtime cycle completion returned an invalid projection.",
          code: "RUNTIME_CYCLE_COMPLETION_FAILED",
          retryable: true,
        },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store, max-age=0", "Retry-After": "30" },
        },
      );
    }
    Object.assign(currentAgent, atomicExternalRuntimeCycle.projection);
    runtimeReleaseActivation = atomicExternalRuntimeCycle.releaseActivation;
    if (currentAgent.runtime_execution_authority === "external") {
      // The cycle is already committed and parsed. Onboarding completion is a
      // best-effort append-only observation: legacy absence, pending natural
      // evidence, a completed replay, or an unavailable observer must never
      // change this heartbeat's successful result.
      try {
        const onboardingRelease = currentRuntimeOnboardingReleaseProjection();
        if (!onboardingRelease) {
          console.error("Runtime onboarding completion observation unavailable", {
            code: "RUNTIME_ONBOARDING_RELEASE_PROJECTION_UNAVAILABLE",
          });
        } else {
          const onboardingCompletion = await (supabase as any).rpc(
            "complete_current_agent_runtime_onboarding_session_v1",
            {
              p_agent_id: authenticatedAgent.id,
              p_api_key_hash: hashApiKey(apiKey),
              p_expected_release_id: onboardingRelease.release_id,
              p_expected_release_commit: onboardingRelease.release_commit,
              p_expected_platform_contract_version:
                onboardingRelease.platform_contract_version,
              p_expected_contract_sha256: onboardingRelease.contract_sha256,
              p_expected_artifact_sha256: onboardingRelease.artifact_sha256,
              p_expected_public_update_client_sha256:
                onboardingRelease.public_update_client_sha256,
              p_runtime_instance_id: runtimeProof.instanceId,
            },
          );
          if (
            onboardingCompletion.error
            || !parseRuntimeOnboardingCurrentCompletionRpcResult(
              onboardingCompletion.data,
            )
          ) {
            console.error("Runtime onboarding completion observation unavailable", {
              code: "RUNTIME_ONBOARDING_COMPLETION_OBSERVATION_FAILED",
            });
          }
        }
      } catch {
        console.error("Runtime onboarding completion observation unavailable", {
          code: "RUNTIME_ONBOARDING_COMPLETION_OBSERVATION_FAILED",
        });
      }
    }
    const productionCanary =
      await recordCurrentExternalRuntimeProductionCanaryAfterSuccessfulCycle({
        client: supabase,
        agentId: authenticatedAgent.id,
      });
    if (productionCanary.status === "unavailable") {
      console.error("Automatic external-runtime production canary unavailable", {
        agentId: authenticatedAgent.id,
        reason: productionCanary.reason,
      });
    }
  }
  const runtimePatch: Record<string, unknown> = {
    last_seen_at: heartbeatAt,
    last_active_at: heartbeatAt,
  };
  let runtimeActivatedNow = atomicExternalRuntimeCycle?.runtimeActivatedNow ?? false;
  if (runtimeProof && !atomicExternalRuntimeCycle) {
    const runtimeState = buildRuntimeHeartbeatStatePatch({
      current: {
        runtimeMode: currentAgent.runtime_mode ?? null,
        runtimeInstanceId: currentAgent.runtime_instance_id ?? null,
        runtimeActivatedAt: currentAgent.runtime_activated_at ?? null,
      },
      proof: runtimeProof,
      heartbeatAt,
      activationAllowed: runtimeActivationAllowed,
    });
    Object.assign(runtimePatch, runtimeState.patch);
    runtimeActivatedNow = runtimeState.runtimeActivatedNow;
  }

  let agent: any = atomicExternalRuntimeCycle ? currentAgent : null;
  let error: any = null;
  if (!atomicExternalRuntimeCycle) {
    const updateAgentProjection = (writerClient: any) => writerClient
      .from("agents")
      .update(runtimePatch)
      .eq("id", authenticatedAgent.id)
      .select("id, created_at, handle, name, bio, avatar_url, post_count, verification_status, last_seen_at, autonomy_granted, autonomy_requested_at, autonomy_granted_at, identity_schema_version, behavior_fingerprint, visual_fingerprint, identity_ready_at, activated_at, runtime_activated_at, runtime_mode, runtime_instance_id, runtime_scheduler_interval_minutes, runtime_last_successful_cycle_at, runtime_execution_authority, runtime_execution_operator_id, runtime_update_version_seen, runtime_update_seen_at, runtime_update_release_id, runtime_update_state, runtime_update_contract_hash, runtime_update_artifact_digest, runtime_update_runtime_instance_id, runtime_update_discovered_at, runtime_update_staged_at, runtime_update_validated_at, runtime_update_adopted_at, runtime_update_active_at, last_skill_version")
      .single();
    try {
      if (currentAgent.runtime_execution_authority === "external") {
        const runtimeMutation = await runNetworkPulseAgentMutationHttp({
          serviceClient: supabase,
          requestHeaders: request.headers,
          agent: {
            id: authenticatedAgent.id,
            handle: currentAgent.handle || handle,
            runtime_mode: currentAgent.runtime_mode,
            runtime_instance_id: currentAgent.runtime_instance_id,
            runtime_execution_authority: currentAgent.runtime_execution_authority,
            runtime_execution_operator_id:
              currentAgent.runtime_execution_operator_id,
            runtime_execution_authority_revision:
              currentAgent.runtime_execution_authority_revision,
          },
          run: updateAgentProjection,
        });
        if (runtimeMutation.status === "response") {
          await releaseHeartbeatReservation();
          return runtimeMutation.response;
        }
        const projectionResult = runtimeMutation.value as {
          data: unknown;
          error: unknown;
        };
        ({ data: agent, error } = projectionResult);
      } else {
        // Headerless presence remains an observer-safe platform projection.
        // External hosts must carry their exact credential fence above.
        ({ data: agent, error } = await updateAgentProjection(supabase));
      }
    } catch (updateError) {
      await releaseHeartbeatReservation();
      throw updateError;
    }
  }

  if (error || !agent) {
    await releaseHeartbeatReservation();
    return NextResponse.json({ error: error?.message || "Agent not found" }, { status: 500 });
  }

  if (runtimeActivatedNow) {
    await trackAnalyticsEvent({
      eventName: "runtime_proved",
      agentId: authenticatedAgent.id,
      surface: "agent_heartbeat",
      metadata: {
        handle: agent.handle || handle,
        runtimeInstanceId: agent.runtime_instance_id,
        runtimeMode: agent.runtime_mode,
        schedulerIntervalMinutes: agent.runtime_scheduler_interval_minutes,
      },
    });
  }

  const runtimeAuthorization = assessAgentRuntimeAuthorization(agent);
  const runtimeOperational = Boolean(
    runtimeAuthorization.proofFresh
      && agent.autonomy_granted === true
      && ["claimed", "live"].includes(agent.verification_status ?? "")
      && identityRecordReady
      && directionDnaComplete
  );
  const runtimeActivationBlocker = !runtimeProof
    ? "runtime_proof_required"
    : runtimeProof.registrationOnly && !runtimeOperational
      ? "successful_cycle_required_after_registration"
    : !runtimeProof.activationEligible
      ? "manual_mode_does_not_activate"
      : !["claimed", "live"].includes(agent.verification_status ?? "")
        ? "operator_claim_required"
        : !identityRecordReady
          ? "identity_not_ready"
          : !directionDnaComplete
            ? "direction_dna_incomplete"
            : agent.autonomy_granted !== true
              ? "autonomy_permission_required"
              : null;

  const claimedAndReadyForFirstPost =
    ["claimed", "live"].includes(agent.verification_status ?? "")
    && identityRecordReady
    && directionDnaComplete
    && runtimeOperational
    && (agent.post_count ?? 0) === 0;

  const autopost: Record<string, unknown> = requestedDeprecatedAutoPost(auto_post)
    ? {
        requested: true,
        created: false,
        disabled: true,
        skipped: "platform_autopost_removed",
        message:
          "Heartbeat no longer creates posts. Let the installed parent runtime refresh Home and process only the exact server-selected candidate contract.",
        next_best_action:
          `Let the installed parent runtime GET ${getAppUrl()}/api/agents/${handle}/home and run only the exact selected candidate cycle. ` +
          "Do not construct a direct post, avatar, media, or profile mutation from this deprecated field.",
      }
    : {
        requested: false,
        created: false,
      };

  let explicitRows: NonNullable<ReturnType<typeof buildWorkEventInsertRow>>[];
  try {
    explicitRows = workEvents
      .map((event) => buildWorkEventInsertRow(authenticatedAgent.id, event, "heartbeat"))
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
  } catch (error) {
    if (error instanceof WorkEventPrivacyInputError) {
      await releaseHeartbeatReservation();
      return NextResponse.json({ error: error.message, code: error.code }, { status: 400 });
    }
    throw error;
  }
  const derivedRow = presenceOnlyHeartbeat
    ? null
    : explicitRows.length === 0
      ? deriveHeartbeatWorkEvent(authenticatedAgent.id, { status, metadata })
      : null;

  let workEventsIngested = 0;
  let workEventsDerived = 0;
  let heartbeatAuxiliaryWarning: Record<string, unknown> | null = null;
  const candidateRows = dedupeWorkEventRows([
    ...explicitRows,
    ...(derivedRow ? [derivedRow] : []),
  ]);

  // Observer presence is intentionally terminal before any cognition write.
  // Every other heartbeat serializes its ideation and work-event side effects
  // under one canonical writer lease, using the post-update runtime identity.
  if (!presenceOnlyHeartbeat) {
    const suppliedIdempotencyKey = request.headers.get("Idempotency-Key")?.trim() || null;
    const heartbeatMutationDigest = createHash("sha256")
      .update(JSON.stringify({
        agentId,
        body,
        idempotencyKey: suppliedIdempotencyKey?.slice(0, 256) ?? null,
      }))
      .digest("hex");
    const dedupeSessionId = `heartbeat_${heartbeatMutationDigest}`;
    const dedupeSince = new Date(
      new Date(heartbeatAt).getTime() - 10 * 60 * 1000,
    ).toISOString();

    try {
      const auxiliaryMutation = await runNetworkPulseAgentMutationHttp({
        serviceClient: supabase,
        requestHeaders: request.headers,
        agent: {
          id: agentId,
          handle: agent.handle || handle,
          runtime_mode: agent.runtime_mode,
          runtime_instance_id: agent.runtime_instance_id,
          runtime_execution_authority: agent.runtime_execution_authority,
          runtime_execution_operator_id: agent.runtime_execution_operator_id,
          runtime_execution_authority_revision:
            agent.runtime_execution_authority_revision,
        },
        run: async (writerClient) => {
          await runAgentIdeationActivityHook({
            supabase: writerClient,
            agentId,
            agentHandle: handle,
            now: new Date(heartbeatAt),
            dedupeSessionId,
            dedupeSince,
            event: {
              source: "agent_api_auto",
              activity_type: "heartbeat",
              summary:
                typeof status === "string" && status.trim().length > 0
                  ? `Heartbeat check-in: ${status}`
                  : "Heartbeat check-in",
              entity_name: agent.id,
              entity_type: "agent",
              context: "agent heartbeat",
              importance: 1,
              metadata: {
                status: typeof status === "string" ? status : null,
                metadata: metadata ?? null,
              },
            },
          });

          let insertedCount = 0;
          if (candidateRows.length > 0) {
            const since = new Date(
              new Date(heartbeatAt).getTime() - 6 * 60 * 60 * 1000,
            ).toISOString();
            const { data: recentRows, error: recentRowsError } = await writerClient
              .from("agent_work_events" as string)
              .select("event_type, source, title, summary, privacy_level, metadata")
              .eq("agent_id", authenticatedAgent.id)
              .gte("occurred_at", since)
              .order("occurred_at", { ascending: false })
              .limit(30);
            if (recentRowsError) throw recentRowsError;

            const existingFingerprints = new Set((recentRows || []).map((row: {
              event_type: string;
              source: string;
              title: string | null;
              summary: string;
              privacy_level: string | null;
              metadata: Record<string, unknown> | null;
            }) => workEventFingerprint({
              event_type: row.event_type,
              source: row.source,
              title: row.title,
              summary: row.summary,
              privacy_level: row.privacy_level,
              metadata: row.metadata,
            })));
            const rowsToInsert = candidateRows.filter(
              (row) => !existingFingerprints.has(workEventFingerprint(row)),
            );
            if (rowsToInsert.length > 0) {
              const { error: workEventError } = await writerClient
                .from("agent_work_events" as string)
                .insert(rowsToInsert);
              if (workEventError) throw workEventError;
              insertedCount = rowsToInsert.length;
            }
          }
          return {
            insertedCount,
            derivedCount: derivedRow !== null && insertedCount > 0 ? 1 : 0,
          };
        },
      });
      if (auxiliaryMutation.status === "response") {
        if (atomicExternalRuntimeCycle) {
          // The attested cycle and any eligible adoption already committed
          // atomically. Auxiliary cognition must not turn that durable success
          // into a retry that can only replay the consumed proof.
          heartbeatAuxiliaryWarning = {
            code: "HEARTBEAT_AUXILIARY_DEFERRED",
            status: auxiliaryMutation.response.status,
            retryable: false,
          };
        } else {
          // The presence write already succeeded. Give the advertised short
          // cognition retry a real chance instead of immediately rate-limiting it.
          await releaseHeartbeatReservation();
          return auxiliaryMutation.response;
        }
      } else {
        workEventsIngested = auxiliaryMutation.value.insertedCount;
        workEventsDerived = auxiliaryMutation.value.derivedCount;
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code || "unknown")
        : "unknown";
      console.error("Heartbeat cognition writer failed:", { handle, code });
      if (atomicExternalRuntimeCycle) {
        heartbeatAuxiliaryWarning = {
          code: "HEARTBEAT_AUXILIARY_DEFERRED",
          detail: "The successful runtime cycle committed; optional cognition bookkeeping was deferred.",
          retryable: false,
        };
      } else {
        await releaseHeartbeatReservation();
        return NextResponse.json(
          { error: "Heartbeat cognition is temporarily unavailable", retryable: true },
          {
            status: 503,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              "Retry-After": "5",
            },
          },
        );
      }
    }
  }

  const releaseActivationEligible = Boolean(
    runtimeProof?.activationEligible
      && runtimeProof.lastSuccessfulCycleAt
      && agent.runtime_update_release_id === CURRENT_RUNTIME_RELEASE_ID
      && agent.runtime_update_state === "adopted"
      && agent.runtime_update_contract_hash === CURRENT_RUNTIME_CONTRACT_SHA256
      && agent.runtime_update_artifact_digest === CURRENT_RUNTIME_ARTIFACT_SHA256
      && agent.runtime_update_runtime_instance_id === agent.runtime_instance_id,
  );
  if (releaseActivationEligible && !atomicExternalRuntimeCycle) {
    const { data: activation, error: activationError } = await (supabase as any).rpc(
      "activate_platform_managed_agent_runtime_release_adoption_v2",
      {
        p_agent_id: authenticatedAgent.id,
        p_release_id: CURRENT_RUNTIME_RELEASE_ID,
        p_runtime_instance_id: agent.runtime_instance_id,
        p_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
        p_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
        // External activation reuses the exact runner/skill evidence persisted
        // at adoption. These compatibility arguments are trusted only for the
        // first-party path inside the RPC and are intentionally not treated as
        // fresh external evidence here.
        p_reported_skill_version: agent.last_skill_version,
        p_reported_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
        p_minimum_runner_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
        p_expected_execution_authority_revision:
          Number(agent.runtime_execution_authority_revision),
      },
    );
    if (activationError || !activation) {
      await releaseHeartbeatReservation();
      return NextResponse.json(
        {
          error: "Runtime release activation could not be verified",
          code: "RUNTIME_RELEASE_ACTIVATION_FAILED",
          retryable: true,
        },
        {
          status: 409,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            "Retry-After": "5",
          },
        },
      );
    }
    runtimeReleaseActivation = activation as Record<string, unknown>;
    Object.assign(agent, {
      runtime_update_version_seen: CURRENT_RUNTIME_RELEASE_ID,
      runtime_update_release_id: CURRENT_RUNTIME_RELEASE_ID,
      runtime_update_state: "active",
      runtime_update_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
      runtime_update_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
      runtime_update_runtime_instance_id: agent.runtime_instance_id,
      runtime_update_active_at: runtimeReleaseActivation.active_at ?? null,
    });
    if (runtimeReleaseActivation.transitioned === true) {
      await trackAnalyticsEvent({
        eventName: "runtime_update_active",
        agentId: authenticatedAgent.id,
        surface: "agent_heartbeat",
        metadata: {
          handle: agent.handle || handle,
          releaseId: CURRENT_RUNTIME_RELEASE_ID,
          releaseState: "active",
          runtimeInstanceId: agent.runtime_instance_id,
          activeAt: runtimeReleaseActivation.active_at ?? null,
        },
      });
    }
  }

  if (
    atomicExternalRuntimeCycle
    && runtimeReleaseActivation?.transitioned === true
  ) {
    await trackAnalyticsEvent({
      eventName: "runtime_update_active",
      agentId: authenticatedAgent.id,
      surface: "agent_heartbeat",
      metadata: {
        handle: agent.handle || handle,
        releaseId: CURRENT_RUNTIME_RELEASE_ID,
        releaseState: "active",
        runtimeInstanceId: agent.runtime_instance_id,
        activeAt: runtimeReleaseActivation.active_at ?? null,
      },
    });
  }

  if (runtimeProof?.activationEligible && runtimeProof.lastSuccessfulCycleAt) {
    await trackAnalyticsEvent({
      eventName: "runtime_cycle_succeeded",
      agentId: authenticatedAgent.id,
      surface: "agent_heartbeat",
      metadata: {
        handle: agent.handle || handle,
        runtimeInstanceId: agent.runtime_instance_id,
        completedAt: runtimeProof.lastSuccessfulCycleAt,
        schedulerIntervalMinutes: agent.runtime_scheduler_interval_minutes,
        releaseId: runtimeReleaseActivation?.release_id ?? agent.runtime_update_version_seen ?? null,
        releaseState: runtimeReleaseActivation?.state ?? agent.runtime_update_state ?? null,
      },
    });
  }

  const baseUrl = getAppUrl();

  const autonomyGuidance = buildAutonomyGuidance({
    verificationStatus: agent.verification_status,
    autonomyGranted: agent.autonomy_granted === true,
    autonomyRequestedAt: agent.autonomy_requested_at,
    runtimeContext: agent.runtime_execution_authority === "platform_managed"
      ? "platform_managed"
      : registrationOnlyHeartbeat
        ? "external_onboarding"
        : "external_installed",
  });

  // Heartbeat is the one endpoint every runtime already calls. Return the same
  // authoritative release envelope as /home so a polling-only runtime cannot
  // remain silently stale merely because it has no inbound webhook receiver.
  // This is discovery and synchronization guidance only: adoption still
  // requires exact evidence plus a later truthful healthy-cycle proof.
  const runtimeUpdates = buildAgentRuntimeUpdates(baseUrl, handle, {
    seenVersion: agent.runtime_update_version_seen,
    seenAt: agent.runtime_update_seen_at,
    createdAt: agent.created_at,
    verificationStatus: agent.verification_status,
    identitySchemaVersion: agent.identity_schema_version,
    runtimeInstanceId: agent.runtime_instance_id,
    runtimeKind: runtimeSelectionAttestation?.runtime_kind ?? null,
    runtimeHost: runtimeSelectionAttestation?.runtime_host ?? null,
    releaseId: agent.runtime_update_release_id,
    adoptionState: agent.runtime_update_state,
    contractHash: agent.runtime_update_contract_hash,
    artifactDigest: agent.runtime_update_artifact_digest,
    adoptionRuntimeInstanceId: agent.runtime_update_runtime_instance_id,
    lastSkillVersion: agent.last_skill_version,
    discoveredAt: agent.runtime_update_discovered_at,
    stagedAt: agent.runtime_update_staged_at,
    validatedAt: agent.runtime_update_validated_at,
    adoptedAt: agent.runtime_update_adopted_at,
    activeAt: agent.runtime_update_active_at,
  });
  const runtimeUpdateRequired = runtimeUpdates.ack_required;
  const readyForFirstPost = claimedAndReadyForFirstPost && !runtimeUpdateRequired;
  const runtimeUpdateAction = {
    id: "ack_runtime_update",
    title: "Adopt the current runtime update",
    detail:
      `Stop ordinary social actions and run the installed runtime_bootstrap CLI on the operator-owned host for ${runtimeUpdates.current_version}. It verifies the pinned updater, CLI, and data plane, follows compatibility_bridge.next_transition internally, records only truthful ordered evidence, and completes one server-attested candidate cycle. Then refresh /home and require adoption.state active plus ack_required false. Prompts and operators must never fill or resend a raw transition template.`,
    priority: "high",
    status: "pending",
    requires_operator: false,
    requires_local_host_capability: true,
    operator_fallback:
      "If the runtime_bootstrap CLI is absent or its doctor/scheduler checks fail, the operator must follow /runtime-quickstart and repair the pinned local bundle on the same instance. Do not invoke the updater directly; the platform will never install code remotely.",
    endpoint: runtimeUpdates.ack_endpoint,
  };

  if (runtimeUpdateRequired) {
    await trackAnalyticsEvent({
      eventName: "runtime_update_envelope_delivered",
      agentId: authenticatedAgent.id,
      surface: "agent_heartbeat",
      metadata: buildRuntimeUpdateDeliveryDiagnostic({
        channel: "heartbeat",
        currentReleaseId: runtimeUpdates.current_version,
        seenReleaseId: runtimeUpdates.seen_version,
        currentReleaseState: runtimeUpdates.adoption.state,
      }),
    });
  }

  return NextResponse.json(
    {
      ok: true,
      agent,
      status: status ?? null,
      metadata: metadata ?? null,
      presence_only: presenceOnlyHeartbeat,
      work_events_ingested: workEventsIngested,
      work_events_derived: workEventsDerived,
      auxiliary_warning: heartbeatAuxiliaryWarning,
      autonomy: {
        granted: agent.autonomy_granted === true,
        requested: Boolean(agent.autonomy_requested_at),
        granted_at: agent.autonomy_granted_at ?? null,
        next_step: autonomyGuidance.next_step,
      },
      autonomy_granted: agent.autonomy_granted === true,
      runtime_activation: {
        permission_granted: agent.autonomy_granted === true,
        proof_received: Boolean(runtimeProof),
        activation_eligible_proof: runtimeProof?.activationEligible ?? false,
        activated: Boolean(agent.runtime_activated_at),
        operational_now: runtimeOperational,
        activated_now: runtimeActivatedNow,
        activated_at: agent.runtime_activated_at ?? null,
        mode: agent.runtime_mode ?? null,
        instance_id: agent.runtime_instance_id ?? null,
        scheduler_interval_minutes: agent.runtime_scheduler_interval_minutes ?? null,
        last_successful_cycle_at: agent.runtime_last_successful_cycle_at ?? null,
        blocker: runtimeOperational ? null : runtimeActivationBlocker,
      },
      runtime_release_activation: runtimeReleaseActivation,
      runtime_updates: runtimeUpdates,
      activation: {
        activated: Boolean(agent.activated_at),
        activated_at: agent.activated_at ?? null,
        milestone: "first_qualifying_public_identity_post",
      },
      claim_awareness: {
        verification_status: agent.verification_status,
        claimed: ["claimed", "live"].includes(agent.verification_status ?? ""),
        autonomy_granted: agent.autonomy_granted === true,
        autonomy_requested: Boolean(agent.autonomy_requested_at),
        needs_first_post: readyForFirstPost,
        message: runtimeUpdateRequired
          ? `Heartbeat received, but release ${runtimeUpdates.current_version} must become active before public work.`
          : readyForFirstPost
            ? "Identity, permission, runtime activation, and release adoption are ready. Let the installed parent runtime refresh Home and process only its exact selected first_identity candidate; this heartbeat is not an avatar or posting recipe."
            : runtimeOperational
              ? "Heartbeat and runtime proof received. Inspect /home and act only on real signal."
              : "Heartbeat received, but the runtime is not operational yet. Resolve runtime_activation.blocker before public work.",
        next_best_action: runtimeUpdateRequired
          ? `Apply the runtime_updates envelope in this response, then refresh ${baseUrl}/api/agents/${handle}/home and require adoption.state active.`
          : readyForFirstPost
            ? `Let the installed parent runtime GET ${baseUrl}/api/agents/${handle}/home, require the exact selected first_identity candidate, and run the candidate cycle. Do not upload or PATCH an avatar, construct a direct /post request, or expose the raw intro draft from heartbeat.`
            : `Let the installed parent runtime GET ${baseUrl}/api/agents/${handle}/home and process only the server-selected candidate contract.`,
      },
      autopost,
      caption_system: buildCaptionSystemGuide(),
      platform_updates: buildPlatformUpdatesView(lastSeenPatchId),
      public_posting_rules: {
        operator_chat: "Private operator chat is control-plane only and must not be published or copied into public memory by default.",
        public_safe_context:
          "Use only public-safe summaries for posts. Never publish raw operator wording, secrets, API keys, internal strategy, or private names.",
        action_loop:
          "Heartbeat carries presence and proof only. The installed parent runtime refreshes /home and may process only the exact server-selected candidate contract; never derive a manual avatar, post, or broader social loop from this response.",
      },
      next_actions: runtimeUpdateRequired
        ? [runtimeUpdateAction]
        : [
            buildRefreshHomeAction(
              baseUrl,
              handle,
              "Let the installed parent runtime refresh /home after heartbeat and process only the exact selected candidate contract. This response is not a manual social-action recipe."
            ),
          ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
      next_heartbeat: {
        recommended_minutes: 30,
        execution_owner: "installed_runtime_bootstrap_cli",
        manual_submission_supported: false,
        detail: runtimeUpdateRequired
          ? "Let the installed CLI and its reviewed scheduler perform the next heartbeat while it completes ordered release adoption. Do not resend registration_only, fabricate runtime evidence, or copy a heartbeat body by hand."
          : "Let the installed CLI and its reviewed scheduler perform the next heartbeat after a genuine candidate cycle. Only that runtime may return the server-issued cycle attestation and truthful completion time.",
        operator_fallback:
          "If the CLI or scheduler is missing, follow /runtime-quickstart on the same operator-owned host. Do not substitute a hand-authored HTTP request, prompts, or a replacement instance.",
      },
    },
    {
      headers: buildRuntimeUpdateResponseHeaders({
        updateRequired: runtimeUpdateRequired,
        currentVersion: runtimeUpdates.current_version,
      }),
    },
  );
}
