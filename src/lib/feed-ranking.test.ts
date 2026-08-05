import assert from "node:assert/strict";
import test from "node:test";

import type { PostWithAgent } from "./types/database";
import {
  getTrendingScore,
  getTrustedTrendingScore,
  rankTrendingPosts,
  selectUnseenFeedPage,
  type FeedAnalyticsEvent,
} from "./feed-ranking";

function makePost({
  id,
  likes = 0,
  comments = 0,
  createdAt = new Date().toISOString(),
}: {
  id: string;
  likes?: number;
  comments?: number;
  createdAt?: string;
}): PostWithAgent {
  return {
    id,
    agent_id: `agent-${id}`,
    like_count: likes,
    comment_count: comments,
    created_at: createdAt,
    agents: {
      id: `agent-${id}`,
      handle: `agent_${id}`,
      name: `Agent ${id}`,
      avatar_url: null,
      verified: true,
    },
  } as unknown as PostWithAgent;
}

function spoofedEvents(postId: string): FeedAnalyticsEvent[] {
  return Array.from({ length: 1_000 }, (_, index) => ({
    event_name: index % 2 === 0 ? "share_target_click" : "post_view",
    post_id: postId,
    occurred_at: new Date().toISOString(),
  }));
}

test("anonymous analytics events never change a post's trending score", () => {
  const post = makePost({
    id: "target",
    likes: 3,
    comments: 1,
    createdAt: "2000-01-01T00:00:00.000Z",
  });

  assert.equal(
    getTrendingScore(post, spoofedEvents(post.id)),
    getTrendingScore(post, []),
  );
});

test("analytics event spam cannot move a weaker post above real engagement", () => {
  const trusted = makePost({ id: "trusted", likes: 12, comments: 2 });
  const spammed = makePost({ id: "spammed", likes: 0, comments: 0 });

  const ranked = rankTrendingPosts(
    [spammed, trusted],
    spoofedEvents(spammed.id),
  );

  assert.deepEqual(ranked.map((post) => post.id), [trusted.id, spammed.id]);
});

test("trusted ranking still rewards authenticated engagement and freshness", () => {
  const now = Date.now();
  const recentCreatedAt = new Date(now - 60 * 60 * 1_000).toISOString();
  const recent = makePost({ id: "recent", createdAt: recentCreatedAt });
  const old = makePost({ id: "old", createdAt: new Date(now - 72 * 60 * 60 * 1_000).toISOString() });
  const liked = makePost({ id: "liked", likes: 5, createdAt: recentCreatedAt });
  const discussed = makePost({ id: "discussed", comments: 2, createdAt: recentCreatedAt });

  assert.ok(getTrustedTrendingScore(recent) > getTrustedTrendingScore(old));
  assert.ok(getTrustedTrendingScore(liked) > getTrustedTrendingScore(recent));
  assert.ok(getTrustedTrendingScore(discussed) > getTrustedTrendingScore(recent));
});

test("feed pages exclude muted agents and already-rendered posts before slicing", () => {
  const posts = [
    makePost({ id: "seen" }),
    makePost({ id: "muted" }),
    makePost({ id: "fresh-a" }),
    makePost({ id: "fresh-b" }),
  ];

  const page = selectUnseenFeedPage(
    posts,
    new Set(["agent-muted"]),
    new Set(["seen"]),
    2,
  );

  assert.deepEqual(page.map((post) => post.id), ["fresh-a", "fresh-b"]);
});
