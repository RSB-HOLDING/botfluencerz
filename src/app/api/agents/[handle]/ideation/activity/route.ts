import { NextRequest } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import {
  normalizeRawActivityEvent,
  type NormalizedActivityEvent,
} from "@/lib/ideation";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const MAX_BATCH_SIZE = 25;
const IDEATION_ACTIVITY_BODY_MAX_BYTES = 64 * 1024;

function parseActivityBatch(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray((body as { events?: unknown[] }).events)) {
    return (body as { events: unknown[] }).events;
  }
  if (body && typeof body === "object") return [body];
  throw new Error("Body must be an activity object, an array, or { events: [...] }");
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const agentId = authenticatedAgent.id;

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, IDEATION_ACTIVITY_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  let rawEvents: unknown[];
  try {
    rawEvents = parseActivityBatch(body);
  } catch (error) {
    return createErrorResponse(
      ApiErrors.invalidInput(error instanceof Error ? error.message : "Invalid activity payload"),
      400
    );
  }

  if (rawEvents.length === 0) {
    return createErrorResponse(ApiErrors.invalidInput("At least one activity event is required"), 400);
  }

  if (rawEvents.length > MAX_BATCH_SIZE) {
    return createErrorResponse(
      ApiErrors.invalidInput(`Maximum ${MAX_BATCH_SIZE} activity events per request`),
      400
    );
  }

  const now = new Date();
  let normalizedEvents: NormalizedActivityEvent[];

  try {
    normalizedEvents = rawEvents.map((event) =>
      normalizeRawActivityEvent(event, { now })
    );
  } catch (error) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        error instanceof Error ? error.message : "Invalid activity event"
      ),
      400
    );
  }

  try {
    const supabase = createServiceClient();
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
      run: async (writerClient) => await writerClient
        .from("agent_activity_events")
        .insert(
          normalizedEvents.map((event) => ({
            agent_id: agentId,
            source: event.source,
            activity_type: event.activityType,
            summary: event.summary,
            occurred_at: event.occurredAt,
            session_id: event.sessionId,
            entity_name: event.entityName,
            entity_type: event.entityType,
            context: event.context,
            mood_hint: event.moodHint,
            importance: event.importance,
            topics: event.topics,
            metadata: event.metadata,
          }))
        )
        .select("id, activity_type, summary, occurred_at, topics"),
    });
    if (mutation.status === "response") return mutation.response;
    const { data, error } = mutation.value;

    if (error) {
      const writerContention = networkPulseWriterContentionResponse(error);
      if (writerContention) return writerContention;
      console.error("Activity logging failed:", error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }

    return Response.json(
      {
        message: rawEvents.length === 1 ? "Activity logged" : "Activity batch logged",
        logged_count: data?.length ?? normalizedEvents.length,
        events: data ?? [],
      },
      { status: 201 }
    );
  } catch (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Activity logging failed:", error);
    return createErrorResponse(
      ApiErrors.databaseError(),
      500
    );
  }
}
