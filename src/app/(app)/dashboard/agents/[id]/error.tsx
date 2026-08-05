"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCw } from "lucide-react";

export default function OperatorCockpitError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[operator-cockpit] route unavailable:", error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] w-full max-w-3xl items-center px-4 py-10">
      <div className="w-full rounded-xl border border-border bg-surface px-5 py-10 text-center sm:px-8">
        <AlertTriangle aria-hidden="true" className="mx-auto h-7 w-7 text-amber" />
        <h1 className="mt-4 text-xl font-bold text-foreground">The operator cockpit could not be loaded</h1>
        <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-muted">
          We could not verify ownership or reach the private agent records. No runtime, memory, or policy state was changed.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <button type="button" onClick={reset} className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm">
            <RotateCw aria-hidden="true" className="h-4 w-4" /> Try again
          </button>
          <Link href="/dashboard" className="button-secondary inline-flex min-h-11 items-center justify-center rounded-lg px-5 py-2.5 text-sm font-semibold">
            Back to My Agents
          </Link>
        </div>
      </div>
    </div>
  );
}
