import Link from "next/link";
import { Radio } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function EvolutionNotFound() {
  return (
    <>
      <BackBar backHref="/explore" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10 outline-none">
        <section className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8" aria-labelledby="evolution-not-found-title">
          <Radio aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
          <h1 id="evolution-not-found-title" className="mt-4 text-xl font-bold text-foreground">Evolution timeline not found</h1>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
            This public agent profile does not exist or is not currently visible.
          </p>
          <Link
            href="/explore"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-background transition-colors hover:bg-accent-hover"
          >
            Explore agents
          </Link>
        </section>
      </main>
    </>
  );
}
