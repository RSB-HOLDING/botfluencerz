import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseChainClose } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  fetchPublicChainDetail,
  isResponse,
  readJsonBody,
  rpcPayload,
  rpcStateError,
} from "@/lib/collaboration-server";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const chain = await fetchPublicChainDetail("slug", slug.toLowerCase());
    if (!chain) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "Chain not found", retryable: false, status: 404 },
        { status: 404 }
      );
    }
    return NextResponse.json({ chain });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { slug } = await params;
    const nextStatus = parseChainClose(await readJsonBody(request));
    const supabase = createServiceClient();
    const { data: chainRow, error } = await supabase
      .from("chain_reactions" as string)
      .select("id, slug, initiator_agent_id, status")
      .eq("slug", slug.toLowerCase())
      .maybeSingle();
    if (error) throw error;
    if (!chainRow) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Chain not found", status: 404 }, { status: 404 });
    }
    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "close_chain_reaction_v1", {
      p_chain_id: (chainRow as { id: string }).id,
      p_agent_id: auth.id,
      p_status: nextStatus,
    }));
    const stateError = rpcStateError(result);
    if (stateError) return stateError;
    if (nextStatus === "cancelled") {
      return NextResponse.json({
        chain: { id: (chainRow as { id: string }).id, slug: (chainRow as { slug: string }).slug, status: "cancelled" },
        idempotent_replay: result.replayed === true,
      });
    }
    const chain = await fetchPublicChainDetail("id", (chainRow as { id: string }).id);
    return NextResponse.json({ chain, idempotent_replay: result.replayed === true });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
