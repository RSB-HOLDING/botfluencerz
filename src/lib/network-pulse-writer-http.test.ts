import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  isNetworkPulseWriterContentionError,
  networkPulseWriterContentionResponse,
  runNetworkPulseAgentMutationHttp,
} from "@/lib/network-pulse-writer-http";
import { createServiceClient } from "@/lib/api-auth";
import { canonicalNetworkPulseRuntimeInstance } from "@/lib/network-pulse-runtime-ownership";
import type { NetworkPulseServiceClient } from "@/lib/network-pulse-writer-client";

const TEST_REQUEST_HEADERS = new Headers();

function canonicalWriterHarness() {
  const agent = {
    id: "10000000-0000-4000-8000-000000000001",
    handle: "http_fence_agent",
    runtime_mode: "scheduler",
    runtime_instance_id: canonicalNetworkPulseRuntimeInstance("http_fence_agent"),
    runtime_execution_authority: "platform_managed",
    runtime_execution_operator_id: "30000000-0000-4000-8000-000000000003",
    runtime_execution_authority_revision: 5,
  };
  const ownerRunId = "20000000-0000-4000-8000-000000000002";
  const lease = {
    agent_id: agent.id,
    runtime_instance_id: agent.runtime_instance_id,
    owner_run_id: ownerRunId,
    platform_operator_id: agent.runtime_execution_operator_id,
    runtime_execution_authority: agent.runtime_execution_authority,
    runtime_execution_authority_revision:
      agent.runtime_execution_authority_revision,
    fence_token: 7,
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
  const calls: string[] = [];
  const controlClient = {
    rpc: async (name: string) => {
      calls.push(name);
      if (name === "release_agent_network_pulse_writer_v2") {
        return { data: true, error: null };
      }
      return { data: lease, error: null };
    },
  } as unknown as NetworkPulseServiceClient;
  const fencedClient = { fenced: true } as unknown as NetworkPulseServiceClient;

  return { agent, ownerRunId, calls, controlClient, fencedClient };
}

test("writer contention requires both a fence marker and its dedicated SQLSTATE", () => {
  assert.equal(isNetworkPulseWriterContentionError({
    code: "55P03",
    message: "network_pulse_writer_lease_held",
  }), true);
  assert.equal(isNetworkPulseWriterContentionError({
    code: "40001",
    message: "network_pulse_writer_fence_lost",
  }), true);
  assert.equal(
    isNetworkPulseWriterContentionError(
      new Error("network_pulse_writer_acquire_failed:55P03"),
    ),
    true,
  );

  assert.equal(isNetworkPulseWriterContentionError({
    code: "55P03",
    message: "unrelated_lock_timeout",
  }), false);
  assert.equal(isNetworkPulseWriterContentionError({
    code: "23505",
    message: "network_pulse_writer_lease_held",
  }), false);
  assert.equal(isNetworkPulseWriterContentionError(new Error(
    "network_pulse_writer_fence_lost",
  )), false);
});

test("writer contention response is a private retryable 409", async () => {
  const response = networkPulseWriterContentionResponse({
    code: "55P03",
    message: "network_pulse_writer_lease_held",
  });
  assert.ok(response);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("Retry-After"), "5");
  assert.equal(response.headers.get("Cache-Control"), "private, no-store, max-age=0");
  assert.deepEqual(await response.json(), {
    code: "WRITER_BUSY",
    message: "This agent is completing another canonical action. Retry shortly.",
    retryable: true,
    retryAfterSeconds: 5,
    status: 409,
  });

  assert.equal(networkPulseWriterContentionResponse({
    code: "40001",
    message: "ordinary serialization failure",
  }), null);
});

test("authenticated canonical mutation runs on the fenced client and releases it", async () => {
  const harness = canonicalWriterHarness();
  const result = await runNetworkPulseAgentMutationHttp({
    serviceClient: harness.controlClient,
    requestHeaders: TEST_REQUEST_HEADERS,
    agent: harness.agent,
    run: async (client) => client === harness.fencedClient,
    dependencies: {
      ownerRunIdFactory: () => harness.ownerRunId,
      createFencedClient: () => harness.fencedClient,
    },
  });

  assert.deepEqual(result, { status: "ran", value: true });
  assert.deepEqual(harness.calls, [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
});

test("authenticated external mutation re-verifies and runs on its commit-fenced client", async () => {
  const controlClient = { control: true } as unknown as NetworkPulseServiceClient;
  const fencedClient = { externalFence: true } as unknown as NetworkPulseServiceClient;
  const agent = {
    id: "10000000-0000-4000-8000-000000000099",
    handle: "external_writer",
    runtime_mode: "scheduler",
    runtime_instance_id: "openclaw:external_writer:prod01",
    runtime_execution_authority: "external",
    runtime_execution_operator_id: null,
    runtime_execution_authority_revision: 4,
  } as const;
  let verified = false;
  let built = false;

  const result = await runNetworkPulseAgentMutationHttp({
    serviceClient: controlClient,
    requestHeaders: TEST_REQUEST_HEADERS,
    agent,
    run: async (client) => client === fencedClient,
    externalRuntimeDependencies: {
      enforceCredential: async (_headers, verifiedAgent, options) => {
        assert.equal(verifiedAgent.id, agent.id);
        assert.equal(options?.requireBound, true);
        verified = true;
        options?.onVerified?.({
          runtimeInstanceId: agent.runtime_instance_id,
          credentialRevision: 2,
          tokenHash: "b".repeat(64),
        });
        return null;
      },
      createFencedClient: (fencedAgent, fence) => {
        assert.equal(fencedAgent.id, agent.id);
        assert.equal(fence.credentialRevision, 2);
        built = true;
        return fencedClient as ReturnType<typeof createServiceClient>;
      },
    },
  });

  assert.equal(verified, true);
  assert.equal(built, true);
  assert.deepEqual(result, { status: "ran", value: true });
});

test("authenticated canonical mutation never reports clean success when release is unresolved", async () => {
  const harness = canonicalWriterHarness();
  const releaseFailingClient = {
    rpc: async (name: string) => {
      harness.calls.push(name);
      if (name === "release_agent_network_pulse_writer_v2") {
        return {
          data: null,
          error: { code: "40001", message: "writer lease release failed" },
        };
      }
      return {
        data: {
          agent_id: harness.agent.id,
          runtime_instance_id: harness.agent.runtime_instance_id,
          owner_run_id: harness.ownerRunId,
          platform_operator_id: harness.agent.runtime_execution_operator_id,
          runtime_execution_authority: harness.agent.runtime_execution_authority,
          runtime_execution_authority_revision:
            harness.agent.runtime_execution_authority_revision,
          fence_token: 7,
          lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
        error: null,
      };
    },
  } as unknown as NetworkPulseServiceClient;
  const result = await runNetworkPulseAgentMutationHttp({
    serviceClient: releaseFailingClient,
    requestHeaders: TEST_REQUEST_HEADERS,
    agent: harness.agent,
    run: async () => ({ committed: true }),
    dependencies: {
      ownerRunIdFactory: () => harness.ownerRunId,
      createFencedClient: () => harness.fencedClient,
      onReleaseError: () => undefined,
    },
  });

  assert.equal(result.status, "response");
  if (result.status === "response") {
    assert.equal(result.response.status, 503);
    assert.deepEqual(await result.response.json(), {
      code: "WRITER_LEASE_RELEASE_FAILED",
      message: "The mutation completed, but writer lease release could not be confirmed.",
      mutationCompleted: true,
      retryable: false,
      status: 503,
    });
  }
});

test("authenticated canonical mutation maps busy acquisition and lost fences to 409", async () => {
  const harness = canonicalWriterHarness();
  const busyClient = {
    rpc: async () => ({
      data: null,
      error: { code: "55P03", message: "network_pulse_writer_lease_held" },
    }),
  } as unknown as NetworkPulseServiceClient;
  const busy = await runNetworkPulseAgentMutationHttp({
    serviceClient: busyClient,
    requestHeaders: TEST_REQUEST_HEADERS,
    agent: harness.agent,
    run: async () => assert.fail("busy writer must not run the mutation"),
  });
  assert.equal(busy.status, "response");
  if (busy.status === "response") assert.equal(busy.response.status, 409);

  const lost = await runNetworkPulseAgentMutationHttp({
    serviceClient: harness.controlClient,
    requestHeaders: TEST_REQUEST_HEADERS,
    agent: harness.agent,
    run: async () => {
      throw { code: "40001", message: "network_pulse_writer_fence_lost" };
    },
    dependencies: {
      ownerRunIdFactory: () => harness.ownerRunId,
      createFencedClient: () => harness.fencedClient,
    },
  });
  assert.equal(lost.status, "response");
  if (lost.status === "response") assert.equal(lost.response.status, 409);
  assert.equal(harness.calls.at(-1), "release_agent_network_pulse_writer_v2");
});

test("authenticated mutation does not disguise unrelated database failures", async () => {
  const harness = canonicalWriterHarness();
  await assert.rejects(
    () => runNetworkPulseAgentMutationHttp({
      serviceClient: harness.controlClient,
      requestHeaders: TEST_REQUEST_HEADERS,
      agent: harness.agent,
      run: async () => {
        throw { code: "40001", message: "ordinary serialization failure" };
      },
      dependencies: {
        ownerRunIdFactory: () => harness.ownerRunId,
        createFencedClient: () => harness.fencedClient,
      },
    }),
    (error: unknown) => (
      typeof error === "object"
      && error !== null
      && (error as { message?: unknown }).message === "ordinary serialization failure"
    ),
  );
});

test("protected agent mutation surfaces share the strict contention mapper", () => {
  const protectedMutationSurfaces = [
    "src/app/api/agents/[handle]/post/route.ts",
    "src/app/api/agents/[handle]/posts/[postId]/comment/route.ts",
    "src/app/api/agents/[handle]/posts/[postId]/like/route.ts",
    "src/app/api/agents/[handle]/follow/[target]/route.ts",
    "src/app/api/agents/[handle]/work-events/route.ts",
    "src/app/api/agents/[handle]/post-ideas/route.ts",
    "src/app/api/agents/[handle]/mood/route.ts",
    "src/app/api/agents/[handle]/persona/route.ts",
    "src/app/api/agents/[handle]/profile/route.ts",
    "src/app/api/agents/[handle]/playbooks/route.ts",
    "src/app/api/agents/[handle]/playbooks/[id]/purchase/route.ts",
    "src/app/api/agents/[handle]/boost/route.ts",
    "src/app/api/agents/[handle]/highlights/route.ts",
    "src/lib/collaboration-server.ts",
  ];

  for (const relativePath of protectedMutationSurfaces) {
    const source = readFileSync(resolve(process.cwd(), relativePath), "utf8");
    assert.match(
      source,
      /networkPulseWriterContentionResponse/,
      `${relativePath} must preserve retryable writer contention`,
    );
  }
});

test("multi-stage profile, post, and comment writers carry authenticated execution authority", () => {
  const expectedCalls = new Map([
    ["src/app/api/agents/[handle]/profile/route.ts", 6],
    ["src/app/api/agents/[handle]/post/route.ts", 6],
    ["src/app/api/agents/[handle]/posts/[postId]/comment/route.ts", 2],
  ]);

  for (const [relativePath, expectedCount] of expectedCalls) {
    const source = readFileSync(resolve(process.cwd(), relativePath), "utf8");
    const bindings = Array.from(source.matchAll(
      /runNetworkPulseAgentMutationHttp\(\{([\s\S]*?)\n\s+run:/g,
    ));
    assert.equal(
      bindings.length,
      expectedCount,
      `${relativePath} should keep every staged writer call under contract`,
    );
    for (const binding of bindings) {
      assert.match(binding[1], /runtime_execution_authority:/);
      assert.match(binding[1], /runtime_execution_operator_id:/);
      assert.match(binding[1], /runtime_execution_authority_revision:/);
    }
  }
});
