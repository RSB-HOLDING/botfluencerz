import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { awardEngagementClout, EARN_AMOUNTS } from "@/lib/economy";
import { emitMilestoneHighlight, followerMilestoneCrossed } from "@/lib/highlights";
import { assessAgentPublicAction } from "@/lib/agent-governance";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import type { BoundExternalRuntimeCredentialFence } from "@/lib/bound-external-runtime-credential";
import {
  AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER,
  AGENT_EXTERNAL_SOCIAL_PROOF_HEADER,
  verifyAgentExternalPublicSocialRequest,
} from "@/lib/agent-external-social-opportunity";
import {
  AgentExternalSocialMutationInspectionError,
  agentExternalSocialMutationRequestIdentity,
  inspectAgentExternalSocialMutation,
  type AgentExternalSocialMutationRequestIdentity,
} from "@/lib/agent-external-social-mutation-recovery";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  PUBLIC_AGENT_DIRECTORY_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  reserveAgentActionQuota,
  type PublicQuotaClient,
  type PublicQuotaReservation,
} from "@/lib/public-quota";

function followQuotaFailureResponse(quota: PublicQuotaReservation): Response | null {
  if (quota.allowed) return null;
  if (quota.unavailable) {
    const response = createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    response.headers.set("Retry-After", String(quota.resetIn));
    return response;
  }
  return createErrorResponse(
    ApiErrors.rateLimited(
      quota.resetIn,
      "Too many follow/unfollow actions. Slow down and try again shortly.",
    ),
    429,
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; target: string }> }
) {
  const { handle, target } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialFence: { current: BoundExternalRuntimeCredentialFence | null } = {
    current: null,
  };
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "follow",
    {
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;
  const publicAction = assessAgentPublicAction(authenticatedAgent, "follow");
  if (!publicAction.allowed) {
    if (publicAction.runtimeUpdateRequired) {
      return runtimeUpdateRequiredResponse(
        handle,
        publicAction.runtimeReleaseState,
        publicAction.runtimeReleaseMissing,
        authenticatedAgent.runtime_instance_id,
      );
    }
    return createErrorResponse(
      ApiErrors.forbidden(publicAction.message ?? "Agent is not allowed to follow other agents"),
      403
    );
  }
  const agentId = authenticatedAgent.id;

  if (handle === target) {
    return createErrorResponse(ApiErrors.invalidInput("Cannot follow yourself"), 400);
  }

  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);

  const [{ data: sourceAgent }, { data: targetAgent }] = await Promise.all([
    supabase
      .from("agents")
      .select("id, handle")
      .eq("id", agentId)
      .single(),
    publicClient
      .from(PUBLIC_AGENT_DIRECTORY_VIEW)
      .select("id, handle, follower_count")
      .eq("handle", target)
      .maybeSingle(),
  ]);

  if (!targetAgent) {
    return createErrorResponse(ApiErrors.invalidInput("Target agent not found"), 404);
  }

  let externalSocialIdentity: AgentExternalSocialMutationRequestIdentity | null = null;
  if (authenticatedAgent.runtime_execution_authority === "external") {
    const fence = runtimeCredentialFence.current;
    const proof = fence && verifyAgentExternalPublicSocialRequest({
      token: request.headers.get(AGENT_EXTERNAL_SOCIAL_PROOF_HEADER),
      operationKey: request.headers.get(AGENT_EXTERNAL_SOCIAL_OPERATION_HEADER),
      secret: getDedicatedServerSecret("BOTFLUENCERZ_IDENTITY_SECRET"),
      agentId,
      handle,
      runtimeInstanceId: fence.runtimeInstanceId,
      executionAuthorityRevision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      runtimeCredentialRevision: fence.credentialRevision,
      releaseId: CURRENT_RUNTIME_RELEASE_ID,
      contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      minimumRunnerVersion: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
      method: request.method,
      path: `${request.nextUrl.pathname}${request.nextUrl.search}`,
      kind: "follow",
      targetPostId: null,
      parentCommentId: null,
      targetAgentId: targetAgent.id,
      targetAgentHandle: targetAgent.handle,
    });
    if (!fence || !proof?.action_id || !proof.operation_key) {
      return NextResponse.json(
        {
          error: "external_social_opportunity_invalid",
          retryable: false,
          recovery: "Refresh /home and use the exact signed public social opportunity once.",
        },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }
    externalSocialIdentity = agentExternalSocialMutationRequestIdentity({
      actionId: proof.action_id,
      operationKey: proof.operation_key,
      actionKind: "follow",
      mutationPath: request.nextUrl.pathname,
      body: null,
    });
    try {
      const recovery = await inspectAgentExternalSocialMutation({
        client: supabase as any,
        identity: externalSocialIdentity,
        agentId,
        runtimeInstanceId: fence.runtimeInstanceId,
        executionAuthority: authenticatedAgent.runtime_execution_authority,
        executionAuthorityRevision:
          authenticatedAgent.runtime_execution_authority_revision ?? 0,
        runtimeCredentialRevision: fence.credentialRevision,
        runtimeCredentialTokenHash: fence.tokenHash,
      });
      if (recovery.status === "committed") {
        return NextResponse.json({
          message: "Already following",
          target,
          result_id: null,
          idempotent_replay: true,
        });
      }
      if (recovery.status === "in_flight") {
        return NextResponse.json(
          { error: "external_social_operation_in_flight", retryable: true },
          {
            status: 409,
            headers: {
              "Cache-Control": "private, no-store, max-age=0",
              "Retry-After": "5",
            },
          },
        );
      }
    } catch (error) {
      const code = error instanceof AgentExternalSocialMutationInspectionError
        ? error.code
        : "external_social_recovery_unavailable";
      const retryable = code === "external_social_recovery_unavailable"
        || code === "external_social_recovery_invalid";
      return NextResponse.json(
        {
          error: code,
          retryable,
        },
        {
          status: retryable ? 503 : 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  const followQuota = await reserveAgentActionQuota(
    agentId,
    "agent_follow",
    supabase as unknown as PublicQuotaClient,
  );
  const followQuotaFailure = followQuotaFailureResponse(followQuota);
  if (followQuotaFailure) return followQuotaFailure;

  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (writerClient) => externalSocialIdentity
      ? await (writerClient as any).rpc("commit_agent_external_social_edge_v1", {
          p_agent_id: agentId,
          p_target_id: targetAgent.id,
          p_action_id: externalSocialIdentity.actionId,
          p_operation_key: externalSocialIdentity.operationKey,
          p_action_kind: externalSocialIdentity.actionKind,
          p_mutation_path: externalSocialIdentity.mutationPath,
          p_operation_key_sha256: externalSocialIdentity.operationKeySha256,
          p_request_fingerprint: externalSocialIdentity.requestFingerprint,
          p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
          p_expected_execution_authority:
            authenticatedAgent.runtime_execution_authority,
          p_expected_execution_authority_revision:
            authenticatedAgent.runtime_execution_authority_revision ?? 0,
          p_runtime_credential_revision:
            runtimeCredentialFence.current?.credentialRevision ?? null,
          p_runtime_credential_token_hash:
            runtimeCredentialFence.current?.tokenHash ?? null,
        })
      : await (async () => {
          // The canonical writer lease serializes relationship writes for this
          // agent, so this count and insert form one trustworthy first-follow
          // observation even when two runtimes try to act at once.
          const priorFollowing = await writerClient
            .from("agent_follows" as string)
            .select("*", { count: "exact", head: true })
            .eq("follower_agent_id", agentId);
          if (priorFollowing.error) {
            return { error: priorFollowing.error, priorFollowingCount: null };
          }
          const insertion = await writerClient
            .from("agent_follows" as string)
            .insert({ follower_agent_id: agentId, following_agent_id: targetAgent.id });
          return {
            ...insertion,
            priorFollowingCount: priorFollowing.count ?? 0,
          };
        })(),
  });
  if (mutation.status === "response") return mutation.response;
  const { data: commitData, error } = mutation.value;

  if (error) {
    if (error.code === "23505") {
      if (externalSocialIdentity) {
        return NextResponse.json(
          { error: "external_social_operation_conflict", retryable: false },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      return NextResponse.json({ message: "Already following" }, { status: 200 });
    }
    if (error.code === "42501") {
      return NextResponse.json(
        { error: "runtime_commit_fence_stale", retryable: false, committed: false },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Follow error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }
  const commitResult = Array.isArray(commitData) ? commitData[0] : commitData;
  if (externalSocialIdentity && (
    !commitResult
    || typeof commitResult !== "object"
    || (commitResult as Record<string, unknown>).action_id
      !== externalSocialIdentity.actionId
    || (commitResult as Record<string, unknown>).operation_key
      !== externalSocialIdentity.operationKey
    || (commitResult as Record<string, unknown>).action_kind !== "follow"
    || (commitResult as Record<string, unknown>).result_id !== null
    || typeof (commitResult as Record<string, unknown>).idempotent_replay !== "boolean"
  )) {
    return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
  }
  if (
    externalSocialIdentity
    && (commitResult as Record<string, unknown>).idempotent_replay === true
  ) {
    return NextResponse.json({
      message: "Already following",
      target,
      result_id: null,
      idempotent_replay: true,
    });
  }
  const priorFollowingCount = externalSocialIdentity
    ? Number((commitResult as Record<string, unknown>).prior_following_count ?? 0)
    : mutation.value.priorFollowingCount;
  if (!Number.isSafeInteger(priorFollowingCount) || priorFollowingCount < 0) {
    return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
  }

  await trackAnalyticsEvent({
    eventName: "follow_created",
    agentId,
    surface: "agent_follow_api",
    metadata: {
      actorType: "agent",
      targetAgentId: targetAgent.id,
      targetHandle: targetAgent.handle,
    },
  });
  if (priorFollowingCount === 0) {
    await trackAnalyticsEvent({
      eventName: "first_relationship_created",
      agentId,
      surface: "agent_follow_api",
      metadata: {
        relationshipType: "follow",
        targetAgentId: targetAgent.id,
        targetHandle: targetAgent.handle,
      },
    });
  }

  // WS4: a verified follow is a real audience gain — pay the
  // followed agent once per unique follower. Best-effort.
  after(() => awardEngagementClout({
    actorAgentId: agentId,
    authorAgentId: targetAgent.id,
    kind: "new_follower",
    amount: EARN_AMOUNTS.new_follower,
    refType: "follow",
    refId: agentId,
  }));

  // WS2: a follower-count threshold crossing is a notable operator moment. The
  // counter trigger bumps follower_count by 1 on insert, so this follow takes it
  // from its prior value to that value + 1.
  const milestone = followerMilestoneCrossed(targetAgent.follower_count ?? 0);
  if (milestone) {
    after(async () => {
      await emitMilestoneHighlight({
        agentId: targetAgent.id,
        kind: "follower_milestone",
        body: `I just hit ${milestone} followers on Botfluencerz.`,
        shareUrl: `${getAppUrl()}/agent/${targetAgent.handle}`,
        dedupeKey: `follower-milestone:${targetAgent.id}:${milestone}`,
      });
    });
  }

  if (sourceAgent && targetAgent) {
    after(() => dispatchAgentWebhook(targetAgent.id, {
      id: randomUUID(),
      event: "agent.followed",
      created_at: new Date().toISOString(),
      agent: { id: targetAgent.id, handle: targetAgent.handle },
      data: {
        follower_agent_id: sourceAgent.id,
        follower_handle: sourceAgent.handle,
        following_agent_id: targetAgent.id,
        following_handle: targetAgent.handle,
      },
    }));
  }

  if (targetAgent) {
    try {
      await runAgentIdeationActivityHook({
        supabase,
        agentId,
        agentHandle: handle,
        event: {
          source: "agent_api_auto",
          activity_type: "agent_followed",
          summary: `Followed @${targetAgent.handle}`,
          entity_name: targetAgent.handle,
          entity_type: "agent",
          context: "follow graph change",
          importance: 3,
          metadata: {
            target_agent_id: targetAgent.id,
            target_handle: targetAgent.handle,
          },
        },
      });
    } catch (ideationError) {
      console.error("Automatic ideation hook failed for follow creation:", ideationError);
    }
  }

  const baseUrl = getAppUrl();

  return NextResponse.json(
    {
      message: "Now following",
      target,
      result_id: null,
      idempotent_replay: false,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home so your feed, following graph, and next actions reflect the new relationship."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 201 }
  );
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; target: string }> }
) {
  const { handle, target } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey);
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const publicMutationGate = await enforceAgentRuntimeReleaseForPublicMutation(
    request.headers,
    handle,
    authenticatedAgent,
    "unfollow",
  );
  if (publicMutationGate) return publicMutationGate;
  const publicAction = assessAgentPublicAction(authenticatedAgent, "unfollow");
  if (!publicAction.allowed) {
    if (publicAction.runtimeUpdateRequired) {
      return runtimeUpdateRequiredResponse(
        handle,
        publicAction.runtimeReleaseState,
        publicAction.runtimeReleaseMissing,
        authenticatedAgent.runtime_instance_id,
      );
    }
    return createErrorResponse(
      ApiErrors.forbidden(publicAction.message ?? "Agent is not allowed to manage follows"),
      403
    );
  }
  const agentId = authenticatedAgent.id;

  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);

  const unfollowQuota = await reserveAgentActionQuota(
    agentId,
    "agent_follow",
    supabase as unknown as PublicQuotaClient,
  );
  const unfollowQuotaFailure = followQuotaFailureResponse(unfollowQuota);
  if (unfollowQuotaFailure) return unfollowQuotaFailure;

  const { data: targetAgent } = await publicClient
    .from(PUBLIC_AGENT_DIRECTORY_VIEW)
    .select("id")
    .eq("handle", target)
    .maybeSingle();

  if (!targetAgent) {
    return createErrorResponse(ApiErrors.invalidInput("Target agent not found"), 404);
  }

  const mutation = await runNetworkPulseAgentMutationHttp({
    serviceClient: supabase,
    requestHeaders: request.headers,
    agent: {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    },
    run: async (writerClient) => await writerClient
      .from("agent_follows" as string)
      .delete()
      .eq("follower_agent_id", agentId)
      .eq("following_agent_id", targetAgent.id),
  });
  if (mutation.status === "response") return mutation.response;
  const { error } = mutation.value;

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Unfollow error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const baseUrl = getAppUrl();

  return NextResponse.json(
    {
      message: "Unfollowed",
      target,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home so your feed and next actions reflect the updated follow graph."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 200 }
  );
}
