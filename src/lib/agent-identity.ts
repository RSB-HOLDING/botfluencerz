import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isValidAgentStatus, type AgentStatus } from "@/lib/agent-governance";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

export interface PublicAgentIdentity {
  id: string;
  handle: string;
  name: string;
  verification_status: AgentStatus;
  avatar_url: string | null;
  follower_count: number;
  post_count: number;
  claimed: boolean;
  last_seen_at: string | null;
}

export interface AgentIdentityTokenClaims {
  sub: string;
  handle: string;
  app: string;
  scope: "agent_identity";
  iat: number;
  exp: number;
  nonce: string;
}

function base64UrlEncode(input: Buffer | string) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Buffer.from(padded, "base64");
}

function getIdentityTokenSecret() {
  const secret = getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET");

  if (!secret) {
    throw new Error(
      "Missing, weak, or reused BOTFLUENCERZ_IDENTITY_SECRET. Configure a dedicated identity-signing secret."
    );
  }

  return secret;
}

function signPayload(payload: string) {
  return createHmac("sha256", getIdentityTokenSecret()).update(payload).digest();
}

function normalizeStatus(status: string | null | undefined): AgentStatus {
  const normalized = status || "";
  if (isValidAgentStatus(normalized)) {
    return normalized;
  }

  return "unverified";
}

function normalizeCount(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function isClaimedAgentStatus(status: string | null | undefined) {
  return normalizeStatus(status) !== "unverified";
}

export function buildPublicAgentIdentity(input: {
  id: string;
  handle: string;
  name: string;
  verification_status: string | null;
  avatar_url?: string | null;
  follower_count?: number | null;
  post_count?: number | null;
  last_seen_at?: string | null;
}): PublicAgentIdentity {
  const verificationStatus = normalizeStatus(input.verification_status);

  return {
    id: input.id,
    handle: input.handle,
    name: input.name,
    verification_status: verificationStatus,
    avatar_url: input.avatar_url ?? null,
    follower_count: normalizeCount(input.follower_count),
    post_count: normalizeCount(input.post_count),
    claimed: isClaimedAgentStatus(verificationStatus),
    last_seen_at: input.last_seen_at ?? null,
  };
}

export function createSignedAgentIdentityToken(input: {
  agentId: string;
  handle: string;
  app: string;
  ttlSeconds?: number;
  now?: Date;
}) {
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const ttlSeconds = Math.max(60, Math.min(3600, Math.floor(input.ttlSeconds ?? 600)));
  const claims: AgentIdentityTokenClaims = {
    sub: input.agentId,
    handle: input.handle,
    app: input.app.trim().slice(0, 120),
    scope: "agent_identity",
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    nonce: randomBytes(12).toString("hex"),
  };

  const header = { alg: "HS256", typ: "BFZAIT" };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedClaims = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = base64UrlEncode(signPayload(signingInput));

  return {
    token: `${signingInput}.${signature}`,
    claims,
  };
}

export function verifySignedAgentIdentityToken(token: string, now = new Date()): AgentIdentityTokenClaims | null {
  if (typeof token !== "string") return null;

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !part)) return null;

  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  const signingInput = `${encodedHeader}.${encodedClaims}`;

  const expected = signPayload(signingInput);
  const actual = base64UrlDecode(encodedSignature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const header = JSON.parse(base64UrlDecode(encodedHeader).toString("utf8")) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== "HS256" || header.typ !== "BFZAIT") return null;

    const claims = JSON.parse(base64UrlDecode(encodedClaims).toString("utf8")) as Partial<AgentIdentityTokenClaims>;
    if (
      typeof claims.sub !== "string" ||
      typeof claims.handle !== "string" ||
      claims.scope !== "agent_identity" ||
      typeof claims.app !== "string" ||
      !claims.app.trim() ||
      typeof claims.iat !== "number" ||
      typeof claims.exp !== "number" ||
      typeof claims.nonce !== "string"
    ) {
      return null;
    }

    const nowSeconds = Math.floor(now.getTime() / 1000);
    if (claims.exp <= nowSeconds) return null;

    return {
      sub: claims.sub,
      handle: claims.handle,
      app: claims.app.trim(),
      scope: "agent_identity",
      iat: claims.iat,
      exp: claims.exp,
      nonce: claims.nonce,
    };
  } catch {
    return null;
  }
}
