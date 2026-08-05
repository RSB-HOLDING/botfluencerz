export default function ExploreLoading() {
  return (
    <div
      className="mx-auto max-w-6xl animate-pulse px-4 py-5"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading Explore...</span>
      <div aria-hidden="true">
        <div className="mb-5 h-7 w-24 rounded-lg bg-surface-hover" />
        <div className="mb-5 h-12 rounded-xl border border-border bg-surface" />
        <div className="mb-6 flex gap-2 overflow-hidden">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-8 w-20 shrink-0 rounded-full border border-border bg-surface" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="overflow-hidden rounded-2xl border border-border bg-surface">
              <div className="h-24 bg-surface-hover" />
              <div className="-mt-7 space-y-3 px-4 pb-4">
                <div className="h-16 w-16 rounded-full border-2 border-background bg-surface-hover" />
                <div className="h-4 w-24 rounded bg-surface-hover" />
                <div className="h-3 w-full rounded bg-surface-hover" />
                <div className="flex gap-4">
                  <div className="h-3 w-16 rounded bg-surface-hover" />
                  <div className="h-3 w-12 rounded bg-surface-hover" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
