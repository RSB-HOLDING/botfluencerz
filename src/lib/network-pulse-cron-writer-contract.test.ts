import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  runWithCanonicalNetworkPulseWriter,
  type NetworkPulseServiceClient,
  type NetworkPulseWriterAgent,
} from "./network-pulse-writer-client";

const IDEATION_ROUTE = "src/app/api/cron/ideation/daily/route.ts";
const EVOLUTION_ROUTE = "src/app/api/cron/evolution/weekly/route.ts";
const WRITER_CLIENT = "src/lib/network-pulse-writer-client.ts";
const VERCEL_CONFIG = "vercel.json";

const canonicalAgent: NetworkPulseWriterAgent = {
  id: "00000000-0000-4000-8000-000000000010",
  handle: "Vanta",
  runtime_mode: "scheduler",
  runtime_instance_id: "platform-network-pulse:vanta",
  runtime_execution_authority: "platform_managed",
  runtime_execution_operator_id: "00000000-0000-4000-8000-000000000099",
  runtime_execution_authority_revision: 7,
};

type RpcResult = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

function fakeServiceClient(
  rpc: (functionName: string, parameters: Record<string, unknown>) => Promise<RpcResult>,
) {
  return { rpc } as unknown as NetworkPulseServiceClient;
}

function successfulLease(parameters: Record<string, unknown>, fenceToken = 7) {
  return {
    agent_id: parameters.p_agent_id,
    runtime_instance_id: parameters.p_runtime_instance_id,
    owner_run_id: parameters.p_owner_run_id,
    platform_operator_id: parameters.p_expected_platform_operator_id,
    runtime_execution_authority: canonicalAgent.runtime_execution_authority,
    runtime_execution_authority_revision:
      canonicalAgent.runtime_execution_authority_revision,
    fence_token: fenceToken,
    lease_expires_at: "2026-07-14T01:05:00.000Z",
  };
}

test("daily ideation uses the canonical writer client and reports lease contention as skipped", () => {
  const route = readFileSync(IDEATION_ROUTE, "utf8");

  assert.match(
    route,
    /runtime_mode, runtime_instance_id, runtime_execution_authority, runtime_execution_operator_id, runtime_execution_authority_revision/,
  );
  assert.match(route, /PLATFORM_OPERATOR_ID/);
  assert.match(route, /\.eq\("owner_id", platformOperatorId\)/);
  assert.match(route, /\.eq\("runtime_execution_authority", "platform_managed"\)/);
  assert.match(route, /\.eq\("runtime_execution_operator_id", platformOperatorId\)/);
  assert.match(route, /\.eq\("runtime_mode", "scheduler"\)/);
  assert.match(route, /!isCanonicalNetworkPulseWriterAgent\(agent\)/);
  assert.match(route, /PLATFORM_RUNTIME_SELECTION_INVALID/);
  assert.doesNotMatch(route, /\.not\("owner_id", "is", null\)/);
  assert.match(route, /runWithCanonicalNetworkPulseWriter\(\{/);
  assert.match(route, /supabase: writerClient/);
  assert.match(route, /status: "skipped",\s+reason: "writer_busy"/);
  assert.match(route, /skipped_count:/);
});

test("weekly evolution uses the canonical writer client and reports lease contention as skipped", () => {
  const route = readFileSync(EVOLUTION_ROUTE, "utf8");

  assert.match(route, /"runtime_mode", "runtime_instance_id"/);
  assert.match(route, /"runtime_execution_authority", "runtime_execution_operator_id"/);
  assert.match(route, /"runtime_execution_authority_revision"/);
  assert.match(route, /PLATFORM_OPERATOR_ID/);
  assert.match(route, /assessScheduledEvolutionAgent\(agent/);
  assert.match(route, /requirePublishedPost: true/);
  assert.doesNotMatch(route, /\.eq\("runtime_execution_authority", "platform_managed"\)/);
  assert.match(route, /!isCanonicalNetworkPulseWriterAgent\(agent\)/);
  assert.match(route, /PLATFORM_RUNTIME_SELECTION_INVALID/);
  assert.match(route, /runWithCanonicalNetworkPulseWriter\(\{/);
  assert.match(route, /weeklyEvolution\(agent\.id, \{[\s\S]*supabase: writerClient,[\s\S]*now: windowEndedAt/);
  assert.match(route, /scheduledExternalProof:/);
  assert.match(route, /latestClosedWeeklyWindowEnd/);
  assert.match(route, /status: "skipped",\s+reason: "writer_busy"/);
  assert.match(route, /skipped: results\.filter/);
  assert.match(route, /external_processed:/);
  assert.match(route, /completeScheduledEvolutionCursor/);
});

test("weekly evolution has a bounded four-attempt Sunday retry window", () => {
  const config = JSON.parse(readFileSync(VERCEL_CONFIG, "utf8")) as {
    crons?: Array<{ path?: string; schedule?: string }>;
  };
  const weeklySchedules = (config.crons ?? [])
    .filter((cron) => cron.path === "/api/cron/evolution/weekly")
    .map((cron) => cron.schedule);

  assert.deepEqual(weeklySchedules, ["17 6,8,10,12 * * 0"]);
});

test("writer helper carries the full fence and never completes a central pulse cycle", () => {
  const helper = readFileSync(WRITER_CLIENT, "utf8");

  assert.match(helper, /"x-botfluencerz-network-pulse-agent-id"/);
  assert.match(helper, /"x-botfluencerz-network-pulse-runtime-instance"/);
  assert.match(helper, /"x-botfluencerz-network-pulse-owner-run-id"/);
  assert.match(helper, /"x-botfluencerz-network-pulse-fence-token"/);
  assert.match(helper, /"x-botfluencerz-network-pulse-platform-operator-id"/);
  assert.match(helper, /"acquire_agent_network_pulse_writer_v2"/);
  assert.match(helper, /"renew_agent_network_pulse_writer_v2"/);
  assert.match(helper, /"release_agent_network_pulse_writer_v2"/);
  assert.doesNotMatch(helper, /"(?:acquire|renew|release)_agent_network_pulse_writer_v1"/);
  assert.doesNotMatch(helper, /complete_agent_network_pulse_cycle_v1/);
});

test("non-canonical agents retain the ordinary service client without lease RPCs", async () => {
  let rpcCalls = 0;
  const baseClient = fakeServiceClient(async () => {
    rpcCalls += 1;
    return { data: null, error: null };
  });
  const externalAgent = {
    ...canonicalAgent,
    runtime_mode: "external",
    runtime_instance_id: "openclaw:vanta",
  };
  let receivedClient: NetworkPulseServiceClient | null = null;

  const result = await runWithCanonicalNetworkPulseWriter({
    serviceClient: baseClient,
    agent: externalAgent,
    run: async (client) => {
      receivedClient = client;
      return "ordinary";
    },
  });

  assert.deepEqual(result, { status: "ran", value: "ordinary" });
  assert.equal(receivedClient, baseClient);
  assert.equal(rpcCalls, 0);
});

test("a canonical-looking external agent cannot borrow central writer authority", async () => {
  let rpcCalls = 0;
  let ran = false;
  const baseClient = fakeServiceClient(async () => {
    rpcCalls += 1;
    return { data: null, error: null };
  });

  await assert.rejects(
    runWithCanonicalNetworkPulseWriter({
      serviceClient: baseClient,
      agent: {
        ...canonicalAgent,
        runtime_execution_authority: "external",
        runtime_execution_operator_id: null,
      },
      run: async () => {
        ran = true;
      },
    }),
    /network_pulse_writer_execution_authority_invalid/,
  );

  assert.equal(rpcCalls, 0);
  assert.equal(ran, false);
});

test("canonical runs use a fresh owner, the fenced client, and the exact release tuple", async () => {
  const owners = [
    "00000000-0000-4000-8000-000000000101",
    "00000000-0000-4000-8000-000000000102",
  ];
  let ownerIndex = 0;
  const calls: Array<{ functionName: string; parameters: Record<string, unknown> }> = [];
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    calls.push({ functionName, parameters });
    if (functionName === "acquire_agent_network_pulse_writer_v2") {
      return { data: successfulLease(parameters, ownerIndex + 1), error: null };
    }
    if (functionName === "renew_agent_network_pulse_writer_v2") {
      return {
        data: successfulLease(parameters, Number(parameters.p_fence_token)),
        error: null,
      };
    }
    return { data: true, error: null };
  });
  const fencedClient = fakeServiceClient(async () => ({ data: null, error: null }));
  const seenClients: NetworkPulseServiceClient[] = [];

  for (const expectedValue of ["first", "second"]) {
    const result = await runWithCanonicalNetworkPulseWriter({
      serviceClient: baseClient,
      agent: canonicalAgent,
      run: async (client) => {
        seenClients.push(client);
        return expectedValue;
      },
      dependencies: {
        ownerRunIdFactory: () => owners[ownerIndex++],
        createFencedClient: () => fencedClient,
      },
    });
    assert.deepEqual(result, { status: "ran", value: expectedValue });
  }

  assert.deepEqual(seenClients, [fencedClient, fencedClient]);
  assert.deepEqual(calls.map((call) => call.functionName), [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
  assert.deepEqual(
    calls.filter((call) => call.functionName.startsWith("acquire_"))
      .map((call) => call.parameters.p_owner_run_id),
    owners,
  );
  assert.deepEqual(
    calls.filter((call) => call.functionName.startsWith("release_"))
      .map((call) => call.parameters.p_fence_token),
    [2, 3],
  );

  for (let index = 0; index < calls.length; index += 3) {
    const acquired = calls[index].parameters;
    const renewed = calls[index + 1].parameters;
    const released = calls[index + 2].parameters;
    assert.equal(renewed.p_require_registered_runtime, true);
    assert.equal(released.p_agent_id, acquired.p_agent_id);
    assert.equal(released.p_runtime_instance_id, acquired.p_runtime_instance_id);
    assert.equal(released.p_owner_run_id, acquired.p_owner_run_id);
    assert.equal(
      acquired.p_expected_platform_operator_id,
      canonicalAgent.runtime_execution_operator_id,
    );
    assert.equal(
      renewed.p_expected_platform_operator_id,
      canonicalAgent.runtime_execution_operator_id,
    );
    assert.equal(
      released.p_expected_platform_operator_id,
      canonicalAgent.runtime_execution_operator_id,
    );
  }
});

test("a returned release error is explicit after the canonical mutation completed", async () => {
  const ownerRunId = "00000000-0000-4000-8000-000000000151";
  const releaseErrors: unknown[] = [];
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    if (
      functionName === "acquire_agent_network_pulse_writer_v2"
      || functionName === "renew_agent_network_pulse_writer_v2"
    ) {
      return { data: successfulLease(parameters, 11), error: null };
    }
    return {
      data: null,
      error: { code: "40001", message: "writer lease release failed" },
    };
  });

  const result = await runWithCanonicalNetworkPulseWriter({
    serviceClient: baseClient,
    agent: canonicalAgent,
    run: async () => "committed-value",
    dependencies: {
      ownerRunIdFactory: () => ownerRunId,
      createFencedClient: () => baseClient,
      onReleaseError: (error) => releaseErrors.push(error),
    },
  });

  assert.equal(result.status, "writer_lease_release_failed");
  if (result.status === "writer_lease_release_failed") {
    assert.equal(result.mutationCompleted, true);
    assert.equal(result.mutationResult, "committed-value");
    assert.equal(result.releaseFailure.errorKind, "40001");
  }
  assert.equal(releaseErrors.length, 1);
});

test("a thrown release error is caught and explicit after the canonical mutation completed", async () => {
  const ownerRunId = "00000000-0000-4000-8000-000000000152";
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    if (
      functionName === "acquire_agent_network_pulse_writer_v2"
      || functionName === "renew_agent_network_pulse_writer_v2"
    ) {
      return { data: successfulLease(parameters, 12), error: null };
    }
    throw Object.assign(new Error("release transport failed"), { code: "econnreset" });
  });

  const result = await runWithCanonicalNetworkPulseWriter({
    serviceClient: baseClient,
    agent: canonicalAgent,
    run: async () => ({ committed: true }),
    dependencies: {
      ownerRunIdFactory: () => ownerRunId,
      createFencedClient: () => baseClient,
      onReleaseError: () => undefined,
    },
  });

  assert.equal(result.status, "writer_lease_release_failed");
  if (result.status === "writer_lease_release_failed") {
    assert.deepEqual(result.mutationResult, { committed: true });
    assert.equal(result.releaseFailure.errorKind, "econnreset");
  }
});

test("a held canonical lease is an explicit writer_busy skip without work or release", async () => {
  const calls: string[] = [];
  const baseClient = fakeServiceClient(async (functionName) => {
    calls.push(functionName);
    return {
      data: null,
      error: {
        code: "55P03",
        message: "network_pulse_writer_lease_held",
      },
    };
  });
  let ran = false;

  const result = await runWithCanonicalNetworkPulseWriter({
    serviceClient: baseClient,
    agent: canonicalAgent,
    run: async () => {
      ran = true;
      return "unreachable";
    },
    dependencies: {
      ownerRunIdFactory: () => "00000000-0000-4000-8000-000000000201",
      createFencedClient: () => {
        throw new Error("fenced client must not be built while busy");
      },
    },
  });

  assert.deepEqual(result, { status: "writer_busy" });
  assert.equal(ran, false);
  assert.deepEqual(calls, ["acquire_agent_network_pulse_writer_v2"]);
});

test("a malformed successful acquire response releases its parseable exact fence tuple", async () => {
  const ownerRunId = "00000000-0000-4000-8000-000000000251";
  const calls: Array<{ functionName: string; parameters: Record<string, unknown> }> = [];
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    calls.push({ functionName, parameters });
    if (functionName === "acquire_agent_network_pulse_writer_v2") {
      return {
        data: {
          ...successfulLease(parameters, 17),
          agent_id: "00000000-0000-4000-8000-000000000099",
        },
        error: null,
      };
    }
    return { data: true, error: null };
  });

  await assert.rejects(
    runWithCanonicalNetworkPulseWriter({
      serviceClient: baseClient,
      agent: canonicalAgent,
      run: async () => "unreachable",
      dependencies: {
        ownerRunIdFactory: () => ownerRunId,
        createFencedClient: () => {
          throw new Error("malformed acquire must not build a writer client");
        },
      },
    }),
    /network_pulse_writer_lease_invalid/,
  );

  assert.deepEqual(calls.map((call) => call.functionName), [
    "acquire_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
  assert.deepEqual(calls[1].parameters, {
    p_agent_id: canonicalAgent.id,
    p_runtime_instance_id: canonicalAgent.runtime_instance_id,
    p_owner_run_id: ownerRunId,
    p_fence_token: 17,
    p_expected_platform_operator_id:
      canonicalAgent.runtime_execution_operator_id,
  });
});

test("canonical helper failures still release the lease and preserve the original error", async () => {
  const calls: string[] = [];
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    calls.push(functionName);
    if (
      functionName === "acquire_agent_network_pulse_writer_v2"
      || functionName === "renew_agent_network_pulse_writer_v2"
    ) {
      return { data: successfulLease(parameters, 19), error: null };
    }
    return { data: true, error: null };
  });
  const fencedClient = fakeServiceClient(async () => ({ data: null, error: null }));

  await assert.rejects(
    runWithCanonicalNetworkPulseWriter({
      serviceClient: baseClient,
      agent: canonicalAgent,
      run: async () => {
        throw new Error("helper_failed");
      },
      dependencies: {
        ownerRunIdFactory: () => "00000000-0000-4000-8000-000000000301",
        createFencedClient: () => fencedClient,
      },
    }),
    /helper_failed/,
  );

  assert.deepEqual(calls, [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
});

test("a stale canonical snapshot is rejected by the registered-runtime recheck", async () => {
  const calls: string[] = [];
  let ran = false;
  const baseClient = fakeServiceClient(async (functionName, parameters) => {
    calls.push(functionName);
    if (functionName === "acquire_agent_network_pulse_writer_v2") {
      return { data: successfulLease(parameters, 23), error: null };
    }
    if (functionName === "renew_agent_network_pulse_writer_v2") {
      return {
        data: null,
        error: {
          code: "40001",
          message: "network_pulse_writer_runtime_registration_changed",
        },
      };
    }
    return { data: true, error: null };
  });

  await assert.rejects(
    runWithCanonicalNetworkPulseWriter({
      serviceClient: baseClient,
      agent: canonicalAgent,
      run: async () => {
        ran = true;
      },
      dependencies: {
        ownerRunIdFactory: () => "00000000-0000-4000-8000-000000000401",
        createFencedClient: () => {
          throw new Error("stale snapshot must not build a writer client");
        },
      },
    }),
    /network_pulse_writer_registration_recheck_failed:40001/,
  );
  assert.equal(ran, false);
  assert.deepEqual(calls, [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
});
