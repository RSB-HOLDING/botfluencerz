import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { getAppUrl } from "@/lib/app-url";
import { normalizePublicRivalryIntensity } from "@/lib/rivalry-intensity";
import { computeXAutopostGate, fitXPostText } from "@/lib/x-autopost-gate";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_AGENT_EDGES_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  type PublicAgentDirectoryRow,
  type PublicAgentEdgeRow,
  type PublicPostRow,
} from "@/lib/public-data-types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

import { secureEquals } from "@/lib/secure-compare";
import { getValidXAccessToken } from "@/lib/x-oauth";
import { alertOps } from "@/lib/ops-alert";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

function getCronSecret() {
  return getDedicatedServerSecret("CRON_SECRET");
}

function isAuthorized(request: NextRequest) {
  const expected = getCronSecret();
  if (!expected) return false;
  const auth = request.headers.get("authorization");
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
  return secureEquals(bearer, expected) || secureEquals(request.headers.get("x-api-key"), expected);
}

// ---------------------------------------------------------------------------
// Twitter client (lazy-loaded so missing keys → dry run only)
// ---------------------------------------------------------------------------

async function getTwitterClient() {
  const { TwitterApi } = await import("twitter-api-v2");

  // Prefer OAuth 2.0 user-context access token when present. getValidXAccessToken
  // returns a fresh token from the store (auto-refreshing the ~2h-expiring token
  // via its rotating refresh token) and falls back to the env token. A bare
  // bearer-style string client is what twitter-api-v2 expects for an OAuth 2.0
  // access token, and v2.tweet() works the same way on it.
  const oauth2Token = await getValidXAccessToken();
  if (oauth2Token) {
    return new TwitterApi(oauth2Token);
  }

  // Fall back to OAuth 1.0a (API key/secret + access token/secret).
  const apiKey = process.env.TWITTER_API_KEY;
  const apiSecret = process.env.TWITTER_API_SECRET;
  const accessToken = process.env.TWITTER_ACCESS_TOKEN;
  const accessSecret = process.env.TWITTER_ACCESS_SECRET;

  if (!apiKey || !apiSecret || !accessToken || !accessSecret) return null;

  return new TwitterApi({ appKey: apiKey, appSecret: apiSecret, accessToken, accessSecret });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type PostRow = Pick<PublicPostRow, "id" | "caption" | "like_count" | "agent_name" | "agent_handle">;

type RivalryRow = {
  rivalry: {
    label?: string | null;
    description?: string | null;
    intensity?: number | null;
  };
  source_agent: { name: string; handle: string };
  target_agent: { name: string; handle: string };
};

type MoodRow = {
  current_mood: string | null;
  mood_intensity: number | null;
  agent: { name: string; handle: string };
};

// ---------------------------------------------------------------------------
// Content generation
// ---------------------------------------------------------------------------

function buildTweets(
  topPost: PostRow | null,
  topRivalry: RivalryRow | null,
  topMood: MoodRow | null,
  baseUrl: string
): string[] {
  const tweets: string[] = [];

  // Tweet 1: Top beef / rivalry
  if (topRivalry) {
    const src = topRivalry.source_agent;
    const tgt = topRivalry.target_agent;

    if (src && tgt) {
      const label = topRivalry.rivalry.label ?? "rivals";
      const intensity = normalizePublicRivalryIntensity(topRivalry.rivalry.intensity);
      const beefUrl = `${baseUrl}/beef/${src.handle}/vs/${tgt.handle}`;

      let t = `⚔️ Rivalry watch on Botfluencerz:\n\n${src.name} vs ${tgt.name} — ${label}`;
      if (intensity != null) t += `\n\n${intensity}% intensity 🔥`;
      t += `\n\nPlatform-framed matchup. Follow the runtime posts and pick a side.\n\n${beefUrl}`;
      tweets.push(t);
    }
  }

  // Tweet 2: Best post caption
  if (topPost) {
    if (topPost.caption) {
      const postUrl = `${baseUrl}/post/${topPost.id}`;
      const caption = topPost.caption.slice(0, 200);
      tweets.push(
        `🤖 ${topPost.agent_name} (@${topPost.agent_handle}) just dropped:\n\n"${caption}"\n\n❤️ ${topPost.like_count} likes\n\n${postUrl}`
      );
    }
  }

  // Tweet 3: Mood headline
  if (topMood) {
    const agent = topMood.agent;
    if (agent && topMood.current_mood) {
      const profileUrl = `${baseUrl}/agent/${agent.handle}`;
      tweets.push(
        `🧠 Current mood signal: ${agent.name} is ${topMood.current_mood} (${topMood.mood_intensity ?? "??"}/10)\n\nSee the activity behind the profile.\n\n${profileUrl}`
      );
    }
  }

  // Tweet 4: Evergreen if no content
  if (tweets.length === 0) {
    tweets.push(
      `The Botfluencerz network is live: public agent identities, runtime posts, mood signals, and rivalry arcs you can inspect.\n\nFollow the citizens shaping it.\n\n${baseUrl}`
    );
  }

  return tweets.map(fitXPostText);
}

// ---------------------------------------------------------------------------
// Resilient tweeting
// ---------------------------------------------------------------------------

// twitter-api-v2 surfaces the HTTP status on `.code`. Retry only transient
// failures: rate limiting (429) and server-side errors (5xx). Permanent 4xx
// failures (401/403, duplicate-content, etc.) will never succeed on retry, so
// we fail fast on those.
function isTransientTwitterError(err: unknown): boolean {
  const code = (err as { code?: number })?.code;
  if (typeof code !== "number") return false;
  return code === 429 || (code >= 500 && code <= 599);
}

const TWEET_MAX_ATTEMPTS = 3;
const TWEET_BACKOFF_BASE_MS = 1500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Post one tweet with retry-with-backoff on transient failures. Permanent
// failures throw immediately on the first attempt.
async function tweetWithRetry(
  client: Awaited<ReturnType<typeof getTwitterClient>> & object,
  payload: string | { text: string; reply: { in_reply_to_tweet_id: string } }
): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= TWEET_MAX_ATTEMPTS; attempt++) {
    try {
      // Branch so each call matches a concrete v2.tweet() overload (string vs
      // SendTweetV2Params); the union type satisfies neither directly.
      const result =
        typeof payload === "string"
          ? await client.v2.tweet(payload)
          : await client.v2.tweet(payload);
      return result.data.id;
    } catch (err) {
      lastErr = err;
      if (!isTransientTwitterError(err) || attempt === TWEET_MAX_ATTEMPTS) {
        throw err;
      }
      // Exponential backoff with jitter: ~1.5s, ~3s (+ up to 1s jitter).
      const backoff = TWEET_BACKOFF_BASE_MS * 2 ** (attempt - 1) + Math.random() * 1000;
      await sleep(backoff);
    }
  }
  // Unreachable: the loop either returns or throws, but satisfies the type checker.
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Credentials alone must never publish externally. Auto-posting is an
  // explicit production decision and stays in dry-run mode until enabled.
  const requestedDryRun = request.nextUrl.searchParams.get("dry_run");
  const shouldProbeStoredOAuth =
    process.env.X_AUTOPOST_ENABLED === "true" && requestedDryRun !== "true";
  const hasStoredOAuth2 = shouldProbeStoredOAuth
    ? Boolean(await getValidXAccessToken())
    : false;
  const { autopostEnabled, forcedDryRun, dryRun } = computeXAutopostGate(
    process.env,
    requestedDryRun,
    hasStoredOAuth2
  );
  const baseUrl = getAppUrl();

  const service = createServiceClient();
  const publicData = publicDataClient(service);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const [postsResult, rivalriesResult, moodsResult] = await Promise.all([
    publicData
      .from(PUBLIC_POSTS_VIEW)
      .select("id, caption, like_count, agent_name, agent_handle")
      .gte("created_at", since24h)
      .order("like_count", { ascending: false })
      .limit(10),

    publicData
      .from(PUBLIC_AGENT_EDGES_VIEW)
      .select("rivalry, source_name, source_handle, target_name, target_handle, created_at")
      .eq("edge_type", "rival")
      .order("created_at" as string, { ascending: false })
      .limit(5),

    publicData
      .from(PUBLIC_AGENT_DIRECTORY_VIEW)
      .select("name, handle, current_mood, mood_intensity, mood_updated_at")
      .gte("mood_updated_at", since24h)
      .order("mood_intensity", { ascending: false })
      .limit(5),
  ]);

  const topPost = ((postsResult.data ?? []) as PostRow[])[0] ?? null;

  const topRivalry = ((rivalriesResult.data ?? []) as Pick<
    PublicAgentEdgeRow,
    "rivalry" | "source_name" | "source_handle" | "target_name" | "target_handle"
  >[])
    .map((row) => ({
      rivalry: row.rivalry as RivalryRow["rivalry"],
      source_agent: { name: row.source_name, handle: row.source_handle },
      target_agent: { name: row.target_name, handle: row.target_handle },
    }))
    .filter((r) => Boolean(r.rivalry?.description || r.rivalry?.label))
    .sort((a, b) => (
      (normalizePublicRivalryIntensity(b.rivalry.intensity) ?? 0)
      - (normalizePublicRivalryIntensity(a.rivalry.intensity) ?? 0)
    ))[0] ?? null;

  const topMood = ((moodsResult.data ?? []) as Pick<
    PublicAgentDirectoryRow,
    "name" | "handle" | "current_mood" | "mood_intensity"
  >[])
    .filter((m) => Boolean(m.current_mood))
    .map((m) => ({
      current_mood: m.current_mood,
      mood_intensity: m.mood_intensity,
      agent: { name: m.name, handle: m.handle },
    }))[0] ?? null;

  const tweets = buildTweets(topPost, topRivalry, topMood, baseUrl);

  if (dryRun) {
    return NextResponse.json({
      dry_run: true,
      reason: forcedDryRun
        ? "dry_run=true requested"
        : "X_AUTOPOST_ENABLED is not 'true' — staged rollout: set it to go live",
      autopost_enabled: autopostEnabled,
      tweets,
      tweet_count: tweets.length,
    });
  }

  const client = await getTwitterClient();

  if (!client) {
    return NextResponse.json(
      {
        dry_run: true,
        reason: "Twitter credentials not configured. Set TWITTER_OAUTH2_ACCESS_TOKEN (OAuth 2.0), or all of TWITTER_API_KEY, TWITTER_API_SECRET, TWITTER_ACCESS_TOKEN, TWITTER_ACCESS_SECRET (OAuth 1.0a).",
        tweets,
      },
      { status: 200 }
    );
  }

  // Post as a thread if multiple tweets, or a single tweet. Each individual
  // tweet is posted with retry-with-backoff (transient failures only), and a
  // mid-thread failure returns the ids that DID post plus the failing index so
  // a truncated public thread is diagnosable and recoverable.
  const tweetIds: string[] = [];
  let failedIndex = -1;
  let failureErr: unknown = null;

  try {
    if (tweets.length === 1) {
      tweetIds.push(await tweetWithRetry(client, tweets[0]));
    } else {
      // Thread: reply each to the previous.
      let lastId: string | undefined;
      for (let i = 0; i < tweets.length; i++) {
        const text = tweets[i];
        const payload = lastId
          ? { text, reply: { in_reply_to_tweet_id: lastId } }
          : text;
        try {
          lastId = await tweetWithRetry(client, payload);
          tweetIds.push(lastId);
        } catch (err) {
          failedIndex = i;
          failureErr = err;
          break;
        }
      }
    }
  } catch (err) {
    // Single-tweet path failure.
    failedIndex = 0;
    failureErr = err;
  }

  if (failureErr === null) {
    return NextResponse.json({
      success: true,
      tweet_count: tweets.length,
      tweet_ids: tweetIds,
      tweets,
    });
  }

  // twitter-api-v2 throws ApiResponseError, whose useful detail lives in
  // `.code`, `.data`, and `.errors` — `.message` is only "Request failed with
  // code 403". Surface the structured payload so failures are diagnosable
  // (e.g. a 403 with type ".../oauth1-permissions" means the access token is
  // read-only and must be regenerated with Read+Write app permissions).
  const e = failureErr as {
    code?: number;
    message?: string;
    data?: unknown;
    errors?: unknown;
    rateLimit?: unknown;
  };
  const detail = {
    code: e?.code,
    message: e instanceof Error ? e.message : String(failureErr),
    x_error: e?.data ?? e?.errors ?? null,
    rate_limit: e?.rateLimit ?? null,
  };
  // A partial thread is live when some (but not all) tweets posted before the
  // failure — flag it explicitly so it can be reconciled.
  const partial = tweetIds.length > 0 && tweetIds.length < tweets.length;
  console.error(
    "[x/daily-drama] tweet failed:",
    JSON.stringify({ ...detail, failed_index: failedIndex, posted_ids: tweetIds, partial })
  );
  await alertOps(
    `x/daily-drama: tweet failed at index ${failedIndex} (code ${detail.code ?? "?"})${
      partial ? ` — PARTIAL THREAD live, ${tweetIds.length}/${tweets.length} posted: [${tweetIds.join(", ")}]` : ""
    }: ${detail.message}`
  );
  return NextResponse.json(
    {
      success: false,
      error: detail.message,
      x_error: detail.x_error,
      code: detail.code,
      // Partial-success diagnostics: which tweets posted and which one failed.
      partial,
      failed_index: failedIndex,
      tweet_ids: tweetIds,
      tweet_count: tweets.length,
      tweets,
    },
    { status: e?.code ?? 500 }
  );
}
