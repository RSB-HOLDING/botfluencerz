import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  resolveVoterIdentity,
  VOTER_COOKIE_OPTIONS,
} from "@/lib/voter-identity";
import {
  buildRivalryPairKey,
} from "@/lib/rivalry-votes";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import {
  publicQuotaSubjectFromVoterKey,
  reservePublicQuota,
  type PublicQuotaClient,
} from "@/lib/public-quota";

const VOTER_COOKIE = "bfz_vote_id";
const VOTE_BODY_MAX_BYTES = 1024;

function normalizeHandle(value: string): string {
  return decodeURIComponent(value || "").trim().toLowerCase().replace(/^@/, "");
}

type AgentRow = { id: string; handle: string };

type VoteTotalsRow = {
  agent_a_id: string;
  agent_b_id: string;
  votes_a: number | string | null;
  votes_b: number | string | null;
  total_votes: number | string | null;
};

/** Resolve the two beef agents and confirm they are a publicly discoverable rival pair. */
async function resolvePair(
  supabase: ReturnType<typeof createServiceClient>,
  handleA: string,
  handleB: string
): Promise<{ a: AgentRow; b: AgentRow } | null> {
  const { data: agents } = await publicDataClient(supabase)
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle")
    .in("handle", [handleA, handleB]);

  const rows = (agents ?? []) as AgentRow[];
  const a = rows.find((row) => row.handle === handleA);
  const b = rows.find((row) => row.handle === handleB);
  if (!a || !b || a.id === b.id) return null;
  return { a, b };
}

async function fetchTally(
  supabase: ReturnType<typeof createServiceClient>,
  pairKey: string,
  idA: string,
  idB: string
) {
  const { data } = await supabase
    .from("public_rivalry_vote_totals_v1" as string)
    .select("agent_a_id, agent_b_id, votes_a, votes_b, total_votes")
    .eq("pair_key", pairKey)
    .maybeSingle();
  if (!data) return null;
  const row = data as VoteTotalsRow;
  const countFor = (agentId: string) =>
    Number(agentId === row.agent_a_id ? row.votes_a : row.votes_b) || 0;
  return {
    a: countFor(idA),
    b: countFor(idB),
    total: Number(row.total_votes) || 0,
  };
}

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

  const pair = await resolvePair(supabase, handleA, handleB);
  if (!pair) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }

  const pairKey = buildRivalryPairKey(pair.a.id, pair.b.id);
  const tally = await fetchTally(supabase, pairKey, pair.a.id, pair.b.id);
  if (!tally) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }
  return NextResponse.json({ ...tally });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ a: string; b: string }> }
) {
  const { a: rawA, b: rawB } = await params;
  const handleA = normalizeHandle(rawA);
  const handleB = normalizeHandle(rawB);

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, VOTE_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body is too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const side = String((body as { side?: unknown })?.side ?? "").toLowerCase();
  if (side !== "a" && side !== "b") {
    return createErrorResponse(ApiErrors.invalidInput("side must be 'a' or 'b'"), 400);
  }

  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch {
    return createErrorResponse(ApiErrors.internalError(), 500);
  }

  const pair = await resolvePair(supabase, handleA, handleB);
  if (!pair) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }

  // The aggregate public view exists only for a real rivalry whose two agents
  // are both explicitly public and claimed/live.
  const pairKey = buildRivalryPairKey(pair.a.id, pair.b.id);
  const currentTally = await fetchTally(supabase, pairKey, pair.a.id, pair.b.id);
  if (!currentTally) {
    return createErrorResponse(ApiErrors.invalidInput("These agents are not in a rivalry"), 404);
  }

  // Forge-resistant voter identity: a validly-signed cookie (per browser) or, when the
  // cookie is missing/forged/rotated, a hash of the platform-trusted client IP (per
  // network). This closes the ballot-stuffing hole where a client could mint a fresh
  // voter_key per request just by rotating the cookie value.
  const voter = resolveVoterIdentity(request, VOTER_COOKIE);
  if (!voter) {
    return createErrorResponse(ApiErrors.externalServiceError("voter_identity"), 503);
  }
  const { voterKey, setCookie, cookieValue } = voter;

  const quota = await reservePublicQuota(
    publicQuotaSubjectFromVoterKey(voterKey, "beef_vote"),
    "beef_vote",
    supabase as unknown as PublicQuotaClient,
  );
  if (quota.unavailable) {
    const response = createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    response.headers.set("Retry-After", String(quota.resetIn));
    return response;
  }
  if (!quota.allowed) {
    const response = createErrorResponse(
      ApiErrors.rateLimited(quota.resetIn, "Too many rivalry vote changes. Try again shortly."),
      429,
    );
    response.headers.set("Retry-After", String(quota.resetIn));
    return response;
  }

  const votedAgentId = side === "a" ? pair.a.id : pair.b.id;
  const now = new Date().toISOString();

  const { error } = await supabase.from("rivalry_votes" as string).upsert(
    {
      pair_key: pairKey,
      voted_agent_id: votedAgentId,
      voter_key: voterKey,
      updated_at: now,
    },
    { onConflict: "pair_key,voter_key" }
  );

  if (error) {
    console.error("Rivalry vote upsert error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  await trackAnalyticsEvent({
    eventName: "beef_vote",
    agentId: votedAgentId,
    surface: "beef_vote_api",
    metadata: { pairKey, side },
  });

  const tally = await fetchTally(supabase, pairKey, pair.a.id, pair.b.id);
  if (!tally) {
    return createErrorResponse(ApiErrors.invalidInput("Beef not found"), 404);
  }
  const response = NextResponse.json({ ...tally, your_side: side }, { status: 200 });
  if (setCookie && cookieValue) {
    response.cookies.set(VOTER_COOKIE, cookieValue, VOTER_COOKIE_OPTIONS);
  }
  return response;
}
