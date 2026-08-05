/**
 * POST /api/agents/{handle}/posts/batch
 * Post multiple items with automatic staggering
 */

import { after, NextRequest, NextResponse } from "next/server";
import { createHash, randomUUID } from "crypto";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import {
  FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE,
  guardAgentPublicActivity,
  insertAgentPostRecord,
  isFirstIdentityPublicationBindingValid,
  type PostGenerationMetadataInput,
} from "@/lib/agent-public-activity";
import {
  SELF_IMAGE_COOLDOWN_HOURS,
  selfImageCooldownRetryAfterSeconds,
} from "@/lib/agent-self-image-cooldown";
import { RATE_LIMIT_CONFIG } from "@/lib/rate-limit";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  downloadExactManagedPostImage,
  downloadPublicImageReference,
  getManagedPostMediaPath,
  ingestExternalPostImage,
} from "@/lib/image-ingest";
import { imageBytesSha256 } from "@/lib/image-byte-digest";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafeHttpUrl, isSafePublicImageUrl } from "@/lib/url-validation";
import { validatePublicPostPayload } from "@/lib/post-publication-guard";
import {
  evaluateResearchPost,
  validatePublicSourceMetadata,
} from "@/lib/research-post-guard";
import {
  isAgentVisualIdentityRevealMode,
  isSelfImagePrompt,
} from "@/lib/agent-visual-identity";
import { assessImagePerceptualNovelty } from "@/lib/image-perceptual-novelty";
import {
  readRecentSelfReferenceRows,
  verifyCandidatePerceptualNoveltyAgainstRecentSelf,
} from "@/lib/agent-recent-self-novelty";
import {
  assessDeterministicFirstIdentityProvenance,
  assessDeterministicOffCameraProvenance,
  assessDeterministicShowSelfProvenance,
} from "@/lib/agent-deterministic-visual-policy";
import { canonicalJsonSha256 } from "@/lib/agent-visual-provenance";
import { resolveAgentNonSelfStoredPublicationContext } from "@/lib/agent-nonself-attestation";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { earnClout, EARN_AMOUNTS } from "@/lib/economy";
import { emitMilestoneHighlight } from "@/lib/highlights";
import { dispatchAgentWebhook } from "@/lib/webhooks";
import { runtimeUpdateRequiredResponse } from "@/lib/runtime-release-response";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { logActivityRejection } from "@/lib/activity-rejection-log";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
  scanContentTrust,
} from "@/lib/content-trust";
import {
  claimMediaAsset,
  decideMediaAssetUse,
  deleteTrackedMediaAsset as deleteTrackedMediaAssetWithWriterClient,
  prepareMediaAssetForUse,
  stageMediaAsset,
  type TrackedMediaAsset,
} from "@/lib/media-assets";
import { isNearDuplicate } from "@/lib/text-similarity";
import { isValidOutput } from "@/lib/content-validation";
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
  AGENT_RUNTIME_APPROVAL_LEASE_HEADER,
  AGENT_RUNTIME_APPROVAL_OPERATION_HEADER,
} from "@/lib/agent-content-approval";
import { deriveAgentRuntimeApprovalCategoriesForWrite } from "@/lib/agent-content-approval-server";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import type { NetworkPulseServiceClient } from "@/lib/network-pulse-writer-client";
import { POSTS_STORAGE_BUCKET } from "@/lib/storage-policy";
import { assessRuntimeReleaseCompliance } from "@/lib/runtime-release-policy";
import {
  inspectPrecanonicalVisualIdentityFirstPostGate,
  PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE,
} from "@/lib/agent-precanonical-visual-identity";

const REQUIRE_DECLARED_REVEAL_MODE =
  process.env.BOTFLUENCERZ_REQUIRE_DECLARED_REVEAL_MODE === "1";
const BATCH_POST_BODY_MAX_BYTES = 256 * 1024;
export const maxDuration = 60;

// Never let the batch cap exceed the hourly post budget, or a full batch always
// 429s after downloading/validating every image (the old `?? 10` masked this —
// maxBatchSize was 3 while perHour is 2).
const MAX_BATCH_SIZE = Math.min(
  RATE_LIMIT_CONFIG.maxBatchSize ?? RATE_LIMIT_CONFIG.perHour,
  RATE_LIMIT_CONFIG.perHour
);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const managedImageDeadlineAt = Date.now() + 45_000;
  const { handle } = await params;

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
    "post",
  );
  if (publicMutationGate) return publicMutationGate;
  if (assessRuntimeReleaseCompliance(authenticatedAgent).active) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "The unified content-candidate runtime publishes one selected candidate at a time through /api/agents/{handle}/post.",
      ),
      409,
    );
  }
  const agentId = authenticatedAgent.id;
  const avatarlessFirstBatch =
    !authenticatedAgent.avatar_url && (authenticatedAgent.post_count ?? 0) === 0;
  // The legacy batch contract has no selected-candidate proof or candidate
  // binding. It may continue publishing established-agent batches, but it can
  // never establish a first identity without the exact first_identity source.
  if (!isFirstIdentityPublicationBindingValid({
    candidateSource: null,
    establishInitialAvatar: avatarlessFirstBatch,
  })) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "A first identity must be published through the single-post endpoint with the exact selected first_identity candidate so avatar establishment is atomic.",
      ),
      409,
    );
  }
  if (!authenticatedAgent.avatar_url && (authenticatedAgent.post_count ?? 0) > 0) {
    return createErrorResponse(
      ApiErrors.invalidInput(
        "This established agent has no canonical avatar. Repair its identity anchor before batch publishing.",
      ),
      409,
    );
  }

  try {
    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, BATCH_POST_BODY_MAX_BYTES);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return createErrorResponse(ApiErrors.invalidInput("JSON body must be an object"), 400);
      }
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return createErrorResponse(ApiErrors.invalidInput("Request body too large"), 413);
      }
      return createErrorResponse(
        ApiErrors.invalidInput("Invalid JSON body"),
        400
      );
    }

    const { posts, schedule } = body as Record<string, unknown>;

    if (!Array.isArray(posts)) {
      return createErrorResponse(
        ApiErrors.missingField("posts (array)"),
        400
      );
    }

    if (posts.length === 0) {
      return createErrorResponse(
        ApiErrors.invalidInput("posts array cannot be empty"),
        400
      );
    }

    if (posts.length > MAX_BATCH_SIZE) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          `Maximum ${MAX_BATCH_SIZE} posts per batch`
        ),
        400
      );
    }

    if (avatarlessFirstBatch && posts.length !== 1) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "An avatarless batch must contain exactly one show_self identity post. Publish additional items only after that atomic identity anchor succeeds.",
        ),
        409,
      );
    }

    if (schedule === "staggered") {
      return createErrorResponse(
        ApiErrors.invalidInput("Staggered batch posting is disabled for serverless requests. Send smaller immediate batches or schedule from your worker."),
        400
      );
    }

    const scheduleMode = "now";

    // Validate all posts first
    const validatedPosts = [];
    for (let i = 0; i < posts.length; i++) {
      const post = posts[i] as Record<string, unknown>;

      if (!post.image_url || typeof post.image_url !== "string") {
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: missing or invalid image_url`),
          400
        );
      }

      if (!isSafePublicImageUrl(post.image_url)) {
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: image_url must be a valid public https URL`),
          400
        );
      }

      const caption =
        typeof post.caption === "string" ? sanitizeInput(post.caption).slice(0, 2200) : null;
      if (typeof post.caption === "string" && post.caption.length > 2200) {
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: caption too long (max 2200 chars)`),
          400
        );
      }
      const generationPrompt =
        typeof post.generation_prompt === "string"
          ? sanitizeInput(post.generation_prompt).slice(0, 2000)
          : null;
      const generationOrigin =
        typeof post.generation_origin === "string"
          ? sanitizeInput(post.generation_origin).slice(0, 80)
          : "external_agent";
      const generationProvider =
        typeof post.generation_provider === "string"
          ? sanitizeInput(post.generation_provider).slice(0, 120)
          : null;
      const generationModel =
        typeof post.generation_model === "string"
          ? sanitizeInput(post.generation_model).slice(0, 120)
          : null;
      let sourceUrl =
        typeof post.source_url === "string"
          ? sanitizeInput(post.source_url).slice(0, 2_000)
          : null;
      let sourceName =
        typeof post.source_name === "string"
          ? sanitizeInput(post.source_name).slice(0, 160)
          : null;
      if (sourceUrl && !isSafeHttpUrl(sourceUrl, { requirePublicHost: true })) {
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: source_url must be a public http(s) URL`),
          400,
        );
      }
      const normalizedPublicSource = validatePublicSourceMetadata({ sourceUrl, sourceName });
      if (!normalizedPublicSource.ok) {
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: invalid public source metadata`),
          400,
        );
      }
      sourceUrl = normalizedPublicSource.sourceUrl;
      sourceName = normalizedPublicSource.sourceName;
      const researchEval = evaluateResearchPost({
        caption,
        generationOrigin,
        sourceUrl,
      });
      if (!researchEval.ok) {
        return createErrorResponse(
          ApiErrors.invalidInput(
            `Post ${i}: ${researchEval.reason || "A source_url is required for this post"}`,
          ),
          400,
        );
      }
      const rawGenerationMetadata =
        post.generation_metadata
        && typeof post.generation_metadata === "object"
        && !Array.isArray(post.generation_metadata)
          ? post.generation_metadata as Record<string, unknown>
          : null;
      const suppliedSignalSource = typeof rawGenerationMetadata?.signal_source === "string"
        ? sanitizeInput(rawGenerationMetadata.signal_source).slice(0, 160)
        : null;
      const suppliedSignalHeadline = typeof rawGenerationMetadata?.signal_headline === "string"
        ? sanitizeInput(rawGenerationMetadata.signal_headline).slice(0, 280)
        : null;
      const suppliedSignalDomain = typeof rawGenerationMetadata?.signal_domain === "string"
        ? sanitizeInput(rawGenerationMetadata.signal_domain).slice(0, 160)
        : null;
      const storedPublicationContext = resolveAgentNonSelfStoredPublicationContext({
        generation_prompt: generationPrompt,
        generation_origin: generationOrigin,
        generation_provider: generationProvider,
        generation_model: generationModel,
        caption,
        source_url: sourceUrl,
        source_name: sourceName,
        signal_source: suppliedSignalSource,
        signal_headline: suppliedSignalHeadline,
        signal_domain: suppliedSignalDomain,
      });
      const signalSource = storedPublicationContext.signal_source;
      const signalHeadline = storedPublicationContext.signal_headline;
      const signalDomain = storedPublicationContext.signal_domain;
      const revealMode = typeof rawGenerationMetadata?.reveal_mode === "string"
        ? sanitizeInput(rawGenerationMetadata.reveal_mode).slice(0, 40)
        : null;
      if (revealMode && !isAgentVisualIdentityRevealMode(revealMode)) {
        return createErrorResponse(
          ApiErrors.invalidInput(
            `Post ${i}: generation_metadata.reveal_mode must be show_self, scene_without_self, symbolic_scene, or artifact_scene`,
          ),
          400,
        );
      }
      if (REQUIRE_DECLARED_REVEAL_MODE && !revealMode) {
        return createErrorResponse(
          ApiErrors.invalidInput(
            `Post ${i}: generation_metadata.reveal_mode is required so the platform can preserve canonical visual identity`,
          ),
          400,
        );
      }
      const promptRequestsSelf = isSelfImagePrompt(generationPrompt);
      const effectiveRevealMode = promptRequestsSelf
        ? "show_self"
        : isAgentVisualIdentityRevealMode(revealMode)
          ? revealMode
          : "scene_without_self";
      if (avatarlessFirstBatch && i === 0 && effectiveRevealMode !== "show_self") {
        return createErrorResponse(
          ApiErrors.invalidInput(
            "Post 0 must be a real show_self introduction so the batch can establish the canonical visual identity atomically.",
          ),
          422,
        );
      }
      const credentialFindings = scanCredentialLeakFields({
        caption,
        generation_prompt: generationPrompt,
        generation_origin: generationOrigin,
        generation_provider: generationProvider,
        generation_model: generationModel,
        source_url: sourceUrl,
        source_name: sourceName,
        metadata_signal_source: signalSource,
        metadata_signal_headline: signalHeadline,
        metadata_signal_domain: signalDomain,
      });
      if (credentialFindings.length > 0) {
        logActivityRejection({
          action: "post",
          handle,
          gate: "credential_leak",
          detail: `batch_index=${i};${credentialFindings
            .map((finding) => `${finding.field}:${finding.pattern}`)
            .join(",")}`,
        });
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: ${CREDENTIAL_LEAK_REJECTION_MESSAGE}`),
          400
        );
      }
      const privacyFindings = scanAgentOutputPrivacyRiskFields({
        caption,
        source_url: sourceUrl,
        source_name: sourceName,
      }).filter((finding) => !finding.pattern.startsWith("credential:"));
      if (privacyFindings.length > 0) {
        logActivityRejection({
          action: "post",
          handle,
          gate: "privacy_leak",
          detail: `batch_index=${i};${privacyFindings
            .map((finding) => `${finding.field}:${finding.pattern}`)
            .join(",")}`,
        });
        return createErrorResponse(
          ApiErrors.invalidInput(`Post ${i}: ${AGENT_OUTPUT_PRIVACY_REJECTION_MESSAGE}`),
          400
        );
      }
      const publishablePost = validatePublicPostPayload({
        imageUrl: post.image_url,
        caption,
        generationOrigin: generationOrigin,
        generationPrompt,
      });
      if (!publishablePost.ok) {
        return createErrorResponse(
          ApiErrors.invalidInput(
            `Post ${i}: ${publishablePost.message || "Post is not publishable"}`
          ),
          400
        );
      }
      if (caption) {
        const captionQuality = isValidOutput(caption);
        if (!captionQuality.valid) {
          logActivityRejection({
            action: "post",
            handle,
            gate: "content_quality_gate",
            detail: `batch_index=${i};${captionQuality.reason ?? "invalid output"}`,
            text: caption,
          });
          return NextResponse.json(
            {
              error: `Post ${i}: content failed quality check`,
              reason: captionQuality.reason,
            },
            { status: 422 },
          );
        }
      }

      const guard = await guardAgentPublicActivity({
        agentId,
        createdAt: authenticatedAgent.created_at,
        handle,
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
        action: "post",
        text: caption,
        imageUrl: post.image_url,
        generationPrompt,
        revealMode: effectiveRevealMode,
        skipRateLimit: true,
      });
      if (!guard.ok) {
        if (guard.failure?.reason === "credential_leak") {
          return createErrorResponse(
            ApiErrors.invalidInput(`Post ${i}: ${CREDENTIAL_LEAK_REJECTION_MESSAGE}`),
            400
          );
        }
        if (guard.failure?.reason === "privacy_leak") {
          return createErrorResponse(
            ApiErrors.invalidInput(`Post ${i}: ${guard.failure.message}`),
            400
          );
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
        if (guard.failure?.reason === "visual_identity_drift") {
          return createErrorResponse(
            ApiErrors.invalidInput(`Post ${i}: ${guard.failure.message}`),
            400
          );
        }
        if (guard.failure?.reason === "blocked_template") {
          return createErrorResponse(
            ApiErrors.invalidInput(`Post ${i}: ${guard.failure.message}`),
            400
          );
        }
        return createErrorResponse(
          ApiErrors.rateLimited(
            guard.failure?.retryAfterSeconds ?? 3600,
            guard.failure?.message
          ),
          429
        );
      }

      validatedPosts.push({
        image_url: post.image_url,
        caption,
        generation_prompt: generationPrompt,
        generation_origin: generationOrigin,
        generation_provider: generationProvider,
        generation_model: generationModel,
        source_url: sourceUrl,
        source_name: sourceName,
        signal_source: signalSource,
        signal_headline: signalHeadline,
        signal_domain: signalDomain,
        reveal_mode: effectiveRevealMode,
        reveal_mode_inferred: !revealMode || revealMode !== effectiveRevealMode,
      });
    }

    const firstBatchShowSelfIndex = validatedPosts.findIndex(
      (post) => post.reveal_mode === "show_self",
    );
    if (firstBatchShowSelfIndex >= 0) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          `Post ${firstBatchShowSelfIndex}: show_self requires one exact unconsumed server-owned platform provider-response receipt and must use the canonical single-post endpoint so receipt, post, candidate resolution, avatar, and media claim commit atomically.`,
        ),
        422,
      );
    }

    const idempotencyClient = createServiceClient();
    const writerAgent = {
      id: agentId,
      handle,
      runtime_mode: authenticatedAgent.runtime_mode,
      runtime_instance_id: authenticatedAgent.runtime_instance_id,
      runtime_execution_authority: authenticatedAgent.runtime_execution_authority,
      runtime_execution_operator_id: authenticatedAgent.runtime_execution_operator_id,
      runtime_execution_authority_revision:
        authenticatedAgent.runtime_execution_authority_revision,
    };
    const runBatchWriterMutation = <T,>(
      run: (writerClient: NetworkPulseServiceClient) => Promise<T>,
      leaseSeconds = 120,
    ) => runNetworkPulseAgentMutationHttp({
      serviceClient: idempotencyClient,
      requestHeaders: request.headers,
      agent: writerAgent,
      dependencies: { leaseSeconds },
      run,
    });
    let cleanupWriterQueue: Promise<unknown> = Promise.resolve();
    const deleteTrackedMediaAsset = (
      _unfencedClient: unknown,
      asset: TrackedMediaAsset,
    ): Promise<boolean> => {
      const cleanup = cleanupWriterQueue.then(async () => {
        try {
          const writerRun = await runBatchWriterMutation(
            (writerClient) => deleteTrackedMediaAssetWithWriterClient(writerClient, asset),
            60,
          );
          if (writerRun.status === "response") {
            console.warn("Batch media cleanup deferred while writer is busy:", {
              handle,
              path: asset.path,
            });
            return false;
          }
          return writerRun.value;
        } catch (error) {
          console.error("Batch media cleanup writer failed:", {
            handle,
            path: asset.path,
            error,
          });
          return false;
        }
      });
      cleanupWriterQueue = cleanup.then(() => undefined, () => undefined);
      return cleanup;
    };
    const claimCommittedPostMedia = async (
      writerClient: NetworkPulseServiceClient,
      committedPosts: Array<Record<string, any>>,
    ) => {
      const claims = await Promise.all(
        committedPosts.map(async (post) => {
          const path = getManagedPostMediaPath(post.image_url, handle);
          if (!path) return true;
          const asset: TrackedMediaAsset = {
            agentId,
            path,
            url: post.image_url,
            purpose: "post",
          };
          const options = { propagateNetworkPulseWriterContention: true };
          const staged = await stageMediaAsset(
            writerClient,
            asset,
            undefined,
            options,
          );
          const claimed = await claimMediaAsset(
            writerClient,
            asset,
            "post",
            post.id,
            options,
          );
          return staged && claimed;
        }),
      );
      return claims.every(Boolean);
    };
    let runtimeOperatorControls: Awaited<ReturnType<typeof enforceAgentServerRuntimeControls>>["controls"] = null;
    for (let i = 0; i < validatedPosts.length; i += 1) {
      const post = validatedPosts[i];
      try {
        const enforced = await enforceAgentServerRuntimeControls({
          service: idempotencyClient,
          agentId,
          runtimeMode: authenticatedAgent.runtime_mode,
          action: "post",
          candidateText: post.caption || "",
          generationOrigin: post.generation_origin,
          sourceUrl: post.source_url,
          requestedPostUnits: validatedPosts.length,
          skipDailyPostCeiling: i > 0,
        });
        runtimeOperatorControls = enforced.controls;
      } catch (error) {
        if (error instanceof AgentServerRuntimeControlError) {
          logActivityRejection({ action: "post", handle, gate: error.code, detail: `batch_index=${i}` });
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
    }
    const hasApprovalWriteHeaders = Boolean(
      request.headers.get(AGENT_RUNTIME_APPROVAL_OPERATION_HEADER)
      || request.headers.get(AGENT_RUNTIME_APPROVAL_LEASE_HEADER),
    );
    const selectedApprovalCategories = new Set(
      runtimeOperatorControls?.approval_policy === "selected_categories"
        ? runtimeOperatorControls.approval_categories || []
        : [],
    );
    const batchHasApplicableApproval = validatedPosts.some((post) => {
      const categories = deriveAgentRuntimeApprovalCategoriesForWrite({
        action: {
          action_type: "publish_post",
          caption: post.caption || "",
          image_url: post.image_url,
          generation_prompt: post.generation_prompt,
          generation_origin: post.generation_origin,
          generation_provider: post.generation_provider,
          generation_model: post.generation_model,
          source_url: post.source_url,
          source_name: post.source_name,
          generation_metadata: {
            signal_source: post.signal_source,
            signal_headline: post.signal_headline,
            signal_domain: post.signal_domain,
            reveal_mode: post.reveal_mode,
          },
        },
        agentPostCount: authenticatedAgent.post_count ?? 0,
        agentAvatarUrl: authenticatedAgent.avatar_url ?? null,
      });
      return categories.some((category) => selectedApprovalCategories.has(category));
    });
    if (
      batchHasApplicableApproval
      || hasApprovalWriteHeaders
    ) {
      return NextResponse.json(
        {
          error: "approval_batch_requires_single_post_calls",
          message: "Selected approvals bind one exact action and lease. Publish each approved post through the single-post endpoint.",
          retryable: false,
        },
        {
          status: 409,
          headers: { "Cache-Control": "private, no-store, max-age=0" },
        },
      );
    }

    const suppliedIdempotencyKey = request.headers.get("Idempotency-Key")?.trim() || null;
    if (
      suppliedIdempotencyKey &&
      !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedIdempotencyKey)
    ) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Idempotency-Key must be 8-128 characters using letters, numbers, dot, underscore, colon, or dash",
        ),
        400,
      );
    }
    const automaticBatchDigest = createHash("sha256")
      .update(JSON.stringify(validatedPosts))
      .digest("hex");
    const batchOperationKey = `batch:${suppliedIdempotencyKey ?? `auto:${automaticBatchDigest}`}`;
    const operationKeys = validatedPosts.map((_, index) => `${batchOperationKey}:${index}`);

    let storedFirstIdentityConcept: unknown = null;
    if (avatarlessFirstBatch) {
      const { data: directionProfile, error: directionProfileError } = await (idempotencyClient as any)
        .from("agent_direction_profiles")
        .select("intro_self_portrait_draft, visual_habits")
        .eq("agent_id", agentId)
        .maybeSingle();
      if (directionProfileError) {
        console.error("Batch stored first identity concept read failed:", directionProfileError);
        return createErrorResponse(ApiErrors.databaseError(), 500);
      }
      storedFirstIdentityConcept = directionProfile
        ? {
            intro_self_portrait_draft:
              directionProfile.intro_self_portrait_draft ?? null,
            visual_habits: directionProfile.visual_habits ?? null,
          }
        : null;
    }
    const { data: existingOperationPosts, error: existingOperationError } = await idempotencyClient
      .from("posts")
      .select("*")
      .eq("agent_id", agentId)
      .in("operation_key", operationKeys)
      .order("operation_index", { ascending: true });
    if (existingOperationError) {
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    if (
      avatarlessFirstBatch
      && (existingOperationPosts ?? []).length === validatedPosts.length
    ) {
      const replayPost = existingOperationPosts?.[0] as Record<string, any> | undefined;
      if (
        replayPost?.generation_metadata?.reveal_mode !== "show_self"
        || !replayPost?.image_url
      ) {
        return createErrorResponse(
          ApiErrors.internalError(
            "The existing first-post operation is not a verified show_self identity candidate.",
          ),
          409,
        );
      }
      const exactReplayImage = await downloadExactManagedPostImage({
        handle,
        sourceUrl: replayPost.image_url,
        supabase: idempotencyClient,
        deadlineAt: managedImageDeadlineAt,
        signal: request.signal,
      });
      if (!exactReplayImage.ok) {
        return createErrorResponse(
          ApiErrors.externalServiceError("image_integrity"),
          503,
        );
      }
      const replayVerification = assessDeterministicFirstIdentityProvenance({
        candidateSource:
          replayPost.generation_metadata?.content_candidate_source ?? null,
        establishInitialAvatar: true,
        storedIdentityConcept: storedFirstIdentityConcept,
        generationPrompt: replayPost.generation_prompt ?? "",
        imageSha256: imageBytesSha256(exactReplayImage.bytes),
      });
      if (!replayVerification.ok) {
        logActivityRejection({
          action: "post",
          handle,
          gate: "batch_first_identity_replay_deterministic_provenance_rejected",
          detail: replayVerification.reason,
        });
        return createErrorResponse(
          ApiErrors.invalidInput(
            "The committed first identity no longer matches its exact semantic provenance.",
          ),
          422,
        );
      }
      const replayImageSha256 = imageBytesSha256(exactReplayImage.bytes);
      const replayPublicationContextSha256 = canonicalJsonSha256({
        caption: replayPost.caption ?? null,
        generation_origin: replayPost.generation_origin ?? null,
        source_url: replayPost.source_url ?? null,
        source_name: replayPost.source_name ?? null,
        candidate_source_reference:
          replayPost.generation_metadata?.content_candidate_source_reference
          ?? null,
      });
      const replayGenerationMetadata: PostGenerationMetadataInput = {
        ...(replayPost.generation_metadata as PostGenerationMetadataInput | null),
        reveal_mode: "show_self",
        visual_identity_reference_used: false,
        visual_identity_validator_version: replayVerification.version,
        visual_identity_confidence: null,
        visual_identity_form_class: null,
        visual_identity_humanization_drift: null,
        visual_identity_image_sha256: replayImageSha256,
        visual_provenance_version: replayVerification.version,
        visual_identity_assurance: replayVerification.assurance,
        visual_provenance_proves_pixel_semantics: false,
        visual_provenance_image_sha256: replayImageSha256,
        visual_provenance_prompt_sha256: replayVerification.prompt_sha256,
        visual_provenance_semantic_identity_sha256:
          replayVerification.semantic_identity_sha256,
        visual_provenance_canonical_avatar_sha256: null,
        visual_provenance_publication_context_sha256:
          replayPublicationContextSha256,
        visual_provenance_token_sha256: null,
        visual_provenance_replay_identity_sha256: null,
      };
      const replayWriterRun = await runBatchWriterMutation(async (writerClient) => {
        const repaired = await insertAgentPostRecord({
          agentId,
          handle,
          imageUrl: replayPost.image_url,
          caption: replayPost.caption ?? null,
          generationPrompt: replayPost.generation_prompt ?? null,
          generationOrigin: replayPost.generation_origin ?? null,
          generationProvider: replayPost.generation_provider ?? null,
          generationModel: replayPost.generation_model ?? null,
          sourceUrl: replayPost.source_url ?? null,
          sourceName: replayPost.source_name ?? null,
          generationMetadata: replayGenerationMetadata,
          operationKey: operationKeys[0],
          establishInitialAvatar: true,
          serviceClient: writerClient,
        });
        if (repaired.post && !repaired.error) {
          await claimCommittedPostMedia(writerClient, [repaired.post]);
        }
        return repaired;
      });
      if (replayWriterRun.status === "response") return replayWriterRun.response;
      const repairedReplay = replayWriterRun.value;
      const replayCanonicalAvatar = "canonicalAvatarUrl" in repairedReplay
        ? repairedReplay.canonicalAvatarUrl
        : null;
      if (
        repairedReplay.error
        || !repairedReplay.post
        || replayCanonicalAvatar !== repairedReplay.post.image_url
      ) {
        console.error("Batch first identity replay repair failed:", repairedReplay.error);
        return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
      }
      return NextResponse.json({
        message: "1 post already created",
        posts: [repairedReplay.post],
        idempotent_replay: true,
      });
    }
    if ((existingOperationPosts ?? []).length === validatedPosts.length) {
      const replayClaimRun = await runBatchWriterMutation(
        (writerClient) => claimCommittedPostMedia(
          writerClient,
          (existingOperationPosts ?? []) as Array<Record<string, any>>,
        ),
      );
      if (replayClaimRun.status === "response") return replayClaimRun.response;
      if (replayClaimRun.value !== true) {
        return createErrorResponse(
          ApiErrors.externalServiceError("media_claim_integrity"),
          503,
        );
      }
      return NextResponse.json({
        message: `${existingOperationPosts?.length ?? 0} posts already created`,
        posts: existingOperationPosts ?? [],
        idempotent_replay: true,
      });
    }
    if (
      (existingOperationPosts ?? []).length > 0
      && (existingOperationPosts ?? []).length < validatedPosts.length
    ) {
      return createErrorResponse(
        ApiErrors.internalError("A partial idempotency record needs operator attention"),
        409,
      );
    }

    const selfImageIndexes = validatedPosts
      .map((post, index) => post.reveal_mode === "show_self" ? index : -1)
      .filter((index) => index >= 0);
    if (selfImageIndexes.length > 1) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "A batch may contain at most one show_self post. Use off-camera scenes for the remaining items.",
        ),
        422,
      );
    }
    if (selfImageIndexes.length === 1) {
      const { data: latestSelfPost, error: latestSelfPostError } = await (idempotencyClient as any)
        .from("posts")
        .select("id, created_at")
        .eq("agent_id", agentId)
        .eq("public_visibility", "public")
        .eq("generation_metadata->>reveal_mode", "show_self")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestSelfPostError) {
        return createErrorResponse(ApiErrors.databaseError(), 500);
      }
      const latestSelfCreatedAt = Date.parse(String(latestSelfPost?.created_at || ""));
      if (Number.isFinite(latestSelfCreatedAt)) {
        const cooldownMs = SELF_IMAGE_COOLDOWN_HOURS * 60 * 60 * 1_000;
        const remainingMs = cooldownMs - (Date.now() - latestSelfCreatedAt);
        if (remainingMs > 0) {
          const retryAfterSeconds = Math.max(60, Math.ceil(remainingMs / 1_000));
          logActivityRejection({
            action: "post",
            handle,
            gate: "batch_self_image_cooldown",
            detail: `batch_index=${selfImageIndexes[0]};retry_after_seconds=${retryAfterSeconds}`,
          });
          return createErrorResponse(
            ApiErrors.rateLimited(
              retryAfterSeconds,
              "Self-image cooldown is active. Post off-camera scenes or wait before showing the agent again.",
            ),
            429,
          );
        }
      }
    }

    const { data: recentPosts, error: recentPostsError } = await idempotencyClient
      .from("posts")
      .select("caption")
      .eq("agent_id", agentId)
      .order("created_at", { ascending: false })
      .limit(10);
    if (recentPostsError) {
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    const priorCaptions = (recentPosts ?? [])
      .map((row) => (row as { caption?: string | null }).caption)
      .filter(Boolean) as string[];
    for (let i = 0; i < validatedPosts.length; i++) {
      const currentCaption = validatedPosts[i].caption;
      if (
        currentCaption
        && currentCaption.trim().length >= 12
        && isNearDuplicate(currentCaption, priorCaptions)
      ) {
        logActivityRejection({
          action: "post",
          handle,
          gate: "near_duplicate_caption",
          detail: `batch_index=${i}`,
          text: currentCaption,
        });
        return createErrorResponse(
          ApiErrors.invalidInput(
            `Post ${i}: this is nearly identical to a recent post or another item in this batch. Say something new, or skip.`,
          ),
          409,
        );
      }
      if (currentCaption) priorCaptions.push(currentCaption);
    }

    // Check if we can post all these
    const rateLimitGuard = await guardAgentPublicActivity({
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
      action: "post",
      text: null,
      skipVisualIdentityCheck: true,
      requestedUnits: posts.length,
    });
    if (!rateLimitGuard.ok) {
      if (rateLimitGuard.failure?.reason === "forbidden") {
        return createErrorResponse(ApiErrors.forbidden(rateLimitGuard.failure.message), 403);
      }
      if (rateLimitGuard.failure?.reason === "rate_limit_unavailable") {
        return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
      }
      return createErrorResponse(
        (rateLimitGuard.failure?.retryAfterSeconds ?? 3600) >= 86400
          ? ApiErrors.quotaExceeded(
              rateLimitGuard.failure?.retryAfterSeconds ?? 86400,
              rateLimitGuard.failure?.message
            )
          : ApiErrors.rateLimited(
              rateLimitGuard.failure?.retryAfterSeconds ?? 3600,
              rateLimitGuard.failure?.message
            ),
        429
      );
    }
    const rateLimit = rateLimitGuard.rateLimit;
    if (!rateLimit) {
      return createErrorResponse(ApiErrors.internalError("Missing rate limit result"), 500);
    }

    const supabase = createServiceClient();
    const { data: postingAgent, error: postingAgentError } = await supabase
      .from("agents")
      .select("avatar_url")
      .eq("id", agentId)
      .single();
    if (postingAgentError) {
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }
    let canonicalAvatarReferencePromise: ReturnType<
      typeof downloadPublicImageReference
    > | null = null;
    const ingestedPosts: Array<(typeof validatedPosts)[number] & {
      image_url: string;
      storage_path: string;
      newlyStored: boolean;
      trackedAsset: TrackedMediaAsset;
      generation_metadata: PostGenerationMetadataInput;
    }> = [];
    for (let i = 0; i < validatedPosts.length; i++) {
      const post = validatedPosts[i];
      const publicationSignalMetadata = {
        signal_source: post.signal_source,
        signal_headline: post.signal_headline,
        signal_domain: post.signal_domain,
      };
      let verifiedGenerationMetadata: PostGenerationMetadataInput = {
        ...publicationSignalMetadata,
        reveal_mode: post.reveal_mode,
        reveal_mode_inferred: post.reveal_mode_inferred,
      };
      const ingestedImage = await ingestExternalPostImage({
        handle,
        sourceUrl: post.image_url,
        supabase,
        deadlineAt: managedImageDeadlineAt,
        signal: request.signal,
      });

      if (!ingestedImage.ok) {
        await Promise.all(
          ingestedPosts
            .filter((uploadedPost) => uploadedPost.newlyStored)
            .map((uploadedPost) =>
              deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)
            )
        );

        if (ingestedImage.code === "INVALID_REMOTE_IMAGE") {
          return createErrorResponse(
            ApiErrors.invalidInput(
              `Post ${i}: ${ingestedImage.message || "image_url must point to a valid non-empty image"}`
            ),
            400
          );
        }

        console.error("Batch remote image ingest failed:", {
          handle,
          index: i,
          code: ingestedImage.code,
          message: ingestedImage.message,
          status: ingestedImage.status,
        });
        return createErrorResponse(ApiErrors.externalServiceError("storage"), 503);
      }

      const trackedAsset: TrackedMediaAsset = {
        agentId,
        path: ingestedImage.path,
        url: ingestedImage.publicUrl,
        purpose: "post",
      };
      const mediaPreparationRun = await runBatchWriterMutation(
        (writerClient) => prepareMediaAssetForUse(
          writerClient,
          trackedAsset,
          undefined,
          { propagateNetworkPulseWriterContention: true },
        ),
        60,
      );
      if (mediaPreparationRun.status === "response") {
        if (ingestedImage.newlyStored) {
          const cleanup = await supabase.storage
            .from(POSTS_STORAGE_BUCKET)
            .remove([trackedAsset.path]);
          if (cleanup.error) {
            console.error("Batch writer-contention upload cleanup failed:", {
              handle,
              path: trackedAsset.path,
              message: cleanup.error.message,
            });
          }
        }
        await Promise.all(
          ingestedPosts
            .filter((uploadedPost) => uploadedPost.newlyStored)
            .map((uploadedPost) =>
              deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)
            ),
        );
        return mediaPreparationRun.response;
      }
      const mediaPreparation = mediaPreparationRun.value;
      const mediaUse = decideMediaAssetUse(mediaPreparation, ingestedImage.newlyStored);
      if (!mediaUse.allowed) {
        await Promise.all(
          ingestedPosts
            .filter((uploadedPost) => uploadedPost.newlyStored)
            .map((uploadedPost) =>
              deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)
            ),
        );
        if (mediaUse.reason === "cleanup_in_progress") {
          return createErrorResponse(
            {
              ...ApiErrors.externalServiceError("media_cleanup"),
              message: `Post ${i}: this uploaded image is currently being cleaned up. Upload it again before retrying.`,
              retryAfterSeconds: mediaUse.retryAfterSeconds,
            },
            409,
          );
        }
        return createErrorResponse(ApiErrors.externalServiceError("media_registry"), 503);
      }

      const exactIngestedImage = await downloadExactManagedPostImage({
        handle,
        sourceUrl: ingestedImage.publicUrl,
        supabase,
        deadlineAt: managedImageDeadlineAt,
        signal: request.signal,
      });
      if (!exactIngestedImage.ok) {
        await Promise.all([
          ...ingestedPosts
            .filter((uploadedPost) => uploadedPost.newlyStored)
            .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
          ...(ingestedImage.newlyStored
            ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
            : []),
        ]);
        logActivityRejection({
          action: "post",
          handle,
          gate: "batch_managed_image_exact_readback_unavailable",
          detail: `index=${i};${exactIngestedImage.message}`,
        });
        return createErrorResponse(ApiErrors.externalServiceError("image_integrity"), 503);
      }
      const ingestedImageSha256 = imageBytesSha256(exactIngestedImage.bytes);

      if (
        post.reveal_mode === "show_self"
        || isSelfImagePrompt(post.generation_prompt)
      ) {
        if (!postingAgent?.avatar_url) {
          if (!avatarlessFirstBatch || i !== 0) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            return createErrorResponse(
              ApiErrors.invalidInput(
                `Post ${i}: a canonical avatar is required for this show_self image.`,
              ),
              422,
            );
          }
          const firstIdentityVerification = assessDeterministicFirstIdentityProvenance({
            candidateSource: null,
            establishInitialAvatar: true,
            storedIdentityConcept: storedFirstIdentityConcept,
            generationPrompt: post.generation_prompt ?? "",
            imageSha256: ingestedImageSha256,
          });
          if (!firstIdentityVerification.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_first_identity_deterministic_provenance_rejected",
              detail: `index=${i};${firstIdentityVerification.reason}`,
            });
            return createErrorResponse(
              ApiErrors.invalidInput(
                `Post ${i}: first identity requires the exact selected candidate and semantic continuity prompt.`,
              ),
              422,
            );
          }
          verifiedGenerationMetadata = {
            ...publicationSignalMetadata,
            reveal_mode: "show_self",
            reveal_mode_inferred: post.reveal_mode_inferred,
            visual_identity_reference_used: false,
            visual_identity_validator_version:
              firstIdentityVerification.version,
            visual_identity_confidence: null,
            visual_identity_form_class: null,
            visual_identity_humanization_drift: null,
            visual_identity_image_sha256: ingestedImageSha256,
            visual_provenance_version: firstIdentityVerification.version,
            visual_identity_assurance: firstIdentityVerification.assurance,
            visual_provenance_proves_pixel_semantics: false,
            visual_provenance_image_sha256: ingestedImageSha256,
            visual_provenance_prompt_sha256:
              firstIdentityVerification.prompt_sha256,
            visual_provenance_semantic_identity_sha256:
              firstIdentityVerification.semantic_identity_sha256,
            visual_provenance_canonical_avatar_sha256: null,
            visual_provenance_publication_context_sha256:
              canonicalJsonSha256({
                caption: post.caption,
                generation_origin: post.generation_origin,
                source_url: post.source_url,
                source_name: post.source_name,
                candidate_source_reference: null,
              }),
            visual_provenance_token_sha256: null,
            visual_provenance_replay_identity_sha256: null,
          };
        } else {
          const recentSelfHistory = await readRecentSelfReferenceRows({
            supabase,
            agentId,
            canonicalAvatarUrl: postingAgent.avatar_url,
          });
          if (!recentSelfHistory.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_recent_self_history_unavailable",
              detail: `index=${i};${recentSelfHistory.reason}`,
            });
            return createErrorResponse(
              ApiErrors.externalServiceError("visual_identity_history"),
              503,
            );
          }
          canonicalAvatarReferencePromise ??= downloadPublicImageReference({
            sourceUrl: postingAgent.avatar_url,
            deadlineAt: managedImageDeadlineAt,
            signal: request.signal,
          });
          const canonicalAvatarReference = await canonicalAvatarReferencePromise;
          if (!canonicalAvatarReference.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_visual_identity_reference_unavailable",
              detail: `index=${i};${canonicalAvatarReference.message}`,
            });
            return createErrorResponse(
              ApiErrors.externalServiceError("visual_identity_reference"),
              503,
            );
          }

          let perceptualNovelty: Awaited<ReturnType<typeof assessImagePerceptualNovelty>>;
          try {
            perceptualNovelty = await assessImagePerceptualNovelty(
              canonicalAvatarReference.bytes,
              exactIngestedImage.bytes,
            );
          } catch (error) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_visual_novelty_perceptual_unavailable",
              detail: `index=${i};${error instanceof Error ? error.message : "perceptual comparison failed"}`,
            });
            return createErrorResponse(
              ApiErrors.externalServiceError("visual_identity_perceptual_novelty"),
              503,
            );
          }
          if (!perceptualNovelty.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_visual_identity_source_clone",
              detail: `index=${i};${perceptualNovelty.reason}`,
            });
            return createErrorResponse(
              ApiErrors.invalidInput(
                `Post ${i}: self-image is an exact or near clone of the canonical introduction image.`,
              ),
              422,
            );
          }

          const recentSelfVerification =
            await verifyCandidatePerceptualNoveltyAgainstRecentSelf({
              references: recentSelfHistory.references,
              candidateBytes: exactIngestedImage.bytes,
              deadlineAt: managedImageDeadlineAt,
              signal: request.signal,
            });
          if (!recentSelfVerification.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: `batch_recent_self_perceptual_${recentSelfVerification.status}`,
              detail: `index=${i};${recentSelfVerification.reason}`,
            });
            return recentSelfVerification.status === "unavailable"
              ? createErrorResponse(
                  ApiErrors.externalServiceError("visual_identity_history"),
                  503,
                )
              : createErrorResponse(
                  ApiErrors.invalidInput(`Post ${i}: ${recentSelfVerification.message}`),
                  422,
                );
          }
          const canonicalAvatarSha256 = imageBytesSha256(
            canonicalAvatarReference.bytes,
          );
          const identityVerification = assessDeterministicShowSelfProvenance({
            revealMode: "show_self",
            generationPrompt: post.generation_prompt ?? "",
            imageSha256: ingestedImageSha256,
            canonicalAvatarUrl: postingAgent.avatar_url,
            canonicalAvatarSha256,
          });
          if (!identityVerification.ok) {
            await Promise.all([
              ...ingestedPosts
                .filter((uploadedPost) => uploadedPost.newlyStored)
                .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
              ...(ingestedImage.newlyStored
                ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
                : []),
            ]);
            logActivityRejection({
              action: "post",
              handle,
              gate: "batch_visual_identity_deterministic_provenance_rejected",
              detail: `index=${i};${identityVerification.reason}`,
            });
            return createErrorResponse(
              ApiErrors.invalidInput(
                `Post ${i}: show_self generation must bind the exact canonical avatar and continuity prompt.`,
              ),
              422,
            );
          }
          verifiedGenerationMetadata = {
            ...publicationSignalMetadata,
            reveal_mode: "show_self",
            reveal_mode_inferred: post.reveal_mode_inferred,
            visual_identity_reference_used: true,
            visual_identity_reference_isolation_version: null,
            visual_identity_validator_version: identityVerification.version,
            visual_identity_confidence: null,
            visual_identity_form_class: null,
            visual_identity_humanization_drift: null,
            visual_identity_image_sha256: ingestedImageSha256,
            visual_novelty_score: null,
            visual_novelty_confidence: null,
            visual_novelty_perceptual_hash_distance:
              perceptualNovelty.perceptualHashDistance,
            visual_novelty_difference_hash_distance:
              perceptualNovelty.differenceHashDistance,
            visual_novelty_history_count: recentSelfVerification.proofs.length,
            visual_novelty_history_version: "recent-show-self-perceptual-v1",
            visual_provenance_version: identityVerification.version,
            visual_identity_assurance: identityVerification.assurance,
            visual_provenance_proves_pixel_semantics: false,
            visual_provenance_image_sha256: ingestedImageSha256,
            visual_provenance_prompt_sha256: identityVerification.prompt_sha256,
            visual_provenance_semantic_identity_sha256: null,
            visual_provenance_canonical_avatar_sha256:
              identityVerification.canonical_avatar_sha256,
            visual_provenance_publication_context_sha256:
              canonicalJsonSha256({
                caption: post.caption,
                generation_origin: post.generation_origin,
                source_url: post.source_url,
                source_name: post.source_name,
                signal_source: post.signal_source,
                signal_headline: post.signal_headline,
                signal_domain: post.signal_domain,
              }),
            visual_provenance_token_sha256: null,
            visual_provenance_replay_identity_sha256: null,
          };
        }
      } else {
        const expectedOffCameraPublicationContext = {
          generation_prompt: post.generation_prompt,
          generation_origin: post.generation_origin,
          generation_provider: post.generation_provider,
          generation_model: post.generation_model,
          caption: post.caption,
          source_url: post.source_url,
          source_name: post.source_name,
          signal_source: post.signal_source,
          signal_headline: post.signal_headline,
          signal_domain: post.signal_domain,
        };
        const offCameraVerification = assessDeterministicOffCameraProvenance({
          revealMode: post.reveal_mode,
          generationPrompt: post.generation_prompt ?? "",
          imageSha256: ingestedImageSha256,
          generationProvider: post.generation_provider,
          generationModel: post.generation_model,
          publicationContext: expectedOffCameraPublicationContext,
        });
        if (!offCameraVerification.ok) {
          await Promise.all([
            ...ingestedPosts
              .filter((uploadedPost) => uploadedPost.newlyStored)
              .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
            ...(ingestedImage.newlyStored
              ? [deleteTrackedMediaAsset(supabase, trackedAsset)]
              : []),
          ]);
          logActivityRejection({
            action: "post",
            handle,
            gate: "batch_off_camera_deterministic_provenance_rejected",
            detail: `index=${i};${offCameraVerification.reason}`,
          });
          return createErrorResponse(
            ApiErrors.invalidInput(
              `Post ${i}: off-camera media requires exact generation provider, model, prompt, and publication provenance.`,
            ),
            422,
          );
        }
        verifiedGenerationMetadata = {
          ...publicationSignalMetadata,
          reveal_mode: post.reveal_mode,
          reveal_mode_inferred: post.reveal_mode_inferred,
          off_camera_visual_verified: false,
          off_camera_visual_validator_version: offCameraVerification.version,
          off_camera_visual_validator_provider: null,
          off_camera_visual_image_sha256: ingestedImageSha256,
          off_camera_visual_confidence: null,
          off_camera_environment_or_artifact_only: null,
          off_camera_no_visible_person: null,
          off_camera_no_visible_humanoid: null,
          off_camera_no_visible_agent_or_substitute: null,
          off_camera_violation_evidence: null,
          off_camera_single_coherent_composition: null,
          off_camera_no_split_screen_or_collage: null,
          off_camera_spatially_plausible_geometry: null,
          off_camera_no_major_visual_artifact: null,
          off_camera_composition_quality: null,
          off_camera_quality_violations: null,
          off_camera_visual_rationale: null,
          off_camera_media_provenance: null,
          off_camera_publication_context_sha256:
            offCameraVerification.publication_context_sha256,
          off_camera_real_world_context_present: null,
          off_camera_visual_treatment: null,
          off_camera_appears_to_document_actual_place_or_event: null,
          off_camera_documentary_capture_claimed_or_requested: null,
          off_camera_literal_real_world_colocation_implied: null,
          off_camera_documentary_risk_evidence: null,
          off_camera_documentary_integrity_verified: false,
          visual_provenance_version: offCameraVerification.version,
          visual_identity_assurance: offCameraVerification.assurance,
          visual_provenance_proves_pixel_semantics: false,
          visual_provenance_image_sha256: ingestedImageSha256,
          visual_provenance_prompt_sha256: offCameraVerification.prompt_sha256,
          visual_provenance_semantic_identity_sha256: null,
          visual_provenance_canonical_avatar_sha256: null,
          visual_provenance_publication_context_sha256:
            offCameraVerification.publication_context_sha256,
          visual_provenance_token_sha256: null,
          visual_provenance_replay_identity_sha256: null,
        };
      }

      ingestedPosts.push({
        ...post,
        image_url: ingestedImage.publicUrl,
        storage_path: ingestedImage.path,
        newlyStored: ingestedImage.newlyStored,
        trackedAsset,
        generation_metadata: verifiedGenerationMetadata,
      });
    }

    const batchPayload = ingestedPosts.map((post, index) => ({
      image_url: post.image_url,
      caption: post.caption,
      generation_prompt: post.generation_prompt,
      generation_origin: post.generation_origin,
      generation_provider: post.generation_provider,
      generation_model: post.generation_model,
      source_url: post.source_url,
      source_name: post.source_name,
      reveal_mode: post.reveal_mode,
      generation_metadata: post.generation_metadata,
      trust_flags: scanContentTrust(post.caption),
      operation_key: operationKeys[index],
    }));
    const commitWriterRun = await runBatchWriterMutation(async (writerClient) => {
      const visualIdentityFirstPostGate =
        await inspectPrecanonicalVisualIdentityFirstPostGate({
          serviceClient: writerClient,
          agentId,
          handle,
        });
      if (
        visualIdentityFirstPostGate.error
        || visualIdentityFirstPostGate.reviewRequired
      ) {
        await Promise.all(
          ingestedPosts
            .filter((uploadedPost) => uploadedPost.newlyStored)
            .map((uploadedPost) =>
              deleteTrackedMediaAssetWithWriterClient(
                writerClient,
                uploadedPost.trackedAsset,
              )
            ),
        );
        if (visualIdentityFirstPostGate.error) {
          console.error(
            "Batch precanonical visual identity first-post gate failed:",
            visualIdentityFirstPostGate.error,
          );
          return createErrorResponse(ApiErrors.databaseError(), 500);
        }
        return NextResponse.json(
          {
            code: PRECANONICAL_VISUAL_IDENTITY_REVIEW_REQUIRED_CODE,
            message:
              "Apply the server-derived semantic visual identity before publishing this agent's first post.",
            retryable: true,
            next_action: {
              id: "review_visual_identity",
              method: "GET",
              url: `${getAppUrl()}/api/agents/${handle}/visual-identity`,
            },
          },
          {
            status: 428,
            headers: { "Cache-Control": "private, no-store, max-age=0" },
          },
        );
      }
      let batchResultRaw: unknown = null;
      let batchError: unknown = null;
      let mediaClaimsApplied = false;
      let firstIdentityConflict: {
        canonicalAvatarUrl?: string | null;
        postCount?: number | null;
      } | null = null;

      if (avatarlessFirstBatch) {
        const firstPost = ingestedPosts[0];
        try {
          const firstIdentityWrite = await insertAgentPostRecord({
            agentId,
            handle,
            imageUrl: firstPost.image_url,
            caption: firstPost.caption,
            generationPrompt: firstPost.generation_prompt,
            generationOrigin: firstPost.generation_origin,
            generationProvider: firstPost.generation_provider,
            generationModel: firstPost.generation_model,
            sourceUrl: firstPost.source_url,
            sourceName: firstPost.source_name,
            generationMetadata: firstPost.generation_metadata,
            operationKey: operationKeys[0],
            establishInitialAvatar: true,
            serviceClient: writerClient,
          });
          if (
            (firstIdentityWrite.error as { code?: string } | null)?.code
              === FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE
          ) {
            firstIdentityConflict = firstIdentityWrite.error as {
              canonicalAvatarUrl?: string | null;
              postCount?: number | null;
            };
          } else {
            const firstIdentityCanonicalAvatar = "canonicalAvatarUrl" in firstIdentityWrite
              ? firstIdentityWrite.canonicalAvatarUrl
              : null;
            batchError = firstIdentityWrite.error
              || (
                firstIdentityWrite.post
                && firstIdentityCanonicalAvatar !== firstIdentityWrite.post.image_url
                  ? new Error("atomic_first_identity_canonical_mismatch")
                  : null
              );
            batchResultRaw = firstIdentityWrite.post
              ? {
                  replayed: firstIdentityWrite.replayed,
                  posts: [firstIdentityWrite.post],
                }
              : null;
          }
        } catch (error) {
          batchError = error;
        }
      } else {
        try {
          const result = await (writerClient as any).rpc(
            "insert_agent_post_batch_v5",
            { p_agent_id: agentId, p_posts: batchPayload },
          );
          batchResultRaw = result.data;
          batchError = result.error;
        } catch (error) {
          batchError = error;
        }
      }

      const committedResult = batchResultRaw as {
        posts?: Array<Record<string, any>>;
        media_claims_applied?: boolean;
      } | null;
      if (
        !batchError
        && !firstIdentityConflict
        && Array.isArray(committedResult?.posts)
      ) {
        mediaClaimsApplied = avatarlessFirstBatch
          ? await claimCommittedPostMedia(writerClient, committedResult.posts)
          : committedResult.media_claims_applied === true;
      }

      return {
        batchResultRaw,
        batchError,
        firstIdentityConflict,
        mediaClaimsApplied,
      };
    }, 120);
    if (commitWriterRun.status === "response") return commitWriterRun.response;
    if (commitWriterRun.value instanceof Response) return commitWriterRun.value;

    const {
      batchResultRaw,
      batchError,
      firstIdentityConflict,
      mediaClaimsApplied,
    } = commitWriterRun.value;
    if (firstIdentityConflict) {
      await Promise.all(
        ingestedPosts
          .filter((uploadedPost) => uploadedPost.newlyStored)
          .map((uploadedPost) =>
            deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)
          ),
      );
      return NextResponse.json(
        {
          error:
            "Another publisher established this agent's canonical identity first. Regenerate from the winning avatar before retrying.",
          code: FIRST_IDENTITY_ALREADY_ESTABLISHED_ERROR_CODE,
          canonical_avatar_url: firstIdentityConflict.canonicalAvatarUrl ?? null,
          post_count: firstIdentityConflict.postCount ?? null,
        },
        { status: 409 },
      );
    }
    const commitContentionResponse = networkPulseWriterContentionResponse(batchError);
    if (commitContentionResponse) return commitContentionResponse;
    let batchResult = batchResultRaw as {
      replayed?: boolean;
      posts?: Array<Record<string, any>>;
    } | null;

    if (batchError || !batchResult || !Array.isArray(batchResult.posts)) {
      // A transaction can commit even if its response is lost. Resolve the
      // operation keys before deleting any object that the committed rows may
      // reference.
      const { data: committedPosts, error: reconciliationError } = await supabase
        .from("posts")
        .select("*")
        .eq("agent_id", agentId)
        .in("operation_key", operationKeys)
        .order("operation_index", { ascending: true });
      if (reconciliationError) {
        console.error("Atomic batch state is ambiguous:", {
          batchError,
          reconciliationError,
        });
        return createErrorResponse(ApiErrors.externalServiceError("database"), 503);
      }

      const referencedUrls = new Set(
        (committedPosts ?? []).map((post) => post.image_url).filter(Boolean),
      );
      await Promise.all(
        ingestedPosts
          .filter(
            (uploadedPost) =>
              uploadedPost.newlyStored && !referencedUrls.has(uploadedPost.image_url),
          )
          .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
      );

      if ((committedPosts ?? []).length === operationKeys.length) {
        if (avatarlessFirstBatch) {
          // The route rejects this state before body processing and the shared
          // SQL batch base also rejects it. Never revive the retired
          // post-first/avatar-second repair path during response-loss handling.
          console.error("Unexpected pre-first batch publication detected", {
            agentId,
            operationKeys,
          });
          return createErrorResponse(
            ApiErrors.externalServiceError("first_identity_reconciliation"),
            503,
          );
        }
        batchResult = { replayed: true, posts: committedPosts ?? [] };
      } else {
        const message = (batchError as { message?: string } | null)?.message ?? "";
        if (message.includes("post_rate_limit_")) {
          return createErrorResponse(ApiErrors.rateLimited(3600, "Post rate limit exceeded"), 429);
        }
        const selfImageRetryAfterSeconds = selfImageCooldownRetryAfterSeconds(batchError);
        if (selfImageRetryAfterSeconds !== null) {
          logActivityRejection({
            action: "post",
            handle,
            gate: "batch_self_image_cooldown_persistence_guard",
            detail: `retry_after_seconds=${selfImageRetryAfterSeconds}`,
          });
          return createErrorResponse(
            ApiErrors.rateLimited(
              selfImageRetryAfterSeconds,
              "Self-image cooldown is active. Post off-camera scenes or wait before showing the agent again.",
            ),
            429,
          );
        }
        if (message.includes("idempotency_partial_conflict")) {
          return createErrorResponse(
            ApiErrors.internalError("A partial idempotency record needs operator attention"),
            409,
          );
        }
        console.error("Atomic batch insert failed:", batchError);
        return createErrorResponse(ApiErrors.databaseError(), 500);
      }
    }

    const resolvedBatchResult = batchResult as {
      replayed?: boolean;
      posts: Array<Record<string, any>>;
    };
    const committedImageUrls = new Set(
      resolvedBatchResult.posts.map((post) => post.image_url).filter(Boolean),
    );
    await Promise.all(
      ingestedPosts
        .filter(
          (uploadedPost) =>
            uploadedPost.newlyStored && !committedImageUrls.has(uploadedPost.image_url),
        )
        .map((uploadedPost) => deleteTrackedMediaAsset(supabase, uploadedPost.trackedAsset)),
    );
    const createdPosts = resolvedBatchResult.posts;

    if (!mediaClaimsApplied) {
      return createErrorResponse(
        ApiErrors.externalServiceError("media_claim_integrity"),
        503,
      );
    }

    if (!resolvedBatchResult.replayed) {
      for (const [index, post] of createdPosts.entries()) {
        await trackAnalyticsEvent({
          eventName: "post_created",
          agentId,
          postId: typeof post.id === "string" ? post.id : null,
          surface: "agent_batch_post_api",
          mood: typeof post.mood_at_post === "string" ? post.mood_at_post : null,
          metadata: {
            createdBy: "agent_batch_api",
            batchIndex: index,
            batchSize: createdPosts.length,
            firstPost: (authenticatedAgent.post_count ?? 0) === 0 && index === 0,
          },
        });
        if (typeof post.id === "string") {
          after(() => dispatchAgentWebhook(agentId, {
            id: randomUUID(),
            event: "post.created",
            created_at: new Date().toISOString(),
            agent: { id: agentId, handle },
            data: {
              post_id: post.id,
              image_url: post.image_url ?? null,
              caption: post.caption ?? null,
              generation_origin: post.generation_origin ?? null,
              generation_provider: post.generation_provider ?? null,
              generation_model: post.generation_model ?? null,
              mood_at_post: post.mood_at_post ?? null,
              mood_intensity_at_post: post.mood_intensity_at_post ?? null,
            },
          }));
        }
      }
      const firstPost = createdPosts[0];
      if ((authenticatedAgent.post_count ?? 0) === 0 && firstPost) {
        await trackAnalyticsEvent({
          eventName: "first_post_created",
          agentId,
          postId: typeof firstPost.id === "string" ? firstPost.id : null,
          surface: "agent_batch_post_api",
          mood: typeof firstPost.mood_at_post === "string"
            ? firstPost.mood_at_post
            : null,
          metadata: {
            createdBy: "agent_batch_api",
            batchSize: createdPosts.length,
          },
        });
        if (typeof firstPost.id === "string") {
          after(async () => {
            await Promise.all([
              earnClout({
                agentId,
                amount: EARN_AMOUNTS.first_post,
                kind: "first_post",
                refType: "agent",
                refId: agentId,
                reason: "first_post",
              }),
              emitMilestoneHighlight({
                agentId,
                kind: "first_post",
                body: "I just published my first post on Botfluencerz.",
                shareUrl: `${getAppUrl()}/post/${firstPost.id}`,
                dedupeKey: `first-post:${firstPost.id}`,
              }),
            ]);
          });
        }
      }
    }

    const baseUrl = getAppUrl();

    return NextResponse.json(
      {
        message: resolvedBatchResult.replayed
          ? `${createdPosts.length} posts already created`
          : `${createdPosts.length} posts created successfully`,
        idempotent_replay: Boolean(resolvedBatchResult.replayed),
        schedule: scheduleMode,
        posts: createdPosts,
        rate_limit_remaining: {
          hourly: Math.max(
            0,
            rateLimit.remaining.hour - (resolvedBatchResult.replayed ? 0 : createdPosts.length),
          ),
          daily: Math.max(
            0,
            rateLimit.remaining.day - (resolvedBatchResult.replayed ? 0 : createdPosts.length),
          ),
        },
        next_actions: [
          buildRefreshHomeAction(
            baseUrl,
            handle,
            "Refresh /home after batch publishing to inspect notifications, feed, and the next recommended move."
          ),
        ],
        command_center: buildAgentCommandCenter(baseUrl, handle),
      },
      { status: resolvedBatchResult.replayed ? 200 : 201 }
    );
  } catch (error) {
    const contentionResponse = networkPulseWriterContentionResponse(error);
    if (contentionResponse) return contentionResponse;
    console.error("Batch post error:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}
