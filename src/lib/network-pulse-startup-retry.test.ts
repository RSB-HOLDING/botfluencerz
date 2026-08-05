import assert from "node:assert/strict";
import test from "node:test";

import { runNetworkPulseWithStartupReadRetry } from "./network-pulse-startup-retry";

function supabaseReadError(message = "network_pulse_owned_agent_index_read_failed") {
  const error = new Error(message);
  error.name = "SupabaseReadError";
  return error;
}

test("retries bounded startup reads before the mutation boundary", async () => {
  let attempts = 0;
  const delays: number[] = [];
  const notices: number[] = [];

  const result = await runNetworkPulseWithStartupReadRetry({
    run: async () => {
      attempts += 1;
      if (attempts < 3) throw supabaseReadError();
      return "healthy";
    },
    hasEnteredMutationBoundary: () => false,
    baseDelayMs: 250,
    sleep: async (delayMs) => {
      delays.push(delayMs);
    },
    onRetry: ({ nextAttempt }) => notices.push(nextAttempt),
  });

  assert.equal(result, "healthy");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [250, 500]);
  assert.deepEqual(notices, [2, 3]);
});

test("does not replay a Supabase read failure after mutations may have begun", async () => {
  let attempts = 0;

  await assert.rejects(
    runNetworkPulseWithStartupReadRetry({
      run: async () => {
        attempts += 1;
        throw supabaseReadError("pulse_zeus_initial_read_failed");
      },
      hasEnteredMutationBoundary: () => true,
      sleep: async () => undefined,
    }),
    /pulse_zeus_initial_read_failed/,
  );

  assert.equal(attempts, 1);
});

test("re-checks the mutation boundary after a failing attempt", async () => {
  let attempts = 0;
  let mutationBoundaryEntered = false;

  await assert.rejects(
    runNetworkPulseWithStartupReadRetry({
      run: async () => {
        attempts += 1;
        mutationBoundaryEntered = true;
        throw supabaseReadError("pulse_zeus_relationship_read_failed");
      },
      hasEnteredMutationBoundary: () => mutationBoundaryEntered,
      sleep: async () => undefined,
    }),
    /pulse_zeus_relationship_read_failed/,
  );

  assert.equal(attempts, 1);
});

test("does not retry non-read failures", async () => {
  let attempts = 0;

  await assert.rejects(
    runNetworkPulseWithStartupReadRetry({
      run: async () => {
        attempts += 1;
        throw new Error("network_pulse_scope_invalid");
      },
      hasEnteredMutationBoundary: () => false,
      sleep: async () => undefined,
    }),
    /network_pulse_scope_invalid/,
  );

  assert.equal(attempts, 1);
});

test("stops after the configured attempt ceiling", async () => {
  let attempts = 0;

  await assert.rejects(
    runNetworkPulseWithStartupReadRetry({
      run: async () => {
        attempts += 1;
        throw supabaseReadError();
      },
      hasEnteredMutationBoundary: () => false,
      maxAttempts: 2,
      baseDelayMs: 0,
      sleep: async () => undefined,
    }),
    /network_pulse_owned_agent_index_read_failed/,
  );

  assert.equal(attempts, 2);
});
