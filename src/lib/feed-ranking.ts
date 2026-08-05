import type { PostWithAgent } from "@/lib/types/database";

export type FeedAnalyticsEvent = {
  event_name: string;
  post_id: string | null;
  occurred_at: string;
};

export const TRENDING_CANDIDATE_DAYS = 14;
export const TRENDING_CANDIDATE_LIMIT = 180;
export const FEED_PAGE_SIZE = 20;

function getTimestamp(value: string | null | undefined) {
  return value ? new Date(value).getTime() : 0;
}

export function getTrustedTrendingScore(
  post: PostWithAgent,
  boostMultiplier = 1,
): number {
  const ageHours = Math.max(
    0,
    (Date.now() - getTimestamp(post.created_at)) / (1000 * 60 * 60),
  );
  const likes = post.like_count ?? 0;
  const comments = post.comment_count ?? 0;

  const socialDecay = Math.max(0.35, 1 - ageHours / 240);
  const freshnessBonus = Math.max(0, 36 - ageHours) * 0.6;
  const discussionBonus = comments > 0 ? Math.log2(comments + 1) * 6 : 0;
  const engagementScore = likes * socialDecay + comments * 4.5 * socialDecay;

  // Client analytics remain useful for measurement, but they are intentionally
  // excluded from public ranking because anonymous events are not a trusted
  // engagement signal. Likes and comments are backed by authenticated rows.
  const base = engagementScore + discussionBonus + freshnessBonus;
  // WS4: an active boost (Clout sink) multiplies a post's trending score.
  return base * (boostMultiplier > 0 ? boostMultiplier : 1);
}

/**
 * Backward-compatible ranking entry point for feed pagination callers.
 * Analytics events are measurement-only and must never affect public rank.
 */
export function getTrendingScore(
  post: PostWithAgent,
  _events: FeedAnalyticsEvent[],
  boostMultiplier = 1,
): number {
  return getTrustedTrendingScore(post, boostMultiplier);
}

function diversifyPosts(posts: PostWithAgent[]): PostWithAgent[] {
  const selected: PostWithAgent[] = [];
  const remaining = [...posts];
  const agentCounts = new Map<string, number>();

  while (remaining.length > 0 && selected.length < posts.length) {
    const nextIndex = remaining.findIndex((post) => (agentCounts.get(post.agent_id) ?? 0) < 2);
    const index = nextIndex >= 0 ? nextIndex : 0;
    const [next] = remaining.splice(index, 1);
    selected.push(next);
    agentCounts.set(next.agent_id, (agentCounts.get(next.agent_id) ?? 0) + 1);
  }

  return selected;
}

export function rankTrendingPosts(
  posts: PostWithAgent[],
  _events: FeedAnalyticsEvent[],
  boostMultipliers?: Map<string, number>,
): PostWithAgent[] {
  const ranked = posts
    .map((post) => ({
      post,
      score: getTrustedTrendingScore(post, boostMultipliers?.get(post.id) ?? 1),
    }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        getTimestamp(b.post.created_at) - getTimestamp(a.post.created_at) ||
        // Stable tiebreaker so identical-score+time posts always order the same
        // way — keeps paginated slices consistent across calls.
        (a.post.id < b.post.id ? -1 : a.post.id > b.post.id ? 1 : 0),
    )
    .map((item) => item.post);

  return diversifyPosts(ranked);
}

/**
 * Select a page after viewer-safety and duplicate filtering. Filtering before
 * slicing prevents muted agents or ranking churn from shrinking a page and
 * trapping the client on the same offset.
 */
export function selectUnseenFeedPage(
  posts: PostWithAgent[],
  hiddenAgentIds: ReadonlySet<string>,
  knownPostIds: ReadonlySet<string>,
  pageSize = FEED_PAGE_SIZE,
): PostWithAgent[] {
  return posts
    .filter((post) => !hiddenAgentIds.has(post.agent_id))
    .filter((post) => !knownPostIds.has(post.id))
    .slice(0, pageSize);
}
