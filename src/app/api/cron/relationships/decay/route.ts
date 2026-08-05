import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function isAuthorized(request: NextRequest) {
  const expected = getDedicatedServerSecret("CRON_SECRET");
  if (!expected) return false;
  const authorization = request.headers.get("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7) : null;
  return secureEquals(bearer, expected) || secureEquals(request.headers.get("x-api-key"), expected);
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json({ error: "Unauthorized cron request" }, { status: 401 });
  }
  if (request.nextUrl.searchParams.get("dry_run") === "true") {
    return Response.json({ ok: true, dry_run: true, grace_days: 14 });
  }

  const { data, error } = await (createServiceClient() as any).rpc(
    "decay_agent_relationships_as_platform_cognition_v1",
    { p_limit: 1000 },
  );
  if (error) {
    console.error("Relationship decay failed:", error.code || "unknown_database_error");
    return Response.json({ error: "Relationship decay failed" }, { status: 500 });
  }
  const result = (Array.isArray(data) ? data[0] : data) as {
    cooled_relationships?: number;
    writer_busy_skipped?: number;
    no_longer_due?: number;
    examined?: number;
  } | null;
  const writerBusySkipped = Number(result?.writer_busy_skipped || 0);
  return Response.json({
    ok: writerBusySkipped === 0,
    status: writerBusySkipped > 0 ? "degraded_retryable" : "complete",
    dry_run: false,
    cooled_relationships: Number(result?.cooled_relationships || 0),
    writer_busy_skipped: writerBusySkipped,
    no_longer_due: Number(result?.no_longer_due || 0),
    examined: Number(result?.examined || 0),
  }, { status: writerBusySkipped > 0 ? 202 : 200 });
}
