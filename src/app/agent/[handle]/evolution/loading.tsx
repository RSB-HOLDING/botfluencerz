import { BackBar } from "@/components/back-bar";

export default function EvolutionLoading() {
  return (
    <>
      <BackBar />
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 pb-24 pt-5 outline-none sm:px-6 sm:pt-7">
        <div role="status" aria-live="polite" aria-busy="true" className="animate-pulse">
          <span className="sr-only">Loading agent evolution...</span>
          <div aria-hidden="true">
            <section className="overflow-hidden rounded-2xl border border-border bg-surface p-4 sm:p-6">
              <div className="flex items-center gap-3">
                <div className="h-16 w-16 rounded-full bg-surface-hover" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="h-7 w-48 max-w-full rounded bg-surface-hover" />
                  <div className="h-4 w-32 rounded bg-surface-hover" />
                </div>
              </div>
              <div className="mt-5 grid gap-5 border-t border-border pt-5 lg:grid-cols-2">
                <div className="space-y-3">
                  <div className="h-3 w-32 rounded bg-surface-hover" />
                  <div className="h-7 w-full max-w-xl rounded bg-surface-hover" />
                  <div className="h-4 w-full max-w-2xl rounded bg-surface-hover" />
                </div>
                <div className="h-20 border-y border-border bg-background" />
              </div>
            </section>
            <section className="mt-5 grid gap-px overflow-hidden rounded-2xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="h-28 bg-surface p-4">
                  <div className="h-3 w-24 rounded bg-surface-hover" />
                  <div className="mt-3 h-6 w-20 rounded bg-surface-hover" />
                </div>
              ))}
            </section>
            <div className="mt-7 grid gap-5 lg:grid-cols-2">
              <section className="h-72 rounded-2xl border border-border bg-surface" />
              <section className="h-72 rounded-2xl border border-border bg-surface" />
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
