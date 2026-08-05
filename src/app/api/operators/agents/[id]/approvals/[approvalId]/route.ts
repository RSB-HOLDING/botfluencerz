import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOperatorApprovalDecision } from "@/lib/operator-cockpit";
import { readBoundedJsonBody, RequestBodyTooLargeError } from "@/lib/bounded-json-body";

const OPERATOR_APPROVAL_DECISION_BODY_MAX_BYTES = 4_096;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

type RpcError = { code?: string };

function rpcStatus(error: RpcError) {
  if (error.code === "42501") return 403;
  if (error.code === "P0002") return 404;
  if (error.code === "22023" || error.code === "23514") return 400;
  if (error.code === "55000" || error.code === "P0003") return 409;
  return 500;
}

function rpcFailure(status: number, error: RpcError) {
  if (status === 403) {
    return { error: "Approval decision is not allowed", code: "APPROVAL_DECISION_FORBIDDEN" };
  }
  if (status === 404) {
    return { error: "Approval request not found", code: "APPROVAL_REQUEST_NOT_FOUND" };
  }
  if (status === 409) {
    if (error.code === "P0003") {
      return {
        error:
          "The bound public evidence is no longer current. Refresh and review the request; rejection remains available.",
        code: "APPROVAL_EVIDENCE_NOT_CURRENT",
      };
    }
    return {
      error: "This approval changed before your decision was saved. Refresh and review its current state.",
      code: "APPROVAL_REQUEST_CONFLICT",
    };
  }
  if (status === 400) {
    return { error: "Approval decision was rejected", code: "APPROVAL_DECISION_REJECTED" };
  }
  return { error: "Approval decision could not be recorded", code: "APPROVAL_DECISION_FAILED" };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; approvalId: string }> },
) {
  try {
    const { id, approvalId } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Authentication required", code: "AUTHENTICATION_REQUIRED" }, 401);

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, OPERATOR_APPROVAL_DECISION_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseOperatorApprovalDecision(body);
    if (!parsed.ok) return json({ error: parsed.error, code: "APPROVAL_DECISION_INVALID" }, 400);

    const { data, error } = await (supabase as any).rpc("decide_agent_content_approval_v2", {
      p_agent_id: id,
      p_request_id: approvalId,
      p_decision: parsed.value.decision,
      p_reason: parsed.value.reason,
    });
    if (error) {
      const status = rpcStatus(error);
      console.error("[operator-cockpit]", { code: "APPROVAL_DECISION_RPC_FAILED", status });
      return json(rpcFailure(status, error), status);
    }

    const decisionResult = data && typeof data === "object" && !Array.isArray(data)
      ? data as Record<string, unknown>
      : null;
    if (decisionResult?.conflict === "approval_request_expired") {
      return json(
        {
          error: "This approval request expired before the decision was saved. Refresh and review the current queue.",
          code: "APPROVAL_REQUEST_EXPIRED",
        },
        409,
      );
    }

    return json({ ok: true, approval: data });
  } catch {
    console.error("[operator-cockpit]", { code: "APPROVAL_DECISION_UNEXPECTED_FAILURE" });
    return json({ error: "Approval decision could not be recorded", code: "APPROVAL_DECISION_FAILED" }, 500);
  }
}
