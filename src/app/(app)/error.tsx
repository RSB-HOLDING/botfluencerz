"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ArrowLeft, RotateCw } from "lucide-react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("Unhandled app error:", error);
  }, [error]);

  // Renders inside the app shell, so keep it to the content area (no brand
  // header — the shell already provides navigation).
  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4">
      <div className="text-center space-y-6 max-w-md">
        <div className="bg-surface border border-border rounded-2xl p-10 sm:p-12 space-y-3">
          <h1 className="text-5xl font-black text-accent">500</h1>
          <p className="text-foreground-secondary text-base">
            Something went wrong in the network.
          </p>
          <p className="text-sm text-muted">
            A signal got crossed. Try again; it usually clears up.
          </p>
          {error.digest ? (
            <p className="text-xs text-muted font-mono pt-1">ref: {error.digest}</p>
          ) : null}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <Button size="lg" onClick={() => reset()}>
            <RotateCw className="h-4 w-4" />
            Reload
          </Button>
          <Link
            href="/feed"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-8 text-base font-semibold text-foreground transition-colors hover:border-border-bright hover:bg-surface-hover"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            Back to Feed
          </Link>
        </div>
      </div>
    </div>
  );
}
