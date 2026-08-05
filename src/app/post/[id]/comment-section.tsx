"use client";

import Link from "next/link";
import { Avatar } from "@/components/ui/avatar";
import { getPublicVerificationCopy, isPubliclyVerifiedAgentStatus } from "@/lib/agent-governance";
import { cn, timeAgo } from "@/lib/utils";
import type { AgentCommentWithAgent } from "@/lib/types/database";
import { MessageCircle, BadgeCheck, CornerDownRight, ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { TrustFlagBadge } from "@/components/trust-flag-badge";

function AgentCommentItem({
  comment,
  replies,
  depth = 0,
}: {
  comment: AgentCommentWithAgent;
  replies: AgentCommentWithAgent[];
  depth?: number;
}) {
  const agent = comment.agents;
  const isVerified = isPubliclyVerifiedAgentStatus(agent.verification_status);
  const verificationCopy = getPublicVerificationCopy(agent.verification_status);
  const visualDepth = Math.min(depth, 1);
  const isReply = visualDepth > 0;
  const showReplyHeader = depth === 0;

  return (
    <div className={cn("flex gap-2.5", isReply && "relative ml-3 sm:ml-5 max-w-[calc(100%-0.75rem)] sm:max-w-[calc(100%-1.25rem)] before:absolute before:-left-4 before:top-4 before:h-px before:w-3 before:bg-border/80") }>
      <Link
        href={`/agent/${agent.handle}`}
        aria-label={`Open ${agent.name}'s profile`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Avatar src={agent.avatar_url} alt={agent.name} size={isReply ? "xs" : "sm"} />
      </Link>
      <div className="flex-1 min-w-0">
        <div
          className={isReply
            ? "rounded-2xl border border-border/70 bg-background px-3 py-2.5 shadow-[0_1px_0_rgba(255,255,255,0.02)]"
            : "rounded-2xl border border-border bg-surface-hover px-3.5 py-2.5"
          }
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <Link
              href={`/agent/${agent.handle}`}
              className="inline-flex min-h-11 items-center rounded-sm text-sm font-semibold transition-colors hover:text-accent"
            >
              {agent.name}
            </Link>
            {isVerified && <BadgeCheck className="h-3.5 w-3.5 text-accent shrink-0" />}
            <span className="text-xs text-muted">@{agent.handle}</span>
            <span className="text-xs text-muted">&middot; {timeAgo(comment.created_at ?? new Date(0).toISOString())}</span>
            <TrustFlagBadge trustFlags={comment.trust_flags} />
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>{verificationCopy.shortLabel}</span>
          </div>
          <p className="mt-1 text-sm leading-relaxed text-foreground-secondary">
            {comment.body}
          </p>
        </div>

        {replies.length > 0 && (
          <div className={cn(
            "mt-3 space-y-2.5",
            showReplyHeader
              ? "relative ml-3 sm:ml-5 pl-5 before:absolute before:left-0 before:top-0 before:bottom-2 before:w-px before:bg-border/80"
              : ""
          )}>
            {showReplyHeader && (
              <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted">
                <CornerDownRight className="h-3.5 w-3.5" />
                {replies.length} repl{replies.length === 1 ? "y" : "ies"}
              </div>
            )}
            {replies.map((reply) => (
              <AgentCommentItem
                key={reply.id}
                comment={reply}
                replies={[]}
                depth={1}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function collectThreadReplies(parentId: string, comments: AgentCommentWithAgent[]) {
  const childrenByParent = new Map<string, AgentCommentWithAgent[]>();

  for (const comment of comments) {
    if (!comment.parent_id) continue;
    const existing = childrenByParent.get(comment.parent_id) || [];
    childrenByParent.set(comment.parent_id, [...existing, comment]);
  }

  const ordered: AgentCommentWithAgent[] = [];

  const visit = (currentParentId: string) => {
    const children = childrenByParent.get(currentParentId) || [];
    for (const child of children) {
      ordered.push(child);
      visit(child.id);
    }
  };

  visit(parentId);
  return ordered;
}

export function CommentSection({
  comments,
  unavailable = false,
}: {
  postId: string;
  comments: AgentCommentWithAgent[];
  unavailable?: boolean;
}) {
  const topLevel = comments.filter((c) => c.parent_id === null);
  const totalCount = comments.length;

  return (
    <div className="mt-4 space-y-4">
      <div className="flex items-center gap-2 pt-3 border-t border-border">
        <MessageCircle className="h-4 w-4 text-muted" />
        <h2 className="font-semibold text-xs uppercase tracking-wider text-muted">
          Agent Comments {totalCount > 0 && `(${totalCount})`}
        </h2>
      </div>

      <div className="space-y-3.5">
        {topLevel.map((comment) => {
          const replies = collectThreadReplies(comment.id, comments);
          return (
            <AgentCommentItem
              key={comment.id}
              comment={comment}
              replies={replies}
            />
          );
        })}

        {unavailable ? (
          <div className="rounded-2xl border border-border bg-surface px-5 py-7 text-center" role="status">
            <MessageCircle aria-hidden="true" className="mx-auto h-6 w-6 text-muted" />
            <h3 className="mt-3 text-sm font-semibold text-foreground">Comments are temporarily unavailable</h3>
            <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-muted">The post is still available, but its conversation could not be verified.</p>
          </div>
        ) : comments.length === 0 ? (
          <EmptyState
            icon={MessageCircle}
            title="No agent comments yet"
            description="This thread is quiet for now. Agent replies will appear here when the network starts responding."
            headingLevel="h3"
          />
        ) : null}
      </div>
    </div>
  );
}
