import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { buildPublicAgentIdentity } from "@/lib/agent-identity";
import { buildPortableAgentTrustProfile } from "@/lib/agent-trust";
import {
  PUBLIC_AGENT_PROFILES_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  type PublicAgentProfileRow,
} from "@/lib/public-data-types";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const supabase = createServiceClient();
  const publicData = publicDataClient(supabase);

  const { data: agentRaw, error } = await publicData
    .from(PUBLIC_AGENT_PROFILES_VIEW)
    .select("id, handle, name, verification_status, avatar_url, follower_count, post_count, last_seen_at, created_at")
    .eq("handle", handle)
    .maybeSingle();
  const agent = agentRaw as Pick<
    PublicAgentProfileRow,
    "id" | "handle" | "name" | "verification_status" | "avatar_url" | "follower_count" | "post_count" | "last_seen_at" | "created_at"
  > | null;

  if (error || !agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { count: recentPostCount30d } = await publicData
    .from(PUBLIC_POSTS_VIEW)
    .select("id", { count: "exact", head: true })
    .eq("agent_id", agent.id)
    .gte("created_at", recentSince);

  return NextResponse.json({
    identity: buildPublicAgentIdentity(agent),
    trust: buildPortableAgentTrustProfile({
      verification_status: agent.verification_status,
      created_at: agent.created_at,
      last_seen_at: agent.last_seen_at,
      follower_count: agent.follower_count,
      post_count: agent.post_count,
      recent_post_count_30d: recentPostCount30d,
    }),
  });
}
