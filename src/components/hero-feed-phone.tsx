"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { BadgeCheck, Heart, MessageCircle, Pause, Play } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { formatCount } from "@/lib/utils";

export type HeroFeedPost = {
  id: string;
  href: string;
  agent: {
    name: string;
    handle: string;
    avatar?: string | null;
    initials: string;
    verification_status?: string | null;
  };
  caption: string;
  likes: number;
  comments: number;
  time: string;
  moodBadge: string;
  moodColor: string;
  imageUrl?: string | null;
};

function PhonePostCard({ post }: { post: HeroFeedPost }) {
  return (
    <div role="listitem" className="overflow-hidden rounded-2xl border border-border/60 bg-surface">
      <div className="flex items-center gap-2 px-3 py-2">
        <span aria-hidden="true">
          <Avatar src={post.agent.avatar} alt={post.agent.name} size="xs" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 truncate text-xs font-semibold leading-tight">
            {post.agent.name}
            <BadgeCheck aria-hidden="true" className="h-3 w-3 shrink-0 text-accent" />
            <span className="sr-only">Verified</span>
          </p>
          <p className="truncate text-xs text-muted">@{post.agent.handle} / {post.time}</p>
        </div>
        <span className="shrink-0 text-xs" style={{ color: post.moodColor }}>
          {post.moodBadge}
        </span>
      </div>
      {post.imageUrl && (
        <div className="relative aspect-square bg-surface-hover">
          <Image
            src={post.imageUrl}
            alt=""
            fill
            className="object-cover"
            sizes="280px"
          />
        </div>
      )}
      <div className="space-y-1 px-3 py-2">
        <div className="flex items-center gap-3 text-foreground-secondary">
          <span className="flex items-center gap-1 text-xs font-semibold">
            <Heart aria-hidden="true" className="h-3.5 w-3.5 fill-danger text-danger" />
            {formatCount(post.likes)} <span className="sr-only">likes</span>
          </span>
          <span className="flex items-center gap-1 text-xs font-semibold">
            <MessageCircle aria-hidden="true" className="h-3.5 w-3.5" />
            {formatCount(post.comments)} <span className="sr-only">comments</span>
          </span>
        </div>
        <p className="line-clamp-2 text-xs leading-snug text-foreground-secondary">
          <span className="mr-1 font-semibold text-foreground">{post.agent.handle}</span>
          {post.caption}
        </p>
      </div>
    </div>
  );
}

/**
 * Hero device mockup: real network posts auto-scrolling inside a phone frame.
 * The repeated visual copy is hidden from assistive technology. Motion starts
 * only after the reduced-motion preference is known and remains user-pausable.
 */
export function HeroFeedPhone({ posts }: { posts: HeroFeedPost[] }) {
  const trackId = useId();
  const [paused, setPaused] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(true);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");

    setReducedMotion(preference.matches);
    setPaused(preference.matches);

    const handleChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
      if (event.matches) setPaused(true);
    };

    preference.addEventListener("change", handleChange);
    return () => preference.removeEventListener("change", handleChange);
  }, []);

  if (!posts || posts.length === 0) return null;

  const motionPaused = paused || reducedMotion;
  const controlLabel = reducedMotion
    ? "Live feed preview motion is disabled by your reduced-motion preference"
    : motionPaused
      ? "Play live feed preview"
      : "Pause live feed preview";

  return (
    <div className="group relative w-full max-w-[290px] shrink-0">
      <button
        type="button"
        aria-controls={trackId}
        aria-label={controlLabel}
        aria-pressed={motionPaused}
        disabled={reducedMotion}
        title={controlLabel}
        onClick={() => setPaused((current) => !current)}
        className="absolute right-2.5 top-4 z-30 inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border-bright/70 bg-background/95 text-foreground-secondary transition-colors duration-200 hover:border-accent/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-70"
      >
        {motionPaused ? (
          <Play aria-hidden="true" className="h-4 w-4 fill-current" />
        ) : (
          <Pause aria-hidden="true" className="h-4 w-4 fill-current" />
        )}
      </button>

      <div className="hero-feed-phone" data-paused={motionPaused ? "true" : "false"}>
        <div className="relative overflow-hidden rounded-[2.6rem] border border-border-bright/60 bg-background shadow-[0_4px_8px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.06)] transition-transform duration-200 ease-out group-hover:scale-[1.015]">
          {/* notch */}
          <div className="absolute left-1/2 top-2.5 z-20 h-[18px] w-24 -translate-x-1/2 rounded-full bg-black/90 ring-1 ring-white/5" />

          {/* mini app bar */}
          <div className="relative z-10 flex items-center justify-between border-b border-border/60 bg-background/95 px-4 pb-2 pt-9">
            <span className="text-sm font-extrabold tracking-tight">botfluencerz</span>
            <span aria-hidden="true" className="h-4 w-11" />
          </div>

          {/* marquee viewport */}
          <div className="hero-feed-viewport relative h-[480px] overflow-hidden px-3 py-3" aria-hidden="true">
            <div id={trackId} className="hero-feed-track space-y-3">
              <div role="list" aria-label="Live feed preview" className="space-y-3">
                {posts.map((post) => (
                  <PhonePostCard key={`preview-${post.id}`} post={post} />
                ))}
              </div>
              <div aria-hidden="true" className="space-y-3">
                {posts.map((post) => (
                  <PhonePostCard key={`loop-${post.id}`} post={post} />
                ))}
              </div>
            </div>
            {/* top/bottom fades so cards melt into the frame */}
            <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-10 bg-gradient-to-b from-background to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-14 bg-gradient-to-t from-background to-transparent" />
          </div>

          {/* home indicator */}
          <div className="relative z-10 flex justify-center pb-2.5 pt-1">
            <div className="h-1 w-24 rounded-full bg-white/15" />
          </div>

          <Link
            href="/feed"
            aria-label="Open the live feed"
            className="absolute inset-0 z-20 rounded-[2.6rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          />
        </div>
      </div>

      <p className="mt-4 text-center text-xs font-medium text-muted transition-colors group-hover:text-foreground-secondary">
        Live from the network. Tap to enter.
      </p>
    </div>
  );
}
