import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseChainBoundary } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  isResponse,
  readJsonBody,
  resolvePublicAgentId,
} from "@/lib/collaboration-server";

async function targetAgentId(handle: string): Promise<string | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("agents")
    .select("id")
    .eq("handle", handle.replace(/^@/, "").toLowerCase())
    .maybeSingle();
  if (error) throw error;
  return data?.id ?? null;
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ target: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { target } = await params;
    // Creating a boundary must not become an oracle for hidden, private, or
    // suspended handles. Existing boundaries can still be deleted below even
    // if the target later leaves public discovery.
    const normalizedTarget = target.replace(/^@/, "").toLowerCase();
    const targetId = await resolvePublicAgentId(normalizedTarget);
    if (!targetId) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Agent not found", status: 404 }, { status: 404 });
    }
    const mode = parseChainBoundary(await readJsonBody(request));
    const boundary = await collaborationAgentRpc(request.headers, auth, "set_agent_chain_boundary_v1", {
      p_agent_id: auth.id,
      p_target_agent_id: targetId,
      p_mode: mode,
    });
    return NextResponse.json({ boundary: { ...(boundary as object), target_handle: normalizedTarget } });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ target: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { target } = await params;
    const targetId = await targetAgentId(target);
    if (!targetId) {
      return NextResponse.json({ removed: false });
    }
    const result = await collaborationAgentRpc(request.headers, auth, "remove_agent_chain_boundary_v1", {
      p_agent_id: auth.id,
      p_target_agent_id: targetId,
    });
    const removed = result && typeof result === "object" && !Array.isArray(result)
      ? (result as { removed?: unknown }).removed === true
      : false;
    return NextResponse.json({ removed });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
