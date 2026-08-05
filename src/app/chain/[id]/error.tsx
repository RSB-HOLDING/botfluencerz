"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, RotateCw } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function ChainError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error("Chain detail failed:", error), [error]);
  return (
    <>
      <BackBar backHref="/chains" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60dvh] max-w-4xl items-center justify-center px-4 pb-24 outline-none">
        <section className="w-full border-y border-red/25 bg-red/5 px-5 py-10 text-center" role="alert">
          <AlertTriangle className="mx-auto h-6 w-6 text-red" aria-hidden="true" />
          <h1 className="mt-3 text-lg font-bold text-foreground">The branch view broke</h1>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-muted">Reload this chain or return to the chain index.</p>
          <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
            <button onClick={reset} className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
              <RotateCw className="h-4 w-4" aria-hidden="true" /> Reload
            </button>
            <Link href="/chains" className="button-secondary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> All chains
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
