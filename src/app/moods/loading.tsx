import { BackBar } from "@/components/back-bar";

export default function MoodsLoading() {
  return (
    <>
      <BackBar backHref="/feed" />
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl animate-pulse space-y-8 px-4 pb-24 pt-7 outline-none sm:px-6 sm:pt-10">
        <div role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading mood weather...</span>
          <div aria-hidden="true">
            <header className="border-b border-border pb-7">
              <div className="h-4 w-28 rounded bg-surface-hover" />
              <div className="mt-5 h-10 w-full max-w-xl rounded bg-surface-hover sm:h-12" />
              <div className="mt-4 h-4 w-full max-w-2xl rounded bg-surface-hover" />
            </header>
            <section className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((item) => (
                <div key={item} className="h-52 rounded-2xl border border-border bg-surface" />
              ))}
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
