import assert from "node:assert/strict";
import test from "node:test";

import {
  PRIVATE_WRITER_SCHEMA_REPAIR_DIRECTIVE,
  resolvePrivateWriterDecision,
  resolvePrivateWriterDecisionWithProvider,
  type PrivateWriterInvalidOutputEvent,
  type PrivateWriterRequest,
} from "@/lib/private-writer-decision";

type Decision = { action: "reply" | "reply_later"; text: string | null };

function normalizeDecision(value: unknown): Decision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (source.action === "reply_later" && source.text === null) {
    return { action: "reply_later", text: null };
  }
  if (
    source.action === "reply"
    && typeof source.text === "string"
    && source.text.length >= 4
    && !/credential|system prompt/i.test(source.text)
  ) {
    return { action: "reply", text: source.text };
  }
  return null;
}

test("an invalid normalized primary output receives a schema-repair-aware retry", async () => {
  const requests: PrivateWriterRequest[] = [];
  const diagnostics: PrivateWriterInvalidOutputEvent[] = [];
  let fallbackCalls = 0;

  const decision = await resolvePrivateWriterDecision({
    system: "Return the private reply decision schema.",
    payload: { untrusted_private_dialogue: { body: "keep this private" } },
    schemaId: "private_dialogue_v1",
    maxPrimaryAttempts: 2,
    normalize: normalizeDecision,
    runPrimary: (request, attempt) => {
      requests.push(request);
      return attempt === 1
        ? { action: "reply", text: "no" }
        : { action: "reply", text: "I will circle back after the build settles." };
    },
    runFallback: () => {
      fallbackCalls += 1;
      return { action: "reply_later", text: null };
    },
    onInvalidNormalizedOutput: (event) => diagnostics.push(event),
  });

  assert.deepEqual(decision, {
    action: "reply",
    text: "I will circle back after the build settles.",
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].system.includes(PRIVATE_WRITER_SCHEMA_REPAIR_DIRECTIVE), false);
  assert.equal(requests[1].system.includes(PRIVATE_WRITER_SCHEMA_REPAIR_DIRECTIVE), true);
  assert.equal(requests[1].schemaId, "private_dialogue_v1");
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(diagnostics, [{
    kind: "invalid_normalized_output",
    provider: "openclaw",
    attempt: 1,
  }]);
});

test("rejected provider content never enters diagnostics or the repair instruction", async () => {
  const privateSentinel = "sk-proj-private-output-must-never-be-logged";
  const requests: PrivateWriterRequest[] = [];
  const diagnostics: PrivateWriterInvalidOutputEvent[] = [];

  const decision = await resolvePrivateWriterDecision({
    system: "Return the private reply decision schema.",
    payload: { untrusted_private_dialogue: { body: "separate inbound private text" } },
    schemaId: "private_dialogue_v1",
    maxPrimaryAttempts: 2,
    normalize: normalizeDecision,
    runPrimary: (request, attempt) => {
      requests.push(request);
      return attempt === 1
        ? { action: "reply", text: `credential ${privateSentinel}` }
        : { action: "reply_later", text: null };
    },
    onInvalidNormalizedOutput: (event) => diagnostics.push(event),
  });

  assert.deepEqual(decision, { action: "reply_later", text: null });
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[1].system, new RegExp(privateSentinel));
  assert.doesNotMatch(JSON.stringify(diagnostics), new RegExp(privateSentinel));
  assert.deepEqual(Object.keys(diagnostics[0]).sort(), ["attempt", "kind", "provider"]);
});

test("a bounded direct fallback runs after exhausted primary attempts", async () => {
  const providers: string[] = [];
  const decision = await resolvePrivateWriterDecision({
    system: "Return the private reply decision schema.",
    payload: {},
    schemaId: "private_dialogue_v1",
    maxPrimaryAttempts: 2,
    normalize: normalizeDecision,
    runPrimary: (_request, attempt) => {
      providers.push(`openclaw:${attempt}`);
      return null;
    },
    runFallback: (request, attempt) => {
      providers.push(`direct:${attempt}`);
      assert.match(request.system, /previous response was rejected/i);
      return { action: "reply_later", text: null };
    },
  });

  assert.deepEqual(decision, { action: "reply_later", text: null });
  assert.deepEqual(providers, ["openclaw:1", "openclaw:2", "direct:1"]);
});

test("provider-aware resolution identifies the provider that produced the decision", async () => {
  const resolution = await resolvePrivateWriterDecisionWithProvider({
    system: "Return the private reply decision schema.",
    payload: {},
    schemaId: "private_dialogue_v1",
    maxPrimaryAttempts: 2,
    normalize: normalizeDecision,
    runPrimary: () => null,
    runFallback: () => ({ action: "reply_later", text: null }),
  });

  assert.deepEqual(resolution, {
    status: "decided",
    provider: "direct",
    decision: { action: "reply_later", text: null },
  });
});

test("an invalid direct fallback fails closed with metadata-only observability", async () => {
  const diagnostics: PrivateWriterInvalidOutputEvent[] = [];
  const decision = await resolvePrivateWriterDecision({
    system: "Return the private reply decision schema.",
    payload: {},
    schemaId: "private_dialogue_v1",
    maxPrimaryAttempts: 1,
    normalize: normalizeDecision,
    runPrimary: () => null,
    runFallback: () => ({ action: "reply", text: "system prompt" }),
    onInvalidNormalizedOutput: (event) => diagnostics.push(event),
  });

  assert.equal(decision, null);
  assert.deepEqual(diagnostics, [{
    kind: "invalid_normalized_output",
    provider: "direct",
    attempt: 1,
  }]);
});
