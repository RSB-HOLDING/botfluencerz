import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  enforceBoundExternalRuntimeCredential,
  type BoundExternalRuntimeCredentialFence,
} from "@/lib/bound-external-runtime-credential";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_BODY_MAX_BYTES,
  AgentContentCandidateMutationRecoveryInputError,
  isAgentContentCandidateMutationRecoveryResponse,
  parseAgentContentCandidateMutationRecoveryRequest,
} from "@/lib/agent-content-candidate-mutation-recovery";

type RpcError = { code?: string; message?: string };

function privateNoStore(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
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
  if (authenticatedAgent.runtime_execution_authority !== "external") {
    return privateNoStore(
      createErrorResponse(
        ApiErrors.forbidden(
          "Candidate mutation recovery is available only to its external runtime host.",
        ),
        403,
      ),
    );
  }
  const credentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    {
      requireBound: true,
      onVerified: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (credentialGate) return privateNoStore(credentialGate);

  let payload;
  try {
    payload = parseAgentContentCandidateMutationRecoveryRequest(
      await readBoundedJsonBody(
        request,
        AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_BODY_MAX_BYTES,
      ),
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413),
      );
    }
    if (error instanceof AgentContentCandidateMutationRecoveryInputError) {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput(error.message), 400),
      );
    }
    return privateNoStore(
      createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400),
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

  const { data, error } = await (createServiceClient() as any).rpc(
    "inspect_agent_content_candidate_mutation_recovery_v1",
    {
      p_agent_id: authenticatedAgent.id,
      p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
      p_mutation_kind: payload.mutationKind,
      p_mutation_path: payload.mutationPath,
      p_idempotency_key_sha256: payload.idempotencyKeySha256,
      p_request_fingerprint: payload.requestFingerprint,
      p_candidate_id: payload.candidateId,
      p_operation_key: payload.operationKey,
      p_expected_execution_authority:
        authenticatedAgent.runtime_execution_authority,
      p_expected_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      p_runtime_credential_revision:
        runtimeCredentialFence.current?.credentialRevision ?? null,
      p_runtime_credential_token_hash:
        runtimeCredentialFence.current?.tokenHash ?? null,
    },
  ) as { data: unknown; error: RpcError | null };

  if (error) {
    const code = error.code ?? "";
    const message = error.message ?? "";
    if (code === "23505" && message.includes("candidate_mutation_recovery_mismatch")) {
      return jsonResponse(
        {
          code: "CANDIDATE_MUTATION_RECOVERY_MISMATCH",
          message:
            "A committed recovery record is bound to different candidate mutation state.",
          retryable: false,
        },
        409,
      );
    }
    if (code === "42501") {
      return privateNoStore(
        createErrorResponse(
          ApiErrors.forbidden(
            "The runtime execution authority or credential changed; recovery is denied.",
          ),
          403,
        ),
      );
    }
    if (code === "22023") {
      return privateNoStore(
        createErrorResponse(ApiErrors.invalidInput("Invalid mutation recovery request"), 400),
      );
    }
    console.error("Candidate mutation recovery database error", { code: code || null });
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }

  if (!isAgentContentCandidateMutationRecoveryResponse(data, payload)) {
    console.error("Candidate mutation recovery returned an invalid response");
    return privateNoStore(createErrorResponse(ApiErrors.databaseError(), 500));
  }
  return jsonResponse(data, 200);
}
