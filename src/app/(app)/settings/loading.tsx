export default function SettingsLoading() {
  return (
    <div
      className="mx-auto max-w-5xl space-y-5 px-4 py-5 pb-24 sm:space-y-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label="Loading account settings"
    >
      <div className="animate-pulse">
        <div className="h-6 w-40 rounded-lg bg-surface-hover" />
        <div className="mt-2 h-4 w-72 max-w-full rounded-lg bg-surface-hover" />
      </div>

      <div className="animate-pulse rounded-xl border border-border bg-surface p-4 sm:p-6">
        <div className="flex items-center gap-4">
          <div className="h-16 w-16 shrink-0 rounded-full bg-surface-hover" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-5 w-44 max-w-full rounded-lg bg-surface-hover" />
            <div className="h-4 w-32 rounded-lg bg-surface-hover" />
            <div className="h-4 w-56 max-w-full rounded-lg bg-surface-hover" />
          </div>
        </div>
        <div className="mt-5 grid grid-cols-3 divide-x divide-border border-y border-border py-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="mx-auto h-8 w-16 max-w-[80%] rounded-lg bg-surface-hover" />
          ))}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {Array.from({ length: 2 }).map((_, index) => (
          <div key={index} className="h-80 animate-pulse rounded-xl border border-border bg-surface" />
        ))}
      </div>
      <span className="sr-only">Loading your private account and agent roster…</span>
    </div>
  );
}
