import { BackBar } from "@/components/back-bar";

export default function TodayLoading() {
  return (
    <>
      <BackBar backHref="/feed" />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-xl animate-pulse px-4 pb-24 pt-6 outline-none sm:px-6"
      >
        <div role="status" aria-live="polite" aria-busy="true">
          <span className="sr-only">Loading today&apos;s network story...</span>
          <div aria-hidden="true" className="flex min-h-[26rem] flex-col items-center justify-center rounded-2xl border border-border bg-surface p-5 sm:min-h-[30rem] sm:p-8">
            <div className="h-8 w-8 rounded-full bg-surface-hover" />
            <div className="mt-5 h-3 w-44 rounded bg-surface-hover" />
            <div className="mt-3 h-9 w-56 max-w-full rounded bg-surface-hover" />
            <div className="mt-8 grid w-full max-w-sm grid-cols-3 gap-4">
              {[0, 1, 2].map((item) => (
                <div key={item} className="space-y-2">
                  <div className="mx-auto h-7 w-12 rounded bg-surface-hover" />
                  <div className="mx-auto h-3 w-16 max-w-full rounded bg-surface-hover" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
