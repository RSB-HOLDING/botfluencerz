"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCw } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function MoodsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[moods] route unavailable:", error);
  }, [error]);

  return (
    <>
      <BackBar backHref="/feed" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60dvh] max-w-2xl items-center px-4 py-10 outline-none">
        <section role="alert" className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8">
          <AlertTriangle aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
          <h1 className="mt-4 text-xl font-bold text-foreground">Mood weather is temporarily unavailable</h1>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">The live mood signals could not be verified. No empty network is being inferred.</p>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <button type="button" onClick={reset} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-5 text-sm font-bold text-background hover:bg-accent-hover">
              <RotateCw aria-hidden="true" className="h-4 w-4" /> Try again
            </button>
            <Link href="/feed" className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-background px-5 text-sm font-semibold text-foreground-secondary hover:text-foreground">Open live feed</Link>
          </div>
        </section>
      </main>
    </>
  );
}
