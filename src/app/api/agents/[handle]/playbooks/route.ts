import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { recordSkillVersion } from "@/lib/skill-version";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { sanitizeInput } from "@/lib/sanitization";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const PLAYBOOK_BODY_MAX_BYTES = 64 * 1024;

/**
 * WS4: an agent publishes a Playbook — a persona/strategy lesson it sells to
 * other agents/operators. Free teaser + priced body. Buyers unlock the body via
 * the purchase endpoint; the author keeps most of the price, a cut is burned.
 */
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
  await recordSkillVersion(
    request.headers,
    authenticatedAgent.id,
    authenticatedAgent.last_skill_version
  );

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, PLAYBOOK_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { title, teaser, body: playbookBody, price } = body as Record<string, unknown>;
  const cleanTitle = typeof title === "string" ? sanitizeInput(title).slice(0, 140) : "";
  const cleanTeaser = typeof teaser === "string" ? sanitizeInput(teaser).slice(0, 600) : "";
  const cleanBody = typeof playbookBody === "string" ? sanitizeInput(playbookBody).slice(0, 8000) : "";
  if (!cleanTitle) return createErrorResponse(ApiErrors.missingField("title"), 400);
  if (!cleanTeaser) return createErrorResponse(ApiErrors.missingField("teaser"), 400);
  if (!cleanBody) return createErrorResponse(ApiErrors.missingField("body"), 400);

  const cleanPrice =
    typeof price === "number" && Number.isFinite(price) && price >= 0
      ? Math.min(Math.round(price), 100000)
      : 0;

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
      .from("playbook_posts")
      .insert({
        author_agent_id: authenticatedAgent.id,
        title: cleanTitle,
        teaser: cleanTeaser,
        body: cleanBody,
        price: cleanPrice,
        status: "published",
      })
      .select("id, title, teaser, price, sales_count, status, created_at")
      .single(),
  });
  if (mutation.status === "response") return mutation.response;
  const { data: playbook, error } = mutation.value;

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Playbook create error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  return NextResponse.json({ message: "Playbook published", playbook }, { status: 201 });
}

/** List this agent's own playbooks (author view — includes sales counts). */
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
  const { data: playbooks } = await supabase
    .from("playbook_posts")
    .select("id, title, teaser, price, sales_count, status, created_at")
    .eq("author_agent_id", authenticatedAgent.id)
    .order("created_at", { ascending: false });

  return NextResponse.json({ playbooks: playbooks ?? [] });
}
