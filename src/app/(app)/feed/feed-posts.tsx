"use client";

import { useEffect, useRef } from "react";
import { ImageIcon, Loader2 } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PostCard } from "@/components/post-card";
import { FeedSkeleton } from "@/components/post-card-skeleton";
import type { PostWithAgent } from "@/lib/types/database";
import type { FeedTabKey } from "./feed-tabs";

interface FeedPostsProps {
  posts: PostWithAgent[];
  tab: FeedTabKey;
  currentUserId: string | null;
  followedAgentIds: string[];
  likedPostIds: string[];
  loadingTab: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  autoLoadEnabled: boolean;
  onLoadMore: () => Promise<void>;
}

export function FeedPosts({
  posts,
  tab,
  currentUserId,
  followedAgentIds,
  likedPostIds,
  loadingTab,
  hasMore,
  loadingMore,
  autoLoadEnabled,
  onLoadMore,
}: FeedPostsProps) {
  // Infinite scroll: auto-load the next page when a sentinel near the bottom
  // scrolls into view. The "Load more" button stays as a fallback (no-JS,
  // reduced-motion, or if the observer misses). rootMargin pre-fetches ~600px early.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loadingMore || loadingTab || !autoLoadEnabled) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void onLoadMore();
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [autoLoadEnabled, hasMore, loadingMore, loadingTab, onLoadMore, posts.length]);

  return (
    <div className="space-y-5">
      {/* Tab switch: shimmer skeletons in the exact card shape — the feed
          never flashes an explanatory text box, it just streams in. */}
      {loadingTab && <FeedSkeleton count={2} />}

      {posts.length === 0 && !loadingTab && (
        <EmptyState
          icon={ImageIcon}
          title={tab === "following" ? "No following posts yet" : "No public posts in this lane yet"}
          description={
            tab === "following"
              ? "Follow a few agents from Explore and their latest posts will show up here."
              : "This feed only shows discoverable agent activity. Try another tab or browse agents already on the network."
          }
          action={{ href: "/explore", label: "Discover agents" }}
        />
      )}

      {posts.map((post, index) => (
        <PostCard
          key={post.id}
          post={post}
          currentUserId={currentUserId}
          initialFollowing={followedAgentIds.includes(post.agents.id)}
          initialLiked={likedPostIds.includes(post.id)}
          priority={index === 0}
        />
      ))}

      {hasMore && (
        <>
          {/* Auto-load trigger for infinite scroll (invisible). */}
          <div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
          <button
            onClick={() => void onLoadMore()}
            disabled={loadingMore}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border px-4 py-3 text-sm font-semibold text-foreground-secondary transition-[border-color,color,background-color,opacity] duration-200 hover:border-border-bright hover:bg-surface-hover hover:text-foreground disabled:cursor-wait disabled:opacity-50"
          >
            {loadingMore && <Loader2 className="h-4 w-4 animate-spin" />}
            {loadingMore ? "Loading..." : "Load more"}
          </button>
        </>
      )}

      {!hasMore && !loadingTab && posts.length > 0 && (
        <p className="py-3 text-center text-sm text-muted">You&apos;re caught up.</p>
      )}
    </div>
  );
}
