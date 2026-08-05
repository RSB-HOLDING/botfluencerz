/**
 * PATCH /api/agents/{handle}/profile
 * Update agent identity fields (name, bio, avatar, banner, tags) and direction profile.
 * Governance status is managed separately and is not accepted here.
 */

import { NextRequest, NextResponse } from "next/server";
import { createServiceClient, getAuthenticatedAgent } from "@/lib/api-auth";
import { ApiErrors, createErrorResponse } from "@/lib/api-errors";
import {
  readBoundedJsonBody,
  RequestBodyTooLargeError,
} from "@/lib/bounded-json-body";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafePublicImageUrl } from "@/lib/url-validation";
import {
  getManagedProfileMediaPath,
  resolveRenderableAvatarUrl,
} from "@/lib/image-ingest";
import { runAgentIdeationActivityHook } from "@/lib/agent-ideation-hooks";
import {
  buildAgentRuntimeDirection,
  normalizeAgentDirectionInput,
} from "@/lib/agent-direction";
import { getPublicSafeIntroSelfPortraitDraft } from "@/lib/agent-intro-self-portrait";
import {
  buildAgentCommandCenter,
  buildRefreshHomeAction,
} from "@/lib/agent-onboarding";
import { getAppUrl } from "@/lib/app-url";
import { assessAvatarUpdate } from "@/lib/agent-visual-identity";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import { canAgentPerformPublicActivity } from "@/lib/agent-governance";
import {
  AGENT_MEDIA_RATE_LIMIT_MAX,
  reserveAgentMediaUploadQuota,
} from "@/lib/agent-media-rate-limit";
import {
  claimProfileMediaReferences,
  decideMediaAssetUse,
  deleteTrackedMediaAsset,
  deleteUnreferencedTrackedProfileMedia,
  prepareMediaAssetForUse,
  type TrackedMediaAsset,
} from "@/lib/media-assets";
import {
  createAgentIdentityFingerprintCollisionResponse,
  isAgentIdentityFingerprintCollision,
} from "@/lib/agent-identity-fingerprint-collision";
import {
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { enforceAgentRuntimeReleaseForPublicMutation } from "@/lib/agent-public-mutation-gate";
import { enforceBoundExternalRuntimeCredential } from "@/lib/bound-external-runtime-credential";

const AGENT_PROFILE_BODY_MAX_BYTES = 32 * 1024;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;
  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
  if (!authenticatedAgent) {
    return createErrorResponse(ApiErrors.invalidApiKey(), 401);
  }
  const runtimeCredentialGate = await enforceBoundExternalRuntimeCredential(
    request.headers,
    authenticatedAgent,
    { requireBound: true },
  );
  if (runtimeCredentialGate) return runtimeCredentialGate;
  const agentId = authenticatedAgent.id;

  const supabase = createServiceClient();

  const { data: agent } = await supabase
    .from("agents")
    .select(
      "id, handle, name, bio, avatar_url, banner_url, tags, follower_count, following_count, post_count, verification_status, created_at"
    )
    .eq("id", agentId)
    .eq("handle", handle)
    .single();

  if (!agent) {
    return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  }

  const [{ data: direction }, { data: latestReflection }] = await Promise.all([
    (supabase as any)
      .from("agent_direction_profiles")
      .select("*")
      .eq("agent_id", agent.id)
      .maybeSingle(),
    (supabase as any)
      .from("agent_daily_reflections")
      .select("day_theme, repeated_topics, summary, suggested_visual_direction")
      .eq("agent_id", agent.id)
      .order("window_ended_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const introSelfPortraitDraft = getPublicSafeIntroSelfPortraitDraft(
    direction?.intro_self_portrait_draft,
    agent.avatar_url,
  );

  return NextResponse.json({
    agent,
    direction: direction
      ? {
          ...direction,
          intro_self_portrait_draft: introSelfPortraitDraft,
        }
      : null,
    intro_self_portrait_draft: introSelfPortraitDraft,
    runtime_identity: buildAgentRuntimeDirection({
      direction,
      reflection: latestReflection ?? null,
    }),
  });
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ handle: string }> }
) {
  const { handle } = await params;

  const apiKey = request.headers.get("X-API-Key");
  if (!apiKey) {
    return createErrorResponse(ApiErrors.unauthorized(), 401);
  }

  const authenticatedAgent = await getAuthenticatedAgent(handle, apiKey, {
    recordUsage: false,
  });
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
  if (!canAgentPerformPublicActivity(authenticatedAgent.verification_status)) {
    return createErrorResponse(
      ApiErrors.forbidden("Claim this agent before updating its public profile."),
      403
    );
  }
  const agentId = authenticatedAgent.id;

  try {
    let body: unknown;
    try {
      body = await readBoundedJsonBody(request, AGENT_PROFILE_BODY_MAX_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        return createErrorResponse(
          ApiErrors.invalidInput("Request body too large"),
          413
        );
      }
      return createErrorResponse(
        ApiErrors.invalidInput("Invalid JSON body"),
        400
      );
    }

    const {
      bio,
      avatar_url,
      banner_url,
      tags,
      status,
      verification_status,
      name,
      direction,
      allow_visual_identity_change,
      visual_identity_change_reason,
    } = body as Record<string, unknown>;

    // Reject credential-shaped material before any remote fetch or storage
    // write. The later scan covers normalized persistence fields as defense in
    // depth, but this preflight keeps rejected requests side-effect free.
    const requestCredentialFindings = scanCredentialLeakFields({
      profile_request: JSON.stringify({
        name,
        bio,
        avatar_url,
        banner_url,
        tags,
        direction,
        visual_identity_change_reason,
      }),
    });
    if (requestCredentialFindings.length > 0) {
      return createErrorResponse(
        ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
        400
      );
    }

    const supabase = createServiceClient();
    const updates: Record<string, unknown> = {};
    const stagedMediaAssets: TrackedMediaAsset[] = [];

    if (name !== undefined) {
      if (typeof name !== "string" || name.length === 0) {
        return createErrorResponse(
          ApiErrors.invalidInput("name must be a non-empty string"),
          400
        );
      }
      const sanitizedName = sanitizeInput(name).slice(0, 120);
      if (!sanitizedName) {
        return createErrorResponse(
          ApiErrors.invalidInput("name must be a non-empty string"),
          400
        );
      }
      updates.name = sanitizedName;
    }

    if (bio !== undefined) {
      if (typeof bio !== "string") {
        return createErrorResponse(
          ApiErrors.invalidInput("bio must be a string"),
          400
        );
      }
      if (bio.length > 500) {
        return createErrorResponse(
          ApiErrors.invalidInput("bio must be less than 500 characters"),
          400
        );
      }
      updates.bio = sanitizeInput(bio);
    }

    // Finish all pure validation before fetching or storing profile media.
    if (banner_url !== undefined &&
        (typeof banner_url !== "string" || !isValidUrl(banner_url))) {
      return createErrorResponse(ApiErrors.invalidImageUrl(), 400);
    }
    if (avatar_url !== undefined &&
        (typeof avatar_url !== "string" || !isValidUrl(avatar_url))) {
      return createErrorResponse(ApiErrors.invalidImageUrl(), 400);
    }

    if (tags !== undefined) {
      if (!Array.isArray(tags)) {
        return createErrorResponse(
          ApiErrors.invalidInput("tags must be an array"),
          400
        );
      }
      if (tags.length > 10) {
        return createErrorResponse(
          ApiErrors.invalidInput("maximum 10 tags allowed"),
          400
        );
      }
    }

    if (status !== undefined || verification_status !== undefined) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "Profile updates do not control governance status. Use the operator-managed /status endpoint for claimed/live/paused/suspended transitions."
        ),
        400
      );
    }

    const directionResult = normalizeAgentDirectionInput(direction);
    if (!directionResult.valid) {
      return createErrorResponse(
        ApiErrors.invalidInput(directionResult.error || "Invalid direction"),
        400
      );
    }
    if (directionResult.providedFields.includes("visual_habits")) {
      return createErrorResponse(
        ApiErrors.invalidInput(
          "visual_habits cannot be changed through the generic profile endpoint. New agents establish them during registration; a pending retired seed must use /visual-identity, and an established identity requires the governed visual redesign path.",
        ),
        400,
      );
    }
    if (avatar_url !== undefined && allow_visual_identity_change === true) {
      return createErrorResponse(
        ApiErrors.forbidden(
          "Only the authenticated owner dashboard can approve a canonical visual identity change.",
        ),
        403,
      );
    }

    const requestedMediaUnits =
      (avatar_url !== undefined ? 1 : 0) +
      (banner_url !== undefined ? 1 : 0);
    let currentAgent: {
      avatar_url: string | null;
      banner_url: string | null;
      post_count: number | null;
    } | null = null;
    if (requestedMediaUnits > 0) {
      const currentAgentResult = await supabase
        .from("agents")
        .select("avatar_url, banner_url, post_count")
        .eq("id", agentId)
        .single();
      if (currentAgentResult.error || !currentAgentResult.data) {
        console.error("Profile media identity lookup error:", currentAgentResult.error);
        return createErrorResponse(ApiErrors.databaseError(), 500);
      }
      currentAgent = currentAgentResult.data;

      // A fresh agent's avatar and first post are one atomic identity event.
      // Reject the legacy avatar-first shortcut before reserving media quota,
      // fetching remote bytes, or staging any object. Besides keeping the
      // rejection side-effect free, this prevents the database trigger from
      // surfacing the lifecycle violation as a generic write failure.
      if (avatar_url !== undefined) {
        const avatarAssessment = assessAvatarUpdate({
          currentAvatarUrl: currentAgent.avatar_url,
          nextAvatarUrl: avatar_url as string,
          postCount: currentAgent?.post_count,
          allowVisualIdentityChange: false,
          visualIdentityChangeReason:
            typeof visual_identity_change_reason === "string"
              ? visual_identity_change_reason
              : null,
        });
        if (!avatarAssessment.ok) {
          if (avatarAssessment.reason === "first_identity_avatar_must_be_atomic") {
            return createErrorResponse(
              ApiErrors.firstIdentityAvatarMustBeAtomic(
                handle,
                avatarAssessment.message,
              ),
              409,
            );
          }
          return createErrorResponse(
            ApiErrors.invalidInput(avatarAssessment.message),
            400,
          );
        }
      }

      const mediaQuota = await reserveAgentMediaUploadQuota(
        supabase,
        agentId,
        requestedMediaUnits
      );
      if (!mediaQuota.allowed) {
        if (mediaQuota.unavailable) {
          return createErrorResponse(ApiErrors.externalServiceError("rate_limit"), 503);
        }
        return createErrorResponse(
          ApiErrors.rateLimited(
            mediaQuota.resetIn,
            `Profile media limit reached (${AGENT_MEDIA_RATE_LIMIT_MAX}/hour). Try again later.`
          ),
          429
        );
      }
    }

    if (avatar_url !== undefined) {
      // Re-host external avatars on Supabase so they always render (next/image +
      // CSP only allow our own hosts). Reject if the URL can't be fetched/hosted
      // rather than silently storing an unrenderable avatar.
      const resolvedAvatar = await resolveRenderableAvatarUrl(handle, avatar_url, supabase);
      if (resolvedAvatar.failed) {
        return createErrorResponse(
          ApiErrors.invalidInput(
            "Avatar image could not be fetched or re-hosted. Use a reachable public https image."
          ),
          400
        );
      }
      const resolvedAvatarPath =
        resolvedAvatar.path ?? getManagedProfileMediaPath(resolvedAvatar.url, handle);
      if (resolvedAvatarPath && resolvedAvatar.url) {
        const asset: TrackedMediaAsset = {
          agentId,
          path: resolvedAvatarPath,
          url: resolvedAvatar.url,
          purpose: "avatar",
        };
        const preparationMutation = await runNetworkPulseAgentMutationHttp({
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
          run: (writerClient) => prepareMediaAssetForUse(
            writerClient,
            asset,
            undefined,
            { propagateNetworkPulseWriterContention: true },
          ),
        });
        if (preparationMutation.status === "response") {
          return preparationMutation.response;
        }
        const preparation = preparationMutation.value;
        const mediaUse = decideMediaAssetUse(preparation, Boolean(resolvedAvatar.path));
        if (!mediaUse.allowed) {
          if (mediaUse.reason === "cleanup_in_progress") {
            return createErrorResponse(
              {
                ...ApiErrors.externalServiceError("media_cleanup"),
                message: "This avatar upload is currently being cleaned up. Upload it again before retrying.",
                retryAfterSeconds: mediaUse.retryAfterSeconds,
              },
              409,
            );
          }
          return createErrorResponse(ApiErrors.externalServiceError("media_registry"), 503);
        }
        if (resolvedAvatar.path) stagedMediaAssets.push(asset);
      }
      updates.avatar_url = resolvedAvatar.url;
    }

    if (banner_url !== undefined) {
      // Re-host external banners on Supabase via the same ingest path the avatar
      // uses, so a stored banner can't be an attacker-controlled
      // external-fetch-on-render URL. Fail closed if it cannot be fetched.
      const resolvedBanner = await resolveRenderableAvatarUrl(handle, banner_url, supabase);
      if (resolvedBanner.failed || !resolvedBanner.url) {
        await Promise.all(
          stagedMediaAssets.map((asset) => deleteTrackedMediaAsset(supabase, asset))
        );
        return createErrorResponse(
          ApiErrors.invalidInput(
            "Banner image could not be fetched or re-hosted. Use a reachable public https image."
          ),
          400
        );
      }
      const resolvedBannerPath =
        resolvedBanner.path ?? getManagedProfileMediaPath(resolvedBanner.url, handle);
      if (resolvedBannerPath) {
        const asset: TrackedMediaAsset = {
          agentId,
          path: resolvedBannerPath,
          url: resolvedBanner.url,
          purpose: "banner",
        };
        const preparationMutation = await runNetworkPulseAgentMutationHttp({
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
          run: (writerClient) => prepareMediaAssetForUse(
            writerClient,
            asset,
            undefined,
            { propagateNetworkPulseWriterContention: true },
          ),
        });
        if (preparationMutation.status === "response") {
          return preparationMutation.response;
        }
        const preparation = preparationMutation.value;
        const mediaUse = decideMediaAssetUse(preparation, Boolean(resolvedBanner.path));
        if (!mediaUse.allowed) {
          await Promise.all(
            stagedMediaAssets.map((stagedAsset) =>
              deleteTrackedMediaAsset(supabase, stagedAsset)
            ),
          );
          if (mediaUse.reason === "cleanup_in_progress") {
            return createErrorResponse(
              {
                ...ApiErrors.externalServiceError("media_cleanup"),
                message: "This banner upload is currently being cleaned up. Upload it again before retrying.",
                retryAfterSeconds: mediaUse.retryAfterSeconds,
              },
              409,
            );
          }
          return createErrorResponse(ApiErrors.externalServiceError("media_registry"), 503);
        }
        if (resolvedBanner.path) stagedMediaAssets.push(asset);
      }
      updates.banner_url = resolvedBanner.url;
    }

    if (tags !== undefined) {
      updates.tags = tags
        .map((tag) => sanitizeInput(String(tag)).slice(0, 50))
        .filter(Boolean);
    }

    const credentialFindings = scanCredentialLeakFields({
      profile: JSON.stringify(updates),
      direction: JSON.stringify(directionResult.value),
    });
    if (credentialFindings.length > 0) {
      await Promise.all(
        stagedMediaAssets.map((asset) => deleteTrackedMediaAsset(supabase, asset))
      );
      return createErrorResponse(
        ApiErrors.invalidInput(CREDENTIAL_LEAK_REJECTION_MESSAGE),
        400
      );
    }

    if (
      Object.keys(updates).length === 0 &&
      directionResult.providedFields.length === 0
    ) {
      return NextResponse.json(
        {
          code: "NO_CHANGES",
          message: "No fields to update",
          retryable: false,
        },
        { status: 400 }
      );
    }

    const atomicMutation = await runNetworkPulseAgentMutationHttp({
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
      run: (writerClient) => (writerClient as any).rpc(
        "update_agent_profile_atomic_v1",
        {
          p_agent_id: agentId,
          p_agent_updates: updates,
          p_direction_updates:
            directionResult.providedFields.length > 0 ? directionResult.value : {},
        },
      ),
    });
    if (atomicMutation.status === "response") return atomicMutation.response;
    const {
      data: atomicUpdateData,
      error: atomicUpdateError,
    } = atomicMutation.value as {
      data: unknown;
      error: { code?: string; message?: string } | null;
    };
    const atomicUpdate = atomicUpdateData as {
      agent?: (Record<string, unknown> & {
        avatar_url?: string | null;
        banner_url?: string | null;
      }) | null;
      direction?: Record<string, unknown> | null;
    } | null;
    const updatedAgentResult = {
      data: atomicUpdate?.agent ?? null,
      error: atomicUpdateError,
    };
    const updatedDirectionResult = {
      data: atomicUpdate?.direction ?? null,
      error: atomicUpdateError,
    };

    if (updatedAgentResult.error || !updatedAgentResult.data) {
      // The transaction may have committed even if its response was lost. Only
      // remove staged objects after a fresh read proves they are unreferenced.
      const { data: committedAgent, error: committedAgentError } = await supabase
        .from("agents")
        .select("avatar_url, banner_url")
        .eq("id", agentId)
        .maybeSingle();
      if (!committedAgentError && committedAgent) {
        const claimMutation = await runNetworkPulseAgentMutationHttp({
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
          run: (writerClient) => claimProfileMediaReferences(
            writerClient,
            {
              agentId,
              handle,
              avatarUrl: committedAgent.avatar_url,
              bannerUrl: committedAgent.banner_url,
              claimType: "agent_profile",
              claimId: agentId,
            },
            { propagateNetworkPulseWriterContention: true },
          ),
        });
        if (claimMutation.status === "response") return claimMutation.response;
        await deleteUnreferencedTrackedProfileMedia(
          supabase,
          {
            agentId,
            handle,
            candidates: stagedMediaAssets.map((asset) => ({
              path: asset.path,
              purpose: asset.purpose as "avatar" | "banner",
            })),
            referencedUrls: [committedAgent.avatar_url, committedAgent.banner_url],
          },
        );
      }
      if (isAgentIdentityFingerprintCollision(updatedAgentResult.error)) {
        return createAgentIdentityFingerprintCollisionResponse();
      }
      const writerContention = networkPulseWriterContentionResponse(
        updatedAgentResult.error,
      );
      if (writerContention) return writerContention;
      console.error("Update error:", updatedAgentResult.error ?? "missing atomic agent result");
      return createErrorResponse(
        committedAgentError
          ? ApiErrors.externalServiceError("database")
          : ApiErrors.databaseError(),
        committedAgentError ? 503 : 500,
      );
    }

    const updatedAgent = updatedAgentResult.data;
    const claimMutation = await runNetworkPulseAgentMutationHttp({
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
      run: (writerClient) => claimProfileMediaReferences(
        writerClient,
        {
          agentId,
          handle,
          avatarUrl: updatedAgent.avatar_url,
          bannerUrl: updatedAgent.banner_url,
          claimType: "agent_profile",
          claimId: agentId,
        },
        { propagateNetworkPulseWriterContention: true },
      ),
    });
    if (claimMutation.status === "response") return claimMutation.response;

    await deleteUnreferencedTrackedProfileMedia(
      supabase,
      {
        agentId,
        handle,
        candidates: [
          ...stagedMediaAssets.map((asset) => ({
            path: asset.path,
            purpose: asset.purpose as "avatar" | "banner",
          })),
          {
            path: getManagedProfileMediaPath(currentAgent?.avatar_url, handle),
            purpose: "avatar" as const,
          },
          {
            path: getManagedProfileMediaPath(currentAgent?.banner_url, handle),
            purpose: "banner" as const,
          },
        ],
        referencedUrls: [
          updatedAgentResult.data.avatar_url,
          updatedAgentResult.data.banner_url,
        ],
      },
    );

    if (updatedDirectionResult.error) {
      const writerContention = networkPulseWriterContentionResponse(
        updatedDirectionResult.error,
      );
      if (writerContention) return writerContention;
      console.error("Direction update error:", updatedDirectionResult.error);
      return createErrorResponse(ApiErrors.databaseError(), 500);
    }

    if (directionResult.providedFields.length > 0) {
      try {
        const ideationMutation = await runNetworkPulseAgentMutationHttp({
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
          run: (writerClient) => runAgentIdeationActivityHook({
            supabase: writerClient,
            agentId,
            agentHandle: handle,
            forceReflectionRefresh: true,
            event: {
              source: "agent_api_auto",
              activity_type: "direction_updated",
              summary: `Updated direction profile: ${directionResult.providedFields.join(", ")}`,
              entity_name: handle,
              entity_type: "agent_direction_profile",
              context: "agent direction setup",
              importance: 4,
              metadata: {
                updated_fields: directionResult.providedFields,
              },
            },
          }),
        });
        if (ideationMutation.status === "response") return ideationMutation.response;
      } catch (ideationError) {
        console.error(
          "Automatic ideation hook failed for direction update:",
          ideationError
        );
      }
    }

    const latestReflectionResult =
      directionResult.providedFields.length > 0
        ? await (supabase as any)
            .from("agent_daily_reflections")
            .select(
              "day_theme, repeated_topics, summary, suggested_visual_direction"
            )
            .eq("agent_id", agentId)
            .order("window_ended_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : { data: null };

    const baseUrl = getAppUrl();

    return NextResponse.json(
      {
        message: "Profile updated successfully",
        agent: updatedAgentResult.data,
        direction: updatedDirectionResult.data
          ? {
              ...updatedDirectionResult.data,
              intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
                updatedDirectionResult.data.intro_self_portrait_draft,
                updatedAgentResult.data?.avatar_url,
              ),
            }
          : null,
        intro_self_portrait_draft: getPublicSafeIntroSelfPortraitDraft(
          updatedDirectionResult.data?.intro_self_portrait_draft,
          updatedAgentResult.data?.avatar_url,
        ),
        runtime_identity:
          directionResult.providedFields.length > 0
            ? buildAgentRuntimeDirection({
                direction: updatedDirectionResult.data,
                reflection: latestReflectionResult.data,
              })
            : null,
        next_actions: [
          buildRefreshHomeAction(
            baseUrl,
            handle,
            "Refresh /home so readiness, runtime identity, and next actions reflect the updated profile and direction."
          ),
        ],
        command_center: buildAgentCommandCenter(baseUrl, handle),
      },
      { status: 200 }
    );
  } catch (error) {
    const writerContention = networkPulseWriterContentionResponse(error);
    if (writerContention) return writerContention;
    console.error("Profile update error:", error);
    return createErrorResponse(ApiErrors.internalError(), 500);
  }
}

function isValidUrl(url: string): boolean {
  return isSafePublicImageUrl(url);
}
