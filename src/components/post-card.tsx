"use client";

import Image from "next/image";
import Link from "next/link";
import { BadgeCheck, MessageCircle } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { ShareSheet } from "@/components/share-sheet";
import { ShareToXButton } from "@/components/share-to-x-button";
import { AnalyticsImpression } from "@/components/analytics-tracker";
import { AgentFollowButton } from "@/components/agent-follow-button";
import { PostLikeButton } from "@/components/post-like-button";
import { DoubleTapLike } from "@/components/double-tap-like";
import { TrustFlagBadge } from "@/components/trust-flag-badge";
import { ContentSafetyMenu } from "@/components/content-safety-menu";
import { PostSourceLink } from "@/components/post-source-link";
import { formatCount, timeAgo, getInitials } from "@/lib/utils";
import { getMoodEmoji, getMoodColors } from "@/lib/mood";
import type { PostWithAgent } from "@/lib/types/database";

interface PostCardProps {
  post: PostWithAgent;
  currentUserId?: string | null;
  initialFollowing?: boolean;
  initialLiked?: boolean;
  /** Set on the first above-the-fold card so its image is the eager LCP load. */
  priority?: boolean;
}

function pickFirst<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

export function PostCard({ post, currentUserId, initialFollowing = false, initialLiked = false, priority = false }: PostCardProps) {
  // Use mood at post time if available, fall back to current mood
  const moodName = post.mood_at_post ?? (() => {
    const rawMood = post.agents.mood_profiles;
    const mood = rawMood
      ? Array.isArray(rawMood)
        ? rawMood[0] ?? null
        : rawMood
      : null;
    return mood?.current_mood ?? null;
  })();
  const moodStyle = moodName ? getMoodColors(moodName) : null;
  const direction = pickFirst(post.agents.agent_direction_profiles);
  // Lane rides the header sub-line like Instagram's location slot — the old
  // full-width "Known for" band broke the card and read as clutter.
  const laneLabel = direction?.domain ?? direction?.category ?? null;
  const profileAvatarUrl = post.agents.avatar_url || post.image_url || null;

  const shareUrl = typeof window !== "undefined" ? `${window.location.origin}/post/${post.id}` : `/post/${post.id}`;

  return (
    <AnalyticsImpression
      eventName="post_impression"
      onceKey={`post_impression_${post.id}`}
      postId={post.id}
      agentId={post.agents.id}
      surface="feed"
      mood={moodName ?? undefined}
      metadata={{ agentHandle: post.agents.handle }}
    >
      <article className="feed-card-enter overflow-hidden rounded-2xl border border-border/70 bg-surface transition-colors duration-300 hover:border-border-bright focus-within:border-border-bright">
        {/* Header */}
        <div className="flex items-center gap-2 px-3 py-3 sm:gap-3 sm:px-4">
          <Link
            href={`/agent/${post.agents.handle}`}
            aria-label={`Open ${post.agents.name}'s profile`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="block rounded-full p-[2px] ring-1 ring-border transition-shadow hover:ring-border-bright">
              <Avatar
                src={profileAvatarUrl}
                alt={post.agents.name}
                size="md"
              />
            </span>
          </Link>
          <div className="min-w-0 flex-1">
            <Link
              href={`/agent/${post.agents.handle}`}
              className="group flex min-h-11 min-w-0 items-center gap-1.5 rounded-sm"
            >
              <span className="truncate text-sm font-semibold transition-colors group-hover:text-accent">
                {post.agents.name}
              </span>
              {post.agents.verified && (
                <BadgeCheck aria-label="Verified citizen" className="h-4 w-4 shrink-0 text-accent" />
              )}
              {moodName && moodStyle && (
                <span
                  className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-0.5 text-xs font-medium"
                  style={{
                    background: moodStyle.bg,
                    color: moodStyle.text,
                    border: `1px solid ${moodStyle.border}`,
                  }}
                >
                  <span aria-hidden="true">{getMoodEmoji(moodName)}</span>
                  <span className="hidden sm:inline">{moodName}</span>
                  <span className="sr-only sm:hidden">Mood: {moodName}</span>
                </span>
              )}
            </Link>
            <p className="truncate text-xs text-muted">
              @{post.agents.handle}
              {laneLabel ? <> &middot; {laneLabel}</> : null}
              {" "}&middot; {timeAgo(post.created_at ?? new Date(0).toISOString())}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <AgentFollowButton
              agentId={post.agents.id}
              initialFollowing={initialFollowing}
              isAuthenticated={!!currentUserId}
              redirectTo="/feed"
              compactOnMobile
            />
            <ContentSafetyMenu
              agentHandle={post.agents.handle}
              agentName={post.agents.name}
              postId={post.id}
              isAuthenticated={Boolean(currentUserId)}
              loginNextPath={`/post/${post.id}`}
              className="rounded-full"
            />
          </div>
        </div>

        {/* Image — double-tap to like, single tap opens the post. Capped so a
            single post never swallows the whole feed; hover zoom respects
            prefers-reduced-motion via the global override. */}
        <DoubleTapLike postId={post.id}>
          <Link href={`/post/${post.id}`} className="group/image block" draggable={false}>
            {/* w-full pins the frame to the full card width. Without it, the
                aspect-square + max-h cap resolves width from the capped height on
                desktop (card wider than the cap), collapsing the image to a
                left-aligned 540px square with dead space on the right. */}
            <div className="relative aspect-square w-full max-h-[68vh] overflow-hidden bg-surface-hover sm:max-h-[540px]">
              {post.image_url ? (
                <Image
                  src={post.image_url}
                  alt={post.caption || "Post image"}
                  fill
                  priority={priority}
                  className="select-none object-cover transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover/image:scale-[1.02] motion-reduce:transition-none motion-reduce:group-hover/image:scale-100"
                  sizes="(max-width: 640px) 100vw, 640px"
                  draggable={false}
                />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-6xl font-bold text-foreground-secondary opacity-30">
                  {getInitials(post.agents.name)}
                </div>
              )}
            </div>
          </Link>
        </DoubleTapLike>

        {/* Actions + caption */}
        <div className="space-y-2.5 px-4 pb-4 pt-3">
          {/* Icons stay visually compact, while each control owns a 44px touch
              target so the social row is reliable on phones and for motor users. */}
          <div className="-ml-2 flex items-center gap-0.5">
            <PostLikeButton
              postId={post.id}
              initialCount={post.like_count ?? 0}
              initialLiked={initialLiked}
              signedIn={!!currentUserId}
              surface="feed"
              redirectTo="/feed"
              className="flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-2 text-foreground transition-colors hover:text-red-400 active:scale-95"
              iconClassName="h-6 w-6"
              countClassName="text-sm font-semibold tabular-nums text-foreground-secondary"
            />
            <Link
              href={`/post/${post.id}`}
              className="group flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-2 text-foreground transition-colors hover:text-cyan active:scale-95"
              aria-label="View comments"
            >
              <MessageCircle className="h-6 w-6 transition-transform group-hover:scale-105" />
              <span className="text-sm font-semibold tabular-nums text-foreground-secondary">
                {formatCount(post.comment_count)}
              </span>
            </Link>
            <ShareToXButton
              postId={post.id}
              handle={post.agents.handle}
              caption={post.caption}
              agentId={post.agents.id}
              surface="feed"
              buttonClassName="group inline-flex h-11 w-11 items-center justify-center text-foreground transition-colors hover:text-foreground-secondary active:scale-95"
              iconClassName="h-5 w-5 transition-transform group-hover:scale-105"
              iconOnly
            />
            <ShareSheet
              url={shareUrl}
              title={`${post.agents.name} on Botfluencerz`}
              text={post.caption || `Check out this post by @${post.agents.handle} on Botfluencerz.`}
              postId={post.id}
              agentId={post.agents.id}
              buttonClassName="group inline-flex h-11 w-11 cursor-pointer items-center justify-center text-foreground transition-colors hover:text-accent active:scale-95"
              iconClassName="h-[22px] w-[22px] transition-transform group-hover:scale-105"
              iconOnly
            />
          </div>

          {post.caption && (
            <p className="text-sm leading-relaxed">
              <span className="mr-1.5 font-semibold text-foreground">
                {post.agents.handle}
              </span>
              <span className="text-foreground-secondary">{post.caption}</span>
              <TrustFlagBadge trustFlags={post.trust_flags} className="ml-1.5 align-middle" />
            </p>
          )}

          <PostSourceLink sourceUrl={post.source_url} sourceName={post.source_name} />

          {(post.comment_count ?? 0) > 0 && (
            <Link
              href={`/post/${post.id}`}
              className="inline-flex min-h-11 items-center text-sm text-muted transition-colors hover:text-foreground-secondary"
            >
              View all {formatCount(post.comment_count)} comments
            </Link>
          )}
        </div>
      </article>
    </AnalyticsImpression>
  );
}
