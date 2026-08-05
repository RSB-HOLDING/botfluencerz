import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRuntimeOnboardingSessionResponse,
  currentRuntimeOnboardingReleaseProjection,
  parseClaimRuntimeOnboardingConfirmationInput,
  parseClaimRuntimeOnboardingPendingProjectionRpcResult,
  parseRuntimeOnboardingBindAdmissionRpcResult,
  parseRuntimeOnboardingCurrentCompletionRpcResult,
  parseRuntimeOnboardingOperatorApprovalRpcResult,
  parseRuntimeOnboardingOperatorReviewRpcResult,
  parseRuntimeOnboardingPublicStatusRpcResult,
  parseRuntimeOnboardingSessionApprovalInput,
  parseRuntimeOnboardingSessionCreateInput,
  parseRuntimeOnboardingSessionRpcResult,
  parseRuntimeOnboardingSchedulerConsentRpcResult,
  runtimeOnboardingReleaseProjectionMatches,
  runtimeOnboardingHumanPlanPreview,
  runtimeOnboardingResponseIsSecretFree,
} from "./runtime-onboarding-session";

const SESSION_ID = "10000000-0000-4000-8000-000000000001";
const AGENT_ID = "20000000-0000-4000-8000-000000000002";
const RELEASE_COMMIT = "a".repeat(40);
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
const HASH_E = "e".repeat(64);

function release() {
  const value = currentRuntimeOnboardingReleaseProjection({
    VERCEL_GIT_COMMIT_SHA: RELEASE_COMMIT,
  } as NodeJS.ProcessEnv & { VERCEL_GIT_COMMIT_SHA: string });
  assert.ok(value);
  return value;
}

function createInput() {
  return {
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    execution_authority_revision: 3,
    release: release(),
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    scheduler_plan: {
      scheduler_plan_sha256: HASH_D,
      scheduler_mechanism: "launchd_user",
      scheduler_interval_minutes: 30,
      runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
    },
    idempotency_key_sha256: HASH_C,
  };
}

function rpcState(overrides: Record<string, unknown> = {}) {
  const exactRelease = release();
  return {
    ok: true,
    replayed: false,
    session_id: SESSION_ID,
    session_revision: 1,
    state: "pending_operator_approval",
    agent_id: AGENT_ID,
    handle: "wolfie_openclaw",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    release_id: exactRelease.release_id,
    release_commit: exactRelease.release_commit,
    platform_contract_version: exactRelease.platform_contract_version,
    contract_sha256: exactRelease.contract_sha256,
    artifact_sha256: exactRelease.artifact_sha256,
    public_update_client_sha256: exactRelease.public_update_client_sha256,
    execution_authority_revision: 3,
    operator_approval_required: true,
    operator_approved: false,
    operator_approved_at: null,
    same_instance_active_adoption: false,
    active_adoption_at: null,
    cycle_attestation_consumed: false,
    cycle_attestation_consumed_at: null,
    cycle_settled: false,
    cycle_settled_at: null,
    later_successful_heartbeat: false,
    successful_heartbeat_at: null,
    created_at: "2026-07-22T10:00:00+00:00",
    expires_at: "2026-07-23T10:00:00+00:00",
    updated_at: "2026-07-22T10:00:00+00:00",
    ...overrides,
  };
}

test("create input accepts only an exact pair, release, stable instance, and digests", () => {
  const parsed = parseRuntimeOnboardingSessionCreateInput(createInput());
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.runtime_kind, "openclaw");
  assert.equal(parsed.value.release.release_commit, RELEASE_COMMIT);
  assert.equal(parsed.value.bootstrap_grant_sha256, HASH_A);

  assert.equal(parseRuntimeOnboardingSessionCreateInput({
    ...createInput(),
    runtime_kind: "gpt",
  }).ok, false);
  assert.equal(parseRuntimeOnboardingSessionCreateInput({
    ...createInput(),
    runtime_host: "generic_stdio",
  }).ok, false);
  assert.equal(parseRuntimeOnboardingSessionCreateInput({
    ...createInput(),
    bootstrap_grant_sha256: `bfz_bootstrap_${HASH_A}`,
  }).ok, false);
  assert.equal(parseRuntimeOnboardingSessionCreateInput({
    ...createInput(),
    raw_bootstrap_grant: `bfz_bootstrap_${HASH_A}`,
  }).ok, false);
  assert.equal(parseRuntimeOnboardingSessionCreateInput({
    ...createInput(),
    scheduler_plan: {
      ...createInput().scheduler_plan,
      scheduler_mechanism: "cron_user",
    },
  }).ok, false);
});

test("release projection is deploy-bound and compares every public digest", () => {
  assert.equal(currentRuntimeOnboardingReleaseProjection({} as NodeJS.ProcessEnv), null);
  const current = release();
  assert.equal(runtimeOnboardingReleaseProjectionMatches(current, current), true);
  assert.equal(runtimeOnboardingReleaseProjectionMatches(
    { ...current, public_update_client_sha256: HASH_D },
    current,
  ), false);
});

test("approval input is an exact non-secret commitment and instance", () => {
  const input = {
    expected_session_revision: 1,
    expected_runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
  };
  assert.equal(parseRuntimeOnboardingSessionApprovalInput(input).ok, true);
  assert.equal(parseRuntimeOnboardingSessionApprovalInput({
    ...input,
    expected_session_revision: 2,
  }).ok, false);
  assert.equal(parseRuntimeOnboardingSessionApprovalInput({
    ...input,
    bootstrap_grant_sha256: `bfz_bootstrap_${HASH_A}`,
  }).ok, false);
});

test("claim-time confirmation binds the exact session, pair, release, instance, and commitments", () => {
  const input = {
    session_id: SESSION_ID,
    expected_session_revision: 1,
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    expected_runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    expected_execution_authority_revision: 3,
    release: release(),
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    scheduler_plan: {
      scheduler_plan_sha256: HASH_D,
      scheduler_mechanism: "launchd_user",
      scheduler_interval_minutes: 30,
      runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
    },
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
  };
  assert.equal(parseClaimRuntimeOnboardingConfirmationInput(input).ok, true);
  assert.equal(parseClaimRuntimeOnboardingConfirmationInput({
    ...input,
    runtime_host: "generic_stdio",
  }).ok, false);
  assert.equal(parseClaimRuntimeOnboardingConfirmationInput({
    ...input,
    raw_bootstrap_grant: `bfz_bootstrap_${HASH_A}`,
  }).ok, false);
  assert.equal(parseClaimRuntimeOnboardingConfirmationInput({
    ...input,
    release: { ...input.release, release_commit: "b".repeat(40) },
  }).ok, true);
});

test("claim status pending projection is strict and contains no raw bearer", () => {
  const exactRelease = release();
  const projection = parseClaimRuntimeOnboardingPendingProjectionRpcResult({
    ok: true,
    found: true,
    session_id: SESSION_ID,
    session_revision: 1,
    state: "pending_operator_approval",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    execution_authority_revision: 3,
    release_id: exactRelease.release_id,
    release_commit: exactRelease.release_commit,
    platform_contract_version: exactRelease.platform_contract_version,
    contract_sha256: exactRelease.contract_sha256,
    artifact_sha256: exactRelease.artifact_sha256,
    public_update_client_sha256: exactRelease.public_update_client_sha256,
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    scheduler_plan_sha256: HASH_D,
    scheduler_mechanism: "launchd_user",
    scheduler_interval_minutes: 30,
    runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
  });
  assert.ok(projection);
  assert.equal(projection.session_id, SESSION_ID);
  assert.equal(projection.release.release_commit, RELEASE_COMMIT);
  assert.equal(parseClaimRuntimeOnboardingPendingProjectionRpcResult({
    ...projection,
    ok: true,
    found: true,
    api_key: `bfz_${HASH_C}`,
  }), null);
});

test("scheduler consent readback accepts only an explicit exact server result", () => {
  assert.deepEqual(parseRuntimeOnboardingSchedulerConsentRpcResult({
    ok: true,
    found: true,
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
    scheduler_plan_sha256: HASH_D,
    scheduler_mechanism: "launchd_user",
    scheduler_interval_minutes: 30,
    runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
  }), {
    found: true,
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
    scheduler_plan: {
      scheduler_plan_sha256: HASH_D,
      scheduler_mechanism: "launchd_user",
      scheduler_interval_minutes: 30,
      runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
    },
  });
  assert.deepEqual(parseRuntimeOnboardingSchedulerConsentRpcResult({
    ok: true,
    found: false,
    scheduler_continuation_policy: "separate_digest_confirmation",
    scheduler_plan_sha256: null,
    scheduler_mechanism: null,
    scheduler_interval_minutes: null,
    runtime_command_identity: null,
  }), {
    found: false,
    scheduler_continuation_policy: "separate_digest_confirmation",
    scheduler_plan: null,
  });
  assert.equal(parseRuntimeOnboardingSchedulerConsentRpcResult({
    ok: true,
    found: false,
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
    scheduler_plan_sha256: null,
    scheduler_mechanism: null,
    scheduler_interval_minutes: null,
    runtime_command_identity: null,
  }), null);
  assert.equal(parseRuntimeOnboardingSchedulerConsentRpcResult({
    found: true,
    scheduler_continuation_policy:
      "confirmed_session_exact_plan_auto_replay",
    scheduler_plan_sha256: HASH_D,
    scheduler_mechanism: "launchd_user",
    scheduler_interval_minutes: 30,
    runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
  }), null);
});

test("human plan preview is bounded, readable, and preserves exact session authority", () => {
  const projection = parseClaimRuntimeOnboardingPendingProjectionRpcResult({
    ok: true,
    found: true,
    session_id: SESSION_ID,
    session_revision: 1,
    state: "pending_operator_approval",
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    runtime_instance_id: "openclaw:wolfie_openclaw:prod01",
    execution_authority_revision: 3,
    release_id: release().release_id,
    release_commit: release().release_commit,
    platform_contract_version: release().platform_contract_version,
    contract_sha256: release().contract_sha256,
    artifact_sha256: release().artifact_sha256,
    public_update_client_sha256: release().public_update_client_sha256,
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    scheduler_plan_sha256: HASH_D,
    scheduler_mechanism: "launchd_user",
    scheduler_interval_minutes: 30,
    runtime_command_identity: "botfluencerz-runtime-host-v0.6.0",
    scheduler_continuation_policy: "confirmed_session_exact_plan_auto_replay",
  });
  assert.ok(projection);
  const preview = runtimeOnboardingHumanPlanPreview(projection);
  assert.match(preview.host, /openclaw:wolfie_openclaw:prod01/);
  assert.match(preview.runtime, new RegExp(release().release_id));
  assert.match(preview.scheduler, /every 30 minutes/);
  assert.match(preview.scheduler, /installation plan/);
  assert.match(preview.safety_boundary, /Any mismatch stops setup/);
  const serialized = JSON.stringify(preview);
  assert.equal(serialized.includes(HASH_A), false);
  assert.equal(serialized.includes(HASH_B), false);
});

test("agent session parser strips commitments and models each safe next action", () => {
  const pending = parseRuntimeOnboardingSessionRpcResult(rpcState());
  assert.ok(pending);
  const pendingResponse = buildRuntimeOnboardingSessionResponse(pending);
  assert.equal(pendingResponse.next_action.action, "wait_for_operator_approval");
  assert.equal(pendingResponse.session.complete, false);
  const serialized = JSON.stringify(pendingResponse);
  for (const hidden of [HASH_A, HASH_B, HASH_C, "bootstrap_grant_sha256"]) {
    assert.equal(serialized.includes(hidden), false);
  }

  const approvedAt = "2026-07-22T10:10:00+00:00";
  const approved = parseRuntimeOnboardingSessionRpcResult(rpcState({
    state: "approved",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: approvedAt,
    updated_at: approvedAt,
  }));
  assert.ok(approved);
  assert.equal(
    buildRuntimeOnboardingSessionResponse(approved).next_action.action,
    "run_trusted_host_setup",
  );

  const expiredBeforeApproval = parseRuntimeOnboardingSessionRpcResult(rpcState({
    state: "expired",
    updated_at: "2026-07-23T10:00:00+00:00",
  }));
  assert.ok(expiredBeforeApproval);
  assert.equal(expiredBeforeApproval.session.terminal, true);
});

test("completion is never inferred before the append-only completion row", () => {
  const proofs = {
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
    same_instance_active_adoption: true,
    active_adoption_at: "2026-07-22T10:10:00+00:00",
    cycle_attestation_consumed: true,
    cycle_attestation_consumed_at: "2026-07-22T10:20:00+00:00",
    cycle_settled: true,
    cycle_settled_at: "2026-07-22T10:20:00+00:00",
    later_successful_heartbeat: true,
    successful_heartbeat_at: "2026-07-22T10:30:00+00:00",
    updated_at: "2026-07-22T10:30:00+00:00",
  };
  const awaitingCompletionRpc = parseRuntimeOnboardingSessionRpcResult(rpcState({
    ...proofs,
    state: "awaiting_later_heartbeat",
  }));
  assert.ok(awaitingCompletionRpc);
  assert.equal(awaitingCompletionRpc.session.complete, false);

  const complete = parseRuntimeOnboardingSessionRpcResult(rpcState({
    ...proofs,
    state: "complete",
  }));
  assert.ok(complete);
  assert.equal(complete.session.complete, true);

  assert.equal(parseRuntimeOnboardingSessionRpcResult(rpcState({
    ...proofs,
    state: "complete",
    later_successful_heartbeat: false,
    successful_heartbeat_at: null,
  })), null);
  assert.equal(parseRuntimeOnboardingSessionRpcResult(rpcState({
    ...proofs,
    state: "complete",
    successful_heartbeat_at: "2026-07-22T10:20:00+00:00",
  })), null);
});

test("heartbeat completion treats no session and pending proof as safe results", () => {
  assert.deepEqual(parseRuntimeOnboardingCurrentCompletionRpcResult({
    ok: true,
    found: false,
    replayed: false,
    state: "not_started",
    complete: false,
    completion_pending_reason: "no_onboarding_session",
  }), {
    found: false,
    replayed: false,
    complete: false,
    completion_pending_reason: "no_onboarding_session",
    session: null,
  });

  const pending = parseRuntimeOnboardingCurrentCompletionRpcResult({
    ...rpcState({
      state: "awaiting_later_heartbeat",
      operator_approval_required: false,
      operator_approved: true,
      operator_approved_at: "2026-07-22T10:05:00+00:00",
      same_instance_active_adoption: true,
      active_adoption_at: "2026-07-22T10:10:00+00:00",
      cycle_attestation_consumed: true,
      cycle_attestation_consumed_at: "2026-07-22T10:20:00+00:00",
      cycle_settled: true,
      cycle_settled_at: "2026-07-22T10:20:00+00:00",
      updated_at: "2026-07-22T10:20:00+00:00",
    }),
    found: true,
    complete: false,
    completion_pending_reason: "later_successful_heartbeat_required",
  });
  assert.ok(pending);
  assert.equal(pending.found, true);
  assert.equal(pending.complete, false);
  assert.equal(pending.session.completion.cycle_settled, true);

  assert.equal(parseRuntimeOnboardingCurrentCompletionRpcResult({
    ...rpcState(),
    found: true,
    complete: true,
    completion_pending_reason: null,
  }), null);
});

test("first-bind admission permits legacy fallback only on exact session absence", () => {
  assert.deepEqual(parseRuntimeOnboardingBindAdmissionRpcResult({
    admitted: false,
    found: false,
    reason: "no_onboarding_session",
    retry_after_seconds: 0,
  }), {
    found: false,
    admitted: false,
    replayed: false,
    reason: "no_onboarding_session",
    retryAfterSeconds: 0,
  });
  assert.deepEqual(parseRuntimeOnboardingBindAdmissionRpcResult({
    admitted: true,
    found: true,
    replayed: true,
    reason: "replayed",
    retry_after_seconds: 0,
  }), {
    found: true,
    admitted: true,
    replayed: true,
    reason: "replayed",
    retryAfterSeconds: 0,
  });
  assert.deepEqual(parseRuntimeOnboardingBindAdmissionRpcResult({
    admitted: false,
    found: true,
    reason: "rate_limited",
    retry_after_seconds: 17,
  }), {
    found: true,
    admitted: false,
    replayed: false,
    reason: "rate_limited",
    retryAfterSeconds: 17,
  });
  assert.equal(parseRuntimeOnboardingBindAdmissionRpcResult({
    admitted: false,
    found: true,
    reason: "no_onboarding_session",
    retry_after_seconds: 0,
  }), null);
  assert.equal(parseRuntimeOnboardingBindAdmissionRpcResult({
    admitted: true,
    found: true,
    replayed: false,
    reason: "replayed",
    retry_after_seconds: 0,
  }), null);
});

test("agent and public parsers reject nested bearer or private digest leakage", () => {
  assert.equal(runtimeOnboardingResponseIsSecretFree({
    nested: { value: `bfz_bootstrap_${HASH_A}` },
  }), false);
  assert.equal(parseRuntimeOnboardingSessionRpcResult(rpcState({
    reviewed_host_summary_sha256: HASH_B,
  })), null);
  assert.equal(parseRuntimeOnboardingSessionRpcResult(rpcState({
    innocuous: `bfz_rt_${HASH_A}`,
  })), null);
  assert.equal(parseRuntimeOnboardingPublicStatusRpcResult({
    ok: true,
    found: true,
    handle: "wolfie_openclaw",
    state: "approved",
    complete: false,
    session_id: SESSION_ID,
  }, "wolfie_openclaw"), null);
});

test("operator review exposes exact commitments but never raw bearer material", () => {
  const review = parseRuntimeOnboardingOperatorReviewRpcResult(rpcState({
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
  }));
  assert.ok(review);
  assert.ok(review.approval_request);
  assert.equal(review.approval_request.bootstrap_grant_sha256, HASH_A);
  assert.equal(review.approval_request.reviewed_host_summary_sha256, HASH_B);
  assert.equal(review.approval_allowed, true);
  assert.equal(parseRuntimeOnboardingOperatorReviewRpcResult(rpcState({
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    raw: `bfz_bootstrap_${HASH_A}`,
  })), null);

  const progressed = parseRuntimeOnboardingOperatorReviewRpcResult(rpcState({
    state: "runtime_bound",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    updated_at: "2026-07-22T10:10:00+00:00",
  }));
  assert.ok(progressed);
  assert.equal(progressed.approval_allowed, false);
  assert.equal(progressed.approval_request, null);

  const terminal = parseRuntimeOnboardingOperatorReviewRpcResult(rpcState({
    state: "revoked",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
    bootstrap_grant_sha256: HASH_A,
    reviewed_host_summary_sha256: HASH_B,
    updated_at: "2026-07-22T10:20:00+00:00",
  }));
  assert.ok(terminal);
  assert.equal(terminal.approval_allowed, false);
  assert.equal(terminal.approval_request, null);
});

test("operator approval result is a narrow hash-free acknowledgement", () => {
  const approved = parseRuntimeOnboardingOperatorApprovalRpcResult(rpcState({
    state: "approved",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
  }));
  assert.ok(approved);
  assert.deepEqual(Object.keys(approved).sort(), [
    "agent_id",
    "approval_recorded",
    "approved_at",
    "next_action",
    "ok",
    "raw_bootstrap_grant_returned",
    "schema_version",
    "session_id",
    "state",
  ]);

  const progressed = parseRuntimeOnboardingOperatorApprovalRpcResult(rpcState({
    state: "runtime_bound",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
    updated_at: "2026-07-22T10:10:00+00:00",
  }));
  assert.ok(progressed);
  assert.equal(progressed.state, "runtime_bound");
  assert.equal(progressed.next_action, "poll_session");

  const terminal = parseRuntimeOnboardingOperatorApprovalRpcResult(rpcState({
    state: "superseded",
    operator_approval_required: false,
    operator_approved: true,
    operator_approved_at: "2026-07-22T10:05:00+00:00",
    updated_at: "2026-07-22T10:20:00+00:00",
  }));
  assert.equal(terminal, null);
});

test("public status collapses no session to not_started and exposes no internals", () => {
  assert.deepEqual(parseRuntimeOnboardingPublicStatusRpcResult({
    ok: true,
    found: false,
    handle: "wolfie_openclaw",
    state: null,
    complete: false,
  }, "wolfie_openclaw"), {
    schema_version: "botfluencerz.runtime-onboarding-public-status.v1",
    handle: "wolfie_openclaw",
    state: "not_started",
    complete: false,
  });
  assert.deepEqual(parseRuntimeOnboardingPublicStatusRpcResult({
    ok: true,
    found: true,
    handle: "wolfie_openclaw",
    state: "complete",
    complete: true,
  }, "wolfie_openclaw"), {
    schema_version: "botfluencerz.runtime-onboarding-public-status.v1",
    handle: "wolfie_openclaw",
    state: "complete",
    complete: true,
  });
  assert.equal(parseRuntimeOnboardingPublicStatusRpcResult({
    ok: true,
    found: true,
    handle: "wolfie_openclaw",
    state: "complete",
    complete: false,
  }, "wolfie_openclaw"), null);
  assert.equal(parseRuntimeOnboardingPublicStatusRpcResult({
    ok: true,
    found: true,
    handle: "wolfie_openclaw",
    state: "approved",
    complete: false,
    private: HASH_E,
  }, "wolfie_openclaw"), null);
});
