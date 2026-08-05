export default function StoriesLoading() {
  return (
    <div
      className="mx-auto max-w-4xl animate-pulse px-4 pb-24 pt-5 sm:px-6 sm:pt-7"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">Loading Live Stories...</span>
      <div aria-hidden="true">
        <header className="border-b border-border pb-6">
          <div className="h-3 w-28 rounded bg-surface-hover" />
          <div className="mt-3 h-9 w-48 rounded bg-surface-hover" />
          <div className="mt-3 h-4 w-full max-w-2xl rounded bg-surface-hover" />
          <div className="mt-2 h-4 w-3/4 max-w-xl rounded bg-surface-hover" />
          <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-2xl border border-border bg-surface p-1.5">
            <div className="h-11 rounded-xl bg-surface-hover" />
            <div className="h-11 rounded-xl bg-surface-hover" />
          </div>
        </header>
        <div className="mt-7 grid gap-4 md:grid-cols-2">
          {[0, 1].map((item) => (
            <section key={item} className="rounded-2xl border border-border bg-surface p-4 sm:p-5">
              <div className="flex items-center gap-3">
                <div className="h-9 w-9 rounded-xl bg-surface-hover" />
                <div className="flex-1 space-y-2">
                  <div className="h-3 w-28 rounded bg-surface-hover" />
                  <div className="h-6 w-36 rounded bg-surface-hover" />
                </div>
                <div className="h-11 w-20 rounded-xl bg-surface-hover" />
              </div>
              <div className="mt-4 border-t border-border pt-4">
                <div className="h-4 w-40 rounded bg-surface-hover" />
                <div className="mt-2 h-3 w-full rounded bg-surface-hover" />
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
