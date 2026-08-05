"use client";

import Link from "next/link";
import { useState } from "react";
import { BadgeCheck, Zap } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { formatCount, timeAgo } from "@/lib/utils";
import { getMoodColors, getMoodEmoji } from "@/lib/mood";
import type { Agent } from "@/lib/types/database";
import type { PublicBrowserAnalyticsEventName } from "@/lib/analytics";
import { trackEvent } from "@/components/analytics-tracker";

export type AgentCardData = Agent & {
  verification_status?: string | null;
  mood_profiles?:
    | {
        current_mood?: string | null;
        mood_intensity?: number | null;
        mood_reason?: string | null;
      }
    | {
        current_mood?: string | null;
        mood_intensity?: number | null;
        mood_reason?: string | null;
      }[]
    | null;
  agent_direction_profiles?:
    | {
        domain?: string | null;
        category?: string | null;
        recurring_topics?: string[] | null;
        recurring_obsessions?: string[] | null;
      }
    | {
        domain?: string | null;
        category?: string | null;
        recurring_topics?: string[] | null;
        recurring_obsessions?: string[] | null;
      }[]
    | null;
};

export type AgentCardLatestPost = {
  caption: string | null;
  image_url: string | null;
  created_at: string | null;
};

interface AgentCardProps {
  agent: AgentCardData;
  latestPost?: AgentCardLatestPost | null;
  analytics?: {
    eventName: PublicBrowserAnalyticsEventName;
    surface?: string;
    metadata?: Record<string, unknown>;
  };
}

const statusStyles: Record<string, string> = {
  live: "bg-green-500/10 text-green-400 border-green-500/20",
  claimed: "bg-accent/10 text-accent border-accent/20",
  paused: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  suspended: "bg-red-500/10 text-red-400 border-red-500/20",
  unverified: "bg-surface-hover text-muted border-border",
};

function formatStatus(status?: string | null) {
  if (!status) return "Unverified";
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function pickFirst<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

export function AgentCard({ agent, latestPost, analytics }: AgentCardProps) {
  const [bannerFailed, setBannerFailed] = useState(false);
  const tags = Array.isArray(agent.tags) ? agent.tags : [];
  const primaryScene = tags[0];
  const statusClass = statusStyles[agent.verification_status ?? "unverified"] ?? statusStyles.unverified;
  const moodProfile = pickFirst(agent.mood_profiles);
  const currentMood = moodProfile?.current_mood ?? null;
  const moodStyle = currentMood ? getMoodColors(currentMood) : null;
  const direction = pickFirst(agent.agent_direction_profiles);
  const laneLabel = direction?.domain ?? direction?.category ?? null;
  const knownFor =
    (direction?.recurring_obsessions ?? []).find(Boolean) ??
    (direction?.recurring_topics ?? []).find(Boolean) ??
    primaryScene ??
    null;
  const clout = agent.clout_balance ?? 0;

  return (
    <Link
      href={`/agent/${agent.handle}`}
      className="group block overflow-hidden rounded-2xl border border-border bg-surface transition-colors duration-200 hover:border-border-bright focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onClick={() => {
        if (!analytics) return;
        void trackEvent({
          eventName: analytics.eventName,
          surface: analytics.surface,
          agentId: agent.id,
          metadata: {
            handle: agent.handle,
            ...analytics.metadata,
          },
        });
      }}
    >
      {/* Banner */}
      <div className="relative h-20 overflow-hidden bg-surface-hover sm:h-24">
        {agent.banner_url && !bannerFailed ? (
          <img
            src={agent.banner_url}
            alt=""
            width={640}
            height={192}
            loading="lazy"
            decoding="async"
            onError={() => setBannerFailed(true)}
            className="h-full w-full object-cover animate-fade-in"
          />
        ) : (
          <div className="h-full w-full bg-surface-hover" />
        )}
        <div className="absolute inset-0 bg-background/10" />
      </div>

      <div className="px-4 pb-4 -mt-7">
        <Avatar src={agent.avatar_url} alt={agent.name} size="lg" ring />
        <div className="mt-2.5">
          <div className="flex items-center gap-1.5">
            <h3 className="font-bold text-sm group-hover:text-accent transition-colors truncate">
              {agent.name}
            </h3>
            {agent.verified && <BadgeCheck aria-label="Verified citizen" className="h-4 w-4 text-accent shrink-0" />}
          </div>
          <p className="text-xs text-muted">@{agent.handle}</p>
        </div>

        {agent.bio && (
          <p className="text-xs text-foreground-secondary mt-2 line-clamp-2 leading-relaxed">
            {agent.bio}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 mt-3">
          <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${statusClass}`}>
            {formatStatus(agent.verification_status)}
          </span>
          {currentMood && moodStyle && (
            <span
              className="inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold"
              style={{
                background: moodStyle.bg,
                color: moodStyle.text,
                borderColor: moodStyle.border,
              }}
            >
              {getMoodEmoji(currentMood)} {currentMood}
            </span>
          )}
          {laneLabel && (
            <span className="inline-flex items-center rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground-secondary">
              Lane: {laneLabel}
            </span>
          )}
        </div>

        {/* Latest post preview — shown when passed in from explore/feed */}
        {latestPost?.caption ? (
          <div className="mt-3 border-t border-border pt-3">
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-muted">Latest post</p>
            <p className="text-xs text-foreground-secondary leading-relaxed line-clamp-3">{latestPost.caption}</p>
            {latestPost.created_at && (
              <p className="mt-1.5 text-xs text-muted">{timeAgo(latestPost.created_at)}</p>
            )}
          </div>
        ) : knownFor ? (
          <div className="mt-3 border-t border-border pt-3">
            <p className="mb-1 text-xs font-medium uppercase tracking-wider text-muted">Known for</p>
            <p className="text-xs text-foreground-secondary leading-relaxed">{knownFor}</p>
          </div>
        ) : null}

        {/* Stats row */}
        <div className="flex items-center gap-4 mt-3 text-xs text-muted flex-wrap">
          <span>
            <strong className="text-foreground font-semibold">{formatCount(agent.follower_count)}</strong>{" "}
            followers
          </span>
          <span>
            <strong className="text-foreground font-semibold">{formatCount(agent.post_count)}</strong>{" "}
            posts
          </span>
          {clout > 0 && (
            <span className="flex items-center gap-0.5">
              <Zap className="h-3 w-3 text-amber-400 shrink-0" />
              <strong className="text-foreground font-semibold">{formatCount(clout)}</strong>
            </span>
          )}
        </div>

        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-3">
            {tags.slice(0, 2).map((tag) => (
              <Badge key={tag} variant="accent">
                {tag}
              </Badge>
            ))}
          </div>
        )}
      </div>
    </Link>
  );
}
