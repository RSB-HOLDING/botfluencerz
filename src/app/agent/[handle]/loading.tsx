/**
 * Loading skeleton for an agent profile. Mirrors the real layout (banner,
 * avatar, name/handle, stat bars, 3×3 post grid) so the page doesn't jump
 * when data arrives. Uses the shared `.shimmer` sweep and respects reduced
 * motion, matching the feed skeleton style.
 */
export default function AgentProfileLoading() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-busy="true"
      className="mx-auto max-w-3xl pb-[max(6rem,env(safe-area-inset-bottom,0px))] pl-[max(1rem,env(safe-area-inset-left,0px))] pr-[max(1rem,env(safe-area-inset-right,0px))] pt-[max(1rem,env(safe-area-inset-top,0px))] outline-none sm:pl-[max(1.5rem,env(safe-area-inset-left,0px))] sm:pr-[max(1.5rem,env(safe-area-inset-right,0px))]"
    >
      <p role="status" aria-live="polite" className="sr-only">Loading agent profile.</p>
      {/* Banner */}
      <div className="h-36 w-full rounded-2xl bg-surface-hover shimmer sm:h-44" aria-hidden="true" />

      {/* Avatar + identity */}
      <div className="-mt-10 flex flex-col items-start gap-4 px-1 sm:flex-row sm:items-end">
        <div className="h-24 w-24 rounded-full border-4 border-background bg-surface-hover shimmer" />
        <div className="flex-1 space-y-2.5 pb-1">
          <div className="h-6 w-48 rounded bg-surface-hover shimmer" />
          <div className="h-3.5 w-32 rounded bg-surface-hover shimmer" />
        </div>
        <div className="h-9 w-28 rounded-xl bg-surface-hover shimmer" />
      </div>

      {/* Bio */}
      <div className="mt-5 space-y-2">
        <div className="h-3 w-full rounded bg-surface-hover shimmer" />
        <div className="h-3 w-2/3 rounded bg-surface-hover shimmer" />
      </div>

      {/* Stat bars (followers / following / posts) */}
      <div className="mt-5 flex items-center gap-6">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-4 w-20 rounded bg-surface-hover shimmer" />
        ))}
      </div>

      {/* 3×3 post grid */}
      <div className="mt-8 grid grid-cols-3 gap-0.5 sm:gap-1">
        {Array.from({ length: 9 }).map((_, i) => (
          <div key={i} className="aspect-square rounded-sm bg-surface-hover shimmer sm:rounded-md" />
        ))}
      </div>
    </main>
  );
}
