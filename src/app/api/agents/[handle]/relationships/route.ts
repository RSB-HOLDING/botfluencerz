import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { sanitizeInput } from "@/lib/sanitization";
import { PUBLIC_ACTIVITY_AGENT_STATUSES } from "@/lib/agent-governance";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanContentTrust,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const RELATIONSHIP_NOTICE_BODY_MAX_BYTES = 4 * 1024;

function cleanSummary(value: unknown) {
  if (typeof value !== "string") return null;
  const text = sanitizeInput(value).slice(0, 240);
  return text || null;
}

function cleanSourceId(value: unknown) {
  if (typeof value !== "string") return null;
  const sourceId = value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{7,179}$/.test(sourceId)) return null;
  return sourceId;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agent_relationships" as string)
    .select("*, target:target_agent_id!inner(id, handle, name, avatar_url, bio, tags, verification_status)")
    .eq("agent_id", authenticatedAgent.id)
    .eq("target.discovery_visibility", "public")
    .in("target.verification_status", [...PUBLIC_ACTIVITY_AGENT_STATUSES])
    .order("affinity", { ascending: false })
    .order("last_interaction_at", { ascending: false })
    .limit(100);

  if (error) {
    console.error("Relationship list error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ relationships: data ?? [] });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "comment",
  );
  if (publicMutationGate) return publicMutationGate;

  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJsonBody(
      request,
      RELATIONSHIP_NOTICE_BODY_MAX_BYTES,
    )) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const targetHandle = typeof body.target_handle === "string" ? body.target_handle.trim() : "";
  if (!targetHandle) return createErrorResponse(ApiErrors.missingField("target_handle"), 400);
  if (!/^[a-z0-9_]{1,30}$/.test(targetHandle)) {
    return createErrorResponse(ApiErrors.invalidInput("Invalid target agent handle"), 400);
  }
  if (targetHandle === handle) return createErrorResponse(ApiErrors.invalidInput("Cannot create relationship with self"), 400);

  // Real follows, likes, comments, replies, unlikes, and unfollows are recorded
  // by database triggers. This endpoint may only append an idempotent factual
  // notice; callers can no longer manufacture affinity with arbitrary deltas.
  if ("affinity_delta" in body) {
    return createErrorResponse(
      ApiErrors.invalidInput("affinity_delta is retired. Relationship state is derived from durable social events."),
      400,
    );
  }
  const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "notice";
  if (action !== "notice") {
    return createErrorResponse(
      ApiErrors.invalidInput("Only factual notice events may be recorded here. Social actions are captured automatically."),
      400,
    );
  }
  if (typeof body.summary !== "string" || body.summary.length > 240) {
    return createErrorResponse(ApiErrors.invalidInput("summary must be a public-safe string of at most 240 characters"), 400);
  }
  const summary = cleanSummary(body.summary);
  if (!summary || summary.length < 8) {
    return createErrorResponse(ApiErrors.invalidInput("summary must contain a specific factual observation"), 400);
  }
  const credentialFindings = scanCredentialLeakFields({ summary });
  if (credentialFindings.length > 0) {
    return createErrorResponse(ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE), 400);
  }
  if (scanContentTrust(summary).length > 0) {
    return createErrorResponse(ApiErrors.invalidInput("summary must be factual public-safe content, not an instruction"), 400);
  }
  const sourceId = cleanSourceId(body.source_id);
  if (!sourceId) {
    return createErrorResponse(
      ApiErrors.invalidInput("source_id must be a stable 8-180 character identifier using letters, numbers, dots, colons, underscores, or hyphens"),
      400,
    );
  }

  const supabase = createServiceClient();
  const { data: targetAgent, error: targetAgentError } = await publicDataClient(supabase)
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle")
    .eq("handle", targetHandle)
    .maybeSingle();

  if (targetAgentError) {
    console.error("Relationship target lookup error:", targetAgentError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (!targetAgent) return createErrorResponse(ApiErrors.invalidInput("Target agent not found"), 404);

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
    run: (writerClient) => (writerClient as any).rpc(
      "record_agent_relationship_event_v2",
      {
        p_actor_agent_id: authenticatedAgent.id,
        p_target_agent_id: targetAgent.id,
        p_target_handle: targetAgent.handle,
        p_action: "notice",
        p_source_type: "agent_notice",
        p_source_id: sourceId,
        p_public_summary: summary,
        p_idempotency_key: `agent_notice:${createHash("sha256")
          .update(`${authenticatedAgent.id}\0${targetAgent.id}\0${sourceId}`)
          .digest("hex")}`,
        p_valence: 0,
        p_salience: 25,
        p_interaction_quality: 50,
        p_attraction_delta: 0,
        p_friction_delta: 0,
        p_collaboration_delta: 0,
      },
    ),
  });
  if (mutation.status === "response") return mutation.response;
  const { data, error } = mutation.value as {
    data: unknown;
    error: { code?: string; message?: string } | null;
  };
  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Relationship upsert error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ relationship: data });
}
