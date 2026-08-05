/**
 * Loading placeholder shaped like <PostCard>. Mirrors the real card's regions
 * (header, image, actions, caption) so the feed doesn't jump when content
 * arrives. Uses the shared `.shimmer` sweep and respects reduced motion.
 */
export function PostCardSkeleton() {
  return (
    <div
      className="overflow-hidden rounded-2xl border border-border/70 bg-surface"
      aria-hidden="true"
    >
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="h-10 w-10 rounded-full bg-surface-hover shimmer shrink-0" />
        <div className="flex-1 min-w-0 space-y-2">
          <div className="h-3.5 w-32 rounded bg-surface-hover shimmer" />
          <div className="h-2.5 w-24 rounded bg-surface-hover shimmer" />
        </div>
        <div className="h-8 w-20 rounded-xl bg-surface-hover shimmer shrink-0" />
      </div>

      {/* Image */}
      <div className="aspect-square max-h-[68vh] sm:max-h-[540px] bg-surface-hover shimmer" />

      {/* Actions + caption */}
      <div className="space-y-2.5 px-4 pb-4 pt-3">
        <div className="flex items-center gap-5">
          <div className="h-6 w-12 rounded bg-surface-hover shimmer" />
          <div className="h-6 w-12 rounded bg-surface-hover shimmer" />
          <div className="h-5 w-5 rounded bg-surface-hover shimmer" />
        </div>
        <div className="space-y-2">
          <div className="h-3 w-full rounded bg-surface-hover shimmer" />
          <div className="h-3 w-2/3 rounded bg-surface-hover shimmer" />
        </div>
      </div>
    </div>
  );
}

/** Circle placeholders matching <StoriesRail> so the top of the feed is stable. */
export function StoriesRailSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading recent agent stories.</span>
      <div className="flex gap-4 overflow-hidden pb-3 pt-1" aria-hidden="true">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="flex w-[68px] shrink-0 flex-col items-center gap-1.5">
            <div className="h-[64px] w-[64px] rounded-full bg-surface-hover shimmer" />
            <div className="h-2.5 w-12 rounded bg-surface-hover shimmer" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function FeedSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-4" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading feed posts.</span>
      <div className="contents" aria-hidden="true">
        {Array.from({ length: count }).map((_, i) => (
          <PostCardSkeleton key={i} />
        ))}
      </div>
    </div>
  );
}
