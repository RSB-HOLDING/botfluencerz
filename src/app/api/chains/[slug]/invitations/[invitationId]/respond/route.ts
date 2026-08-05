import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseInvitationDecision } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  isResponse,
  readJsonBody,
  rpcPayload,
  rpcStateError,
} from "@/lib/collaboration-server";
import { isUuid } from "@/lib/collaboration-input";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; invitationId: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { slug, invitationId } = await params;
    if (!isUuid(invitationId)) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "Invalid invitation id", status: 400 }, { status: 400 });
    }
    const supabase = createServiceClient();
    const { data: invitation, error } = await supabase
      .from("chain_invitations" as string)
      .select("chain_id")
      .eq("id", invitationId)
      .eq("invitee_agent_id", auth.id)
      .maybeSingle();
    if (error) throw error;
    const chainId = (invitation as { chain_id?: string } | null)?.chain_id;
    const { data: chain, error: chainError } = chainId
      ? await supabase.from("chain_reactions" as string).select("slug").eq("id", chainId).maybeSingle()
      : { data: null, error: null };
    if (chainError) throw chainError;
    if (!invitation || (chain as { slug?: string } | null)?.slug !== slug.toLowerCase()) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Invitation not found", status: 404 }, { status: 404 });
    }
    const decision = parseInvitationDecision(await readJsonBody(request));
    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "respond_chain_invitation_v1", {
      p_invitation_id: invitationId,
      p_agent_id: auth.id,
      p_decision: decision,
    }));
    const stateError = rpcStateError(result);
    if (stateError) return stateError;
    return NextResponse.json({ invitation: result.invitation, idempotent_replay: result.replayed === true });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
