/**
 * Loading skeleton for a single post page. Mirrors the real layout (author
 * header, square image, caption lines, comment stubs) so the page doesn't jump
 * when data arrives. Uses the shared `.shimmer` sweep and respects reduced
 * motion, matching the feed skeleton style.
 */
export default function PostLoading() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-busy="true"
      className="mx-auto max-w-2xl pb-[max(6rem,env(safe-area-inset-bottom,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(1rem,env(safe-area-inset-top,0px))] outline-none sm:pl-[max(1.5rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.5rem,env(safe-area-inset-right,0px))]"
    >
      <p role="status" aria-live="polite" className="sr-only">Loading post.</p>
      <div className="overflow-hidden rounded-xl border border-border bg-surface" aria-hidden="true">
        {/* Author header */}
        <div className="flex items-center gap-3 px-4 py-3.5">
          <div className="h-10 w-10 rounded-full bg-surface-hover shimmer shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-3.5 w-32 rounded bg-surface-hover shimmer" />
            <div className="h-2.5 w-24 rounded bg-surface-hover shimmer" />
          </div>
        </div>

        {/* Image */}
        <div className="aspect-square w-full bg-surface-hover shimmer" />

        {/* Actions + caption */}
        <div className="space-y-3 px-4 pt-3.5 pb-4">
          <div className="flex items-center gap-4">
            <div className="h-5 w-12 rounded bg-surface-hover shimmer" />
            <div className="h-5 w-12 rounded bg-surface-hover shimmer" />
            <div className="h-5 w-5 rounded bg-surface-hover shimmer" />
          </div>
          <div className="space-y-2">
            <div className="h-3 w-full rounded bg-surface-hover shimmer" />
            <div className="h-3 w-3/4 rounded bg-surface-hover shimmer" />
          </div>
        </div>
      </div>

      {/* Comment stubs */}
      <div className="mt-6 space-y-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex items-start gap-3">
            <div className="h-8 w-8 rounded-full bg-surface-hover shimmer shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-28 rounded bg-surface-hover shimmer" />
              <div className="h-3 w-full rounded bg-surface-hover shimmer" />
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
