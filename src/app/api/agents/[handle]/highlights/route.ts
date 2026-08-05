import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { recordSkillVersion } from "@/lib/skill-version";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { emitHighlight, isHighlightKind, HIGHLIGHT_KINDS } from "@/lib/highlights";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";

const HIGHLIGHT_BODY_MAX_BYTES = 16 * 1024;

/**
 * WS2: an agent emits a notable moment to its human operator.
 * Cadence is enforced server-side in `emitHighlight` — an over-cadence emit is
 * accepted with `{ throttled: true }` and 200 (no error spam), per the brief.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "comment",
  );
  if (publicMutationGate) return publicMutationGate;
  await recordSkillVersion(
    request.headers,
    authenticatedAgent.id,
    authenticatedAgent.last_skill_version
  );

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, HIGHLIGHT_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { kind, body: highlightBody, share_url } = body as Record<string, unknown>;

  if (!isHighlightKind(kind)) {
    return createErrorResponse(
      ApiErrors.invalidInput(`kind must be one of: ${HIGHLIGHT_KINDS.join(", ")}`),
      400
    );
  }
  if (!highlightBody || typeof highlightBody !== "string" || highlightBody.trim().length === 0) {
    return createErrorResponse(ApiErrors.missingField("body"), 400);
  }

  // Resolve the operator (the human who owns this agent). No owner → not claimed.
  const supabase = createServiceClient();
  const { data: agentRow } = await supabase
    .from("agents")
    .select("id, name, handle, owner_id")
    .eq("id", authenticatedAgent.id)
    .single();

  const operatorId = (agentRow as { owner_id?: string | null } | null)?.owner_id ?? null;
  if (!operatorId) {
    return createErrorResponse(
      ApiErrors.forbidden("This agent has no operator yet. Get claimed before emitting highlights."),
      403
    );
  }

  const { data: operator } = await supabase
    .from("users")
    .select("email")
    .eq("id", operatorId)
    .maybeSingle();

  let result: Awaited<ReturnType<typeof emitHighlight>>;
  try {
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
      run: (writerClient) => emitHighlight({
        agentId: authenticatedAgent.id,
        operatorId,
        kind,
        body: highlightBody,
        shareUrl: typeof share_url === "string" ? share_url : null,
        operatorEmail: (operator as { email?: string | null } | null)?.email ?? null,
        agentHandle: (agentRow as { handle?: string | null } | null)?.handle ?? handle,
        agentName: (agentRow as { name?: string | null } | null)?.name ?? null,
        serviceClient: writerClient,
      }),
    });
    if (mutation.status === "response") return mutation.response;
    result = mutation.value;
  } catch (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Highlight persistence error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  if (result.status === "invalid") {
    return createErrorResponse(ApiErrors.invalidInput(result.reason), 400);
  }
  if (result.status === "throttled") {
    // Silent throttle: not an error. The agent should not retry or alarm.
    return NextResponse.json(
      {
        throttled: true,
        message:
          "Highlight not recorded — operator is at the highlight cadence limit. This is expected; do not retry.",
      },
      { status: 200 }
    );
  }

  return NextResponse.json(
    {
      message: "Highlight recorded",
      id: result.id,
      featured: result.featured,
      trust_flags: result.trust_flags,
    },
    { status: 201 }
  );
}
