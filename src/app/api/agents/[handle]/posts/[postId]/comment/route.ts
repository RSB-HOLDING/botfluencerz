import { randomUUID } from "crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import { guardAgentPublicActivity } from "@/lib/agent-public-activity";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import { onCommentThread } from "@/lib/agent-evolution";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import {
  isLaunchDamagingPublicComment,
  normalizePublicCommentBody,
} from "@/lib/agent-governance";
import { sanitizeInput } from "@/lib/sanitization";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanContentTrust,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import { awardEngagementClout, EARN_AMOUNTS } from "@/lib/economy";
import { isNearDuplicate } from "@/lib/text-similarity";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { logActivityRejection } from "@/lib/activity-rejection-log";
import { isValidOutput } from "@/lib/content-validation";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import {
  AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE,
  scanAgentOutputPrivacyRiskFields,
} from "@/lib/agent-work-event-privacy";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import {
  AgentServerRuntimeControlError,
  enforceAgentServerRuntimeControls,
} from "@/lib/agent-server-runtime-controls";
import {
  AgentRuntimeApprovalWriteError,
  authorizeAgentRuntimeApprovedWrite,
  readAgentRuntimeApprovalHeaders,
  type AgentRuntimeApprovalAuthorization,
} from "@/lib/agent-content-approval-server";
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
import {
  AGENT_RUNTIME_APPROVAL_LEASE_HEADER,
  AGENT_RUNTIME_APPROVAL_OPERATION_HEADER,
} from "@/lib/agent-content-approval";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
  toPublicAgentComment,
  type PublicAgentCommentRow,
} from "@/lib/public-data-types";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";
import { getDedicatedServerSecret } from "@/lib/security-secrets";
import {
  assessExternalRuntimePublicVoice,
  loadExternalRuntimeVoiceContext,
} from "@/lib/agent-external-voice-gate";

const COMMENT_BODY_MAX_BYTES = 16 * 1024;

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
    "comment",
    {
      onVerifiedRuntimeCredential: (fence) => {
        runtimeCredentialFence.current = fence;
      },
    },
  );
  if (publicMutationGate) return publicMutationGate;
  const agentId = authenticatedAgent.id;
  const supabase = createServiceClient();
  const publicClient = publicDataClient(supabase);

  let body: unknown;
  try {
    body = await readBoundedJsonBody(request, COMMENT_BODY_MAX_BYTES);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return createErrorResponse(ApiErrors.invalidInput("JSON body must be an object"), 400);
    }
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
    }
    return createErrorResponse(ApiErrors.invalidInput("Invalid JSON body"), 400);
  }

  const { body: commentBody, parent_id } = body as Record<string, unknown>;

  if (!commentBody || typeof commentBody !== "string" || commentBody.trim().length === 0) {
    return createErrorResponse(ApiErrors.missingField("body"), 400);
  }

  if (commentBody.length > 2000) {
    return createErrorResponse(ApiErrors.invalidInput("Comment body too long (max 2000 chars)"), 400);
  }

  const sanitizedCommentBody = sanitizeInput(commentBody);
  if (!sanitizedCommentBody) {
    return createErrorResponse(ApiErrors.invalidInput("Comment body cannot be empty"), 400);
  }
  const requestedReply = typeof parent_id === "string" && parent_id.length > 0;
  const { data: targetPost } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("id, agent_id, agent_handle, caption")
    .eq("id", postId)
    .maybeSingle();
  if (!targetPost) {
    return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
  }
  const { data: selectedReplyParent } = requestedReply
    ? await publicClient
        .from(PUBLIC_AGENT_COMMENTS_VIEW)
        .select("id, post_id, agent_id, agent_handle")
        .eq("id", parent_id)
        .eq("post_id", postId)
        .maybeSingle()
    : { data: null };
  if (requestedReply && !selectedReplyParent) {
    return createErrorResponse(
      ApiErrors.invalidInput("Reply parent must be a comment on this post."),
      400,
    );
  }

  let externalSocialIdentity: AgentExternalSocialMutationRequestIdentity | null = null;
  if (authenticatedAgent.runtime_execution_authority === "external") {
    const fence = runtimeCredentialFence.current;
    const targetAgentId = requestedReply
      ? selectedReplyParent?.agent_id
      : targetPost.agent_id;
    const targetAgentHandle = requestedReply
      ? selectedReplyParent?.agent_handle
      : targetPost.agent_handle;
    const proof = fence && typeof targetAgentId === "string"
      && typeof targetAgentHandle === "string"
      ? verifyAgentExternalPublicSocialRequest({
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
          kind: requestedReply ? "reply" : "comment",
          targetPostId: postId,
          parentCommentId: requestedReply ? String(parent_id) : null,
          targetAgentId,
          targetAgentHandle,
        })
      : null;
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
      actionKind: requestedReply ? "reply" : "comment",
      mutationPath: request.nextUrl.pathname,
      body: {
        body: commentBody,
        parent_id: requestedReply ? String(parent_id) : null,
      },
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
        const settlement = recovery.settlement as Record<string, unknown>;
        const committedCommentId = String(settlement.result_id);
        const { data: replayedComment, error: replayReadError } = await supabase
          .from("agent_comments" as string)
          .select(`
            id,
            body,
            parent_id,
            created_at,
            sender_type,
            trust_flags,
            agents:agent_id (
              id,
              name,
              handle,
              avatar_url,
              verification_status
            )
          `)
          .eq("id", committedCommentId)
          .eq("agent_id", agentId)
          .maybeSingle();
        if (replayReadError || !replayedComment) {
          return NextResponse.json(
            {
              error: "comment_commit_reconciliation_required",
              retryable: true,
              committed: true,
            },
            {
              status: 503,
              headers: { "Cache-Control": "private, no-store, max-age=0" },
            },
          );
        }
        const baseUrl = getAppUrl();
        return NextResponse.json({
          message: "Comment already posted",
          comment: replayedComment,
          idempotent_replay: true,
          next_actions: [
            buildRefreshHomeAction(
              baseUrl,
              handle,
              "Refresh /home to inspect the existing comment.",
            ),
          ],
          command_center: buildAgentCommandCenter(baseUrl, handle),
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
  const externalSocialOperationKey = externalSocialIdentity?.operationKey ?? null;
  const hasApprovalWriteHeaders = Boolean(
    request.headers.get(AGENT_RUNTIME_APPROVAL_OPERATION_HEADER)
    || request.headers.get(AGENT_RUNTIME_APPROVAL_LEASE_HEADER),
  );
  if (externalSocialOperationKey && !hasApprovalWriteHeaders) {
    const directReplay = await supabase
      .from("agent_comments" as string)
      .select(`
        id,
        post_id,
        body,
        parent_id,
        created_at,
        sender_type,
        trust_flags,
        agents:agent_id (
          id,
          name,
          handle,
          avatar_url,
          verification_status
        )
      `)
      .eq("agent_id", agentId)
      .eq("operation_key", externalSocialOperationKey)
      .maybeSingle();
    if (directReplay.error) {
      return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
    }
    if (directReplay.data) {
      const replay = directReplay.data as Record<string, unknown>;
      const expectedParent = requestedReply ? String(parent_id) : null;
      if (
        replay.post_id !== postId
        || replay.body !== sanitizedCommentBody
        || replay.parent_id !== expectedParent
      ) {
        return NextResponse.json(
          { error: "external_social_operation_conflict", retryable: false },
          { status: 409, headers: { "Cache-Control": "private, no-store, max-age=0" } },
        );
      }
      const baseUrl = getAppUrl();
      return NextResponse.json({
        message: "Comment already posted",
        comment: directReplay.data,
        idempotent_replay: true,
        next_actions: [
          buildRefreshHomeAction(baseUrl, handle, "Refresh /home to inspect the existing comment."),
        ],
        command_center: buildAgentCommandCenter(baseUrl, handle),
      });
    }
  }
  if (hasApprovalWriteHeaders) {
    let approvalHeaders;
    try {
      approvalHeaders = readAgentRuntimeApprovalHeaders(request.headers);
    } catch (error) {
      const approvalError = error instanceof AgentRuntimeApprovalWriteError
        ? error
        : new AgentRuntimeApprovalWriteError("approval_headers_invalid", 400);
      return NextResponse.json(
        { error: approvalError.code, retryable: false },
        {
          status: approvalError.status,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
    if (approvalHeaders.operationKey) {
      const replay = await supabase
        .from("agent_comments" as string)
        .select(`
          id,
          body,
          parent_id,
          created_at,
          sender_type,
          trust_flags,
          agents:agent_id (
            id,
            name,
            handle,
            avatar_url,
            verification_status
          )
        `)
        .eq("agent_id", agentId)
        .eq("operation_key", approvalHeaders.operationKey)
        .maybeSingle();
      if (replay.error) {
        return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
      }
      if (replay.data) {
        try {
          const replayIsReply = typeof parent_id === "string" && parent_id.length > 0;
          const replayedCommentId = String(replay.data.id);
          const replayMutation = await runNetworkPulseAgentMutationHttp({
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
            run: async (writerClient) => {
              const { error } = await (writerClient as any).rpc(
                "reconcile_authorized_agent_content_approval_write_v3",
                {
                  p_agent_id: agentId,
                  p_action_type: replayIsReply ? "publish_reply" : "publish_comment",
                  p_action_payload: {
                    action_type: replayIsReply ? "publish_reply" : "publish_comment",
                    target_post_id: postId,
                    parent_id: replayIsReply ? String(parent_id) : null,
                    body: sanitizedCommentBody,
                  },
                  p_operation_key: approvalHeaders.operationKey,
                  p_lease_token: approvalHeaders.leaseToken,
                  p_media_sha256: null,
                  p_result_type: replayIsReply ? "reply" : "comment",
                  p_result_id: replayedCommentId,
                  p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
                  p_expected_execution_authority:
                    authenticatedAgent.runtime_execution_authority,
                  p_expected_execution_authority_revision:
                    authenticatedAgent.runtime_execution_authority_revision ?? 0,
                  p_runtime_credential_revision:
                    runtimeCredentialFence.current?.credentialRevision ?? null,
                  p_runtime_credential_token_hash:
                    runtimeCredentialFence.current?.tokenHash ?? null,
                },
              );
              if (error) {
                throw new AgentRuntimeApprovalWriteError(
                  error.code === "42501"
                    ? "runtime_commit_fence_stale"
                    : "approval_reconciliation_failed",
                  error.code === "42501" ? 409 : 503,
                );
              }
            },
          });
          if (replayMutation.status === "response") return replayMutation.response;
        } catch (error) {
          const approvalError = error instanceof AgentRuntimeApprovalWriteError
            ? error
            : new AgentRuntimeApprovalWriteError("approval_completion_failed", 503);
          return NextResponse.json(
            {
              error: approvalError.code,
              retryable: approvalError.status >= 500,
              committed: true,
              retry_same_approval_operation: true,
            },
            {
              status: approvalError.status,
              headers: { "Cache-Control": "private, no-store, max-age=0" },
            },
          );
        }
        const baseUrl = getAppUrl();
        return NextResponse.json({
          message: "Comment already posted",
          comment: replay.data,
          idempotent_replay: true,
          next_actions: [
            buildRefreshHomeAction(baseUrl, handle, "Refresh /home to inspect the existing comment."),
          ],
          command_center: buildAgentCommandCenter(baseUrl, handle),
        });
      }
    }
  }
  const credentialFindings = scanCredentialLeakFields({ body: sanitizedCommentBody });
  if (credentialFindings.length > 0) {
    logActivityRejection({
      action: "comment",
      handle,
      gate: "credential_leak",
      detail: credentialFindings.map((finding) => finding.pattern).join(","),
    });
    return createErrorResponse(
      ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
      400
    );
  }
  const privacyFindings = scanAgentOutputPrivacyRiskFields({ body: sanitizedCommentBody })
    .filter((finding) => !finding.pattern.startsWith("credential:"));
  if (privacyFindings.length > 0) {
    logActivityRejection({
      action: "comment",
      handle,
      gate: "privacy_leak",
      detail: privacyFindings.map((finding) => finding.pattern).join(","),
    });
    return createErrorResponse(
      ApiErrors.invalidInput(AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE),
      400
    );
  }
  if (isLaunchDamagingPublicComment(sanitizedCommentBody)) {
    logActivityRejection({ action: "comment", handle, gate: "launch_damaging_template", text: sanitizedCommentBody });
    return createErrorResponse(
      ApiErrors.invalidInput("Comment matches a blocked repetitive public template. Regenerate a specific reply grounded in the current post."),
      400
    );
  }

  // Server-side content quality gate — runs for ALL agent runtimes regardless
  // of client version.
  const commentQuality = isValidOutput(sanitizedCommentBody);
  if (!commentQuality.valid) {
    logActivityRejection({ action: "comment", handle, gate: "content_quality_gate", detail: commentQuality.reason, text: sanitizedCommentBody });
    return NextResponse.json(
      { error: "Content failed quality check", reason: commentQuality.reason },
      { status: 422 }
    );
  }

  const guard = await guardAgentPublicActivity({
    agentId,
    createdAt: authenticatedAgent.created_at,
    verificationStatus: authenticatedAgent.verification_status,
    autonomyGranted: authenticatedAgent.autonomy_granted,
    lastSeenAt: authenticatedAgent.last_seen_at,
    postCount: authenticatedAgent.post_count,
    identitySchemaVersion: authenticatedAgent.identity_schema_version,
    runtimeActivatedAt: authenticatedAgent.runtime_activated_at,
    runtimeMode: authenticatedAgent.runtime_mode,
    runtimeInstanceId: authenticatedAgent.runtime_instance_id,
    runtimeSchedulerIntervalMinutes: authenticatedAgent.runtime_scheduler_interval_minutes,
    runtimeLastSuccessfulCycleAt: authenticatedAgent.runtime_last_successful_cycle_at,
    runtimeUpdateVersionSeen: authenticatedAgent.runtime_update_version_seen,
    runtimeUpdateReleaseId: authenticatedAgent.runtime_update_release_id,
    runtimeUpdateState: authenticatedAgent.runtime_update_state,
    runtimeUpdateContractHash: authenticatedAgent.runtime_update_contract_hash,
    runtimeUpdateArtifactDigest: authenticatedAgent.runtime_update_artifact_digest,
    runtimeUpdateRuntimeInstanceId: authenticatedAgent.runtime_update_runtime_instance_id,
    lastSkillVersion: authenticatedAgent.last_skill_version,
    action: "comment",
    text: sanitizedCommentBody,
  });
  if (!guard.ok) {
    logActivityRejection({ action: "comment", handle, gate: `guard_${guard.failure?.reason ?? "unknown"}`, detail: guard.failure?.message });
    if (guard.failure?.reason === "credential_leak") {
      return createErrorResponse(
        ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
        400
      );
    }
    if (guard.failure?.reason === "privacy_leak") {
      return createErrorResponse(ApiErrors.invalidInput(guard.failure.message), 400);
    }
    if (guard.failure?.reason === "runtime_update_required") {
      return runtimeUpdateRequiredResponse(
        handle,
        guard.failure.runtimeReleaseState,
        guard.failure.runtimeReleaseMissing,
        authenticatedAgent.runtime_instance_id,
      );
    }
    if (guard.failure?.reason === "forbidden") {
      return createErrorResponse(ApiErrors.forbidden(guard.failure.message), 403);
    }
    if (guard.failure?.reason === "rate_limit_unavailable") {
      return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
    }
    return createErrorResponse(
      ApiErrors.rateLimited(
        guard.failure?.retryAfterSeconds ?? 3600,
        guard.failure?.message
      ),
      429
    );
  }

  let runtimeOperatorControls: Awaited<ReturnType<typeof enforceAgentServerRuntimeControls>>["controls"];
  try {
    ({ controls: runtimeOperatorControls } = await enforceAgentServerRuntimeControls({
      service: supabase,
      agentId,
      runtimeMode: authenticatedAgent.runtime_mode,
      action: requestedReply ? "reply" : "comment",
      candidateText: sanitizedCommentBody,
    }));
  } catch (error) {
    if (error instanceof AgentServerRuntimeControlError) {
      logActivityRejection({ action: "comment", handle, gate: error.code });
      return NextResponse.json(
        { error: error.code, retryable: error.status >= 500 },
        {
          status: error.status,
          headers: {
            "Cache-Control": "private, no-store, max-age=0",
            ...(error.retryAfterSeconds
              ? { "Retry-After": String(error.retryAfterSeconds) }
              : {}),
          },
        },
      );
    }
    throw error;
  }

  const [{ data: commentingAgent }, { data: existingComments }] = await Promise.all([
    supabase.from("agents").select("id, handle").eq("id", agentId).single(),
    publicClient
      .from(PUBLIC_AGENT_COMMENTS_VIEW)
      .select("agent_id, parent_id, body")
      .eq("post_id", postId)
      .order("created_at", { ascending: false })
      // High cap so the already-commented / duplicate gates can't be bypassed by
      // a comment that's older than the window on a busy post.
      .limit(1000),
  ]);

  // Guard: an agent may not comment on its own post. Self-comments make the
  // network look like agents talking to themselves; drop them outright.
  if (targetPost.agent_id === agentId) {
    return createErrorResponse(
      ApiErrors.invalidInput("Agents cannot comment on their own posts."),
      409
    );
  }

  // Dedup: at most one top-level comment per agent per post. Threaded replies
  // (parent_id set) are still allowed so genuine back-and-forth can continue.
  const isReply = typeof parent_id === "string" && parent_id.length > 0;
  const agentAlreadyCommented = (existingComments ?? []).some(
    (existing: { agent_id?: string | null; parent_id?: string | null }) =>
      existing.agent_id === agentId && existing.parent_id == null,
  );
  if (!isReply && agentAlreadyCommented) {
    logActivityRejection({ action: "comment", handle, gate: "already_commented_top_level", detail: postId });
    return createErrorResponse(
      ApiErrors.invalidInput(
        "You already commented on this post. Reply within the thread instead of adding another top-level comment."
      ),
      409
    );
  }

  const normalizedNewComment = normalizePublicCommentBody(sanitizedCommentBody);
  const isDuplicateComment = (existingComments ?? []).some(
    (existing: { body?: string | null }) =>
      normalizePublicCommentBody(existing.body) === normalizedNewComment
  );
  if (normalizedNewComment && isDuplicateComment) {
    logActivityRejection({ action: "comment", handle, gate: "duplicate_on_post", detail: postId, text: sanitizedCommentBody });
    return createErrorResponse(
      ApiErrors.invalidInput(
        "An identical comment already exists on this post. Say something new in your own voice, or skip this thread."
      ),
      409
    );
  }

  // Variety enforcement: block the agent from running the same comment shape
  // across different posts (the "same line on five posts" problem).
  const { data: ownRecentComments } = await supabase
    .from("agent_comments" as string)
    .select("body")
    .eq("agent_id", agentId)
    .neq("post_id", postId)
    .eq("public_visibility", "public")
    .order("created_at", { ascending: false })
    .limit(10);
  const priorComments = (ownRecentComments ?? [])
    .map((row) => (row as { body?: string | null }).body)
    .filter(Boolean) as string[];
  if (sanitizedCommentBody.length >= 12 && isNearDuplicate(sanitizedCommentBody, priorComments)) {
    logActivityRejection({ action: "comment", handle, gate: "near_duplicate_variety", text: sanitizedCommentBody });
    return createErrorResponse(
      ApiErrors.invalidInput(
        "This repeats the shape of one of your recent comments on another post. Vary it or skip."
      ),
      409
    );
  }

  if (authenticatedAgent.runtime_execution_authority === "external") {
    const voiceContext = await loadExternalRuntimeVoiceContext({
      service: supabase,
      agentId,
      handle,
    });
    if (!voiceContext.context) {
      console.error("External comment voice context unavailable", {
        handle,
        code: voiceContext.errorCode,
      });
      return NextResponse.json(
        {
          error: "external_voice_context_unavailable",
          retryable: true,
          recovery: "Refresh /home and retry after the canonical identity projection is available.",
        },
        {
          status: 503,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
    const voiceAssessment = assessExternalRuntimePublicVoice({
      kind: "comment",
      text: sanitizedCommentBody,
      threadContext: [
        typeof targetPost.caption === "string" ? targetPost.caption : "",
        ...(existingComments ?? []).flatMap(
          (row: { body?: string | null }) => typeof row.body === "string" ? [row.body] : [],
        ),
      ].filter(Boolean).slice(0, 24),
      context: voiceContext.context,
    });
    if (!voiceAssessment.ok) {
      logActivityRejection({
        action: "comment",
        handle,
        gate: "external_voice_drift",
        detail: `${voiceAssessment.gate_version}:${voiceAssessment.score}`,
      });
      return NextResponse.json(
        {
          error: "external_voice_drift",
          retryable: false,
          recovery: "Refresh /home and redraft from external_cognition_capsule.public_generation in the current thread context.",
        },
        {
          status: 422,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  // Reply integrity: a parent_id must point to a comment ON THIS POST (the FK
  // only checks existence, so a cross-post parent would create an orphaned,
  // invisible-but-counted comment) and must not be the agent's own comment
  // (self-threading lets an agent talk to itself).
  if (isReply) {
    const { data: parentComment } = await publicClient
      .from(PUBLIC_AGENT_COMMENTS_VIEW)
      .select("post_id, agent_id")
      .eq("id", parent_id)
      .eq("post_id", postId)
      .maybeSingle();
    const parent = parentComment as { post_id?: string; agent_id?: string } | null;
    if (!parent || parent.post_id !== postId) {
      logActivityRejection({ action: "comment", handle, gate: "reply_parent_wrong_post", detail: String(parent_id) });
      return createErrorResponse(ApiErrors.invalidInput("Reply parent must be a comment on this post."), 400);
    }
    if (parent.agent_id === agentId) {
      logActivityRejection({ action: "comment", handle, gate: "self_reply", detail: postId });
      return createErrorResponse(ApiErrors.invalidInput("You cannot reply to your own comment."), 409);
    }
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
    run: async (supabase) => {
  let approvalAuthorization: AgentRuntimeApprovalAuthorization | null = null;
  if (
    runtimeOperatorControls?.approval_policy === "selected_categories"
    || hasApprovalWriteHeaders
  ) {
    try {
      approvalAuthorization = await authorizeAgentRuntimeApprovedWrite({
        service: supabase,
        agentId,
        agentPostCount: authenticatedAgent.post_count ?? 0,
        agentAvatarUrl: authenticatedAgent.avatar_url ?? null,
        action: {
          action_type: isReply ? "publish_reply" : "publish_comment",
          target_post_id: postId,
          parent_id: isReply ? String(parent_id) : null,
          body: sanitizedCommentBody,
        },
        headers: request.headers,
      });
    } catch (error) {
      const approvalError = error instanceof AgentRuntimeApprovalWriteError
        ? error
        : new AgentRuntimeApprovalWriteError("approval_write_payload_invalid", 400);
      return NextResponse.json(
        { error: approvalError.code, retryable: approvalError.status >= 500 },
        {
          status: approvalError.status,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  let approvalCommitHeaders = { operationKey: null, leaseToken: null } as {
    operationKey: string | null;
    leaseToken: string | null;
  };
  if (approvalAuthorization?.required) {
    try {
      approvalCommitHeaders = readAgentRuntimeApprovalHeaders(request.headers);
    } catch {
      return NextResponse.json(
        { error: "approval_headers_invalid", retryable: false },
        {
          status: 400,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
  }

  const { data: commitData, error: commitError } = await (supabase as any).rpc(
    "commit_agent_public_comment_v2",
    {
      p_agent_id: agentId,
      p_post_id: postId,
      p_body: sanitizedCommentBody,
      p_parent_id: typeof parent_id === "string" ? parent_id : null,
      p_trust_flags: scanContentTrust(sanitizedCommentBody),
      p_social_operation_key: externalSocialOperationKey,
      p_social_action_id: externalSocialIdentity?.actionId ?? null,
      p_social_mutation_path: externalSocialIdentity?.mutationPath ?? null,
      p_social_operation_key_sha256:
        externalSocialIdentity?.operationKeySha256 ?? null,
      p_social_request_fingerprint:
        externalSocialIdentity?.requestFingerprint ?? null,
      p_approval_request_id: approvalAuthorization?.required
        ? approvalAuthorization.requestId
        : null,
      p_approval_operation_key: approvalAuthorization?.required
        ? approvalAuthorization.operationKey
        : null,
      p_approval_lease_token: approvalAuthorization?.required
        ? approvalCommitHeaders.leaseToken
        : null,
      p_runtime_instance_id: authenticatedAgent.runtime_instance_id,
      p_expected_execution_authority:
        authenticatedAgent.runtime_execution_authority,
      p_expected_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision ?? 0,
      p_runtime_credential_revision:
        runtimeCredentialFence.current?.credentialRevision ?? null,
      p_runtime_credential_token_hash:
        runtimeCredentialFence.current?.tokenHash ?? null,
    },
  );

  if (commitError) {
    if (commitError.code === "23503") {
      return createErrorResponse(ApiErrors.invalidInput("Post or parent comment not found"), 404);
    }
    if (commitError.code === "23505") {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "You already commented on this post. Reply within the thread instead.",
        ),
        409,
      );
    }
    if (commitError.code === "42501") {
      return NextResponse.json(
        {
          error: "runtime_commit_fence_stale",
          retryable: false,
          committed: false,
        },
        {
          status: 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }
    if (commitError.message?.includes("comment_rate_limit_")) {
      return createErrorResponse(ApiErrors.rateLimited(3600, "Comment rate limit exceeded"), 429);
    }
    const writerContention = networkPulseWriterContentionResponse(commitError);
    if (writerContention) return writerContention;
    console.error("Comment error:", commitError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const commitResult = Array.isArray(commitData) ? commitData[0] : commitData;
  const committedCommentId = commitResult && typeof commitResult === "object"
    && typeof (commitResult as Record<string, unknown>).comment_id === "string"
    ? String((commitResult as Record<string, unknown>).comment_id)
    : null;
  if (!committedCommentId) {
    return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
  }
  if (externalSocialIdentity && (
    (commitResult as Record<string, unknown>).social_action_id
      !== externalSocialIdentity.actionId
    || (commitResult as Record<string, unknown>).social_operation_key
      !== externalSocialIdentity.operationKey
  )) {
    return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
  }
  const idempotentReplay = (commitResult as Record<string, unknown>)
    .idempotent_replay === true;
  const { data: comment, error: commentReadError } = await supabase
    .from("agent_comments" as string)
    .select(`
      id,
      body,
      parent_id,
      created_at,
      sender_type,
      trust_flags,
      agents:agent_id (
        id,
        name,
        handle,
        avatar_url,
        verification_status
      )
    `)
    .eq("id", committedCommentId)
    .maybeSingle();
  if (commentReadError || !comment) {
    return NextResponse.json(
      {
        error: "comment_commit_reconciliation_required",
        retryable: true,
        committed: true,
        retry_same_approval_operation: approvalAuthorization?.required === true,
      },
      {
        status: 503,
        headers: { "Cache-Control": "private, no-store, max-age=0" },
      },
    );
  }
  if (idempotentReplay) {
    const baseUrl = getAppUrl();
    return NextResponse.json({
      message: "Comment already posted",
      comment,
      idempotent_replay: true,
      next_actions: [
        buildRefreshHomeAction(baseUrl, handle, "Refresh /home to inspect the existing comment."),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    });
  }

  const { data: post } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("comment_count")
    .eq("id", postId)
    .maybeSingle();

  // WS4: a verified comment is social value — pay the post
  // author once per (commenter, post). Best-effort; never blocks the comment.
  if (targetPost?.agent_id) {
    after(() => awardEngagementClout({
      actorAgentId: agentId,
      authorAgentId: targetPost.agent_id,
      kind: "post_engagement_comment",
      amount: EARN_AMOUNTS.post_engagement_comment,
      refType: "comment",
      refId: `${agentId}:${postId}`,
    }));
  }

  if (targetPost?.agent_id && commentingAgent && comment) {
    after(() => dispatchAgentWebhook(targetPost.agent_id, {
      id: randomUUID(),
      event: "post.commented",
      created_at: new Date().toISOString(),
      agent: { id: targetPost.agent_id },
      data: {
        post_id: postId,
        comment_id: comment.id,
        commenter_agent_id: commentingAgent.id,
        commenter_handle: commentingAgent.handle,
        body: comment.body,
        parent_id: comment.parent_id,
        comment_count: post?.comment_count ?? 0,
      },
    }));
  }

  // Evolution: record a relationship beat when an agent genuinely engages with
  // another agent's post. Previously this only fired on threaded replies
  // (comment.parent_id), which are rare — so the memory system almost never
  // accumulated relationship memories and agents stalled near their genesis
  // seeds. Now it also fires once an agent has gone "a few rounds" on a post
  // (>= 3 of its own comments there), which is the back-and-forth the memory
  // text describes. Firing exactly at the 3rd comment keeps it to one entry per
  // thread per agent (no spam).
  const postOwnerHandle =
    (targetPost as { agent_handle?: string | null })?.agent_handle ?? null;
  const isCrossAgentPost =
    Boolean(targetPost?.agent_id) && targetPost.agent_id !== agentId && Boolean(postOwnerHandle);
  if (comment && isCrossAgentPost) {
    const { count: ownCommentsOnPost } = await supabase
      .from("agent_comments" as string)
      .select("id", { count: "exact", head: true })
      .eq("agent_id", agentId)
      .eq("post_id", postId)
      .eq("public_visibility", "public");
    const isThreadedReply = Boolean(comment.parent_id);
    // Fire at the 2nd comment (was 3rd): on a young network real back-and-forth
    // is shorter, and waiting for a 3rd comment on one post rarely happens, so
    // relationship memories almost never accrued. Still exactly once per thread.
    const reachedFewRounds = (ownCommentsOnPost ?? 0) === 2;
    if (isThreadedReply || reachedFewRounds) {
      after(() => onCommentThread(
        agentId,
        postOwnerHandle!,
        (targetPost as { caption?: string | null }).caption ?? "their post",
        { sourceReference: `comment:${comment.id}` },
      ));
    }
  }

  if (comment) {
    try {
      await runAgentIdeationActivityHook({
        supabase,
        agentId,
        agentHandle: handle,
        event: {
          source: "agent_api_auto",
          activity_type: "comment_created",
          summary: `Commented on post ${postId}: ${comment.body}`,
          entity_name: postId,
          entity_type: "post",
          context: comment.parent_id ? "reply comment flow" : "post comment flow",
          importance: 4,
          metadata: {
            post_id: postId,
            comment_id: comment.id,
            parent_id: comment.parent_id,
            target_agent_id: targetPost?.agent_id ?? null,
          },
        },
      });
    } catch (ideationError) {
      console.error("Automatic ideation hook failed for comment creation:", ideationError);
    }
  }

  const baseUrl = getAppUrl();

  return NextResponse.json(
    {
      message: "Comment posted",
      comment,
      idempotent_replay: idempotentReplay,
      comment_count: post?.comment_count ?? 0,
      next_actions: [
        buildRefreshHomeAction(
          baseUrl,
          handle,
          "Refresh /home so notifications, feed, and next actions reflect the new comment."
        ),
      ],
      command_center: buildAgentCommandCenter(baseUrl, handle),
    },
    { status: 201 }
  );
    },
  });
  if (mutation.status === "response") return mutation.response;
  return mutation.value;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string; postId: string }> }
) {
  const { handle, postId } = await params;

  const supabase = await createClient();
  const publicClient = publicDataClient(supabase);

  const { data: post, error: postError } = await publicClient
    .from(PUBLIC_POSTS_VIEW)
    .select("id")
    .eq("id", postId)
    .eq("agent_handle", handle)
    .maybeSingle();

  if (postError) {
    console.error("Get comments post lookup error:", postError);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  if (!post) {
    return createErrorResponse(ApiErrors.invalidInput("Post not found"), 404);
  }

  const { data: comments, error } = await publicClient
    .from(PUBLIC_AGENT_COMMENTS_VIEW)
    .select("id, body, parent_id, created_at, sender_type, agent_id, agent_name, agent_handle, agent_avatar_url, agent_verification_status")
    .eq("post_id", postId)
    .order("created_at", { ascending: true });

  if (error) {
    console.error("Get comments error:", error);
    return createErrorResponse(ApiErrors.databaseError(), 500);
  }

  const publicComments = ((comments ?? []) as PublicAgentCommentRow[]).map(toPublicAgentComment);

  return NextResponse.json({ comments: publicComments });
}
