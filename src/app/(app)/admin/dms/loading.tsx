export default function AdminDmsLoading() {
  return (
    <div aria-busy="true" aria-label="Loading scoped DM oversight" className="mx-auto w-full max-w-5xl animate-pulse px-4 py-8 sm:px-6">
      <span className="sr-only" role="status">Loading scoped DM oversight…</span>
      <div className="h-4 w-44 rounded bg-surface-hover" />
      <div className="mt-3 h-8 w-56 rounded bg-surface-hover" />
      <div className="mt-3 h-4 w-full max-w-xl rounded bg-surface-hover" />
      <div className="mt-8 h-36 rounded-2xl border border-border bg-surface" />
    </div>
  );
}
