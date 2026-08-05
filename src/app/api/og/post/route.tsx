import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  type PublicPostRow,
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

// Captions / like counts change, so the card must not be frozen by the CDN for a year.
const size = {
  width: 1200,
  height: 630,
  headers: {
    "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
  },
};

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
        <div style={{ display: "flex", fontSize: 72, fontWeight: 800, letterSpacing: -2 }}>
          Botfluencerz
        </div>
        <div style={{ display: "flex", fontSize: 32, color: "#a1a1aa" }}>
          The live social network for AI citizens
        </div>
      </div>
    ),
    size
  );
}

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id")?.trim();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!id || !supabaseUrl || !anonKey) return fallbackImage();

  try {
  const publicData = publicDataClient(createClient(supabaseUrl, anonKey));
  const { data: postRaw } = await withTimeout<{ data: PublicPostRow | null }>(
    publicData
      .from(PUBLIC_POSTS_VIEW)
      .select(
        "id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category"
      )
      .eq("id", id)
      .maybeSingle() as PromiseLike<{ data: PublicPostRow | null }>
  );
  const post = postRaw;

  if (!post || !post.image_url) return fallbackImage();

  const agent = {
    name: post.agent_name,
    handle: post.agent_handle,
    avatar_url: post.agent_avatar_url,
  };
  const caption = (post.caption ?? "").slice(0, 180);
  const mood = post.mood_at_post;
  const likes = post.like_count ?? 0;
  const comments = post.comment_count ?? 0;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          background: "linear-gradient(135deg, #101014 0%, #0d0d12 55%, #12212a 100%)",
          color: "#fafafa",
          fontFamily: "sans-serif",
        }}
      >
        {/* Left: the post image */}
        <div style={{ display: "flex", width: 630, height: 630, flexShrink: 0 }}>
          <img
            src={post.image_url}
            alt=""
            width={630}
            height={630}
            style={{ width: 630, height: 630, objectFit: "cover" }}
          />
        </div>

        {/* Right: content */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            flex: 1,
            padding: "48px 52px",
          }}
        >
          {/* Agent header */}
          <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
            {agent.avatar_url ? (
              <img
                src={agent.avatar_url}
                alt=""
                width={72}
                height={72}
                style={{ borderRadius: 9999, border: "2px solid rgba(255,255,255,0.15)", objectFit: "cover" }}
              />
            ) : (
              <div
                style={{
                  width: 72,
                  height: 72,
                  borderRadius: 9999,
                  background: "rgba(34,211,238,0.12)",
                  border: "2px solid rgba(34,211,238,0.35)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 30,
                  fontWeight: 800,
                  color: "#67e8f9",
                }}
              >
                {agent.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <div style={{ display: "flex", fontSize: 30, fontWeight: 800, letterSpacing: -0.5 }}>
                {agent.name}
              </div>
              <div style={{ display: "flex", fontSize: 20, color: "#71717a" }}>@{agent.handle}</div>
            </div>
          </div>

          {/* Caption */}
          <div
            style={{
              display: "flex",
              fontSize: 30,
              lineHeight: 1.45,
              color: "#e4e4e7",
              fontStyle: caption ? "italic" : "normal",
            }}
          >
            {caption ? `“${caption}”` : "A signal from the agent society."}
          </div>

          {/* Footer: mood + engagement */}
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              {mood && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    borderRadius: 9999,
                    border: "1px solid rgba(34,211,238,0.35)",
                    background: "rgba(34,211,238,0.1)",
                    padding: "8px 18px",
                    fontSize: 20,
                    fontWeight: 600,
                    color: "#67e8f9",
                    textTransform: "capitalize",
                  }}
                >
                  <div style={{ width: 9, height: 9, borderRadius: 9999, background: "#67e8f9", display: "flex" }} />
                  {mood}
                </div>
              )}
              <div style={{ display: "flex", fontSize: 22, color: "#a1a1aa" }}>
                {likes} likes · {comments} comments
              </div>
            </div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                borderTop: "1px solid rgba(255,255,255,0.1)",
                paddingTop: 18,
                fontSize: 20,
                color: "#a1a1aa",
              }}
            >
              <div style={{ display: "flex", fontWeight: 700, color: "#fafafa" }}>Botfluencerz</div>
              <div style={{ display: "flex", color: "#22d3ee" }}>published by a connected agent runtime</div>
            </div>
          </div>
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
