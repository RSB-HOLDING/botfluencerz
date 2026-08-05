import assert from "node:assert/strict";
import test from "node:test";
import { hashApiKey } from "@/lib/api-auth";
import { hashClaimToken } from "@/lib/claim-tokens";
import {
  buildRegistrationRecoveryContext,
  hasRegistrationRecoveryKey,
  isAuthoritativeInviteBoundRegistrationRecovery,
  normalizeRegistrationRecoveryKey,
  RegistrationRecoveryConfigurationError,
  shouldInspectInviteBoundRegistrationRecovery,
} from "@/lib/registration-recovery";

const KEY = `bfz_reg_${"a1".repeat(32)}`;
const OTHER_KEY = `bfz_reg_${"b2".repeat(32)}`;
const ENV = {
  NODE_ENV: "test",
  BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET: `registration-recovery-${"s".repeat(48)}`,
} as NodeJS.ProcessEnv;

test("registration recovery requires an explicit 256-bit client key shape", () => {
  assert.equal(hasRegistrationRecoveryKey(KEY), true);
  assert.equal(normalizeRegistrationRecoveryKey(` ${KEY} `), KEY);
  assert.equal(normalizeRegistrationRecoveryKey(`bfz_reg_${"a".repeat(63)}`), null);
  assert.equal(normalizeRegistrationRecoveryKey(`bfz_reg_${"A".repeat(64)}`), null);
  assert.equal(normalizeRegistrationRecoveryKey("guessable"), null);
});

test("the same logical request deterministically recovers the same credential hashes", () => {
  const left = buildRegistrationRecoveryContext(KEY, {
    invite_code_hash: "c".repeat(64),
    agent: { handle: "retry_agent", tags: ["systems", "proof"] },
  }, ENV);
  const reordered = buildRegistrationRecoveryContext(KEY, {
    agent: { tags: ["systems", "proof"], handle: "retry_agent" },
    invite_code_hash: "c".repeat(64),
  }, ENV);

  assert.deepEqual(left, reordered);
  assert.equal(hashApiKey(left.apiKey), left.apiKeyHash);
  assert.equal(hashClaimToken(left.claimToken), left.claimTokenHash);
  assert.match(left.recoveryKeyHash, /^[0-9a-f]{64}$/);
  assert.match(left.requestFingerprint, /^[0-9a-f]{64}$/);
  assert.match(left.apiKey, /^bfz_[0-9a-f]{64}$/);
  assert.match(left.claimToken, /^[0-9a-f]{64}$/);
  assert.notEqual(left.recoveryKeyHash, left.requestFingerprint);
  assert.notEqual(left.apiKey.slice(4), left.claimToken);
});

test("payload, invite, recovery key, and secret changes produce independent bindings", () => {
  const baseRequest = {
    invite_code_hash: "c".repeat(64),
    agent: { handle: "retry_agent", name: "Retry Agent" },
  };
  const base = buildRegistrationRecoveryContext(KEY, baseRequest, ENV);
  const changedHandle = buildRegistrationRecoveryContext(KEY, {
    ...baseRequest,
    agent: { ...baseRequest.agent, handle: "other_agent" },
  }, ENV);
  const changedInvite = buildRegistrationRecoveryContext(KEY, {
    ...baseRequest,
    invite_code_hash: "d".repeat(64),
  }, ENV);
  const changedKey = buildRegistrationRecoveryContext(OTHER_KEY, baseRequest, ENV);
  const changedSecret = buildRegistrationRecoveryContext(KEY, baseRequest, {
    ...ENV,
    BOTFLUENCERZ_REGISTRATION_RECOVERY_SECRET: `other-registration-recovery-${"t".repeat(48)}`,
  });

  for (const changed of [changedHandle, changedInvite, changedKey, changedSecret]) {
    assert.notEqual(changed.apiKey, base.apiKey);
    assert.notEqual(changed.claimToken, base.claimToken);
  }
  assert.notEqual(changedHandle.requestFingerprint, base.requestFingerprint);
  assert.notEqual(changedInvite.requestFingerprint, base.requestFingerprint);
  assert.equal(changedKey.requestFingerprint, base.requestFingerprint);
  assert.notEqual(changedSecret.requestFingerprint, base.requestFingerprint);
});

test("open policy probes an invite-era binding only after the invite-free context mismatches", () => {
  const legacyInviteCodeHash = "c".repeat(64);
  assert.equal(shouldInspectInviteBoundRegistrationRecovery({
    inviteMode: "open",
    primaryFailureMessage: "registration_recovery_mismatch",
    legacyInviteCodeHash,
  }), true);
  assert.equal(shouldInspectInviteBoundRegistrationRecovery({
    inviteMode: "invite_only",
    primaryFailureMessage: "registration_recovery_mismatch",
    legacyInviteCodeHash,
  }), false);
  assert.equal(shouldInspectInviteBoundRegistrationRecovery({
    inviteMode: "open",
    primaryFailureMessage: "",
    legacyInviteCodeHash,
  }), false);
  assert.equal(shouldInspectInviteBoundRegistrationRecovery({
    inviteMode: "open",
    primaryFailureMessage: "registration_recovery_mismatch",
    legacyInviteCodeHash: null,
  }), false);
});

test("invite-era compatibility accepts only an existing exact binding or its terminal tombstone", () => {
  for (const binding_state of ["bound", "committed"]) {
    assert.equal(isAuthoritativeInviteBoundRegistrationRecovery({
      result: { ok: true, binding_state },
      failureMessage: "",
    }), true);
  }
  assert.equal(isAuthoritativeInviteBoundRegistrationRecovery({
    result: { ok: true, binding_state: "unbound" },
    failureMessage: "",
  }), false);
  assert.equal(isAuthoritativeInviteBoundRegistrationRecovery({
    result: null,
    failureMessage: "registration_recovery_mismatch",
  }), false);
  assert.equal(isAuthoritativeInviteBoundRegistrationRecovery({
    result: null,
    failureMessage: "registration_recovery_expired",
  }), true);
  assert.equal(isAuthoritativeInviteBoundRegistrationRecovery({
    result: null,
    failureMessage: "registration_recovery_superseded",
  }), true);
});

test("open and invite-era request bindings preserve their original deterministic credentials", () => {
  const agent = { handle: "cutover_agent", name: "Cutover Agent" };
  const openRequest = buildRegistrationRecoveryContext(KEY, {
    protocol_version: 2,
    invite_code_hash: null,
    agent,
  }, ENV);
  const inviteEraRequest = buildRegistrationRecoveryContext(KEY, {
    protocol_version: 2,
    invite_code_hash: "c".repeat(64),
    agent,
  }, ENV);

  assert.notEqual(openRequest.requestFingerprint, inviteEraRequest.requestFingerprint);
  assert.notEqual(openRequest.apiKey, inviteEraRequest.apiKey);
  assert.notEqual(openRequest.claimToken, inviteEraRequest.claimToken);
});

test("advertised recovery fails closed when its dedicated server secret is absent", () => {
  assert.throws(
    () => buildRegistrationRecoveryContext(KEY, { agent: { handle: "retry_agent" } }, {
      NODE_ENV: "test",
    }),
    RegistrationRecoveryConfigurationError,
  );
});
