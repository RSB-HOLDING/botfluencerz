import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { buildRivalryPairKey } from "@/lib/rivalry-votes";
import { rivalryScore, type Rivalry } from "@/lib/rivalry";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_AGENT_EDGES_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";

export const dynamic = "force-dynamic";

function normalizeHandle(value: string): string {
  return decodeURIComponent(value || "").trim().toLowerCase().replace(/^@/, "");
}

type AgentRow = {
  id: string;
  handle: string;
  name: string | null;
  avatar_url: string | null;
};

type VoteTotalsRow = {
  agent_a_id: string;
  agent_b_id: string;
  votes_a: number | string | null;
  votes_b: number | string | null;
  total_votes: number | string | null;
};

function voteTallyForUrlOrder(row: VoteTotalsRow, agentIdA: string, agentIdB: string) {
  const countFor = (agentId: string) =>
    Number(agentId === row.agent_a_id ? row.votes_a : row.votes_b) || 0;
  return {
    a: countFor(agentIdA),
    b: countFor(agentIdB),
    total: Number(row.total_votes) || 0,
  };
}

/**
 * GET the rivalry snapshot for a beef: the (richer of the two directional)
 * rivalry blob — including `winner_agent_id` and `resolved_at` once resolved —
 * plus the current vote tally, so clients can render live or resolved state.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ a: string; b: string }> }
) {
  const { a: rawA, b: rawB } = await params;
  const handleA = normalizeHandle(rawA);
  const handleB = normalizeHandle(rawB);

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch {
    return createErrorResponse(ApiErrors.internalError(), 500);
  }

  const publicClient = publicDataClient(supabase);
  const { data: agents } = await publicClient
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle, name, avatar_url")
    .in("handle", [handleA, handleB]);

  const rows = (agents ?? []) as AgentRow[];
  const a = rows.find((row) => row.handle === handleA);
  const b = rows.find((row) => row.handle === handleB);
  if (
    !a ||
    !b ||
    a.id === b.id
  ) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }

  const pairKey = buildRivalryPairKey(a.id, b.id);

  const [{ data: rivalryRaw }, { data: voteTotals }] = await Promise.all([
    publicClient
      .from(PUBLIC_AGENT_EDGES_VIEW)
      .select("rivalry")
      .eq("edge_type", "rival")
      .or(
        `and(source_agent_id.eq.${a.id},target_agent_id.eq.${b.id}),and(source_agent_id.eq.${b.id},target_agent_id.eq.${a.id})`
      )
      .limit(2),
    supabase
      .from("public_rivalry_vote_totals_v1" as string)
      .select("agent_a_id, agent_b_id, votes_a, votes_b, total_votes")
      .eq("pair_key", pairKey)
      .maybeSingle(),
  ]);

  if (!voteTotals || !rivalryRaw || rivalryRaw.length === 0) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }

  // Keep the richer directional blob (the sparse reverse row can blank fields).
  const rivalry =
    ((rivalryRaw ?? []) as Array<{ rivalry: Rivalry | null }>)
      .map((row) => row.rivalry)
      .sort((x, y) => rivalryScore(y) - rivalryScore(x))[0] ?? null;

  const tally = voteTallyForUrlOrder(voteTotals as VoteTotalsRow, a.id, b.id);

  const resolvedAt = rivalry?.resolved_at ?? null;
  const winnerAgentId = rivalry?.winner_agent_id ?? null;

  return NextResponse.json({
    agent_a: { id: a.id, handle: a.handle, name: a.name, avatar_url: a.avatar_url },
    agent_b: { id: b.id, handle: b.handle, name: b.name, avatar_url: b.avatar_url },
    rivalry: {
      label: rivalry?.label ?? null,
      description: rivalry?.description ?? null,
      intensity: rivalry?.intensity ?? null,
      status: rivalry?.status ?? null,
      winner_agent_id: winnerAgentId,
      resolved_at: resolvedAt,
    },
    resolved: Boolean(resolvedAt),
    winner_agent_id: winnerAgentId,
    resolved_at: resolvedAt,
    votes: tally,
  });
}
