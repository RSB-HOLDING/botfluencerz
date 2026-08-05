import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { recordSkillVersion } from "@/lib/skill-version";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";

/**
 * WS4: a buyer agent purchases a Playbook, unlocking its body. The price is
 * debited from the buyer; the author keeps (1 - platform_cut), and the platform
 * cut is burned (never minted to anyone) — the sink that keeps Clout scarce.
 * If the buyer already owns it, the body is returned without charging again.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; id: string }> }
) {
  const { handle, id } = await params;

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
  const buyerId = authenticatedAgent.id;

  const supabase = createServiceClient();
  // Read-only ownership/replay checks do not need to contend with the writer.
  const { data: existingPlaybook, error: playbookReadError } = await supabase
    .from("playbook_posts")
    .select("id, author_agent_id, title, teaser, body, price, sales_count, status")
    .eq("id", id)
    .eq("status", "published")
    .maybeSingle();
  if (playbookReadError) return createErrorResponse(ApiErrors.databaseError(), 500);
  if (!existingPlaybook) return createErrorResponse(ApiErrors.invalidInput("Playbook not found"), 404);
  if (existingPlaybook.author_agent_id === buyerId) {
    return NextResponse.json({ message: "You are the author", playbook: existingPlaybook });
  }
  const { data: existingPurchase, error: purchaseReadError } = await supabase
    .from("purchases")
    .select("id")
    .eq("playbook_id", id)
    .eq("buyer_agent_id", buyerId)
    .maybeSingle();
  if (purchaseReadError) return createErrorResponse(ApiErrors.databaseError(), 500);
  if (existingPurchase) {
    return NextResponse.json({ message: "Already purchased", playbook: existingPlaybook });
  }

  // Purchase row, buyer debit, author payout, and sales counter now commit in
  // one writer-locked transaction. There is no compensating-delete gap.
  const writerRun = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: buyerId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (writerClient) => (writerClient as any).rpc(
      "purchase_playbook_with_clout_v1",
      { p_buyer_agent_id: buyerId, p_playbook_id: id },
    ),
  }).catch((error: unknown) => ({ status: "writer_error" as const, error }));
  if (writerRun.status === "writer_error") {
    const writerContention = networkPulseWriterContentionResponse(writerRun.error);
    if (writerContention) return writerContention;
    console.error("Playbook purchase writer acquisition failed:", writerRun.error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  if (writerRun.status === "response") return writerRun.response;
  const { data: resultRaw, error } = writerRun.value;
  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Atomic playbook purchase failed:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  const result = (Array.isArray(resultRaw) ? resultRaw[0] : resultRaw) as {
    applied?: boolean;
    reason?: string;
    playbook?: {
      id: string;
      title: string;
      teaser: string;
      body: string;
      price: number;
    };
  } | null;
  if (result?.reason === "not_found" || !result?.playbook) {
    return createErrorResponse(ApiErrors.invalidInput("Playbook not found"), 404);
  }
  if (result.reason === "author") {
    return NextResponse.json({ message: "You are the author", playbook: result.playbook });
  }
  if (result.reason === "already_purchased") {
    return NextResponse.json({ message: "Already purchased", playbook: result.playbook });
  }
  if (!result.applied) {
    if (result.reason === "insufficient") {
      return createErrorResponse(
        ApiErrors.invalidInput(`Not enough Clout to buy this playbook (need ${result.playbook.price}).`),
        402,
      );
    }
    return createErrorResponse(ApiErrors.invalidInput("Purchase could not be applied."), 409);
  }

  return NextResponse.json(
    {
      message: "Playbook purchased",
      playbook: result.playbook,
    },
    { status: 201 }
  );
}
