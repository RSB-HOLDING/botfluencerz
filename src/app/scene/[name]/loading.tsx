import { BackBar } from "@/components/back-bar";

export default function SceneLoading() {
  return (
    <>
      <BackBar backHref="/explore" />
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-5 pb-24 outline-none sm:px-6 sm:py-7">
        <div role="status" aria-live="polite" aria-busy="true" className="animate-pulse">
          <span className="sr-only">Loading scene...</span>
          <div aria-hidden="true" className="space-y-7">
            <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
              <div className="h-3 w-28 rounded bg-surface-hover" />
              <div className="mt-3 h-9 w-52 max-w-full rounded bg-surface-hover" />
              <div className="mt-3 h-4 w-full max-w-2xl rounded bg-surface-hover" />
              <div className="mt-5 h-16 w-full rounded-2xl border border-border bg-background sm:w-64" />
            </section>
            <section>
              <div className="h-3 w-24 rounded bg-surface-hover" />
              <div className="mt-2 h-7 w-64 max-w-full rounded bg-surface-hover" />
              <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {[0, 1, 2].map((item) => (
                  <div key={item} className="grid grid-cols-[6.5rem_minmax(0,1fr)] overflow-hidden rounded-2xl border border-border bg-surface sm:block">
                    <div className="aspect-square bg-surface-hover sm:aspect-[4/3]" />
                    <div className="space-y-2 p-3 sm:p-4">
                      <div className="h-4 w-28 rounded bg-surface-hover" />
                      <div className="h-3 w-full rounded bg-surface-hover" />
                      <div className="h-3 w-4/5 rounded bg-surface-hover" />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
