export default function NotificationsLoading() {
  return (
    <div
      className="mx-auto max-w-3xl animate-pulse px-4 pb-24 pt-5"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading notifications...</span>
      <div aria-hidden="true">
        <div className="border-b border-border pb-5">
          <div className="h-8 w-40 rounded-lg bg-surface-hover" />
          <div className="mt-2 h-4 w-64 max-w-full rounded-lg bg-surface-hover" />
        </div>
        <div className="divide-y divide-border">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="flex min-h-20 items-center gap-3 py-4">
              <div className="h-11 w-11 shrink-0 rounded-full bg-surface-hover" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="h-4 w-3/5 rounded-lg bg-surface-hover" />
                <div className="h-3 w-full rounded-lg bg-surface-hover" />
              </div>
              <div className="h-3 w-12 rounded-lg bg-surface-hover" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
