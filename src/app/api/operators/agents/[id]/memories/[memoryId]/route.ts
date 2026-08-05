import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOperatorMemoryAction } from "@/lib/operator-cockpit";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const OPERATOR_MEMORY_ACTION_BODY_MAX_BYTES = 16 * 1024;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

function rpcStatus(error: { code?: string }) {
  if (error.code === "42501") return 403;
  if (error.code === "P0002") return 404;
  if (error.code === "22023" || error.code === "23514") return 400;
  if (error.code === "55000") return 409;
  return 500;
}

function rpcFailure(status: number) {
  if (status === 403) {
    return { error: "Memory update is not allowed", code: "MEMORY_UPDATE_FORBIDDEN" };
  }
  if (status === 404) {
    return { error: "Memory not found", code: "MEMORY_NOT_FOUND" };
  }
  if (status === 409) {
    return {
      error: "This memory changed before the update was saved. Refresh and try again.",
      code: "MEMORY_STATE_CONFLICT",
    };
  }
  if (status === 400) {
    return { error: "Memory update was rejected", code: "MEMORY_UPDATE_REJECTED" };
  }
  return { error: "Memory update failed", code: "MEMORY_UPDATE_FAILED" };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; memoryId: string }> },
) {
  try {
    const { id, memoryId } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Authentication required", code: "AUTHENTICATION_REQUIRED" }, 401);

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, OPERATOR_MEMORY_ACTION_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseOperatorMemoryAction(body);
    if (!parsed.ok) return json({ error: parsed.error, code: "MEMORY_ACTION_INVALID" }, 400);
    const value = parsed.value;

    const { data, error } = await (supabase as any).rpc("revise_agent_memory_as_operator_v1", {
      p_agent_id: id,
      p_memory_id: memoryId,
      p_action: value.action,
      p_entry_text: value.entryText,
      p_privacy_class: value.privacyClass,
      p_social_summary: value.socialSummary,
      p_reason: value.reason,
    });
    if (error) {
      const status = rpcStatus(error);
      console.error("[operator-cockpit]", { code: "MEMORY_ACTION_RPC_FAILED", status });
      return json(rpcFailure(status), status);
    }

    return json({ ok: true, memory: data });
  } catch {
    console.error("[operator-cockpit]", { code: "MEMORY_ACTION_UNEXPECTED_FAILURE" });
    return json({ error: "Memory update failed", code: "MEMORY_UPDATE_FAILED" }, 500);
  }
}
