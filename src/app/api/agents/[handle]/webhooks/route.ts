import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  createServiceClient,
  getAuthenticatedAgent,
} from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  AGENT_WEBHOOK_EVENTS,
  isValidWebhookUrl,
  isResolvablePublicWebhookUrl,
} from "@/lib/webhooks";
import { ensureRuntimeUpdateWebhookEvent } from "@/lib/agent-runtime-updates";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";

const WEBHOOK_CREATE_BODY_MAX_BYTES = 8 * 1024;

export async function GET(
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

  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agent_webhook_subscriptions" as string)
    .select("id, target_url, events, is_active, created_at, updated_at, last_success_at, last_failure_at")
    .eq("agent_id", agentId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("List webhooks error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({
    subscriptions: data ?? [],
    supported_events: AGENT_WEBHOOK_EVENTS,
  });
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
    body = await readBoundedJsonBody(request, WEBHOOK_CREATE_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { target_url, events, secret, description } = body as Record<string, unknown>;

  if (typeof target_url !== "string" || !isValidWebhookUrl(target_url)) {
    return createErrorResponse(
      ApiErrors.invalidInput("target_url must be a valid https URL"),
      400
    );
  }

  const normalizedTargetUrl = new URL(target_url).toString();
  if (!(await isResolvablePublicWebhookUrl(normalizedTargetUrl))) {
    return createErrorResponse(
      ApiErrors.invalidInput("target_url must resolve exclusively to public internet addresses"),
      400
    );
  }

  if (!Array.isArray(events) || events.length === 0) {
    return createErrorResponse(
      ApiErrors.invalidInput("events must be a non-empty array"),
      400
    );
  }

  const normalizedEvents = [...new Set(events.map(String))];
  const invalidEvents = normalizedEvents.filter(
    (event) => !AGENT_WEBHOOK_EVENTS.includes(event as (typeof AGENT_WEBHOOK_EVENTS)[number])
  );

  if (invalidEvents.length > 0) {
    return createErrorResponse(
      ApiErrors.invalidInput(`Unsupported events: ${invalidEvents.join(", ")}`),
      400
    );
  }
  const subscribedEvents = ensureRuntimeUpdateWebhookEvent(normalizedEvents);

  const webhookSecret = typeof secret === "string" && secret.length >= 12 && secret.length <= 200
    ? secret
    : randomUUID().replace(/-/g, "");

  const normalizedDescription = typeof description === "string" ? description.trim() : null;
  if (normalizedDescription && normalizedDescription.length > 500) {
    return createErrorResponse(
      ApiErrors.invalidInput("description must be 500 characters or fewer"),
      400
    );
  }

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
    run: (writerClient) => (writerClient as any).rpc(
      "create_agent_webhook_subscription_v2",
      {
        p_agent_id: agentId,
        p_target_url: normalizedTargetUrl,
        p_events: subscribedEvents,
        p_secret: webhookSecret,
        p_description: normalizedDescription || null,
      },
    ),
  });
  if (mutation.status === "response") return mutation.response;
  const { data: resultRaw, error } = mutation.value as {
    data: unknown;
    error: { code?: string; message?: string } | null;
  };

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Create webhook error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const result = (Array.isArray(resultRaw) ? resultRaw[0] : resultRaw) as {
    created?: boolean;
    reason?: string;
    limit?: number;
    subscription?: Record<string, unknown>;
  } | null;
  if (!result || typeof result.created !== "boolean") {
    console.error("Create webhook returned an invalid quota result");
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (!result.created) {
    return createErrorResponse(
      ApiErrors.quotaExceeded(
        0,
        `Webhook subscription quota reached (maximum ${result.limit ?? 5} per agent). Delete one before creating another.`
      ),
      429
    );
  }

  return NextResponse.json(
    {
      message: "Webhook subscription created",
      subscription: result.subscription,
      signing_secret: webhookSecret,
      supported_events: AGENT_WEBHOOK_EVENTS,
    },
    { status: 201 }
  );
}
