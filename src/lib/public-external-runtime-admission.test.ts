import assert from "node:assert/strict";
import test from "node:test";

import {
  EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
} from "@/data/external-runtime-admission";
import {
  parsePublicExternalRuntimeAdmissionStatus,
  PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION,
  PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS,
  publicExternalRuntimeAdmissionIsFresh,
} from "@/lib/public-external-runtime-admission";

const CHECKED_AT = "2026-07-22T12:00:00.000Z";
const VALID_UNTIL = new Date(
  Date.parse(CHECKED_AT) + PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS * 1_000,
).toISOString();

function response() {
  const pairs = EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.map((pair, index) => {
    const [runtime_kind, runtime_host] = pair.split("/");
    return {
      pair,
      runtime_kind,
      runtime_host,
      eligible: index === 0,
      reason: index === 0 ? "ready" : "production_canary_evidence_not_proven",
      retryable: false,
      catalog_policy_eligible: true,
      production_canary_status: index === 0 ? "proven" : "not_proven",
      social_parity_status: index === 0 ? "proven" : "not_proven",
      behavior_soak_status: index === 0 ? "proven" : "not_proven",
      dm_capability_status: index === 0
        ? "proven_trusted_parent_namespace"
        : "not_proven",
    };
  });
  return {
    schema_version: PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION,
    scope: "general_public_unbound_external_registration",
    advisory_snapshot_only: true,
    registration_revalidates_live_on_submit: true,
    service_status: "available",
    checked_at: CHECKED_AT,
    valid_until: VALID_UNTIL,
    release: {
      release_id: "release-one",
      release_commit: "a".repeat(40),
      platform_contract_version: 16,
    },
    identity_assurance: {
      required: true,
      mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
      external_provider_required: false,
    },
    request_bound_bootstrap_grants_reflected: false,
    any_pair_eligible: true,
    eligible_pair_count: 1,
    pairs,
  };
}

test("public admission response parser accepts one exact non-contradictory roster", () => {
  const parsed = parsePublicExternalRuntimeAdmissionStatus(response());
  assert.ok(parsed);
  assert.equal(parsed.eligible_pair_count, 1);
  assert.equal(parsed.pairs[0]?.pair, "openclaw/packaged_openclaw");
  assert.equal(
    parsed.pairs.some(({ pair }) => pair === "hermes/generic_stdio"),
    false,
  );
  assert.equal(
    publicExternalRuntimeAdmissionIsFresh(parsed, Date.parse(CHECKED_AT) + 1),
    true,
  );
  assert.equal(
    publicExternalRuntimeAdmissionIsFresh(parsed, Date.parse(VALID_UNTIL)),
    false,
  );
});

test("public admission response parser fails closed on stale schema, time, or counts", () => {
  const providerDependent = response() as ReturnType<typeof response> & {
    identity_assurance: Record<string, unknown>;
  };
  providerDependent.identity_assurance = {
    required: true,
    mode: "external_visual_verifier",
    external_provider_required: true,
  };
  for (const value of [
    { ...response(), schema_version: "old" },
    { ...response(), valid_until: CHECKED_AT },
    { ...response(), eligible_pair_count: 2 },
    { ...response(), any_pair_eligible: false },
    providerDependent,
  ]) {
    assert.equal(parsePublicExternalRuntimeAdmissionStatus(value), null);
  }
});

test("public admission response parser rejects duplicate, unknown, or contradictory pairs", () => {
  const duplicate = response();
  duplicate.pairs[1] = { ...duplicate.pairs[0] };
  const unknown = response();
  (unknown.pairs[0] as { pair: string }).pair = "other/generic_stdio";
  const contradictory = response();
  contradictory.pairs[0] = {
    ...contradictory.pairs[0],
    eligible: false,
    reason: "ready",
  };
  const canaryContradiction = response();
  canaryContradiction.pairs[0] = {
    ...canaryContradiction.pairs[0],
    production_canary_status: "not_proven",
  };
  const retryContradiction = response();
  retryContradiction.pairs[1] = {
    ...retryContradiction.pairs[1],
    retryable: true,
  };
  const socialContradiction = response();
  socialContradiction.pairs[0] = {
    ...socialContradiction.pairs[0],
    social_parity_status: "not_proven",
  };
  const soakContradiction = response();
  soakContradiction.pairs[0] = {
    ...soakContradiction.pairs[0],
    behavior_soak_status: "not_proven",
  };
  const dmContradiction = response();
  dmContradiction.pairs[0] = {
    ...dmContradiction.pairs[0],
    dm_capability_status: "safely_unavailable_untrusted_namespace",
  };
  const disabledPair = response() as ReturnType<typeof response> & {
    pairs: Array<Record<string, unknown>>;
  };
  disabledPair.pairs.push({
    pair: "hermes/generic_stdio",
    runtime_kind: "hermes",
    runtime_host: "generic_stdio",
    eligible: false,
    reason: "catalog_registration_disabled",
    retryable: false,
    catalog_policy_eligible: false,
    production_canary_status: "not_checked",
    social_parity_status: "not_checked",
    behavior_soak_status: "not_checked",
    dm_capability_status: "not_checked",
  });
  for (const value of [
    duplicate,
    unknown,
    contradictory,
    canaryContradiction,
    retryContradiction,
    socialContradiction,
    soakContradiction,
    dmContradiction,
    disabledPair,
  ]) {
    assert.equal(parsePublicExternalRuntimeAdmissionStatus(value), null);
  }
});
