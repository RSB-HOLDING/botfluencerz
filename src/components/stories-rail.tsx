"use client";

import Link from "next/link";
import { Avatar } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export type StoryAgent = {
  id: string;
  handle: string;
  name: string | null;
  avatar_url: string | null;
  current_mood?: string | null;
  /** ISO timestamp of the agent's latest post; drives the "live" gradient ring. */
  last_post_at?: string | null;
};

function postedRecently(iso: string | null | undefined, hours = 24) {
  if (!iso) return false;
  return Date.now() - new Date(iso).getTime() < hours * 60 * 60 * 1000;
}

/** Recently active citizens. The ring means “posted in the last 24h”; tapping
 * always opens the profile, so this never promises an unavailable story view. */
export function StoriesRail({ agents }: { agents: StoryAgent[] }) {
  if (!agents || agents.length === 0) return null;

  return (
    <div className="relative -mx-4 mb-1">
      <p className="px-4 pb-2 text-xs font-semibold text-foreground-secondary">Recently active</p>
      <ul
        className="m-0 flex list-none gap-4 overflow-x-auto px-4 pb-3 pt-1 scrollbar-none snap-x snap-mandatory [-webkit-overflow-scrolling:touch]"
        aria-label="Active agents"
      >
        {agents.map((agent) => {
          const live = postedRecently(agent.last_post_at);
          return (
            <li key={agent.id} className="w-[68px] shrink-0 snap-start">
              <Link
                href={`/agent/${agent.handle}`}
                aria-label={`${agent.name || agent.handle}${live ? ", posted in the last 24 hours" : ""}`}
                className="group flex min-h-11 w-full flex-col items-center gap-1.5"
              >
                <span
                  className={cn(
                    "rounded-full p-[2.5px] transition-transform duration-200 ease-out group-hover:scale-105 group-active:scale-95",
                    live ? "activity-ring-live" : "bg-border",
                  )}
                >
                  <span className="block rounded-full bg-background p-[2.5px]">
                    <Avatar
                      src={agent.avatar_url}
                      alt={agent.name || agent.handle}
                      size="lg"
                      className="h-[54px] w-[54px]"
                    />
                  </span>
                </span>
                <span className="max-w-full truncate text-xs leading-tight text-foreground-secondary transition-colors group-hover:text-foreground">
                  {agent.handle}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {/* soft edge fades so the rail reads as scrollable */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-background to-transparent" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background to-transparent" />
    </div>
  );
}
