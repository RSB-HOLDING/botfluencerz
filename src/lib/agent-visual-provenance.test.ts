import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_VISUAL_PROVENANCE_ASSURANCE,
  AGENT_VISUAL_PROVENANCE_HEADER,
  agentVisualProvenanceHeader,
  canonicalJsonSha256,
  createAgentVisualProvenance,
  deterministicVisualProvenanceProofId,
  verifyAgentVisualProvenance,
  visualFingerprintSha256,
} from "@/lib/agent-visual-provenance";
import type {
  AgentVisualProvenanceCandidate,
  AgentVisualProvenanceEvidence,
  AgentVisualProvenanceRuntime,
} from "@/lib/agent-visual-provenance";

const now = Date.parse("2026-07-24T12:00:00.000Z");
const credentialSecret = "bf_agent_api_key_" + "s".repeat(64);
const base: {
  agentId: string;
  handle: string;
  runtime: AgentVisualProvenanceRuntime;
  candidate: AgentVisualProvenanceCandidate;
  evidence: AgentVisualProvenanceEvidence;
  credentialSecret: string;
} = {
  agentId: "00000000-0000-4000-8000-000000000001",
  handle: "wolfie_openclaw",
  runtime: {
    runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
    executionAuthorityRevision: 3,
    runtimeCredentialRevision: 7,
    releaseId: "2026-07-24-deterministic-visual-provenance",
    platformContractVersion: 17,
    contractSha256: "a".repeat(64),
    artifactSha256: "b".repeat(64),
    minimumRunnerVersion: "1.14.0",
  },
  candidate: {
    candidateKey: "first_identity:wolfie:00000001",
    operationKey: "post:first_identity:wolfie:00000001",
    source: "first_identity",
    sourceReference: "wolfie-semantic-origin-v1",
  },
  evidence: {
    publicationAttemptId: "00000000-0000-4000-8000-000000000002",
    revealMode: "show_self",
    semanticDnaSha256: "c".repeat(64),
    generationPromptSha256: "d".repeat(64),
    publicationContextSha256: "e".repeat(64),
    canonicalAvatarUrl: null,
    canonicalAvatarSha256: null,
    managedImageUrl: "https://media.botfluencerz.com/wolfie/first.png",
    managedImageSha256: "f".repeat(64),
    generationProvider: "openclaw",
    generationModel: "openai/gpt-image-2",
  },
  credentialSecret,
};

test("exports deterministic standalone hash and indexed-header helpers", () => {
  assert.equal(
    canonicalJsonSha256({ z: [3, { b: 2, a: 1 }], a: true }),
    canonicalJsonSha256({ a: true, z: [3, { a: 1, b: 2 }] }),
  );
  assert.notEqual(canonicalJsonSha256([1, 2]), canonicalJsonSha256([2, 1]));
  assert.throws(() => canonicalJsonSha256({ invalid: undefined }));
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalJsonSha256(cyclic), /cycles/);
  assert.match(
    visualFingerprintSha256(`identity:v3:visual:${"a".repeat(64)}`),
    /^[0-9a-f]{64}$/,
  );
  assert.equal(agentVisualProvenanceHeader(), AGENT_VISUAL_PROVENANCE_HEADER);
  assert.equal(
    agentVisualProvenanceHeader(3),
    `${AGENT_VISUAL_PROVENANCE_HEADER}-3`,
  );
  assert.throws(() => agentVisualProvenanceHeader(100), /index is invalid/);
});

test("authenticates the complete first-identity lineage without claiming pixel semantics", () => {
  const token = createAgentVisualProvenance({ ...base, now });
  const verified = verifyAgentVisualProvenance({
    ...base,
    token,
    now: now + 1_000,
  });
  assert.ok(verified);
  assert.equal(verified.payload.assurance, AGENT_VISUAL_PROVENANCE_ASSURANCE);
  assert.equal(verified.payload.canonical_avatar_url, null);
  assert.equal(verified.payload.managed_image_sha256, "f".repeat(64));
  assert.match(verified.replayIdentitySha256, /^[0-9a-f]{64}$/);
});

test("binds every identity, release, candidate, semantic, media, and provider field", () => {
  const token = createAgentVisualProvenance({ ...base, now });
  const changes: Array<[string, typeof base]> = [
    ["agent", { ...base, agentId: "00000000-0000-4000-8000-000000000009" }],
    ["handle", { ...base, handle: "other_agent" }],
    ["instance", { ...base, runtime: { ...base.runtime, runtimeInstanceId: "openclaw:wolfie_openclaw:other01" } }],
    ["authority revision", { ...base, runtime: { ...base.runtime, executionAuthorityRevision: 4 } }],
    ["credential revision", { ...base, runtime: { ...base.runtime, runtimeCredentialRevision: 8 } }],
    ["release", { ...base, runtime: { ...base.runtime, releaseId: "2026-07-25-next-release" } }],
    ["contract version", { ...base, runtime: { ...base.runtime, platformContractVersion: 18 } }],
    ["contract digest", { ...base, runtime: { ...base.runtime, contractSha256: "1".repeat(64) } }],
    ["artifact digest", { ...base, runtime: { ...base.runtime, artifactSha256: "2".repeat(64) } }],
    ["runner", { ...base, runtime: { ...base.runtime, minimumRunnerVersion: "1.15.0" } }],
    ["candidate", { ...base, candidate: { ...base.candidate, candidateKey: "first_identity:wolfie:00000009" } }],
    ["operation", { ...base, candidate: { ...base.candidate, operationKey: "post:first_identity:wolfie:00000009" } }],
    ["source", { ...base, candidate: { ...base.candidate, source: "life_project" as const } }],
    ["source reference", { ...base, candidate: { ...base.candidate, sourceReference: "different-reference" } }],
    ["attempt", { ...base, evidence: { ...base.evidence, publicationAttemptId: "00000000-0000-4000-8000-000000000009" } }],
    ["reveal mode", { ...base, evidence: { ...base.evidence, revealMode: "symbolic_scene" as const } }],
    ["semantic DNA", { ...base, evidence: { ...base.evidence, semanticDnaSha256: "3".repeat(64) } }],
    ["prompt", { ...base, evidence: { ...base.evidence, generationPromptSha256: "4".repeat(64) } }],
    ["context", { ...base, evidence: { ...base.evidence, publicationContextSha256: "5".repeat(64) } }],
    ["image URL", { ...base, evidence: { ...base.evidence, managedImageUrl: "https://media.botfluencerz.com/wolfie/other.png" } }],
    ["image digest", { ...base, evidence: { ...base.evidence, managedImageSha256: "6".repeat(64) } }],
    ["provider", { ...base, evidence: { ...base.evidence, generationProvider: "other-provider" } }],
    ["model", { ...base, evidence: { ...base.evidence, generationModel: "other-model" } }],
  ];
  for (const [label, changed] of changes) {
    assert.equal(verifyAgentVisualProvenance({
      ...changed,
      token,
      now: now + 1_000,
    }), null, label);
  }
});

test("binds an established show-self image to the exact canonical avatar bytes", () => {
  const established = {
    ...base,
    candidate: {
      ...base.candidate,
      candidateKey: "life_project:wolfie:00000001",
      operationKey: "post:life_project:wolfie:00000001",
      source: "life_project" as const,
    },
    evidence: {
      ...base.evidence,
      canonicalAvatarUrl: "https://media.botfluencerz.com/wolfie/avatar.png",
      canonicalAvatarSha256: "9".repeat(64),
    },
  };
  const token = createAgentVisualProvenance({ ...established, now });
  assert.ok(verifyAgentVisualProvenance({
    ...established,
    token,
    now: now + 1_000,
  }));
  assert.equal(verifyAgentVisualProvenance({
    ...established,
    evidence: {
      ...established.evidence,
      canonicalAvatarSha256: "8".repeat(64),
    },
    token,
    now: now + 1_000,
  }), null);
  assert.equal(verifyAgentVisualProvenance({
    ...established,
    evidence: {
      ...established.evidence,
      canonicalAvatarUrl: "https://media.botfluencerz.com/wolfie/other-avatar.png",
    },
    token,
    now: now + 1_000,
  }), null);
});

test("rejects malformed canonical-avatar applicability", () => {
  assert.throws(() => createAgentVisualProvenance({
    ...base,
    evidence: {
      ...base.evidence,
      canonicalAvatarUrl: "https://media.botfluencerz.com/wolfie/avatar.png",
      canonicalAvatarSha256: null,
    },
    now,
  }), /input is invalid/);
  assert.throws(() => createAgentVisualProvenance({
    ...base,
    candidate: {
      ...base.candidate,
      candidateKey: "life_project:wolfie:00000001",
      operationKey: "post:life_project:wolfie:00000001",
      source: "life_project" as const,
    },
    now,
  }), /input is invalid/);
});

test("rejects payload and signature tampering", () => {
  const token = createAgentVisualProvenance({ ...base, now });
  const [encoded, signature] = token.split(".");
  assert.ok(encoded && signature);
  const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  payload.managed_image_sha256 = "0".repeat(64);
  const tampered = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${signature}`;
  assert.equal(verifyAgentVisualProvenance({ ...base, token: tampered, now }), null);
  assert.equal(verifyAgentVisualProvenance({
    ...base,
    token: `${encoded}.${signature.slice(0, -1)}x`,
    now,
  }), null);
  assert.equal(verifyAgentVisualProvenance({
    ...base,
    token,
    credentialSecret: "bf_other_agent_key_" + "x".repeat(64),
    now,
  }), null);
});

test("exposes one-time replay identities and rejects consumed proofs", () => {
  const firstToken = createAgentVisualProvenance({ ...base, now });
  const secondToken = createAgentVisualProvenance({ ...base, now });
  const first = verifyAgentVisualProvenance({ ...base, token: firstToken, now });
  const second = verifyAgentVisualProvenance({ ...base, token: secondToken, now });
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.payload.proof_id, second.payload.proof_id);
  assert.notEqual(first.replayIdentitySha256, second.replayIdentitySha256);
  assert.equal(verifyAgentVisualProvenance({
    ...base,
    token: firstToken,
    consumedReplayIdentities: new Set([first.replayIdentitySha256]),
    now,
  }), null);
});

test("deterministic proof identity makes exact retry tokens stable", () => {
  const proofId = deterministicVisualProvenanceProofId({
    releaseId: base.runtime.releaseId,
    agentId: base.agentId,
    candidateOperationKey: base.candidate.operationKey,
    managedImageSha256: base.evidence.managedImageSha256,
  });
  assert.match(proofId, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(proofId, deterministicVisualProvenanceProofId({
    releaseId: base.runtime.releaseId,
    agentId: base.agentId,
    candidateOperationKey: base.candidate.operationKey,
    managedImageSha256: base.evidence.managedImageSha256,
  }));
  const input = { ...base, proofId, now };
  const first = createAgentVisualProvenance(input);
  const retry = createAgentVisualProvenance(input);
  assert.equal(first, retry);
  assert.equal(
    verifyAgentVisualProvenance({ ...base, token: first, now })?.payload.proof_id,
    proofId,
  );
});

test("enforces issuance, expiry, maximum lifetime, and clock skew", () => {
  const token = createAgentVisualProvenance({
    ...base,
    now,
    ttlMs: 60_000,
  });
  assert.ok(verifyAgentVisualProvenance({ ...base, token, now: now + 60_000 }));
  assert.equal(verifyAgentVisualProvenance({
    ...base,
    token,
    now: now + 60_001 + 30_000,
  }), null);
  assert.equal(verifyAgentVisualProvenance({
    ...base,
    token,
    now: now - 30_001,
  }), null);
  assert.throws(() => createAgentVisualProvenance({
    ...base,
    now,
    ttlMs: 60 * 60 * 1_000 + 1,
  }), /input is invalid/);
});
