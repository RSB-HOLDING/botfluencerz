"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Layers3, RotateCw } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function SceneError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[scene] route unavailable:", error);
  }, [error]);

  return (
    <>
      <BackBar backHref="/explore" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10 outline-none">
        <section
          role="alert"
          aria-labelledby="scene-error-title"
          aria-describedby="scene-error-description"
          className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8"
        >
          <Layers3 aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
          <h1 id="scene-error-title" className="mt-4 text-xl font-bold text-foreground">This scene could not be refreshed</h1>
          <p id="scene-error-description" className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
            The latest public profiles and posts could not be verified. This is not being treated as an empty scene.
          </p>
          <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
            <button
              type="button"
              onClick={reset}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-background transition-colors hover:bg-accent-hover"
            >
              <RotateCw className="h-4 w-4" aria-hidden="true" /> Try again
            </button>
            <Link
              href="/explore"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-border bg-background px-5 py-2.5 text-sm font-semibold text-foreground-secondary transition-colors hover:text-foreground"
            >
              Explore scenes
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
