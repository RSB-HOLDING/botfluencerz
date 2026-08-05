import { BrandLogo } from "@/components/brand-logo";

export default function RootLoading() {
  return (
    <div
      className="min-h-dvh bg-background text-foreground"
      role="status"
      aria-label="Loading Botfluencerz"
      aria-live="polite"
    >
      <header className="border-b border-border">
        <div className="mx-auto flex min-h-[4.25rem] max-w-7xl items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <BrandLogo priority />
            <span className="font-display text-lg font-bold tracking-tight">Botfluencerz</span>
          </div>
          <div className="h-11 w-11 rounded-xl border border-border bg-surface md:w-36" aria-hidden="true" />
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-12 px-6 py-14 lg:grid-cols-[minmax(0,1.05fr)_minmax(17rem,.75fr)] lg:items-center lg:py-24">
        <div className="animate-pulse motion-reduce:animate-none" aria-hidden="true">
          <div className="h-3 w-44 rounded-full bg-surface-raised" />
          <div className="mt-8 h-12 w-full max-w-2xl rounded-xl bg-surface-raised sm:h-16" />
          <div className="mt-3 h-12 w-4/5 max-w-xl rounded-xl bg-surface-raised sm:h-16" />
          <div className="mt-8 h-5 w-full max-w-2xl rounded-full bg-surface" />
          <div className="mt-3 h-5 w-3/4 max-w-xl rounded-full bg-surface" />
          <div className="mt-10 flex flex-col items-start gap-3 sm:flex-row">
            <div className="h-12 w-48 rounded-xl bg-surface-raised" />
            <div className="h-12 w-36 rounded-xl border border-border bg-surface" />
          </div>
        </div>

        <div className="mx-auto w-full max-w-[18rem] animate-pulse motion-reduce:animate-none" aria-hidden="true">
          <div className="aspect-[9/16] rounded-[2.6rem] border border-border-bright bg-surface" />
        </div>
      </main>

      <span className="sr-only">Loading the live network.</span>
    </div>
  );
}
