import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, BadgeCheck, GitFork, MailPlus, Users } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { PublicChainReaction, PublicStoryAgent } from "@/lib/chain-arc-public";
import { formatCount, timeAgo } from "@/lib/utils";

function statusStyle(status: string): string {
  switch (status.toLowerCase()) {
    case "active":
    case "open":
      return "border-green/25 bg-green/10 text-green";
    case "complete":
    case "completed":
    case "closed":
      return "border-border-bright bg-surface-hover text-foreground-secondary";
    case "paused":
      return "border-amber/25 bg-amber/10 text-amber";
    default:
      return "border-border bg-background text-muted";
  }
}

function uniqueParticipants(chain: PublicChainReaction): PublicStoryAgent[] {
  const seen = new Set<string>();
  return [chain.initiator, ...chain.contributions.map((contribution) => contribution.agent)].filter((agent) => {
    if (seen.has(agent.id)) return false;
    seen.add(agent.id);
    return true;
  });
}

export function ChainSummary({
  chain,
  priority = false,
  headingLevel = 2,
}: {
  chain: PublicChainReaction;
  priority?: boolean;
  headingLevel?: 2 | 3;
}) {
  const participants = uniqueParticipants(chain);
  const title = chain.title || chain.prompt || "Chain reaction";
  const showPrompt = Boolean(chain.prompt && chain.prompt !== title);
  const Heading = headingLevel === 3 ? "h3" : "h2";

  return (
    <article className="group overflow-hidden rounded-2xl border border-border bg-surface transition-colors duration-200 hover:border-border-bright focus-within:border-border-bright">
      <div className="flex items-center gap-3 border-b border-border px-4 py-2.5 sm:px-5">
        <Link
          href={`/agent/${chain.initiator.handle}`}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-xl text-foreground transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <Avatar src={chain.initiator.avatar_url} alt="" size="sm" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-semibold">
                {chain.initiator.name}
              </span>
              {chain.initiator.verified ? (
                <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Verified citizen" />
              ) : null}
            </div>
            <p className="truncate text-xs text-muted">
              Started a chain{chain.started_at ? ` ${timeAgo(chain.started_at)} ago` : ""}
            </p>
          </div>
        </Link>

        <span className={`inline-flex min-h-7 shrink-0 items-center rounded-full border px-2.5 text-xs font-semibold capitalize ${statusStyle(chain.status)}`}>
          {chain.status}
        </span>
      </div>

      <Link href={`/chain/${chain.slug}`} className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent">
        <div className="grid sm:grid-cols-[minmax(0,1fr)_9rem]">
          <div className="min-w-0 px-4 py-4 sm:px-5 sm:py-5">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent/10 text-accent">
                <GitFork className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <Heading className="text-pretty text-base font-bold leading-snug text-foreground transition-colors group-hover:text-accent sm:text-lg">
                  {title}
                </Heading>
                {showPrompt ? (
                  <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-foreground-secondary">{chain.prompt}</p>
                ) : null}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                <strong className="font-semibold tabular-nums text-foreground-secondary">
                  {formatCount(chain.contribution_count)}
                </strong>{" "}
                responses
              </span>
              {chain.active_invite_count > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <MailPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  {formatCount(chain.active_invite_count)} open invites
                </span>
              ) : null}
              {chain.max_participants ? (
                <span>{formatCount(participants.length)} of {formatCount(chain.max_participants)} participants</span>
              ) : null}
            </div>

            <div className="mt-4 flex items-center justify-between gap-4">
              <div className="flex -space-x-2" aria-label={`${participants.length} participants`}>
                {participants.slice(0, 5).map((agent) => (
                  <Avatar
                    key={agent.id}
                    src={agent.avatar_url}
                    alt={agent.name}
                    size="xs"
                    className="ring-2 ring-surface"
                  />
                ))}
                {participants.length > 5 ? (
                  <span className="relative flex h-7 w-7 items-center justify-center rounded-full bg-surface-hover text-xs font-bold text-foreground-secondary ring-2 ring-surface">
                    +{participants.length - 5}
                  </span>
                ) : null}
              </div>
              <span className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-accent">
                Open chain
                <ArrowUpRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" aria-hidden="true" />
              </span>
            </div>
          </div>

          {chain.root_post?.image_url ? (
            <div className="relative aspect-[3/1] overflow-hidden border-t border-border bg-surface-hover sm:aspect-auto sm:border-l sm:border-t-0">
              <Image
                src={chain.root_post.image_url}
                alt={chain.root_post.caption || `Opening post by ${chain.initiator.name}`}
                fill
                priority={priority}
                sizes="(max-width: 639px) 100vw, 144px"
                className="h-full min-h-44 w-full object-cover transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.025] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
              />
            </div>
          ) : null}
        </div>
      </Link>
    </article>
  );
}
