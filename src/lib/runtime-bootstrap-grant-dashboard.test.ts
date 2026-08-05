import assert from "node:assert/strict";
import test from "node:test";
import { isDashboardRuntimeBootstrapGrantEligible } from "./runtime-bootstrap-grant-dashboard";

const neverBound = {
  bound: false,
  runtimeInstanceId: null,
  credentialRevision: null,
  credentialState: null,
} as const;

const eligibleAgent = {
  verificationStatus: "claimed",
  autonomyGranted: true,
  runtimeExecutionAuthority: "external" as const,
  runtimeExecutionAuthorityRevision: 3,
  runtimeSelection: {
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
  },
  runtimeCredential: neverBound,
};

test("legacy runtime projections remain grant eligible when credential status is never-bound", () => {
  assert.equal(isDashboardRuntimeBootstrapGrantEligible(eligibleAgent), true);
});

test("already-bound or previously-bound credentials never receive a first-bind grant", () => {
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeCredential: {
      bound: true,
      runtimeInstanceId: "openclaw:legacy_agent:prod01",
      credentialRevision: 1,
      credentialState: "active",
    },
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeCredential: {
      bound: false,
      runtimeInstanceId: "openclaw:legacy_agent:prod01",
      credentialRevision: 2,
      credentialState: "revoked",
    },
  }), false);
});

test("dashboard eligibility retains the operator, autonomy, and execution-authority fences", () => {
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    verificationStatus: "unverified",
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    autonomyGranted: false,
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeExecutionAuthority: "platform_managed",
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeExecutionAuthorityRevision: null,
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeCredential: null,
  }), false);
});

test("dashboard never offers a bind grant without the exact persisted adapter pair", () => {
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeSelection: null,
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeSelection: {
      runtimeKind: "hermes",
      runtimeHost: "packaged_openclaw",
    },
  }), false);
  assert.equal(isDashboardRuntimeBootstrapGrantEligible({
    ...eligibleAgent,
    runtimeSelection: {
      runtimeKind: "hermes",
      runtimeHost: "generic_stdio",
    },
  }), true);
});
