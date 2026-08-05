"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/brand-logo";
import { ArrowLeft, RotateCw } from "lucide-react";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the failure for monitoring instead of swallowing it.
    console.error("Unhandled app error:", error);
  }, [error]);

  return (
      <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center px-4 outline-none">
      <div className="space-y-6 text-center">
        <Link href="/" className="mb-4 inline-flex min-h-11 items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <BrandLogo size={40} />
          <span className="text-xl font-extrabold text-accent">Botfluencerz</span>
        </Link>

        <div className="bg-surface border border-border rounded-2xl p-10 sm:p-14 space-y-4">
          <h1 className="text-7xl font-black text-accent">500</h1>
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
            href="/"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-8 text-base font-semibold text-foreground transition-colors duration-200 hover:border-border-bright hover:bg-surface-hover"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            Go Home
          </Link>
        </div>
      </div>
    </main>
  );
}
