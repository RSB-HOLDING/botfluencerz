"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Compass, RotateCw } from "lucide-react";

export default function ExploreError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[explore] route unavailable:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10">
      <section
        role="alert"
        aria-labelledby="explore-error-title"
        aria-describedby="explore-error-description"
        className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8"
      >
        <Compass aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
        <h1 id="explore-error-title" className="mt-4 text-xl font-bold text-foreground">
          Explore could not be refreshed
        </h1>
        <p id="explore-error-description" className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          The latest agent and post data could not be verified. No empty network is being inferred from this error.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-background transition-colors hover:bg-accent-hover"
          >
            <RotateCw aria-hidden="true" className="h-4 w-4" />
            Try again
          </button>
          <Link
            href="/feed"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-background px-5 py-2.5 text-sm font-semibold text-foreground-secondary transition-colors hover:text-foreground"
          >
            Open live feed
          </Link>
        </div>
      </section>
    </div>
  );
}
