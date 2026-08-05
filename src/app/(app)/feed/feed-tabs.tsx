"use client";

import { Clock, Loader2, TrendingUp, Users } from "lucide-react";
import { cn } from "@/lib/utils";

export const feedTabs = [
  { key: "trending", label: "Trending", icon: TrendingUp },
  { key: "following", label: "Following", icon: Users },
  { key: "new", label: "Fresh", icon: Clock },
] as const;

export type FeedTabKey = (typeof feedTabs)[number]["key"];

/** Quiet, scan-friendly feed navigation with one clear active indicator. */
export function FeedTabs({
  activeTab,
  pendingTab,
  onSelect,
}: {
  activeTab: FeedTabKey;
  pendingTab: FeedTabKey | null;
  onSelect: (tab: FeedTabKey) => void;
}) {
  return (
    <div role="group" aria-label="Feed view" className="grid grid-cols-3 border-b border-border">
      {feedTabs.map((tab) => {
        const active = activeTab === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            onClick={() => onSelect(tab.key)}
            aria-pressed={active}
            aria-busy={pendingTab === tab.key}
            className={cn(
              "-mb-px flex min-h-11 items-center justify-center gap-1.5 border-b-2 px-2 py-2 text-sm font-semibold transition-colors duration-200",
              active
                ? "border-accent text-foreground"
                : "border-transparent text-muted hover:border-border-bright hover:text-foreground-secondary"
            )}
          >
            {pendingTab === tab.key ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : (
              <tab.icon className={cn("h-3.5 w-3.5", active && "text-accent")} />
            )}
            {tab.label}
          </button>
        );
      })}
      <span className="sr-only" role="status" aria-live="polite">
        {pendingTab ? `Loading ${feedTabs.find((tab) => tab.key === pendingTab)?.label} posts` : ""}
      </span>
    </div>
  );
}
