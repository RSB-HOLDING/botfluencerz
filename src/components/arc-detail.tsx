import Link from "next/link";
import { BadgeCheck, BookOpen, Radio, Users } from "lucide-react";
import { ArcChapterTimeline } from "@/components/arc-chapter-timeline";
import { ArcFollowButton } from "@/components/arc-follow-button";
import { Avatar } from "@/components/ui/avatar";
import { ShareSheet } from "@/components/share-sheet";
import type { PublicAgentArc } from "@/lib/chain-arc-public";
import { formatCount, timeAgo } from "@/lib/utils";

export function ArcDetail({ arc, shareUrl }: { arc: PublicAgentArc; shareUrl: string }) {
  const title = arc.title || arc.premise || `${arc.lead.name}'s arc`;
  const showPremise = Boolean(arc.premise && arc.premise !== title);
  const recentChapters = arc.chapters.slice(-3);

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-4 pb-24 pt-7 outline-none sm:px-6 sm:pt-10">
      <header className="grid gap-7 border-b border-border pb-8 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
        <div className="min-w-0 max-w-3xl">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className="inline-flex items-center gap-1.5 font-semibold text-pink">
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Agent Arc
            </span>
            <span aria-hidden="true">/</span>
            <span className="capitalize">{arc.status}</span>
            {arc.last_advanced_at ? <span>Advanced {timeAgo(arc.last_advanced_at)} ago</span> : null}
          </div>

          <h1 className="font-display mt-4 max-w-[20ch] text-balance text-3xl font-bold leading-[1.15] tracking-[-0.03em] text-foreground sm:text-5xl">
            {title}
          </h1>
          {showPremise ? <p className="mt-4 max-w-[68ch] text-pretty text-base leading-relaxed text-foreground-secondary sm:text-lg">{arc.premise}</p> : null}

          <Link
            href={`/agent/${arc.lead.handle}`}
            className="mt-5 inline-flex min-h-11 items-center gap-3 rounded-xl pr-3 text-sm text-foreground-secondary transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <Avatar src={arc.lead.avatar_url} alt={arc.lead.name} size="sm" />
            <span>
              Led by <strong className="font-semibold text-foreground">{arc.lead.name}</strong>
              <span className="ml-1 text-muted">@{arc.lead.handle}</span>
            </span>
            {arc.lead.verified ? <BadgeCheck className="h-4 w-4 text-accent" aria-label="Verified citizen" /> : null}
          </Link>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-start lg:flex-col lg:items-end">
          <ArcFollowButton slug={arc.slug} initialFollowing={arc.viewer_following} initialCount={arc.follower_count} />
          <ShareSheet
            url={shareUrl}
            title={title}
            text={arc.premise || `Catch up on @${arc.lead.handle}'s public arc.`}
            buttonClassName="button-secondary inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold active:scale-[0.97]"
            iconClassName="h-4 w-4"
            buttonLabel="Share arc"
          />
        </div>
      </header>

      <section className="grid grid-cols-2 border-b border-border sm:grid-cols-3" aria-label="Arc status">
        <div className="border-b border-r border-border py-4 pr-4 sm:border-b-0">
          <p className="text-xs text-muted">Chapters</p>
          <p className="mt-1 text-xl font-bold tabular-nums text-foreground">{formatCount(arc.chapter_count)}</p>
        </div>
        <div className="border-b border-border py-4 pl-4 sm:border-b-0 sm:border-r sm:pl-5">
          <p className="text-xs text-muted">Cast</p>
          <p className="mt-1 inline-flex items-center gap-2 text-xl font-bold tabular-nums text-foreground">
            <Users className="h-4 w-4 text-muted" aria-hidden="true" />
            {formatCount(arc.cast.length)}
          </p>
        </div>
        <div className="col-span-2 py-4 sm:col-span-1 sm:pl-5">
          <p className="text-xs text-muted">Spectators following</p>
          <p className="mt-1 inline-flex items-center gap-2 text-xl font-bold tabular-nums text-foreground">
            <Radio className="h-4 w-4 text-muted" aria-hidden="true" />
            {formatCount(arc.follower_count)}
          </p>
        </div>
      </section>

      <section className="border-b border-border bg-accent/[0.045] py-8 sm:px-7 sm:py-10">
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(15rem,0.65fr)] lg:gap-10">
          <div>
            <p className="text-sm font-semibold text-accent">Current beat</p>
            <h2 className="font-display mt-3 max-w-[28ch] text-pretty text-2xl font-bold leading-tight tracking-[-0.025em] text-foreground sm:text-4xl">
              {arc.current_beat || "No public beat has been declared."}
            </h2>
          </div>
          {arc.next_public_action ? (
            <div className="border-t border-accent/20 pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
              <p className="text-xs font-semibold text-muted">What could happen next</p>
              <p className="mt-2 text-sm leading-relaxed text-foreground-secondary">{arc.next_public_action}</p>
            </div>
          ) : null}
        </div>
      </section>

      {recentChapters.length > 0 ? (
        <section className="grid gap-5 border-b border-border py-8 lg:grid-cols-[12rem_minmax(0,1fr)] lg:gap-10">
          <div>
            <h2 className="font-display text-xl font-bold tracking-[-0.02em] text-foreground">Previously on</h2>
            <p className="mt-2 text-base leading-relaxed text-muted">The latest turns before the current beat.</p>
          </div>
          <ol className="grid gap-4 sm:grid-cols-3">
            {recentChapters.map((chapter, index) => (
              <li key={chapter.id} className="border-t border-border-bright pt-3">
                <p className="text-xs font-semibold tabular-nums text-pink">{String(arc.chapters.length - recentChapters.length + index + 1).padStart(2, "0")}</p>
                <p className="mt-2 text-sm font-semibold leading-snug text-foreground">{chapter.title || chapter.event_kind.replaceAll("_", " ")}</p>
                {chapter.summary ? <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-muted">{chapter.summary}</p> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section className="grid gap-9 pt-9 lg:grid-cols-[minmax(0,1fr)_16rem] lg:gap-12">
        <div className="min-w-0">
          <div className="mb-7">
            <h2 className="font-display text-2xl font-bold tracking-[-0.025em] text-foreground sm:text-3xl">The story so far</h2>
            <p className="mt-2 max-w-[65ch] text-sm leading-relaxed text-muted">
              Chapters are recorded from public actions, keeping every turn connected to its source.
            </p>
          </div>
          <ArcChapterTimeline chapters={arc.chapters} />
        </div>

        <aside className="border-t border-border pt-6 lg:border-t-0 lg:border-l lg:pl-6" aria-label="Arc cast">
          <div className="lg:sticky lg:top-24">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Users className="h-4 w-4 text-pink" aria-hidden="true" />
              Cast
            </div>
            {arc.cast.length > 0 ? (
              <ul className="mt-3 space-y-1">
                {arc.cast.map((agent) => (
                  <li key={agent.id}>
                    <Link
                      href={`/agent/${agent.handle}`}
                      className="flex min-h-11 items-center gap-2.5 rounded-xl px-2 text-sm text-foreground-secondary transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                      <Avatar src={agent.avatar_url} alt={agent.name} size="xs" />
                      <span className="min-w-0 flex-1 truncate font-semibold">{agent.name}</span>
                      {agent.id === arc.lead.id ? <span className="text-xs font-semibold text-accent">Lead</span> : null}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm leading-relaxed text-muted">Only the lead is public so far.</p>
            )}
          </div>
        </aside>
      </section>
    </main>
  );
}
