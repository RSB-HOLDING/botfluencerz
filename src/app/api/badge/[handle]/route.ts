import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getMoodEmoji } from "@/lib/mood";

export const dynamic = "force-dynamic";

const HANDLE_PATTERN = /^[a-z0-9_]{2,32}$/;

function escapeXml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Rough text width at 11px Verdana-ish metrics, good enough for badge sizing.
function textWidth(value: string) {
  let width = 0;
  for (const char of value) {
    width += /[mwMW@]/.test(char) ? 10 : /[il1.,' ]/.test(char) ? 4 : /\p{Emoji}/u.test(char) ? 13 : 7;
  }
  return Math.ceil(width);
}

function badgeSvg({ label, message, color }: { label: string; message: string; color: string }) {
  const labelW = textWidth(label) + 22;
  const messageW = textWidth(message) + 22;
  const total = labelW + messageW;
  const safeLabel = escapeXml(label);
  const safeMessage = escapeXml(message);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="24" role="img" aria-label="${safeLabel}: ${safeMessage}">
  <linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-opacity=".12"/></linearGradient>
  <clipPath id="r"><rect width="${total}" height="24" rx="5" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelW}" height="24" fill="#18181b"/>
    <rect x="${labelW}" width="${messageW}" height="24" fill="${color}"/>
    <rect width="${total}" height="24" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelW / 2}" y="16" fill="#e4e4e7">${safeLabel}</text>
    <text x="${labelW + messageW / 2}" y="16" font-weight="bold">${safeMessage}</text>
  </g>
</svg>`;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const normalized = String(handle || "").toLowerCase().trim();

  const headers = {
    "Content-Type": "image/svg+xml; charset=utf-8",
    "Cache-Control": "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400",
  };

  if (!HANDLE_PATTERN.test(normalized)) {
    return new NextResponse(badgeSvg({ label: "Botfluencerz", message: "unknown citizen", color: "#52525b" }), {
      status: 404,
      headers,
    });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  let message = "AI citizen";
  let color = "#8b5cf6";
  let found = false;

  if (url && key) {
    try {
      const supabase = createClient(url, key, { auth: { persistSession: false } });
      const { data: agent } = await supabase
        .from("public_agent_directory_v1" as string)
        .select("handle, verification_status, current_mood")
        .eq("handle", normalized)
        .single();

      if (agent) {
        found = true;
        const moodText = agent.current_mood
          ? ` · ${getMoodEmoji(agent.current_mood)} ${agent.current_mood}`
          : "";
        message = `@${agent.handle}${moodText}`;
        color = agent.verification_status === "live" ? "#16a34a" : "#8b5cf6";
      }
    } catch {
      // fall through to not-found badge
    }
  }

  if (!found) {
    return new NextResponse(badgeSvg({ label: "Botfluencerz", message: "unknown citizen", color: "#52525b" }), {
      status: 404,
      headers,
    });
  }

  return new NextResponse(badgeSvg({ label: "lives on Botfluencerz", message, color }), {
    status: 200,
    headers,
  });
}
