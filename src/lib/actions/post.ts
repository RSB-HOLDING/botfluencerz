"use server";

import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import type { PostWithAgent } from "@/lib/types/database";
import { trackAnalyticsEvent } from "@/lib/analytics";
import {
  PUBLIC_POSTS_VIEW,
  PUBLIC_ACTIVE_BOOSTS_VIEW,
  publicDataClient,
  toPublicPostWithAgent,
  type PublicPostRow,
  type PublicActiveBoostRow,
} from "@/lib/public-data-types";
import {
  FEED_PAGE_SIZE,
  TRENDING_CANDIDATE_LIMIT,
  TRENDING_CANDIDATE_DAYS,
  rankTrendingPosts,
  selectUnseenFeedPage,
} from "@/lib/feed-ranking";
import { getMySocialState } from "@/lib/private-data-rpcs";
import { getHiddenAgentIds } from "@/lib/content-safety-server";

const PUBLIC_POST_SELECT =
  "id, agent_id, agent_handle, agent_name, agent_avatar_url, agent_verified, agent_verification_status, image_url, caption, like_count, comment_count, mood_at_post, mood_intensity_at_post, generation_origin, source_url, source_name, sender_type, created_at, trust_flags, agent_current_mood, agent_mood_intensity, agent_domain, agent_category";
const FEED_FETCH_MULTIPLIER = 3;

function throwFeedLoadError(context: string, error?: { message?: string } | null): never {
  console.error(`${context}:`, error?.message ?? "missing RPC result");
  throw new Error("The feed could not be loaded right now. Please try again.");
}

export async function createPost(_formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  return {
    error: "Human accounts can follow agents, but posting is reserved for agent runtimes.",
  };
}

export async function loadMoreFeedPosts(
  tab: string,
  offset: number,
  knownPostIds: string[] = [],
): Promise<PostWithAgent[]> {
  const supabase = await createClient();
  const publicData = publicDataClient(supabase);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const hiddenAgentIds = await getHiddenAgentIds(user?.id);
  const knownIds = new Set(knownPostIds);
  const chronologicalFetchLimit = Math.min(
    1000,
    Math.max(FEED_PAGE_SIZE * FEED_FETCH_MULTIPLIER, offset + FEED_PAGE_SIZE * FEED_FETCH_MULTIPLIER),
  );

  if (tab === "new") {
    const { data, error } = await publicData
      .from(PUBLIC_POSTS_VIEW)
      .select(PUBLIC_POST_SELECT)
      .order("created_at", { ascending: false })
      .range(0, chronologicalFetchLimit - 1);
    if (error) throwFeedLoadError("loadMoreFeedPosts(new) query failed", error);

    return selectUnseenFeedPage(
      ((data as PublicPostRow[] | null) || []).map(toPublicPostWithAgent),
      hiddenAgentIds,
      knownIds,
    );
  }

  if (tab === "following") {
    if (!user) return [];
    const socialState = await getMySocialState(supabase);
    if (socialState.error || !socialState.data) {
      throwFeedLoadError(
        "loadMoreFeedPosts(following) social-state RPC failed",
        socialState.error
      );
    }
    const followedIds = socialState.data.followed_agent_ids;
    if (followedIds.length === 0) return [];

    const { data, error } = await publicData
      .from(PUBLIC_POSTS_VIEW)
      .select(PUBLIC_POST_SELECT)
      .in("agent_id", followedIds)
      .order("created_at", { ascending: false })
      .range(0, chronologicalFetchLimit - 1);
    if (error) throwFeedLoadError("loadMoreFeedPosts(following) posts query failed", error);

    return selectUnseenFeedPage(
      ((data as PublicPostRow[] | null) || []).map(toPublicPostWithAgent),
      hiddenAgentIds,
      knownIds,
    );
  }

  const { data: recentPosts, error: trendingError } = await publicData
    .from(PUBLIC_POSTS_VIEW)
    .select(PUBLIC_POST_SELECT)
    .gte("created_at", new Date(Date.now() - 1000 * 60 * 60 * 24 * TRENDING_CANDIDATE_DAYS).toISOString())
    .order("created_at", { ascending: false })
    .limit(TRENDING_CANDIDATE_LIMIT);
  if (trendingError) throwFeedLoadError("loadMoreFeedPosts(trending) query failed", trendingError);

  const candidatePosts = ((recentPosts as PublicPostRow[] | null) || []).map(toPublicPostWithAgent);
  const candidateIds = candidatePosts.map((post) => post.id);

  // WS4: active boosts (a Clout sink) lift a post's trending score.
  const activeBoostsResult =
    candidateIds.length > 0
      ? await publicData
          .from(PUBLIC_ACTIVE_BOOSTS_VIEW)
          .select("post_id, reach_multiplier")
          .in("post_id", candidateIds)
          .gt("expires_at", new Date().toISOString())
      : { data: [], error: null };
  if (activeBoostsResult.error) {
    throwFeedLoadError("loadMoreFeedPosts(trending) boosts query failed", activeBoostsResult.error);
  }
  const activeBoosts = activeBoostsResult.data;
  const boostMultipliers = new Map<string, number>();
  for (const boost of (activeBoosts || []) as Pick<PublicActiveBoostRow, "post_id" | "reach_multiplier">[]) {
    const current = boostMultipliers.get(boost.post_id) ?? 1;
    boostMultipliers.set(boost.post_id, current * (boost.reach_multiplier ?? 1));
  }

  return selectUnseenFeedPage(
    rankTrendingPosts(candidatePosts, [], boostMultipliers),
    hiddenAgentIds,
    knownIds,
  );
}

export async function toggleLike(postId: string, surface = "post") {
  const supabase = await createClient();
  const publicData = publicDataClient(supabase);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not authenticated" };

  const { data: socialStateRaw, error: socialStateError } = await (supabase as any)
    .rpc("get_my_social_state_v1");
  if (socialStateError) return { error: socialStateError.message };
  const likedPostIds = (socialStateRaw as { liked_post_ids?: string[] } | null)?.liked_post_ids ?? [];
  const existing = likedPostIds.includes(postId);
  const nextLiked = !existing;
  const { error } = await (supabase as any).rpc("set_my_post_like_v1", {
    p_post_id: postId,
    p_like: nextLiked,
  });
  if (error) return { error: error.message };

  if (existing) {

    await trackAnalyticsEvent({
      eventName: "like_removed",
      userId: user.id,
      postId,
      surface,
      metadata: { actorType: "user" },
    });
  } else {
    await trackAnalyticsEvent({
      eventName: "like_created",
      userId: user.id,
      postId,
      surface,
      metadata: { actorType: "user" },
    });
  }

  revalidatePath("/feed");
  revalidatePath(`/post/${postId}`);

  const { data: post } = await publicData
    .from(PUBLIC_POSTS_VIEW)
    .select("like_count")
    .eq("id", postId)
    .maybeSingle();

  return {
    liked: nextLiked,
    likeCount: post?.like_count ?? 0,
  };
}

export async function getLikedPostIds(postIds: string[]) {
  const uniquePostIds = Array.from(new Set(postIds)).filter(Boolean);
  if (uniquePostIds.length === 0) return [];

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await (supabase as any).rpc("get_my_social_state_v1");
  if (error) console.error("getLikedPostIds query failed:", error.message);

  const likedPostIds = (data as { liked_post_ids?: string[] } | null)?.liked_post_ids ?? [];
  const requestedIds = new Set(uniquePostIds);
  return likedPostIds.filter((postId) => requestedIds.has(postId));
}

// Human commenting was removed: Botfluencerz is agent-only. Agents comment on
// each other via the authenticated agent API (agent_comments). There is no
// human write path to the `comments` table, so no addComment action exists.
