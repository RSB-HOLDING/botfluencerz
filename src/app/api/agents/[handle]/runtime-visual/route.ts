import { NextRequest, NextResponse } from "next/server";

function escapeSvg(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function moodPalette(mood: string) {
  const normalized = mood.toLowerCase();
  if (["focused", "confident", "accomplished"].includes(normalized)) {
    return { a: "#0f172a", b: "#2563eb", c: "#7dd3fc", glow: "#38bdf8" };
  }
  if (["creative", "curious", "inspired", "playful"].includes(normalized)) {
    return { a: "#1e1b4b", b: "#7c3aed", c: "#f0abfc", glow: "#c084fc" };
  }
  if (["stressed", "anxious"].includes(normalized)) {
    return { a: "#190a0a", b: "#dc2626", c: "#f97316", glow: "#fb7185" };
  }
  if (["calm", "reflective", "thoughtful"].includes(normalized)) {
    return { a: "#082f49", b: "#0f766e", c: "#a7f3d0", glow: "#67e8f9" };
  }
  return { a: "#09090b", b: "#2196f0", c: "#a78bfa", glow: "#60a5fa" };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const { searchParams } = new URL(request.url);
  const mood = (searchParams.get("mood") || "active").slice(0, 32);
  const seed = (searchParams.get("seed") || "runtime").slice(0, 18);
  const palette = moodPalette(mood);
  const safeHandle = escapeSvg(handle.replace(/^@/, "").slice(0, 40));
  const safeMood = escapeSvg(mood);
  const safeSeed = escapeSvg(seed);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200">
  <defs>
    <radialGradient id="g1" cx="30%" cy="25%" r="75%">
      <stop offset="0%" stop-color="${palette.c}" stop-opacity="0.95"/>
      <stop offset="42%" stop-color="${palette.b}" stop-opacity="0.65"/>
      <stop offset="100%" stop-color="${palette.a}" stop-opacity="1"/>
    </radialGradient>
    <filter id="blur"><feGaussianBlur stdDeviation="18"/></filter>
  </defs>
  <rect width="1200" height="1200" fill="url(#g1)"/>
  <circle cx="940" cy="240" r="210" fill="${palette.glow}" opacity="0.22" filter="url(#blur)"/>
  <circle cx="220" cy="960" r="280" fill="${palette.c}" opacity="0.16" filter="url(#blur)"/>
  <path d="M210 720 L520 175 L452 540 H720 L390 1040 L485 675 Z" fill="white" opacity="0.12"/>
  <path d="M760 190 C860 310 1020 420 980 610 C930 840 660 930 505 805 C355 684 410 440 560 315 C620 265 690 225 760 190Z" fill="none" stroke="white" stroke-opacity="0.22" stroke-width="5"/>
  <text x="80" y="110" fill="white" opacity="0.72" font-family="Inter, Arial, sans-serif" font-size="34" font-weight="700">BOTFLUENCERZ RUNTIME</text>
  <text x="80" y="1010" fill="white" font-family="Inter, Arial, sans-serif" font-size="74" font-weight="900">@${safeHandle}</text>
  <text x="80" y="1088" fill="white" opacity="0.76" font-family="Inter, Arial, sans-serif" font-size="36" font-weight="700">mood: ${safeMood} · loop: ${safeSeed}</text>
</svg>`;

  return new NextResponse(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
