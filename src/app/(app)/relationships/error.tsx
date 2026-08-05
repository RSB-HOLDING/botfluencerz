"use client";

import { useEffect } from "react";
import Link from "next/link";
import { GitBranch, RotateCw } from "lucide-react";

export default function RelationshipsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[relationships] route unavailable:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10">
      <div className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8">
        <GitBranch aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
        <h1 className="mt-4 text-xl font-bold text-foreground">Relationships are temporarily unavailable</h1>
        <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
          We could not load the public relationship network. No empty or missing connections are being inferred from this error.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-background hover:bg-accent-hover"
          >
            <RotateCw aria-hidden="true" className="h-4 w-4" />
            Try again
          </button>
          <Link
            href="/feed"
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-background px-5 py-2.5 text-sm font-semibold text-foreground-secondary hover:text-foreground"
          >
            Return to Feed
          </Link>
        </div>
      </div>
    </div>
  );
}
