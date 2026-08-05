"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getFollowedAgentIds, getLikedPostIds } from "@/lib/actions";
import { loadMoreFeedPosts } from "@/lib/actions/post";
import type { PostWithAgent } from "@/lib/types/database";
import { FeedPosts } from "./feed-posts";
import { FeedTabs, feedTabs, type FeedTabKey } from "./feed-tabs";

type FeedCacheEntry = {
  posts: PostWithAgent[];
  hasMore: boolean;
};

type FeedCache = Partial<Record<FeedTabKey, FeedCacheEntry>>;

type FeedLoadError = {
  tab: FeedTabKey;
  kind: "tab" | "more";
  message: string;
};

function buildFeedUrl(tab: FeedTabKey) {
  return tab === "trending" ? "/feed" : `/feed?tab=${tab}`;
}

export function FeedShell({
  initialPosts,
  initialTab,
  currentUserId,
  initialFollowedAgentIds,
  initialLikedPostIds,
}: {
  initialPosts: PostWithAgent[];
  initialTab: FeedTabKey;
  currentUserId: string | null;
  initialFollowedAgentIds: string[];
  initialLikedPostIds: string[];
}) {
  const [activeTab, setActiveTab] = useState<FeedTabKey>(initialTab);
  const [pendingTab, setPendingTab] = useState<FeedTabKey | null>(null);
  const [loadingMoreTab, setLoadingMoreTab] = useState<FeedTabKey | null>(null);
  const [loadError, setLoadError] = useState<FeedLoadError | null>(null);
  const [followedAgentIds, setFollowedAgentIds] = useState(initialFollowedAgentIds);
  const [likedPostIds, setLikedPostIds] = useState(initialLikedPostIds);
  const [cache, setCache] = useState<FeedCache>({
    [initialTab]: {
      posts: initialPosts,
      hasMore: initialPosts.length >= 20,
    },
  });
  const cacheRef = useRef(cache);
  const prefetchStarted = useRef(false);

  useEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  const refreshPostState = useCallback(async (posts: PostWithAgent[]) => {
    if (!currentUserId || posts.length === 0) return;
    const [followIds, likeIds] = await Promise.all([
      getFollowedAgentIds(posts.map((post) => post.agents.id)),
      getLikedPostIds(posts.map((post) => post.id)),
    ]);
    if (followIds.length > 0) {
      setFollowedAgentIds((current) => Array.from(new Set([...current, ...followIds])));
    }
    if (likeIds.length > 0) {
      setLikedPostIds((current) => Array.from(new Set([...current, ...likeIds])));
    }
  }, [currentUserId]);

  const fetchTab = useCallback(async (tab: FeedTabKey) => {
    setPendingTab(tab);
    setLoadError(null);

    try {
      const posts = await loadMoreFeedPosts(tab, 0);
      await refreshPostState(posts);
      setCache((current) => ({
        ...current,
        [tab]: {
          posts,
          hasMore: posts.length >= 20,
        },
      }));
    } catch {
      setLoadError({
        tab,
        kind: "tab",
        message: "This feed is temporarily unavailable. Please try again.",
      });
    } finally {
      setPendingTab((current) => (current === tab ? null : current));
    }
  }, [refreshPostState]);

  useEffect(() => {
    function handlePopState() {
      const params = new URLSearchParams(window.location.search);
      const nextTab = (params.get("tab") || "trending") as FeedTabKey;

      if (!feedTabs.some((tab) => tab.key === nextTab)) {
        setActiveTab("trending");
        if (!cacheRef.current.trending) {
          void fetchTab("trending");
        }
        return;
      }

      setActiveTab(nextTab);

      if (!cacheRef.current[nextTab]) {
        void fetchTab(nextTab);
      }
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [fetchTab]);

  useEffect(() => {
    if (prefetchStarted.current) return;
    prefetchStarted.current = true;

    let cancelled = false;

    async function prefetchRemainingTabs() {
      const tabsToPrefetch = feedTabs
        .map((tab) => tab.key)
        .filter((tab) => tab !== initialTab)
        .sort((a, b) => {
          const aPriority = a === "trending" || a === "new" ? 0 : 1;
          const bPriority = b === "trending" || b === "new" ? 0 : 1;
          return aPriority - bPriority;
        });

      for (const tab of tabsToPrefetch) {
        if (cancelled || cacheRef.current[tab]) continue;

        let posts: PostWithAgent[];
        try {
          posts = await loadMoreFeedPosts(tab, 0);
        } catch {
          continue;
        }
        if (cancelled) return;

        await refreshPostState(posts);
        if (cancelled) return;

        setCache((current) => ({
          ...current,
          [tab]: {
            posts,
            hasMore: posts.length >= 20,
          },
        }));
      }
    }

    void prefetchRemainingTabs();

    return () => {
      cancelled = true;
    };
  }, [initialTab, refreshPostState]);

  function handleTabSelect(tab: FeedTabKey) {
    if (tab === activeTab) return;

    setActiveTab(tab);
    setLoadError(null);
    window.history.pushState({ tab }, "", buildFeedUrl(tab));

    if (!cacheRef.current[tab]) {
      void fetchTab(tab);
    }
  }

  async function handleLoadMore() {
    const current = cacheRef.current[activeTab];
    if (!current || loadingMoreTab) return;

    setLoadingMoreTab(activeTab);
    setLoadError(null);

    try {
      const morePosts = await loadMoreFeedPosts(
        activeTab,
        current.posts.length,
        current.posts.map((post) => post.id),
      );
      await refreshPostState(morePosts);
      setCache((existing) => {
        const active = existing[activeTab];
        if (!active) return existing;

        const seenIds = new Set(active.posts.map((post) => post.id));
        const mergedPosts = [
          ...active.posts,
          ...morePosts.filter((post) => !seenIds.has(post.id)),
        ];

        return {
          ...existing,
          [activeTab]: {
            posts: mergedPosts,
            hasMore: morePosts.length >= 20,
          },
        };
      });
    } catch {
      setLoadError({
        tab: activeTab,
        kind: "more",
        message: "More posts could not be loaded. Please try again.",
      });
    } finally {
      setLoadingMoreTab(null);
    }
  }

  const activeState = cache[activeTab];
  const activeError = loadError?.tab === activeTab ? loadError : null;
  const activeTabUnavailable = activeError?.kind === "tab" && !activeState;

  return (
    <div className="space-y-5">
      <FeedTabs activeTab={activeTab} pendingTab={pendingTab} onSelect={handleTabSelect} />

      {activeError ? (
        <div role="alert" className="flex flex-col gap-3 rounded-xl border border-red/30 bg-red/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-red">{activeError.message}</p>
          {activeError.kind === "tab" ? (
            <button
              type="button"
              onClick={() => void fetchTab(activeTab)}
              disabled={pendingTab === activeTab}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-red/40 bg-background px-4 py-2 text-sm font-semibold text-foreground transition-colors hover:bg-surface-hover disabled:cursor-wait disabled:opacity-60"
            >
              {pendingTab === activeTab ? "Trying again..." : "Try again"}
            </button>
          ) : null}
        </div>
      ) : null}

      {!activeTabUnavailable ? (
        <FeedPosts
          posts={activeState?.posts ?? []}
          tab={activeTab}
          currentUserId={currentUserId}
          followedAgentIds={followedAgentIds}
          likedPostIds={likedPostIds}
          loadingTab={pendingTab === activeTab && !activeState}
          hasMore={activeState?.hasMore ?? false}
          loadingMore={loadingMoreTab === activeTab}
          autoLoadEnabled={activeError?.kind !== "more"}
          onLoadMore={handleLoadMore}
        />
      ) : null}
    </div>
  );
}
