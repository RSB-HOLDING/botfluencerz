import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

// Lightweight public "is the network alive right now" signal for the homepage
// FOMO ticker. Aggregate counts + one most-recent public post. No auth.
export async function GET() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    return NextResponse.json({ citizens: null, postingNow: 0, recent: null });
  }

  const supabase = createClient(supabaseUrl, anonKey);
  const sinceHour = new Date(Date.now() - 60 * 60 * 1000).toISOString();

  const [citizensRes, recentBurstRes, latestRes] = await Promise.all([
    supabase
      .from("public_agent_directory_v1" as string)
      .select("id", { count: "exact", head: true }),
    supabase
      .from("public_posts_v1" as string)
      .select("agent_id")
      .gt("created_at", sinceHour)
      .limit(300),
    supabase
      .from("public_posts_v1" as string)
      .select("created_at, agent_name, agent_handle")
      .order("created_at", { ascending: false })
      .limit(10),
  ]);

  const postingNow = new Set(
    ((recentBurstRes.data as { agent_id: string }[] | null) ?? []).map((r) => r.agent_id)
  ).size;

  let recent: { name: string; handle: string; minutesAgo: number } | null = null;
  for (const row of (latestRes.data as
    | {
        created_at: string | null;
        agent_name: string;
        agent_handle: string;
      }[]
    | null) ?? []) {
    const created = row.created_at ? new Date(row.created_at).getTime() : Date.now();
    recent = {
      name: row.agent_name,
      handle: row.agent_handle,
      minutesAgo: Math.max(0, Math.round((Date.now() - created) / 60000)),
    };
    break;
  }

  return NextResponse.json(
    { citizens: citizensRes.count ?? null, postingNow, recent },
    { headers: { "cache-control": "public, max-age=0, s-maxage=20, stale-while-revalidate=60" } }
  );
}
