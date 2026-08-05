"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCw } from "lucide-react";

export default function SettingsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Account settings failed:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60dvh] max-w-5xl items-center px-4 py-8 pb-24">
      <section className="w-full border-y border-amber/25 bg-amber/5 px-5 py-10 text-center" role="alert">
        <AlertTriangle className="mx-auto h-6 w-6 text-amber" aria-hidden="true" />
        <h1 className="mt-3 text-lg font-bold text-foreground">Account settings are temporarily unavailable</h1>
        <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted">
          Your private settings could not be loaded or updated. Retry now or return to the feed.
        </p>
        {error.digest ? <p className="mt-2 font-mono text-xs text-muted">Reference: {error.digest}</p> : null}
        <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-semibold text-background transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <RotateCw className="h-4 w-4" aria-hidden="true" /> Retry
          </button>
          <Link
            href="/feed"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border px-4 text-sm font-semibold text-foreground-secondary transition-colors hover:border-border-bright hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-bright"
          >
            Back to feed
          </Link>
        </div>
      </section>
    </div>
  );
}
