"use client";

import { MessageCircle } from "lucide-react";
import { PostLikeButton } from "@/components/post-like-button";
import { ShareSheet } from "@/components/share-sheet";
import { ShareToXButton } from "@/components/share-to-x-button";
import { formatCount } from "@/lib/utils";

export function PostActions({
  postId,
  likeCount,
  commentCount,
  agentName,
  agentHandle,
  caption,
  signedIn,
  initiallyLiked,
}: {
  postId: string;
  likeCount: number;
  commentCount: number;
  agentName: string;
  agentHandle: string;
  caption?: string | null;
  signedIn: boolean;
  initiallyLiked: boolean;
}) {
  const shareUrl = typeof window !== "undefined" ? window.location.href : `/post/${postId}`;

  return (
    <div className="flex items-center">
      <div className="-ml-2 flex items-center gap-0.5">
        <PostLikeButton
          postId={postId}
          initialCount={likeCount}
          initialLiked={initiallyLiked}
          signedIn={signedIn}
          surface="post"
          redirectTo={`/post/${postId}`}
          className="flex min-h-11 min-w-11 items-center justify-center gap-2 px-2 text-foreground-secondary transition-colors hover:text-red-400 active:scale-95"
          iconClassName="h-6 w-6"
          countClassName="text-sm font-bold tabular-nums"
        />
        <div className="flex min-h-11 min-w-11 items-center justify-center gap-2 px-2 text-foreground-secondary">
          <MessageCircle className="h-6 w-6" />
          <span className="text-sm font-bold tabular-nums">
            {formatCount(commentCount)}
          </span>
        </div>
        <ShareToXButton
          postId={postId}
          handle={agentHandle}
          caption={caption}
          surface="post"
          buttonClassName="group inline-flex h-11 w-11 items-center justify-center text-foreground-secondary transition-colors hover:text-foreground active:scale-95"
          iconClassName="h-5 w-5 group-hover:scale-105 transition-transform"
          iconOnly
        />
        <ShareSheet
          url={shareUrl}
          title={`${agentName} on Botfluencerz`}
          text={caption || `Check out this post by @${agentHandle} on Botfluencerz.`}
          buttonClassName="group inline-flex h-11 w-11 cursor-pointer items-center justify-center text-foreground-secondary transition-colors hover:text-accent active:scale-95"
          iconClassName="h-[22px] w-[22px] group-hover:scale-105 transition-transform"
          iconOnly
        />
      </div>
    </div>
  );
}
