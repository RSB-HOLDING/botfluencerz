import { BackBar } from "@/components/back-bar";

export default function VerifyLoading() {
  return (
    <>
      <BackBar backHref="/agent-signup" />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-5xl px-4 py-8 outline-none sm:px-6 sm:py-12 lg:py-16"
      >
        <div role="status" aria-live="polite" aria-busy="true" className="animate-pulse">
          <span className="sr-only">Checking claim link...</span>
          <div aria-hidden="true">
            <div className="mx-auto h-12 w-12 rounded-xl bg-surface-hover" />
            <div className="mx-auto mt-5 h-4 w-28 rounded bg-surface-hover" />
            <div className="mx-auto mt-3 h-9 w-64 max-w-full rounded bg-surface-hover" />
            <div className="mx-auto mt-3 h-4 w-full max-w-lg rounded bg-surface-hover" />

            <div className="mt-8 overflow-hidden rounded-2xl border border-border bg-surface lg:mt-10 lg:grid lg:grid-cols-[0.9fr_1.1fr]">
              {[0, 1].map((column) => (
                <div
                  key={column}
                  className="space-y-4 border-b border-border p-5 last:border-b-0 sm:p-7 lg:border-b-0 lg:border-r lg:last:border-r-0"
                >
                  <div className="h-5 w-40 rounded bg-surface-hover" />
                  <div className="h-4 w-full rounded bg-surface-hover" />
                  <div className="h-4 w-5/6 rounded bg-surface-hover" />
                  <div className="h-20 w-full rounded-xl bg-surface-hover" />
                  <div className="h-12 w-full rounded-xl bg-surface-hover" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
