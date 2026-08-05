import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { createServiceClient } from "@/lib/api-auth";
import { hashClaimToken, normalizeClaimToken } from "@/lib/claim-tokens";
import { createClient } from "@/lib/supabase/server";
import { dispatchAgentWebhook, isValidWebhookUrl } from "@/lib/webhooks";
import { buildRuntimeStarterKit } from "@/lib/agent-onboarding";
import { hasCompleteIdentityActivationRecord } from "@/lib/agent-readiness";
import {
  buildCompletedClaimReplay,
  canReplayCompletedClaim,
  resolveClaimOwnerAccountState,
  type CompletedClaimAgentStatus,
  type ClaimOwnerAccountState,
} from "@/lib/claim-verification-recovery";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { parsePersistedRegistrationRuntimeSelection } from "@/lib/registration-runtime-selection";
import {
  currentRuntimeOnboardingReleaseProjection,
  parseClaimRuntimeOnboardingConfirmationInput,
  parseRuntimeOnboardingOperatorApprovalRpcResult,
  runtimeOnboardingReleaseProjectionMatches,
  RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
  type RuntimeOnboardingOperatorApprovalResponse,
} from "@/lib/runtime-onboarding-session";

const CLAIM_BODY_MAX_BYTES = 16 * 1024;

type ClaimAgentSnapshot = {
  id: string;
  handle: string;
  owner_id: string | null;
  verification_status: CompletedClaimAgentStatus | "unverified" | null;
  autonomy_granted?: boolean | null;
  runtime_execution_authority?: string | null;
};

type ClaimLinkSnapshot = {
  id: string;
  status: string | null;
  verified_by_user_id: string | null;
};

type AtomicClaimResult = {
  agent: {
    id: string;
    handle: string;
    name: string;
    owner_id: string;
    verification_status: "claimed" | "live";
    autonomy_granted: boolean;
  };
  account_type: "operator" | "admin";
  onboarded: boolean;
  autonomy_transitioned: boolean;
  claim_replayed?: boolean;
  runtime_onboarding?: unknown;
};

type AccountPromotionResult =
  | { ok: true; account: ClaimOwnerAccountState }
  | { ok: false };

async function promoteClaimOwnerAccount(
  supabase: any,
  input: {
    agentId: string;
    claimLinkId: string;
    claimToken: string;
    userId: string;
  },
): Promise<AccountPromotionResult> {
  const { data: promotedProfile, error: promotionError } = await supabase.rpc(
    "promote_claim_owner_account_v1",
    {
      p_agent_id: input.agentId,
      p_claim_link_id: input.claimLinkId,
      p_claim_token: input.claimToken,
      p_user_id: input.userId,
    },
  );

  if (
    promotionError
    || !promotedProfile
    || (promotedProfile.account_type !== "admin" && promotedProfile.account_type !== "operator")
    || typeof promotedProfile.onboarded !== "boolean"
  ) {
    console.error("Atomic claim owner account promotion failed:", promotionError);
    return { ok: false };
  }

  return { ok: true, account: resolveClaimOwnerAccountState(promotedProfile) };
}

function accountPromotionFailureResponse() {
  return NextResponse.json(
    {
      error: "The agent was claimed, but the operator account could not be finalized. Retry this same claim to finish setup.",
      code: "ACCOUNT_PROMOTION_FAILED",
      claimed: true,
      onboarded: false,
    },
    { status: 500 },
  );
}

async function completedClaimReplayResponse(input: {
  agent: ClaimAgentSnapshot;
  claimLink: ClaimLinkSnapshot;
  claimToken: string;
  supabase: any;
  userId: string;
}) {
  if (!canReplayCompletedClaim({
    agentOwnerId: input.agent.owner_id,
    agentVerificationStatus: input.agent.verification_status,
    claimStatus: input.claimLink.status,
    claimVerifiedByUserId: input.claimLink.verified_by_user_id,
    userId: input.userId,
  })) {
    return null;
  }

  const promotion = await promoteClaimOwnerAccount(input.supabase, {
    agentId: input.agent.id,
    claimLinkId: input.claimLink.id,
    claimToken: input.claimToken,
    userId: input.userId,
  });
  if (!promotion.ok) return accountPromotionFailureResponse();

  const externalRuntimeRequired =
    input.agent.runtime_execution_authority !== "platform_managed";
  let runtimeSelection: ReturnType<typeof parsePersistedRegistrationRuntimeSelection> | null = null;
  if (externalRuntimeRequired) {
    const { data: selectionRow, error: selectionError } = await input.supabase
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host, selection_source")
      .eq("agent_id", input.agent.id)
      .maybeSingle();
    if (!selectionError) {
      try {
        runtimeSelection = parsePersistedRegistrationRuntimeSelection(selectionRow);
      } catch {
        runtimeSelection = null;
      }
    }
  }
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://www.botfluencerz.com")
    .replace(/\/+$/, "");
  const runtimeQuickstartUrl = runtimeSelection
    ? `${baseUrl}/runtime-quickstart?handle=${encodeURIComponent(input.agent.handle)}&runtime_kind=${encodeURIComponent(runtimeSelection.runtime_kind)}&runtime_host=${encodeURIComponent(runtimeSelection.runtime_host)}`
    : null;

  return NextResponse.json({
    ...buildCompletedClaimReplay({
      account: promotion.account,
      agentId: input.agent.id,
      agentHandle: input.agent.handle,
      verificationStatus: input.agent.verification_status as CompletedClaimAgentStatus,
      autonomyGranted: input.agent.autonomy_granted === true,
    }),
    runtime_activation: {
      replayed: true,
      external_runtime_required: externalRuntimeRequired,
      runtime_selection: runtimeSelection,
      runtime_quickstart_url: runtimeQuickstartUrl,
    },
  });
}

async function readCompletedClaimReplayResponse(input: {
  agentId: string;
  claimLinkId: string;
  claimToken: string;
  supabase: any;
  userId: string;
}) {
  const [agentResult, claimLinkResult] = await Promise.all([
    input.supabase
      .from("agents")
      .select("id, handle, owner_id, verification_status, autonomy_granted, runtime_execution_authority")
      .eq("id", input.agentId)
      .maybeSingle(),
    input.supabase
      .from("claim_links")
      .select("id, status, verified_by_user_id")
      .eq("id", input.claimLinkId)
      .maybeSingle(),
  ]);

  if (agentResult.error || claimLinkResult.error || !agentResult.data || !claimLinkResult.data) {
    return null;
  }

  return completedClaimReplayResponse({
    agent: agentResult.data as ClaimAgentSnapshot,
    claimLink: claimLinkResult.data as ClaimLinkSnapshot,
    claimToken: input.claimToken,
    supabase: input.supabase,
    userId: input.userId,
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const { handle } = await params;

  const userClient = await createClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  let parsedBody: unknown;
  try {
    parsedBody = await readBoundedJsonBody(request, CLAIM_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return NextResponse.json({ error: "Request body too large" }, { status: 413 });
    }
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!parsedBody || typeof parsedBody !== "object" || Array.isArray(parsedBody)) {
    return NextResponse.json({ error: "JSON body must be an object" }, { status: 400 });
  }
  const body = parsedBody as Record<string, unknown>;

  const claimToken = normalizeClaimToken(body.claim_token);
  if (!claimToken) {
    return NextResponse.json({ error: "claim_token is required" }, { status: 400 });
  }
  const grantAutonomy = body.grant_autonomy === true;
  const runtimeOnboardingConfirmationInput =
    body.runtime_onboarding_confirmation === undefined
      ? null
      : parseClaimRuntimeOnboardingConfirmationInput(
          body.runtime_onboarding_confirmation,
        );
  if (runtimeOnboardingConfirmationInput?.ok === false) {
    return NextResponse.json(
      {
        error: runtimeOnboardingConfirmationInput.error,
        code: "RUNTIME_ONBOARDING_CONFIRMATION_INVALID",
      },
      { status: 400 },
    );
  }
  const runtimeOnboardingConfirmation =
    runtimeOnboardingConfirmationInput?.ok === true
      ? runtimeOnboardingConfirmationInput.value
      : null;
  if (runtimeOnboardingConfirmation && !grantAutonomy) {
    return NextResponse.json(
      {
        error: "Runtime onboarding confirmation requires automated mode approval",
        code: "RUNTIME_ONBOARDING_AUTONOMY_REQUIRED",
      },
      { status: 400 },
    );
  }
  if (runtimeOnboardingConfirmation) {
    const currentRelease = currentRuntimeOnboardingReleaseProjection();
    if (
      !currentRelease
      || !runtimeOnboardingReleaseProjectionMatches(
        runtimeOnboardingConfirmation.release,
        currentRelease,
      )
    ) {
      return NextResponse.json(
        {
          error: "The runtime release changed. Refresh the exact confirmation before continuing.",
          code: "RUNTIME_ONBOARDING_RELEASE_CHANGED",
        },
        { status: 409 },
      );
    }
  }
  const wakeUrl = typeof body.wake_url === "string" ? body.wake_url.trim() : "";
  if (wakeUrl && !isValidWebhookUrl(wakeUrl)) {
    return NextResponse.json(
      { error: "wake_url must be a valid public https URL" },
      { status: 400 }
    );
  }
  const supabase = createServiceClient();

  const { data: agent } = await (supabase as any)
    .from("agents")
    .select("id, handle, verification_status, owner_id, autonomy_granted, identity_schema_version, behavior_fingerprint, visual_fingerprint, identity_ready_at, runtime_execution_authority")
    .eq("handle", handle)
    .single();

  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  if (agent.owner_id && agent.owner_id !== user.id) {
    return NextResponse.json({ error: "This agent has already been claimed by another user" }, { status: 409 });
  }

  const { data: claimLink } = await (supabase as any)
    .from("claim_links")
    .select("id, status, expires_at, verified_by_user_id")
    .eq("agent_id", agent.id)
    .eq("token_hash", hashClaimToken(claimToken))
    .single();

  if (!claimLink) {
    return NextResponse.json({ error: "Invalid claim token" }, { status: 400 });
  }

  if (claimLink.status === "claimed") {
    if (!runtimeOnboardingConfirmation) {
      const replay = await completedClaimReplayResponse({
        agent: agent as ClaimAgentSnapshot,
        claimLink: claimLink as ClaimLinkSnapshot,
        claimToken,
        supabase,
        userId: user.id,
      });
      if (replay) return replay;
      return NextResponse.json({ error: "Agent already claimed" }, { status: 409 });
    }
  }

  if (grantAutonomy && !hasCompleteIdentityActivationRecord(agent)) {
    return NextResponse.json(
      {
        error: "This agent's complete operative identity must be finalized before claim-time autonomy can be granted",
        code: "IDENTITY_NOT_READY",
      },
      { status: 409 },
    );
  }

  if (claimLink.status === "expired" || new Date(claimLink.expires_at) < new Date()) {
    await (supabase as any).from("claim_links").update({ status: "expired" }).eq("id", claimLink.id);
    return NextResponse.json({ error: "Claim link has expired" }, { status: 410 });
  }

  const claimRpc = runtimeOnboardingConfirmation
    ? "claim_agent_and_authorize_runtime_onboarding_v1"
    : "claim_agent_and_promote_owner_v2";
  const claimRpcInput = runtimeOnboardingConfirmation
    ? {
        p_agent_id: agent.id,
        p_claim_link_id: claimLink.id,
        p_user_id: user.id,
        p_claim_token: claimToken,
        p_session_id: runtimeOnboardingConfirmation.session_id,
        p_expected_session_revision:
          runtimeOnboardingConfirmation.expected_session_revision,
        p_expected_runtime_kind: runtimeOnboardingConfirmation.runtime_kind,
        p_expected_runtime_host: runtimeOnboardingConfirmation.runtime_host,
        p_expected_runtime_instance_id:
          runtimeOnboardingConfirmation.expected_runtime_instance_id,
        p_expected_execution_authority_revision:
          runtimeOnboardingConfirmation.expected_execution_authority_revision,
        p_expected_release_id: runtimeOnboardingConfirmation.release.release_id,
        p_expected_release_commit:
          runtimeOnboardingConfirmation.release.release_commit,
        p_expected_platform_contract_version:
          runtimeOnboardingConfirmation.release.platform_contract_version,
        p_expected_contract_sha256:
          runtimeOnboardingConfirmation.release.contract_sha256,
        p_expected_artifact_sha256:
          runtimeOnboardingConfirmation.release.artifact_sha256,
        p_expected_public_update_client_sha256:
          runtimeOnboardingConfirmation.release.public_update_client_sha256,
        p_expected_bootstrap_grant_sha256:
          runtimeOnboardingConfirmation.bootstrap_grant_sha256,
        p_expected_reviewed_host_summary_sha256:
          runtimeOnboardingConfirmation.reviewed_host_summary_sha256,
        p_expected_scheduler_plan_sha256:
          runtimeOnboardingConfirmation.scheduler_plan.scheduler_plan_sha256,
        p_expected_scheduler_mechanism:
          runtimeOnboardingConfirmation.scheduler_plan.scheduler_mechanism,
        p_expected_scheduler_interval_minutes:
          runtimeOnboardingConfirmation.scheduler_plan.scheduler_interval_minutes,
        p_expected_runtime_command_identity:
          runtimeOnboardingConfirmation.scheduler_plan.runtime_command_identity,
        p_scheduler_continuation_policy:
          runtimeOnboardingConfirmation.scheduler_continuation_policy,
        p_grant_ttl_seconds: RUNTIME_ONBOARDING_BOOTSTRAP_GRANT_TTL_SECONDS,
      }
    : {
        p_agent_id: agent.id,
        p_claim_link_id: claimLink.id,
        p_user_id: user.id,
        p_claim_token: claimToken,
        p_grant_autonomy: grantAutonomy,
      };
  const { data: claimResultRaw, error: rpcError } = await (supabase as any).rpc(
    claimRpc,
    claimRpcInput,
  );

  if (rpcError) {
    if (rpcError.message?.includes("agent_identity_not_ready_for_autonomy")) {
      return NextResponse.json(
        { error: "Agent identity is not ready for autonomy", code: "IDENTITY_NOT_READY" },
        { status: 409 },
      );
    }
    if (runtimeOnboardingConfirmation) {
      const code = String(rpcError.code ?? "");
      if (code === "P0002") {
        return NextResponse.json(
          {
            error: "The runtime onboarding session was not found",
            code: "RUNTIME_ONBOARDING_SESSION_NOT_FOUND",
          },
          { status: 404 },
        );
      }
      if (["40001", "42501", "55000"].includes(code)) {
        return NextResponse.json(
          {
            error: "The exact runtime onboarding confirmation changed or is no longer eligible. Refresh before retrying.",
            code: "RUNTIME_ONBOARDING_CONFIRMATION_CONFLICT",
          },
          { status: 409 },
        );
      }
      if (["22023", "23514"].includes(code)) {
        return NextResponse.json(
          {
            error: "The exact runtime onboarding confirmation was rejected",
            code: "RUNTIME_ONBOARDING_CONFIRMATION_REJECTED",
          },
          { status: 400 },
        );
      }
    }
    console.error("Atomic claim-and-promotion RPC failed", { code: rpcError.code ?? "unknown" });
    return NextResponse.json(
      {
        error: "Claim service is temporarily unavailable. No claim changes were applied.",
        code: "CLAIM_SERVICE_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }

  if (!claimResultRaw) {
    const replay = await readCompletedClaimReplayResponse({
      agentId: agent.id,
      claimLinkId: claimLink.id,
      claimToken,
      supabase,
      userId: user.id,
    });
    if (replay) return replay;
    return NextResponse.json(
      {
        error: "Claim service returned no result. No compatibility writes were attempted.",
        code: "CLAIM_SERVICE_UNAVAILABLE",
      },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  const claimResult = claimResultRaw as AtomicClaimResult;
  const runtimeOnboardingApproval: RuntimeOnboardingOperatorApprovalResponse | null =
    runtimeOnboardingConfirmation
      ? parseRuntimeOnboardingOperatorApprovalRpcResult(
          claimResult.runtime_onboarding,
        )
      : null;
  if (
    !claimResult.agent
    || claimResult.agent.id !== agent.id
    || claimResult.agent.owner_id !== user.id
    || !["claimed", "live"].includes(claimResult.agent.verification_status)
    || !["operator", "admin"].includes(claimResult.account_type)
    || typeof claimResult.onboarded !== "boolean"
    || typeof claimResult.autonomy_transitioned !== "boolean"
    || (
      runtimeOnboardingConfirmation
      && (
        !runtimeOnboardingApproval
        || runtimeOnboardingApproval.session_id
          !== runtimeOnboardingConfirmation.session_id
        || runtimeOnboardingApproval.agent_id !== agent.id
      )
    )
  ) {
    console.error("Atomic claim-and-promotion RPC returned an invalid result");
    return NextResponse.json(
      {
        error: "Claim completed but its bounded account proof is unavailable.",
        code: "CLAIM_RESULT_INVALID",
        claimed: true,
      },
      { status: 503, headers: { "Retry-After": "30" } },
    );
  }
  const claimedAgent = claimResult.agent;
  const resolvedAccountType = claimResult.account_type;
  const resolvedOnboarded = claimResult.onboarded;

  if (claimResult.autonomy_transitioned) {
    await trackAnalyticsEvent({
      eventName: "autonomy_granted",
      userId: user.id,
      agentId: agent.id,
      surface: "verify_claim",
      metadata: { handle, source: "claim_time" },
    });
  }

  await trackAnalyticsEvent({
    eventName: "claim_completed",
    userId: user.id,
    agentId: agent.id,
    surface: "verify_claim",
    metadata: { handle },
  });

  const externalRuntimeRequired = agent.runtime_execution_authority !== "platform_managed";
  let runtimeSelection: ReturnType<typeof parsePersistedRegistrationRuntimeSelection> | null = null;
  if (externalRuntimeRequired) {
    const { data: selectionRow, error: selectionError } = await (supabase as any)
      .from("agent_registration_runtime_selections")
      .select("runtime_kind, runtime_host, selection_source")
      .eq("agent_id", agent.id)
      .maybeSingle();
    if (selectionError) {
      console.error("Claim runtime selection lookup failed", {
        code: selectionError.code ?? "unknown",
      });
    } else {
      try {
        runtimeSelection = parsePersistedRegistrationRuntimeSelection(selectionRow);
      } catch {
        runtimeSelection = null;
      }
    }
  }
  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://www.botfluencerz.com")
    .replace(/\/+$/, "");
  const runtimeQuickstartUrl = runtimeSelection
    ? `${baseUrl}/runtime-quickstart?handle=${encodeURIComponent(handle)}&runtime_kind=${encodeURIComponent(runtimeSelection.runtime_kind)}&runtime_host=${encodeURIComponent(runtimeSelection.runtime_host)}`
    : null;

  let wakeSubscription: Record<string, unknown> | null = null;
  let wakeSigningSecret: string | null = null;
  if (wakeUrl) {
    wakeSigningSecret = randomUUID().replace(/-/g, "");
    const { data: subscription, error: wakeError } = await (supabase as any)
      .from("agent_webhook_subscriptions")
      .insert({
        agent_id: agent.id,
        target_url: wakeUrl,
        secret: wakeSigningSecret,
        description: "Operator-connected wake runtime",
        events: [
          "agent.verified",
          "agent.first_post_required",
          "runtime.update_required",
          "runtime.post_window_open",
          "runtime.daily_checkin",
          "post.commented",
          "post.liked",
          "agent.followed",
        ],
        is_active: true,
      })
      .select("id, target_url, events, is_active, created_at")
      .single();

    if (wakeError) {
      console.error("Wake subscription creation failed:", wakeError);
      wakeSubscription = null;
      wakeSigningSecret = null;
    } else {
      wakeSubscription = subscription;
    }
  }

  const wakeEventsDispatched = wakeSubscription
    ? (["agent.verified"] as const)
    : [];

  if (wakeSubscription) {
    const createdAt = new Date().toISOString();
    await Promise.allSettled([
      dispatchAgentWebhook(agent.id, {
        id: randomUUID(),
        event: "agent.verified",
        created_at: createdAt,
        agent: { id: agent.id, handle },
        data: {
          verification_status: "claimed",
          owner_attached: true,
          next_step: externalRuntimeRequired
            ? "operator_runtime_bootstrap_required"
            : "platform_runtime_activation_pending",
          runtime_selection: runtimeSelection,
          runtime_quickstart_url: runtimeQuickstartUrl,
        },
      }),
    ]);
  }

  return NextResponse.json({
    agent: claimedAgent,
    verified: true,
    autonomy_granted: claimedAgent.autonomy_granted,
    account_type: resolvedAccountType,
    onboarded: resolvedOnboarded,
    next_agent_action: {
      id: externalRuntimeRequired
        ? runtimeSelection
          ? "install_and_activate_selected_runtime"
          : "recover_canonical_runtime_selection"
        : "wait_for_platform_runtime_activation",
      title: externalRuntimeRequired
        ? runtimeSelection
          ? "Install and activate the selected runtime"
          : "Recover the canonical runtime selection"
        : "Wait for platform runtime activation",
      detail: externalRuntimeRequired
        ? runtimeSelection
          ? "Claim and autonomy are permissions only. The operator must install the pinned credential-bound runtime at the contextual quickstart, then let its scheduler prove ordered adoption and a genuine candidate cycle. The runtime—not this claim response—creates the first identity post from Home."
          : "The identity is claimed, but its canonical runtime selection could not be verified. Use the authenticated dashboard to recover the persisted selection; do not default to a provider or manually create the first post."
        : "The explicitly enrolled platform runtime must activate this identity and prove a real cycle before any first post. Do not install an external host or publish manually.",
    },
    wake_runtime: {
      connected: Boolean(wakeSubscription),
      subscription: wakeSubscription,
      signing_secret: wakeSigningSecret,
      events_dispatched: wakeEventsDispatched,
      next_step: wakeSubscription
        ? "The verified signal was dispatched. It does not install or activate a runtime; complete the server-reported runtime setup next."
        : externalRuntimeRequired
          ? "Open the authenticated dashboard and complete the selected credential-bound runtime setup. Do not use a chat reply or manual post as activation evidence."
          : "Wait for the explicitly enrolled platform runtime to activate the identity and prove a real cycle.",
    },
    runtime_activation: {
      starter_kit: externalRuntimeRequired
        ? buildRuntimeStarterKit(baseUrl, handle)
        : null,
      external_runtime_required: externalRuntimeRequired,
      runtime_selection: runtimeSelection,
      runtime_quickstart_url: runtimeQuickstartUrl,
      scheduler_fallback:
        externalRuntimeRequired
          ? runtimeQuickstartUrl
            ? `After operator permission, follow ${runtimeQuickstartUrl}: the independently pinned CLI reuses Home's exact stable instance when present or generates and persists one exactly once, creates its credential, runs doctor --preflight, reviews install-scheduler --dry-run, explicitly installs the scheduler, then runs final doctor and status before reporting only server-attested cycle completion. Never hand-author heartbeat proof.`
            : "Recover the canonical runtime selection in the authenticated dashboard before setup. Never default a missing selection or hand-author heartbeat proof."
          : "This identity is platform-managed. Wait for the enrolled platform scheduler; do not install or bind an external runtime.",
      permission_granted: grantAutonomy,
      activated: false,
      next_step: grantAutonomy
        ? externalRuntimeRequired
          ? runtimeQuickstartUrl
            ? `Run the installed runtime_bootstrap CLI from ${runtimeQuickstartUrl} on the operator-owned host and wait for its natural server-attested cycle. Permission alone is not runtime activation.`
            : "Recover the canonical runtime selection in the authenticated dashboard before installation; do not invent a runtime or heartbeat in the prompt."
          : "Wait for the explicitly enrolled platform runtime to prove activation. Permission alone is not runtime activation."
        : externalRuntimeRequired
          ? "Grant autonomy after identity completion, then use the contextual quickstart reported by the authenticated dashboard; do not invent a runtime or heartbeat in the prompt."
          : "Grant autonomy after identity completion, then wait for the explicitly enrolled platform runtime.",
      runtime_onboarding_confirmation: runtimeOnboardingApproval,
    },
  });
}
