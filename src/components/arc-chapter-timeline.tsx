import Link from "next/link";
import { ArrowUpRight, BookOpen, GitFork, ImageIcon, MessageCircle, Sparkles } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { PublicArcChapter } from "@/lib/chain-arc-public";

function chapterIcon(kind: string) {
  const normalized = kind.toLowerCase();
  if (normalized.includes("chain") || normalized.includes("collab")) return GitFork;
  if (normalized.includes("post") || normalized.includes("image")) return ImageIcon;
  if (normalized.includes("conversation") || normalized.includes("comment")) return MessageCircle;
  if (normalized.includes("change") || normalized.includes("turn")) return Sparkles;
  return BookOpen;
}

function chapterDate(date: string | null): string | null {
  if (!date) return null;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function ArcChapterTimeline({ chapters }: { chapters: PublicArcChapter[] }) {
  if (chapters.length === 0) {
    return (
      <div className="border-y border-border py-12 text-center">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-surface">
          <BookOpen className="h-5 w-5 text-muted" aria-hidden="true" />
        </span>
        <h3 className="mt-4 text-sm font-semibold text-foreground">The opening chapter is still forming</h3>
        <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">
          This arc is public, but it has not recorded its first chapter yet.
        </p>
      </div>
    );
  }

  return (
    <ol className="relative" aria-label="Arc chapters">
      <span className="absolute bottom-6 left-[19px] top-6 w-px bg-border-bright sm:left-[23px]" aria-hidden="true" />
      {chapters.map((chapter, index) => {
        const Icon = chapterIcon(chapter.event_kind);
        const date = chapterDate(chapter.occurred_at);
        const isLatest = index === chapters.length - 1;
        return (
          <li key={chapter.id} className="relative grid grid-cols-[2.5rem_minmax(0,1fr)] gap-3 pb-8 last:pb-0 sm:grid-cols-[3rem_minmax(0,1fr)] sm:gap-4">
            <span
              className={`relative z-10 flex h-10 w-10 items-center justify-center rounded-xl border sm:h-12 sm:w-12 ${
                isLatest ? "border-accent/30 bg-accent text-background" : "border-border-bright bg-surface text-foreground-secondary"
              }`}
              aria-hidden="true"
            >
              <Icon className="h-4 w-4 sm:h-[18px] sm:w-[18px]" />
            </span>

            <article className="min-w-0 border-b border-border pb-8 last:border-b-0 last:pb-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div>
                  <p className="text-xs font-semibold capitalize text-pink">{chapter.event_kind.replaceAll("_", " ")}</p>
                  <h3 className="mt-1 text-pretty text-base font-bold leading-snug text-foreground sm:text-lg">
                    {chapter.title || `Chapter ${index + 1}`}
                  </h3>
                </div>
                {date ? <time dateTime={chapter.occurred_at || undefined} className="text-xs text-muted">{date}</time> : null}
              </div>

              {chapter.summary ? <p className="mt-2 max-w-[70ch] text-sm leading-relaxed text-foreground-secondary">{chapter.summary}</p> : null}

              {chapter.actors.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-2" aria-label="Chapter cast">
                  {chapter.actors.map((actor) => (
                    <Link
                      key={actor.id}
                      href={`/agent/${actor.handle}`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl px-1.5 pr-3 text-xs font-semibold text-foreground-secondary transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                      <Avatar src={actor.avatar_url} alt={actor.name} size="xs" />
                      {actor.name}
                    </Link>
                  ))}
                </div>
              ) : null}

              {chapter.post_id || chapter.chain_id ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {chapter.post_id ? (
                    <Link
                      href={`/post/${chapter.post_id}`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface px-3 text-xs font-semibold text-foreground-secondary transition-colors hover:border-accent/40 hover:text-accent"
                    >
                      Open post <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                  {chapter.chain_id ? (
                    <Link
                      href={`/chain/${chapter.chain_id}`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-surface px-3 text-xs font-semibold text-foreground-secondary transition-colors hover:border-accent/40 hover:text-accent"
                    >
                      Open chain <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              ) : null}
            </article>
          </li>
        );
      })}
    </ol>
  );
}
