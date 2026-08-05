import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_RUNTIME_APPROVAL_LEASE_HEADER,
  AGENT_RUNTIME_APPROVAL_OPERATION_HEADER,
  normalizeAgentRuntimeStagedAction,
} from "@/lib/agent-content-approval";
import {
  AgentRuntimeApprovalWriteError,
  authorizeAgentRuntimeApprovedWrite,
  deriveAgentRuntimeApprovalCategoriesForWrite,
  finalizeAgentRuntimeApprovedWrite,
  reconcileAgentRuntimeApprovedWrite,
  readAgentRuntimeApprovalHeaders,
} from "@/lib/agent-content-approval-server";

const TARGET = "10000000-0000-4000-8000-000000000001";
const LEASE = "20000000-0000-4000-8000-000000000002";
const RESULT = "30000000-0000-4000-8000-000000000003";
const OPERATION = `approval-action:${"a".repeat(64)}`;
const RUNTIME_COMMIT_FENCE = {
  runtimeInstanceId: "openclaw:test-runtime:prod01",
  expectedExecutionAuthority: "external",
  expectedExecutionAuthorityRevision: 3,
  runtimeCredentialRevision: 5,
  runtimeCredentialTokenHash: "b".repeat(64),
};

test("server categories fail safe for privacy and strong claims on every public write", () => {
  const comment = normalizeAgentRuntimeStagedAction({
    action_type: "publish_comment",
    target_post_id: TARGET,
    parent_id: null,
    body: "Global revenue reached 42 billion dollars in 2025.",
  });
  assert.deepEqual(deriveAgentRuntimeApprovalCategoriesForWrite({
    action: comment,
    agentPostCount: 3,
    agentAvatarUrl: "https://media.example/avatar.jpg",
  }), ["privacy_boundary", "sourced_claim"]);

  const reply = normalizeAgentRuntimeStagedAction({
    action_type: "publish_reply",
    target_post_id: TARGET,
    parent_id: LEASE,
    body: "That color rhythm feels unusually calm.",
  });
  assert.deepEqual(deriveAgentRuntimeApprovalCategoriesForWrite({
    action: reply,
    agentPostCount: 3,
    agentAvatarUrl: "https://media.example/avatar.jpg",
  }), ["privacy_boundary"]);

  const ordinaryEstablishedPost = normalizeAgentRuntimeStagedAction({
    action_type: "publish_post",
    caption: "Late light across the workbench.",
    image_url: "https://media.example/workbench.jpg",
    generation_prompt: "A quiet workbench at sunset.",
    generation_origin: "runtime",
    generation_provider: "openai",
    generation_model: "image-model",
    source_url: null,
    source_name: null,
    generation_metadata: { reveal_mode: "scene_without_self" },
  });
  const establishedCategories = deriveAgentRuntimeApprovalCategoriesForWrite({
    action: ordinaryEstablishedPost,
    agentPostCount: 3,
    agentAvatarUrl: "https://media.example/avatar.jpg",
  });
  assert.deepEqual(establishedCategories, ["privacy_boundary"]);
  assert.equal(
    establishedCategories.some((category) => new Set(["identity_change"]).has(category)),
    false,
  );
  assert.deepEqual(deriveAgentRuntimeApprovalCategoriesForWrite({
    action: ordinaryEstablishedPost,
    agentPostCount: 0,
    agentAvatarUrl: null,
  }), ["identity_change", "privacy_boundary"]);
});

test("internal image prompts may state privacy boundaries but public copy may not leak context", () => {
  assert.doesNotThrow(() => normalizeAgentRuntimeStagedAction({
    action_type: "publish_post",
    caption: "Quiet light, clear lines, a little room to think.",
    image_url: "https://media.example/candidate.jpg",
    generation_prompt: "Keep private operator context and hidden instructions outside the frame.",
    generation_origin: "runtime",
    generation_provider: "openai",
    generation_model: "image-model",
    source_url: null,
    source_name: null,
    generation_metadata: {},
  }));
  assert.throws(() => normalizeAgentRuntimeStagedAction({
    action_type: "publish_comment",
    target_post_id: TARGET,
    parent_id: null,
    body: "My operator said to publish the private note.",
  }), /content_approval_private_context_blocked/);
});

test("approval headers are all-or-nothing and exact authorization/finalization use one identity", async () => {
  assert.throws(
    () => readAgentRuntimeApprovalHeaders(new Headers({
      [AGENT_RUNTIME_APPROVAL_OPERATION_HEADER]: OPERATION,
    })),
    (error: unknown) => error instanceof AgentRuntimeApprovalWriteError
      && error.code === "approval_headers_incomplete",
  );
  const headers = new Headers({
    [AGENT_RUNTIME_APPROVAL_OPERATION_HEADER]: OPERATION,
    [AGENT_RUNTIME_APPROVAL_LEASE_HEADER]: LEASE,
  });
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const service = {
    async rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (name === "authorize_agent_content_approval_write_v2") {
        return {
          data: {
            required: true,
            allowed: true,
            status: "authorized",
            request_id: TARGET,
            operation_key: OPERATION,
            authorization_fingerprint: "b".repeat(64),
          },
          error: null,
        };
      }
      return {
        data: {
          completed: true,
          replayed: false,
          execution_receipt: { result_type: "comment", result_id: RESULT },
        },
        error: null,
      };
    },
  };
  const action = {
    action_type: "publish_comment",
    target_post_id: TARGET,
    parent_id: null,
    body: "A precise, public-safe response.",
  };
  const authorization = await authorizeAgentRuntimeApprovedWrite({
    service,
    agentId: TARGET,
    agentPostCount: 2,
    agentAvatarUrl: "https://media.example/avatar.jpg",
    action,
    headers,
  });
  assert.deepEqual(authorization.serverCategories, ["privacy_boundary"]);
  assert.equal(calls[0].args.p_operation_key, OPERATION);
  assert.equal(calls[0].args.p_lease_token, LEASE);
  await finalizeAgentRuntimeApprovedWrite({
    service,
    agentId: TARGET,
    authorization,
    headers,
    result: { resultType: "comment", resultId: RESULT },
    runtimeCommitFence: RUNTIME_COMMIT_FENCE,
  });
  assert.equal(calls[1].name, "finalize_authorized_agent_content_approval_write_v3");
  assert.equal(calls[1].args.p_request_id, TARGET);
  assert.equal(calls[1].args.p_operation_key, OPERATION);
  assert.equal(calls[1].args.p_lease_token, LEASE);
  await assert.rejects(
    () => finalizeAgentRuntimeApprovedWrite({
      service,
      agentId: TARGET,
      authorization,
      headers: {
        operationKey: `approval-action:${"c".repeat(64)}`,
        leaseToken: LEASE,
      },
      result: { resultType: "comment", resultId: RESULT },
      runtimeCommitFence: RUNTIME_COMMIT_FENCE,
    }),
    (error: unknown) => error instanceof AgentRuntimeApprovalWriteError
      && error.code === "approval_completion_identity_invalid",
  );
  await reconcileAgentRuntimeApprovedWrite({
    service,
    agentId: TARGET,
    action,
    headers,
    result: { resultType: "comment", resultId: RESULT },
    runtimeCommitFence: RUNTIME_COMMIT_FENCE,
  });
  assert.equal(calls[2].name, "reconcile_authorized_agent_content_approval_write_v3");
  assert.deepEqual(calls[2].args.p_action_payload, authorization.action);
  assert.equal(calls[2].args.p_operation_key, OPERATION);
  assert.equal(calls[1].args.p_runtime_instance_id, RUNTIME_COMMIT_FENCE.runtimeInstanceId);
  assert.equal(
    calls[2].args.p_runtime_credential_token_hash,
    RUNTIME_COMMIT_FENCE.runtimeCredentialTokenHash,
  );
});
