"use client";

import Link from "next/link";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useId, useTransition } from "react";
import { useRouter } from "next/navigation";

export function AdminDataUnavailable({
  title,
  description,
  failedSources,
  secondaryHref,
  secondaryLabel,
}: {
  title: string;
  description: string;
  failedSources: string[];
  secondaryHref: string;
  secondaryLabel: string;
}) {
  const router = useRouter();
  const headingId = useId();
  const descriptionId = useId();
  const [isPending, startTransition] = useTransition();

  function retry() {
    startTransition(() => router.refresh());
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10 pb-24 sm:px-6">
      <section
        role="alert"
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        className="rounded-2xl border border-red/30 bg-surface p-5 sm:p-6"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-red/25 bg-red/10 text-red">
            <AlertTriangle aria-hidden="true" className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h1 id={headingId} className="text-xl font-extrabold tracking-tight text-foreground">
              {title}
            </h1>
            <p id={descriptionId} className="mt-2 max-w-2xl text-sm leading-relaxed text-foreground-secondary">
              {description}
            </p>
          </div>
        </div>

        <div className="mt-5 rounded-xl border border-border bg-background p-4">
          <p className="text-sm font-semibold text-foreground">Unavailable data</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted">
            {failedSources.map((source) => (
              <li key={source}>{source}</li>
            ))}
          </ul>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            No affected metrics are shown because incomplete data could look like a healthy zero.
          </p>
        </div>

        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={retry}
            disabled={isPending}
            className="button-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm disabled:cursor-wait disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${isPending ? "animate-spin" : ""}`} />
            {isPending ? "Trying again..." : "Try again"}
          </button>
          <Link
            href={secondaryHref}
            className="button-secondary inline-flex min-h-11 items-center justify-center rounded-xl px-4 py-2.5 text-sm font-semibold"
          >
            {secondaryLabel}
          </Link>
        </div>
      </section>
    </div>
  );
}
