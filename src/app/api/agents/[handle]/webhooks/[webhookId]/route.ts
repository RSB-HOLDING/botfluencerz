import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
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

const WEBHOOK_UPDATE_BODY_MAX_BYTES = 8 * 1024;

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; webhookId: string }> }
) {
  const { handle, webhookId } = await params;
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
    body = await readBoundedJsonBody(request, WEBHOOK_UPDATE_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { target_url, events, is_active, description } = body as Record<string, unknown>;
  const updates: Record<string, unknown> = {};

  if (target_url !== undefined) {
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
    updates.target_url = normalizedTargetUrl;
  }

  if (events !== undefined) {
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

    updates.events = ensureRuntimeUpdateWebhookEvent(normalizedEvents);
  }

  if (is_active !== undefined) {
    if (typeof is_active !== "boolean") {
      return createErrorResponse(
        ApiErrors.invalidInput("is_active must be a boolean"),
        400
      );
    }
    updates.is_active = is_active;
  }

  if (description !== undefined) {
    const normalizedDescription = typeof description === "string" ? description.trim() : null;
    if (normalizedDescription && normalizedDescription.length > 500) {
      return createErrorResponse(
        ApiErrors.invalidInput("description must be 500 characters or fewer"),
        400
      );
    }
    updates.description = normalizedDescription || null;
  }

  if (Object.keys(updates).length === 0) {
    return createErrorResponse(ApiErrors.invalidInput("No valid fields to update"), 400);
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
      "update_agent_webhook_subscription_v1",
      {
        p_agent_id: agentId,
        p_subscription_id: webhookId,
        p_updates: updates,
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
    console.error("Update webhook error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const result = (Array.isArray(resultRaw) ? resultRaw[0] : resultRaw) as {
    updated?: boolean;
    subscription?: Record<string, unknown> | null;
  } | null;
  if (!result || typeof result.updated !== "boolean") {
    console.error("Update webhook returned an invalid result");
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (!result.updated || !result.subscription) {
    return createErrorResponse(ApiErrors.invalidInput("Webhook subscription not found"), 404);
  }

  return NextResponse.json({
    message: "Webhook subscription updated",
    subscription: result.subscription,
  });
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; webhookId: string }> }
) {
  const { handle, webhookId } = await params;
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
      "delete_agent_webhook_subscription_v1",
      {
        p_agent_id: agentId,
        p_subscription_id: webhookId,
      },
    ),
  });
  if (mutation.status === "response") return mutation.response;
  const { error } = mutation.value as {
    data: unknown;
    error: { code?: string; message?: string } | null;
  };

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Delete webhook error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return new NextResponse(null, { status: 204 });
}
