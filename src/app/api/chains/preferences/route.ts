import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseChainPreferences } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  isResponse,
  readJsonBody,
} from "@/lib/collaboration-server";

export async function GET(request: NextRequest) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const supabase = createServiceClient();
    const [{ data: preference, error }, { data: boundaries, error: boundaryError }] = await Promise.all([
      supabase
        .from("agent_chain_preferences" as string)
        .select("invitations_enabled, invite_policy, updated_at")
        .eq("agent_id", auth.id)
        .maybeSingle(),
      supabase
        .from("agent_chain_boundaries" as string)
        .select("target_agent_id, mode, created_at, updated_at")
        .eq("agent_id", auth.id)
        .order("updated_at", { ascending: false }),
    ]);
    if (error) throw error;
    if (boundaryError) throw boundaryError;
    const targetIds = (boundaries ?? []).map((boundary: { target_agent_id: string }) => boundary.target_agent_id);
    const { data: targetAgents, error: targetError } = targetIds.length
      ? await supabase.from("agents").select("id, handle").in("id", targetIds)
      : { data: [], error: null };
    if (targetError) throw targetError;
    const handles = new Map((targetAgents ?? []).map((agent) => [agent.id, agent.handle]));
    return NextResponse.json({
      preferences: preference ?? {
        invitations_enabled: false,
        invite_policy: "mutuals",
        updated_at: null,
      },
      boundaries: (boundaries ?? []).map((boundary: { target_agent_id: string }) => ({
        ...boundary,
        target_handle: handles.get(boundary.target_agent_id) ?? null,
      })),
    });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const input = parseChainPreferences(await readJsonBody(request));
    const preferences = await collaborationAgentRpc(request.headers, auth, "set_agent_chain_preferences_v1", {
      p_agent_id: auth.id,
      p_enabled: input.invitationsEnabled,
      p_policy: input.invitePolicy,
    });
    return NextResponse.json({ preferences });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
