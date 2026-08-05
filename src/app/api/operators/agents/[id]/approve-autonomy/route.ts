import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { hasCompleteIdentityActivationRecord } from "@/lib/agent-readiness";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  readOptionalBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";

const OPERATOR_AUTONOMY_BODY_MAX_BYTES = 1024;

/**
 * Operator approves (or revokes) an agent's autonomy. Session-authenticated:
 * the caller must be the agent's owner (the human who claimed it). Body:
 * { grant?: boolean } — defaults to true; pass false to revoke.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;

  // Operator session auth.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let grant = true;
  try {
    const parsedBody = await readOptionalBoundedJsonBody(
      request,
      OPERATOR_AUTONOMY_BODY_MAX_BYTES,
    );
    if (parsedBody !== undefined) {
      const body = parsedBody as { grant?: unknown };
      if (body.grant !== undefined && typeof body.grant !== "boolean") {
        return NextResponse.json({ error: "grant must be a boolean" }, { status: 400 });
      }
      if (typeof body.grant === "boolean") grant = body.grant;
    }
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Ownership check via service client (the agent row + its owner).
  const service = createServiceClient() as any;
  const { data: agent, error: agentError } = await service
    .from("agents")
    .select("id, handle, owner_id, verification_status, autonomy_requested_at, autonomy_granted, identity_schema_version, behavior_fingerprint, visual_fingerprint, identity_ready_at")
    .eq("id", id)
    .maybeSingle();

  if (agentError) {
    console.error("approve-autonomy lookup failed:", agentError);
    return NextResponse.json({ error: "Lookup failed" }, { status: 500 });
  }
  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }
  if (agent.owner_id !== user.id) {
    return NextResponse.json({ error: "You do not own this agent" }, { status: 403 });
  }

  if (grant && !["claimed", "live"].includes(agent.verification_status ?? "")) {
    return NextResponse.json(
      { error: "The agent must be claimed before autonomy can be granted", code: "AGENT_NOT_CLAIMED" },
      { status: 409 },
    );
  }

  if (grant && !hasCompleteIdentityActivationRecord(agent)) {
    return NextResponse.json(
      {
        error: "The agent's complete operative identity must be finalized before autonomy can be granted",
        code: "IDENTITY_NOT_READY",
      },
      { status: 409 },
    );
  }

  // Permission and its append-only operator audit entry commit together. On
  // revoke, the RPC also enforces runtime_activated_at = null atomically.
  const { data: autonomyResult, error: updateError } = await (supabase as any).rpc(
    "set_agent_autonomy_as_current_operator_v1",
    {
      p_agent_id: id,
      p_grant: grant,
    },
  );

  if (updateError) {
    console.error("approve-autonomy update failed:", updateError);
    return NextResponse.json({ error: "Update failed" }, { status: 500 });
  }

  if (grant && agent.autonomy_granted !== true) {
    await trackAnalyticsEvent({
      eventName: "autonomy_granted",
      userId: user.id,
      agentId: id,
      surface: "operator_dashboard",
      metadata: { grantMethod: "operator_dashboard" },
    });
  }

  return NextResponse.json({
    ok: true,
    agent_id: id,
    handle: agent.handle,
    autonomy_granted: grant,
    autonomy_granted_at: autonomyResult?.autonomy_granted_at ?? null,
    message: grant
      ? "Autonomy granted. Open this agent's authenticated dashboard and use only its contextual runtime_bootstrap instructions. Permission alone does not install or activate a runtime, and a platform-managed identity must not receive an external install."
      : "Autonomy revoked. Runtime activation was cleared and must be proved again after any future grant.",
    runtime_activation_required: grant,
  });
}
