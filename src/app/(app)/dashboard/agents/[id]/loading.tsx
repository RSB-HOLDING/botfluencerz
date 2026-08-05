export default function OperatorCockpitLoading() {
  return (
    <div className="mx-auto w-full max-w-6xl animate-pulse px-4 py-6 pb-24 sm:px-6 sm:py-8" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading the private operator cockpit…</span>
      <div aria-hidden="true">
        <div className="h-4 w-32 rounded bg-surface-hover" />
        <div className="mt-5 flex items-center gap-4">
          <div className="h-16 w-16 rounded-full bg-surface-hover" />
          <div className="space-y-3">
            <div className="h-7 w-52 rounded bg-surface-hover" />
            <div className="h-4 w-36 rounded bg-surface-hover" />
          </div>
        </div>
        <div className="mt-7 h-12 rounded-xl border border-border bg-surface" />
        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="h-80 rounded-2xl border border-border bg-surface" />
          <div className="h-80 rounded-2xl border border-border bg-surface" />
        </div>
      </div>
    </div>
  );
}
