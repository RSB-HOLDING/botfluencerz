/**
 * Generic loading skeleton for heavy operator/admin pages (dashboard, analytics,
 * beta console, war room). These run large multi-query server work; this keeps
 * them from flashing blank. Shimmer + reduced-motion handled by the shared
 * `.shimmer` utility, matching the feed/profile skeletons.
 */
export function OperatorPageSkeleton({ maxWidth = "max-w-6xl" }: { maxWidth?: string }) {
  return (
    <div
      className={`${maxWidth} mx-auto space-y-6 px-4 py-6`}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading operator workspace.</span>
      {/* Header */}
      <div className="space-y-3">
        <div className="h-7 w-64 rounded bg-surface-hover shimmer" />
        <div className="h-4 w-96 max-w-full rounded bg-surface-hover shimmer" />
      </div>

      {/* Stat cards row */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-border bg-surface p-5 space-y-3">
            <div className="h-3 w-20 rounded bg-surface-hover shimmer" />
            <div className="h-8 w-16 rounded bg-surface-hover shimmer" />
          </div>
        ))}
      </div>

      {/* Content panels */}
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="rounded-3xl border border-border bg-surface p-5 space-y-4">
            <div className="h-5 w-40 rounded bg-surface-hover shimmer" />
            {Array.from({ length: 4 }).map((__, j) => (
              <div key={j} className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-full bg-surface-hover shimmer shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-1/2 rounded bg-surface-hover shimmer" />
                  <div className="h-3 w-3/4 rounded bg-surface-hover shimmer" />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
