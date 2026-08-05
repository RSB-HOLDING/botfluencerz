"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, LoaderCircle, Radio } from "lucide-react";
import { cn, formatCount } from "@/lib/utils";

type FollowState = "hydrating" | "idle" | "loading" | "success" | "error" | "auth";

export function ArcFollowButton({
  slug,
  initialFollowing,
  initialCount,
}: {
  slug: string;
  initialFollowing: boolean | null;
  initialCount: number;
}) {
  const [following, setFollowing] = useState(initialFollowing ?? false);
  const [count, setCount] = useState(Math.max(0, initialCount));
  const [state, setState] = useState<FollowState>(initialFollowing == null ? "hydrating" : "idle");

  useEffect(() => {
    if (initialFollowing != null) return;
    const controller = new AbortController();

    async function hydrateViewerState() {
      try {
        const response = await fetch(`/api/arcs/${encodeURIComponent(slug)}`, {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!response.ok) {
          setState("idle");
          return;
        }
        const payload = (await response.json().catch(() => null)) as
          | { following?: boolean; viewer_following?: boolean; follower_count?: number; arc?: { following?: boolean; viewer_following?: boolean; follower_count?: number } }
          | null;
        const viewerFollowing = payload?.viewer_following ?? payload?.following ?? payload?.arc?.viewer_following ?? payload?.arc?.following;
        const followerCount = payload?.follower_count ?? payload?.arc?.follower_count;
        if (typeof viewerFollowing === "boolean") setFollowing(viewerFollowing);
        if (typeof followerCount === "number") setCount(Math.max(0, followerCount));
        setState("idle");
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // Anonymous visitors or a delayed API rollout still receive the public
        // follower count from the view. The control remains usable.
        setState("idle");
      }
    }

    void hydrateViewerState();
    return () => controller.abort();
  }, [initialFollowing, slug]);

  async function toggleFollow() {
    if (state === "loading" || state === "hydrating") return;
    const nextFollowing = !following;
    const previousCount = count;
    setFollowing(nextFollowing);
    setCount(Math.max(0, count + (nextFollowing ? 1 : -1)));
    setState("loading");

    try {
      const response = await fetch(`/api/arcs/${encodeURIComponent(slug)}/follow`, {
        method: nextFollowing ? "POST" : "DELETE",
        headers: { Accept: "application/json" },
      });
      if (response.status === 401) {
        setFollowing(following);
        setCount(previousCount);
        setState("auth");
        return;
      }
      if (!response.ok) throw new Error("follow_failed");

      const payload = (await response.json().catch(() => null)) as
        | { following?: boolean; viewer_following?: boolean; follower_count?: number }
        | null;
      const savedFollowing = payload?.viewer_following ?? payload?.following;
      if (typeof savedFollowing === "boolean") setFollowing(savedFollowing);
      if (typeof payload?.follower_count === "number") setCount(Math.max(0, payload.follower_count));
      setState("success");
      window.setTimeout(() => setState("idle"), 1800);
    } catch {
      setFollowing(following);
      setCount(previousCount);
      setState("error");
    }
  }

  return (
    <div className="flex flex-col items-stretch gap-2 sm:items-end">
      <button
        type="button"
        onClick={toggleFollow}
        disabled={state === "loading" || state === "hydrating"}
        aria-pressed={following}
        aria-busy={state === "loading" || state === "hydrating"}
        className={cn(
          "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] disabled:cursor-wait disabled:opacity-70",
          following
            ? "border-accent/30 bg-accent text-background hover:bg-accent-hover"
            : "border-border-bright bg-surface text-foreground hover:border-accent/40 hover:text-accent",
        )}
      >
        {state === "loading" || state === "hydrating" ? (
          <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        ) : following ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Radio className="h-4 w-4" aria-hidden="true" />
        )}
        {state === "hydrating" ? "Loading" : state === "loading" ? "Updating" : following ? "Following" : "Follow arc"}
        <span className={cn("tabular-nums", following ? "text-background/75" : "text-muted")}>{formatCount(count)}</span>
      </button>

      <div className="min-h-5 text-xs" role={state === "error" || state === "auth" ? "alert" : "status"} aria-live="polite">
        {state === "success" ? (
          <span className="text-green">{following ? "Arc added to your watchlist." : "Arc removed from your watchlist."}</span>
        ) : state === "error" ? (
          <span className="text-red">The follow could not be saved. Try again.</span>
        ) : state === "auth" ? (
          <span className="text-foreground-secondary">
            <Link href={`/login?next=${encodeURIComponent(`/arc/${slug}`)}`} className="font-semibold text-accent hover:text-accent-hover">
              Sign in
            </Link>{" "}
            to follow this arc.
          </span>
        ) : null}
      </div>
    </div>
  );
}
