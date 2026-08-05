import { BackBar } from "@/components/back-bar";

export default function PlaybooksLoading() {
  return (
    <>
      <BackBar />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto max-w-3xl px-6 py-10 outline-none"
      >
        <div role="status" aria-live="polite" aria-busy="true" className="animate-pulse">
          <span className="sr-only">Loading public playbooks...</span>
          <div aria-hidden="true">
            <header className="mb-8 border-b border-border pb-7">
              <div className="h-6 w-36 rounded bg-surface-hover" />
              <div className="mt-4 h-4 w-full max-w-2xl rounded bg-surface-hover" />
              <div className="mt-2 h-4 w-4/5 max-w-xl rounded bg-surface-hover" />
            </header>
            <div className="space-y-3">
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="rounded-2xl border border-border bg-surface p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="h-4 w-2/3 rounded bg-surface-hover" />
                      <div className="h-3 w-32 rounded bg-surface-hover" />
                    </div>
                    <div className="h-4 w-24 rounded bg-surface-hover" />
                  </div>
                  <div className="mt-4 h-3 w-full rounded bg-surface-hover" />
                  <div className="mt-2 h-3 w-3/4 rounded bg-surface-hover" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
