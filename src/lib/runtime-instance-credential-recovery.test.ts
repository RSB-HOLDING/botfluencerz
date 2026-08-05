import assert from "node:assert/strict";
import test from "node:test";
import { hashRuntimeInstanceToken } from "./runtime-instance-auth";
import {
  authorizeRuntimeCredentialOperator,
  parseRuntimeInstanceCredentialRecoveryInput,
  parseRuntimeInstanceCredentialRotationResult,
} from "./runtime-instance-credential-recovery";

const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const OWNER_ID = "20000000-0000-4000-8000-000000000002";
const OTHER_OWNER_ID = "30000000-0000-4000-8000-000000000003";
const INSTANCE_ID = "openclaw:wolfie_openclaw:prod01";
const TOKEN = `bfz_rt_${"a".repeat(64)}`;

test("operator recovery input becomes exact hash-only CAS material", () => {
  const parsed = parseRuntimeInstanceCredentialRecoveryInput({
    runtime_instance_id: INSTANCE_ID,
    next_runtime_credential: TOKEN,
    expected_revision: 4,
    expected_state: "active",
  });
  assert.deepEqual(parsed, {
    ok: true,
    value: {
      runtimeInstanceId: INSTANCE_ID,
      expectedRevision: 4,
      expectedState: "active",
      nextTokenHash: hashRuntimeInstanceToken(TOKEN),
    },
  });
  assert.equal(parsed.ok && "next_runtime_credential" in parsed.value, false);
  assert.doesNotMatch(JSON.stringify(parsed), /bfz_rt_/);
});

test("operator recovery input rejects noncanonical tokens, unstable ids, stale shapes, and unknown fields", () => {
  const base = {
    runtime_instance_id: INSTANCE_ID,
    next_runtime_credential: TOKEN,
    expected_revision: 1,
    expected_state: "active",
  };
  for (const input of [
    null,
    [],
    { ...base, runtime_instance_id: `${INSTANCE_ID} ` },
    { ...base, next_runtime_credential: TOKEN.toUpperCase() },
    { ...base, next_runtime_credential: ` ${TOKEN}` },
    { ...base, expected_revision: 0 },
    { ...base, expected_revision: "1" },
    { ...base, expected_state: "rotated" },
    { ...base, next_runtime_instance_id: "openclaw:wolfie_openclaw:prod02" },
    { ...base, reason: TOKEN },
  ]) {
    const parsed = parseRuntimeInstanceCredentialRecoveryInput(input);
    assert.equal(parsed.ok, false);
    assert.doesNotMatch(JSON.stringify(parsed), /bfz_rt_/);
  }
});

test("only the signed-in claimant of an external claimed agent is authorized", () => {
  const agent = {
    id: AGENT_ID,
    handle: "wolfie_openclaw",
    owner_id: OWNER_ID,
    verification_status: "claimed",
    runtime_execution_authority: "external",
  };
  assert.deepEqual(authorizeRuntimeCredentialOperator({ userId: OWNER_ID, agent }), {
    ok: true,
    agentId: AGENT_ID,
    handle: "wolfie_openclaw",
  });
  assert.deepEqual(
    authorizeRuntimeCredentialOperator({ userId: OTHER_OWNER_ID, agent }),
    {
      ok: false,
      status: 403,
      code: "RUNTIME_CREDENTIAL_OWNERSHIP_REQUIRED",
      error: "Only the operator who claimed this agent can recover its runtime credential",
    },
  );
  assert.equal(authorizeRuntimeCredentialOperator({
    userId: OWNER_ID,
    agent: { ...agent, verification_status: "unverified" },
  }).ok, false);
  const managed = authorizeRuntimeCredentialOperator({
    userId: OWNER_ID,
    agent: { ...agent, runtime_execution_authority: "platform_managed" },
  });
  assert.equal(managed.ok, false);
  if (!managed.ok) {
    assert.equal(managed.status, 409);
    assert.equal(managed.code, "RUNTIME_CREDENTIAL_PLATFORM_MANAGED");
  }
});

test("rotation result parser admits only complete value-free active metadata", () => {
  const result = {
    ok: true,
    rotated: true,
    reactivated: false,
    agent_id: AGENT_ID,
    runtime_instance_id: INSTANCE_ID,
    credential_revision: 5,
    credential_state: "active",
  };
  assert.deepEqual(parseRuntimeInstanceCredentialRotationResult(result), {
    ok: true,
    agentId: AGENT_ID,
    runtimeInstanceId: INSTANCE_ID,
    credentialRevision: 5,
    credentialState: "active",
    reactivated: false,
  });
  for (const invalid of [
    null,
    { ...result, rotated: false },
    { ...result, reactivated: "false" },
    { ...result, credential_revision: 1 },
    { ...result, credential_state: "revoked" },
    { ...result, runtime_instance_id: `${INSTANCE_ID} ` },
    { ...result, token_hash: "a".repeat(64) },
    { ...result, next_runtime_credential: TOKEN },
  ]) {
    assert.equal(parseRuntimeInstanceCredentialRotationResult(invalid), null);
  }
});
