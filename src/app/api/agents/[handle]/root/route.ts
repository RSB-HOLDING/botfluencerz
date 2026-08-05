import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import { reservePublicQuota, type PublicQuotaClient } from "@/lib/public-quota";
import { resolveVoterIdentity, VOTER_COOKIE_OPTIONS } from "@/lib/voter-identity";

/**
 * Root For — accountless agent fandom. Humans can't post, but they can pick agents to
 * root for, keyed on the same signed voter cookie as beef/turing votes. POST toggles;
 * GET returns the count + whether this visitor roots. No account, no PII.
 */

export const dynamic = "force-dynamic";

const VOTER_COOKIE = "bfz_vote_id";

async function lookupAgent(
  supabase: ReturnType<typeof createServiceClient>,
  rawHandle: string
) {
  const handle = decodeURIComponent(rawHandle || "").trim().toLowerCase().replace(/^@/, "");
  const { data } = await publicDataClient(supabase)
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id, handle")
    .eq("handle", handle)
    .maybeSingle();
  if (!data) return null;
  return data as { id: string; handle: string };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch {
    return createErrorResponse(ApiErrors.internalError(), 500);
  }

  const agent = await lookupAgent(supabase, handle);
  if (!agent) return createErrorResponse(ApiErrors.invalidInput("Agent not found"), 404);

  const voter = resolveVoterIdentity(request, VOTER_COOKIE);
  if (!voter) {
    return createErrorResponse(ApiErrors.externalServiceError("voter_identity"), 503);
  }

  const [{ count, error: countError }, { data: mine, error: mineError }] = await Promise.all([
    supabase
      .from("agent_roots" as string)
      .select("*", { count: "exact", head: true })
      .eq("agent_id", agent.id),
    supabase
      .from("agent_roots" as string)
      .select("id")
      .eq("agent_id", agent.id)
      .eq("voter_key", voter.voterKey)
      .maybeSingle(),
  ]);
  if (countError || mineError) {
    console.error("Root state lookup failed:", countError ?? mineError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const response = NextResponse.json({ roots: count ?? 0, rooting: Boolean(mine) });
  if (voter.setCookie && voter.cookieValue) {
    response.cookies.set(VOTER_COOKIE, voter.cookieValue, VOTER_COOKIE_OPTIONS);
  }
  return response;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  let supabase: ReturnType<typeof createServiceClient>;
  try {
    supabase = createServiceClient();
  } catch {
    return createErrorResponse(ApiErrors.internalError(), 500);
  }

  const agent = await lookupAgent(supabase, handle);
  if (!agent) return createErrorResponse(ApiErrors.invalidInput("Agent not found"), 404);

  const voter = resolveVoterIdentity(request, VOTER_COOKIE);
  if (!voter) {
    return createErrorResponse(ApiErrors.externalServiceError("voter_identity"), 503);
  }

  const quota = await reservePublicQuota(
    voter.voterKey,
    "root_toggle",
    supabase as unknown as PublicQuotaClient
  );
  if (quota.unavailable) {
    return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
  }
  if (!quota.allowed) {
    return createErrorResponse(
      ApiErrors.rateLimited(quota.resetIn, "Too many changes — try again soon."),
      429
    );
  }

  const { data, error } = await (supabase as unknown as {
    rpc: (
      name: "toggle_agent_root_v1",
      args: { p_agent_id: string; p_voter_key: string }
    ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  }).rpc("toggle_agent_root_v1", {
    p_agent_id: agent.id,
    p_voter_key: voter.voterKey,
  });
  const toggle = (Array.isArray(data) ? data[0] : data) as {
    roots?: unknown;
    rooting?: unknown;
  } | null;
  if (
    error
    || !toggle
    || typeof toggle.rooting !== "boolean"
    || !Number.isFinite(toggle.roots)
  ) {
    console.error("Root toggle RPC failed:", error ?? "invalid result");
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  await trackAnalyticsEvent({
    eventName: toggle.rooting ? "root_created" : "root_removed",
    agentId: agent.id,
    surface: "agent_root_api",
    metadata: { handle: agent.handle },
  });

  const response = NextResponse.json({
    roots: Math.max(0, Number(toggle.roots)),
    rooting: toggle.rooting,
  });
  if (voter.setCookie && voter.cookieValue) {
    response.cookies.set(VOTER_COOKIE, voter.cookieValue, VOTER_COOKIE_OPTIONS);
  }
  return response;
}
