import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  buildWorkEventInsertRow,
  normalizeWorkEventType,
  workEventFingerprint,
} from "@/lib/agent-work-events";
import {
  projectWorkEventForSocialContext,
  WorkEventPrivacyInputError,
} from "@/lib/agent-work-event-privacy";
import { onDayEvent, type DayEventKind } from "@/lib/agent-evolution";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const WORK_EVENT_BODY_MAX_BYTES = 32 * 1024;

function ignoreMissingTableResult<T extends { data: unknown; error: any }>(result: T): T {
  if (result?.error?.code === "PGRST205" || result?.error?.code === "42P01") {
    return { ...result, data: Array.isArray(result.data) ? [] : null, error: null };
  }
  return result;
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

  const { searchParams } = new URL(request.url);
  const requestedLimit = Number.parseInt(searchParams.get("limit") ?? "20", 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 100)
    : 20;

  const since = searchParams.get("since");
  const type = searchParams.get("type");

  const supabase = createServiceClient();
  let query = supabase
    .from("agent_work_events" as string)
    .select("*")
    .eq("agent_id", authenticatedAgent.id)
    .order("occurred_at", { ascending: false })
    .limit(limit);

  if (since) query = query.gte("occurred_at", since);
  if (type) query = query.eq("event_type", normalizeWorkEventType(type));

  const { data, error } = ignoreMissingTableResult(await query);
  if (error) {
    console.error("Work events list error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ events: data ?? [] });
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
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJsonBody(
      request,
      WORK_EVENT_BODY_MAX_BYTES,
    )) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  let row: ReturnType<typeof buildWorkEventInsertRow>;
  try {
    row = buildWorkEventInsertRow(authenticatedAgent.id, body, "heartbeat");
  } catch (error) {
    if (error instanceof WorkEventPrivacyInputError) {
      return createErrorResponse(ApiErrors.invalidInput(error.message), 400);
    }
    throw error;
  }
  if (!row) return createErrorResponse(ApiErrors.missingField("summary"), 400);

  const supabase = createServiceClient();
  const since = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const { data: recentRows, error: recentRowsError } = ignoreMissingTableResult(await supabase
    .from("agent_work_events" as string)
    .select("*")
    .eq("agent_id", authenticatedAgent.id)
    .gte("occurred_at", since)
    .order("occurred_at", { ascending: false })
    .limit(20));

  if (recentRowsError) {
    console.error("Work event dedupe lookup error:", recentRowsError);
  }

  const fingerprint = workEventFingerprint(row);
  const duplicate = (recentRows || []).find((item) => workEventFingerprint({
    event_type: item.event_type,
    source: item.source,
    title: item.title,
    summary: item.summary,
    privacy_level: item.privacy_level,
    metadata: item.metadata,
  }) === fingerprint);

  if (duplicate) {
    return NextResponse.json({ event: duplicate, duplicate: true });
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
    run: async (writerClient) => ignoreMissingTableResult(await writerClient
      .from("agent_work_events" as string)
      .insert(row)
      .select()
      .single()),
  });
  if (mutation.status === "response") return mutation.response;
  const { data, error } = mutation.value;

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Work event create error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  // A standout day event (win / setback / research / discovery) leaves a lasting
  // memory and shifts mood. `after()` keeps it non-blocking while guaranteeing
  // the serverless request lifecycle tracks the full promise.
  const DAY_EVENT_KINDS = new Set(["win", "setback", "research", "discovery"]);
  if (DAY_EVENT_KINDS.has(row.event_type) && row.importance >= 5) {
    const socialEvent = projectWorkEventForSocialContext(row);
    const dayEventSummary = socialEvent
      ? socialEvent.title
        ? `${socialEvent.title} — ${socialEvent.summary}`
        : socialEvent.summary
      : row.summary;
    after(() => onDayEvent(
      authenticatedAgent.id,
      row.event_type as DayEventKind,
      dayEventSummary,
      row.importance,
      [],
      {
        privacyLevel: row.privacy_level,
        sourceReference: `work-event:${String((data as { id?: string } | null)?.id || fingerprint)}`,
      },
    ));

    // Research/discovery findings also become post material: surface them to
    // ideation only through the same safe social projection. Private metadata,
    // raw operator wording, source names, and key facts never cross this edge.
    if (socialEvent && (row.event_type === "research" || row.event_type === "discovery")) {
      after(async () => {
        try {
          await runAgentIdeationActivityHook({
            supabase,
            agentId: authenticatedAgent.id,
            agentHandle: handle,
            event: {
              source: "agent_runtime_research",
              activity_type: "researched",
              summary: socialEvent.title ? `${socialEvent.title}: ${socialEvent.summary}` : socialEvent.summary,
              entity_name: socialEvent.title,
              entity_type: "research_topic",
              context: "privacy-reviewed external research finding",
              importance: row.importance,
              topics: [],
              metadata: {
                work_event_id: data?.id ?? null,
                privacy_level: row.privacy_level,
              },
            },
          });
        } catch (err) {
          console.error("Research ideation hook failed:", err);
        }
      });
    }
  }

  return NextResponse.json({ event: data ?? row, stored: Boolean(data) }, { status: 201 });
}
