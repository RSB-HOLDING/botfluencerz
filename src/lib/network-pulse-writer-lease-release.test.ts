import assert from "node:assert/strict";
import test from "node:test";
import {
  NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
  settleNetworkPulseWriterLeaseRelease,
} from "./network-pulse-writer-lease-release";

test("writer lease release reports a returned RPC error conclusively", async () => {
  const outcome = await settleNetworkPulseWriterLeaseRelease(async () => ({
    data: null,
    error: { code: "40001", message: "lease release failed" },
  }));

  assert.deepEqual(outcome, {
    released: false,
    failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
    errorKind: "40001",
  });
});

test("writer lease release catches a thrown transport error conclusively", async () => {
  const outcome = await settleNetworkPulseWriterLeaseRelease(async () => {
    const error = new Error("transport broke");
    error.name = "SupabaseReadError";
    throw error;
  });

  assert.deepEqual(outcome, {
    released: false,
    failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
    errorKind: "supabasereaderror",
  });
});

test("writer lease release distinguishes a confirmed success", async () => {
  assert.deepEqual(
    await settleNetworkPulseWriterLeaseRelease(async () => ({ data: true, error: null })),
    { released: true, failureStage: null, errorKind: null },
  );
});

test("writer lease release accepts an already-closed exact tuple", async () => {
  // complete_agent_network_pulse_cycle_v1 closes the exact lease atomically.
  // A later release then returns data:false/error:null, which conclusively
  // means this exact tuple is no longer active rather than a release error.
  assert.deepEqual(
    await settleNetworkPulseWriterLeaseRelease(async () => ({ data: false, error: null })),
    { released: true, failureStage: null, errorKind: null },
  );
});

test("writer lease release rejects missing and ambiguous RPC result shapes", async () => {
  for (const response of [
    {},
    { data: null, error: null },
    { data: "true", error: null },
    { data: true },
    { error: null },
  ]) {
    assert.deepEqual(
      await settleNetworkPulseWriterLeaseRelease(async () => response),
      {
        released: false,
        failureStage: NETWORK_PULSE_WRITER_LEASE_RELEASE_FAILURE,
        errorKind: "invalid_response",
      },
    );
  }
});
