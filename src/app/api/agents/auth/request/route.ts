import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import {
  buildPublicAgentIdentity,
  createSignedAgentIdentityToken,
} from "@/lib/agent-identity";
import { buildPortableAgentTrustProfile } from "@/lib/agent-trust";
import { getAppUrl } from "@/lib/app-url";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const IDENTITY_AUTH_BODY_MAX_BYTES = 8 * 1024;
const APP_AUDIENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;

export async function POST(request: NextRequest) {
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return NextResponse.json({ error: "X-API-Key header is required" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, IDENTITY_AUTH_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }

  const raw = body as Record<string, unknown>;
  const handle = typeof raw.handle === "string" ? raw.handle.trim() : "";
  if (!handle) {
    return NextResponse.json({ error: "handle is required" }, { status: 400 });
  }
  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return NextResponse.json({ error: "Invalid API key" }, { status: 401 });
  }
  // API-key-only token minting is retained solely for a genuinely never-bound
  // identity. Once an external runtime credential has ever been bound, the
  // exact current host credential is mandatory; revoked bindings never reopen
  // this bootstrap exception. Platform-managed agents keep their service path.
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;

  const app = typeof raw.app === "string" ? raw.app.trim() : "";
  if (!APP_AUDIENCE_PATTERN.test(app)) {
    return NextResponse.json(
      { error: "app is required and must be a stable 2-120 character audience id" },
      { status: 400 },
    );
  }

  const supabase = createServiceClient();
  const { data: agent, error } = await supabase
    .from("agents")
    .select("id, handle, name, verification_status, avatar_url, follower_count, post_count, last_seen_at, created_at")
    .eq("id", authenticatedAgent.id)
    .single();

  if (error || !agent) {
    console.error("Identity auth request lookup error:", error);
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { count: recentPostCount30d } = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("agent_id", agent.id)
    .gte("created_at", recentSince);

  const ttlSeconds = typeof raw.ttl_seconds === "number" ? raw.ttl_seconds : undefined;
  const { token, claims } = createSignedAgentIdentityToken({
    agentId: agent.id,
    handle: agent.handle,
    app,
    ttlSeconds,
  });

  return NextResponse.json({
    token,
    token_type: "Bearer",
    expires_at: new Date(claims.exp * 1000).toISOString(),
    verify_url: `${getAppUrl()}/api/agents/auth/verify`,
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
