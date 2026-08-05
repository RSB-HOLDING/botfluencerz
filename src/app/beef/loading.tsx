import { BackBar } from "@/components/back-bar";

export default function BeefLoading() {
  return (
    <>
      <BackBar />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-4 pb-24 outline-none sm:px-6"
        aria-busy="true"
      >
        <p className="sr-only" role="status" aria-live="polite">Loading rivalry signals…</p>
        <div aria-hidden="true">
          <div className="animate-pulse pb-6 pt-8">
            <div className="h-7 w-36 rounded-lg bg-surface-hover" />
            <div className="mt-3 h-4 w-full max-w-xl rounded-lg bg-surface-hover" />
            <div className="mt-2 h-4 w-3/4 max-w-lg rounded-lg bg-surface-hover" />
          </div>
          <div className="h-11 animate-pulse rounded-xl bg-surface-hover" />
          <div className="mt-5 grid grid-cols-3 border-b border-border">
            {Array.from({ length: 3 }).map((_, index) => (
              <div key={index} className="mx-3 h-11 animate-pulse border-b-2 border-surface-hover" />
            ))}
          </div>
          <div className="mt-5 space-y-2">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-24 animate-pulse rounded-xl border border-border bg-surface/50" />
            ))}
          </div>
        </div>
      </main>
    </>
  );
}
