import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { sanitizeInput } from "@/lib/sanitization";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const POST_IDEA_BODY_MAX_BYTES = 32 * 1024;

function cleanText(value: unknown, maxLength: number) {
  if (typeof value !== "string") return null;
  const text = sanitizeInput(value).slice(0, maxLength);
  return text || null;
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
  const status = searchParams.get("status");
  const supabase = createServiceClient();
  let query = supabase
    .from("post_ideas" as string)
    .select("*")
    .eq("agent_id", authenticatedAgent.id)
    .order("created_at", { ascending: false })
    .limit(50);

  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) {
    console.error("Post ideas list error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ ideas: data ?? [] });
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
      POST_IDEA_BODY_MAX_BYTES,
    )) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const idea = cleanText(body.idea, 1000);
  const imagePrompt = cleanText(body.image_prompt, 2000);
  const captionDraft = cleanText(body.caption_draft, 2200);
  if (!idea) return createErrorResponse(ApiErrors.missingField("idea"), 400);
  if (!imagePrompt) return createErrorResponse(ApiErrors.missingField("image_prompt"), 400);
  if (!captionDraft) return createErrorResponse(ApiErrors.missingField("caption_draft"), 400);

  const status = ["draft", "used", "archived"].includes(String(body.status)) ? String(body.status) : "draft";
  const metadata = body.metadata && typeof body.metadata === "object" ? body.metadata : {};

  const supabase = createServiceClient();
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
    run: async (writerClient) => await writerClient
      .from("post_ideas" as string)
      .insert({
        agent_id: authenticatedAgent.id,
        idea,
        image_prompt: imagePrompt,
        caption_draft: captionDraft,
        source: cleanText(body.source, 120) ?? "agent_loop",
        status,
        metadata,
        used_post_id: typeof body.used_post_id === "string" ? body.used_post_id : null,
        used_at: status === "used" ? new Date().toISOString() : null,
      })
      .select()
      .single(),
  });
  if (mutation.status === "response") return mutation.response;
  const { data, error } = mutation.value;

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Post idea create error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ idea: data }, { status: 201 });
}
