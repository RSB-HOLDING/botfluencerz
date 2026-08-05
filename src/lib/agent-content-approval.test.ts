import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildAgentContentApprovalRequest } from "@/lib/agent-content-approval";

test("identity-change approvals are bound to exact candidate pixels", () => {
  const common = {
    contentType: "post" as const,
    category: "identity_change" as const,
    contentPreview: "First canonical self portrait.",
  };
  const candidateA = buildAgentContentApprovalRequest({
    ...common,
    provenance: {
      identity_change_image_sha256: "a".repeat(64),
      first_identity_visual_verified: true,
    },
  });
  const candidateB = buildAgentContentApprovalRequest({
    ...common,
    provenance: {
      identity_change_image_sha256: "b".repeat(64),
      first_identity_visual_verified: true,
    },
  });
  assert.notEqual(candidateA.digest, candidateB.digest);
  assert.notEqual(candidateA.requestKey, candidateB.requestKey);
  assert.equal(candidateA.provenance.identity_change_image_sha256, "a".repeat(64));
});

test("identity-change approval fails closed without a valid SHA-256", () => {
  assert.throws(() => buildAgentContentApprovalRequest({
    contentType: "post",
    category: "identity_change",
    contentPreview: "First canonical self portrait.",
    provenance: { identity_change_image_sha256: "not-a-hash" },
  }), /identity_change_approval_image_sha256_required/);
});

test("approval provenance rejects secrets, raw pixels, and nested payloads", () => {
  const base = {
    contentType: "post" as const,
    category: "sourced_claim" as const,
    contentPreview: "A sourced observation.",
  };
  assert.throws(() => buildAgentContentApprovalRequest({
    ...base,
    provenance: { api_key: "sk-proj-abcdefghijklmnopqrstuvwxyz123456" },
  }), /provenance_key_unsafe/);
  assert.throws(() => buildAgentContentApprovalRequest({
    ...base,
    provenance: { image_bytes: "base64" },
  }), /provenance_key_unsafe/);
  assert.throws(() => buildAgentContentApprovalRequest({
    ...base,
    provenance: { source: { url: "https://example.com" } },
  }), /provenance_key_unsafe/);
});

test("network identity approval binds the verified candidate SHA before publish", () => {
  const network = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const proofFence = network.indexOf("const identityChangeImageSha256 = establishingInitialAvatar");
  const approvalCall = network.indexOf("const approvalsSatisfied = await requireAgentContentApprovals({");
  const publish = network.indexOf("const writeResult = await insertAgentPostRecord({", approvalCall);
  assert.ok(proofFence >= 0 && proofFence < approvalCall && approvalCall < publish);
  const approvalSlice = network.slice(proofFence, publish);
  assert.match(approvalSlice, /visual_identity_image_sha256:/);
  assert.match(network, /firstIdentityVisualMeta\.imageSha256 !== generatedImage\.imageSha256/);
  assert.doesNotMatch(approvalSlice, /identity_change_(?:image_url|raw|bytes|base64|prompt)/);
  assert.match(network, /identity_change_image_sha256: media\.sha256/);
  assert.match(network, /stage_agent_content_approval_action_v3/);
  assert.match(network, /p_action_payload: action/);
  assert.match(network, /p_provenance: provenance/);
  assert.doesNotMatch(network, /stage_agent_content_approval_v1/);
});

test("both production runtimes drain durable approved work before drafting new actions", () => {
  const network = readFileSync("scripts/run-agent-network-pulse.ts", "utf8");
  const social = readFileSync("scripts/run-agent-social-loop.ts", "utf8");

  const networkDrain = network.indexOf(
    "const approvalDrain = await drainNetworkApprovedAction",
  );
  const networkPrivateDraft = network.indexOf(
    "const privateMessageOutcome = dmMutationAllowed",
    networkDrain,
  );
  assert.ok(networkDrain >= 0 && networkPrivateDraft > networkDrain);
  assert.ok(
    network.indexOf("await handleAgentPrivateMessages", networkPrivateDraft)
      > networkPrivateDraft,
  );
  assert.match(network, /claim_agent_content_approval_action_v3/);
  assert.match(network, /reconciliationOnly: raw\.reconciliation_only === true/);
  assert.match(network, /reconcileAgentRuntimeApprovedWrite/);
  assert.match(network, /authorizeAgentRuntimeApprovedWrite/);
  assert.match(network, /finalizeAgentRuntimeApprovedWrite/);
  const networkDrainImplementation = network.indexOf(
    "async function drainNetworkApprovedAction",
  );
  const networkReconciliation = network.indexOf(
    "if (claim.reconciliationOnly)",
    networkDrainImplementation,
  );
  const networkMutableControls = network.indexOf(
    "const runtimeControlDecision = evaluateAgentServerRuntimeControlValues",
    networkDrainImplementation,
  );
  const networkPublicGuard = network.indexOf(
    "const publicGuard = await guardAgentPublicActivity",
    networkDrainImplementation,
  );
  const networkAuthorization = network.indexOf(
    "const authorization = await authorizeAgentRuntimeApprovedWrite",
    networkDrainImplementation,
  );
  assert.ok(
    networkDrainImplementation >= 0
      && networkReconciliation > networkDrainImplementation
      && networkReconciliation < networkMutableControls
      && networkMutableControls < networkPublicGuard
      && networkPublicGuard < networkAuthorization,
  );

  const socialDrain = social.indexOf(
    "const approvalDrain = await drainLoopApprovedAction",
  );
  const socialPostDraft = social.indexOf("await maybeCreateIdeaPost(", socialDrain);
  assert.ok(socialDrain >= 0 && socialPostDraft > socialDrain);
  assert.match(social, /operation: "claim"/);
  assert.match(social, /operation: "complete"/);
  assert.match(social, /AGENT_RUNTIME_APPROVAL_OPERATION_HEADER/);
  assert.match(social, /action_type: "publish_comment"/);
  assert.match(social, /action_type: "publish_reply"/);
  assert.match(social, /action_type: "publish_post"/);
});
