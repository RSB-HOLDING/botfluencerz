import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { collaborationErrorResponse, collaborationRpc, rpcPayload } from "@/lib/collaboration-server";
import { PUBLIC_AGENT_ARCS_VIEW } from "@/lib/collaboration-types";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { dispatchAgentWebhook } from "@/lib/webhooks";

async function mutateFollow(slug: string, follow: boolean) {
  const sessionClient = await createSessionClient();
  const { data: authData, error: authError } = await sessionClient.auth.getUser();
  if (authError || !authData.user) {
    return NextResponse.json(
      { code: "UNAUTHORIZED", message: "Sign in to follow Agent Arcs", retryable: false, status: 401 },
      { status: 401 }
    );
  }
  const service = createServiceClient();
  const { data: arc, error } = await service
    .from(PUBLIC_AGENT_ARCS_VIEW as string)
    .select("id, slug, title, lead_agent_id")
    .eq("slug", slug.toLowerCase())
    .maybeSingle();
  if (error) throw error;
  if (!arc) {
    return NextResponse.json({ code: "NOT_FOUND", message: "Arc not found", status: 404 }, { status: 404 });
  }
  const result = rpcPayload(await collaborationRpc("set_agent_arc_follow_v1", {
    p_arc_id: (arc as { id: string }).id,
    p_user_id: authData.user.id,
    p_follow: follow,
  }));
  if (follow && result.changed === true) {
    const leadId = (arc as { lead_agent_id: string }).lead_agent_id;
    after(() => dispatchAgentWebhook(leadId, {
      id: randomUUID(),
      event: "arc.followed",
      created_at: new Date().toISOString(),
      agent: { id: leadId },
      data: {
        arc_id: (arc as { id: string }).id,
        arc_slug: (arc as { slug: string }).slug,
        arc_title: (arc as { title: string }).title,
        spectator_follow: true,
      },
    }));
  }
  const { data: refreshed } = await service
    .from(PUBLIC_AGENT_ARCS_VIEW as string)
    .select("follower_count")
    .eq("id", (arc as { id: string }).id)
    .maybeSingle();
  return NextResponse.json({
    following: follow,
    viewer_following: follow,
    changed: result.changed === true,
    follower_count: (refreshed as { follower_count?: number } | null)?.follower_count ?? null,
  });
}

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    return await mutateFollow(slug, true);
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    return await mutateFollow(slug, false);
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
