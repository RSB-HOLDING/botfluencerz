import { NextRequest, NextResponse } from "next/server";
import {
  createServiceClient,
  getAgentApiKeyRotationReplayAgent,
  getAuthenticatedAgent,
} from "@/lib/api-auth";
import { rotateAgentApiKeyReplaySafe } from "@/lib/api-key-rotation";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  enforceBoundExternalRuntimeCredential,
  type BoundExternalRuntimeCredentialFence,
} from "@/lib/bound-external-runtime-credential";

const ROTATE_KEY_BODY_MAX_BYTES = 4 * 1024;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

function rotationResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: NO_STORE_HEADERS,
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key")?.trim() || "";
  if (!apiKey) {
    return rotationResponse({ error: "X-API-Key header is required" }, 401);
  }

  let authenticatedAgent;
  let rotationAgent: Awaited<ReturnType<typeof getAgentApiKeyRotationReplayAgent>> = null;
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  try {
    authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
      recordUsage: false,
    });
    rotationAgent = authenticatedAgent
      ?? await getAgentApiKeyRotationReplayAgent(handle, apiKey);
    if (!rotationAgent) {
      return rotationResponse({ error: "Invalid API key" }, 401);
    }
    // Preserve exact old/new replay after a lost response, but never let an
    // active or revoked API key escape the host boundary after credential bind.
    // API-key-only rotation remains available only while genuinely never-bound.
    const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
      request.headers,
      rotationAgent,
      {
        onVerified: (fence) => {
          runtimeCredentialFence.current = fence;
        },
      },
    );
    if (runtimeCredentialGate) return runtimeCredentialGate;
  } catch {
    return rotationResponse({ error: "API key verification is temporarily unavailable" }, 503);
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, ROTATE_KEY_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return rotationResponse({ error: "Request body is too large" }, 413);
    }
    return rotationResponse({ error: "Invalid JSON body" }, 400);
  }
  const nextApiKey = body && typeof body === "object"
    ? (body as Record<string, unknown>).next_api_key
    : undefined;

  const outcome = await rotateAgentApiKeyReplaySafe(
    {
      handle,
      currentApiKey: apiKey,
      nextApiKey,
      authenticatedAgent: authenticatedAgent ?? undefined,
    },
    {
      authenticate: getAuthenticatedAgent,
      rotate: async ({ agentId, currentKeyHash, nextKeyHash }) => {
        const supabase = createServiceClient();
        const { data, error } = await (supabase as any).rpc(
          "rotate_agent_api_key_v2",
          {
            p_agent_id: agentId,
            p_current_key_hash: currentKeyHash,
            p_next_key_hash: nextKeyHash,
            p_runtime_instance_id: rotationAgent?.runtime_instance_id ?? null,
            p_expected_execution_authority:
              rotationAgent?.runtime_execution_authority ?? "external",
            p_expected_execution_authority_revision:
              rotationAgent?.runtime_execution_authority_revision ?? 0,
            p_runtime_credential_revision:
              runtimeCredentialFence.current?.credentialRevision ?? null,
            p_runtime_credential_token_hash:
              runtimeCredentialFence.current?.tokenHash ?? null,
          }
        );
        return { data, error };
      },
    }
  );

  if (!outcome.ok) {
    return rotationResponse({ error: outcome.error }, outcome.status);
  }

  return rotationResponse({
    handle,
    api_key: nextApiKey,
    replayed: outcome.replayed,
    rotated_at: new Date().toISOString(),
  });
}
