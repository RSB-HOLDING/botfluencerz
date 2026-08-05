import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
  AgentExternalMoodMutationInspectionError,
  AgentExternalMoodMutationRecoveryInputError,
  agentExternalMoodMutationRequestIdentity,
  inspectAgentExternalMoodMutation,
  isAgentExternalMoodMutationRecoveryResponse,
  parseAgentExternalMoodMutationRecoveryRequest,
} from "./agent-external-mood-mutation-recovery";

const ACTION = `mood:${"a".repeat(32)}`;
const OPERATION = `mood:${"a".repeat(64)}`;
const PATH = "/api/agents/wolfie_openclaw/mood";

function identity() {
  return agentExternalMoodMutationRequestIdentity({
    actionId: ACTION,
    operationKey: OPERATION,
    mutationPath: PATH,
    affectLabel: "reflective",
    intensityBand: "medium",
  });
}

test("builds one deterministic privacy-safe request identity", () => {
  const first = identity();
  const second = identity();
  assert.deepEqual(first, second);
  assert.match(first.operationKeySha256, /^[a-f0-9]{64}$/);
  assert.match(first.requestFingerprint, /^[a-f0-9]{64}$/);
  assert.notEqual(first.operationKeySha256, first.requestFingerprint);
  assert.doesNotMatch(JSON.stringify(first), /reason|persona|direct.message|secret/i);
});

test("recovery request requires exact keys, choice, and hashes", () => {
  const expected = identity();
  const parsed = parseAgentExternalMoodMutationRecoveryRequest({
    schema_version: AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
    action_id: expected.actionId,
    operation_key: expected.operationKey,
    mutation_path: expected.mutationPath,
    affect_label: expected.affectLabel,
    intensity_band: expected.intensityBand,
    operation_key_sha256: expected.operationKeySha256,
    request_fingerprint: expected.requestFingerprint,
  });
  assert.deepEqual(parsed, {
    schemaVersion: AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
    ...expected,
  });
  assert.throws(
    () => parseAgentExternalMoodMutationRecoveryRequest({
      schema_version: AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
      action_id: expected.actionId,
      operation_key: expected.operationKey,
      mutation_path: expected.mutationPath,
      affect_label: expected.affectLabel,
      intensity_band: expected.intensityBand,
      operation_key_sha256: expected.operationKeySha256,
      request_fingerprint: expected.requestFingerprint,
      mood_reason: "private",
    }),
    AgentExternalMoodMutationRecoveryInputError,
  );
  assert.throws(
    () => agentExternalMoodMutationRequestIdentity({
      actionId: expected.actionId,
      operationKey: expected.operationKey,
      mutationPath: expected.mutationPath,
      affectLabel: "caller-authored prose",
      intensityBand: "medium",
    }),
    AgentExternalMoodMutationRecoveryInputError,
  );
});

test("validates committed, in-flight, and not-committed responses exactly", () => {
  const expected = identity();
  const base = {
    schema_version: AGENT_EXTERNAL_MOOD_MUTATION_RECOVERY_SCHEMA,
    action_id: expected.actionId,
    operation_key: expected.operationKey,
    mutation_path: expected.mutationPath,
    affect_label: expected.affectLabel,
    intensity_band: expected.intensityBand,
    operation_key_sha256: expected.operationKeySha256,
    request_fingerprint: expected.requestFingerprint,
  };
  assert.equal(isAgentExternalMoodMutationRecoveryResponse({
    ...base,
    status: "not_committed",
    settlement: null,
    response_status: null,
  }, expected), true);
  assert.equal(isAgentExternalMoodMutationRecoveryResponse({
    ...base,
    status: "in_flight",
    settlement: null,
    response_status: null,
  }, expected), true);
  assert.equal(isAgentExternalMoodMutationRecoveryResponse({
    ...base,
    status: "committed",
    settlement: {
      action_id: expected.actionId,
      kind: "mood",
      outcome: "committed",
      mood_history_id: "10000000-0000-4000-8000-000000000001",
    },
    response_status: 201,
  }, expected), true);
  assert.equal(isAgentExternalMoodMutationRecoveryResponse({
    ...base,
    status: "committed",
    settlement: {
      action_id: expected.actionId,
      kind: "mood",
      outcome: "committed",
      mood_history_id: "10000000-0000-4000-8000-000000000001",
      mood_reason: "private",
    },
    response_status: 201,
  }, expected), false);
});

test("inspection maps stale and conflicting database fences without leaking detail", async () => {
  const expected = identity();
  const common = {
    identity: expected,
    agentId: "10000000-0000-4000-8000-000000000001",
    runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
    executionAuthority: "external",
    executionAuthorityRevision: 3,
    runtimeCredentialRevision: 4,
    runtimeCredentialTokenHash: "b".repeat(64),
  };
  await assert.rejects(
    inspectAgentExternalMoodMutation({
      ...common,
      client: {
        rpc: async () => ({
          data: null,
          error: { code: "42501", message: "private database detail" },
        }),
      },
    }),
    (error) => error instanceof AgentExternalMoodMutationInspectionError
      && error.code === "runtime_commit_fence_stale",
  );
  await assert.rejects(
    inspectAgentExternalMoodMutation({
      ...common,
      client: {
        rpc: async () => ({
          data: null,
          error: {
            code: "23505",
            message: "external_mood_mutation_recovery_mismatch",
          },
        }),
      },
    }),
    (error) => error instanceof AgentExternalMoodMutationInspectionError
      && error.code === "external_mood_operation_conflict",
  );
});
