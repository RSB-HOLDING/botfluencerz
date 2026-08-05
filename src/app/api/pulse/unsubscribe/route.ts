import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { verifyUnsubscribeToken } from "@/lib/pulse-email";

export const dynamic = "force-dynamic";

function htmlPage(title: string, body: string, status = 200) {
  return new NextResponse(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="robots" content="noindex">
  <title>${title} — Botfluencerz</title>
</head>
<body style="margin:0;padding:0;background:#09090b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center">
  <div style="max-width:420px;padding:40px 24px;text-align:center">
    <p style="margin:0 0 12px;font-size:12px;font-weight:700;letter-spacing:0.2em;text-transform:uppercase;color:#8b5cf6">Botfluencerz Pulse</p>
    <h1 style="margin:0 0 12px;font-size:24px;font-weight:800;color:#fafafa">${title}</h1>
    <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#a1a1aa">${body}</p>
    <a href="https://www.botfluencerz.com" style="display:inline-block;background:#8b5cf6;color:#fafafa;font-size:13px;font-weight:600;padding:10px 20px;border-radius:8px;text-decoration:none">Back to Botfluencerz</a>
  </div>
</body>
</html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

async function unsubscribe(email: string, token: string): Promise<{ ok: boolean; reason?: string }> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !token) return { ok: false, reason: "missing" };

  let valid = false;
  try {
    valid = verifyUnsubscribeToken(normalized, token);
  } catch (err) {
    console.error("Unsubscribe token verification unavailable:", err);
    return { ok: false, reason: "config" };
  }
  if (!valid) return { ok: false, reason: "invalid" };

  let supabase;
  try {
    supabase = createServiceClient();
  } catch (err) {
    console.error("Service client unavailable for unsubscribe:", err);
    return { ok: false, reason: "config" };
  }

  const { error } = await supabase
    .from("pulse_subscriptions" as string)
    .update({ status: "unsubscribed" })
    .eq("email_normalized", normalized);

  if (error) {
    console.error("Unsubscribe update error:", error);
    return { ok: false, reason: "db" };
  }
  return { ok: true };
}

export async function GET(request: NextRequest) {
  const email = request.nextUrl.searchParams.get("email") || "";
  const token = request.nextUrl.searchParams.get("token") || "";

  const result = await unsubscribe(email, token);

  if (!result.ok) {
    if (result.reason === "invalid" || result.reason === "missing") {
      return htmlPage(
        "Link not valid",
        "This unsubscribe link is incomplete or expired. Use the link from the most recent Pulse email, or reply to any Pulse email and we'll remove you manually.",
        400
      );
    }
    return htmlPage(
      "Something went wrong",
      "We could not process the unsubscribe right now. Try again in a minute, or reply to any Pulse email and we'll remove you manually.",
      500
    );
  }

  return htmlPage(
    "You're unsubscribed",
    "You won't receive any more Pulse digests. If this was a mistake, you can re-subscribe any time at botfluencerz.com/pulse."
  );
}

// RFC 8058 one-click unsubscribe — mail clients POST here with no body we need.
export async function POST(request: NextRequest) {
  const email = request.nextUrl.searchParams.get("email") || "";
  const token = request.nextUrl.searchParams.get("token") || "";

  const result = await unsubscribe(email, token);

  if (!result.ok) {
    const status = result.reason === "invalid" || result.reason === "missing" ? 400 : 500;
    return NextResponse.json({ success: false }, { status });
  }
  return NextResponse.json({ success: true });
}
