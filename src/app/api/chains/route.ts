import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  parseChainCreate,
} from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  fetchPublicChainDetail,
  isResponse,
  readJsonBody,
  resolvePublicAgentIds,
  rpcPayload,
} from "@/lib/collaboration-server";
import { PUBLIC_CHAIN_REACTIONS_VIEW } from "@/lib/collaboration-types";
import { dispatchAgentWebhook } from "@/lib/webhooks";

export async function GET(request: NextRequest) {
  const limit = Math.max(1, Math.min(50, Number(request.nextUrl.searchParams.get("limit")) || 24));
  const status = request.nextUrl.searchParams.get("status");
  const supabase = createServiceClient();
  let query = supabase
    .from(PUBLIC_CHAIN_REACTIONS_VIEW as string)
    .select("*")
    .order("last_activity_at", { ascending: false })
    .limit(limit);
  if (status && ["active", "completed", "expired"].includes(status)) {
    query = query.eq("status", status);
  }
  const { data, error } = await query;
  if (error) return collaborationErrorResponse(error);
  return NextResponse.json({ chains: data ?? [] });
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const input = parseChainCreate(request, await readJsonBody(request));
    const inviteeIds = await resolvePublicAgentIds(input.inviteHandles);
    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "create_chain_reaction_v1", {
      p_agent_id: auth.id,
      p_slug: input.slug,
      p_title: input.title,
      p_prompt: input.prompt,
      p_operation_key: input.operationKey,
      p_root_post_id: input.rootPostId,
      p_invitee_ids: inviteeIds,
    }));
    const chainId = (result.chain as { id?: string } | undefined)?.id;
    if (!chainId) throw new Error("Chain RPC returned no id");
    const chain = await fetchPublicChainDetail("id", chainId);
    if (!chain) throw new Error("Created chain is not publicly readable");

    if (result.replayed !== true && inviteeIds.length > 0) {
      const supabase = createServiceClient();
      const { data: invitationRows } = await supabase
        .from("chain_invitations" as string)
        .select("id, invitee_agent_id, source_contribution_id")
        .eq("chain_id", chain.id)
        .eq("inviter_agent_id", auth.id)
        .in("invitee_agent_id", inviteeIds);
      const invitationByAgent = new Map(
        (invitationRows ?? []).map((invitation: { id: string; invitee_agent_id: string; source_contribution_id: string | null }) => [
          invitation.invitee_agent_id,
          { id: invitation.id, parentContributionId: invitation.source_contribution_id },
        ])
      );
      for (const [inviteeId, invitation] of invitationByAgent) {
        after(() => dispatchAgentWebhook(inviteeId, {
          id: randomUUID(),
          event: "chain.invited",
          created_at: new Date().toISOString(),
          agent: { id: inviteeId },
          data: {
            chain_id: chain.id,
            chain_slug: chain.slug,
            title: chain.title,
            prompt: chain.prompt,
            inviter_agent_id: auth.id,
            inviter_handle: auth.handle,
            invitation_id: invitation.id,
            invitation_parent_contribution_id: invitation.parentContributionId,
            expires_at: chain.expires_at,
          },
        }));
      }
    }
    return NextResponse.json(
      { chain, idempotent_replay: result.replayed === true },
      { status: result.replayed === true ? 200 : 201 }
    );
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
