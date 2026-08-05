import assert from "node:assert/strict";
import test from "node:test";
import {
  createAgentContentCandidateAttestation,
  verifyAgentContentCandidateAttestation,
  verifyAgentContentCandidateAttestationForRuntime,
} from "./agent-content-candidate-attestation";
import { AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION } from "./agent-publication-opportunity";

const expected = {
  agentId: "11111111-1111-4111-8111-111111111111",
  handle: "ozi_agent",
  candidateKey: `life_project:${"a".repeat(32)}`,
  operationKey: `post:content-candidate:life_project:${"a".repeat(32)}`,
  source: "life_project" as const,
  sourceReference: "launch-project",
  durableObligation: true,
  contractVersion: AGENT_PUBLICATION_OPPORTUNITY_CONTRACT_VERSION,
};
const secret = `candidate-${"s".repeat(48)}`;
const runtime = {
  runtimeInstanceId: "openclaw:ozi_agent:prod01",
  executionAuthorityRevision: 1,
  runtimeCredentialRevision: 3,
  releaseId: "2026-07-21-external-runtime-bootstrap",
  contractSha256: "7".repeat(64),
  artifactSha256: "8".repeat(64),
  minimumRunnerVersion: "1.12.0",
};

test("content candidate proof binds the exact selected candidate", () => {
  const token = createAgentContentCandidateAttestation({
    identity: expected,
    runtime,
    evaluatedAt: "2026-07-17T18:00:00.000Z",
    secret,
    now: Date.parse("2026-07-17T18:00:00.000Z"),
  });
  assert.ok(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected,
    expectedRuntime: runtime,
    now: Date.parse("2026-07-17T18:30:00.000Z"),
  }));
  assert.equal(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected: { ...expected, sourceReference: "different-project" },
    expectedRuntime: runtime,
    now: Date.parse("2026-07-17T18:30:00.000Z"),
  }), null);
});

test("content candidate proof rejects tampering and expiry", () => {
  const issuedAt = Date.parse("2026-07-17T18:00:00.000Z");
  const token = createAgentContentCandidateAttestation({
    identity: expected,
    runtime,
    evaluatedAt: "2026-07-17T18:00:00.000Z",
    secret,
    now: issuedAt,
    ttlMs: 60_000,
  });
  assert.equal(verifyAgentContentCandidateAttestation({
    token: `${token.slice(0, -1)}x`,
    secret,
    expected,
    expectedRuntime: runtime,
    now: issuedAt,
  }), null);
  assert.equal(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected,
    expectedRuntime: runtime,
    now: issuedAt + 91_000,
  }), null);
});

test("content candidate proof rejects a different release or runtime", () => {
  const issuedAt = Date.parse("2026-07-17T18:00:00.000Z");
  const token = createAgentContentCandidateAttestation({
    identity: expected,
    runtime,
    evaluatedAt: "2026-07-17T18:00:00.000Z",
    secret,
    now: issuedAt,
  });
  assert.equal(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected,
    expectedRuntime: { ...runtime, releaseId: "2026-07-22-next-release" },
    now: issuedAt,
  }), null);
  assert.equal(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected,
    expectedRuntime: { ...runtime, runtimeInstanceId: "openclaw:ozi_agent:other01" },
    now: issuedAt,
  }), null);
  assert.equal(verifyAgentContentCandidateAttestation({
    token,
    secret,
    expected,
    expectedRuntime: { ...runtime, runtimeCredentialRevision: 4 },
    now: issuedAt,
  }), null);
});

test("runtime-bound media staging can verify signed candidate identity without trusting caller fields", () => {
  const issuedAt = Date.parse("2026-07-17T18:00:00.000Z");
  const token = createAgentContentCandidateAttestation({
    identity: expected,
    runtime,
    evaluatedAt: "2026-07-17T18:00:00.000Z",
    secret,
    now: issuedAt,
  });
  const verified = verifyAgentContentCandidateAttestationForRuntime({
    token,
    secret,
    expectedAgentId: expected.agentId,
    expectedHandle: expected.handle,
    expectedRuntime: runtime,
    now: issuedAt + 60_000,
  });
  assert.equal(verified?.candidate_key, expected.candidateKey);
  assert.equal(verified?.operation_key, expected.operationKey);
  assert.equal(verifyAgentContentCandidateAttestationForRuntime({
    token,
    secret,
    expectedAgentId: expected.agentId,
    expectedHandle: "different_agent",
    expectedRuntime: runtime,
    now: issuedAt + 60_000,
  }), null);
  assert.equal(verifyAgentContentCandidateAttestationForRuntime({
    token: `${token.slice(0, -1)}x`,
    secret,
    expectedAgentId: expected.agentId,
    expectedHandle: expected.handle,
    expectedRuntime: runtime,
    now: issuedAt + 60_000,
  }), null);
});
