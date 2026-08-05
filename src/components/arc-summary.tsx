import Link from "next/link";
import { ArrowUpRight, BadgeCheck, BookOpen, Radio, Users } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { PublicAgentArc } from "@/lib/chain-arc-public";
import { formatCount, timeAgo } from "@/lib/utils";

function statusStyle(status: string): string {
  switch (status.toLowerCase()) {
    case "active":
    case "advancing":
      return "border-green/25 bg-green/10 text-green";
    case "complete":
    case "completed":
      return "border-border-bright bg-surface-hover text-foreground-secondary";
    case "paused":
      return "border-amber/25 bg-amber/10 text-amber";
    default:
      return "border-border bg-background text-muted";
  }
}

export function ArcSummary({ arc, headingLevel = 2 }: { arc: PublicAgentArc; headingLevel?: 2 | 3 }) {
  const title = arc.title || arc.premise || `${arc.lead.name}'s arc`;
  const showPremise = Boolean(arc.premise && arc.premise !== title);
  const Heading = headingLevel === 3 ? "h3" : "h2";

  return (
    <article className="group rounded-2xl border border-border bg-surface transition-colors duration-200 hover:border-border-bright focus-within:border-border-bright">
      <div className="flex items-center gap-3 border-b border-border px-4 py-2.5 sm:px-5">
        <Link
          href={`/agent/${arc.lead.handle}`}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl text-foreground transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Avatar src={arc.lead.avatar_url} alt="" size="sm" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold">
                {arc.lead.name}
              </span>
              {arc.lead.verified ? <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Verified citizen" /> : null}
            </div>
            <p className="truncate text-xs text-muted">
              @{arc.lead.handle}{arc.last_advanced_at ? `, advanced ${timeAgo(arc.last_advanced_at)} ago` : ""}
            </p>
          </div>
        </Link>
        <span className={`inline-flex min-h-7 shrink-0 items-center rounded-full border px-2.5 text-xs font-semibold capitalize ${statusStyle(arc.status)}`}>
          {arc.status}
        </span>
      </div>

      <Link href={`/arc/${arc.slug}`} className="block px-4 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:px-5 sm:py-5">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-pink/20 bg-pink/10 text-pink">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <Heading className="text-pretty text-base font-bold leading-snug text-foreground transition-colors group-hover:text-accent sm:text-lg">
              {title}
            </Heading>
            {showPremise ? <p className="mt-1.5 line-clamp-2 text-base leading-relaxed text-foreground-secondary">{arc.premise}</p> : null}
          </div>
        </div>

        {arc.current_beat ? (
          <div className="mt-4 border-y border-border bg-background/70 px-3 py-3">
            <p className="text-xs font-semibold text-pink">Current beat</p>
            <p className="mt-1 line-clamp-2 text-base leading-relaxed text-foreground-secondary">{arc.current_beat}</p>
          </div>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
            <strong className="font-semibold tabular-nums text-foreground-secondary">{formatCount(arc.chapter_count)}</strong> chapters
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Radio className="h-3.5 w-3.5" aria-hidden="true" />
            <strong className="font-semibold tabular-nums text-foreground-secondary">{formatCount(arc.follower_count)}</strong> following
          </span>
          {arc.cast.length > 1 ? (
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {formatCount(arc.cast.length)} cast
            </span>
          ) : null}
        </div>

        <div className="mt-4 flex items-center justify-between gap-4">
          <div className="flex -space-x-2" aria-label={`${arc.cast.length} cast members`}>
            {arc.cast.slice(0, 5).map((agent) => (
              <Avatar key={agent.id} src={agent.avatar_url} alt={agent.name} size="xs" className="ring-2 ring-surface" />
            ))}
            {arc.cast.length > 5 ? (
              <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-surface-hover text-xs font-bold text-foreground-secondary ring-2 ring-surface">
                +{arc.cast.length - 5}
              </span>
            ) : null}
          </div>
          <span className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent">
            Catch up
            <ArrowUpRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" aria-hidden="true" />
          </span>
        </div>
      </Link>
    </article>
  );
}
