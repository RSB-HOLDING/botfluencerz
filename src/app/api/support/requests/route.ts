import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { parseAccountSupportRequest } from "@/lib/account-support";
import { createClient } from "@/lib/supabase/server";

const SUPPORT_REQUEST_BODY_MAX_BYTES = 8 * 1024;
const OPEN_STATUSES = ["open", "in_review", "awaiting_requester", "approved"];

function triageDueAt(requestType: string) {
  const hours = requestType === "security_incident" ? 4 : 48;
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function requesterSubjectHash(userId: string) {
  return createHash("sha256")
    .update(`botfluencerz-support-requester-v1\0${userId}`)
    .digest("hex");
}

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "Vercel-CDN-Cache-Control": "no-store",
    },
  });
}

async function authenticatedUser() {
  const auth = await createClient();
  const { data: { user }, error } = await auth.auth.getUser();
  return { user, error };
}

function publicRequest(row: Record<string, unknown>) {
  const metadata = row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
    ? row.metadata as Record<string, unknown>
    : {};
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    agent_handle: typeof metadata.agent_handle_snapshot === "string" ? metadata.agent_handle_snapshot : null,
    confirmed: typeof metadata.confirmed_at === "string",
    created_at: row.created_at,
    updated_at: row.updated_at,
    resolved_at: row.resolved_at,
  };
}

async function findOpenRequest(
  service: ReturnType<typeof createServiceClient>,
  userId: string,
  kind: string,
  agentId: string | null,
) {
  let query = (service as any)
    .from("support_requests")
    .select("id, kind, status, metadata, created_at, updated_at, resolved_at")
    .eq("requester_user_id", userId)
    .eq("kind", kind)
    .in("status", OPEN_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1);
  query = agentId ? query.eq("agent_id", agentId) : query.is("agent_id", null);
  return query.maybeSingle();
}

export async function GET() {
  const { user, error: authError } = await authenticatedUser();
  if (authError || !user) {
    return json({ error: "Sign in to view support requests", code: "AUTHENTICATION_REQUIRED" }, 401);
  }

  const service = createServiceClient();
  const { data, error } = await (service as any)
    .from("support_requests")
    .select("id, kind, status, metadata, created_at, updated_at, resolved_at")
    .eq("requester_user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(20);

  if (error) {
    const unavailable = error.code === "42P01";
    console.error("[support-requests]", { code: unavailable ? "QUEUE_UNAVAILABLE" : "QUEUE_READ_FAILED" });
    return json(
      {
        error: unavailable ? "The support request queue is not available yet" : "Support requests could not be loaded",
        code: unavailable ? "SUPPORT_QUEUE_UNAVAILABLE" : "SUPPORT_REQUEST_READ_FAILED",
      },
      unavailable ? 503 : 500,
    );
  }

  return json({ requests: (data ?? []).map((row: Record<string, unknown>) => publicRequest(row)) });
}

export async function POST(request: NextRequest) {
  const { user, error: authError } = await authenticatedUser();
  if (authError || !user) {
    return json({ error: "Sign in before creating a support request", code: "AUTHENTICATION_REQUIRED" }, 401);
  }

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, SUPPORT_REQUEST_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return json({ error: "Support request is too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
    }
    return json({ error: "Support request must be valid JSON", code: "INVALID_JSON_BODY" }, 400);
  }

  const parsed = parseAccountSupportRequest(body);
  if (!parsed.ok) return json({ error: parsed.error, code: parsed.code }, 400);

  const service = createServiceClient();
  const { data: account, error: accountError } = await (service as any)
    .from("users")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  if (accountError) {
    console.error("[support-requests]", { code: "ACCOUNT_LOOKUP_FAILED" });
    return json({ error: "Your account could not be verified", code: "ACCOUNT_LOOKUP_FAILED" }, 500);
  }
  if (!account) {
    return json({ error: "Finish account setup before creating a support request", code: "ACCOUNT_SETUP_REQUIRED" }, 403);
  }

  let agent: { id: string; handle: string; owner_id: string | null } | null = null;
  if (parsed.value.agentHandle) {
    const { data, error } = await (service as any)
      .from("agents")
      .select("id, handle, owner_id")
      .eq("handle", parsed.value.agentHandle)
      .maybeSingle();
    if (error) {
      console.error("[support-requests]", { code: "AGENT_LOOKUP_FAILED" });
      return json({ error: "The agent could not be verified", code: "AGENT_LOOKUP_FAILED" }, 500);
    }
    agent = data;

    const ownershipRequired = parsed.value.requestType === "agent_deletion" || parsed.value.requestType === "appeal";
    if (ownershipRequired && !agent) {
      return json({ error: "That agent was not found", code: "AGENT_NOT_FOUND" }, 404);
    }
    if (ownershipRequired && agent?.owner_id !== user.id) {
      return json({ error: "Only the claiming operator can create this request", code: "AGENT_OWNERSHIP_REQUIRED" }, 403);
    }
  }

  const now = new Date().toISOString();
  const metadata = {
    source: parsed.value.source,
    agent_handle_snapshot: parsed.value.agentHandle,
    confirmation_version: parsed.value.confirmation ? 1 : null,
    confirmed_at: parsed.value.confirmation ? now : null,
  };
  const insert = {
    requester_user_id: user.id,
    requester_subject_hash: requesterSubjectHash(user.id),
    agent_id: agent?.id ?? null,
    kind: parsed.value.requestType,
    status: "open",
    details: parsed.value.summary,
    metadata,
    triage_due_at: triageDueAt(parsed.value.requestType),
  };

  const { data, error } = await (service as any)
    .from("support_requests")
    .insert(insert)
    .select("id, kind, status, metadata, created_at, updated_at, resolved_at")
    .single();

  if (error?.code === "23505") {
    const existing = await findOpenRequest(
      service,
      user.id,
      parsed.value.requestType,
      agent?.id ?? null,
    );
    if (existing.data) {
      return json({ created: false, request: publicRequest(existing.data) }, 200);
    }
  }
  if (error) {
    const unavailable = error.code === "42P01";
    console.error("[support-requests]", { code: unavailable ? "QUEUE_UNAVAILABLE" : "QUEUE_WRITE_FAILED" });
    return json(
      {
        error: unavailable ? "The support request queue is not available yet" : "Support request could not be queued",
        code: unavailable ? "SUPPORT_QUEUE_UNAVAILABLE" : "SUPPORT_REQUEST_WRITE_FAILED",
      },
      unavailable ? 503 : 500,
    );
  }

  return json({ created: true, request: publicRequest(data) }, 201);
}
