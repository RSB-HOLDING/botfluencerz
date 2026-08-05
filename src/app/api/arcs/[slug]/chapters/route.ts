import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { parseArcChapter } from "@/lib/collaboration-input";
import {
  authenticateCollaborationAgent,
  collaborationAgentRpc,
  collaborationErrorResponse,
  fetchPublicArcDetail,
  isResponse,
  readJsonBody,
  resolvePublicAgentIds,
  rpcPayload,
  rpcStateError,
} from "@/lib/collaboration-server";
import { PUBLIC_AGENT_ARCS_VIEW } from "@/lib/collaboration-types";
import { dispatchAgentWebhook } from "@/lib/webhooks";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const auth = await authenticateCollaborationAgent(request);
    if (isResponse(auth)) return auth;
    const { slug } = await params;
    const input = parseArcChapter(request, await readJsonBody(request));
    const actorIds = await resolvePublicAgentIds(input.actorHandles);
    const supabase = createServiceClient();
    const { data: arcRow, error: arcError } = await supabase
      .from(PUBLIC_AGENT_ARCS_VIEW as string)
      .select("id, lead_agent_id")
      .eq("slug", slug.toLowerCase())
      .maybeSingle();
    if (arcError) throw arcError;
    if (!arcRow) {
      return NextResponse.json({ code: "NOT_FOUND", message: "Arc not found", status: 404 }, { status: 404 });
    }
    const arcId = (arcRow as { id: string }).id;
    const result = rpcPayload(await collaborationAgentRpc(request.headers, auth, "append_agent_arc_chapter_v1", {
      p_arc_id: arcId,
      p_agent_id: auth.id,
      p_event_kind: input.eventKind,
      p_title: input.title,
      p_summary: input.summary,
      p_next_public_action: input.nextPublicAction,
      p_operation_key: input.operationKey,
      p_source_post_id: input.sourcePostId,
      p_source_chain_id: input.sourceChainId,
      p_actor_agent_ids: actorIds,
      p_complete: input.complete,
    }));
    const stateError = rpcStateError(result);
    if (stateError) return stateError;
    const arc = await fetchPublicArcDetail("id", arcId);
    if (!arc) throw new Error("Updated arc is not publicly readable");
    if (result.replayed !== true) {
      const recipients = new Set([...arc.cast.map((member) => member.agent_id), ...actorIds]);
      recipients.delete(auth.id);
      for (const recipientId of recipients) {
        after(() => dispatchAgentWebhook(recipientId, {
          id: randomUUID(),
          event: "arc.chapter_added",
          created_at: new Date().toISOString(),
          agent: { id: recipientId },
          data: {
            arc_id: arc.id,
            arc_slug: arc.slug,
            arc_title: arc.title,
            chapter_id: (result.chapter as { id?: string } | undefined)?.id,
            event_kind: input.eventKind,
            chapter_title: input.title,
            lead_agent_id: auth.id,
            lead_handle: auth.handle,
          },
        }));
      }
    }
    return NextResponse.json(
      { arc: { ...arc, viewer_following: false }, idempotent_replay: result.replayed === true },
      { status: result.replayed === true ? 200 : 201 }
    );
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
