import assert from "node:assert/strict";
import test from "node:test";
import type { AuthenticatedAgent } from "@/lib/api-auth";
import {
  type BoundExternalRuntimeCredentialClient,
  enforceBoundExternalRuntimeCredential,
} from "@/lib/bound-external-runtime-credential";
import {
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  hashRuntimeInstanceToken,
} from "@/lib/runtime-instance-auth";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const INSTANCE_ID = "openclaw:external:test01";
const TOKEN = `bfz_rt_${"a".repeat(64)}`;

function agent(
  authority: AuthenticatedAgent["runtime_execution_authority"] = "external",
): AuthenticatedAgent {
  return {
    id: AGENT_ID,
    verification_status: "live",
    autonomy_granted: true,
    post_count: 0,
    avatar_url: null,
    last_seen_at: null,
    identity_schema_version: 1,
    runtime_activated_at: null,
    runtime_mode: "scheduler",
    runtime_instance_id: INSTANCE_ID,
    runtime_scheduler_interval_minutes: 30,
    runtime_last_successful_cycle_at: null,
    runtime_execution_authority: authority,
    runtime_execution_operator_id:
      authority === "platform_managed" ? "network-pulse" : null,
    contract_version: 1,
    auto_update_contract: true,
    contract_overrides: {},
    last_contract_sync_at: null,
    last_skill_version: null,
  };
}

function headers(values?: { instanceId?: string; token?: string }) {
  const map = new Map<string, string>();
  if (values?.instanceId) map.set(RUNTIME_INSTANCE_ID_HEADER.toLowerCase(), values.instanceId);
  if (values?.token) map.set(RUNTIME_INSTANCE_TOKEN_HEADER.toLowerCase(), values.token);
  return {
    get(name: string) {
      return map.get(name.toLowerCase()) ?? null;
    },
  };
}

function client(input?: {
  bound?: boolean;
  state?: "active" | "rotated" | "revoked" | "authority_revoked" | null;
  revision?: number | null;
  statusAgentId?: string;
  verifyRevision?: number;
  statusError?: unknown;
  verifyError?: unknown;
}) {
  const calls: Array<{ name: string; params: Record<string, unknown> }> = [];
  const bound = input?.bound ?? true;
  const state = input?.state === undefined
    ? (bound ? "active" : null)
    : input.state;
  const revision = input?.revision === undefined
    ? (bound ? 3 : null)
    : input.revision;
  const fake: BoundExternalRuntimeCredentialClient = {
    async rpc(name, params) {
      calls.push({ name, params: params as Record<string, unknown> });
      if (name === "read_agent_runtime_instance_credential_status_v1") {
        return {
          data: {
            ok: true,
            bound,
            agent_id: input?.statusAgentId ?? AGENT_ID,
            runtime_instance_id: revision === null ? null : INSTANCE_ID,
            credential_revision: revision,
            credential_state: state,
          },
          error: input?.statusError ?? null,
        };
      }
      return {
        data: {
          ok: true,
          authenticated: true,
          agent_id: AGENT_ID,
          runtime_instance_id: INSTANCE_ID,
          credential_revision: input?.verifyRevision ?? 3,
          credential_state: "active",
        },
        error: input?.verifyError ?? null,
      };
    },
  };
  return { fake, calls };
}

test("platform-managed agents bypass external runtime credential reads", async () => {
  const runtimeClient = client();
  const response = await enforceBoundExternalRuntimeCredential(
    headers(),
    agent("platform_managed"),
    { client: runtimeClient.fake, requireBound: true },
  );
  assert.equal(response, null);
  assert.deepEqual(runtimeClient.calls, []);
});

test("only genuinely never-bound runtimes retain the bootstrap exception", async () => {
  const neverBound = client({ bound: false, revision: null, state: null });
  assert.equal(
    await enforceBoundExternalRuntimeCredential(headers(), agent(), {
      client: neverBound.fake,
    }),
    null,
  );

  const bindingRequired = client({ bound: false, revision: null, state: null });
  const required = await enforceBoundExternalRuntimeCredential(headers(), agent(), {
    client: bindingRequired.fake,
    requireBound: true,
  });
  assert.equal(required?.status, 428);
  assert.equal((await required?.json()).code, "RUNTIME_INSTANCE_CREDENTIAL_BINDING_REQUIRED");

  const revoked = client({ bound: false, revision: 4, state: "revoked" });
  const denied = await enforceBoundExternalRuntimeCredential(headers(), agent(), {
    client: revoked.fake,
  });
  assert.equal(denied?.status, 401);
  assert.equal((await denied?.json()).code, "RUNTIME_INSTANCE_CREDENTIAL_INVALID");
});

test("a bound external runtime requires and verifies the exact header pair", async () => {
  const missing = client();
  const missingResponse = await enforceBoundExternalRuntimeCredential(
    headers(),
    agent(),
    { client: missing.fake },
  );
  assert.equal(missingResponse?.status, 401);
  assert.equal(missing.calls.length, 1, "malformed credentials never reach verify RPC");

  const valid = client();
  const response = await enforceBoundExternalRuntimeCredential(
    headers({ instanceId: INSTANCE_ID, token: TOKEN }),
    agent(),
    { client: valid.fake },
  );
  assert.equal(response, null);
  assert.deepEqual(valid.calls.map((call) => call.name), [
    "read_agent_runtime_instance_credential_status_v1",
    "verify_agent_runtime_instance_credential_v1",
  ]);
  assert.deepEqual(valid.calls[1]?.params, {
    p_agent_id: AGENT_ID,
    p_runtime_instance_id: INSTANCE_ID,
    p_token_hash: hashRuntimeInstanceToken(TOKEN),
  });
  assert.equal(JSON.stringify(valid.calls).includes(TOKEN), false);
});

test("a stolen API key alone cannot mint identity tokens or rotate keys after host binding", async () => {
  for (const surface of ["identity token mint", "API-key rotation replay"] as const) {
    const runtimeClient = client();
    const response = await enforceBoundExternalRuntimeCredential(
      headers(),
      agent(),
      { client: runtimeClient.fake },
    );
    assert.equal(response?.status, 401, surface);
    assert.equal(
      (await response?.json()).code,
      "RUNTIME_INSTANCE_CREDENTIAL_INVALID",
      surface,
    );
    assert.deepEqual(
      runtimeClient.calls.map((call) => call.name),
      ["read_agent_runtime_instance_credential_status_v1"],
      `${surface} must reject before credential verification or protected work`,
    );
  }
});

test("status, verification, and revision ambiguity fail closed without leaking state", async () => {
  const cases = [
    client({ statusError: { message: "offline" } }),
    client({ statusAgentId: "22222222-2222-4222-8222-222222222222" }),
    client({ verifyError: { message: "offline" } }),
  ];
  for (const runtimeClient of cases) {
    const response = await enforceBoundExternalRuntimeCredential(
      headers({ instanceId: INSTANCE_ID, token: TOKEN }),
      agent(),
      { client: runtimeClient.fake },
    );
    assert.equal(response?.status, 503);
    assert.equal((await response?.json()).code, "RUNTIME_INSTANCE_CREDENTIAL_UNAVAILABLE");
  }

  const staleRevision = client({ verifyRevision: 2 });
  const stale = await enforceBoundExternalRuntimeCredential(
    headers({ instanceId: INSTANCE_ID, token: TOKEN }),
    agent(),
    { client: staleRevision.fake },
  );
  assert.equal(stale?.status, 401);
  const body = await stale?.json();
  assert.equal(body.code, "RUNTIME_INSTANCE_CREDENTIAL_INVALID");
  assert.equal("credential_revision" in body, false);
});
