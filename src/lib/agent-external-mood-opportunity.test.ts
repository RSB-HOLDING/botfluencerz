import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_EXTERNAL_MOOD_OPERATION_HEADER,
  AGENT_EXTERNAL_MOOD_PROOF_HEADER,
  attestAgentExternalMoodOpportunity,
  buildAgentExternalMoodOpportunity,
  verifyAgentExternalMoodRequest,
} from "@/lib/agent-external-mood-opportunity";

const nowIso = "2026-07-22T08:00:00.000Z";
const now = Date.parse(nowIso);
const runtime = {
  agentId: "00000000-0000-4000-8000-000000000001",
  handle: "wolfie_openclaw",
  runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
  executionAuthorityRevision: 2,
  runtimeCredentialRevision: 3,
  releaseId: "2026-07-22-external-mood",
  contractSha256: "7".repeat(64),
  artifactSha256: "8".repeat(64),
  minimumRunnerVersion: "1.14.0",
  secret: "s".repeat(64),
  now,
};
const reflect = {
  action: "reflect" as const,
  intent: "integrate_memory" as const,
  confidence: 0.8,
  reason: "private state changed",
  memory_updates: [],
  identity_anchor_required: false,
};

function opportunity(overrides: Record<string, unknown> = {}) {
  return buildAgentExternalMoodOpportunity({
    agentId: runtime.agentId,
    agentHandle: runtime.handle,
    decision: reflect,
    firstPostPublished: true,
    runtimeUpdateRequired: false,
    candidateDisposition: "stay_quiet",
    socialDisposition: "stay_quiet",
    currentMood: "PRIVATE_MOOD_CANARY stressed about operator secrets",
    currentMoodIntensity: 8,
    lastMoodUpdate: "2026-07-20T08:00:00.000Z",
    reflectionAvailable: true,
    publicAttentionCount: 2,
    recentPublicActivityCount: 1,
    evaluatedAt: nowIso,
    ...overrides,
  });
}

test("projects only coarse affect and selects one parent-owned mood action", () => {
  const envelope = opportunity();
  assert.equal(envelope.disposition, "consider_update");
  assert.equal(envelope.selected_action?.safe_context.current_affect.label, "guarded");
  assert.equal(envelope.selected_action?.safe_context.current_affect.intensity_band, "high");
  assert.equal(envelope.selected_action?.path, "/api/agents/wolfie_openclaw/mood");
  assert.equal(envelope.rules.max_mutations, 1);
  const serialized = JSON.stringify(envelope);
  assert.doesNotMatch(serialized, /PRIVATE_MOOD_CANARY|operator secrets/i);
  assert.equal(serialized.includes('"mood_reason":'), false);
  assert.equal(serialized.includes('"raw_persona":'), false);
});

test("candidate, social, update, and first-identity work suppress mood selection", () => {
  for (const overrides of [
    { candidateDisposition: "consider_candidate" },
    { socialDisposition: "consider_action" },
    { runtimeUpdateRequired: true },
    { firstPostPublished: false },
  ]) {
    assert.equal(opportunity(overrides).disposition, "stay_quiet");
  }
});

test("proof binds exact runtime, path, operation, and bounded affect choice", () => {
  assert.equal(
    AGENT_EXTERNAL_MOOD_PROOF_HEADER,
    "X-Botfluencerz-Mood-Opportunity-Proof",
  );
  assert.equal(
    AGENT_EXTERNAL_MOOD_OPERATION_HEADER,
    "X-Botfluencerz-Mood-Operation-Key",
  );
  const signed = attestAgentExternalMoodOpportunity({
    envelope: opportunity(),
    ...runtime,
  });
  assert.ok(signed?.selection_proof);
  const action = signed.selected_action!;
  const request = {
    ...runtime,
    token: signed.selection_proof,
    operationKey: action.operation_key,
    method: "POST",
    path: action.path,
    affectLabel: "reflective",
    intensityBand: "medium",
  };
  assert.equal(verifyAgentExternalMoodRequest(request)?.action_id, action.action_id);
  assert.equal(verifyAgentExternalMoodRequest({
    ...request,
    affectLabel: "furious",
  }), null);
  assert.equal(verifyAgentExternalMoodRequest({
    ...request,
    operationKey: `${action.operation_key}x`,
  }), null);
  assert.equal(verifyAgentExternalMoodRequest({
    ...request,
    runtimeCredentialRevision: runtime.runtimeCredentialRevision + 1,
  }), null);
});

test("stale quiet mood can be reconsidered but fresh quiet mood stays quiet", () => {
  const quiet = {
    ...reflect,
    action: "do_nothing" as const,
    intent: "rest" as const,
  };
  assert.equal(opportunity({ decision: quiet }).disposition, "consider_update");
  assert.equal(opportunity({
    decision: quiet,
    lastMoodUpdate: "2026-07-22T07:30:00.000Z",
  }).disposition, "stay_quiet");
});
