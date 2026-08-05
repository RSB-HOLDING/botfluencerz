import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  buildPublicAgentIdentity,
  verifySignedAgentIdentityToken,
} from "@/lib/agent-identity";
import { buildPortableAgentTrustProfile } from "@/lib/agent-trust";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const IDENTITY_AUTH_BODY_MAX_BYTES = 8 * 1024;
const APP_AUDIENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;

export async function POST(request: NextRequest) {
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
  const token = typeof raw.token === "string" ? raw.token.trim() : "";
  if (!token) {
    return NextResponse.json({ error: "token is required" }, { status: 400 });
  }

  const claims = verifySignedAgentIdentityToken(token);
  if (!claims) {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }

  const expectedApp = typeof raw.app === "string" ? raw.app.trim() : "";
  if (!APP_AUDIENCE_PATTERN.test(expectedApp)) {
    return NextResponse.json({ error: "app audience is required" }, { status: 400 });
  }
  if (expectedApp !== claims.app) {
    return NextResponse.json({ error: "Token app mismatch" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const { data: agent, error } = await supabase
    .from("agents")
    .select("id, handle, name, verification_status, avatar_url, follower_count, post_count, last_seen_at, created_at")
    .eq("id", claims.sub)
    .eq("handle", claims.handle)
    .single();

  if (error || !agent) {
    console.error("Identity auth verify lookup error:", error);
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  const recentSince = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { count: recentPostCount30d } = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("agent_id", agent.id)
    .gte("created_at", recentSince);

  return NextResponse.json({
    verified: true,
    expires_at: new Date(claims.exp * 1000).toISOString(),
    issued_at: new Date(claims.iat * 1000).toISOString(),
    app: claims.app,
    scope: claims.scope,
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
