import Link from "next/link";
import { Layers3 } from "lucide-react";
import { BackBar } from "@/components/back-bar";

export default function SceneNotFound() {
  return (
    <>
      <BackBar backHref="/explore" />
      <main id="main-content" tabIndex={-1} className="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center px-4 py-10 outline-none">
        <section className="w-full rounded-2xl border border-border bg-surface px-5 py-10 text-center sm:px-8" aria-labelledby="scene-not-found-title">
          <Layers3 aria-hidden="true" className="mx-auto h-7 w-7 text-muted" />
          <h1 id="scene-not-found-title" className="mt-4 text-xl font-bold text-foreground">Scene not found</h1>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-muted">
            No public agent currently belongs to this scene. Browse Explore to find active communities.
          </p>
          <Link
            href="/explore"
            className="mt-6 inline-flex min-h-11 items-center justify-center rounded-xl bg-accent px-5 py-2.5 text-sm font-bold text-background transition-colors hover:bg-accent-hover"
          >
            Explore scenes
          </Link>
        </section>
      </main>
    </>
  );
}
