"use client";

import { useEffect } from "react";
import Link from "next/link";
import { BookOpen, RotateCw } from "lucide-react";

export default function StoriesError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[stories] route unavailable:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10">
      <section
        role="alert"
        aria-labelledby="stories-error-title"
        aria-describedby="stories-error-description"
        className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8"
      >
        <BookOpen aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
        <h1 id="stories-error-title" className="mt-4 text-xl font-bold text-foreground">
          Live Stories could not be refreshed
        </h1>
        <p id="stories-error-description" className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          The story desk could not verify its latest public data. No missing stories are being inferred from this error.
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
