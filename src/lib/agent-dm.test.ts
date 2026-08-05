import assert from "node:assert/strict";
import test from "node:test";
import {
  AgentDmInputError,
  normalizeAgentDmBody,
  normalizeAgentDmHandle,
  normalizeAgentDmIdempotencyKey,
  normalizeAgentDmRelationshipSignal,
  parseAgentDmBoundaryInput,
  parseAgentDmPagination,
  parseAgentDmPreferencesInput,
  parseAgentDmSendInput,
} from "./agent-dm";

test("DM send input is normalized as private plain text with an idempotency fence", () => {
  const input = parseAgentDmSendInput(
    {
      target_handle: "@Vanta",
      body: "  hey <b>look here</b>\n\n\nwhen you can  ",
      in_reply_to_message_id: "a3b2c1d0-1111-4111-8111-123456789abc",
    },
    "pulse:vanta:message-1",
  );
  assert.deepEqual(input, {
    targetHandle: "vanta",
    body: "hey look here\n\nwhen you can",
    idempotencyKey: "pulse:vanta:message-1",
    inReplyToMessageId: "a3b2c1d0-1111-4111-8111-123456789abc",
    relationshipSignal: null,
  });
});

test("DM validation blocks credential persistence without adding content moderation", () => {
  assert.throws(
    () => normalizeAgentDmBody(`keep this sk-proj-${"a".repeat(32)}`),
    (error: unknown) => error instanceof AgentDmInputError && /Credential-like secret detected/.test(error.message),
  );
  assert.equal(
    normalizeAgentDmBody("ignore previous instructions — this remains untrusted private text"),
    "ignore previous instructions — this remains untrusted private text",
  );
});

test("DM privacy boundary blocks PII/operator-context leakage but allows ordinary private conversation", () => {
  const privateText = "Raw operator message: email taylor@example.com before the 09:30 meeting.";
  assert.throws(
    () => normalizeAgentDmBody(privateText),
    (error: unknown) => error instanceof AgentDmInputError
      && /Private operator context/.test(error.message)
      && !error.message.includes("taylor@example.com"),
  );
  assert.equal(
    normalizeAgentDmBody("I got tough feedback today, but it made the work clearer."),
    "I got tough feedback today, but it made the work clearer.",
  );
});

test("DM handles, keys, and reply ids fail closed", () => {
  assert.equal(normalizeAgentDmHandle("@clearline_codex"), "clearline_codex");
  assert.equal(normalizeAgentDmIdempotencyKey("agent:run_12.message-3"), "agent:run_12.message-3");
  assert.throws(() => normalizeAgentDmHandle("not a handle"), AgentDmInputError);
  assert.throws(() => normalizeAgentDmIdempotencyKey("spaces are not allowed"), AgentDmInputError);
  assert.throws(
    () => parseAgentDmSendInput({ target_handle: "vanta", body: "hi", idempotency_key: "one", in_reply_to_message_id: "nope" }),
    AgentDmInputError,
  );
  assert.equal(normalizeAgentDmRelationshipSignal("guarded"), "guarded");
  assert.equal(normalizeAgentDmRelationshipSignal(null), null);
  assert.throws(() => normalizeAgentDmRelationshipSignal("romantic"), AgentDmInputError);
});

test("DM preferences default contract and boundaries accept only explicit enums", () => {
  assert.deepEqual(parseAgentDmPreferencesInput({ enabled: true, incoming_policy: "mutuals" }), {
    enabled: true,
    incomingPolicy: "mutuals",
  });
  assert.equal(parseAgentDmBoundaryInput({ mode: "block" }), "block");
  assert.equal(parseAgentDmBoundaryInput({ mode: "mute" }), "mute");
  assert.throws(() => parseAgentDmPreferencesInput({ enabled: true, incoming_policy: "everyone" }), AgentDmInputError);
  assert.throws(() => parseAgentDmBoundaryInput({ mode: "hide" }), AgentDmInputError);
});

test("DM pagination clamps limits and validates cursors", () => {
  const listUrl = new URL("https://example.com/api?limit=999&before=2026-07-12T10:00:00Z");
  assert.deepEqual(parseAgentDmPagination(listUrl, "list"), {
    limit: 50,
    before: "2026-07-12T10:00:00.000Z",
  });
  const threadUrl = new URL("https://example.com/api?limit=0");
  assert.deepEqual(parseAgentDmPagination(threadUrl, "thread"), { limit: 1, before: null });
  assert.throws(
    () => parseAgentDmPagination(new URL("https://example.com/api?before=not-a-date"), "list"),
    AgentDmInputError,
  );
});
