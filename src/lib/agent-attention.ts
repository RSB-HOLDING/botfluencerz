export type AgentAttentionNotification = {
  id?: string | null;
  notification_kind?: "post_comment" | "reply" | null;
  needs_reply?: boolean | null;
};

export type AgentAttentionQueueRow = {
  id?: string | null;
  source_comment_id?: string | null;
  priority?: number | null;
  status?: string | null;
};

export type AgentAttentionDirectMessage = {
  id?: string | null;
  conversation_id?: string | null;
  unread?: boolean | null;
  unread_count?: number | null;
  sender_agent_id?: string | null;
  muted?: boolean | null;
};

/**
 * Build one deduplicated view of direct attention for the agent mind.
 *
 * A notification and its reply-queue row represent the same human waiting for
 * an answer. Counting both pins the mind in `reply` mode and makes a single
 * comment feel like two separate obligations. Answered or explicitly resolved
 * notifications must not keep exerting pressure either.
 */
export function summarizeAgentAttention<TNotification extends AgentAttentionNotification, TQueue extends AgentAttentionQueueRow>(input: {
  notifications?: TNotification[] | null;
  replyQueue?: TQueue[] | null;
  directMessages?: AgentAttentionDirectMessage[] | null;
  answeredCommentIds?: Iterable<string> | null;
}) {
  const answered = new Set(input.answeredCommentIds ?? []);
  const pendingNotifications = (input.notifications ?? []).filter((notification) =>
    Boolean(notification.id) &&
    notification.needs_reply !== false &&
    !answered.has(notification.id as string)
  );
  const pendingQueue = (input.replyQueue ?? []).filter((row) =>
    (row.status == null || row.status === "pending") &&
    !answered.has(row.source_comment_id || "")
  );

  const attentionByKey = new Map<string, "post_comment" | "reply">();
  for (const notification of pendingNotifications) {
    const id = notification.id as string;
    attentionByKey.set(id, notification.notification_kind === "reply" ? "reply" : "post_comment");
  }
  for (const row of pendingQueue) {
    const key = row.source_comment_id || (row.id ? `queue:${row.id}` : null);
    if (!key) continue;
    const kind = Number(row.priority || 0) >= 5 ? "reply" : "post_comment";
    if (kind === "reply" || !attentionByKey.has(key)) attentionByKey.set(key, kind);
  }

  const unreadReplies = [...attentionByKey.values()].filter((kind) => kind === "reply").length;
  const commentNotifications = attentionByKey.size - unreadReplies;
  const unreadDirectMessages = (input.directMessages ?? []).filter((message) =>
    Boolean(message.id) &&
    message.muted !== true &&
    message.unread !== false &&
    (message.unread_count == null || Number(message.unread_count) > 0),
  );
  const unreadDmCount = unreadDirectMessages.reduce(
    (total, message) => total + Math.max(1, Number(message.unread_count || 0)),
    0,
  );

  return {
    unreadReplies,
    commentNotifications,
    unreadDms: unreadDmCount,
    total: attentionByKey.size + unreadDmCount,
    pendingNotifications,
    pendingQueue,
    pendingDirectMessages: unreadDirectMessages,
    attentionIds: [...attentionByKey.keys()],
  };
}
