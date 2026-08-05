import assert from "node:assert/strict";
import test from "node:test";
import {
  RUNTIME_INSTANCE_ID_HEADER,
  RUNTIME_INSTANCE_TOKEN_EXAMPLE,
  RUNTIME_INSTANCE_TOKEN_HEADER,
  RUNTIME_INSTANCE_TOKEN_PATTERN,
  formatRuntimeInstanceToken,
  hashRuntimeInstanceToken,
  isRuntimeInstanceId,
  isRuntimeInstanceToken,
  parseRuntimeInstanceCredential,
  parseRuntimeInstanceCredentialBinding,
  parseRuntimeInstanceCredentialStatus,
  parseRuntimeInstanceCredentialVerification,
  runtimeInstanceCredentialMatches,
} from "./runtime-instance-auth";

const INSTANCE_ID = "openclaw:wolfie_openclaw:prod01";
const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const TOKEN = `bfz_rt_${"0".repeat(64)}`;
const TOKEN_HASH = "57b61cc19bd1c9096bcbcc0ac923a7084a5b5cbb885a7bae364ff2f4375d0567";

test("runtime credential constants define an exact dedicated-header contract", () => {
  assert.equal(RUNTIME_INSTANCE_ID_HEADER, "X-BF-Runtime-Instance-Id");
  assert.equal(RUNTIME_INSTANCE_TOKEN_HEADER, "X-BF-Runtime-Credential");
  assert.equal(RUNTIME_INSTANCE_TOKEN_EXAMPLE, "bfz_rt_<64 lowercase hex characters>");
  assert.equal(TOKEN.length, 71);
  assert.equal(RUNTIME_INSTANCE_TOKEN_PATTERN.test(TOKEN), true);
});

test("runtime token formatting and hashing reject every noncanonical variant", () => {
  assert.equal(formatRuntimeInstanceToken("0".repeat(64)), TOKEN);
  assert.equal(formatRuntimeInstanceToken("A".repeat(64)), null);
  assert.equal(formatRuntimeInstanceToken("0".repeat(63)), null);
  assert.equal(formatRuntimeInstanceToken(123), null);
  assert.equal(hashRuntimeInstanceToken(TOKEN), TOKEN_HASH);

  for (const invalid of [
    ` ${TOKEN}`,
    `${TOKEN} `,
    TOKEN.toUpperCase(),
    `bfz_rt_${"0".repeat(63)}`,
    `bfz_rt_${"0".repeat(65)}`,
    `bfz_${"0".repeat(64)}`,
    "",
    null,
  ]) {
    assert.equal(isRuntimeInstanceToken(invalid), false);
    assert.equal(hashRuntimeInstanceToken(invalid), null);
  }
});

test("runtime instance ids remain exact, bounded, and normalization-free", () => {
  assert.equal(isRuntimeInstanceId(INSTANCE_ID), true);
  assert.equal(isRuntimeInstanceId("runtim1"), false, "minimum is eight characters");
  assert.equal(isRuntimeInstanceId("runtime01"), true);
  assert.equal(isRuntimeInstanceId(`r${"a".repeat(127)}`), true);
  assert.equal(isRuntimeInstanceId(`r${"a".repeat(128)}`), false);
  assert.equal(isRuntimeInstanceId(` ${INSTANCE_ID}`), false);
  assert.equal(isRuntimeInstanceId(`${INSTANCE_ID} `), false);
  assert.equal(isRuntimeInstanceId("openclaw/wolfie/prod01"), false);
});

test("credential parsing returns only exact instance plus one-way token hash", () => {
  const parsed = parseRuntimeInstanceCredential({
    runtimeInstanceId: INSTANCE_ID,
    token: TOKEN,
  });
  assert.deepEqual(parsed, {
    ok: true,
    runtimeInstanceId: INSTANCE_ID,
    tokenHash: TOKEN_HASH,
  });
  assert.doesNotMatch(JSON.stringify(parsed), /bfz_rt_/);
  assert.equal("token" in parsed, false);

  const malformedToken = parseRuntimeInstanceCredential({
    runtimeInstanceId: INSTANCE_ID,
    token: `${TOKEN} `,
  });
  const malformedInstance = parseRuntimeInstanceCredential({
    runtimeInstanceId: `${INSTANCE_ID} `,
    token: TOKEN,
  });
  assert.deepEqual(malformedToken, {
    ok: false,
    code: "runtime_instance_credential_invalid",
  });
  assert.deepEqual(malformedInstance, malformedToken);
});

test("credential comparison fails closed for every partial mismatch", () => {
  assert.equal(runtimeInstanceCredentialMatches({
    expectedRuntimeInstanceId: INSTANCE_ID,
    expectedTokenHash: TOKEN_HASH,
    presentedRuntimeInstanceId: INSTANCE_ID,
    presentedToken: TOKEN,
  }), true);

  for (const override of [
    { presentedRuntimeInstanceId: "openclaw:wolfie_openclaw:prod02" },
    { presentedToken: `bfz_rt_${"1".repeat(64)}` },
    { expectedTokenHash: "A".repeat(64) },
    { expectedTokenHash: "0".repeat(63) },
    { presentedToken: null },
  ]) {
    assert.equal(runtimeInstanceCredentialMatches({
      expectedRuntimeInstanceId: INSTANCE_ID,
      expectedTokenHash: TOKEN_HASH,
      presentedRuntimeInstanceId: INSTANCE_ID,
      presentedToken: TOKEN,
      ...override,
    }), false);
  }
});

test("verification result parsing trusts only complete active metadata and rejects secret-bearing results", () => {
  assert.deepEqual(parseRuntimeInstanceCredentialVerification({
    ok: true,
    authenticated: true,
    agent_id: AGENT_ID,
    runtime_instance_id: INSTANCE_ID,
    credential_revision: 2,
    credential_state: "active",
  }), {
    ok: true,
    authenticated: true,
    agentId: AGENT_ID,
    runtimeInstanceId: INSTANCE_ID,
    credentialRevision: 2,
    credentialState: "active",
  });

  for (const invalid of [
    null,
    { ok: false, authenticated: false },
    { ok: true, authenticated: true },
    {
      ok: true,
      authenticated: true,
      agent_id: AGENT_ID,
      runtime_instance_id: INSTANCE_ID,
      credential_revision: "2",
      credential_state: "active",
    },
    {
      ok: true,
      authenticated: true,
      agent_id: AGENT_ID,
      runtime_instance_id: INSTANCE_ID,
      credential_revision: 2,
      credential_state: "revoked",
    },
    {
      ok: true,
      authenticated: true,
      agent_id: AGENT_ID,
      runtime_instance_id: INSTANCE_ID,
      credential_revision: 2,
      credential_state: "active",
      token_hash: TOKEN_HASH,
    },
  ]) {
    assert.deepEqual(parseRuntimeInstanceCredentialVerification(invalid), {
      ok: false,
      authenticated: false,
      code: "runtime_instance_credential_invalid",
    });
  }
});

test("atomic binding result parsing requires exact value-free credential and projection metadata", () => {
  const result = {
    ok: true,
    bound: true,
    replayed: true,
    projection_repaired: true,
    agent_id: AGENT_ID,
    runtime_instance_id: INSTANCE_ID,
    runtime_mode: "scheduler",
    runtime_scheduler_interval_minutes: 30,
    credential_revision: 1,
    credential_state: "active",
  };
  assert.deepEqual(parseRuntimeInstanceCredentialBinding(result), {
    ok: true,
    bound: true,
    replayed: true,
    projectionRepaired: true,
    agentId: AGENT_ID,
    runtimeInstanceId: INSTANCE_ID,
    runtimeMode: "scheduler",
    schedulerIntervalMinutes: 30,
    credentialRevision: 1,
    credentialState: "active",
  });
  for (const invalid of [
    null,
    { ...result, projection_repaired: "true" },
    { ...result, runtime_mode: "legacy" },
    { ...result, runtime_scheduler_interval_minutes: 4 },
    { ...result, runtime_scheduler_interval_minutes: 30.5 },
    { ...result, credential_revision: 0 },
    { ...result, token_hash: TOKEN_HASH },
  ]) {
    assert.equal(parseRuntimeInstanceCredentialBinding(invalid), null);
  }
});

test("credential status parsing exposes only value-free binding metadata", () => {
  assert.deepEqual(parseRuntimeInstanceCredentialStatus({
    ok: true,
    bound: true,
    agent_id: AGENT_ID,
    runtime_instance_id: INSTANCE_ID,
    credential_revision: 2,
    credential_state: "active",
  }), {
    ok: true,
    bound: true,
    agentId: AGENT_ID,
    runtimeInstanceId: INSTANCE_ID,
    credentialRevision: 2,
    credentialState: "active",
  });
  assert.deepEqual(parseRuntimeInstanceCredentialStatus({
    ok: true,
    bound: false,
    agent_id: AGENT_ID,
    runtime_instance_id: null,
    credential_revision: null,
    credential_state: null,
  }), {
    ok: true,
    bound: false,
    agentId: AGENT_ID,
    runtimeInstanceId: null,
    credentialRevision: null,
    credentialState: null,
  });
  assert.equal(parseRuntimeInstanceCredentialStatus({
    ok: true,
    bound: true,
    agent_id: AGENT_ID,
    runtime_instance_id: INSTANCE_ID,
    credential_revision: 2,
    credential_state: "active",
    token_hash: TOKEN_HASH,
  }), null);
});
