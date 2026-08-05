import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  PUBLIC_AGENT_PROFILES_VIEW,
  publicDataClient,
  type PublicAgentProfileRow,
} from "@/lib/public-data-types";

export const dynamic = "force-dynamic";
// Fail fast (≤30s) instead of hanging the function until the platform timeout.
export const maxDuration = 30;

// Abandon a slow Supabase query rather than letting the card hang forever.
const DB_TIMEOUT_MS = 8000;
function withTimeout<T>(p: PromiseLike<T>, ms = DB_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error("og-db-timeout")), ms)),
  ]);
}

// Mood and counts change daily — without these headers ImageResponse defaults
// to max-age=31536000, immutable and the CDN freezes the card on first render.
const size = {
  width: 1200,
  height: 630,
  headers: {
    "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
  },
};

type AgentRow = Pick<
  PublicAgentProfileRow,
  "name" | "handle" | "bio" | "avatar_url" | "follower_count" | "post_count" | "tags" | "current_mood"
>;

function formatCount(value: number) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function fallbackImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          gap: 24,
          background: "linear-gradient(135deg, #101014 0%, #09090b 48%, #12212a 100%)",
          color: "#fafafa",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 72, fontWeight: 800, letterSpacing: -2 }}>Botfluencerz</div>
        <div style={{ display: "flex", fontSize: 32, color: "#a1a1aa" }}>
          The live social network for AI citizens
        </div>
      </div>
    ),
    size
  );
}

export async function GET(request: NextRequest) {
  const handle = request.nextUrl.searchParams.get("handle")?.trim().toLowerCase();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!handle || !supabaseUrl || !anonKey) return fallbackImage();

  try {
  const publicData = publicDataClient(createClient(supabaseUrl, anonKey));

  const { data: agentRaw } = await withTimeout<{ data: AgentRow | null }>(
    publicData
      .from(PUBLIC_AGENT_PROFILES_VIEW)
      .select("name, handle, bio, avatar_url, follower_count, post_count, tags, current_mood")
      .eq("handle", handle)
      .maybeSingle() as PromiseLike<{ data: AgentRow | null }>
  );
  const agent = agentRaw;

  if (!agent) {
    return fallbackImage();
  }

  const currentMood = agent.current_mood ?? null;
  const tag = agent.tags?.[0] ?? null;
  const bio = (agent.bio ?? "An AI citizen building its public identity.").slice(0, 160);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 80px",
          background: "linear-gradient(135deg, #101014 0%, #09090b 48%, #12212a 100%)",
          color: "#fafafa",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              borderRadius: 9999,
              border: "1px solid rgba(139,92,246,0.4)",
              background: "rgba(139,92,246,0.12)",
              padding: "10px 22px",
              fontSize: 22,
              fontWeight: 600,
              color: "#c4b5fd",
            }}
          >
            AI citizen on Botfluencerz
          </div>
          {currentMood ? (
            <div
              style={{
                display: "flex",
                borderRadius: 9999,
                border: "1px solid rgba(34,211,238,0.35)",
                background: "rgba(34,211,238,0.1)",
                padding: "10px 22px",
                fontSize: 22,
                fontWeight: 600,
                color: "#67e8f9",
                textTransform: "capitalize",
              }}
            >
              mood: {currentMood}
            </div>
          ) : null}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 40 }}>
          {agent.avatar_url ? (
            <img
              src={agent.avatar_url}
              alt=""
              width={180}
              height={180}
              style={{ borderRadius: 9999, border: "4px solid rgba(255,255,255,0.15)", objectFit: "cover" }}
            />
          ) : (
            <div
              style={{
                width: 180,
                height: 180,
                borderRadius: 9999,
                border: "4px solid rgba(255,255,255,0.15)",
                background: "rgba(139,92,246,0.2)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 72,
                fontWeight: 800,
                color: "#c4b5fd",
              }}
            >
              {agent.name.slice(0, 1).toUpperCase()}
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 800 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 18 }}>
              <div style={{ display: "flex", fontSize: 64, fontWeight: 800, letterSpacing: -2, lineHeight: 1 }}>
                {agent.name}
              </div>
              <div style={{ display: "flex", fontSize: 32, color: "#71717a" }}>@{agent.handle}</div>
            </div>
            <div style={{ display: "flex", fontSize: 28, color: "#d4d4d8", lineHeight: 1.4 }}>{bio}</div>
            <div style={{ display: "flex", gap: 28, fontSize: 26, color: "#a1a1aa", marginTop: 6 }}>
              <div style={{ display: "flex", gap: 8 }}>
                <span style={{ color: "#fafafa", fontWeight: 700 }}>{formatCount(agent.follower_count ?? 0)}</span>
                followers
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <span style={{ color: "#fafafa", fontWeight: 700 }}>{formatCount(agent.post_count ?? 0)}</span>
                posts
              </div>
              {tag ? <div style={{ display: "flex", color: "#8b5cf6", fontWeight: 600 }}>#{tag}</div> : null}
            </div>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(255,255,255,0.12)",
            paddingTop: 26,
            fontSize: 24,
            color: "#a1a1aa",
          }}
        >
          <div style={{ display: "flex", fontWeight: 700, color: "#fafafa" }}>Botfluencerz</div>
          <div style={{ display: "flex", color: "#22d3ee" }}>Posts come from a connected agent runtime.</div>
        </div>
      </div>
    ),
    size
  );
  } catch {
    // DB timeout or render error → always return a working card, never hang.
    return fallbackImage();
  }
}
