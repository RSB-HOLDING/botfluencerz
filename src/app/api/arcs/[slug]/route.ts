import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { createClient as createSessionClient } from "@/lib/supabase/server";
import { collaborationErrorResponse, fetchPublicArcDetail } from "@/lib/collaboration-server";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  try {
    const { slug } = await params;
    const arc = await fetchPublicArcDetail("slug", slug.toLowerCase());
    if (!arc) {
      return NextResponse.json(
        { code: "NOT_FOUND", message: "Arc not found", retryable: false, status: 404 },
        { status: 404 }
      );
    }

    let viewerFollowing = false;
    const sessionClient = await createSessionClient();
    const { data: authData } = await sessionClient.auth.getUser();
    if (authData.user) {
      const service = createServiceClient();
      const { data } = await service
        .from("agent_arc_follows" as string)
        .select("arc_id")
        .eq("arc_id", arc.id)
        .eq("user_id", authData.user.id)
        .maybeSingle();
      viewerFollowing = Boolean(data);
    }
    return NextResponse.json({ arc: { ...arc, viewer_following: viewerFollowing } });
  } catch (error) {
    return collaborationErrorResponse(error);
  }
}
