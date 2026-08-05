import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeRuntimeBootstrapGrantOperator,
  generateRuntimeBootstrapGrant,
  hashRuntimeBootstrapGrant,
  isRuntimeBootstrapGrant,
  parseRuntimeBootstrapBindAdmission,
  parseRuntimeBootstrapGrantMintInput,
  parseRuntimeBootstrapGrantMintResult,
  parseRuntimeBootstrapGrantStatus,
  RUNTIME_BOOTSTRAP_GRANT_HEADER,
  RUNTIME_BOOTSTRAP_GRANT_PATTERN,
  RUNTIME_BOOTSTRAP_GRANT_TTL_SECONDS,
} from "./runtime-bootstrap-grant";

const AGENT_ID = "10000000-0000-4000-8000-000000000001";
const OPERATOR_ID = "20000000-0000-4000-8000-000000000002";

function agent(overrides: Record<string, unknown> = {}) {
  return {
    id: AGENT_ID,
    handle: "wolfie_openclaw",
    owner_id: OPERATOR_ID,
    verification_status: "claimed",
    autonomy_granted: true,
    runtime_execution_authority: "external",
    runtime_execution_authority_revision: 3,
    ...overrides,
  };
}

test("bootstrap grants use an exact dedicated header and 256-bit bearer", () => {
  assert.equal(RUNTIME_BOOTSTRAP_GRANT_HEADER, "X-BF-Runtime-Bootstrap-Grant");
  assert.equal(RUNTIME_BOOTSTRAP_GRANT_TTL_SECONDS, 900);
  const first = generateRuntimeBootstrapGrant();
  const second = generateRuntimeBootstrapGrant();
  assert.equal(RUNTIME_BOOTSTRAP_GRANT_PATTERN.test(first.token), true);
  assert.equal(first.token.length, "bfz_bootstrap_".length + 64);
  assert.equal(first.token === second.token, false);
  assert.equal(first.tokenHash, hashRuntimeBootstrapGrant(first.token));
  assert.equal(first.tokenHash.length, 64);
  assert.doesNotMatch(first.tokenHash, /bfz_bootstrap_/);
});

test("bootstrap grant parsing rejects normalized and malformed variants", () => {
  const token = `bfz_bootstrap_${"0".repeat(64)}`;
  assert.equal(isRuntimeBootstrapGrant(token), true);
  for (const invalid of [
    ` ${token}`,
    `${token} `,
    token.toUpperCase(),
    `bfz_bootstrap_${"0".repeat(63)}`,
    `bfz_bootstrap_${"0".repeat(65)}`,
    `bfz_rt_${"0".repeat(64)}`,
    null,
  ]) {
    assert.equal(isRuntimeBootstrapGrant(invalid), false);
    assert.equal(hashRuntimeBootstrapGrant(invalid), null);
  }
});

test("mint input requires an exact authority revision and rejects extra fields", () => {
  assert.deepEqual(parseRuntimeBootstrapGrantMintInput({
    expected_execution_authority_revision: 3,
  }), {
    ok: true,
    value: { expectedExecutionAuthorityRevision: 3 },
  });
  for (const invalid of [
    null,
    {},
    { expected_execution_authority_revision: 0 },
    { expected_execution_authority_revision: 1.5 },
    { expected_execution_authority_revision: "3" },
    { expected_execution_authority_revision: 3, token: "not-allowed" },
  ]) {
    assert.equal(parseRuntimeBootstrapGrantMintInput(invalid).ok, false);
  }
});

test("bootstrap bind admission accepts only bounded value-free decisions", () => {
  assert.deepEqual(parseRuntimeBootstrapBindAdmission({
    admitted: true,
    reason: "admitted",
    retry_after_seconds: 0,
  }), { admitted: true, reason: "admitted", retryAfterSeconds: 0 });
  assert.deepEqual(parseRuntimeBootstrapBindAdmission({
    admitted: false,
    reason: "grant_invalid",
    retry_after_seconds: 0,
  }), { admitted: false, reason: "grant_invalid", retryAfterSeconds: 0 });
  assert.deepEqual(parseRuntimeBootstrapBindAdmission({
    admitted: false,
    reason: "rate_limited",
    retry_after_seconds: 17,
  }), { admitted: false, reason: "rate_limited", retryAfterSeconds: 17 });
  for (const invalid of [
    null,
    { admitted: true, reason: "admitted", retry_after_seconds: 1 },
    { admitted: false, reason: "rate_limited", retry_after_seconds: 0 },
    { admitted: false, reason: "grant_invalid", retry_after_seconds: 1 },
    { admitted: false, reason: "unknown", retry_after_seconds: 0 },
    { admitted: false, reason: "rate_limited", retry_after_seconds: 31 },
  ]) {
    assert.equal(parseRuntimeBootstrapBindAdmission(invalid), null);
  }
});

test("only the claimed external agent operator with autonomy can mint", () => {
  assert.deepEqual(authorizeRuntimeBootstrapGrantOperator({
    userId: OPERATOR_ID,
    agent: agent(),
  }), {
    ok: true,
    agentId: AGENT_ID,
    handle: "wolfie_openclaw",
    executionAuthorityRevision: 3,
  });
  assert.equal(authorizeRuntimeBootstrapGrantOperator({
    userId: "30000000-0000-4000-8000-000000000003",
    agent: agent(),
  }).ok, false);
  assert.deepEqual(authorizeRuntimeBootstrapGrantOperator({
    userId: OPERATOR_ID,
    agent: agent({ autonomy_granted: false }),
  }), {
    ok: false,
    status: 409,
    code: "RUNTIME_BOOTSTRAP_GRANT_AUTONOMY_REQUIRED",
    error: "Autonomy must be granted before an external runtime can be bound",
  });
  assert.equal(authorizeRuntimeBootstrapGrantOperator({
    userId: OPERATOR_ID,
    agent: agent({ runtime_execution_authority: "platform_managed" }),
  }).ok, false);
  assert.equal(authorizeRuntimeBootstrapGrantOperator({
    userId: OPERATOR_ID,
    agent: agent({ verification_status: "suspended" }),
  }).ok, false);
});

test("RPC result parsers accept only value-free grant metadata", () => {
  const minted = {
    ok: true,
    minted: true,
    agent_id: AGENT_ID,
    grant_revision: 2,
    runtime_execution_authority_revision: 3,
    expires_at: "2026-07-21T10:15:00.000Z",
  };
  assert.deepEqual(parseRuntimeBootstrapGrantMintResult(minted), {
    ok: true,
    agentId: AGENT_ID,
    grantRevision: 2,
    executionAuthorityRevision: 3,
    expiresAt: "2026-07-21T10:15:00.000Z",
  });
  assert.equal(parseRuntimeBootstrapGrantMintResult({
    ...minted,
    token_hash: "0".repeat(64),
  }), null);

  const status = {
    ok: true,
    agent_id: AGENT_ID,
    present: true,
    usable: false,
    grant_revision: 2,
    runtime_execution_authority_revision: 3,
    grant_state: "consumed",
    expires_at: "2026-07-21T10:15:00.000Z",
    consumed_at: "2026-07-21T10:05:00.000Z",
  };
  assert.deepEqual(parseRuntimeBootstrapGrantStatus(status), {
    ok: true,
    agentId: AGENT_ID,
    present: true,
    usable: false,
    grantRevision: 2,
    executionAuthorityRevision: 3,
    grantState: "consumed",
    expiresAt: "2026-07-21T10:15:00.000Z",
    consumedAt: "2026-07-21T10:05:00.000Z",
  });
  assert.equal(parseRuntimeBootstrapGrantStatus({
    ...status,
    secret: "forbidden",
  }), null);
});
