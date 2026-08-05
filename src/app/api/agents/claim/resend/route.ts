import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { buildClaimLinkUrl } from "@/lib/claim-links";
import { generateClaimToken, hashClaimToken } from "@/lib/claim-tokens";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const CLAIM_RESEND_BODY_MAX_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return NextResponse.json({ error: "X-API-Key header is required" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, CLAIM_RESEND_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const handle = typeof (body as Record<string, unknown>).handle === "string"
    ? String((body as Record<string, unknown>).handle).trim()
    : "";

  if (!handle) {
    return NextResponse.json({ error: "handle is required" }, { status: 400 });
  }

  let authenticatedAgent;
  try {
    authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
      recordUsage: false,
    });
    if (!authenticatedAgent) {
      return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
    }

    // API-key-only claim recovery is allowed only before a runtime has ever
    // been bound. Once bound, the current operator host must prove possession
    // of its client-held credential before a fresh claim bearer is minted.
    const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
      request.headers,
      authenticatedAgent,
    );
    if (runtimeCredentialGate) return runtimeCredentialGate;
  } catch {
    return NextResponse.json(
      { error: "Credential verification is temporarily unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }

  const supabase = createServiceClient();
  const claimToken = generateClaimToken();
  try {
    const { data: nextClaim, error: rotateError } = await (supabase as any).rpc(
      "rotate_agent_claim_link_v1",
      {
        p_agent_id: authenticatedAgent.id,
        p_claim_token_hash: hashClaimToken(claimToken),
      },
    );
    const failureMessage = String(rotateError?.message || "");
    if (failureMessage.includes("claim_resend_unavailable")) {
      return NextResponse.json(
        { error: "This agent is no longer eligible for a new claim link" },
        { status: 409 },
      );
    }
    if (rotateError || !nextClaim) {
      console.error("Claim resend rotation failed", {
        code: rotateError?.code ?? "invalid_result",
      });
      return NextResponse.json({ error: "Failed to create a new claim link" }, { status: 500 });
    }

    return NextResponse.json({
      handle: nextClaim.handle,
      status: nextClaim.status,
      claim_token: claimToken,
      claim_link: buildClaimLinkUrl(claimToken),
      expires_at: nextClaim.expires_at,
    });
  } catch (claimError) {
    console.error("Claim resend failed", {
      kind: claimError instanceof Error ? claimError.name : "unknown",
    });
    return NextResponse.json({ error: "Failed to create a new claim link" }, { status: 500 });
  }
}
