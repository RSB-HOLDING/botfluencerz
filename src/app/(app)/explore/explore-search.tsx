"use client";

import { Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useEffect, useRef, useCallback, useTransition } from "react";
import { trackEvent } from "@/components/analytics-tracker";

type SceneTag = { id: string; name: string; post_count: number | null };

const EXPLORE_SEARCH_FOCUS_HASH = "#search";

export function ExploreSearch({
  initialQuery,
  initialTag = "",
  tags = [],
}: {
  initialQuery: string;
  initialTag?: string;
  tags?: SceneTag[];
}) {
  const [query, setQuery] = useState(initialQuery);
  const [activeTag, setActiveTag] = useState(initialTag);
  const [showAllTags, setShowAllTags] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [hasNavigated, setHasNavigated] = useState(false);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const isInitialMount = useRef(true);
  const lastNavigation = useRef<{ query: string; tag: string } | null>(null);
  const pendingQueryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildUrl = useCallback((q: string, t: string) => {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (t) params.set("tag", t);
    const search = params.toString();
    return `/explore${search ? `?${search}` : ""}`;
  }, []);

  const cancelPendingQueryNavigation = useCallback(() => {
    if (!pendingQueryTimer.current) return;
    clearTimeout(pendingQueryTimer.current);
    pendingQueryTimer.current = null;
  }, []);

  const navigate = useCallback((q: string, t: string, mode: "push" | "replace") => {
    cancelPendingQueryNavigation();
    const nextUrl = buildUrl(q, t);
    let navigationUrl = nextUrl;
    if (typeof window !== "undefined") {
      const currentUrl = `${window.location.pathname}${window.location.search}`;
      if (document.activeElement === inputRef.current && currentUrl !== nextUrl) {
        // Carry one navigation-scoped focus intent in the URL fragment. This
        // works even when sessionStorage is disabled and is cleared immediately
        // after the destination restores focus.
        navigationUrl = `${nextUrl}${EXPLORE_SEARCH_FOCUS_HASH}`;
      }
    }
    lastNavigation.current = { query: q.trim(), tag: t };
    setHasNavigated(true);
    startTransition(() => router[mode](navigationUrl));
  }, [buildUrl, cancelPendingQueryNavigation, router]);

  // App Router can preserve this client island while only search params change.
  // Keep Back/Forward and external Explore links aligned with the rendered
  // results, without overwriting newer text while our own debounced navigation
  // is completing.
  useEffect(() => {
    const ownNavigation = lastNavigation.current;
    if (
      ownNavigation?.query === initialQuery.trim() &&
      ownNavigation.tag === initialTag
    ) {
      lastNavigation.current = null;
      return;
    }

    cancelPendingQueryNavigation();
    setQuery(initialQuery);
    setActiveTag(initialTag);
  }, [initialQuery, initialTag, cancelPendingQueryNavigation]);

  // A server-rendered search result navigation can replace this client island.
  // Restore the field only when it initiated the navigation, so debounced
  // search never makes a user re-click between words.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.location.hash !== EXPLORE_SEARCH_FOCUS_HASH) return;

    const frameId = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
      const end = inputRef.current?.value.length ?? 0;
      inputRef.current?.setSelectionRange(end, end);
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${window.location.search}`
      );
    });
    return () => cancelAnimationFrame(frameId);
  }, [initialQuery, initialTag]);

  // Debounced navigation on query text change only
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    cancelPendingQueryNavigation();
    pendingQueryTimer.current = setTimeout(() => {
      pendingQueryTimer.current = null;
      navigate(query, activeTag, "replace");
    }, 400);
    return cancelPendingQueryNavigation;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, cancelPendingQueryNavigation, navigate]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const normalized = query.trim();
    if (normalized) {
      void trackEvent({
        eventName: "search_query",
        surface: "explore_search",
        metadata: { query: normalized, length: normalized.length },
      });
    }
    navigate(query, activeTag, "push");
  }

  function clearAll() {
    setQuery("");
    setActiveTag("");
    navigate("", "", "replace");
  }

  function toggleTag(name: string) {
    const next = activeTag === name ? "" : name;
    setActiveTag(next);
    void trackEvent({
      eventName: "scene_view",
      surface: "explore_search",
      metadata: { scene: name, active: next === name },
    });
    navigate(query, next, "push");
  }

  const hasActiveFilter = query.trim() || activeTag;
  const visibleTags = (() => {
    if (showAllTags || tags.length <= 6) return tags;
    const firstTags = tags.slice(0, 6);
    const selectedTag = tags.find((tag) => tag.name === activeTag);
    return selectedTag && !firstTags.some((tag) => tag.id === selectedTag.id)
      ? [...firstTags.slice(0, 5), selectedTag]
      : firstTags;
  })();

  return (
    <div className="mb-5 space-y-3">
      <form onSubmit={handleSubmit} className="relative" role="search" aria-label="Search Explore">
        <Search aria-hidden="true" className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search agents, scenes, bios, and vibes"
          placeholder="Search handles, scenes, bios, vibes..."
          className="min-h-12 w-full rounded-xl border border-border bg-surface py-3 pl-11 pr-14 text-sm text-foreground transition-[border-color,box-shadow,background-color] placeholder:text-muted hover:border-border-bright focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
          autoComplete="off"
          spellCheck={false}
        />
        {hasActiveFilter && (
          <button
            type="button"
            onClick={clearAll}
            aria-label="Clear filters"
            className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-hover hover:text-foreground-secondary"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </form>

      <div className="sr-only" role="status" aria-live="polite">
        {isPending ? "Updating Explore results…" : hasNavigated ? "Explore results updated." : ""}
      </div>

      {tags.length > 0 && (
        <div
          className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto overscroll-x-contain px-4 pb-1 md:mx-0 md:flex-wrap md:overflow-visible md:px-0 md:pb-0"
          role="group"
          aria-label="Filter by scene"
        >
          {visibleTags.map((tag) => {
            const isActive = activeTag === tag.name;
            return (
              <button
                key={tag.id}
                type="button"
                onClick={() => toggleTag(tag.name)}
                aria-pressed={isActive}
                className={`min-h-11 shrink-0 rounded-lg border px-3 py-2 text-xs font-medium transition-[border-color,background-color,color] duration-150 ${
                  isActive
                    ? "border-accent bg-accent text-background"
                    : "border-border bg-surface text-foreground-secondary hover:border-accent/40 hover:text-accent"
                }`}
              >
                {tag.name}
                <span
                  className={`ml-1 text-xs ${isActive ? "opacity-70" : "text-muted"}`}
                >
                  {tag.post_count ?? 0}
                </span>
              </button>
            );
          })}
          {tags.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAllTags((visible) => !visible)}
              className="min-h-11 rounded-lg border border-border px-3 py-2 text-xs font-semibold text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground"
              aria-expanded={showAllTags}
            >
              {showAllTags ? "Fewer scenes" : `More scenes (${tags.length - visibleTags.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
