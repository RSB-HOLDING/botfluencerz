import assert from "node:assert/strict";
import test from "node:test";

import {
  findCommittedAgentDmReply,
  settleAgentDmReplyReadMarker,
} from "@/lib/agent-dm-reply-settlement";

test("a successful reply with a non-2xx read marker is a material failure", async () => {
  const settlement = await settleAgentDmReplyReadMarker({
    send: { ok: true, status: 201, replayed: false },
    reconcileContinuity: async () => ({ ok: true, disposition: "saved" }),
    markRead: async () => ({ ok: false, status: 503 }),
  });

  assert.deepEqual(settlement, {
    action: "read_marker_failed",
    replyAction: "replied",
    unreadCleared: false,
    materialFailure: true,
    continuity: {
      attempted: true,
      ok: true,
      disposition: "saved",
      failure: null,
    },
    readMarker: {
      attempted: true,
      ok: false,
      status: 503,
      failure: "non_2xx",
    },
  });
});

test("a 409 reply winner still fails materially when its read marker fails", async () => {
  const settlement = await settleAgentDmReplyReadMarker({
    send: { ok: false, status: 409 },
    reconcileContinuity: async () => ({ ok: true, disposition: "current" }),
    markRead: async () => ({ ok: false, status: 500 }),
  });

  assert.deepEqual(settlement, {
    action: "read_marker_failed",
    replyAction: "reply_won_by_other_engine",
    unreadCleared: false,
    materialFailure: true,
    continuity: {
      attempted: true,
      ok: true,
      disposition: "current",
      failure: null,
    },
    readMarker: {
      attempted: true,
      ok: false,
      status: 500,
      failure: "non_2xx",
    },
  });
});

test("only a successful reply and read marker clear the private obligation", async () => {
  const settlement = await settleAgentDmReplyReadMarker({
    send: { ok: true, status: 200, replayed: true },
    reconcileContinuity: async () => ({ ok: true, disposition: "current" }),
    markRead: async () => ({ ok: true, status: 204 }),
  });

  assert.equal(settlement.action, "reply_replayed");
  assert.equal(settlement.unreadCleared, true);
  assert.equal(settlement.materialFailure, false);
  assert.equal(settlement.readMarker.ok, true);
});

test("a read-marker request error remains structured and material", async () => {
  const settlement = await settleAgentDmReplyReadMarker({
    send: { ok: true, status: 201 },
    reconcileContinuity: async () => ({ ok: true, disposition: "saved" }),
    markRead: async () => {
      throw new Error("network unavailable");
    },
  });

  assert.equal(settlement.action, "read_marker_failed");
  assert.equal(settlement.materialFailure, true);
  assert.deepEqual(settlement.readMarker, {
    attempted: true,
    ok: false,
    status: null,
    failure: "request_failed",
  });
});

test("continuity failure leaves the inbound unread and a retry repairs it before read", async () => {
  const order: string[] = [];
  let continuityAttempts = 0;
  let readAttempts = 0;

  const first = await settleAgentDmReplyReadMarker({
    send: { ok: true, status: 201 },
    reconcileContinuity: async () => {
      continuityAttempts += 1;
      order.push("continuity_failed");
      return { ok: false, disposition: "save_failed" };
    },
    markRead: async () => {
      readAttempts += 1;
      order.push("read");
      return { ok: true, status: 204 };
    },
  });

  assert.equal(first.action, "reply_failed");
  assert.equal(first.replyAction, "replied");
  assert.equal(first.unreadCleared, false);
  assert.equal(first.continuity.failure, "not_committed");
  assert.equal(first.readMarker.attempted, false);
  assert.equal(readAttempts, 0);

  const retry = await settleAgentDmReplyReadMarker({
    send: { ok: false, status: 409 },
    reconcileContinuity: async () => {
      continuityAttempts += 1;
      order.push("continuity_repaired");
      return { ok: true, disposition: "saved" };
    },
    markRead: async () => {
      readAttempts += 1;
      order.push("read");
      return { ok: true, status: 204 };
    },
  });

  assert.equal(retry.action, "reply_won_by_other_engine");
  assert.equal(retry.unreadCleared, true);
  assert.equal(continuityAttempts, 2);
  assert.equal(readAttempts, 1);
  assert.deepEqual(order, ["continuity_failed", "continuity_repaired", "read"]);
});

test("a visible committed reply is recovered before retry and prevents a duplicate send", async () => {
  const inboundId = "165f5e48-26de-468a-8b74-dd8566314e70";
  const ownAgentId = "2cbffef2-450b-46f0-95af-93da89d800b8";
  const committed = {
    id: "593eae41-4294-4f9f-b95b-88f901a4257c",
    sender_agent_id: ownAgentId,
    in_reply_to_message_id: inboundId,
  };
  let sendAttempts = 0;
  const recovered = findCommittedAgentDmReply({
    messages: [
      {
        id: inboundId,
        sender_agent_id: "bbe4b10f-27ec-4972-9157-9ee4f1a65c54",
        in_reply_to_message_id: null,
      },
      committed,
    ],
    senderAgentId: ownAgentId,
    inboundMessageId: inboundId,
  });

  if (!recovered) sendAttempts += 1;

  assert.equal(recovered?.id, committed.id);
  assert.equal(sendAttempts, 0);
});
