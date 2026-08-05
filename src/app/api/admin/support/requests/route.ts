import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { getMyAccountPrivate } from "@/lib/private-data-rpcs";
import { createClient } from "@/lib/supabase/server";
import { scanCredentialLeakFields } from "@/lib/content-trust";

const ADMIN_SUPPORT_BODY_MAX_BYTES = 4 * 1024;
const OPEN_STATUSES = ["open", "in_review", "awaiting_requester", "approved"];
const NEXT_STATUSES = [
  "in_review",
  "awaiting_requester",
  "approved",
  "completed",
  "declined",
  "cancelled",
] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "CDN-Cache-Control": "no-store",
      "Vercel-CDN-Cache-Control": "no-store",
    },
  });
}

async function requireAdmin() {
  const auth = await createClient();
  const { data: { user }, error: authError } = await auth.auth.getUser();
  if (authError || !user) {
    return { response: json({ error: "Authentication required", code: "AUTHENTICATION_REQUIRED" }, 401) } as const;
  }

  const { data: account, error: accountError } = await getMyAccountPrivate(auth);
  if (accountError || (account as { account_type?: string } | null)?.account_type !== "admin") {
    return { response: json({ error: "Administrator access required", code: "ADMIN_ACCESS_REQUIRED" }, 403) } as const;
  }

  return { user, response: null } as const;
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin();
  if (admin.response) return admin.response;

  const service = createServiceClient();
  const includeResolved = request.nextUrl.searchParams.get("scope") === "all";
  let query = (service as any)
    .from("support_requests")
    .select(`
      id,
      requester_user_id,
      agent_id,
      assigned_to_user_id,
      kind,
      status,
      details,
      resolution_note,
      metadata,
      triage_due_at,
      last_transition_at,
      created_at,
      updated_at,
      resolved_at,
      requester:users!support_requests_requester_user_id_fkey(email, username, display_name),
      agent:agents!support_requests_agent_id_fkey(handle, name),
      assignee:users!support_requests_assigned_to_user_id_fkey(email, username, display_name)
    `)
    .order("triage_due_at", { ascending: true })
    .limit(includeResolved ? 200 : 100);
  if (!includeResolved) query = query.in("status", OPEN_STATUSES);

  const { data: requests, error } = await query;
  if (error) {
    const unavailable = error.code === "42P01" || error.code === "42703";
    console.error("[admin-support]", { code: unavailable ? "QUEUE_UNAVAILABLE" : "QUEUE_READ_FAILED" });
    return json(
      {
        error: unavailable ? "The support queue migration is not active" : "The support queue could not be loaded",
        code: unavailable ? "SUPPORT_QUEUE_UNAVAILABLE" : "SUPPORT_QUEUE_READ_FAILED",
      },
      unavailable ? 503 : 500,
    );
  }

  const requestIds = (requests ?? []).map((item: { id: string }) => item.id);
  let events: unknown[] = [];
  if (requestIds.length > 0) {
    const { data, error: eventsError } = await (service as any)
      .from("support_request_events")
      .select(`
        id,
        support_request_id,
        from_status,
        to_status,
        note,
        occurred_at,
        actor:users!support_request_events_actor_user_id_fkey(email, username, display_name)
      `)
      .in("support_request_id", requestIds)
      .order("occurred_at", { ascending: true })
      .limit(1000);
    if (eventsError) {
      console.error("[admin-support]", { code: "QUEUE_HISTORY_READ_FAILED" });
      return json({ error: "Support history could not be loaded", code: "SUPPORT_HISTORY_READ_FAILED" }, 500);
    }
    events = data ?? [];
  }

  return json({ requests: requests ?? [], events, server_time: new Date().toISOString() });
}

export async function PATCH(request: NextRequest) {
  const admin = await requireAdmin();
  if (admin.response) return admin.response;

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, ADMIN_SUPPORT_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
    }
    return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "Request body must be an object", code: "INVALID_REQUEST" }, 400);
  }

  const raw = body as Record<string, unknown>;
  const requestId = typeof raw.requestId === "string" ? raw.requestId.trim() : "";
  const nextStatus = typeof raw.nextStatus === "string" ? raw.nextStatus.trim() : "";
  const note = typeof raw.note === "string" ? raw.note.trim() : "";
  if (!UUID.test(requestId)) {
    return json({ error: "A valid support request id is required", code: "SUPPORT_REQUEST_ID_INVALID" }, 400);
  }
  if (!(NEXT_STATUSES as readonly string[]).includes(nextStatus)) {
    return json({ error: "Choose a valid next status", code: "SUPPORT_STATUS_INVALID" }, 400);
  }
  if (note.length > 2000) {
    return json({ error: "Review note must be 2,000 characters or fewer", code: "SUPPORT_NOTE_TOO_LONG" }, 400);
  }
  if (note && scanCredentialLeakFields({ note }).length > 0) {
    return json({ error: "Remove credentials or secret-shaped text from the audit note", code: "SUPPORT_NOTE_CREDENTIAL_BLOCKED" }, 400);
  }
  if (nextStatus !== "in_review" && note.length < 8) {
    return json({ error: "Add a concise audit note for this transition", code: "SUPPORT_NOTE_REQUIRED" }, 400);
  }

  const service = createServiceClient();
  const { data, error } = await (service as any).rpc("transition_support_request_v1", {
    p_request_id: requestId,
    p_actor_user_id: admin.user.id,
    p_next_status: nextStatus,
    p_note: note || null,
  });

  if (error) {
    const message = String(error.message || "");
    if (message.includes("support_request_not_found")) {
      return json({ error: "Support request not found", code: "SUPPORT_REQUEST_NOT_FOUND" }, 404);
    }
    if (message.includes("support_transition_not_allowed")) {
      return json({ error: "That status transition is not allowed", code: "SUPPORT_TRANSITION_NOT_ALLOWED" }, 409);
    }
    if (message.includes("support_transition_admin_required")) {
      return json({ error: "Administrator access required", code: "ADMIN_ACCESS_REQUIRED" }, 403);
    }
    if (message.includes("support_deletion_fulfillment_unproven")) {
      return json({
        error: "Deletion cannot be marked completed until the target is deleted and the database has verified its redaction evidence",
        code: "SUPPORT_DELETION_FULFILLMENT_UNPROVEN",
      }, 409);
    }
    console.error("[admin-support]", { code: "QUEUE_TRANSITION_FAILED" });
    return json({ error: "Support request could not be updated", code: "SUPPORT_TRANSITION_FAILED" }, 500);
  }

  return json({ request: data });
}
