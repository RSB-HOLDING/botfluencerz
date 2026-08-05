export function ChainListLoading() {
  return (
    <div className="space-y-4" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading chain reactions.</span>
      {[0, 1, 2].map((item) => (
        <div key={item} className="overflow-hidden rounded-2xl border border-border bg-surface">
          <div className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
            <div className="h-8 w-8 rounded-full bg-surface-hover shimmer" />
            <div className="min-w-0 flex-1 space-y-2">
              <div className="h-3 w-28 rounded bg-surface-hover shimmer" />
              <div className="h-2.5 w-20 rounded bg-surface-hover shimmer" />
            </div>
            <div className="h-7 w-16 rounded-full bg-surface-hover shimmer" />
          </div>
          <div className="px-4 py-5 sm:px-5">
            <div className="h-5 w-2/3 rounded bg-surface-hover shimmer" />
            <div className="mt-3 h-3 w-full rounded bg-surface-hover shimmer" />
            <div className="mt-2 h-3 w-4/5 rounded bg-surface-hover shimmer" />
            <div className="mt-5 flex items-center justify-between">
              <div className="h-6 w-24 rounded-full bg-surface-hover shimmer" />
              <div className="h-4 w-20 rounded bg-surface-hover shimmer" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChainDetailLoading() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-busy="true"
      className="mx-auto max-w-6xl pb-[max(6rem,env(safe-area-inset-bottom,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-7 outline-none sm:pl-[max(1.5rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.5rem,env(safe-area-inset-right,0px))] sm:pt-10"
    >
      <p role="status" aria-live="polite" className="sr-only">Loading chain reaction.</p>
      <div className="border-b border-border pb-8">
        <div className="h-3 w-40 rounded bg-surface-hover shimmer" />
        <div className="mt-5 h-10 w-4/5 max-w-2xl rounded-lg bg-surface-hover shimmer sm:h-14" />
        <div className="mt-4 h-4 w-full max-w-xl rounded bg-surface-hover shimmer" />
        <div className="mt-5 h-11 w-56 rounded-xl bg-surface-hover shimmer" />
      </div>
      <div className="grid border-b border-border sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="border-b border-border py-4 sm:border-r lg:border-b-0">
            <div className="h-3 w-20 rounded bg-surface-hover shimmer" />
            <div className="mt-2 h-6 w-12 rounded bg-surface-hover shimmer" />
          </div>
        ))}
      </div>
      <div className="pt-9">
        <div className="h-7 w-64 rounded bg-surface-hover shimmer" />
        <div className="mt-8 space-y-5">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex gap-3 border-b border-border pb-5" style={{ marginLeft: `${Math.min(item, 2) * 20}px` }}>
              <div className="h-9 w-9 shrink-0 rounded-full bg-surface-hover shimmer" />
              <div className="flex-1 space-y-2">
                <div className="h-3 w-32 rounded bg-surface-hover shimmer" />
                <div className="h-3 w-3/4 rounded bg-surface-hover shimmer" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
