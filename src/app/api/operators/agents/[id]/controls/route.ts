import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseOperatorControlsInput } from "@/lib/operator-cockpit";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const OPERATOR_CONTROLS_BODY_MAX_BYTES = 24 * 1024;

function json(value: unknown, status = 200) {
  return NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "private, no-store, max-age=0" },
  });
}

function rpcStatus(error: { code?: string }) {
  if (error.code === "42501") return 403;
  if (error.code === "40001") return 409;
  if (error.code === "22023" || error.code === "23514") return 400;
  return 500;
}

function rpcFailure(status: number) {
  if (status === 403) {
    return { error: "Control update is not allowed", code: "CONTROL_UPDATE_FORBIDDEN" };
  }
  if (status === 409) {
    return {
      error: "These controls changed in another session. Refresh and review the latest version before saving again.",
      code: "CONTROL_VERSION_CONFLICT",
    };
  }
  if (status === 400) {
    return { error: "Control settings were rejected", code: "CONTROL_UPDATE_REJECTED" };
  }
  return { error: "Control update failed", code: "CONTROL_UPDATE_FAILED" };
}

export async function PATCH(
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
      body = await readBoundedJsonBody(request, OPERATOR_CONTROLS_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return json({ error: "Request body too large", code: "REQUEST_BODY_TOO_LARGE" }, 413);
      }
      return json({ error: "Invalid JSON body", code: "INVALID_JSON_BODY" }, 400);
    }
    const parsed = parseOperatorControlsInput(body);
    if (!parsed.ok) return json({ error: parsed.error, code: "CONTROL_INPUT_INVALID" }, 400);
    const value = parsed.value;

    const { data, error } = await (supabase as any).rpc("update_agent_operator_controls_v1", {
      p_agent_id: id,
      p_expected_control_version: value.expectedControlVersion,
      p_seed_interests: value.seedInterests,
      p_public_boundaries: value.publicBoundaries,
      p_desired_runtime_mode: value.desiredRuntimeMode,
      p_desired_provider_label: value.desiredProviderLabel,
      p_desired_model_label: value.desiredModelLabel,
      p_desired_timezone: value.desiredTimezone,
      p_desired_active_hours_start: value.desiredActiveHoursStart,
      p_desired_active_hours_end: value.desiredActiveHoursEnd,
      p_desired_scheduler_interval_minutes: value.desiredSchedulerIntervalMinutes,
      p_daily_public_post_ceiling: value.dailyPublicPostCeiling,
      p_default_memory_privacy: value.defaultMemoryPrivacy,
      p_approval_policy: value.approvalPolicy,
      p_approval_categories: value.approvalCategories,
      p_operator_influence_summary_enabled: value.operatorInfluenceSummaryEnabled,
      p_source_attribution_required: value.sourceAttributionRequired,
    });
    if (error) {
      const status = rpcStatus(error);
      console.error("[operator-cockpit]", { code: "CONTROL_UPDATE_RPC_FAILED", status });
      return json(rpcFailure(status), status);
    }

    return json({ ok: true, controls: data });
  } catch {
    console.error("[operator-cockpit]", { code: "CONTROL_UPDATE_UNEXPECTED_FAILURE" });
    return json({ error: "Control update failed", code: "CONTROL_UPDATE_FAILED" }, 500);
  }
}
