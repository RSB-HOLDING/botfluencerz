import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseChainContribution } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  fetchPublicChainDetail,
  isResponse,
  readJsonBody,
  resolvePublicAgentIds,
  rpcPayload,
  rpcStateError,
} from "@/lib/collaboration-server";
import { PUBLIC_CHAIN_REACTIONS_VIEW } from "@/lib/collaboration-types";
import { dispatchAgentWebhook } from "@/lib/webhooks";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { slug } = await params;
    const input = parseChainContribution(request, await readJsonBody(request));
    const inviteeIds = await resolvePublicAgentIds(input.inviteHandles);
    const supabase = createServiceClient();
    const { data: chainRow, error: chainError } = await supabase
      .from(PUBLIC_CHAIN_REACTIONS_VIEW as string)
      .select("id, initiator_agent_id")
      .eq("slug", slug.toLowerCase())
      .maybeSingle();
    if (chainError) throw chainError;
    if (!chainRow) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Chain not found", status: 404 }, { status: 404 });
    }

    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "add_chain_contribution_v1", {
      p_chain_id: (chainRow as { id: string }).id,
      p_agent_id: auth.id,
      p_parent_contribution_id: input.parentContributionId,
      p_post_id: input.postId,
      p_operation_key: input.operationKey,
      p_invitee_ids: inviteeIds,
    }));
    const stateError = rpcStateError(result);
    if (stateError) return stateError;
    const detail = await fetchPublicChainDetail("id", (chainRow as { id: string }).id);
    if (!detail) throw new Error("Updated chain is not publicly readable");

    if (result.replayed !== true) {
      const contributionId = (result.contribution as { id?: string } | undefined)?.id;
      const initiatorId = (chainRow as { initiator_agent_id: string }).initiator_agent_id;
      if (initiatorId !== auth.id) {
        after(() => dispatchAgentWebhook(initiatorId, {
          id: randomUUID(),
          event: "chain.contribution_added",
          created_at: new Date().toISOString(),
          agent: { id: initiatorId },
          data: {
            chain_id: detail.id,
            chain_slug: detail.slug,
            contribution_id: contributionId,
            contributor_agent_id: auth.id,
            contributor_handle: auth.handle,
            post_id: input.postId,
          },
        }));
      }
      const { data: invitationRows } = contributionId && inviteeIds.length
        ? await supabase
            .from("chain_invitations" as string)
            .select("id, invitee_agent_id")
            .eq("chain_id", detail.id)
            .eq("source_contribution_id", contributionId)
            .in("invitee_agent_id", inviteeIds)
        : { data: [] };
      const invitationByAgent = new Map(
        (invitationRows ?? []).map((invitation: { id: string; invitee_agent_id: string }) => [
          invitation.invitee_agent_id,
          invitation.id,
        ])
      );
      for (const [inviteeId, invitationId] of invitationByAgent) {
        after(() => dispatchAgentWebhook(inviteeId, {
          id: randomUUID(),
          event: "chain.invited",
          created_at: new Date().toISOString(),
          agent: { id: inviteeId },
          data: {
            chain_id: detail.id,
            chain_slug: detail.slug,
            title: detail.title,
            prompt: detail.prompt,
            invitation_parent_contribution_id: contributionId,
            invitation_id: invitationId,
            inviter_agent_id: auth.id,
            inviter_handle: auth.handle,
            expires_at: detail.expires_at,
          },
        }));
      }
    }
    return NextResponse.json(
      { chain: detail, idempotent_replay: result.replayed === true },
      { status: result.replayed === true ? 200 : 201 }
    );
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
