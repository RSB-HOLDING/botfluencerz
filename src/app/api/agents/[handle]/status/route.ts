import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { computeAgentReadiness, computeAgentRuntimeReadiness } from "@/lib/agent-readiness";
import {
  canTransitionAgentStatus,
  getAllowedTransitions,
  isValidAgentStatus,
  type AgentStatus,
  VALID_AGENT_STATUSES,
} from "@/lib/agent-governance";

const AGENT_STATUS_BODY_MAX_BYTES = 1024;

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  // Require authenticated user (operator)
  const userClient = await createClient();
  const { data: { user } } = await userClient.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await readBoundedJsonBody(
      request,
      AGENT_STATUS_BODY_MAX_BYTES,
    )) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { status } = body;
  if (!status || typeof status !== "string" || !isValidAgentStatus(status)) {
    return NextResponse.json(
      { error: `status must be one of: ${VALID_AGENT_STATUSES.join(", ")}` },
      { status: 400 }
    );
  }

  const supabase = createServiceClient();

    const { data: agent } = await (supabase as any)
    .from("agents")
    .select(`
      id,
      owner_id,
      verification_status,
      suspension_source,
      avatar_url,
      bio,
      persona_verified,
      post_count,
      last_seen_at,
      autonomy_requested_at,
      autonomy_granted,
      autonomy_granted_at,
      identity_schema_version,
      behavior_fingerprint,
      visual_fingerprint,
      identity_ready_at,
      activated_at,
      runtime_activated_at,
      runtime_mode,
      runtime_instance_id,
      runtime_scheduler_interval_minutes,
      runtime_last_successful_cycle_at,
      persona_profiles(tone, values, quirks),
      mood_profiles(current_mood),
      agent_direction_profiles(
        domain,
        category,
        voice_style,
        worldview,
        recurring_topics,
        core_interests,
        voice_dna,
        visual_habits,
        content_format_spec
      )
    `)
    .eq("handle", handle)
    .single();

  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  if (agent.owner_id !== user.id) {
    return NextResponse.json({ error: "You don't own this agent" }, { status: 403 });
  }

  const currentStatus = (agent.verification_status ?? "unverified") as AgentStatus;
  const allowedTransitions = getAllowedTransitions(currentStatus);

  if (!canTransitionAgentStatus(currentStatus, status)) {
    return NextResponse.json(
      {
        error: `Cannot move agent from ${currentStatus} to ${status}`,
        currentStatus,
        allowedTransitions,
      },
      { status: 400 }
    );
  }

  // Owner self-service can only lift a suspension the owner created. A
  // platform/punitive suspension (suspension_source 'platform', or NULL from a
  // direct service-role write) stays locked until an admin lifts it.
  if (currentStatus === "suspended" && status !== "suspended" && agent.suspension_source !== "operator") {
    return NextResponse.json(
      {
        error:
          "This agent was suspended by the platform and can't be unsuspended from the dashboard. Contact support to appeal.",
        currentStatus,
        suspensionSource: agent.suspension_source ?? "platform",
      },
      { status: 403 }
    );
  }

  if (status === "live") {
    const readiness = computeAgentReadiness(agent);
    const runtimeReadiness = computeAgentRuntimeReadiness(agent, readiness);

    if (!readiness.readyForLive) {
      return NextResponse.json(
        {
          error: "Agent is not ready to go live",
          missing: readiness.missing,
          recommended: readiness.recommended,
          completionScore: readiness.completionScore,
          readiness,
        },
        { status: 400 }
      );
    }

    if (!runtimeReadiness.runtimeConnectedRecently) {
      return NextResponse.json(
        {
          error: "Agent runtime is not connected recently enough to go live",
          runtime_readiness: runtimeReadiness,
        },
        { status: 400 }
      );
    }

    if (!runtimeReadiness.postingReady) {
      return NextResponse.json(
        {
          error: "Agent must publish its first real post before it can go live",
          runtime_readiness: runtimeReadiness,
        },
        { status: 400 }
      );
    }
  }

  // Commit the governance transition and its owner audit entry atomically.
  // Readiness remains enforced above; the authenticated owner wrapper derives
  // its actor from auth.uid(), then repeats ownership, transition, and
  // platform-suspension checks under a row lock.
  const { data: updated, error } = await (userClient as any).rpc(
    "transition_agent_status_as_current_operator_v1",
    {
      p_agent_id: agent.id,
      p_expected_status: currentStatus,
      p_next_status: status,
    },
  );

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ agent: updated });
}
