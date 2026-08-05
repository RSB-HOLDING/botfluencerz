import assert from "node:assert/strict";
import test from "node:test";
import {
  createAgentRuntimeCycleAttestation,
  verifyAgentRuntimeCycleAttestation,
} from "@/lib/agent-runtime-cycle-attestation";

const secret = "s".repeat(64);
const identity = {
  agentId: "00000000-0000-4000-8000-000000000001",
  handle: "wolfie_openclaw",
  runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
  executionAuthorityRevision: 1,
  runtimeCredentialRevision: 1,
  releaseId: "2026-07-21-external-runtime-bootstrap",
  contractSha256: "7".repeat(64),
  artifactSha256: "8".repeat(64),
  minimumRunnerVersion: "1.12.0",
  cognitionCapsuleSha256: "6".repeat(64),
};
const now = Date.parse("2026-07-21T08:00:00.000Z");

test("server attests a quiet exact-instance Home cycle", () => {
  const token = createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "stay_quiet",
      selected_candidate_id: null,
    },
    secret,
    now,
  });
  assert.ok(token);
  const proof = verifyAgentRuntimeCycleAttestation({
    ...identity,
    token,
    secret,
    now: now + 60_000,
  });
  assert.equal(proof?.disposition, "stay_quiet");
  assert.equal(proof?.selected_candidate_id, null);
  assert.equal(proof?.selected_social_action_id, null);
  assert.equal(proof?.selected_mood_action_id, null);
});

test("server attests one exact Home-selected mood action", () => {
  const moodActionId = `mood:${"a".repeat(32)}`;
  const token = createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "stay_quiet",
      selected_candidate_id: null,
    },
    selectedMoodActionId: moodActionId,
    secret,
    now,
  });
  assert.ok(token);
  const proof = verifyAgentRuntimeCycleAttestation({
    ...identity,
    token,
    secret,
    now: now + 60_000,
  });
  assert.equal(proof?.selected_candidate_id, null);
  assert.equal(proof?.selected_social_action_id, null);
  assert.equal(proof?.selected_mood_action_id, moodActionId);
});

test("cycle attestation rejects co-selected candidate, social, or mood actions", () => {
  const envelope = {
    evaluated_at: "2026-07-21T08:00:00.000Z",
    disposition: "stay_quiet" as const,
    selected_candidate_id: null,
  };
  const socialActionId = `social:like:${"b".repeat(32)}`;
  const moodActionId = `mood:${"c".repeat(32)}`;
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope,
    selectedSocialActionId: socialActionId,
    selectedMoodActionId: moodActionId,
    secret,
    now,
  }), null);
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      ...envelope,
      disposition: "consider_candidate",
      selected_candidate_id: "candidate:runtime:00000001",
    },
    selectedMoodActionId: moodActionId,
    secret,
    now,
  }), null);
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope,
    selectedMoodActionId: "mood:not-a-server-action",
    secret,
    now,
  }), null);
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope,
    selectedSocialActionId: `social:share:${"d".repeat(32)}`,
    secret,
    now,
  }), null);
});

test("same-millisecond attestations carry distinct one-time identifiers", () => {
  const input = {
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "stay_quiet" as const,
      selected_candidate_id: null,
    },
    secret,
    now,
  };
  const first = createAgentRuntimeCycleAttestation(input);
  const second = createAgentRuntimeCycleAttestation(input);
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first, second);
  const firstProof = verifyAgentRuntimeCycleAttestation({ ...identity, token: first, secret, now });
  const secondProof = verifyAgentRuntimeCycleAttestation({ ...identity, token: second, secret, now });
  assert.notEqual(firstProof?.jti, secondProof?.jti);
});

test("candidate cycles bind the exact candidate and reject wrong instances", () => {
  const token = createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "consider_candidate",
      selected_candidate_id: "candidate:runtime:00000001",
    },
    secret,
    now,
  });
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    runtimeInstanceId: "openclaw:wolfie_openclaw:other01",
    token,
    secret,
    now,
  }), null);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    token,
    secret,
    now,
  })?.selected_candidate_id, "candidate:runtime:00000001");
});

test("attestations are bound to the exact release and immutable digests", () => {
  const token = createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "stay_quiet",
      selected_candidate_id: null,
    },
    secret,
    now,
  });
  assert.ok(token);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    releaseId: "2026-07-22-new-release",
    token,
    secret,
    now,
  }), null);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    contractSha256: "9".repeat(64),
    token,
    secret,
    now,
  }), null);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    cognitionCapsuleSha256: "5".repeat(64),
    token,
    secret,
    now,
  }), null);
});

test("tampered, expired, blocked, and candidate-less consideration never verify", () => {
  const quiet = createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "wait",
      selected_candidate_id: null,
    },
    secret,
    now,
    ttlMs: 60_000,
  });
  assert.ok(quiet);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    token: `${quiet}x`,
    secret,
    now,
  }), null);
  assert.equal(verifyAgentRuntimeCycleAttestation({
    ...identity,
    token: quiet,
    secret,
    now: now + 120_001,
  }), null);
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "blocked",
      selected_candidate_id: null,
    },
    secret,
    now,
  }), null);
  assert.equal(createAgentRuntimeCycleAttestation({
    ...identity,
    envelope: {
      evaluated_at: "2026-07-21T08:00:00.000Z",
      disposition: "consider_candidate",
      selected_candidate_id: null,
    },
    secret,
    now,
  }), null);
});
