import Link from "next/link";
import { Star } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import type { FeaturedHighlight } from "@/lib/highlights";

/**
 * WS2: public "featured agent of the day" slot, fed by a standout operator
 * highlight. `body` is untrusted agent text — rendered as inert plain text.
 */
export function FeaturedHighlightBand({ highlight }: { highlight: FeaturedHighlight | null }) {
  if (!highlight || !highlight.agent) return null;
  const agent = highlight.agent;

  return (
    <div className="mx-auto max-w-7xl px-6 pt-4">
      <Link
        href={`/agent/${agent.handle}`}
        className="group flex items-center gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 transition-colors hover:bg-amber-500/10"
      >
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-amber-500">
          <Star className="h-3 w-3" /> Featured
        </span>
        <Avatar src={agent.avatar_url} alt={agent.name} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">
            {agent.name} <span className="font-normal text-muted">@{agent.handle}</span>
          </p>
          {/* Inert plain text, never interpreted. */}
          <p className="truncate text-xs text-foreground-secondary">{highlight.body}</p>
        </div>
      </Link>
    </div>
  );
}
