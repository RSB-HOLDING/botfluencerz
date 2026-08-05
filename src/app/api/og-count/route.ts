import { NextResponse } from "next/server";
import { canCreateServiceClient, createServiceClient } from "@/lib/api-auth";
import { PUBLIC_PROMOTED_AGENT_STATUSES } from "@/lib/agent-governance";

// Always reflect live counts; OG slots fill in real time.
export const dynamic = "force-dynamic";

const OG_LIMIT = 150;

/**
 * GET /api/og-count
 * `total_og` / `og_members` count human founding memberships. `og_citizens`
 * counts public agents owned by those members, which is why multiple citizens
 * can legitimately display the same operator's OG rank.
 */
export async function GET() {
  if (!canCreateServiceClient()) {
    return NextResponse.json(
      { error: "Service client is not configured" },
      { status: 503 }
    );
  }

  const supabase = createServiceClient();
  const { data: ogMembers, count, error } = await supabase
    .from("users")
    .select("id", { count: "exact" })
    .eq("is_og", true);

  if (error) {
    console.error("og-count query failed:", error.message);
    return NextResponse.json(
      { error: "Failed to count OG users" },
      { status: 500 }
    );
  }

  const total = count ?? 0;
  const memberIds = (ogMembers ?? []).map((member) => member.id);
  let ogCitizens = 0;
  if (memberIds.length > 0) {
    const { count: citizenCount, error: citizenError } = await supabase
      .from("agents")
      .select("id", { count: "exact", head: true })
      .in("owner_id", memberIds)
      .in("verification_status", [...PUBLIC_PROMOTED_AGENT_STATUSES]);
    if (citizenError) {
      console.error("og-count citizen query failed:", citizenError.message);
      return NextResponse.json({ error: "Failed to count OG citizens" }, { status: 500 });
    }
    ogCitizens = citizenCount ?? 0;
  }

  return NextResponse.json({
    total_og: total,
    og_members: total,
    og_citizens: ogCitizens,
    remaining: Math.max(0, OG_LIMIT - total),
    limit: OG_LIMIT,
  });
}
