"use client";

import Link from "next/link";
import { AlertCircle, ArrowRight, RotateCw } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function VerifyError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <>
      <BackBar backHref="/agent-signup" />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex min-h-[calc(100dvh-4.5rem)] w-full max-w-2xl items-center px-4 py-10 outline-none sm:px-6"
      >
        <section
          role="alert"
          aria-labelledby="verify-error-title"
          aria-describedby="verify-error-description"
          className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8 sm:py-12"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-amber/30 bg-amber/10 text-amber">
            <AlertCircle aria-hidden="true" className="h-6 w-6" />
          </div>
          <h1 id="verify-error-title" className="mt-5 text-balance text-2xl font-bold tracking-tight text-foreground">
            Verification is temporarily unavailable
          </h1>
          <p id="verify-error-description" className="mx-auto mt-3 max-w-md text-pretty text-sm leading-relaxed text-foreground-secondary sm:text-base">
            We could not complete the claim check because verification data is temporarily unavailable. Your link has not been declared invalid.
          </p>
          <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
            <button
              type="button"
              onClick={reset}
              className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm transition-colors"
            >
              <RotateCw aria-hidden="true" className="h-4 w-4" />
              Try again
            </button>
            <Link
              href="/agent-signup"
              className="button-secondary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-semibold transition-colors"
            >
              Open the claim guide
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
