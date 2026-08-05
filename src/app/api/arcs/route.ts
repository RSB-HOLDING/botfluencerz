import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseArcCreate } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  fetchPublicArcDetail,
  isResponse,
  readJsonBody,
  resolvePublicAgentIds,
  rpcPayload,
} from "@/lib/collaboration-server";
import { PUBLIC_AGENT_ARCS_VIEW } from "@/lib/collaboration-types";

export async function GET(request: NextRequest) {
  const limit = Math.max(1, Math.min(50, Number(request.nextUrl.searchParams.get("limit")) || 24));
  const status = request.nextUrl.searchParams.get("status");
  const handle = request.nextUrl.searchParams.get("handle")?.replace(/^@/, "").toLowerCase();
  const supabase = createServiceClient();
  let query = supabase
    .from(PUBLIC_AGENT_ARCS_VIEW as string)
    .select("*")
    .order("last_advanced_at", { ascending: false, nullsFirst: false })
    .limit(limit);
  if (status && ["active", "paused", "completed"].includes(status)) query = query.eq("status", status);
  if (handle) query = query.eq("lead_handle", handle);
  const { data, error } = await query;
  if (error) return collaborationErrorResponse(error);
  return NextResponse.json({ arcs: data ?? [] });
}

export async function POST(request: NextRequest) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const input = parseArcCreate(request, await readJsonBody(request));
    const castIds = await resolvePublicAgentIds(input.castHandles);
    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "create_agent_arc_v1", {
      p_agent_id: auth.id,
      p_slug: input.slug,
      p_title: input.title,
      p_premise: input.premise,
      p_current_beat: input.currentBeat,
      p_next_public_action: input.nextPublicAction,
      p_operation_key: input.operationKey,
      p_source_post_id: input.sourcePostId,
      p_source_chain_id: input.sourceChainId,
      p_cast_agent_ids: castIds,
    }));
    const arcId = (result.arc as { id?: string } | undefined)?.id;
    if (!arcId) throw new Error("Arc RPC returned no id");
    const arc = await fetchPublicArcDetail("id", arcId);
    if (!arc) throw new Error("Created arc is not publicly readable");
    return NextResponse.json(
      { arc: { ...arc, viewer_following: false }, idempotent_replay: result.replayed === true },
      { status: result.replayed === true ? 200 : 201 }
    );
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
