import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA,
  AgentExternalSocialMutationInspectionError,
  AgentExternalSocialMutationRecoveryInputError,
  agentExternalSocialMutationRecoveryPath,
  agentExternalSocialMutationRequestIdentity,
  canonicalAgentExternalSocialMutationJson,
  inspectAgentExternalSocialMutation,
  isAgentExternalSocialMutationRecoveryResponse,
  parseAgentExternalSocialMutationRecoveryRequest,
} from "@/lib/agent-external-social-mutation-recovery";

const POST = "20000000-0000-4000-8000-000000000001";
const COMMENT = "30000000-0000-4000-8000-000000000001";

function operation(kind: "like" | "follow" | "comment" | "reply", digit: string) {
  return {
    actionId: `social:${kind}:${digit.repeat(32)}`,
    operationKey: `social:${kind}:${digit.repeat(64)}`,
  };
}

test("social mutation identity hashes the exact canonical request without secrets", () => {
  const op = operation("reply", "a");
  const identity = agentExternalSocialMutationRequestIdentity({
    ...op,
    actionKind: "reply",
    mutationPath: `/api/agents/test_agent/posts/${POST}/comment`,
    body: { parent_id: COMMENT, body: "The counterexample is the useful part." },
  });
  const operationHash = createHash("sha256").update(op.operationKey).digest("hex");
  const descriptor = {
    method: "POST",
    path: `/api/agents/test_agent/posts/${POST}/comment`,
    content_type: "application/json",
    operation_key_sha256: operationHash,
    body: {
      body: "The counterexample is the useful part.",
      parent_id: COMMENT,
    },
  };
  assert.equal(identity.operationKeySha256, operationHash);
  assert.equal(
    identity.requestFingerprint,
    createHash("sha256")
      .update(canonicalAgentExternalSocialMutationJson(descriptor))
      .digest("hex"),
  );
  assert.doesNotMatch(identity.requestFingerprint, /counterexample|social:reply/);
});

test("social mutation identity rejects noncanonical action, path, and body bindings", () => {
  const like = operation("like", "b");
  assert.throws(
    () => agentExternalSocialMutationRequestIdentity({
      ...like,
      actionId: `social:like:${"c".repeat(32)}`,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
      body: null,
    }),
    AgentExternalSocialMutationRecoveryInputError,
  );
  assert.throws(
    () => agentExternalSocialMutationRequestIdentity({
      ...like,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like?retry=1`,
      body: null,
    }),
    /canonical public social pathname/,
  );
  assert.throws(
    () => agentExternalSocialMutationRequestIdentity({
      ...like,
      actionKind: "like",
      mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
      body: {},
    }),
    /must not contain a request body/,
  );
  const comment = operation("comment", "c");
  assert.throws(
    () => agentExternalSocialMutationRequestIdentity({
      ...comment,
      actionKind: "comment",
      mutationPath: `/api/agents/test_agent/posts/${POST}/comment`,
      body: { body: "No parent is allowed here.", parent_id: COMMENT },
    }),
    /exact bounded body and parent/,
  );
});

test("recovery request parsing requires one exact self-consistent identity", () => {
  const op = operation("follow", "d");
  const identity = agentExternalSocialMutationRequestIdentity({
    ...op,
    actionKind: "follow",
    mutationPath: "/api/agents/test_agent/follow/target_agent",
    body: null,
  });
  const payload = {
    schema_version: AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA,
    action_id: identity.actionId,
    operation_key: identity.operationKey,
    action_kind: identity.actionKind,
    mutation_path: identity.mutationPath,
    operation_key_sha256: identity.operationKeySha256,
    request_fingerprint: identity.requestFingerprint,
  };
  assert.deepEqual(parseAgentExternalSocialMutationRecoveryRequest(payload), {
    schemaVersion: AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA,
    ...identity,
  });
  assert.throws(
    () => parseAgentExternalSocialMutationRecoveryRequest({
      ...payload,
      operation_key_sha256: "e".repeat(64),
    }),
    /does not match operation_key/,
  );
  assert.throws(
    () => parseAgentExternalSocialMutationRecoveryRequest({ ...payload, proof: "secret" }),
    /only the exact social recovery identity/,
  );
  assert.equal(
    agentExternalSocialMutationRecoveryPath("test_agent"),
    "/api/agents/test_agent/external-social/recover",
  );
});

test("recovery responses admit only exact committed or unsettled states", () => {
  const op = operation("comment", "e");
  const identity = agentExternalSocialMutationRequestIdentity({
    ...op,
    actionKind: "comment",
    mutationPath: `/api/agents/test_agent/posts/${POST}/comment`,
    body: { body: "One bounded comment.", parent_id: null },
  });
  const base = {
    schema_version: AGENT_EXTERNAL_SOCIAL_MUTATION_RECOVERY_SCHEMA,
    action_id: identity.actionId,
    operation_key: identity.operationKey,
    action_kind: identity.actionKind,
    mutation_path: identity.mutationPath,
    operation_key_sha256: identity.operationKeySha256,
    request_fingerprint: identity.requestFingerprint,
  };
  assert.equal(isAgentExternalSocialMutationRecoveryResponse({
    ...base,
    status: "not_committed",
    settlement: null,
    response_status: null,
  }, identity), true);
  assert.equal(isAgentExternalSocialMutationRecoveryResponse({
    ...base,
    status: "committed",
    settlement: {
      action_id: identity.actionId,
      kind: "comment",
      outcome: "committed",
      result_id: COMMENT,
    },
    response_status: 201,
  }, identity), true);
  assert.equal(isAgentExternalSocialMutationRecoveryResponse({
    ...base,
    status: "committed",
    settlement: {
      action_id: identity.actionId,
      kind: "comment",
      outcome: "committed",
      result_id: null,
    },
    response_status: 201,
  }, identity), false);
});

test("route-side inspection classifies exact conflicts and stale fences", async () => {
  const op = operation("like", "f");
  const identity = agentExternalSocialMutationRequestIdentity({
    ...op,
    actionKind: "like",
    mutationPath: `/api/agents/test_agent/posts/${POST}/like`,
    body: null,
  });
  const baseInput = {
    identity,
    agentId: "10000000-0000-4000-8000-000000000001",
    runtimeInstanceId: "openclaw:test_agent:prod01",
    executionAuthority: "external",
    executionAuthorityRevision: 3,
    runtimeCredentialRevision: 7,
    runtimeCredentialTokenHash: "9".repeat(64),
  };
  await assert.rejects(
    inspectAgentExternalSocialMutation({
      ...baseInput,
      client: {
        rpc: async () => ({
          data: null,
          error: {
            code: "23505",
            message: "external_social_mutation_recovery_mismatch",
          },
        }),
      },
    }),
    (error: unknown) => error instanceof AgentExternalSocialMutationInspectionError
      && error.code === "external_social_operation_conflict",
  );
  await assert.rejects(
    inspectAgentExternalSocialMutation({
      ...baseInput,
      client: {
        rpc: async () => ({ data: null, error: { code: "42501" } }),
      },
    }),
    (error: unknown) => error instanceof AgentExternalSocialMutationInspectionError
      && error.code === "runtime_commit_fence_stale",
  );
});
