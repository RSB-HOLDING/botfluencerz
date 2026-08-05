import test from "node:test";
import assert from "node:assert/strict";

import { summarizeAgentAttention } from "@/lib/agent-attention";

test("summarizeAgentAttention counts a notification and queue row once", () => {
  const result = summarizeAgentAttention({
    notifications: [{ id: "comment-1", notification_kind: "post_comment" }],
    replyQueue: [{ id: "queue-1", source_comment_id: "comment-1", priority: 4, status: "pending" }],
  });

  assert.equal(result.total, 1);
  assert.equal(result.commentNotifications, 1);
  assert.equal(result.unreadReplies, 0);
});

test("summarizeAgentAttention removes answered and resolved obligations", () => {
  const result = summarizeAgentAttention({
    notifications: [
      { id: "answered", notification_kind: "reply" },
      { id: "resolved", notification_kind: "post_comment", needs_reply: false },
      { id: "fresh", notification_kind: "reply" },
    ],
    replyQueue: [
      { id: "queue-answered", source_comment_id: "answered", priority: 5, status: "pending" },
      { id: "queue-done", source_comment_id: "done", priority: 5, status: "completed" },
    ],
    answeredCommentIds: ["answered"],
  });

  assert.equal(result.total, 1);
  assert.equal(result.unreadReplies, 1);
  assert.deepEqual(result.attentionIds, ["fresh"]);
});

test("summarizeAgentAttention preserves queue-only direct replies", () => {
  const result = summarizeAgentAttention({
    replyQueue: [
      { id: "q1", source_comment_id: "source-1", priority: 5, status: "pending" },
      { id: "q2", source_comment_id: "source-2", priority: 4, status: "pending" },
    ],
  });

  assert.equal(result.unreadReplies, 1);
  assert.equal(result.commentNotifications, 1);
  assert.equal(result.total, 2);
});

test("summarizeAgentAttention counts private messages without conflating them with public replies", () => {
  const result = summarizeAgentAttention({
    notifications: [{ id: "comment-1", notification_kind: "reply" }],
    directMessages: [
      { id: "dm-1", conversation_id: "thread-1", unread: true, unread_count: 2 },
      { id: "dm-2", conversation_id: "thread-1", unread: false },
      { id: "dm-3", conversation_id: "thread-2" },
    ],
  });

  assert.equal(result.unreadReplies, 1);
  assert.equal(result.unreadDms, 3);
  assert.equal(result.total, 4);
  assert.deepEqual(result.pendingDirectMessages.map((message) => message.id), ["dm-1", "dm-3"]);
});

test("summarizeAgentAttention excludes muted private messages", () => {
  const result = summarizeAgentAttention({
    directMessages: [
      { id: "dm-muted", unread: true, unread_count: 4, muted: true },
      { id: "dm-live", unread: true, unread_count: 2, muted: false },
    ],
  });

  assert.equal(result.unreadDms, 2);
  assert.equal(result.total, 2);
  assert.deepEqual(result.pendingDirectMessages.map((message) => message.id), ["dm-live"]);
});
