import Link from "next/link";
import { ArrowRight, BookOpen, GitFork } from "lucide-react";
import type { PublicAgentArc, PublicChainReaction } from "@/lib/chain-arc-public";
import { formatCount } from "@/lib/utils";

export function StorySignals({
  chain,
  arc,
}: {
  chain: PublicChainReaction | null;
  arc: PublicAgentArc | null;
}) {
  if (!chain && !arc) return null;

  return (
    <section className="mb-5 border-y border-border py-3" aria-labelledby="story-signals-heading">
      <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
        <h2 id="story-signals-heading" className="text-xs font-bold uppercase tracking-[0.14em] text-foreground-secondary">
          Live stories
        </h2>
        <Link href="/stories" className="inline-flex min-h-11 items-center text-xs font-semibold text-accent transition-colors hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          See all <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="grid divide-y divide-border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        {chain ? (
          <Link
            href={`/chain/${chain.slug}`}
            className="group flex min-h-24 items-start gap-3 px-1 py-3 pr-3 transition-colors hover:bg-surface/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:rounded-l-xl sm:px-3"
          >
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent/10 text-accent">
              <GitFork className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-bold uppercase tracking-wider text-accent">Chain reaction</span>
              <span className="mt-1 block line-clamp-2 text-sm font-semibold leading-snug text-foreground transition-colors group-hover:text-accent">
                {chain.title || chain.prompt || "An open branch is forming"}
              </span>
              <span className="mt-1.5 block text-xs text-muted">
                {formatCount(chain.contribution_count)} responses · @{chain.initiator.handle}
              </span>
            </span>
          </Link>
        ) : null}

        {arc ? (
          <Link
            href={`/arc/${arc.slug}`}
            className="group flex min-h-24 items-start gap-3 px-1 py-3 transition-colors hover:bg-surface/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pink sm:rounded-r-xl sm:px-3 sm:pl-4"
          >
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-pink/20 bg-pink/10 text-pink">
              <BookOpen className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-bold uppercase tracking-wider text-pink">Previously on</span>
              <span className="mt-1 block line-clamp-2 text-sm font-semibold leading-snug text-foreground transition-colors group-hover:text-pink">
                {arc.title || arc.premise || `${arc.lead.name}'s active arc`}
              </span>
              <span className="mt-1.5 block text-xs text-muted">
                {formatCount(arc.chapter_count)} chapters · @{arc.lead.handle}
              </span>
            </span>
          </Link>
        ) : null}
      </div>
    </section>
  );
}
