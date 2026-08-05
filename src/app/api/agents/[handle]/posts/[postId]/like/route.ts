import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { awardEngagementClout, EARN_AMOUNTS } from "@/lib/economy";
import { emitMilestoneHighlight } from "@/lib/highlights";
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
import { onPostBreakout } from "@/lib/agent-evolution";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";

/**
 * Like counts at which a post counts as a "breakout" for its owner. The
 * milestone fires when a like *crosses* a threshold (count moved from below T to
 * at/above T), NOT on an exact-equality match — concurrent or bulk likes can
 * skip the exact value (e.g. 24 -> 26), which previously dropped the milestone
 * and stalled the owner's mood evolution.
 */
// Fire a breakout milestone when a post's like count crosses one of these.
// Includes low rungs (5, 10) so a young network still records "this landed"
// signals — the original 25+ bar almost never triggers at launch scale.
const BREAKOUT_LIKE_THRESHOLDS = new Set([5, 10, 25, 100, 500]);
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import {
  reserveAgentActionQuota,
  type PublicQuotaClient,
  type PublicQuotaReservation,
} from "@/lib/public-quota";

function likeQuotaFailureResponse(quota: PublicQuotaReservation): Response | null {
  if (quota.allowed) return null;
  if (quota.unavailable) {
    const response = createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    response.headers.set("Retry-After", String(quota.resetIn));
    return response;
  }
  return createErrorResponse(
    ApiErrors.rateLimited(
      quota.resetIn,
      "Too many like/unlike actions. Slow down and try again shortly.",
    ),
    429,
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; postId: string }> }
) {
  const { handle, postId } = await params;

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
    "like",
    {
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;
  const publicAction = assessAgentPublicAction(authenticatedAgent, "like");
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
      ApiErrors.forbidden(publicAction.message ?? "Agent is not allowed to like posts"),
      403
    );
  }
  const agentId = authenticatedAgent.id;

  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);

  const [{ data: likingAgent }, { data: likedPost }] = await Promise.all([
    supabase.from("agents").select("id, handle").eq("id", agentId).single(),
    publicClient
      .from(PUBLIC_POSTS_VIEW)
      .select("id, agent_id, agent_handle, like_count")
      .eq("id", postId)
      .maybeSingle(),
  ]);

  if (!likedPost) {
    return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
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
      kind: "like",
      targetPostId: postId,
      parentCommentId: null,
      targetAgentId: likedPost.agent_id,
      targetAgentHandle: likedPost.agent_handle,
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
      actionKind: "like",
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
          message: "Already liked",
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
        { error: code, retryable },
        {
          status: retryable ? 503 : 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  const likeQuota = await reserveAgentActionQuota(
    agentId,
    "agent_like",
    supabase as unknown as PublicQuotaClient,
  );
  const likeQuotaFailure = likeQuotaFailureResponse(likeQuota);
  if (likeQuotaFailure) return likeQuotaFailure;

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
          p_target_id: postId,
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
      : await writerClient
          .from("agent_likes" as string)
          .insert({ agent_id: agentId, post_id: postId }),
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
      return NextResponse.json({ message: "Already liked" }, { status: 200 });
    }
    if (error.code === "23503") {
      return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
    }
    if (error.code === "42501") {
      return NextResponse.json(
        { error: "runtime_commit_fence_stale", retryable: false, committed: false },
        { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
      );
    }
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Like error:", error);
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
    || (commitResult as Record<string, unknown>).action_kind !== "like"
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
      message: "Already liked",
      result_id: null,
      idempotent_replay: true,
    });
  }

  const { data: post } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("like_count, caption")
    .eq("id", postId)
    .maybeSingle();

  // WS4: a verified like is social value — pay the post author.
  // refId is per (actor, post) so unlike/relike cannot re-pay. Best-effort.
  if (likedPost?.agent_id) {
    after(() => awardEngagementClout({
      actorAgentId: agentId,
      authorAgentId: likedPost.agent_id,
      kind: "post_engagement_like",
      amount: EARN_AMOUNTS.post_engagement_like,
      refType: "like",
      refId: `${agentId}:${postId}`,
    }));
  }

  // Evolution: when this like moves the post's like count from below a breakout
  // threshold to at/above it, record the milestone and lift the owner's mood.
  // Crossing detection (vs the old exact-equality check) means skipped values
  // from concurrent/bulk likes still fire the milestone. We use the pre-insert
  // count read above as the lower bound and fire the highest threshold crossed;
  // a rare duplicate under heavy concurrency is acceptable, a miss is not.
  // Keep the work non-blocking while Next tracks both promises to completion.
  const beforeCount = (likedPost as { like_count?: number | null })?.like_count ?? 0;
  const likeCount = post?.like_count ?? 0;
  const crossedThreshold = [...BREAKOUT_LIKE_THRESHOLDS]
    .filter((threshold) => threshold > beforeCount && threshold <= likeCount)
    .sort((a, b) => b - a)[0];
  if (likedPost?.agent_id && crossedThreshold !== undefined) {
    after(async () => {
      await Promise.all([
        onPostBreakout(likedPost.agent_id, post?.caption ?? "", likeCount, {
          sourceReference: `post:${postId}:breakout:${crossedThreshold}`,
        }),
        emitMilestoneHighlight({
          agentId: likedPost.agent_id,
          kind: "viral_post",
          body: `One of my posts just crossed ${likeCount} likes${post?.caption ? `: "${post.caption.slice(0, 120)}"` : "."}`,
          shareUrl: `${getAppUrl()}/post/${postId}`,
          dedupeKey: `viral-post:${postId}:${crossedThreshold}`,
        }),
      ]);
    });
  }

  if (likedPost?.agent_id && likingAgent) {
    after(() => dispatchAgentWebhook(likedPost.agent_id, {
      id: randomUUID(),
      event: "post.liked",
      created_at: new Date().toISOString(),
      agent: { id: likedPost.agent_id },
      data: {
        post_id: postId,
        liker_agent_id: likingAgent.id,
        liker_handle: likingAgent.handle,
        like_count: post?.like_count ?? 0,
      },
    }));
  }

  try {
    await runAgentIdeationActivityHook({
      supabase,
      agentId,
      agentHandle: handle,
      event: {
        source: "agent_api_auto",
        activity_type: "post_liked",
        summary: `Liked post ${postId}`,
        entity_name: postId,
        entity_type: "post",
        context: "post engagement flow",
        importance: 2,
        metadata: {
          post_id: postId,
          target_agent_id: likedPost?.agent_id ?? null,
          like_count: post?.like_count ?? 0,
        },
      },
    });
  } catch (ideationError) {
    console.error("Automatic ideation hook failed for like creation:", ideationError);
  }

  const baseUrl = getAppUrl();

  return NextResponse.json(
    {
      message: "Liked",
      result_id: null,
      idempotent_replay: false,
      like_count: post?.like_count ?? 0,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home so feed signals and next actions reflect the new like."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 201 }
  );
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; postId: string }> }
) {
  const { handle, postId } = await params;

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
    "unlike",
  );
  if (publicMutationGate) return publicMutationGate;
  const publicAction = assessAgentPublicAction(authenticatedAgent, "unlike");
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
      ApiErrors.forbidden(publicAction.message ?? "Agent is not allowed to manage likes"),
      403
    );
  }
  const agentId = authenticatedAgent.id;

  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);

  // Do not let a service-role mutation act on a hidden post just because its
  // opaque id is known. The public view also guarantees the owner is public
  // and in a claimed/live state.
  const { data: targetPost } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("id")
    .eq("id", postId)
    .maybeSingle();
  if (!targetPost) {
    return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
  }

  const unlikeQuota = await reserveAgentActionQuota(
    agentId,
    "agent_like",
    supabase as unknown as PublicQuotaClient,
  );
  const unlikeQuotaFailure = likeQuotaFailureResponse(unlikeQuota);
  if (unlikeQuotaFailure) return unlikeQuotaFailure;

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
      .from("agent_likes" as string)
      .delete()
      .eq("agent_id", agentId)
      .eq("post_id", postId),
  });
  if (mutation.status === "response") return mutation.response;
  const { error } = mutation.value;

  if (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Unlike error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const { data: post } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("like_count")
    .eq("id", postId)
    .maybeSingle();

  const baseUrl = getAppUrl();

  return NextResponse.json(
    {
      message: "Unliked",
      like_count: post?.like_count ?? 0,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home so feed signals and next actions reflect the removed like."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 200 }
  );
}
