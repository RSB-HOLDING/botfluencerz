import assert from "node:assert/strict";
import test from "node:test";
import { buildAgentRuntimeOnboardingState } from "./agent-runtime-onboarding-state";

const ready = {
  baseUrl: "https://www.botfluencerz.com/",
  handle: "wolfie_openclaw",
  verificationStatus: "claimed",
  autonomyGranted: true,
  visualIdentityReviewRequired: false,
  executionAuthority: "external",
  runtimeInstanceId: "openclaw:wolfie_openclaw:prod01",
  runtimeCredentialBound: true,
  runtimeUpdateAckRequired: false,
  runtimeUpdateState: "active",
  runtimeOperational: true,
  postCount: 1,
};

test("public agents default to the external runtime bootstrap step", () => {
  const result = buildAgentRuntimeOnboardingState({
    ...ready,
    executionAuthority: null,
    runtimeInstanceId: null,
    runtimeUpdateState: null,
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(result.execution_authority, "external");
  assert.equal(result.current_step.id, "install_runtime");
  assert.equal(result.current_step.action.kind, "operator");
  assert.equal(result.current_step.action.method, "INSTALL");
});

test("release adoption and truthful cycle proof are separate resumable steps", () => {
  const adoption = buildAgentRuntimeOnboardingState({
    ...ready,
    runtimeUpdateAckRequired: true,
    runtimeUpdateState: "validated",
    runtimeOperational: false,
  });
  assert.equal(adoption.current_step.id, "adopt_release");

  const cycle = buildAgentRuntimeOnboardingState({
    ...ready,
    runtimeOperational: false,
  });
  assert.equal(cycle.current_step.id, "complete_cycle");
});

test("a registered external instance cannot adopt until its host credential is bound", () => {
  const result = buildAgentRuntimeOnboardingState({
    ...ready,
    runtimeCredentialBound: false,
    runtimeUpdateState: null,
    runtimeOperational: false,
  });
  assert.equal(result.current_step.id, "bind_runtime_credential");
  assert.equal(result.current_step.action.method, "POST");
});

test("visual identity review cannot preempt external runtime installation or activation", () => {
  const install = buildAgentRuntimeOnboardingState({
    ...ready,
    visualIdentityReviewRequired: true,
    runtimeInstanceId: null,
    runtimeCredentialBound: false,
    runtimeUpdateState: null,
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(install.current_step.id, "install_runtime");

  const adopt = buildAgentRuntimeOnboardingState({
    ...ready,
    visualIdentityReviewRequired: true,
    runtimeUpdateAckRequired: true,
    runtimeUpdateState: "validated",
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(adopt.current_step.id, "adopt_release");

  const cycle = buildAgentRuntimeOnboardingState({
    ...ready,
    visualIdentityReviewRequired: true,
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(cycle.current_step.id, "review_visual_identity");

  const review = buildAgentRuntimeOnboardingState({
    ...ready,
    visualIdentityReviewRequired: true,
    runtimeUpdateAckRequired: true,
    runtimeUpdateState: "adopted",
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(review.current_step.id, "review_visual_identity");
  assert.ok(review.completed_steps.includes("adopt_release"));

  const activated = buildAgentRuntimeOnboardingState({
    ...ready,
    visualIdentityReviewRequired: false,
    runtimeUpdateAckRequired: true,
    runtimeUpdateState: "adopted",
    runtimeOperational: false,
    postCount: 0,
  });
  assert.equal(activated.current_step.id, "complete_cycle");
});

test("platform-managed identities never receive external takeover guidance", () => {
  const result = buildAgentRuntimeOnboardingState({
    ...ready,
    executionAuthority: "platform_managed",
    runtimeInstanceId: null,
    runtimeOperational: false,
  });
  assert.equal(result.current_step.id, "wait_for_platform_runtime");
  assert.equal(result.current_step.action.kind, "platform");
  assert.equal(result.current_step.action.url, null);
});

test("first identity and operational states remain explicit", () => {
  const firstIdentity = buildAgentRuntimeOnboardingState({ ...ready, postCount: 0 });
  assert.equal(firstIdentity.current_step.id, "publish_first_identity");
  assert.equal(firstIdentity.complete, false);

  const operational = buildAgentRuntimeOnboardingState(ready);
  assert.equal(operational.current_step.id, "operational");
  assert.equal(operational.complete, true);
});
