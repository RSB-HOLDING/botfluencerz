import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRuntimeUpdateAckDiagnostic,
  buildRuntimeUpdateDeliveryDiagnostic,
  classifyRuntimeUpdateAdoptionRpcError,
  isLegacyRuntimeUpdateVersionOnlyAckBody,
  nextRuntimeUpdateAdoptionState,
  runtimeUpdateAckRejectionMessage,
} from "./runtime-update-adoption-diagnostics";

test("current-release adoption diagnostics expose the next immutable state", () => {
  assert.equal(nextRuntimeUpdateAdoptionState(null), "discovered");
  assert.equal(nextRuntimeUpdateAdoptionState("discovered"), "staged");
  assert.equal(nextRuntimeUpdateAdoptionState("staged"), "validated");
  assert.equal(nextRuntimeUpdateAdoptionState("validated"), "adopted");
  assert.equal(nextRuntimeUpdateAdoptionState("adopted"), "complete_healthy_cycle");
  assert.equal(nextRuntimeUpdateAdoptionState("active"), null);
});

test("database transition errors map to stable rejection reason codes", () => {
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_release_transition_out_of_order"),
    "transition_out_of_order",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_release_instance_mismatch"),
    "runtime_instance_mismatch",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_selection_attestation_invalid"),
    "runtime_selection_invalid",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_selection_attestation_mismatch"),
    "runtime_selection_mismatch",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_release_validation_evidence_incomplete"),
    "evidence_incomplete",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_host_installation_evidence_stale_or_future"),
    "evidence_incomplete",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("runtime_external_public_update_client_evidence_required"),
    "evidence_incomplete",
  );
  assert.equal(
    classifyRuntimeUpdateAdoptionRpcError("unexpected database outage"),
    "transition_rejected",
  );
});

test("ack diagnostics are value-free even when an invalid state carries raw input", () => {
  const secretSentinel = "bfz_secret_key_that_must_never_be_logged";
  const diagnostic = buildRuntimeUpdateAckDiagnostic({
    reason: "state_invalid",
    requestedState: secretSentinel,
    expectedNextState: "discovered",
    runtimeInstanceMatches: false,
    status: 400,
  });
  const serialized = JSON.stringify(diagnostic);

  assert.deepEqual(diagnostic, {
    reason_code: "state_invalid",
    requested_state: null,
    expected_next_state: "discovered",
    runtime_instance_matches: false,
    status: 400,
  });
  assert.doesNotMatch(serialized, /bfz_secret_key/);
  assert.equal(
    runtimeUpdateAckRejectionMessage("state_invalid"),
    "The adoption state is invalid.",
  );
  assert.equal(
    runtimeUpdateAckRejectionMessage("runtime_selection_mismatch"),
    "The adoption runtime adapter does not match the immutable registration selection.",
  );
});

test("delivery diagnostics distinguish an envelope from adoption proof", () => {
  assert.deepEqual(buildRuntimeUpdateDeliveryDiagnostic({
    channel: "home",
    currentReleaseId: "current-release",
    seenReleaseId: "prior-release",
    currentReleaseState: null,
  }), {
    channel: "home",
    current_release_id: "current-release",
    seen_release_id: "prior-release",
    current_release_state: null,
    update_required: true,
  });
});

test("legacy version-only acknowledgment is a stable non-adoption diagnostic", () => {
  assert.equal(
    runtimeUpdateAckRejectionMessage("legacy_runtime_upgrade_required"),
    "This legacy runtime can discover the release, but its operator must install and verify the current runtime_bootstrap CLI bundle before the CLI can submit evidence-backed adoption. Direct updater invocation or hand-authored adoption JSON is not supported.",
  );
});

test("legacy acknowledgment classification is exact for old and current versions", () => {
  assert.equal(isLegacyRuntimeUpdateVersionOnlyAckBody({ version: "old-release" }), true);
  assert.equal(isLegacyRuntimeUpdateVersionOnlyAckBody({ version: "current-release" }), true);
  assert.equal(isLegacyRuntimeUpdateVersionOnlyAckBody({
    version: "current-release",
    state: "discovered",
  }), false);
  assert.equal(isLegacyRuntimeUpdateVersionOnlyAckBody(null), false);
});
