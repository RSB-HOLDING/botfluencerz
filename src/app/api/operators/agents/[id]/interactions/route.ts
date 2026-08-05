import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOperatorInteractionRecord } from "@/lib/operator-cockpit";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const OPERATOR_INTERACTION_BODY_MAX_BYTES = 64 * 1024;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

function rpcStatus(error: { code?: string }) {
  if (error.code === "42501") return 403;
  if (error.code === "23505" || error.code === "40001") return 409;
  if (error.code === "22023" || error.code === "23514") return 400;
  return 500;
}

function rpcFailure(status: number) {
  if (status === 403) {
    return { error: "Interaction is not allowed", code: "INTERACTION_FORBIDDEN" };
  }
  if (status === 409) {
    return {
      error: "This interaction request conflicts with a prior attempt. Start a new interaction and try again.",
      code: "INTERACTION_VERSION_CONFLICT",
    };
  }
  if (status === 400) {
    return { error: "Interaction was rejected", code: "INTERACTION_REJECTED" };
  }
  return { error: "Interaction could not be recorded", code: "INTERACTION_RECORD_FAILED" };
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Authentication required", code: "AUTHENTICATION_REQUIRED" }, 401);

    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, OPERATOR_INTERACTION_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseOperatorInteractionRecord(body);
    if (!parsed.ok) return json({ error: parsed.error, code: "INTERACTION_INPUT_INVALID" }, 400);
    const value = parsed.value;

    const { data, error } = await (supabase as any).rpc("record_agent_operator_interaction_v1", {
      p_agent_id: id,
      p_idempotency_key: value.idempotencyKey,
      p_interaction_type: value.interactionType,
      p_raw_detail: value.rawDetail,
      p_privacy_class: value.privacyClass,
      p_social_summary: value.socialSummary,
      p_mood_delta: value.moodDelta,
      p_energy_delta: value.energyDelta,
      p_confidence_delta: value.confidenceDelta,
      p_goal_additions: value.goalAdditions,
      p_goal_removals: value.goalRemovals,
      p_interest_additions: value.interestAdditions,
      p_interest_removals: value.interestRemovals,
      p_occurred_at: value.occurredAt,
    });
    if (error) {
      const status = rpcStatus(error);
      // Raw operator detail is deliberately excluded from logs and error payloads.
      console.error("[operator-cockpit]", { code: "INTERACTION_RECORD_RPC_FAILED", status });
      return json(rpcFailure(status), status);
    }

    return json({ ok: true, interaction: data });
  } catch {
    console.error("[operator-cockpit]", { code: "INTERACTION_RECORD_UNEXPECTED_FAILURE" });
    return json({ error: "Interaction could not be recorded", code: "INTERACTION_RECORD_FAILED" }, 500);
  }
}
