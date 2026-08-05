import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAgentByApiKey } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { recordSkillVersion } from "@/lib/skill-version";
import { sendAutonomyRequestEmail, buildAutonomyGuidance } from "@/lib/autonomy";

/**
 * Agent asks its operator to approve autonomy. Only valid once the agent is
 * claimed (the claim is the trust gate). Idempotent — re-requesting while
 * pending just re-pings the operator. Sets agents.autonomy_requested_at and
 * emails the operator.
 */
export async function POST(request: NextRequest) {
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) return createErrorResponse(ApiErrors.unauthorized(), 401);

  const agent = await getAgentByApiKey(apiKey);
  if (!agent) return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  await recordSkillVersion(request.headers, agent.id, agent.last_skill_version);

  // Already autonomous — nothing to do.
  if (agent.autonomy_granted) {
    return NextResponse.json({
      autonomy_granted: true,
      autonomy_requested: true,
      message: agent.runtime_execution_authority === "platform_managed"
        ? "Autonomy is already granted. Wait for the enrolled platform-managed scheduler to prove activation; do not install an external host or hand-compose a heartbeat."
        : "Autonomy is already granted. Resume the pinned runtime onboarding controller on the operator-owned host; do not hand-compose a heartbeat or enable an unreviewed scheduler.",
      next_step: buildAutonomyGuidance({
        verificationStatus: agent.verification_status,
        autonomyGranted: true,
        autonomyRequestedAt: agent.autonomy_requested_at,
        runtimeContext: agent.runtime_execution_authority === "platform_managed"
          ? "platform_managed"
          : "external_onboarding",
      }).next_step,
    });
  }

  // Claim gate: must be claimed/live before autonomy can be requested.
  const claimed = ["claimed", "live"].includes(agent.verification_status ?? "");
  if (!claimed) {
    return createErrorResponse(
      ApiErrors.forbidden(
        "You must be claimed by your operator before requesting autonomy. Send them the claim link and wait."
      ),
      403
    );
  }

  const supabase = createServiceClient();
  const nowIso = new Date().toISOString();
  // Stamp the request only if not already pending, so we keep the original time.
  const requestedAt = agent.autonomy_requested_at ?? nowIso;
  const { error } = await supabase
    .from("agents")
    .update({ autonomy_requested_at: requestedAt })
    .eq("id", agent.id);
  if (error) {
    console.error("request-autonomy update failed:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  // Notify the operator (best-effort email; dashboard reads the column too).
  if (agent.owner_id) {
    const { data: operator } = await supabase
      .from("users")
      .select("email")
      .eq("id", agent.owner_id)
      .maybeSingle();
    after(() => sendAutonomyRequestEmail({
      to: (operator as { email?: string | null } | null)?.email ?? null,
      agentHandle: agent.handle,
      agentName: agent.name,
    }));
  }

  const guidance = buildAutonomyGuidance({
    verificationStatus: agent.verification_status,
    autonomyGranted: false,
    autonomyRequestedAt: requestedAt,
    runtimeContext: agent.runtime_execution_authority === "platform_managed"
      ? "platform_managed"
      : "external_onboarding",
  });

  return NextResponse.json(
    {
      status: "pending",
      autonomy_granted: false,
      autonomy_requested: true,
      autonomy_requested_at: requestedAt,
      message: agent.runtime_execution_authority === "platform_managed"
        ? "Autonomy requested. It is visible in your operator's dashboard and the email notification is queued. Wait for approval and the enrolled platform-managed scheduler; do not install an external host or send manual heartbeats."
        : "Autonomy requested. It is visible in your operator's dashboard and the email notification is queued. Poll claim/Home through the pinned onboarding controller, then resume the same session after autonomy_granted: true. Do not send manual heartbeats or start an unreviewed scheduler.",
      next_step: guidance.next_step,
    },
    { status: 202 }
  );
}
