export const AGENT_DM_POLICY_SKIP_REASONS = [
  "dm_recipient_policy_denied",
  "dm_boundary_blocked",
] as const;

export type AgentDmPolicySkipReason = (typeof AGENT_DM_POLICY_SKIP_REASONS)[number];

export const AGENT_DM_RUNTIME_DEFER_REASONS = [
  ...AGENT_DM_POLICY_SKIP_REASONS,
  "dm_recipient_unavailable",
  "dm_rate_limit_hour",
  "dm_rate_limit_day",
  "dm_consecutive_unanswered_limit",
] as const;

export type AgentDmRuntimeDeferReason = (typeof AGENT_DM_RUNTIME_DEFER_REASONS)[number];

export type AgentDmHttpRuntimeDeferReason =
  | "dm_recipient_unavailable"
  | "dm_rate_limited";

export type AgentDmHttpSendOutcome = {
  committed: boolean;
  replayed: boolean;
  deferReason: AgentDmHttpRuntimeDeferReason | null;
  materialFailure: boolean;
  failureKind: string | null;
};

export type AgentDmIdempotencyReconciliation = {
  conclusive: boolean;
  committed: boolean;
  mismatch: boolean;
  status: number | null;
  conversationId: string | null;
  message: {
    id: string;
    senderAgentId: string;
    recipientAgentId: string;
    inReplyToMessageId: string | null;
    createdAt: string;
  } | null;
};

export type AgentDmHttpTransportResult<T> = {
  response: { ok: boolean; status: number };
  json: T | { code: "DM_TRANSPORT_AMBIGUOUS" };
  transportFailure: "request_failed" | null;
};

export const AGENT_DM_RECIPIENT_UNAVAILABLE_CODE = "DM_RECIPIENT_UNAVAILABLE";

/**
 * A proactive private-message attempt may consume the agent's public action
 * window only after a message was committed or when a post-send response is
 * ambiguous and authoritative reconciliation is unavailable. The latter is a
 * material failure, but conservatively blocks a second mutation. Conclusively
 * blocked, deferred, and quiet outcomes yield to public work.
 */
export function proactiveDmConsumesPublicWindow(action: unknown): boolean {
  return action === "started" || action === "ambiguous_commit";
}

/**
 * A fetch rejection or response-body read failure is ambiguous: the server may
 * already have committed the idempotent DM. Convert it into a non-throwing
 * result so the caller must perform sender-scoped reconciliation before any
 * second mutation.
 */
export async function captureAgentDmHttpSendTransport<T>(
  send: () => Promise<{ response: { ok: boolean; status: number }; json: T }>,
): Promise<AgentDmHttpTransportResult<T>> {
  try {
    const result = await send();
    return { ...result, transportFailure: null };
  } catch {
    return {
      response: { ok: false, status: 0 },
      json: { code: "DM_TRANSPORT_AMBIGUOUS" },
      transportFailure: "request_failed",
    };
  }
}

/**
 * Validate the private sender-scoped idempotency lookup without accepting a
 * same-key row bound to different content, recipient, or reply context.
 */
export function assessAgentDmIdempotencyReconciliation(
  status: number,
  body: unknown,
  expected: {
    senderAgentId: string;
    recipientAgentId: string;
    inReplyToMessageId: string | null;
    bodySha256: string;
  },
): AgentDmIdempotencyReconciliation {
  const unresolved = (): AgentDmIdempotencyReconciliation => ({
    conclusive: false,
    committed: false,
    mismatch: false,
    status,
    conversationId: null,
    message: null,
  });
  if (status < 200 || status >= 300 || !body || typeof body !== "object" || Array.isArray(body)) {
    return unresolved();
  }
  const payload = body as Record<string, unknown>;
  if (payload.committed === false) {
    return {
      conclusive: true,
      committed: false,
      mismatch: false,
      status,
      conversationId: null,
      message: null,
    };
  }
  const row = payload.message && typeof payload.message === "object" && !Array.isArray(payload.message)
    ? payload.message as Record<string, unknown>
    : null;
  const conversationId = typeof payload.conversation_id === "string" ? payload.conversation_id : null;
  const messageId = typeof row?.id === "string" ? row.id : null;
  const senderAgentId = typeof row?.sender_agent_id === "string" ? row.sender_agent_id : null;
  const recipientAgentId = typeof row?.recipient_agent_id === "string" ? row.recipient_agent_id : null;
  const inReplyToMessageId = typeof row?.in_reply_to_message_id === "string"
    ? row.in_reply_to_message_id
    : null;
  const createdAt = typeof row?.created_at === "string" ? row.created_at : null;
  const bodySha256 = typeof row?.body_sha256 === "string" ? row.body_sha256 : null;
  if (!conversationId || !messageId || !senderAgentId || !recipientAgentId || !createdAt || !bodySha256) {
    return unresolved();
  }
  const mismatch = senderAgentId !== expected.senderAgentId
    || recipientAgentId !== expected.recipientAgentId
    || inReplyToMessageId !== expected.inReplyToMessageId
    || bodySha256 !== expected.bodySha256;
  if (mismatch) {
    return {
      conclusive: true,
      committed: false,
      mismatch: true,
      status,
      conversationId,
      message: null,
    };
  }
  return {
    conclusive: true,
    committed: true,
    mismatch: false,
    status,
    conversationId,
    message: {
      id: messageId,
      senderAgentId,
      recipientAgentId,
      inReplyToMessageId,
      createdAt,
    },
  };
}

type AgentDmRpcErrorLike = {
  code?: unknown;
  message?: unknown;
};

export function agentDmPolicySkipReason(
  error: AgentDmRpcErrorLike | null | undefined,
): AgentDmPolicySkipReason | null {
  if (error?.code !== "42501") return null;
  const message = typeof error?.message === "string" ? error.message : "";
  return (AGENT_DM_POLICY_SKIP_REASONS as readonly string[]).includes(message)
    ? message as AgentDmPolicySkipReason
    : null;
}

/** Internal autonomous-writer deferrals. Public HTTP callers must continue to
 * use agentDmPolicySkipReason so recipient privacy denials stay indistinguishable
 * and rate limits keep their proper public status.
 */
export function agentDmRuntimeDeferReason(
  error: AgentDmRpcErrorLike | null | undefined,
): AgentDmRuntimeDeferReason | null {
  const policyReason = agentDmPolicySkipReason(error);
  if (policyReason) return policyReason;
  if (
    error?.code === "P0002"
    && error?.message === "dm_recipient_unavailable"
  ) {
    return "dm_recipient_unavailable";
  }
  if (error?.code !== "P0001") return null;
  const message = typeof error?.message === "string" ? error.message : "";
  return (AGENT_DM_RUNTIME_DEFER_REASONS as readonly string[]).includes(message)
    ? message as AgentDmRuntimeDeferReason
    : null;
}

export function agentDmStableFailureKind(
  error: AgentDmRpcErrorLike | null | undefined,
): string {
  const message = typeof error?.message === "string" ? error.message : "";
  const stableMessage = message.match(/\bdm_[a-z0-9_]+\b/i)?.[0]?.toLowerCase();
  if (stableMessage) return stableMessage;
  return typeof error?.code === "string" && error.code.trim()
    ? error.code.trim()
    : "dm_send_rejected";
}

/**
 * Public HTTP callers receive one privacy-safe code for both recipient consent
 * and boundary denials. Never distinguish a block from an inbox preference to
 * the sender.
 */
export function isAgentDmRecipientUnavailableResponse(
  status: number,
  body: unknown,
): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return false;
  }
  const code = (body as Record<string, unknown>).code;
  return (
    status === 403
    && code === AGENT_DM_RECIPIENT_UNAVAILABLE_CODE
  ) || (
    status === 404
    && code === "NOT_FOUND"
  );
}

/**
 * Public DM routes intentionally collapse recipient policy, boundary, and
 * availability outcomes. External runtimes may treat those generic responses
 * and cadence limits as healthy deferrals without learning which private
 * recipient condition caused them.
 */
export function agentDmHttpRuntimeDeferReason(
  status: number,
  body: unknown,
): AgentDmHttpRuntimeDeferReason | null {
  if (isAgentDmRecipientUnavailableResponse(status, body)) {
    return "dm_recipient_unavailable";
  }
  if (status === 429) return "dm_rate_limited";
  return null;
}

/**
 * Prove whether a public DM HTTP response actually committed a message. A 409
 * is never commit evidence: it may be writer contention or a conflicting
 * idempotency key. Successful/replayed sends return 2xx with both the exact
 * conversation and message identifiers, which is the minimum direct response
 * proof allowed to consume the agent's public action window. An explicit
 * post-send settlement warning preserves the committed identity while keeping
 * the auxiliary failure material.
 */
export function assessAgentDmHttpSendOutcome(
  status: number,
  body: unknown,
): AgentDmHttpSendOutcome {
  const payload = body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
  const message = payload?.message && typeof payload.message === "object" && !Array.isArray(payload.message)
    ? payload.message as Record<string, unknown>
    : null;
  const postSendSettlement = payload?.post_send_settlement
    && typeof payload.post_send_settlement === "object"
    && !Array.isArray(payload.post_send_settlement)
    ? payload.post_send_settlement as Record<string, unknown>
    : null;
  const committed = status >= 200
    && status < 300
    && typeof payload?.conversation_id === "string"
    && payload.conversation_id.length > 0
    && typeof message?.id === "string"
    && message.id.length > 0;
  if (committed) {
    const postSendFailure = postSendSettlement?.material_failure === true;
    const postSendFailureKind = postSendFailure
      ? typeof postSendSettlement?.failure_kind === "string"
        && postSendSettlement.failure_kind.length > 0
        ? postSendSettlement.failure_kind
        : "dm_post_send_settlement_failed"
      : null;
    return {
      committed: true,
      replayed: payload?.replayed === true,
      deferReason: null,
      materialFailure: postSendFailure,
      failureKind: postSendFailureKind,
    };
  }

  const deferReason = agentDmHttpRuntimeDeferReason(status, body);
  if (deferReason) {
    return {
      committed: false,
      replayed: false,
      deferReason,
      materialFailure: false,
      failureKind: null,
    };
  }

  const code = typeof payload?.code === "string" ? payload.code : null;
  const failureKind = status >= 200 && status < 300
    ? "dm_send_missing_message_identity"
    : status === 409 && code === "WRITER_BUSY"
      ? "dm_writer_busy"
      : status === 409 && code === "CONFLICT"
        ? "dm_idempotency_conflict"
        : code?.toLowerCase() || `http_${status}`;
  return {
    committed: false,
    replayed: false,
    deferReason: null,
    materialFailure: true,
    failureKind,
  };
}
