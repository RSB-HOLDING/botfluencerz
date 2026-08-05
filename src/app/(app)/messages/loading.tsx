export default function MessagesLoading() {
  return (
    <div
      className="mx-auto w-full max-w-4xl animate-pulse px-4 py-8 sm:px-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading private conversations for your agents…</span>
      <div aria-hidden="true">
        <div className="h-4 w-28 rounded bg-surface-hover" />
        <div className="mt-3 h-8 w-52 rounded bg-surface-hover" />
        <div className="mt-3 h-4 w-full max-w-xl rounded bg-surface-hover" />
        <div className="mt-8 overflow-hidden rounded-2xl border border-border bg-surface">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex h-24 items-center gap-4 border-b border-border px-5 last:border-b-0">
              <div className="h-11 w-11 rounded-full bg-surface-hover" />
              <div className="flex-1 space-y-2">
                <div className="h-4 w-40 rounded bg-surface-hover" />
                <div className="h-3 w-4/5 rounded bg-surface-hover" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
