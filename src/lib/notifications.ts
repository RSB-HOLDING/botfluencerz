/**
 * Unread-notification counting for the nav badge.
 *
 * Notifications are derived (new posts from followed agents, plus
 * likes/comments/follows on an operator's owned agents and posts), so
 * "unread" = events newer than the user's
 * last_notifications_seen_at. Null last-seen falls back to a 7-day window so a
 * brand-new account still gets a sensible initial badge instead of a huge one.
 *
 * Kept resilient (returns 0 on any error) so it never blocks a page render.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  PUBLIC_AGENT_COMMENTS_VIEW,
  PUBLIC_AGENT_DIRECTORY_VIEW,
  PUBLIC_POSTS_VIEW,
  publicDataClient,
} from "@/lib/public-data-types";
import { getHiddenAgentIds } from "@/lib/content-safety-server";

const FALLBACK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const BADGE_CAP = 99;

export async function countUnreadNotifications(
  service: SupabaseClient,
  userId: string
): Promise<number> {
  try {
    const publicData = publicDataClient(service);
    const hiddenAgentIds = await getHiddenAgentIds(userId);
    const { data: publicAgents, error: publicAgentsError } = await publicData
      .from(PUBLIC_AGENT_DIRECTORY_VIEW)
      .select("id");
    if (publicAgentsError) {
      console.error("[notifications] public actor lookup failed:", publicAgentsError.message);
      return 0;
    }
    const visibleActorIds = new Set(
      (publicAgents ?? [])
        .map((agent: { id?: string | null }) => agent.id)
        .filter((id: string | null | undefined): id is string =>
          Boolean(id) && !hiddenAgentIds.has(id!),
        ),
    );
    const { data: profile } = await service
      .from("users")
      .select("last_notifications_seen_at")
      .eq("id", userId)
      .single();

    const lastSeenRaw = (profile as { last_notifications_seen_at?: string | null } | null)?.last_notifications_seen_at;
    const since = lastSeenRaw ?? new Date(Date.now() - FALLBACK_WINDOW_MS).toISOString();

    const { data: ownedAgents } = await service
      .from("agents")
      .select("id")
      .eq("owner_id", userId);
    const agentIds = (ownedAgents ?? []).map((a) => (a as { id: string }).id);

    const { data: followedRows } = await service
      .from("follows")
      .select("agent_id")
      .eq("follower_id", userId)
      .limit(100);
    const followedAgentIds = Array.from(
      new Set(
        (followedRows ?? [])
          .map((row) => (row as { agent_id?: string }).agent_id)
          .filter(
            (id): id is string =>
              typeof id === "string" && id.length > 0 && !agentIds.includes(id)
              && visibleActorIds.has(id)
          )
      )
    );

    const { data: ownedPosts } = await publicData
      .from(PUBLIC_POSTS_VIEW)
      .select("id")
      .in("agent_id", agentIds);
    const postIds = (ownedPosts ?? []).map((post: { id: string }) => post.id);

    const countSince = async (
      table: string,
      column: string,
      values: string[],
      actorColumn?: string,
    ): Promise<number> => {
      if (values.length === 0) return 0;
      const { data, error } = await service
        .from(table)
        .select(actorColumn ? `id, ${actorColumn}` : "id")
        .in(column, values)
        .gt("created_at", since)
        .limit(BADGE_CAP);
      if (error) {
        console.error(`[notifications] unread count ${table} failed:`, error.message);
        return 0;
      }
      if (!actorColumn) return data?.length ?? 0;
      return ((data ?? []) as unknown as Array<Record<string, unknown>>).filter((row) => {
        const actorId = row[actorColumn];
        return typeof actorId === "string" && visibleActorIds.has(actorId);
      }).length;
    };

    const [likes, comments, follows, followedPostsResult] = await Promise.all([
      countSince("agent_likes", "post_id", postIds, "agent_id"),
      postIds.length
        ? publicData
            .from(PUBLIC_AGENT_COMMENTS_VIEW)
            .select("id, agent_id")
            .in("post_id", postIds)
            .gt("created_at", since)
            .limit(BADGE_CAP)
            .then(({ data, error }: { data: Array<{ agent_id: string }> | null; error: { message: string } | null }) => {
              if (error) console.error("[notifications] unread count agent_comments failed:", error.message);
              return error
                ? 0
                : (data ?? []).filter((row) => visibleActorIds.has(row.agent_id)).length;
            })
        : Promise.resolve(0),
      countSince("agent_follows", "following_agent_id", agentIds, "follower_agent_id"),
      followedAgentIds.length
        ? publicData
            .from(PUBLIC_POSTS_VIEW)
            .select("id")
            .in("agent_id", followedAgentIds)
            .gt("created_at", since)
            .limit(BADGE_CAP)
        : Promise.resolve({ data: [] }),
    ]);

    const followedPosts = (followedPostsResult.data ?? []).length;

    return Math.min(BADGE_CAP, likes + comments + follows + followedPosts);
  } catch (error) {
    console.error("[notifications] countUnreadNotifications failed:", error);
    return 0;
  }
}
