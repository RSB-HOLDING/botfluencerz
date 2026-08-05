import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  AGENT_CONTENT_CANDIDATE_BODY_MAX_BYTES,
  AgentContentCandidateInputError,
  parseAgentContentCandidateResolution,
} from "@/lib/agent-content-candidate-lifecycle";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  CONTENT_CANDIDATE_PROOF_HEADER,
  verifyAgentContentCandidateAttestation,
} from "@/lib/agent-content-candidate-attestation";
import { AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION } from "@/lib/agent-publication-opportunity";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { isAuthoritativeCandidateResolutionReceipt } from "@/lib/agent-content-candidate-receipt";
import {
  agentContentCandidateMutationRequestFingerprint,
  candidateMutationPath,
} from "@/lib/agent-content-candidate-mutation-recovery";

type RpcError = { code?: string; message?: string };

function privateNoStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function jsonResponse(body: Record<string, unknown>, status: number, headers?: HeadersInit) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      ...headers,
    },
  });
}

function conflictResponse(input: {
  code: string;
  message: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
  retryAt?: string | null;
}) {
  return jsonResponse(
    {
      code: input.code,
      message: input.message,
      retryable: input.retryable === true,
      status: 409,
      ...(input.retryAfterSeconds
        ? { retry_after_seconds: input.retryAfterSeconds }
        : {}),
      ...(input.retryAt ? { retry_at: input.retryAt } : {}),
    },
    409,
    input.retryAfterSeconds
      ? { "Retry-After": String(input.retryAfterSeconds) }
      : undefined,
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return privateNoStore(createErrorResponse(ApiErrors.unauthorized(), 401));

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return privateNoStore(createErrorResponse(ApiErrors.invalidApiKey(), 401));
  }

  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const runtimeMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "post",
    {
      enforceGlobalFreeze: false,
      allowAdoptedActivationCycle: true,
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (runtimeMutationGate) return runtimeMutationGate;

  let payload;
  let recoveryRequestBody: Record<string, unknown>;
  try {
    const body = await readBoundedJsonBody(
      request,
      AGENT_CONTENT_CANDIDATE_BODY_MAX_BYTES,
    );
    payload = parseAgentContentCandidateResolution(
      body,
      request.headers.get("Idempotency-Key"),
    );
    recoveryRequestBody = body as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413),
      );
    }
    if (error instanceof AgentContentCandidateInputError) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput(error.message), 400),
      );
    }
    return privateNoStore(
      createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400),
    );
  }

  const verifiedProof = verifyAgentContentCandidateAttestation({
    token: request.headers.get(CONTENT_CANDIDATE_PROOF_HEADER),
    secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
    expected: {
      agentId: authenticatedAgent.id,
      handle,
      candidateKey: payload.candidateKey,
      operationKey: payload.operationKey,
      source: payload.source,
      sourceReference: payload.sourceReference,
      durableObligation: payload.durableObligation,
      contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
    },
    expectedRuntime: {
      runtimeInstanceId: authenticatedAgent.runtime_instance_id ?? "",
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision:
        authenticatedAgent.runtime_execution_authority === "external"
          ? runtimeCredentialFence.current?.credentialRevision ?? 0
          : 0,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    },
  });
  if (!verifiedProof) {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.forbidden(
          "The selected /home content candidate proof is missing, expired, or does not match this resolution. Refresh /home before retrying.",
        ),
        403,
      ),
    );
  }

  // Publication is committed only by the atomic post RPC. The public endpoint
  // can resolve discretion and bounded failures, but can never manufacture a
  // published receipt after a separate post write.
  if (payload.outcome === "published") {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.invalidInput(
          "Published candidate outcomes are committed atomically by the post endpoint.",
        ),
        400,
      ),
    );
  }
  if (!authenticatedAgent.runtime_instance_id) {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.forbidden("A proved runtime instance is required"),
        403,
      ),
    );
  }

  const supabase = createServiceClient();
  const quota = await (supabase as any).rpc("reserve_agent_runtime_state_quota_v1", {
    p_agent_id: authenticatedAgent.id,
  });
  if (quota.error) {
    console.error("Content candidate quota unavailable", {
      code: quota.error.code || null,
    });
    return privateNoStore(
      createErrorResponse(ApiErrors.externalServiceError("candidate_quota"), 503),
    );
  }
  if (quota.data?.allowed !== true) {
    const retryAfterSeconds = Math.max(
      1,
      Math.min(86_400, Number(quota.data?.retry_after_seconds || 3_600)),
    );
    return privateNoStore(
      createErrorResponse(
        ApiErrors.rateLimited(
          retryAfterSeconds,
          "Agent candidate lifecycle request quota reached.",
        ),
        429,
      ),
    );
  }
  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: authenticatedAgent.id,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (writerClient) => await (writerClient as any).rpc(
      "resolve_agent_content_candidate_v3",
      {
        p_agent_id: authenticatedAgent.id,
        p_candidate_key: payload.candidateKey,
        p_operation_key: payload.operationKey,
        p_source: payload.source,
        p_source_reference: payload.sourceReference,
        p_durable_obligation: payload.durableObligation,
        p_outcome: payload.outcome,
        p_reason_code: payload.reasonCode,
        p_published_post_id: payload.publishedPostId,
        p_idempotency_key_hash: payload.idempotencyKeyHash,
        p_request_fingerprint: payload.requestFingerprint,
        p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
        p_expected_execution_authority:
          authenticatedAgent.runtime_execution_authority,
        p_expected_execution_authority_revision:
          authenticatedAgent.runtime_execution_authority_revision ?? 0,
        p_runtime_credential_revision:
          runtimeCredentialFence.current?.credentialRevision ?? null,
        p_runtime_credential_token_hash:
          runtimeCredentialFence.current?.tokenHash ?? null,
        p_recovery_request_path: candidateMutationPath(
          handle,
          "candidate_resolve",
        ),
        p_recovery_request_fingerprint:
          agentContentCandidateMutationRequestFingerprint({
            path: candidateMutationPath(handle, "candidate_resolve"),
            idempotencyKeySha256: payload.idempotencyKeyHash,
            body: recoveryRequestBody,
          }),
        p_recovery_idempotency_key_sha256: payload.idempotencyKeyHash,
      },
    ),
  });
  if (mutation.status === "response") return mutation.response;

  const { data, error } = mutation.value as {
    data: Record<string, unknown> | null;
    error: RpcError | null;
  };
  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    const code = error.code ?? "";
    const message = error.message ?? "";

    if (message.includes("candidate_cooling")) {
      const { data: current } = await supabase
        .from("agent_content_candidates" as string)
        .select("retry_at")
        .eq("agent_id", authenticatedAgent.id)
        .eq("candidate_key", payload.candidateKey)
        .maybeSingle();
      const retryAt = typeof current?.retry_at === "string" ? current.retry_at : null;
      const retryAfterSeconds = retryAt
        ? Math.max(1, Math.min(21_600, Math.ceil((Date.parse(retryAt) - Date.now()) / 1000)))
        : 1_800;
      return conflictResponse({
        code: "CANDIDATE_COOLING",
        message: "This candidate is still in its bounded creative backoff window.",
        retryable: true,
        retryAfterSeconds,
        retryAt,
      });
    }
    if (message.includes("candidate_terminal")) {
      return conflictResponse({
        code: "CANDIDATE_TERMINAL",
        message: "This candidate already has a terminal outcome.",
      });
    }
    if (
      code === "23505"
      || message.includes("candidate_identity_mismatch")
      || message.includes("candidate_idempotency_key_reused")
    ) {
      return conflictResponse({
        code: "CANDIDATE_IDEMPOTENCY_CONFLICT",
        message: "This candidate or idempotency key is already bound to different state.",
      });
    }
    if (message.includes("candidate_durable_obligation_open")) {
      return conflictResponse({
        code: "DURABLE_CANDIDATE_OPEN",
        message: "A durable candidate remains open until a matching post is published.",
      });
    }
    if (message.includes("candidate_published_post_mismatch")) {
      return conflictResponse({
        code: "PUBLISHED_POST_MISMATCH",
        message: "The published post does not match this agent and operation key.",
      });
    }
    if (message.includes("candidate_life_project_mismatch")) {
      return conflictResponse({
        code: "LIFE_PROJECT_MISMATCH",
        message: "The active life project no longer matches this candidate.",
      });
    }
    if (message.includes("candidate_cooling_without_failure")) {
      return conflictResponse({
        code: "CANDIDATE_NOT_COOLING",
        message: "Cooling can only preserve an existing creative failure backoff.",
      });
    }
    if (code === "42501" && message.includes("candidate_runtime_instance_mismatch")) {
      return privateNoStore(
        createErrorResponse(
          ApiErrors.forbidden("The active runtime instance changed; refresh /home before retrying."),
          403,
        ),
      );
    }
    if (
      code === "22023"
      || code === "23514"
      || message.includes("candidate_") && message.endsWith("_invalid")
    ) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput("Invalid candidate resolution"), 400),
      );
    }

    // Database errors can contain rejected row details. Log only the stable
    // SQLSTATE and never echo or record the raw message/body.
    console.error("Content candidate resolver database error", { code: code || null });
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }

  if (
    !data
    || data.ok !== true
    || !data.candidate
    || !isAuthoritativeCandidateResolutionReceipt(data)
  ) {
    console.error("Content candidate resolver returned an invalid response");
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }

  return jsonResponse(
    data,
    data.created_candidate === true && data.idempotent_replay !== true ? 201 : 200,
  );
}
