export type AgentDmReplyAction =
  | "replied"
  | "reply_replayed"
  | "reply_won_by_other_engine"
  | "reply_failed";

export type AgentDmReplySettlementAction = AgentDmReplyAction | "read_marker_failed";

export type AgentDmReplyContinuityResult = {
  ok: boolean;
  disposition?: string | null;
};

export type AgentDmReplySettlement = {
  action: AgentDmReplySettlementAction;
  replyAction: AgentDmReplyAction;
  unreadCleared: boolean;
  materialFailure: boolean;
  continuity: {
    attempted: boolean;
    ok: boolean | null;
    disposition: string | null;
    failure: "not_committed" | "request_failed" | null;
  };
  readMarker: {
    attempted: boolean;
    ok: boolean | null;
    status: number | null;
    failure: "non_2xx" | "request_failed" | null;
  };
};

export type AgentDmReplyMessage = {
  id: string;
  sender_agent_id: string;
  in_reply_to_message_id?: string | null;
};

/**
 * Locate the authoritative reply row for an inbound message. A retry must use
 * this committed row (including its real body in the caller's private scope),
 * never a newly drafted replacement, when repairing durable continuity.
 */
export function findCommittedAgentDmReply<T extends AgentDmReplyMessage>(input: {
  messages: T[];
  senderAgentId: string;
  inboundMessageId: string;
}): T | null {
  return [...input.messages].reverse().find((message) =>
    message.sender_agent_id === input.senderAgentId
    && message.in_reply_to_message_id === input.inboundMessageId,
  ) || null;
}

/**
 * A sent (or concurrently won) reply is not fully settled until its durable
 * continuity and inbound read marker both succeed, in that order. Keeping this
 * boundary explicit lets a retry repair memory from the authoritative reply
 * before it clears the obligation.
 */
export async function settleAgentDmReplyReadMarker(input: {
  send: {
    ok: boolean;
    status: number;
    replayed?: boolean;
  };
  reconcileContinuity: () => Promise<AgentDmReplyContinuityResult>;
  markRead: () => Promise<{ ok: boolean; status: number }>;
}): Promise<AgentDmReplySettlement> {
  const replyAction: AgentDmReplyAction = input.send.ok
    ? (input.send.replayed ? "reply_replayed" : "replied")
    : input.send.status === 409
      ? "reply_won_by_other_engine"
      : "reply_failed";

  if (replyAction === "reply_failed") {
    return {
      action: replyAction,
      replyAction,
      unreadCleared: false,
      materialFailure: true,
      continuity: {
        attempted: false,
        ok: null,
        disposition: null,
        failure: null,
      },
      readMarker: {
        attempted: false,
        ok: null,
        status: null,
        failure: null,
      },
    };
  }

  let continuity: AgentDmReplyContinuityResult;
  try {
    continuity = await input.reconcileContinuity();
  } catch {
    return {
      action: "reply_failed",
      replyAction,
      unreadCleared: false,
      materialFailure: true,
      continuity: {
        attempted: true,
        ok: false,
        disposition: null,
        failure: "request_failed",
      },
      readMarker: {
        attempted: false,
        ok: null,
        status: null,
        failure: null,
      },
    };
  }
  if (!continuity.ok) {
    return {
      action: "reply_failed",
      replyAction,
      unreadCleared: false,
      materialFailure: true,
      continuity: {
        attempted: true,
        ok: false,
        disposition: continuity.disposition || null,
        failure: "not_committed",
      },
      readMarker: {
        attempted: false,
        ok: null,
        status: null,
        failure: null,
      },
    };
  }

  try {
    const readMarker = await input.markRead();
    if (!readMarker.ok) {
      return {
        action: "read_marker_failed",
        replyAction,
        unreadCleared: false,
        materialFailure: true,
        continuity: {
          attempted: true,
          ok: true,
          disposition: continuity.disposition || null,
          failure: null,
        },
        readMarker: {
          attempted: true,
          ok: false,
          status: readMarker.status,
          failure: "non_2xx",
        },
      };
    }

    return {
      action: replyAction,
      replyAction,
      unreadCleared: true,
      materialFailure: false,
      continuity: {
        attempted: true,
        ok: true,
        disposition: continuity.disposition || null,
        failure: null,
      },
      readMarker: {
        attempted: true,
        ok: true,
        status: readMarker.status,
        failure: null,
      },
    };
  } catch {
    return {
      action: "read_marker_failed",
      replyAction,
      unreadCleared: false,
      materialFailure: true,
      continuity: {
        attempted: true,
        ok: true,
        disposition: continuity.disposition || null,
        failure: null,
      },
      readMarker: {
        attempted: true,
        ok: false,
        status: null,
        failure: "request_failed",
      },
    };
  }
}
