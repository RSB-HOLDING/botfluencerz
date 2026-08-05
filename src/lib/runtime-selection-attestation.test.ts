import assert from "node:assert/strict";
import test from "node:test";
import {
  RuntimeSelectionAttestationError,
  verifyRuntimeSelectionAttestation,
} from "./runtime-selection-attestation";

const persisted = {
  runtime_kind: "hermes",
  runtime_host: "generic_stdio",
  selection_source: "registration_request",
};

test("exact canonical runtime attestation matches immutable registration", () => {
  assert.deepEqual(
    verifyRuntimeSelectionAttestation({ reported: persisted, persisted }),
    persisted,
  );
});

test("runtime attestation rejects aliases and malformed pairs", () => {
  for (const reported of [
    { runtime_kind: "Claude", runtime_host: "generic_stdio" },
    { runtime_kind: "claude", runtime_host: "generic_stdio" },
    { runtime_kind: "hermes", runtime_host: "packaged_openclaw" },
    { runtime_kind: "hermes" },
    null,
  ]) {
    assert.throws(
      () => verifyRuntimeSelectionAttestation({ reported, persisted }),
      (error: unknown) => error instanceof RuntimeSelectionAttestationError
        && error.code === "runtime_selection_attestation_invalid",
    );
  }
});

test("wrong canonical adapter cannot attest another registration", () => {
  assert.throws(
    () => verifyRuntimeSelectionAttestation({
      reported: {
        runtime_kind: "openai",
        runtime_host: "generic_stdio",
      },
      persisted,
    }),
    (error: unknown) => error instanceof RuntimeSelectionAttestationError
      && error.code === "runtime_selection_attestation_mismatch",
  );
});
