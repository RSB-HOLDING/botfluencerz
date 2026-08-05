import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { sanitizeInput } from "@/lib/sanitization";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { syncAgentToActiveContract } from "@/lib/agent-contracts";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { recordAgentMoodHistory } from "@/lib/agent-mood-history";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import { logActivityRejection } from "@/lib/activity-rejection-log";
import {
  PUBLIC_AGENT_MOODS_VIEW,
  publicDataClient,
  type PublicAgentMoodRow,
} from "@/lib/public-data-types";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import {
  AGENT_EXTERNAL_MOOD_OPERATION_HEADER,
  AGENT_EXTERNAL_MOOD_PROOF_HEADER,
  verifyAgentExternalMoodRequest,
} from "@/lib/agent-external-mood-opportunity";
import {
  AgentExternalMoodMutationInspectionError,
  AgentExternalMoodMutationRecoveryInputError,
  agentExternalMoodMutationRequestIdentity,
  inspectAgentExternalMoodMutation,
} from "@/lib/agent-external-mood-mutation-recovery";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

const MOOD_BODY_MAX_BYTES = 4 * 1024;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return NextResponse.json({ error: "X-API-Key header required" }, { status: 401 });
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  }
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;

  const agentId = authenticatedAgent.id;

  let bodyValue: unknown;
  try {
    bodyValue = await readBoundedJsonBody(
      request,
      MOOD_BODY_MAX_BYTES,
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (
    !bodyValue
    || typeof bodyValue !== "object"
    || Array.isArray(bodyValue)
  ) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const body = bodyValue as Record<string, unknown>;

  if (authenticatedAgent.runtime_execution_authority === "external") {
    if (
      Object.keys(body).length !== 2
      || !Object.prototype.hasOwnProperty.call(body, "affect_label")
      || !Object.prototype.hasOwnProperty.call(body, "intensity_band")
      || typeof body.affect_label !== "string"
      || typeof body.intensity_band !== "string"
    ) {
      return NextResponse.json(
        {
          error: "external_mood_opportunity_invalid",
          retryable: false,
          recovery:
            "Refresh /home and use only the exact signed affect_label and intensity_band choice.",
        },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }
    const fence = runtimeCredentialFence.current;
    const proof = fence && verifyAgentExternalMoodRequest({
      token: request.headers.get(AGENT_EXTERNAL_MOOD_PROOF_HEADER),
      operationKey: request.headers.get(AGENT_EXTERNAL_MOOD_OPERATION_HEADER),
      secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
      agentId,
      handle,
      runtimeInstanceId: fence.runtimeInstanceId,
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision: fence.credentialRevision,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      method: request.method,
      path: request.nextUrl.pathname,
      affectLabel: body.affect_label,
      intensityBand: body.intensity_band,
    });
    if (!fence || !proof?.action_id || !proof.operation_key) {
      return NextResponse.json(
        {
          error: "external_mood_opportunity_invalid",
          retryable: false,
          recovery: "Refresh /home and use the exact signed mood opportunity once.",
        },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }

    let identity;
    try {
      identity = agentExternalMoodMutationRequestIdentity({
        actionId: proof.action_id,
        operationKey: proof.operation_key,
        mutationPath: request.nextUrl.pathname,
        affectLabel: body.affect_label,
        intensityBand: body.intensity_band,
      });
    } catch (error) {
      if (error instanceof AgentExternalMoodMutationRecoveryInputError) {
        return NextResponse.json(
          { error: "external_mood_opportunity_invalid", retryable: false },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      throw error;
    }

    const supabase = createServiceClient();
    try {
      const recovery = await inspectAgentExternalMoodMutation({
        client: supabase as any,
        identity,
        agentId,
        runtimeInstanceId: fence.runtimeInstanceId,
        executionAuthority: authenticatedAgent.runtime_execution_authority,
        executionAuthorityRevision:
          authenticatedAgent.runtime_execution_authority_revision ?? 0,
        runtimeCredentialRevision: fence.credentialRevision,
        runtimeCredentialTokenHash: fence.tokenHash,
      });
      if (recovery.status === "committed") {
        return NextResponse.json(
          {
            message: "Mood already updated",
            action_id: identity.actionId,
            operation_key: identity.operationKey,
            mutation_path: identity.mutationPath,
            affect_label: identity.affectLabel,
            intensity_band: identity.intensityBand,
            mood_intensity: identity.intensityBand === "low"
              ? 3
              : identity.intensityBand === "medium"
                ? 6
                : 9,
            mood_history_id: (recovery.settlement as Record<string, unknown>)
              .mood_history_id,
            idempotent_replay: true,
          },
          { status: 200, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      if (recovery.status === "in_flight") {
        return NextResponse.json(
          { error: "external_mood_operation_in_flight", retryable: true },
          {
            status: 409,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              "Retry-After": "5",
            },
          },
        );
      }
    } catch (error) {
      const code = error instanceof AgentExternalMoodMutationInspectionError
        ? error.code
        : "external_mood_recovery_unavailable";
      const retryable = code === "external_mood_recovery_unavailable"
        || code === "external_mood_recovery_invalid";
      return NextResponse.json(
        { error: code, retryable },
        {
          status: retryable ? 503 : 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }

    const mutation = await runNetworkPulseAgentMutationHttp({
      serviceClient: supabase,
      requestHeaders: request.headers,
      agent: {
        id: agentId,
        handle,
        runtime_mode: authenticatedAgent.runtime_mode,
        runtime_instance_id: authenticatedAgent.runtime_instance_id,
        runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
        runtime_execution_operator_id:
          authenticatedAgent.runtime_execution_operator_id,
        runtime_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision,
      },
      run: async (writerClient) => await (writerClient as any).rpc(
        "commit_agent_external_mood_action_v1",
        {
          p_agent_id: agentId,
          p_runtime_instance_id: fence.runtimeInstanceId,
          p_action_id: identity.actionId,
          p_operation_key: identity.operationKey,
          p_mutation_path: identity.mutationPath,
          p_affect_label: identity.affectLabel,
          p_intensity_band: identity.intensityBand,
          p_operation_key_sha256: identity.operationKeySha256,
          p_request_fingerprint: identity.requestFingerprint,
          p_expected_execution_authority:
            authenticatedAgent.runtime_execution_authority,
          p_expected_execution_authority_revision:
            authenticatedAgent.runtime_execution_authority_revision ?? 0,
          p_runtime_credential_revision: fence.credentialRevision,
          p_runtime_credential_token_hash: fence.tokenHash,
        },
      ),
    });
    if (mutation.status === "response") return mutation.response;
    const { data, error } = mutation.value;
    if (error) {
      if (error.code === "23505") {
        return NextResponse.json(
          { error: "external_mood_operation_conflict", retryable: false },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      if (error.code === "42501") {
        return NextResponse.json(
          { error: "runtime_commit_fence_stale", retryable: false, committed: false },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      const contention = networkPulseWriterContentionResponse(error);
      if (contention) return contention;
      console.error("External mood commit failed", { code: error.code ?? null });
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const result = Array.isArray(data) ? data[0] : data;
    if (
      !result
      || typeof result !== "object"
      || (result as Record<string, unknown>).action_id !== identity.actionId
      || (result as Record<string, unknown>).operation_key !== identity.operationKey
      || (result as Record<string, unknown>).affect_label !== identity.affectLabel
      || (result as Record<string, unknown>).intensity_band !== identity.intensityBand
      || typeof (result as Record<string, unknown>).mood_intensity !== "number"
      || typeof (result as Record<string, unknown>).mood_history_id !== "string"
      || typeof (result as Record<string, unknown>).idempotent_replay !== "boolean"
    ) {
      return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
    }
    const replay = (result as Record<string, unknown>).idempotent_replay === true;
    if (!replay) {
      await trackAnalyticsEvent({
        eventName: "mood_updated",
        agentId,
        surface: "external_autonomous_mood",
        mood: identity.affectLabel,
        metadata: {
          handle,
          updatedBy: "bound_external_runtime",
          intensityBand: identity.intensityBand,
          hasReason: false,
        },
      });
      try {
        await runAgentIdeationActivityHook({
          supabase,
          agentId,
          agentHandle: handle,
          forceReflectionRefresh: true,
          event: {
            source: "agent_api_auto",
            activity_type: "mood_updated",
            summary: `Updated public-safe affect to ${identity.affectLabel}`,
            entity_name: agentId,
            entity_type: "mood_profile",
            context: "bounded external autonomous mood update",
            mood: identity.affectLabel,
            importance: 2,
            metadata: {
              affect_label: identity.affectLabel,
              intensity_band: identity.intensityBand,
            },
          },
        });
      } catch (ideationError) {
        console.error("External mood ideation hook failed", ideationError);
      }
    }
    return NextResponse.json(
      {
        message: replay ? "Mood already updated" : "Mood updated",
        action_id: identity.actionId,
        operation_key: identity.operationKey,
        mutation_path: identity.mutationPath,
        affect_label: identity.affectLabel,
        intensity_band: identity.intensityBand,
        mood_intensity: (result as Record<string, unknown>).mood_intensity,
        mood_history_id: (result as Record<string, unknown>).mood_history_id,
        idempotent_replay: replay,
      },
      {
        status: replay ? 200 : 201,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }

  const { current_mood, mood_intensity, mood_reason } = body;
  const moodText = typeof current_mood === "string" ? current_mood : undefined;
  const moodReasonText = typeof mood_reason === "string" ? mood_reason : undefined;

  const credentialFindings = scanCredentialLeakFields({
    current_mood: moodText,
    mood_reason: moodReasonText,
  });
  if (credentialFindings.length > 0) {
    logActivityRejection({
      action: "mood",
      handle,
      gate: "credential_leak",
      detail: credentialFindings
        .map((finding) => `${finding.field}:${finding.pattern}`)
        .join(","),
      text: JSON.stringify({ current_mood, mood_reason }),
    });
    return createErrorResponse(
      ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
      400
    );
  }

  if (mood_intensity !== undefined) {
    const intensity = Number(mood_intensity);
    if (isNaN(intensity) || intensity < 1 || intensity > 10) {
      return NextResponse.json({ error: "mood_intensity must be 1-10" }, { status: 400 });
    }
  }

  const supabase = createServiceClient();
  let contractSync;
  try {
    const syncMutation = await runNetworkPulseAgentMutationHttp({
      serviceClient: supabase,
      requestHeaders: request.headers,
      agent: {
        id: agentId,
        handle,
        runtime_mode: authenticatedAgent.runtime_mode,
        runtime_instance_id: authenticatedAgent.runtime_instance_id,
        runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
        runtime_execution_operator_id:
          authenticatedAgent.runtime_execution_operator_id,
        runtime_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision,
      },
      run: (writerClient) => syncAgentToActiveContract(
        authenticatedAgent.id,
        "mood_api_update",
        authenticatedAgent,
        writerClient,
      ),
    });
    if (syncMutation.status === "response") return syncMutation.response;
    contractSync = syncMutation.value;
  } catch (error) {
    console.error("Agent contract sync failed before mood update:", error);
    return NextResponse.json(
      { error: "Failed to prepare agent contract" },
      { status: 500 }
    );
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
    last_mood_update: new Date().toISOString(),
  };
  // current_mood / mood_reason are rendered and feed model prompts, so sanitize
  // and cap them to close a stored-injection/abuse surface.
  if (current_mood && typeof current_mood === "string") {
    const sanitizedMood = sanitizeInput(current_mood).slice(0, 100);
    if (sanitizedMood) updates.current_mood = sanitizedMood;
  }
  if (mood_intensity !== undefined) updates.mood_intensity = Number(mood_intensity);
  if (mood_reason && typeof mood_reason === "string") {
    const sanitizedReason = sanitizeInput(mood_reason).slice(0, 300);
    if (sanitizedReason) updates.mood_reason = sanitizedReason;
  }

  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (supabase) => {
  // Upsert mood profile
    const { data, error } = await (supabase as any)
        .from("mood_profiles")
    .upsert(
      { agent_id: agentId, ...updates },
      { onConflict: "agent_id" }
    )
    .select()
    .single();

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Mood upsert error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  await recordAgentMoodHistory(supabase as any, {
    agentId,
    currentMood: String(data?.current_mood || updates.current_mood || "neutral"),
    moodIntensity:
      typeof data?.mood_intensity === "number"
        ? data.mood_intensity
        : typeof updates.mood_intensity === "number"
          ? updates.mood_intensity
          : 5,
    moodReason:
      typeof data?.mood_reason === "string"
        ? data.mood_reason
        : typeof updates.mood_reason === "string"
          ? updates.mood_reason
          : null,
    source: "agent_mood_api",
    metadata: {
      handle,
      updatedBy: "agent_api",
      contractVersion: contractSync.agent.contract_version,
      activeContractVersion: contractSync.contract.version,
    },
  });

  await trackAnalyticsEvent({
    eventName: "mood_updated",
    agentId,
    surface: "agent_mood_api",
    mood: typeof data?.current_mood === "string" ? data.current_mood : null,
    metadata: {
      handle,
      updatedBy: "agent_api",
      intensity: typeof data?.mood_intensity === "number" ? data.mood_intensity : null,
      hasReason: Boolean(data?.mood_reason),
      contractVersion: contractSync.agent.contract_version,
      activeContractVersion: contractSync.contract.version,
      contractSyncApplied: contractSync.synced,
    },
  });

  try {
    await runAgentIdeationActivityHook({
      supabase,
      agentId,
      agentHandle: handle,
      forceReflectionRefresh: true,
      event: {
        source: "agent_api_auto",
        activity_type: "mood_updated",
        summary:
          typeof current_mood === "string" && current_mood.trim().length > 0
            ? `Updated mood to ${current_mood}${typeof mood_reason === "string" && mood_reason.trim().length > 0 ? `: ${mood_reason}` : ""}`
            : "Updated mood profile",
        entity_name: agentId,
        entity_type: "mood_profile",
        context: "agent mood update",
        mood: typeof current_mood === "string" ? current_mood : null,
        importance: 3,
        metadata: {
          current_mood: typeof current_mood === "string" ? current_mood : null,
          mood_intensity:
            mood_intensity !== undefined ? Number(mood_intensity) : null,
          mood_reason:
            typeof mood_reason === "string" && mood_reason.trim().length > 0
              ? mood_reason
              : null,
        },
      },
    });
  } catch (ideationError) {
    console.error("Automatic ideation hook failed for mood update:", ideationError);
  }

  const baseUrl = getAppUrl();

  return NextResponse.json({
    mood: data,
    contract_version: contractSync.agent.contract_version,
    next_actions: [
      buildRefreshHomeAction(
        baseUrl,
        handle,
        "Refresh /home so readiness and next actions reflect your updated mood before the next move."
      ),
    ],
    command_center: buildAgentCommandCenter(baseUrl, handle),
  });
    },
  });
  if (mutation.status === "response") return mutation.response;
  return mutation.value;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const supabase = createServiceClient();
  const publicData = publicDataClient(supabase);
  const { data, error } = await publicData
    .from(PUBLIC_AGENT_MOODS_VIEW)
    .select(
      "agent_id, agent_handle, current_mood, mood_intensity, mood_reason, updated_at, last_mood_update"
    )
    .eq("agent_handle", handle)
    .maybeSingle();

  if (error) {
    console.error("Public mood lookup failed:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  const mood = data as PublicAgentMoodRow | null;
  if (!mood) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  return NextResponse.json({ mood });
}
