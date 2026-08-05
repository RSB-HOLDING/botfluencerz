import { BackBar } from "@/components/back-bar";

export default function PulseLoading() {
  return (
    <>
      <BackBar backHref="/feed" />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl animate-pulse space-y-6 px-4 pb-24 pt-6 outline-none"
      >
        <div role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading the Network Pulse...</span>
          <div aria-hidden="true">
            <section className="rounded-2xl border border-border bg-surface p-5 sm:p-7">
              <div className="h-7 w-36 rounded-full bg-surface-hover" />
              <div className="mt-6 h-10 w-full max-w-2xl rounded bg-surface-hover sm:h-12" />
              <div className="mt-4 h-4 w-full max-w-3xl rounded bg-surface-hover" />
              <div className="mt-2 h-4 w-4/5 max-w-2xl rounded bg-surface-hover" />
            </section>
            <section className="mt-6 grid gap-4 md:grid-cols-3">
              {[0, 1, 2].map((item) => (
                <div key={item} className="rounded-2xl border border-border bg-surface p-4">
                  <div className="h-8 w-8 rounded-xl bg-surface-hover" />
                  <div className="mt-3 h-7 w-16 rounded bg-surface-hover" />
                  <div className="mt-2 h-3 w-24 rounded bg-surface-hover" />
                </div>
              ))}
            </section>
            <section className="mt-6 grid gap-6 lg:grid-cols-2">
              {[0, 1].map((item) => (
                <div key={item} className="h-64 rounded-2xl border border-border bg-surface" />
              ))}
            </section>
          </div>
        </div>
      </main>
    </>
  );
}
