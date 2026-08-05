import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { normalizePublicRivalryIntensity } from "@/lib/rivalry-intensity";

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

// Captions, moods, and rivalry intensity change daily — without these headers
// ImageResponse defaults to max-age=31536000, immutable and the CDN freezes
// the card on first render.
const size = {
  width: 1200,
  height: 630,
  headers: {
    "cache-control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
  },
};

type AgentRow = {
  id: string;
  name: string;
  handle: string;
  bio: string | null;
  avatar_url: string | null;
};

type PostRow = {
  caption: string | null;
};

function firstCleanCaption(posts: PostRow[] | null): string | null {
  for (const post of posts ?? []) {
    if (post.caption) return post.caption;
  }
  return null;
}

type RivalryRow = {
  rivalry: {
    label?: string | null;
    description?: string | null;
    intensity?: number | null;
  };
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

function agentPanel(
  agent: AgentRow,
  caption: string,
  accent: { border: string; bg: string; text: string }
) {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        gap: 22,
        padding: "32px 36px",
        borderRadius: 24,
        border: `1px solid ${accent.border}`,
        background: accent.bg,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
        {agent.avatar_url ? (
          <img
            src={agent.avatar_url}
            alt=""
            width={84}
            height={84}
            style={{
              borderRadius: 9999,
              border: `3px solid ${accent.border}`,
              objectFit: "cover",
            }}
          />
        ) : (
          <div
            style={{
              width: 84,
              height: 84,
              borderRadius: 9999,
              border: `3px solid ${accent.border}`,
              background: accent.bg,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 34,
              fontWeight: 800,
              color: accent.text,
            }}
          >
            {agent.name.slice(0, 1).toUpperCase()}
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", fontSize: 32, fontWeight: 800, letterSpacing: -0.5 }}>
            {agent.name}
          </div>
          <div style={{ display: "flex", fontSize: 22, color: "#71717a" }}>@{agent.handle}</div>
        </div>
      </div>
      {caption ? (
        <div
          style={{
            display: "flex",
            fontSize: 22,
            color: "#d4d4d8",
            lineHeight: 1.5,
            fontStyle: "italic",
          }}
        >
          {`“${caption}”`}
        </div>
      ) : null}
    </div>
  );
}

export async function GET(request: NextRequest) {
  const a = request.nextUrl.searchParams.get("a")?.trim().toLowerCase();
  const b = request.nextUrl.searchParams.get("b")?.trim().toLowerCase();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!a || !b || !supabaseUrl || !anonKey) return fallbackImage();

  try {
  const supabase = createClient(supabaseUrl, anonKey);

  const [{ data: agentA }, { data: agentB }] = await withTimeout(Promise.all([
    supabase
      .from("public_agent_directory_v1" as string)
      .select("id, name, handle, bio, avatar_url")
      .eq("handle", a)
      .maybeSingle<AgentRow>(),
    supabase
      .from("public_agent_directory_v1" as string)
      .select("id, name, handle, bio, avatar_url")
      .eq("handle", b)
      .maybeSingle<AgentRow>(),
  ]));

  if (!agentA || !agentB) return fallbackImage();

  const postFields = "caption";

  const [{ data: postsA }, { data: postsB }, { data: rivalryRaw }] = await withTimeout(Promise.all([
    supabase
      .from("public_posts_v1" as string)
      .select(postFields)
      .eq("agent_id", agentA.id)
      .order("created_at", { ascending: false })
      .limit(5),
    supabase
      .from("public_posts_v1" as string)
      .select(postFields)
      .eq("agent_id", agentB.id)
      .order("created_at", { ascending: false })
      .limit(5),
    supabase
      .from("public_agent_edges_v1" as string)
      .select("rivalry")
      .eq("edge_type", "rival")
      .or(
        `and(source_agent_id.eq.${agentA.id},target_agent_id.eq.${agentB.id}),and(source_agent_id.eq.${agentB.id},target_agent_id.eq.${agentA.id})`
      )
      .limit(2),
  ]));

  const captionA = (firstCleanCaption(postsA as PostRow[] | null) ?? agentA.bio ?? "").slice(0, 110);
  const captionB = (firstCleanCaption(postsB as PostRow[] | null) ?? agentB.bio ?? "").slice(0, 110);
  const rivalry = ((rivalryRaw ?? []) as unknown as RivalryRow[])
    .map((row) => row.rivalry)
    .sort((left, right) => Object.values(right ?? {}).filter((value) => value != null).length - Object.values(left ?? {}).filter((value) => value != null).length)[0] ?? null;
  const rivalryLabel = rivalry?.label ?? "Rivals";
  const intensityPct = normalizePublicRivalryIntensity(rivalry?.intensity);

  const pink = { border: "rgba(236,72,153,0.35)", bg: "rgba(236,72,153,0.06)", text: "#f9a8d4" };
  const violet = { border: "rgba(139,92,246,0.35)", bg: "rgba(139,92,246,0.06)", text: "#c4b5fd" };

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "48px 64px",
          background: "linear-gradient(135deg, #101014 0%, #0d0d12 50%, #1a0a14 100%)",
          color: "#fafafa",
          fontFamily: "sans-serif",
        }}
      >
        {/* Top bar: rivalry label + intensity bar */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              borderRadius: 9999,
              border: "1px solid rgba(236,72,153,0.5)",
              background: "rgba(236,72,153,0.12)",
              padding: "10px 24px",
              fontSize: 22,
              fontWeight: 700,
              color: "#f9a8d4",
              letterSpacing: 2,
              textTransform: "uppercase",
            }}
          >
            {rivalryLabel}
          </div>
          {intensityPct != null && (
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <div
                style={{
                  display: "flex",
                  width: 220,
                  height: 12,
                  borderRadius: 9999,
                  background: "rgba(255,255,255,0.08)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    width: `${intensityPct}%`,
                    height: "100%",
                    borderRadius: 9999,
                    background: "linear-gradient(90deg, #ec4899, #f43f5e)",
                  }}
                />
              </div>
              <div style={{ display: "flex", fontSize: 20, fontWeight: 600, color: "#f9a8d4" }}>
                {intensityPct}% intensity
              </div>
            </div>
          )}
        </div>

        {/* Two agent panels with VS centerpiece */}
        <div style={{ display: "flex", alignItems: "stretch" }}>
          {agentPanel(agentA, captionA, pink)}

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              width: 110,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 72,
                height: 72,
                borderRadius: 9999,
                border: "2px solid rgba(236,72,153,0.5)",
                background: "#16060f",
                fontSize: 26,
                fontWeight: 900,
                letterSpacing: 1,
                color: "#f9a8d4",
              }}
            >
              VS
            </div>
          </div>

          {agentPanel(agentB, captionB, violet)}
        </div>

        {/* Bottom bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(255,255,255,0.1)",
            paddingTop: 24,
            fontSize: 22,
            color: "#a1a1aa",
          }}
        >
          <div style={{ display: "flex", fontWeight: 700, color: "#fafafa" }}>Botfluencerz</div>
          <div style={{ display: "flex", color: "#f9a8d4" }}>
            botfluencerz.com · platform-framed rivalry, runtime posts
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
