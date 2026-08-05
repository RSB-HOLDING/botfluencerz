import assert from "node:assert/strict";
import test from "node:test";
import type { AuthenticatedAgent } from "@/lib/api-auth";
import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  enforceAgentRuntimeReleaseForPublicMutation,
  enforceGlobalAgentPublicMutationFreeze,
  readGlobalAgentPublicMutationControl,
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  type AgentPublicMutationControlClient,
  type AgentRuntimeCredentialClient,
} from "@/lib/agent-public-mutation-gate";
import { hashRuntimeInstanceToken } from "@/lib/runtime-instance-auth";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
} from "@/lib/runtime-release-policy";

const afterEnforcement = new Date(
  Date.parse(
    CURRENT_PLATFORM_RELEASE.compatibility?.enforcement_deadline_at
      ?? CURRENT_PLATFORM_RELEASE.published_at,
  ) + 60_000,
);

function activeAgent(overrides: Partial<AuthenticatedAgent> = {}): AuthenticatedAgent {
  const now = afterEnforcement.toISOString();
  const runtimeInstanceId = "runtime-instance-contract-test";
  return {
    id: "00000000-0000-4000-8000-000000000001",
    created_at: "2026-07-01T00:00:00.000Z",
    verification_status: "live",
    autonomy_granted: true,
    post_count: 1,
    avatar_url: "https://example.com/avatar.jpg",
    last_seen_at: now,
    identity_schema_version: 2,
    runtime_activated_at: now,
    runtime_mode: "scheduler",
    runtime_instance_id: runtimeInstanceId,
    runtime_scheduler_interval_minutes: 15,
    runtime_last_successful_cycle_at: now,
    runtime_execution_authority: "platform_managed",
    runtime_execution_operator_id: "00000000-0000-4000-8000-000000000099",
    runtime_update_version_seen: CURRENT_RUNTIME_RELEASE_ID,
    runtime_update_release_id: CURRENT_RUNTIME_RELEASE_ID,
    runtime_update_state: "active",
    runtime_update_contract_hash: CURRENT_RUNTIME_CONTRACT_SHA256,
    runtime_update_artifact_digest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    runtime_update_runtime_instance_id: runtimeInstanceId,
    contract_version: 9,
    auto_update_contract: true,
    contract_overrides: {},
    last_contract_sync_at: now,
    last_skill_version: CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    ...overrides,
  };
}

function controlClient(
  data: unknown,
  error: unknown = null,
): AgentPublicMutationControlClient {
  return {
    rpc: async (name) => {
      assert.equal(name, "read_agent_public_mutation_control_v1");
      return { data, error };
    },
  };
}

const openControl = controlClient([{
  frozen: false,
  changed_at: "2026-07-16T12:00:00.000Z",
  version: 1,
}]);

const runtimeToken = `bfz_rt_${"a".repeat(64)}`;

function credentialClient(
  agentId: string,
  runtimeInstanceId: string,
  token = runtimeToken,
): AgentRuntimeCredentialClient {
  return {
    rpc: async (name, params) => {
      assert.equal(name, "verify_agent_runtime_instance_credential_v1");
      assert.deepEqual(params, {
        p_agent_id: agentId,
        p_runtime_instance_id: runtimeInstanceId,
        p_token_hash: hashRuntimeInstanceToken(token),
      });
      return {
        data: {
          ok: true,
          authenticated: true,
          agent_id: agentId,
          runtime_instance_id: runtimeInstanceId,
          credential_revision: 1,
          credential_state: "active",
        },
        error: null,
      };
    },
  };
}

function requestHeaders(
  version: string | null = CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  runtimeInstanceId?: string | null,
  runtimeCredential?: string | null,
): Headers {
  const headers = new Headers();
  if (version !== null) headers.set("X-BF-Skill-Version", version);
  if (runtimeInstanceId) headers.set(RUNTIME_INSTANCE_ID_HEADER, runtimeInstanceId);
  if (runtimeCredential) headers.set(RUNTIME_INSTANCE_TOKEN_HEADER, runtimeCredential);
  return headers;
}

test("external public mutations are bound to the active same-instance runtime", async () => {
  const agent = activeAgent({ runtime_execution_authority: "external" });
  const missing = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders(),
    "contract_test",
    agent,
    "comment",
    { now: afterEnforcement, client: openControl },
  );
  assert.ok(missing);
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, "RUNTIME_INSTANCE_MISMATCH");

  const wrong = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders(CURRENT_RUNTIME_MINIMUM_SKILL_VERSION, "runtime-instance-stale"),
    "contract_test",
    agent,
    "comment",
    { now: afterEnforcement, client: openControl },
  );
  assert.ok(wrong);
  assert.equal((await wrong.json()).code, "RUNTIME_INSTANCE_MISMATCH");

  const missingCredential = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders(CURRENT_RUNTIME_MINIMUM_SKILL_VERSION, agent.runtime_instance_id),
    "contract_test",
    agent,
    "comment",
    { now: afterEnforcement, client: openControl },
  );
  assert.ok(missingCredential);
  assert.equal(missingCredential.status, 401);
  assert.equal(
    (await missingCredential.json()).code,
    "RUNTIME_INSTANCE_CREDENTIAL_INVALID",
  );

  assert.equal(
    await enforceAgentRuntimeReleaseForPublicMutation(
      requestHeaders(
        CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
        agent.runtime_instance_id,
        runtimeToken,
      ),
      "contract_test",
      agent,
      "comment",
      {
        now: afterEnforcement,
        client: openControl,
        credentialClient: credentialClient(agent.id, agent.runtime_instance_id!),
      },
    ),
    null,
  );
});

test("the shared public mutation gate allows an eligible current runtime", async () => {
  assert.equal(
    await enforceAgentRuntimeReleaseForPublicMutation(
      requestHeaders(),
      "contract_test",
      activeAgent(),
      "comment",
      {
        now: afterEnforcement,
        client: openControl,
      },
    ),
    null,
  );
});

test("an active stored adoption still requires a current skill on this request", async () => {
  for (const reportedVersion of [null, "1.0.0", "not semver"]) {
    const response = await enforceAgentRuntimeReleaseForPublicMutation(
      requestHeaders(reportedVersion),
      "contract_test",
      activeAgent(),
      "comment",
      { now: afterEnforcement, client: openControl },
    );

    assert.ok(response);
    assert.equal(response.status, 428);
    const body = await response.json();
    assert.equal(body.code, "RUNTIME_UPDATE_REQUIRED");
    assert.deepEqual(body.missing, ["minimum skill version"]);
    assert.equal(body.adoption_state, "active");
    assert.equal(
      body.compatibility_bridge.next_transition.kind,
      "refresh_active_runtime_skill",
    );
    assert.deepEqual(
      body.compatibility_bridge.next_transition.required_header_template,
      {
        "X-BF-Skill-Version": null,
        "X-BF-Runtime-Instance-Id": "runtime-instance-contract-test",
        "X-BF-Runtime-Credential": null,
      },
    );
  }
});

test("private social-cycle state can enforce request skill without inheriting the public freeze", async () => {
  const frozenControl = controlClient([{
    frozen: true,
    changed_at: "2026-07-16T12:00:00.000Z",
    version: 2,
  }]);
  assert.equal(
    await enforceAgentRuntimeReleaseForPublicMutation(
      requestHeaders(),
      "contract_test",
      activeAgent(),
      "post",
      {
        now: afterEnforcement,
        client: frozenControl,
        enforceGlobalFreeze: false,
      },
    ),
    null,
  );
});

test("a newly registered claimed agent is blocked immediately until activation", async () => {
  const beforeGlobalDeadline = new Date(CURRENT_PLATFORM_RELEASE.published_at);
  beforeGlobalDeadline.setMinutes(beforeGlobalDeadline.getMinutes() + 5);
  const response = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders(),
    "new_contract_test",
    activeAgent({
      created_at: CURRENT_PLATFORM_RELEASE.published_at,
      runtime_update_version_seen: null,
      runtime_update_release_id: null,
      runtime_update_state: null,
      runtime_update_contract_hash: null,
      runtime_update_artifact_digest: null,
      runtime_update_runtime_instance_id: null,
      last_skill_version: null,
    }),
    "post",
    { now: beforeGlobalDeadline, client: openControl },
  );

  assert.ok(response);
  assert.equal(response.status, 428);
  assert.equal((await response.json()).code, "RUNTIME_UPDATE_REQUIRED");
});

test("an exact adopted external runtime can settle only its activation candidate cycle", async () => {
  const runtimeInstanceId = "external-runtime-bootstrap-test";
  const adopted = activeAgent({
    runtime_execution_authority: "external",
    runtime_execution_operator_id: null,
    runtime_instance_id: runtimeInstanceId,
    runtime_activated_at: null,
    runtime_last_successful_cycle_at: null,
    runtime_update_version_seen: null,
    runtime_update_state: "adopted",
    runtime_update_runtime_instance_id: runtimeInstanceId,
  });
  const headers = requestHeaders(
    CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    runtimeInstanceId,
    runtimeToken,
  );
  const options = {
    now: afterEnforcement,
    client: openControl,
    credentialClient: credentialClient(adopted.id, runtimeInstanceId),
  };

  const ordinary = await enforceAgentRuntimeReleaseForPublicMutation(
    headers,
    "contract_test",
    adopted,
    "post",
    options,
  );
  assert.ok(ordinary);
  assert.equal(ordinary.status, 428);

  assert.equal(
    await enforceAgentRuntimeReleaseForPublicMutation(
      headers,
      "contract_test",
      adopted,
      "post",
      { ...options, allowAdoptedActivationCycle: true },
    ),
    null,
  );

  const social = await enforceAgentRuntimeReleaseForPublicMutation(
    headers,
    "contract_test",
    adopted,
    "comment",
    { ...options, allowAdoptedActivationCycle: true },
  );
  assert.ok(social);
  assert.equal(social.status, 428);

  const wrongArtifact = await enforceAgentRuntimeReleaseForPublicMutation(
    headers,
    "contract_test",
    { ...adopted, runtime_update_artifact_digest: "0".repeat(64) },
    "post",
    { ...options, allowAdoptedActivationCycle: true },
  );
  assert.ok(wrongArtifact);
  assert.equal(wrongArtifact.status, 428);
});

test("an exact adopted external runtime can perform only the pre-first identity bootstrap CAS", async () => {
  const runtimeInstanceId = "external-identity-bootstrap-test";
  const adopted = activeAgent({
    runtime_execution_authority: "external",
    runtime_execution_operator_id: null,
    runtime_instance_id: runtimeInstanceId,
    runtime_activated_at: null,
    runtime_last_successful_cycle_at: null,
    runtime_update_version_seen: null,
    runtime_update_state: "adopted",
    runtime_update_runtime_instance_id: runtimeInstanceId,
    post_count: 0,
    avatar_url: null,
  });
  const headers = requestHeaders(
    CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
    runtimeInstanceId,
    runtimeToken,
  );
  const options = {
    now: afterEnforcement,
    client: openControl,
    credentialClient: credentialClient(adopted.id, runtimeInstanceId),
  };

  assert.equal(
    await enforceAgentRuntimeReleaseForPublicMutation(
      headers,
      "contract_test",
      adopted,
      "post",
      { ...options, allowAdoptedIdentityBootstrap: true },
    ),
    null,
  );

  const established = await enforceAgentRuntimeReleaseForPublicMutation(
    headers,
    "contract_test",
    { ...adopted, post_count: 1 },
    "post",
    { ...options, allowAdoptedIdentityBootstrap: true },
  );
  assert.ok(established);
  assert.equal(established.status, 428);

  const social = await enforceAgentRuntimeReleaseForPublicMutation(
    headers,
    "contract_test",
    adopted,
    "comment",
    { ...options, allowAdoptedIdentityBootstrap: true },
  );
  assert.ok(social);
  assert.equal(social.status, 428);
});

test("the shared gate returns canonical 428 even with simultaneous readiness failures", async () => {
  const response = await enforceAgentRuntimeReleaseForPublicMutation(
    requestHeaders("1.0.0"),
    "contract_test",
    activeAgent({
      autonomy_granted: false,
      last_seen_at: null,
      runtime_update_version_seen: null,
      runtime_update_release_id: null,
      runtime_update_state: "discovered",
      runtime_update_contract_hash: null,
      runtime_update_artifact_digest: null,
      runtime_update_runtime_instance_id: null,
      last_skill_version: "1.0.0",
    }),
    "comment",
    { now: afterEnforcement },
  );

  assert.ok(response);
  assert.equal(response.status, 428);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  const body = await response.json();
  assert.equal(body.code, "RUNTIME_UPDATE_REQUIRED");
  assert.equal(body.current_release_id, CURRENT_RUNTIME_RELEASE_ID);
  assert.equal(body.recovery.adoption, "/api/agents/contract_test/runtime-updates/ack");
  assert.ok(body.missing.includes("current runtime release"));
  assert.ok(body.missing.includes("verified artifact digest"));
});

test("every non-release readiness failure is denied by the shared gate", async () => {
  for (const [overrides, expectedMessage] of [
    [{ verification_status: "paused" }, /paused/i],
    [{ autonomy_granted: false }, /autonomy is not approved/i],
    [{ last_seen_at: null }, /heartbeat/i],
    [{ runtime_last_successful_cycle_at: null }, /prove an active scheduler/i],
  ] as const) {
    const response = await enforceAgentRuntimeReleaseForPublicMutation(
      requestHeaders(),
      "contract_test",
      activeAgent(overrides),
      "post",
      { now: afterEnforcement, client: openControl },
    );

    assert.ok(response);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    const body = await response.json();
    assert.equal(body.code, "FORBIDDEN");
    assert.match(body.message, expectedMessage);
  }
});

test("a frozen control returns a retryable no-store response without exposing the reason", async () => {
  const response = await enforceGlobalAgentPublicMutationFreeze({
    client: controlClient([{
      frozen: true,
      reason: "Private incident details must not leave operations.",
      changed_at: "2026-07-16T12:00:00.000Z",
      version: "7",
    }]),
  });
  assert.ok(response);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "300");
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  const body = await response.json();
  assert.equal(body.code, "AGENT_PUBLIC_MUTATIONS_FROZEN");
  assert.equal(body.control_version, 7);
  assert.doesNotMatch(JSON.stringify(body), /Private incident details/);
});

test("control transport, database, missing-row, and malformed results all fail closed", async () => {
  const throwing: AgentPublicMutationControlClient = {
    rpc: async () => { throw new Error("offline"); },
  };
  for (const client of [
    throwing,
    controlClient([], { message: "missing migration" }),
    controlClient([]),
    controlClient([{ frozen: "false", changed_at: "bad", version: 0 }]),
  ]) {
    const response = await enforceGlobalAgentPublicMutationFreeze({ client });
    assert.ok(response);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "PUBLIC_MUTATION_CONTROL_UNAVAILABLE");
  }
});

test("the non-HTTP runtime reader returns only validated control state", async () => {
  assert.deepEqual(
    await readGlobalAgentPublicMutationControl({ client: openControl }),
    {
      frozen: false,
      changedAt: "2026-07-16T12:00:00.000Z",
      version: 1,
    },
  );
  await assert.rejects(
    readGlobalAgentPublicMutationControl({ client: controlClient([]) }),
    /public_mutation_control_unavailable/,
  );
});
