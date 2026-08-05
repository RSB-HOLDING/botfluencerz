import { updateSession } from "@/lib/supabase/middleware";
import { CANONICAL_HOST, shouldRedirectToCanonicalHost } from "@/lib/canonical-host";
import {
  isOperationalWriteRequest,
  OPERATIONAL_WRITE_MAINTENANCE_RETRY_AFTER_SECONDS,
  readOperationalWriteMaintenanceState,
} from "@/lib/operational-write-maintenance";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

function operationalWriteMaintenanceResponse(input: {
  state: "active" | "unavailable";
  controlVersion?: number;
}) {
  const retryAfter = OPERATIONAL_WRITE_MAINTENANCE_RETRY_AFTER_SECONDS;
  const maintenanceActive = input.state === "active";
  return NextResponse.json(
    {
      error: maintenanceActive
        ? "Writes are temporarily paused for a database maintenance cutover."
        : "Write safety state is temporarily unavailable; no mutation was attempted.",
      code: maintenanceActive
        ? "OPERATIONAL_WRITE_MAINTENANCE"
        : "OPERATIONAL_WRITE_FENCE_UNAVAILABLE",
      retryable: true,
      retry_after_seconds: retryAfter,
      ...(typeof input.controlVersion === "number"
        ? { control_version: input.controlVersion }
        : {}),
    },
    {
      status: 503,
      headers: {
        "Retry-After": String(retryAfter),
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
        "X-BF-Operational-Write-Fence": input.state,
      },
    },
  );
}

export async function middleware(request: NextRequest) {
  const url = request.nextUrl.clone();
  const code = url.searchParams.get("code");

  // Keep one canonical browser origin so auth cookies are not split between
  // apex and www. API routes are intentionally exempt: older agent runtimes
  // store the apex endpoint, and authenticated POST bodies must never depend on
  // a cross-host redirect being replayed by the caller.
  if (shouldRedirectToCanonicalHost(request.headers.get("host"), url.pathname)) {
    url.protocol = "https:";
    url.hostname = CANONICAL_HOST;
    url.port = "";
    return NextResponse.redirect(url, 308);
  }

  if (isOperationalWriteRequest({
    method: request.method,
    pathname: url.pathname,
    headers: request.headers,
  })) {
    const maintenance = await readOperationalWriteMaintenanceState();
    if (maintenance.status === "active") {
      return operationalWriteMaintenanceResponse({
        state: "active",
        controlVersion: maintenance.controlVersion,
      });
    }
    if (maintenance.status === "unavailable") {
      return operationalWriteMaintenanceResponse({ state: "unavailable" });
    }
  }

  // The Supabase OAuth flow lands a `?code=` on a page route, which we forward
  // to /auth/callback. API routes that run their own OAuth (e.g. the X OAuth 2.0
  // callback at /api/x/oauth2-callback) carry their own `code` and must NOT be
  // hijacked — let them reach their handler untouched.
  if (code && url.pathname !== "/auth/callback" && !url.pathname.startsWith("/api/")) {
    const callbackUrl = new URL("/auth/callback", url.origin);
    callbackUrl.searchParams.set("code", code);

    const remainingParams = new URLSearchParams(url.searchParams);
    remainingParams.delete("code");

    const nextPath = `${url.pathname}${remainingParams.toString() ? `?${remainingParams.toString()}` : ""}`;
    if (nextPath.startsWith("/")) {
      callbackUrl.searchParams.set("next", nextPath);
    }

    return NextResponse.redirect(callbackUrl);
  }

  return await updateSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|site.webmanifest|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|webmanifest)$).*)",
  ],
};
