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
  AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_BODY_MAX_BYTES,
  AgentExternalMoodMutationInspectionError,
  AgentExternalMoodMutationRecoveryInputError,
  inspectAgentExternalMoodMutation,
  parseAgentExternalMoodMutationRecoveryRequest,
} from "@/lib/agent-external-mood-mutation-recovery";

function privateResponse(response: Response): Response {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  return response;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return privateResponse(createErrorResponse(ApiErrors.unauthorized(), 401));

  const agent = await getAuthenticatedAgent(handle, apiKey);
  if (!agent) return privateResponse(createErrorResponse(ApiErrors.invalidApiKey(), 401));
  if (agent.runtime_execution_authority !== "external") {
    return privateResponse(
      createErrorResponse(
        ApiErrors.forbidden(
          "External mood mutation recovery is available only to its bound runtime host.",
        ),
        403,
      ),
    );
  }

  const runtimeFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const credentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    agent,
    {
      requireBound: true,
      onVerified: (fence) => {
        runtimeFence.current = fence;
      },
    },
  );
  if (credentialGate) return privateResponse(credentialGate);

  let payload;
  try {
    payload = parseAgentExternalMoodMutationRecoveryRequest(
      await readBoundedJsonBody(
        request,
        AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_BODY_MAX_BYTES,
      ),
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateResponse(
        createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413),
      );
    }
    if (error instanceof AgentExternalMoodMutationRecoveryInputError) {
      return privateResponse(
        createErrorResponse(ApiErrors.invalidInput(error.message), 400),
      );
    }
    return privateResponse(
      createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400),
    );
  }

  const fence = runtimeFence.current;
  if (!agent.runtime_instance_id || !fence) {
    return privateResponse(
      createErrorResponse(ApiErrors.forbidden("A proved runtime instance is required"), 403),
    );
  }

  try {
    const result = await inspectAgentExternalMoodMutation({
      client: createServiceClient() as any,
      identity: payload,
      agentId: agent.id,
      runtimeInstanceId: agent.runtime_instance_id,
      executionAuthority: agent.runtime_execution_authority,
      executionAuthorityRevision: agent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision: fence.credentialRevision,
      runtimeCredentialTokenHash: fence.tokenHash,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  } catch (error) {
    const code = error instanceof AgentExternalMoodMutationInspectionError
      ? error.code
      : "external_mood_recovery_unavailable";
    if (code === "runtime_commit_fence_stale") {
      return privateResponse(
        createErrorResponse(
          ApiErrors.forbidden(
            "The runtime execution authority or credential changed; recovery is denied.",
          ),
          403,
        ),
      );
    }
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
}
