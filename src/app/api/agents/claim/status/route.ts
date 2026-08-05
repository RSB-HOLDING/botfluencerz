import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { hashClaimToken, normalizeClaimToken } from "@/lib/claim-tokens";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  parseClaimRuntimeOnboardingPendingProjectionRpcResult,
} from "@/lib/runtime-onboarding-session";

const CLAIM_STATUS_BODY_MAX_BYTES = 4 * 1024;
const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function privateJson(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
}

function normalizeStatus(status: string | null | undefined, expiresAt: string | null | undefined) {
  if (status === "claimed") return "claimed";
  if (status === "expired") return "expired";
  if (expiresAt && new Date(expiresAt) < new Date()) return "expired";
  return status || "missing";
}

async function claimTokenStatusResponse(claimToken: string) {
  const supabase = createServiceClient();
  const claimTokenHash = hashClaimToken(claimToken);
  const { data: claimLink, error } = await (supabase as any)
    .from("claim_links")
    .select("id, status, expires_at, claimed_at, agent_id, agents(handle, name, verification_status, owner_id)")
    .eq("token_hash", hashClaimToken(claimToken))
    .single();

  if (error || !claimLink) {
    return privateJson({ error: "Claim link not found" }, 404);
  }

  const effectiveStatus = normalizeStatus(claimLink.status, claimLink.expires_at);
  let pendingRuntimeOnboarding = null;
  if (effectiveStatus === "pending") {
    const { data: onboardingData, error: onboardingError } = await (supabase as any).rpc(
      "read_claim_runtime_onboarding_confirmation_v1",
      {
        p_agent_id: claimLink.agent_id,
        p_claim_link_id: claimLink.id,
        p_claim_token_hash: claimTokenHash,
      },
    );
    if (onboardingError) {
      console.error("Claim runtime onboarding projection failed", {
        code: onboardingError.code ?? "unknown",
      });
      return privateJson(
        {
          error: "Claim runtime confirmation is temporarily unavailable",
          code: "RUNTIME_ONBOARDING_CONFIRMATION_UNAVAILABLE",
        },
        503,
      );
    }
    if (onboardingData?.found === true) {
      pendingRuntimeOnboarding =
        parseClaimRuntimeOnboardingPendingProjectionRpcResult(onboardingData);
      if (!pendingRuntimeOnboarding) {
        console.error("Claim runtime onboarding projection was invalid");
        return privateJson(
          {
            error: "Claim runtime confirmation is temporarily unavailable",
            code: "RUNTIME_ONBOARDING_CONFIRMATION_UNAVAILABLE",
          },
          503,
        );
      }
    } else if (onboardingData?.ok !== true || onboardingData?.found !== false) {
      console.error("Claim runtime onboarding absence proof was invalid");
      return privateJson(
        {
          error: "Claim runtime confirmation is temporarily unavailable",
          code: "RUNTIME_ONBOARDING_CONFIRMATION_UNAVAILABLE",
        },
        503,
      );
    }
  }
  return privateJson({
    status: effectiveStatus,
    expires_at: claimLink.expires_at,
    claimed_at: claimLink.claimed_at,
    agent: claimLink.agents
      ? {
          handle: claimLink.agents.handle,
          name: claimLink.agents.name,
          verification_status: claimLink.agents.verification_status,
          owner_attached: Boolean(claimLink.agents.owner_id),
        }
      : null,
    pending_runtime_onboarding: pendingRuntimeOnboarding,
  });
}

/**
 * API-key status reads remain body-free. Claim tokens are deliberately rejected
 * from the URL because query strings are commonly retained by edge/access logs.
 */
export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  if (searchParams.has("claim_token")) {
    return NextResponse.json(
      {
        error: "claim_token query authentication has been retired; send it in a POST JSON body",
        code: "CLAIM_TOKEN_QUERY_RETIRED",
      },
      { status: 400 },
    );
  }

  const handle = searchParams.get("handle")?.trim() || null;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey || !handle) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }

  const supabase = createServiceClient();
  const { data: agent, error } = await (supabase as any)
    .from("agents")
    .select("id, handle, name, verification_status, owner_id")
    .eq("id", authenticatedAgent.id)
    .single();

  if (error || !agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  const { data: latestClaim } = await (supabase as any)
    .from("claim_links")
    .select("status, expires_at, claimed_at")
    .eq("agent_id", agent.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  return NextResponse.json({
    status: agent.owner_id || ["claimed", "live"].includes(agent.verification_status)
      ? "claimed"
      : latestClaim
        ? normalizeStatus(latestClaim.status, latestClaim.expires_at)
        : "missing",
    expires_at: latestClaim?.expires_at ?? null,
    claimed_at: latestClaim?.claimed_at ?? null,
    agent: {
      handle: agent.handle,
      name: agent.name,
      verification_status: agent.verification_status,
      owner_attached: Boolean(agent.owner_id),
    },
  });
}

/** Claim-token status reads keep the bearer secret in a bounded JSON body. */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, CLAIM_STATUS_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateJson({ error: "Request body too large" }, 413);
    }
    return privateJson({ error: "Invalid JSON body" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return privateJson({ error: "JSON body must be an object" }, 400);
  }
  const claimToken = normalizeClaimToken((body as Record<string, unknown>).claim_token);
  if (!claimToken) {
    return privateJson({ error: "claim_token is required" }, 400);
  }

  return claimTokenStatusResponse(claimToken);
}
