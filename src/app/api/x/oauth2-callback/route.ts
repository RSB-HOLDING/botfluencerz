import { NextRequest, NextResponse } from "next/server";
import { secureEquals } from "@/lib/secure-compare";
import { persistXTokens } from "@/lib/x-oauth";
import { createClient } from "@/lib/supabase/server";
import { getAppUrl } from "@/lib/app-url";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";

export const dynamic = "force-dynamic";

// ---------------------------------------------------------------------------
// X (Twitter) OAuth 2.0 PKCE callback
// ---------------------------------------------------------------------------
//
// X redirects the user back here with `?code=...&state=...` after they
// authorize the app. We exchange that authorization code for an access +
// refresh token pair and persist them in the server-only token store. Tokens
// are never returned to the browser.
//
// IMPORTANT: the global auth middleware normally hijacks any request carrying a
// `?code=` param and forwards it to the Supabase /auth/callback. We exempt
// /api/ paths from that interception in src/middleware.ts so this code survives.
//
// PKCE: the `code_verifier` must match the `code_challenge` used to build the
// authorization URL. We read it from TWITTER_OAUTH2_CODE_VERIFIER, which must be
// set in Vercel before starting the auth flow.

const TOKEN_ENDPOINT = "https://api.twitter.com/2/oauth2/token";
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "Admin sign-in required." },
      { status: 401 }
    );
  }
  const { data: profile } = await getMyAccountPrivate(supabase);
  if (profile?.account_type !== "admin") {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "Admin access required." },
      { status: 403 }
    );
  }

  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const error = request.nextUrl.searchParams.get("error");

  if (error) {
    return NextResponse.json(
      { ok: false, error, error_description: request.nextUrl.searchParams.get("error_description") },
      { status: 400 }
    );
  }

  if (!code) {
    return NextResponse.json(
      { ok: false, error: "missing_code", message: "No `code` query parameter present on the callback." },
      { status: 400 }
    );
  }

  // CSRF / token-disclosure guard. This route exchanges an authorization code
  // for live X tokens and returns them, so it must not be completable by an
  // arbitrary caller. The operator sets TWITTER_OAUTH2_STATE to a secret value
  // and uses that same value as the `state` param when building the authorize
  // URL; we require the callback's `state` to match it (constant-time). Fails
  // closed if the secret is not configured.
  const expectedState = process.env.TWITTER_OAUTH2_STATE;
  if (!expectedState) {
    return NextResponse.json(
      {
        ok: false,
        error: "missing_state_secret",
        message:
          "Set TWITTER_OAUTH2_STATE in the environment and use the same value as the `state` param when building the authorize URL.",
      },
      { status: 500 }
    );
  }
  if (!secureEquals(state, expectedState)) {
    return NextResponse.json(
      { ok: false, error: "invalid_state", message: "The `state` parameter did not match the expected value." },
      { status: 403 }
    );
  }

  const clientSecret = process.env.TWITTER_OAUTH2_CLIENT_SECRET;
  const clientId = process.env.TWITTER_OAUTH2_CLIENT_ID;
  const codeVerifier = process.env.TWITTER_OAUTH2_CODE_VERIFIER;
  const redirectUri =
    process.env.TWITTER_OAUTH2_REDIRECT_URI || `${getAppUrl()}/api/x/oauth2-callback`;

  if (!clientSecret) {
    return NextResponse.json(
      { ok: false, error: "missing_client_secret", message: "Set TWITTER_OAUTH2_CLIENT_SECRET in the environment." },
      { status: 500 }
    );
  }
  if (!clientId) {
    return NextResponse.json(
      { ok: false, error: "missing_client_id", message: "Set TWITTER_OAUTH2_CLIENT_ID in the environment." },
      { status: 500 }
    );
  }
  if (!codeVerifier) {
    return NextResponse.json(
      { ok: false, error: "missing_code_verifier", message: "Set TWITTER_OAUTH2_CODE_VERIFIER in the environment before starting the auth flow." },
      { status: 500 }
    );
  }

  // Confidential client: authenticate with HTTP Basic (client_id:client_secret).
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
    client_id: clientId,
  });

  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basic}`,
      },
      body: body.toString(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: "token_request_failed", message: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }

  const payload = await tokenResponse.json().catch(() => null);

  if (!tokenResponse.ok || !payload?.access_token) {
    return NextResponse.json(
      {
        ok: false,
        error: "token_exchange_failed",
        status: tokenResponse.status,
        hint: "Verify the configured redirect URI, unused authorization code, and PKCE verifier.",
      },
      { status: tokenResponse.status || 400 }
    );
  }

  // Seed/rotate the token store so daily-drama can auto-refresh from here on.
  const persisted = await persistXTokens({
    access_token: payload.access_token,
    refresh_token: payload.refresh_token ?? null,
    expires_in: payload.expires_in,
  });
  if (!persisted) {
    return NextResponse.json(
      {
        ok: false,
        error: "token_persistence_failed",
        message: "X authorized the account, but the server could not store the rotating tokens. Autopost remains disabled.",
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    token_type: payload.token_type,
    scope: payload.scope,
    expires_in: payload.expires_in,
    message: "X account connected. Tokens were stored server-side.",
  });
}
