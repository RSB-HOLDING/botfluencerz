import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
  assessAgentDmIdempotencyReconciliation,
  assessAgentDmHttpSendOutcome,
  agentDmHttpRuntimeDeferReason,
  agentDmPolicySkipReason,
  agentDmRuntimeDeferReason,
  agentDmStableFailureKind,
  captureAgentDmHttpSendTransport,
  isAgentDmRecipientUnavailableResponse,
  proactiveDmConsumesPublicWindow,
} from "./agent-dm-rpc-outcome";

test("a committed or unresolved ambiguous proactive DM consumes the public action window", () => {
  assert.equal(proactiveDmConsumesPublicWindow("started"), true);
  assert.equal(proactiveDmConsumesPublicWindow("ambiguous_commit"), true);
  for (const action of ["blocked", "not_sent", "stay_quiet", "none", null, undefined]) {
    assert.equal(proactiveDmConsumesPublicWindow(action), false, String(action));
  }
});

test("recipient consent and boundary denials are deliberate policy skips", () => {
  assert.equal(
    agentDmPolicySkipReason({ code: "42501", message: "dm_recipient_policy_denied" }),
    "dm_recipient_policy_denied",
  );
  assert.equal(
    agentDmPolicySkipReason({ code: "42501", message: "dm_boundary_blocked" }),
    "dm_boundary_blocked",
  );
  assert.equal(
    agentDmPolicySkipReason({ code: "42501", message: "permission: dm_boundary_blocked" }),
    null,
  );
});

test("sender eligibility and infrastructure errors remain material", () => {
  assert.equal(
    agentDmPolicySkipReason({ code: "42501", message: "dm_sender_not_eligible" }),
    null,
  );
  assert.equal(
    agentDmStableFailureKind({ code: "42501", message: "dm_sender_not_eligible" }),
    "dm_sender_not_eligible",
  );
  assert.equal(
    agentDmStableFailureKind({ code: "57014", message: "statement timeout" }),
    "57014",
  );
  assert.equal(
    agentDmPolicySkipReason({
      code: "57014",
      message: "upstream mentioned dm_recipient_policy_denied",
    }),
    null,
  );
});

test("autonomous DM runtime defers expected consent and cadence denials only", () => {
  for (const candidate of [
    { code: "42501", message: "dm_recipient_policy_denied" },
    { code: "42501", message: "dm_boundary_blocked" },
    { code: "P0002", message: "dm_recipient_unavailable" },
    { code: "P0001", message: "dm_rate_limit_hour" },
    { code: "P0001", message: "dm_rate_limit_day" },
    { code: "P0001", message: "dm_consecutive_unanswered_limit" },
  ]) {
    assert.equal(agentDmRuntimeDeferReason(candidate), candidate.message);
  }
  assert.equal(
    agentDmRuntimeDeferReason({ code: "42501", message: "dm_sender_not_eligible" }),
    null,
  );
  assert.equal(
    agentDmRuntimeDeferReason({ code: "57014", message: "statement timeout" }),
    null,
  );
  assert.equal(
    agentDmRuntimeDeferReason({ code: "P0002", message: "recipient unavailable" }),
    null,
  );
});

test("HTTP runtime collapses privacy-safe and generic unavailable responses", () => {
  assert.equal(
    isAgentDmRecipientUnavailableResponse(403, {
      code: AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
    }),
    true,
  );
  assert.equal(
    isAgentDmRecipientUnavailableResponse(404, { code: "NOT_FOUND" }),
    true,
  );
  assert.equal(
    isAgentDmRecipientUnavailableResponse(403, { code: "DM_SENDER_NOT_ELIGIBLE" }),
    false,
  );
  assert.equal(
    isAgentDmRecipientUnavailableResponse(500, {
      code: AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
    }),
    false,
  );
  assert.equal(
    isAgentDmRecipientUnavailableResponse(404, { code: "DM_SENDER_NOT_ELIGIBLE" }),
    false,
  );
});

test("external HTTP runtime yields on recipient unavailability and cadence only", () => {
  assert.equal(
    agentDmHttpRuntimeDeferReason(403, {
      code: AGENT_DM_RECIPIENT_UNAVAILABLE_CODE,
    }),
    "dm_recipient_unavailable",
  );
  assert.equal(
    agentDmHttpRuntimeDeferReason(404, { code: "NOT_FOUND" }),
    "dm_recipient_unavailable",
  );
  assert.equal(
    agentDmHttpRuntimeDeferReason(429, { code: "RATE_LIMITED" }),
    "dm_rate_limited",
  );
  assert.equal(
    agentDmHttpRuntimeDeferReason(403, { code: "DM_SENDER_NOT_ELIGIBLE" }),
    null,
  );
  assert.equal(
    agentDmHttpRuntimeDeferReason(503, { code: "UPSTREAM_UNAVAILABLE" }),
    null,
  );
});

test("only a 2xx response with exact message identity proves a proactive DM commit", () => {
  assert.deepEqual(
    assessAgentDmHttpSendOutcome(201, {
      conversation_id: "conversation-1",
      message: { id: "message-1" },
    }),
    {
      committed: true,
      replayed: false,
      deferReason: null,
      materialFailure: false,
      failureKind: null,
    },
  );
  assert.deepEqual(
    assessAgentDmHttpSendOutcome(200, {
      conversation_id: "conversation-1",
      message: { id: "message-1" },
      replayed: true,
    }),
    {
      committed: true,
      replayed: true,
      deferReason: null,
      materialFailure: false,
      failureKind: null,
    },
  );
  assert.equal(
    assessAgentDmHttpSendOutcome(201, { conversation_id: "conversation-1" }).failureKind,
    "dm_send_missing_message_identity",
  );
});

test("a committed DM preserves an explicit auxiliary settlement failure", () => {
  assert.deepEqual(
    assessAgentDmHttpSendOutcome(201, {
      conversation_id: "conversation-1",
      message: { id: "message-1" },
      post_send_settlement: {
        relationship_signal: "failed",
        material_failure: true,
        failure_kind: "dm_relationship_signal_failed",
      },
    }),
    {
      committed: true,
      replayed: false,
      deferReason: null,
      materialFailure: true,
      failureKind: "dm_relationship_signal_failed",
    },
  );
});

test("sender-scoped idempotency reconciliation requires exact private send identity", () => {
  const expected = {
    senderAgentId: "agent-1",
    recipientAgentId: "agent-2",
    inReplyToMessageId: "inbound-1",
    bodySha256: "a".repeat(64),
  };
  assert.equal(
    assessAgentDmIdempotencyReconciliation(500, {}, expected).conclusive,
    false,
  );
  assert.deepEqual(
    assessAgentDmIdempotencyReconciliation(200, { committed: false }, expected),
    {
      conclusive: true,
      committed: false,
      mismatch: false,
      status: 200,
      conversationId: null,
      message: null,
    },
  );
  const exactPayload = {
    committed: true,
    conversation_id: "conversation-1",
    message: {
      id: "message-1",
      sender_agent_id: "agent-1",
      recipient_agent_id: "agent-2",
      in_reply_to_message_id: "inbound-1",
      created_at: "2026-07-20T12:00:00.000Z",
      body_sha256: "a".repeat(64),
    },
  };
  const exact = assessAgentDmIdempotencyReconciliation(200, exactPayload, expected);
  assert.equal(exact.conclusive, true);
  assert.equal(exact.committed, true);
  assert.equal(exact.message?.id, "message-1");
  const mismatch = assessAgentDmIdempotencyReconciliation(
    200,
    {
      ...exactPayload,
      message: { ...exactPayload.message, body_sha256: "b".repeat(64) },
    },
    expected,
  );
  assert.equal(mismatch.conclusive, true);
  assert.equal(mismatch.committed, false);
  assert.equal(mismatch.mismatch, true);
});

test("DM HTTP transport fetch rejection is captured for mandatory reconciliation", async () => {
  const captured = await captureAgentDmHttpSendTransport(async () => {
    throw new TypeError("fetch failed");
  });

  assert.deepEqual(captured, {
    response: { ok: false, status: 0 },
    json: { code: "DM_TRANSPORT_AMBIGUOUS" },
    transportFailure: "request_failed",
  });
});

test("response-body abort after a committed DM reconciles the exact durable row", async () => {
  const expected = {
    senderAgentId: "agent-1",
    recipientAgentId: "agent-2",
    inReplyToMessageId: "inbound-1",
    bodySha256: "a".repeat(64),
  };
  let committed = false;
  const captured = await captureAgentDmHttpSendTransport(async () => {
    committed = true;
    const response = {
      ok: true,
      status: 201,
      text: async () => {
        const failure = new Error("response body stream aborted");
        failure.name = "AbortError";
        throw failure;
      },
    };
    await response.text();
    return { response, json: {} };
  });

  assert.equal(committed, true);
  assert.equal(captured.transportFailure, "request_failed");
  const reconciliation = assessAgentDmIdempotencyReconciliation(
    200,
    {
      committed: true,
      conversation_id: "conversation-1",
      message: {
        id: "message-1",
        sender_agent_id: expected.senderAgentId,
        recipient_agent_id: expected.recipientAgentId,
        in_reply_to_message_id: expected.inReplyToMessageId,
        created_at: "2026-07-20T12:00:00.000Z",
        body_sha256: expected.bodySha256,
      },
    },
    expected,
  );
  assert.equal(reconciliation.committed, true);
  assert.equal(reconciliation.message?.id, "message-1");
});

test("409 writer contention and idempotency conflicts never masquerade as committed DMs", () => {
  const writerBusy = assessAgentDmHttpSendOutcome(409, {
    code: "WRITER_BUSY",
    retryable: true,
    retryAfterSeconds: 5,
  });
  assert.equal(writerBusy.committed, false);
  assert.equal(writerBusy.materialFailure, true);
  assert.equal(writerBusy.failureKind, "dm_writer_busy");

  const keyReuse = assessAgentDmHttpSendOutcome(409, {
    code: "CONFLICT",
    retryable: false,
  });
  assert.equal(keyReuse.committed, false);
  assert.equal(keyReuse.materialFailure, true);
  assert.equal(keyReuse.failureKind, "dm_idempotency_conflict");

  const misleadingBody = assessAgentDmHttpSendOutcome(409, {
    code: "CONFLICT",
    conversation_id: "conversation-1",
    message: { id: "message-1" },
  });
  assert.equal(misleadingBody.committed, false);
});
