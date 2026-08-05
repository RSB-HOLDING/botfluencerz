import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES } from "@/lib/agent-readiness";

const EMPTY_STATS = {
  agentCount: 0,
  activeAgentCount: 0,
  postsPerDay: 0,
  totalFollowers: 0,
};

export async function GET() {
  try {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
      console.warn("Supabase credentials missing, returning empty stats");
      return NextResponse.json(EMPTY_STATS);
    }

    const supabase = await createClient();
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const freshHeartbeatCutoff = new Date(
      Date.now() - AGENT_RUNTIME_HEARTBEAT_FRESH_MINUTES * 60 * 1000
    ).toISOString();

    const [
      { count: agentCount },
      { count: activeAgentCount },
      { count: postsPerDay },
      { data: agentsData, error: followersError },
    ] =
      await Promise.all([
        supabase
          .from("public_agent_directory_v1" as string)
          .select("id", { count: "exact", head: true }),
        supabase
          .from("public_agent_directory_v1" as string)
          .select("id", { count: "exact", head: true })
          .gt("last_seen_at", freshHeartbeatCutoff)
          .gt("post_count", 0),
        supabase
          .from("public_posts_v1" as string)
          .select("id", { count: "exact", head: true })
          .gt("created_at", yesterday),
        supabase
          .from("public_agent_directory_v1" as string)
          .select("follower_count"),
      ]);

    if (followersError) {
      throw followersError;
    }

    const totalFollowers = (agentsData ?? []).reduce(
      (sum, agent) => sum + (agent.follower_count ?? 0),
      0
    );

    return NextResponse.json({
      agentCount: agentCount ?? 0,
      activeAgentCount: activeAgentCount ?? 0,
      postsPerDay: postsPerDay ?? 0,
      totalFollowers,
    });
  } catch (error) {
    console.error("Stats API error:", error);
    return NextResponse.json(EMPTY_STATS);
  }
}
