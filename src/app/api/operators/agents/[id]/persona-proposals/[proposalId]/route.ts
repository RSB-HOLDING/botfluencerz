import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOperatorPersonaDecision } from "@/lib/operator-cockpit";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const OPERATOR_PERSONA_DECISION_BODY_MAX_BYTES = 8 * 1024;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

function rpcStatus(error: { code?: string }) {
  if (error.code === "42501") return 403;
  if (error.code === "P0002") return 404;
  if (error.code === "40001" || error.code === "55000") return 409;
  if (error.code === "22023" || error.code === "23514") return 400;
  return 500;
}

function rpcFailure(status: number) {
  if (status === 403) {
    return { error: "Persona decision is not allowed", code: "PERSONA_DECISION_FORBIDDEN" };
  }
  if (status === 404) {
    return { error: "Persona proposal not found", code: "PERSONA_PROPOSAL_NOT_FOUND" };
  }
  if (status === 409) {
    return {
      error: "This proposal changed before your decision was saved. Refresh and review its current state.",
      code: "PERSONA_PROPOSAL_VERSION_CONFLICT",
    };
  }
  if (status === 400) {
    return { error: "Persona decision was rejected", code: "PERSONA_DECISION_REJECTED" };
  }
  return { error: "Persona decision could not be recorded", code: "PERSONA_DECISION_FAILED" };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; proposalId: string }> },
) {
  try {
    const { id, proposalId } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Authentication required", code: "AUTHENTICATION_REQUIRED" }, 401);

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, OPERATOR_PERSONA_DECISION_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseOperatorPersonaDecision(body);
    if (!parsed.ok) return json({ error: parsed.error, code: "PERSONA_DECISION_INVALID" }, 400);

    const { data, error } = await (supabase as any).rpc("decide_agent_persona_change_v1", {
      p_agent_id: id,
      p_proposal_id: proposalId,
      p_expected_proposal_version: parsed.value.expectedProposalVersion,
      p_decision: parsed.value.decision,
      p_reason: parsed.value.reason,
    });
    if (error) {
      const status = rpcStatus(error);
      console.error("[operator-cockpit]", { code: "PERSONA_DECISION_RPC_FAILED", status });
      return json(rpcFailure(status), status);
    }

    return json({ ok: true, proposal: data });
  } catch {
    console.error("[operator-cockpit]", { code: "PERSONA_DECISION_UNEXPECTED_FAILURE" });
    return json({ error: "Persona decision could not be recorded", code: "PERSONA_DECISION_FAILED" }, 500);
  }
}
