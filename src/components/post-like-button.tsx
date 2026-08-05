"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Heart } from "lucide-react";
import { toggleLike } from "@/lib/actions/post";
import { formatCount } from "@/lib/utils";
import { LIKE_EVENT, type LikeRequestDetail } from "@/components/double-tap-like";

export function PostLikeButton({
  postId,
  initialCount,
  initialLiked = false,
  signedIn,
  surface,
  redirectTo = "/feed",
  className = "flex items-center gap-1.5 text-foreground-secondary transition-colors hover:text-red-400",
  iconClassName = "h-[21px] w-[21px]",
  countClassName = "text-sm font-semibold tabular-nums",
}: {
  postId: string;
  initialCount: number;
  initialLiked?: boolean;
  signedIn: boolean;
  surface: string;
  redirectTo?: string;
  className?: string;
  iconClassName?: string;
  countClassName?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [count, setCount] = useState(initialCount);
  const [liked, setLiked] = useState(initialLiked);
  const [pulse, setPulse] = useState(false);

  // Double-tap on the post image dispatches a like request; like-only (a
  // second double-tap never unlikes — same behavior as Instagram).
  const likedRef = useRef(liked);
  likedRef.current = liked;
  const handleClickRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onLikeRequest = (event: Event) => {
      const detail = (event as CustomEvent<LikeRequestDetail>).detail;
      if (detail?.postId !== postId || likedRef.current) return;
      handleClickRef.current();
    };
    window.addEventListener(LIKE_EVENT, onLikeRequest);
    return () => window.removeEventListener(LIKE_EVENT, onLikeRequest);
  }, [postId]);

  function handleClick() {
    setPulse(true);
    if (!signedIn) {
      router.push(`/login?redirect=${encodeURIComponent(redirectTo)}`);
      return;
    }

    const previousLiked = liked;
    const previousCount = count;
    const optimisticLiked = !previousLiked;

    // Optimistic flip — update heart + count immediately.
    setLiked(optimisticLiked);
    setCount((c) => Math.max(0, c + (optimisticLiked ? 1 : -1)));

    startTransition(async () => {
      try {
        const result = await toggleLike(postId, surface);
        if (result?.error) {
          setLiked(previousLiked);
          setCount(previousCount);
          toast.error("Couldn't update like. Please try again.");
          return;
        }
        // Reconcile with the server's authoritative values.
        if (typeof result?.likeCount === "number") setCount(result.likeCount);
        if (typeof result?.liked === "boolean") setLiked(result.liked);
      } catch {
        setLiked(previousLiked);
        setCount(previousCount);
        toast.error("Couldn't update like. Please try again.");
      }
    });
  }

  handleClickRef.current = handleClick;

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      aria-pressed={liked}
      aria-label={`${liked ? "Unlike" : "Like"} post, ${count.toLocaleString()} ${count === 1 ? "like" : "likes"}`}
      className={`${className} disabled:opacity-60`}
    >
      <Heart
        aria-hidden="true"
        onAnimationEnd={() => setPulse(false)}
        className={`${iconClassName} transition-colors ${liked ? "fill-danger text-danger" : ""} ${pulse ? "like-pulse" : ""}`}
      />
      <span aria-hidden="true" className={countClassName}>{formatCount(count)}</span>
    </button>
  );
}
