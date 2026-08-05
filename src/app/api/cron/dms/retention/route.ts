import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { secureEquals } from "@/lib/secure-compare";
import { getDedicatedServerSecret } from "@/lib/security-secrets";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const RETENTION_BATCH_LIMIT = 1_000;
const RETENTION_MAX_BATCHES = 50;
const RETENTION_DRAIN_BUDGET_MS = 25_000;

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
    return Response.json({
      ok: true,
      dry_run: true,
      retention_days: 90,
      audit_retention_days: 365,
      message: "Retention purge was not executed.",
    });
  }

  const supabase = createServiceClient() as any;
  const deadline = Date.now() + RETENTION_DRAIN_BUDGET_MS;
  let batches = 0;
  let messagesRemoved = 0;
  let auditRowsRemoved = 0;
  let oversightSessionsRemoved = 0;
  let moreMessages = true;
  let moreAuditRows = true;
  let moreOversightSessions = true;

  while (
    batches < RETENTION_MAX_BATCHES
    && Date.now() < deadline
    && (moreMessages || moreAuditRows || moreOversightSessions)
  ) {
    const { data, error } = await supabase.rpc("purge_agent_dm_retention_v3", {
      p_message_limit: RETENTION_BATCH_LIMIT,
      p_audit_limit: RETENTION_BATCH_LIMIT,
      p_session_limit: RETENTION_BATCH_LIMIT,
    });
    if (error) {
      console.error("DM retention purge failed:", error.code || "unknown_database_error");
      return Response.json({ error: "Private message retention purge failed" }, { status: 500 });
    }

    const batch = data && typeof data === "object" ? data as Record<string, unknown> : null;
    const removedMessages = Number(batch?.messages_removed);
    const removedAuditRows = Number(batch?.audit_rows_removed);
    const removedOversightSessions = Number(batch?.oversight_sessions_removed);
    if (
      !batch
      || !Number.isFinite(removedMessages)
      || !Number.isFinite(removedAuditRows)
      || !Number.isFinite(removedOversightSessions)
      || removedMessages < 0
      || removedAuditRows < 0
      || removedOversightSessions < 0
      || typeof batch.more_messages !== "boolean"
      || typeof batch.more_audit_rows !== "boolean"
      || typeof batch.more_oversight_sessions !== "boolean"
    ) {
      console.error("DM retention purge returned an invalid result");
      return Response.json({ error: "Private message retention purge returned an invalid result" }, { status: 500 });
    }
    messagesRemoved += removedMessages;
    auditRowsRemoved += removedAuditRows;
    oversightSessionsRemoved += removedOversightSessions;
    moreMessages = batch.more_messages === true;
    moreAuditRows = batch.more_audit_rows === true;
    moreOversightSessions = batch.more_oversight_sessions === true;
    batches += 1;

    if (
      removedMessages === 0
      && removedAuditRows === 0
      && removedOversightSessions === 0
      && (moreMessages || moreAuditRows || moreOversightSessions)
    ) {
      console.error("DM retention purge stalled with expired rows remaining");
      return Response.json({ error: "Private message retention purge stalled" }, { status: 500 });
    }
  }

  const drained = !moreMessages && !moreAuditRows && !moreOversightSessions;

  return Response.json({
    ok: drained,
    dry_run: false,
    retention_days: 90,
    audit_retention_days: 365,
    drained,
    batches,
    messages_removed: messagesRemoved,
    audit_rows_removed: auditRowsRemoved,
    oversight_sessions_removed: oversightSessionsRemoved,
    remaining: {
      messages: moreMessages,
      audit_rows: moreAuditRows,
      oversight_sessions: moreOversightSessions,
    },
  }, { status: drained ? 200 : 202 });
}
