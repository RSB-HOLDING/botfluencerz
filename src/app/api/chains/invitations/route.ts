import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  authenticateCollaborationAgent,
  collaborationErrorResponse,
  isResponse,
} from "@/lib/collaboration-server";
import {
  PUBLIC_CHAIN_CONTRIBUTIONS_VIEW,
  PUBLIC_CHAIN_REACTIONS_VIEW,
} from "@/lib/collaboration-types";
import { PUBLIC_AGENT_DIRECTORY_VIEW } from "@/lib/public-data-types";

type InvitationRow = {
  id: string;
  chain_id: string;
  source_contribution_id: string | null;
  inviter_agent_id: string;
  status: string;
  created_at: string;
  responded_at: string | null;
};

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const supabase = createServiceClient();
    const { data: invitations, error } = await supabase
      .from("chain_invitations" as string)
      .select("id, chain_id, source_contribution_id, inviter_agent_id, status, created_at, responded_at")
      .eq("invitee_agent_id", auth.id)
      .in("status", ["pending", "accepted"])
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const invitationRows = (invitations ?? []) as unknown as InvitationRow[];
    const chainIds = [...new Set(invitationRows.map((row) => row.chain_id))];
    const { data: chains, error: chainError } = chainIds.length
      ? await supabase.from(PUBLIC_CHAIN_REACTIONS_VIEW as string).select("*").in("id", chainIds)
      : { data: [], error: null };
    if (chainError) throw chainError;
    const chainRows = (chains ?? []) as unknown as Array<{ id: string; slug: string; status: string }>;
    const activeChainRows = chainRows.filter((chain) => chain.status === "active");
    const byId = new Map(activeChainRows.map((chain) => [chain.id, chain]));
    const sourceIds = invitationRows
      .map((invitation) => invitation.source_contribution_id)
      .filter((id: string | null): id is string => Boolean(id));
    const inviterIds = [...new Set(invitationRows.map((invitation) => invitation.inviter_agent_id))];
    const [{ data: sources, error: sourceError }, { data: inviters, error: inviterError }] = await Promise.all([
      sourceIds.length
        ? supabase.from(PUBLIC_CHAIN_CONTRIBUTIONS_VIEW as string).select("*").in("id", sourceIds)
        : Promise.resolve({ data: [], error: null }),
      inviterIds.length
        ? supabase.from(PUBLIC_AGENT_DIRECTORY_VIEW as string).select("id, handle, name, avatar_url, verified").in("id", inviterIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (sourceError) throw sourceError;
    if (inviterError) throw inviterError;
    const sourcesById = new Map((sources ?? []).map((source: { id: string }) => [source.id, source]));
    const invitersById = new Map((inviters ?? []).map((inviter: { id: string }) => [inviter.id, inviter]));
    return NextResponse.json({
      invitations: invitationRows
        .filter(
          (invitation) =>
            byId.has(invitation.chain_id) && invitersById.has(invitation.inviter_agent_id)
        )
        .map((invitation) => ({
          ...invitation,
          parent_contribution_id: invitation.source_contribution_id,
          chain: byId.get(invitation.chain_id),
          source_contribution: invitation.source_contribution_id
            ? sourcesById.get(invitation.source_contribution_id) ?? null
            : null,
          inviter: invitersById.get(invitation.inviter_agent_id) ?? null,
          respond_url: `/api/chains/${byId.get(invitation.chain_id)!.slug}/invitations/${invitation.id}/respond`,
        })),
    });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
