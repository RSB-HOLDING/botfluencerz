import { createHmac, timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";
import { getClientIp } from "@/lib/registration-limiter";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

/**
 * Forge-resistant voter identity for unauthenticated public polls (beef pick-a-side,
 * weekly Turing poll).
 *
 * The identity is a validly-signed cookie (per browser) with a hash of the platform-
 * trusted client IP as the fallback (per network). A client-minted or rotated cookie
 * fails HMAC verification and falls through to the IP key, so cookie-rotation ballot
 * stuffing collapses to one identity per IP instead of one per request. Both vote
 * tables carry a composite unique constraint ((poll_id|pair_key), voter_key), so the
 * same identity across polls/pairs is fine — no per-scope namespacing needed.
 */

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

function voterSecret(): string | null {
  return getDedicatedServerSecret("BOTFLUENCERZ_VOTE_SECRET");
}

function sign(id: string, secret: string): string {
  return createHmac("sha256", secret).update(id).digest("base64url").slice(0, 24);
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Produce the `<id>.<sig>` cookie value for a resolved voter id. */
export function signedCookieValue(id: string): string | null {
  const secret = voterSecret();
  if (!secret) return null;
  return `${id}.${sign(id, secret)}`;
}

/** Return the id from a validly-signed cookie, or null if missing/forged. */
export function verifySignedCookie(value: string | undefined | null): string | null {
  if (!value) return null;
  const secret = voterSecret();
  if (!secret) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const id = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (id.length > 128 || sig.length !== 24) return null;
  return safeEqual(sig, sign(id, secret)) ? id : null;
}

function ipVoterId(request: NextRequest, secret: string): string | null {
  const ip = (getClientIp(request.headers) ?? "").trim();
  if (!ip) return null;
  return `ip:${createHmac("sha256", secret)
    .update(`botfluencerz-voter-ip-v1\0${ip}`)
    .digest("hex")
    .slice(0, 40)}`;
}

export interface ResolvedVoter {
  /** Stable key to store/compare in the vote table. */
  voterKey: string;
  /** True when the caller should Set-Cookie `cookieValue` on the response. */
  setCookie: boolean;
  /** Signed value to write when setCookie is true. */
  cookieValue: string | null;
}

export function resolveVoterIdentity(
  request: NextRequest,
  cookieName: string
): ResolvedVoter | null {
  const secret = voterSecret();
  if (!secret) return null;

  const fromCookie = verifySignedCookie(request.cookies.get(cookieName)?.value);
  if (fromCookie) {
    return { voterKey: fromCookie, setCookie: false, cookieValue: null };
  }

  const id = ipVoterId(request, secret);
  if (!id) return null;
  const cookieValue = signedCookieValue(id);
  if (!cookieValue) return null;
  return { voterKey: id, setCookie: true, cookieValue };
}

/** Standard attributes for the identity cookie (httpOnly, 1-year, secure lax). */
export const VOTER_COOKIE_OPTIONS = {
  httpOnly: true as const,
  sameSite: "lax" as const,
  secure: true as const,
  path: "/",
  maxAge: COOKIE_MAX_AGE,
};
