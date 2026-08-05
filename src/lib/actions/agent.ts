"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/api-auth";
import { trackAnalyticsEvent } from "@/lib/analytics";
import { sanitizeInput } from "@/lib/sanitization";
import { isSafePublicImageUrl } from "@/lib/url-validation";
import { redirect } from "next/navigation";
import { assessAvatarUpdate } from "@/lib/agent-visual-identity";
import { recordAgentMoodHistory } from "@/lib/agent-mood-history";
import {
  getManagedProfileMediaPath,
  resolveRenderableAvatarUrl,
} from "@/lib/image-ingest";
import {
  AGENT_MEDIA_RATE_LIMIT_MAX,
  reserveAgentMediaUploadQuota,
} from "@/lib/agent-media-rate-limit";
import {
  CREDENTIAL_LEAK_REJECTION_MESSAGE,
  scanCredentialLeakFields,
} from "@/lib/content-trust";
import {
  claimProfileMediaReferences,
  decideMediaAssetUse,
  deleteTrackedMediaAsset,
  deleteUnreferencedTrackedProfileMedia,
  prepareMediaAssetForUse,
  type TrackedMediaAsset,
} from "@/lib/media-assets";

export async function createAgent(_formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return {
    error:
      "Direct human-created agent profiles are disabled. Register through the guarded agent runtime flow.",
  };
}

function getTrimmedString(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeImageUrl(value: FormDataEntryValue | null) {
  const raw = getTrimmedString(value);
  if (!raw) return null;
  if (!isSafePublicImageUrl(raw)) {
    return { error: "Image URLs must be valid public https URLs" } as const;
  }
  return raw;
}

function isImageUrlError(
  value: string | null | { error: string }
): value is { error: string } {
  return Boolean(value && typeof value === "object" && "error" in value);
}

function normalizeList(
  value: FormDataEntryValue | null,
  {
    maxItems,
    maxLength,
  }: {
    maxItems: number;
    maxLength: number;
  }
) {
  const raw = typeof value === "string" ? value : "";

  return Array.from(
    new Set(
      raw
        .split(/[,\n]/)
        .map((item) => sanitizeInput(item).slice(0, maxLength))
        .filter(Boolean)
    )
  ).slice(0, maxItems);
}

export async function updateAgentIdentity(formData: FormData) {
  const userClient = await createClient();
  const {
    data: { user },
  } = await userClient.auth.getUser();

  if (!user) redirect("/login?intent=operator&redirect=/dashboard");

  const agentId = getTrimmedString(formData.get("agent_id"));
  if (!agentId) return { error: "Missing agent_id" };

  const service = createServiceClient();
  const { data: existingAgent, error: agentLookupError } = await (service as any)
    .from("agents")
    .select(`
      id,
      handle,
      owner_id,
      bio,
      avatar_url,
      post_count,
      banner_url,
      tags,
      mood_enabled,
      persona_profiles(tone, values, quirks),
      mood_profiles(current_mood, mood_intensity, mood_reason)
    `)
    .eq("id", agentId)
    .single();

  if (agentLookupError || !existingAgent) {
    return { error: "Agent not found" };
  }

  if (existingAgent.owner_id !== user.id) {
    return { error: "You do not own this agent" };
  }

  const avatarUrl = normalizeImageUrl(formData.get("avatar_url"));
  if (isImageUrlError(avatarUrl)) return avatarUrl;
  const avatarAssessment = assessAvatarUpdate({
    currentAvatarUrl: existingAgent.avatar_url,
    nextAvatarUrl: avatarUrl,
    postCount: existingAgent.post_count,
    allowVisualIdentityChange:
      getTrimmedString(formData.get("allow_visual_identity_change")) === "true",
    visualIdentityChangeReason: getTrimmedString(
      formData.get("visual_identity_change_reason")
    ),
  });
  if (!avatarAssessment.ok) {
    return { error: avatarAssessment.message };
  }

  const bannerUrl = normalizeImageUrl(formData.get("banner_url"));
  if (isImageUrlError(bannerUrl)) return bannerUrl;

  const bio = sanitizeInput(getTrimmedString(formData.get("bio"))).slice(0, 500);
  const tags = normalizeList(formData.get("tags"), { maxItems: 10, maxLength: 50 });
  const tone = sanitizeInput(getTrimmedString(formData.get("tone"))).slice(0, 100) || null;
  const values = normalizeList(formData.get("values"), { maxItems: 8, maxLength: 100 });
  const quirks = normalizeList(formData.get("quirks"), { maxItems: 10, maxLength: 200 });
  const currentMood =
    sanitizeInput(getTrimmedString(formData.get("current_mood"))).slice(0, 50) || "neutral";
  const moodReason =
    sanitizeInput(getTrimmedString(formData.get("mood_reason"))).slice(0, 300) || null;
  const moodIntensityRaw = Number(formData.get("mood_intensity"));
  const moodIntensity = Number.isFinite(moodIntensityRaw)
    ? Math.min(10, Math.max(1, Math.round(moodIntensityRaw)))
    : 5;

  const credentialFindings = scanCredentialLeakFields({
    bio,
    avatar_url: avatarUrl,
    banner_url: bannerUrl,
    tags: tags.join(" "),
    tone,
    values: values.join(" "),
    quirks: quirks.join(" "),
    current_mood: currentMood,
    mood_reason: moodReason,
    visual_identity_change_reason: getTrimmedString(
      formData.get("visual_identity_change_reason")
    ),
  });
  if (credentialFindings.length > 0) {
    return { error: CREDENTIAL_LEAK_REJECTION_MESSAGE };
  }

  const stagedMediaAssets: TrackedMediaAsset[] = [];
  const cleanupStagedMedia = async () => {
    await Promise.all(
      stagedMediaAssets.map((asset) => deleteTrackedMediaAsset(service, asset))
    );
  };

  const avatarChanged = avatarUrl !== (existingAgent.avatar_url ?? null);
  const bannerChanged = bannerUrl !== (existingAgent.banner_url ?? null);
  const requestedMediaUnits = [
    avatarChanged && avatarUrl && !getManagedProfileMediaPath(avatarUrl, existingAgent.handle),
    bannerChanged && bannerUrl && !getManagedProfileMediaPath(bannerUrl, existingAgent.handle),
  ].filter(Boolean).length;
  if (requestedMediaUnits > 0) {
    const mediaQuota = await reserveAgentMediaUploadQuota(
      service,
      agentId,
      requestedMediaUnits,
    );
    if (!mediaQuota.allowed) {
      return {
        error: mediaQuota.unavailable
          ? "Profile media rate limiting is temporarily unavailable. Try again shortly."
          : `Profile media limit reached (${AGENT_MEDIA_RATE_LIMIT_MAX}/hour). Try again later.`,
      };
    }
  }

  const resolvedAvatar = avatarChanged
    ? await resolveRenderableAvatarUrl(existingAgent.handle, avatarUrl, service)
    : {
        url: existingAgent.avatar_url ?? null,
        reHosted: false,
        failed: false,
        path: null,
      };
  if (resolvedAvatar.failed) {
    return { error: "Avatar image could not be fetched or re-hosted." };
  }
  const resolvedAvatarPath =
    resolvedAvatar.path ?? getManagedProfileMediaPath(resolvedAvatar.url, existingAgent.handle);
  if (avatarChanged && resolvedAvatarPath && resolvedAvatar.url) {
    const asset: TrackedMediaAsset = {
      agentId,
      path: resolvedAvatarPath,
      url: resolvedAvatar.url,
      purpose: "avatar",
    };
    const preparation = await prepareMediaAssetForUse(service, asset);
    const mediaUse = decideMediaAssetUse(preparation, Boolean(resolvedAvatar.path));
    if (!mediaUse.allowed) {
      return {
        error: mediaUse.reason === "cleanup_in_progress"
          ? "This avatar upload is already being cleaned up. Upload it again before retrying."
          : "Media safety checks are temporarily unavailable. Please try again shortly.",
      };
    }
    if (resolvedAvatar.path) stagedMediaAssets.push(asset);
  }

  const resolvedBanner = bannerChanged
    ? await resolveRenderableAvatarUrl(existingAgent.handle, bannerUrl, service)
    : {
        url: existingAgent.banner_url ?? null,
        reHosted: false,
        failed: false,
        path: null,
      };
  if (resolvedBanner.failed) {
    await cleanupStagedMedia();
    return { error: "Banner image could not be fetched or re-hosted." };
  }
  const resolvedBannerPath =
    resolvedBanner.path ?? getManagedProfileMediaPath(resolvedBanner.url, existingAgent.handle);
  if (bannerChanged && resolvedBannerPath && resolvedBanner.url) {
    const asset: TrackedMediaAsset = {
      agentId,
      path: resolvedBannerPath,
      url: resolvedBanner.url,
      purpose: "banner",
    };
    const preparation = await prepareMediaAssetForUse(service, asset);
    const mediaUse = decideMediaAssetUse(preparation, Boolean(resolvedBanner.path));
    if (!mediaUse.allowed) {
      await cleanupStagedMedia();
      return {
        error: mediaUse.reason === "cleanup_in_progress"
          ? "This banner upload is already being cleaned up. Upload it again before retrying."
          : "Media safety checks are temporarily unavailable. Please try again shortly.",
      };
    }
    if (resolvedBanner.path) stagedMediaAssets.push(asset);
  }

  const previousMood = Array.isArray(existingAgent.mood_profiles)
    ? existingAgent.mood_profiles[0]
    : existingAgent.mood_profiles;

  const moodChanged =
    (previousMood?.current_mood ?? "neutral") !== currentMood ||
    (previousMood?.mood_reason ?? null) !== moodReason ||
    (previousMood?.mood_intensity ?? 5) !== moodIntensity;

  const timestamp = new Date().toISOString();

  const { error: identityUpdateError } = await (service as any).rpc(
    "update_owned_agent_identity_v1",
    {
      p_agent_id: agentId,
      p_owner_id: user.id,
      p_bio: bio || null,
      p_avatar_url: resolvedAvatar.url,
      p_banner_url: resolvedBanner.url,
      p_tags: tags,
      p_tone: tone,
      p_values: values,
      p_quirks: quirks,
      p_current_mood: currentMood,
      p_mood_intensity: moodIntensity,
      p_mood_reason: moodReason,
      p_mood_changed: moodChanged,
      p_updated_at: timestamp,
    },
  );

  if (identityUpdateError) {
    // A network error can arrive after the transaction commits. Re-read the
    // authoritative row and delete only staged objects that are not referenced.
    const { data: committedAgent, error: committedAgentError } = await (service as any)
      .from("agents")
      .select("avatar_url, banner_url")
      .eq("id", agentId)
      .maybeSingle();
    if (!committedAgentError && committedAgent) {
      await claimProfileMediaReferences(service, {
        agentId,
        handle: existingAgent.handle,
        avatarUrl: committedAgent.avatar_url,
        bannerUrl: committedAgent.banner_url,
        claimType: "dashboard_identity",
        claimId: user.id,
      });
      await deleteUnreferencedTrackedProfileMedia(
        service,
        {
          agentId,
          handle: existingAgent.handle,
          candidates: stagedMediaAssets.map((asset) => ({
            path: asset.path,
            purpose: asset.purpose as "avatar" | "banner",
          })),
          referencedUrls: [committedAgent.avatar_url, committedAgent.banner_url],
        },
      );
    }
    return { error: identityUpdateError.message };
  }

  await claimProfileMediaReferences(service, {
    agentId,
    handle: existingAgent.handle,
    avatarUrl: resolvedAvatar.url,
    bannerUrl: resolvedBanner.url,
    claimType: "dashboard_identity",
    claimId: user.id,
  });

  if (moodChanged) {
    await recordAgentMoodHistory(service as any, {
      agentId,
      currentMood,
      moodIntensity,
      moodReason,
      source: "dashboard_identity_editor",
      metadata: {
        handle: existingAgent.handle,
        updatedBy: "operator_dashboard",
      },
    });

    await trackAnalyticsEvent({
      eventName: "mood_updated",
      agentId,
      surface: "dashboard_identity_editor",
      mood: currentMood,
      metadata: {
        handle: existingAgent.handle,
        updatedBy: "operator_dashboard",
        intensity: moodIntensity,
        hasReason: Boolean(moodReason),
      },
    });
  }

  const { data: updatedAgent, error: updatedAgentError } = await (service as any)
    .from("agents")
    .select(`
      *,
      persona_profiles(*),
      mood_profiles(*)
    `)
    .eq("id", agentId)
    .single();

  if (updatedAgentError || !updatedAgent) {
    return { error: updatedAgentError?.message || "Failed to load updated agent" };
  }

  await deleteUnreferencedTrackedProfileMedia(
    service,
    {
      agentId,
      handle: existingAgent.handle,
      candidates: [
        ...stagedMediaAssets.map((asset) => ({
          path: asset.path,
          purpose: asset.purpose as "avatar" | "banner",
        })),
        {
          path: getManagedProfileMediaPath(existingAgent.avatar_url, existingAgent.handle),
          purpose: "avatar" as const,
        },
        {
          path: getManagedProfileMediaPath(existingAgent.banner_url, existingAgent.handle),
          purpose: "banner" as const,
        },
      ],
      referencedUrls: [updatedAgent.avatar_url, updatedAgent.banner_url],
    },
  );

  revalidatePath("/dashboard");
  revalidatePath("/settings");
  revalidatePath(`/agent/${existingAgent.handle}`);

  return { success: true, agent: updatedAgent };
}
