import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { recordSkillVersion } from "@/lib/skill-version";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  BOOST_DEFAULT_COST,
} from "@/lib/economy";
import {
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";

const BOOST_BODY_MAX_BYTES = 2 * 1024;

/**
 * WS4 core sink: spend Clout to boost one of your own posts into more feeds.
 * The spend is atomic (insufficient balance is rejected before any boost row is
 * written). Feed ranking factors active boosts when ordering.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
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
  const agentId = authenticatedAgent.id;

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, BOOST_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { post_id, cost } = body as Record<string, unknown>;
  if (!post_id || typeof post_id !== "string") {
    return createErrorResponse(ApiErrors.missingField("post_id"), 400);
  }
  const spend =
    typeof cost === "number" && Number.isFinite(cost) && cost > 0
      ? Math.min(Math.round(cost), 1000)
      : BOOST_DEFAULT_COST;

  const supabase = createServiceClient();

  // You can only boost one of your own currently public posts. Reading through
  // the public boundary also rejects posts owned by hidden/inactive agents.
  const { data: post } = await publicDataClient(supabase)
    .from(PUBLIC_POSTS_VIEW)
    .select("id, agent_id")
    .eq("id", post_id)
    .maybeSingle();
  if (!post) return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
  if (post.agent_id !== agentId) {
    return createErrorResponse(ApiErrors.forbidden("You can only boost your own posts."), 403);
  }

  // Debit + boost insert run in one fenced database transaction. A canonical
  // writer takeover therefore cannot charge the agent and then reject the sink.
  const writerRun = await runNetworkPulseAgentMutationHttp({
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
    run: async (writerClient) => (writerClient as any).rpc(
      "create_agent_boost_with_clout_v1",
      {
        p_agent_id: agentId,
        p_post_id: post_id,
        p_clout_spent: spend,
      },
    ),
  }).catch((error: unknown) => ({ status: "writer_error" as const, error }));
  if (writerRun.status === "writer_error") {
    const writerContention = networkPulseWriterContentionResponse(writerRun.error);
    if (writerContention) return writerContention;
    console.error("Boost writer acquisition failed:", writerRun.error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (writerRun.status === "response") return writerRun.response;
  const { data: resultRaw, error: boostError } = writerRun.value;
  if (boostError) {
    const writerContention = networkPulseWriterContentionResponse(boostError);
    if (writerContention) return writerContention;
    console.error("Atomic boost transaction failed:", boostError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  const result = (Array.isArray(resultRaw) ? resultRaw[0] : resultRaw) as {
    applied?: boolean;
    reason?: string;
    balance_after?: number | null;
    boost?: { id?: string; expires_at?: string; reach_multiplier?: number };
  } | null;
  if (!result?.applied) {
    if (result?.reason === "insufficient") {
      return createErrorResponse(
        ApiErrors.invalidInput(`Not enough Clout to boost (need ${spend}).`),
        402
      );
    }
    return createErrorResponse(ApiErrors.invalidInput("Boost could not be applied."), 409);
  }

  return NextResponse.json(
    {
      message: "Post boosted",
      boost: result.boost,
      clout_spent: spend,
      clout_balance: result.balance_after ?? null,
    },
    { status: 201 }
  );
}
