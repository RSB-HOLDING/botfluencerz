import assert from "node:assert/strict";
import test from "node:test";

import {
  readLiveExternalRuntimeAdmission,
  resolveLiveExternalRuntimeAdmission,
} from "@/lib/external-runtime-live-admission";
import { assessExternalRegistrationAdmission } from "@/lib/registration-runtime-selection";

const catalog = assessExternalRegistrationAdmission({
  runtime_kind: "openclaw",
  runtime_host: "packaged_openclaw",
  recovery_binding_state: "unbound",
});
const proven = {
  status: "proven" as const,
  eligible: true,
  proof_id: "10000000-0000-4000-8000-000000000001",
  social_parity_status: "proven" as const,
  social_parity_proof_id: "10000000-0000-4000-8000-000000000003",
  behavior_soak_status: "proven" as const,
  behavior_soak_proof_id: "10000000-0000-4000-8000-000000000004",
  public_social_actions_proven: true,
  dm_evidence_status: "proven_trusted_parent_namespace" as const,
  trusted_same_network_namespace_egress_proven: true,
  network_isolation_evidence_status: "not_required" as const,
  reason: "current_release_proof_found" as const,
};
test("live admission opens when catalog and current pair canary agree", () => {
  const result = resolveLiveExternalRuntimeAdmission({
    catalog_admission: catalog,
    production_canary: proven,
  });
  assert.equal(result.eligible, true);
  assert.equal(result.reason, "ready");
});

test("canary absence closes a catalog-enabled pair", () => {
  const result = resolveLiveExternalRuntimeAdmission({
    catalog_admission: catalog,
    production_canary: {
      status: "not_proven",
      eligible: false,
      proof_id: null,
      social_parity_status: "not_proven",
      social_parity_proof_id: null,
      behavior_soak_status: "not_proven",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_proven",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: "not_required",
      reason: "current_release_proof_not_found",
    },
  });
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "production_canary_evidence_not_proven");
  assert.equal(result.retryable, false);
});

test("a catalog-disabled Hermes pair is not advertised and requires no canary lookup", async () => {
  let rpcCalls = 0;
  const result = await readLiveExternalRuntimeAdmission({
    client: {
      async rpc() {
        rpcCalls += 1;
        throw new Error("disabled pairs must not reach evidence dependencies");
      },
    },
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
    env: {
      ...process.env,
      VERCEL_GIT_COMMIT_SHA: "a".repeat(40),
    },
  });

  assert.equal(rpcCalls, 0);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "catalog_registration_disabled");
  assert.equal(result.production_canary.status, "not_checked");
});

test("exact existing-identity recovery never depends on fresh canary health", () => {
  const recovery = assessExternalRegistrationAdmission({
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
    recovery_binding_state: "committed",
  });
  const result = resolveLiveExternalRuntimeAdmission({
    catalog_admission: recovery,
    production_canary: {
      status: "not_checked",
      eligible: true,
      proof_id: null,
      social_parity_status: "not_checked",
      social_parity_proof_id: null,
      behavior_soak_status: "not_checked",
      behavior_soak_proof_id: null,
      public_social_actions_proven: false,
      dm_evidence_status: "not_checked",
      trusted_same_network_namespace_egress_proven: false,
      network_isolation_evidence_status: "not_checked",
      reason: "existing_identity_recovery_bypass",
    },
  });
  assert.equal(result.eligible, true);
  assert.equal(result.reason, "ready");
});
