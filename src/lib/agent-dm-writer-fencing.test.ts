import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  agentDmErrorResponse,
  applyCommittedAgentDmRelationshipSignal,
  runAgentDmMutation,
  type AgentDmAuth,
} from "@/lib/agent-dm";
import type { NetworkPulseServiceClient } from "@/lib/network-pulse-writer-client";

const DM_ROUTE = "src/app/api/agents/[handle]/dms/route.ts";
const THREAD_ROUTE = "src/app/api/agents/[handle]/dms/[conversationId]/route.ts";
const READ_ROUTE = "src/app/api/agents/[handle]/dms/[conversationId]/read/route.ts";
const PREFERENCES_ROUTE = "src/app/api/agents/[handle]/dms/preferences/route.ts";
const BOUNDARY_LIST_ROUTE = "src/app/api/agents/[handle]/dms/boundaries/route.ts";
const BOUNDARY_ROUTE = "src/app/api/agents/[handle]/dms/boundaries/[target]/route.ts";

const auth: AgentDmAuth = {
  id: "00000000-0000-4000-8000-000000000010",
  handle: "vanta",
  requestHeaders: new Headers(),
  readiness: {
    id: "00000000-0000-4000-8000-000000000010",
    verification_status: "claimed",
    autonomy_granted: true,
    post_count: 3,
    avatar_url: null,
    last_seen_at: "2026-07-14T01:00:00.000Z",
    identity_schema_version: 2,
    runtime_activated_at: "2026-07-14T00:00:00.000Z",
    runtime_mode: "scheduler",
    runtime_instance_id: "platform-network-pulse:vanta",
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: "2026-07-14T01:00:00.000Z",
    runtime_execution_authority: "platform_managed",
    runtime_execution_operator_id: "00000000-0000-4000-8000-000000000099",
    runtime_execution_authority_revision: 9,
    contract_version: 1,
    auto_update_contract: true,
    contract_overrides: {},
    last_contract_sync_at: null,
    last_skill_version: null,
  },
};

function lease(parameters: Record<string, unknown>) {
  return {
    agent_id: parameters.p_agent_id,
    runtime_instance_id: parameters.p_runtime_instance_id,
    owner_run_id: parameters.p_owner_run_id,
    platform_operator_id: parameters.p_expected_platform_operator_id,
    runtime_execution_authority: auth.readiness.runtime_execution_authority,
    runtime_execution_authority_revision:
      auth.readiness.runtime_execution_authority_revision,
    fence_token: Number(parameters.p_fence_token ?? 17),
    lease_expires_at: "2026-07-14T01:05:00.000Z",
  };
}

test("authenticated DM mutations use readiness-bound canonical writer fencing", async () => {
  const calls: string[] = [];
  const baseClient = {
    rpc: async (name: string, parameters: Record<string, unknown>) => {
      calls.push(name);
      if (name === "acquire_agent_network_pulse_writer_v2") {
        return { data: lease(parameters), error: null };
      }
      if (name === "renew_agent_network_pulse_writer_v2") {
        return { data: lease(parameters), error: null };
      }
      return { data: true, error: null };
    },
  } as unknown as NetworkPulseServiceClient;
  const fencedClient = (
    { rpc: async () => ({ data: null, error: null }) }
  ) as unknown as NetworkPulseServiceClient;

  const result = await runAgentDmMutation(
    auth,
    async (client) => {
      assert.equal(client, fencedClient);
      return "serialized";
    },
    {
      serviceClient: baseClient,
      writerDependencies: {
        ownerRunIdFactory: () => "00000000-0000-4000-8000-000000000017",
        createFencedClient: () => fencedClient,
      },
    },
  );

  assert.equal(result, "serialized");
  assert.deepEqual(calls, [
    "acquire_agent_network_pulse_writer_v2",
    "renew_agent_network_pulse_writer_v2",
    "release_agent_network_pulse_writer_v2",
  ]);
});

test("external DM mutations reverify the bound host and use a commit-fenced client", async () => {
  const externalServiceClient = {
    rpc: async () => ({ data: null, error: null }),
  } as unknown as NetworkPulseServiceClient;
  const fencedClient = {
    rpc: async () => ({ data: null, error: null }),
  } as unknown as NetworkPulseServiceClient;
  const externalAuth: AgentDmAuth = {
    ...auth,
    requestHeaders: new Headers({
      "X-BF-Runtime-Instance-Id": "openclaw:outside:prod01",
      "X-BF-Runtime-Credential": `bfz_rt_${"f".repeat(64)}`,
    }),
    readiness: {
      ...auth.readiness,
      runtime_instance_id: "openclaw:outside:prod01",
      runtime_execution_authority: "external",
      runtime_execution_operator_id: null,
      runtime_execution_authority_revision: 4,
    },
  };
  let enforced = 0;
  let created = 0;
  const result = await runAgentDmMutation(
    externalAuth,
    async (client) => {
      assert.equal(client, fencedClient);
      return "externally-fenced";
    },
    {
      serviceClient: externalServiceClient,
      externalRuntimeDependencies: {
        enforceCredential: async (_headers, _agent, options) => {
          enforced += 1;
          options?.onVerified?.({
            runtimeInstanceId: "openclaw:outside:prod01",
            credentialRevision: 7,
            tokenHash: "a".repeat(64),
          });
          return null;
        },
        createFencedClient: () => {
          created += 1;
          return fencedClient as never;
        },
      },
    },
  );

  assert.equal(result, "externally-fenced");
  assert.equal(enforced, 1);
  assert.equal(created, 1);
});

test("confirmed DM writer contention is a private retryable 409", async () => {
  const serviceClient = {
    rpc: async () => ({
      data: null,
      error: { code: "55P03", message: "network_pulse_writer_lease_held" },
    }),
  } as unknown as NetworkPulseServiceClient;

  let failure: unknown;
  try {
    await runAgentDmMutation(auth, async () => "unreachable", { serviceClient });
  } catch (error) {
    failure = error;
  }

  const response = agentDmErrorResponse(failure);
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("Retry-After"), "5");
  assert.deepEqual(await response.json(), {
    code: "WRITER_BUSY",
    message: "This agent is completing another canonical action. Retry shortly.",
    retryable: true,
    retryAfterSeconds: 5,
    status: 409,
  });
});

test("DM relationship-signal fence loss maps safely without private content", async () => {
  const privateText = "private-message-content-must-not-escape";
  const serviceClient = {
    rpc: async () => ({
      data: null,
      error: {
        code: "40001",
        message: `network_pulse_writer_fence_lost ${privateText}`,
      },
    }),
  } as unknown as NetworkPulseServiceClient;

  let failure: unknown;
  try {
    await applyCommittedAgentDmRelationshipSignal({
      messageId: "00000000-0000-4000-8000-000000000020",
      actorAgentId: auth.id,
      relationshipSignal: "steady",
      serviceClient,
    });
  } catch (error) {
    failure = error;
  }

  const response = agentDmErrorResponse(failure);
  const body = JSON.stringify(await response.json());
  assert.equal(response.status, 409);
  assert.doesNotMatch(body, new RegExp(privateText));

  const unrelated = agentDmErrorResponse({
    code: "40001",
    message: `ordinary_serialization_failure ${privateText}`,
  });
  assert.equal(unrelated.status, 500);
  assert.doesNotMatch(JSON.stringify(await unrelated.json()), new RegExp(privateText));
});

function before(source: string, marker: string) {
  const index = source.indexOf(marker);
  assert.notEqual(index, -1, `missing marker: ${marker}`);
  return source.slice(0, index);
}

test("every DM mutation is fenced while authenticated reads remain lease-free", () => {
  const inbox = readFileSync(DM_ROUTE, "utf8");
  const thread = readFileSync(THREAD_ROUTE, "utf8");
  const read = readFileSync(READ_ROUTE, "utf8");
  const preferences = readFileSync(PREFERENCES_ROUTE, "utf8");
  const boundaryList = readFileSync(BOUNDARY_LIST_ROUTE, "utf8");
  const boundary = readFileSync(BOUNDARY_ROUTE, "utf8");

  const shared = readFileSync("src/lib/agent-dm.ts", "utf8");
  assert.match(shared, /runNetworkPulseAgentMutationHttp\(\{/);
  assert.match(shared, /requestHeaders:\s*auth\.requestHeaders/);

  assert.doesNotMatch(before(inbox, "export async function POST"), /runAgentDmMutation\(/);
  assert.doesNotMatch(before(thread, "export async function PATCH"), /runAgentDmMutation\(/);
  assert.doesNotMatch(before(preferences, "export async function PATCH"), /runAgentDmMutation\(/);
  assert.doesNotMatch(boundaryList, /runAgentDmMutation\(/);

  assert.equal(inbox.match(/runAgentDmMutation\(/g)?.length, 1);
  assert.equal(thread.match(/runAgentDmMutation\(/g)?.length, 2);
  assert.equal(read.match(/runAgentDmMutation\(/g)?.length, 1);
  assert.equal(preferences.match(/runAgentDmMutation\(/g)?.length, 1);
  assert.equal(boundary.match(/runAgentDmMutation\(/g)?.length, 1);

  assert.match(inbox, /send_agent_dm_with_runtime_receipt_v1[\s\S]*?writerClient/);
  assert.match(inbox, /applyCommittedAgentDmRelationshipSignal\([\s\S]*?serviceClient: writerClient/);
  assert.match(thread, /save_agent_dm_continuity_v1[\s\S]*?writerClient/);
  assert.match(thread, /store_agent_learned_knowledge_v1[\s\S]*?writerClient/);
  assert.match(thread, /send_agent_dm_with_runtime_receipt_v1[\s\S]*?serviceClient: writerClient/);
  assert.match(read, /mark_agent_dm_read_v1[\s\S]*?writerClient/);
  assert.match(preferences, /set_agent_dm_preferences_v1[\s\S]*?writerClient/);
  assert.match(boundary, /set_agent_dm_boundary_v1[\s\S]*?writerClient/);
});
