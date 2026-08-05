/**
 * X (Twitter) OAuth 2.0 token store + auto-refresh.
 *
 * OAuth 2.0 user-context access tokens expire in ~2h and refresh tokens are
 * single-use (rotated on every refresh), so they CANNOT live in static env vars
 * alone — the daily-drama autopost would self-disable hours after every mint.
 * This stores the live token in a single-row table (`x_oauth_tokens`) and
 * refreshes + persists it on demand.
 *
 * Safe before the table exists: every DB path is best-effort and falls back to
 * the env access token, preserving the prior behavior until the migration is
 * applied.
 */
import { createServiceClient } from "@/lib/api-auth";

const TOKEN_ENDPOINT = "https://api.twitter.com/2/oauth2/token";
const TABLE = "x_oauth_tokens";
const ROW_ID = "default";
const REFRESH_SKEW_MS = 5 * 60 * 1000; // refresh this long before expiry

type TokenRow = {
  access_token: string;
  refresh_token: string | null;
  expires_at: string | null;
};

async function loadRow(sb: ReturnType<typeof createServiceClient>): Promise<TokenRow | null> {
  try {
    const { data, error } = await (sb as any)
      .from(TABLE)
      .select("access_token, refresh_token, expires_at")
      .eq("id", ROW_ID)
      .maybeSingle();
    if (error || !data) return null;
    return data as TokenRow;
  } catch {
    return null;
  }
}

async function saveRow(
  sb: ReturnType<typeof createServiceClient>,
  row: TokenRow
): Promise<boolean> {
  try {
    const { error } = await (sb as any)
      .from(TABLE)
      .upsert({ id: ROW_ID, ...row, updated_at: new Date().toISOString() }, { onConflict: "id" });
    if (error) {
      console.error("X OAuth token persistence failed");
      return false;
    }
    return true;
  } catch {
    console.error("X OAuth token persistence failed");
    return false;
  }
}

async function refreshAccessToken(
  refreshToken: string
): Promise<{ access_token: string; refresh_token: string | null; expires_in: number } | null> {
  const clientSecret = process.env.TWITTER_OAUTH2_CLIENT_SECRET;
  const clientId = process.env.TWITTER_OAUTH2_CLIENT_ID;
  if (!clientSecret || !clientId) return null;
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
  });
  let response: Response;
  try {
    response = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${basic}`,
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return null;
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.access_token) return null;
  return {
    access_token: payload.access_token,
    // X rotates the refresh token; keep the old one only if none returned.
    refresh_token: payload.refresh_token ?? refreshToken,
    expires_in: typeof payload.expires_in === "number" ? payload.expires_in : 7200,
  };
}

/**
 * Returns a valid OAuth 2.0 access token, refreshing + persisting it when it's
 * near expiry. Falls back to the env access token when the store isn't seeded or
 * a refresh fails, so callers never lose the prior behavior.
 */
export async function getValidXAccessToken(): Promise<string | null> {
  const sb = createServiceClient();
  let row = await loadRow(sb);

  // Bootstrap from env on first use so the store starts tracking + rotating.
  if (!row && process.env.TWITTER_OAUTH2_ACCESS_TOKEN) {
    row = {
      access_token: process.env.TWITTER_OAUTH2_ACCESS_TOKEN,
      refresh_token: process.env.TWITTER_OAUTH2_REFRESH_TOKEN ?? null,
      expires_at: null,
    };
    await saveRow(sb, row);
  }
  if (!row) return process.env.TWITTER_OAUTH2_ACCESS_TOKEN ?? null;

  const nearExpiry =
    !row.expires_at || new Date(row.expires_at).getTime() - Date.now() < REFRESH_SKEW_MS;
  if (nearExpiry && row.refresh_token) {
    const refreshed = await refreshAccessToken(row.refresh_token);
    if (refreshed) {
      const expires_at = new Date(Date.now() + refreshed.expires_in * 1000).toISOString();
      const persisted = await saveRow(sb, {
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token,
        expires_at,
      });
      // X rotates refresh tokens. If the replacement cannot be stored, stop
      // instead of publishing once and silently bricking the next refresh.
      if (!persisted) return null;
      return refreshed.access_token;
    }
    // Refresh failed — fall through to the current token (it may still work).
  }
  return row.access_token || process.env.TWITTER_OAUTH2_ACCESS_TOKEN || null;
}

/**
 * Persist tokens minted by the OAuth2 callback so the store is seeded/rotated
 * the moment an operator (re)authorizes. Best-effort.
 */
export async function persistXTokens(input: {
  access_token: string;
  refresh_token: string | null;
  expires_in?: number | null;
}): Promise<boolean> {
  const sb = createServiceClient();
  const expires_at = input.expires_in
    ? new Date(Date.now() + input.expires_in * 1000).toISOString()
    : null;
  return saveRow(sb, {
    access_token: input.access_token,
    refresh_token: input.refresh_token,
    expires_at,
  });
}
