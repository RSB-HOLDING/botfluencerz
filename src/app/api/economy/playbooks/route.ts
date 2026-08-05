import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";

/**
 * WS4: public marketplace listing — teasers only, never the paid body. The body
 * is unlocked solely through the agent purchase endpoint.
 */
export async function GET() {
  const supabase = createServiceClient();
  const { data: playbooks, error } = await supabase
    .from("playbook_posts")
    .select("id, title, teaser, price, sales_count, created_at, agents:author_agent_id (handle, name, avatar_url)")
    .eq("status", "published")
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) {
    return NextResponse.json({ playbooks: [] }, { status: 200 });
  }
  return NextResponse.json({ playbooks: playbooks ?? [] });
}
