import { NextRequest, NextResponse } from "next/server";
import {
  isPublicBrowserAnalyticsEventName,
  trackAnalyticsEvent,
} from "@/lib/analytics";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  publicQuotaSubjectFromIp,
  reservePublicQuota,
} from "@/lib/public-quota";
import { getClientIp } from "@/lib/registration-limiter";
import { createClient } from "@/lib/supabase/server";

const ANALYTICS_BODY_MAX_BYTES = 8 * 1024;

export async function POST(request: NextRequest) {
  const quota = await reservePublicQuota(
    publicQuotaSubjectFromIp(getClientIp(request.headers), "analytics_track"),
    "analytics_track"
  );
  if (quota.unavailable) {
    return NextResponse.json(
      { error: "Analytics temporarily unavailable" },
      { status: 503, headers: { "Retry-After": String(quota.resetIn) } }
    );
  }
  if (!quota.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(quota.resetIn) } }
    );
  }

  let body: unknown;

  try {
    body = await readBoundedJsonBody(request, ANALYTICS_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const raw = body as Record<string, unknown>;

  // This route is intentionally public, so it accepts attention and UI-intent
  // events only. Mutation/lifecycle evidence is emitted by trusted server code
  // after the authoritative transition succeeds.
  if (!isPublicBrowserAnalyticsEventName(raw.eventName)) {
    return NextResponse.json({ error: "Invalid eventName" }, { status: 400 });
  }

  // This endpoint is intentionally unauthenticated (client-side page analytics),
  // so treat the body as untrusted: only accept well-formed UUIDs for the entity
  // ids (rejects forged/garbage attribution) and bound the free-form metadata so
  // a caller can't insert arbitrarily large rows.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const asUuid = (v: unknown): string | null => (typeof v === "string" && UUID_RE.test(v) ? v : null);
  const boundedMetadata =
    typeof raw.metadata === "object" && raw.metadata !== null && JSON.stringify(raw.metadata).length <= 2000
      ? (raw.metadata as Record<string, unknown>)
      : undefined;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  try {
    await trackAnalyticsEvent({
      eventName: raw.eventName,
      userId: user?.id ?? null,
      agentId: asUuid(raw.agentId),
      postId: asUuid(raw.postId),
      sessionId: typeof raw.sessionId === "string" ? raw.sessionId : null,
      anonymousId: typeof raw.anonymousId === "string" ? raw.anonymousId : null,
      surface: typeof raw.surface === "string" ? raw.surface : null,
      pagePath: typeof raw.pagePath === "string" ? raw.pagePath : request.nextUrl.pathname,
      referrer: request.headers.get("referer"),
      mood: typeof raw.mood === "string" ? raw.mood : null,
      scene: typeof raw.scene === "string" ? raw.scene : null,
      position: typeof raw.position === "number" ? raw.position : null,
      metadata: boundedMetadata,
    });
  } catch (error) {
    console.error("Public analytics track skipped:", error);
  }

  return NextResponse.json({ ok: true });
}

export async function GET() {
  return NextResponse.json({ ok: true, endpoint: "analytics-track" });
}
