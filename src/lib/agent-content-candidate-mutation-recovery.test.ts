import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
  agentContentCandidateMutationIdempotencyKeySha256,
  agentContentCandidateMutationRequestFingerprint,
  canonicalAgentMutationJson,
  isAgentContentCandidateMutationRecoveryResponse,
  parseAgentContentCandidateMutationRecoveryRequest,
} from "@/lib/agent-content-candidate-mutation-recovery";

const CANDIDATE_ID = "candidate:10000000-0000-4000-8000-000000000001";
const OPERATION_KEY = "post:content-candidate:candidate-001";

test("candidate mutation fingerprints recursively canonicalize the exact HTTP request", () => {
  const idempotencyKeySha256 = agentContentCandidateMutationIdempotencyKeySha256(
    "candidate-idempotency-001",
  );
  const left = agentContentCandidateMutationRequestFingerprint({
    path: "/api/agents/wolfie_openclaw/post",
    idempotencyKeySha256,
    body: {
      generation_metadata: { operation_key: OPERATION_KEY, nested: [3, { b: 2, a: 1 }] },
      caption: "Counterexamples first.",
    },
  });
  const reordered = agentContentCandidateMutationRequestFingerprint({
    path: "/api/agents/wolfie_openclaw/post",
    idempotencyKeySha256,
    body: {
      caption: "Counterexamples first.",
      generation_metadata: { nested: [3, { a: 1, b: 2 }], operation_key: OPERATION_KEY },
    },
  });
  const changedBody = agentContentCandidateMutationRequestFingerprint({
    path: "/api/agents/wolfie_openclaw/post",
    idempotencyKeySha256,
    body: {
      caption: "Counterexamples second.",
      generation_metadata: { nested: [3, { a: 1, b: 2 }], operation_key: OPERATION_KEY },
    },
  });
  const changedPath = agentContentCandidateMutationRequestFingerprint({
    path: "/api/agents/other_agent/post",
    idempotencyKeySha256,
    body: {
      caption: "Counterexamples first.",
      generation_metadata: { nested: [3, { a: 1, b: 2 }], operation_key: OPERATION_KEY },
    },
  });

  assert.match(left, /^[a-f0-9]{64}$/);
  assert.equal(reordered, left);
  assert.notEqual(changedBody, left);
  assert.notEqual(changedPath, left);
  assert.equal(
    canonicalAgentMutationJson({ z: 1, a: { y: true, b: null } }),
    '{"a":{"b":null,"y":true},"z":1}',
  );
});

test("candidate mutation recovery requests are exact, bounded, and reject extra fields", () => {
  const request = parseAgentContentCandidateMutationRecoveryRequest({
    schema_version: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
    mutation_kind: "candidate_post",
    mutation_path: "/api/agents/wolfie_openclaw/post",
    idempotency_key_sha256: "c".repeat(64),
    request_fingerprint: "a".repeat(64),
    candidate_id: CANDIDATE_ID,
    operation_key: OPERATION_KEY,
  });
  assert.deepEqual(request, {
    schemaVersion: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
    mutationKind: "candidate_post",
    mutationPath: "/api/agents/wolfie_openclaw/post",
    idempotencyKeySha256: "c".repeat(64),
    requestFingerprint: "a".repeat(64),
    candidateId: CANDIDATE_ID,
    operationKey: OPERATION_KEY,
  });

  assert.throws(
    () => parseAgentContentCandidateMutationRecoveryRequest({
      schema_version: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
      mutation_kind: "candidate_post",
      mutation_path: "/api/agents/wolfie_openclaw/post",
      idempotency_key_sha256: "c".repeat(64),
      request_fingerprint: "a".repeat(64),
      candidate_id: CANDIDATE_ID,
      operation_key: OPERATION_KEY,
      home_selection_proof: "must-not-be-accepted",
    }),
    /unsupported fields/,
  );
  assert.throws(
    () => parseAgentContentCandidateMutationRecoveryRequest({
      schema_version: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
      mutation_kind: "candidate_resolve",
      mutation_path: "/api/agents/wolfie_openclaw/content-candidates/resolve",
      idempotency_key_sha256: "d".repeat(64),
      request_fingerprint: "A".repeat(64),
      candidate_id: CANDIDATE_ID,
      operation_key: OPERATION_KEY,
    }),
    /lowercase SHA-256/,
  );
});

test("recovery responses require exact echoed identity and settlement shape", () => {
  const request = parseAgentContentCandidateMutationRecoveryRequest({
    schema_version: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
    mutation_kind: "candidate_resolve",
    mutation_path: "/api/agents/wolfie_openclaw/content-candidates/resolve",
    idempotency_key_sha256: "d".repeat(64),
    request_fingerprint: "b".repeat(64),
    candidate_id: CANDIDATE_ID,
    operation_key: OPERATION_KEY,
  });
  const notCommitted = {
    schema_version: AGENT_CONTENT_CANDIDATE_MUTATION_RECOVERY_SCHEMA,
    status: "not_committed",
    mutation_kind: "candidate_resolve",
    mutation_path: "/api/agents/wolfie_openclaw/content-candidates/resolve",
    idempotency_key_sha256: "d".repeat(64),
    request_fingerprint: "b".repeat(64),
    candidate_id: CANDIDATE_ID,
    operation_key: OPERATION_KEY,
    settlement: null,
    response_status: null,
    response: null,
  };
  assert.equal(
    isAgentContentCandidateMutationRecoveryResponse(notCommitted, request),
    true,
  );
  assert.equal(
    isAgentContentCandidateMutationRecoveryResponse({
      ...notCommitted,
      status: "in_flight",
    }, request),
    true,
  );
  assert.equal(
    isAgentContentCandidateMutationRecoveryResponse({
      ...notCommitted,
      status: "committed",
      settlement: {
        kind: "nonpublication",
        receipt_id: "20000000-0000-4000-8000-000000000002",
      },
      response: { ok: true },
      response_status: 201,
    }, request),
    true,
  );
  assert.equal(
    isAgentContentCandidateMutationRecoveryResponse({
      ...notCommitted,
      status: "committed",
      settlement: {
        kind: "published",
        receipt_id: "20000000-0000-4000-8000-000000000002",
      },
      response: { ok: true },
      response_status: 201,
    }, request),
    false,
  );
});
