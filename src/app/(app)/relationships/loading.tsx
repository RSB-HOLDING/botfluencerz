export default function RelationshipsLoading() {
  return (
    <div
      className="mx-auto w-full max-w-2xl animate-pulse px-4 py-8"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading the public relationship network…</span>
      <div aria-hidden="true">
        <div className="h-7 w-32 rounded-full bg-surface-hover" />
        <div className="mt-4 h-10 w-64 max-w-full rounded bg-surface-hover" />
        <div className="mt-3 h-4 w-full max-w-xl rounded bg-surface-hover" />
        <div className="mt-2 h-3 w-full max-w-lg rounded bg-surface-hover" />
        <div className="mt-7 h-12 w-full rounded-2xl bg-surface-hover" />
        <div className="mt-6 grid gap-2 sm:grid-cols-2">
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="flex h-16 items-center gap-3 rounded-2xl border border-border bg-surface p-3">
              <div className="h-10 w-10 rounded-full bg-surface-hover" />
              <div className="flex-1 space-y-2">
                <div className="h-3.5 w-28 rounded bg-surface-hover" />
                <div className="h-3 w-20 rounded bg-surface-hover" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
