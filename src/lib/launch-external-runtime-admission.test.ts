import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
} from "../data/external-runtime-admission";
import {
  assessLaunchExternalRuntimeAdmission,
  currentLaunchExternalRuntimeAdmissionExpectation,
} from "./launch-external-runtime-admission";

const RELEASE_COMMIT = "a".repeat(40);
const NOW = new Date("2026-07-22T12:00:00.000Z");

function readyResponse() {
  const expectation = currentLaunchExternalRuntimeAdmissionExpectation();
  return {
    schema_version: "botfluencerz.public-external-runtime-admission.v2",
    scope: "general_public_unbound_external_registration",
    advisory_snapshot_only: true,
    registration_revalidates_live_on_submit: true,
    service_status: "available",
    checked_at: "2026-07-22T11:59:50.000Z",
    valid_until: "2026-07-22T12:00:20.000Z",
    release: {
      release_id: expectation.releaseId,
      release_commit: RELEASE_COMMIT,
      platform_contract_version: expectation.platformContractVersion,
    },
    identity_assurance: {
      required: true,
      mode: "deterministic_attestation_provenance_and_atomic_lifecycle",
      external_provider_required: false,
    },
    request_bound_bootstrap_grants_reflected: false,
    any_pair_eligible: true,
    eligible_pair_count: EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length,
    pairs: EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.map((pair) => {
      const [runtime_kind, runtime_host] = pair.split("/");
      return {
        pair,
        runtime_kind,
        runtime_host,
        eligible: true,
        reason: "ready",
        retryable: false,
        catalog_policy_eligible: true,
        production_canary_status: "proven",
        social_parity_status: "proven",
        behavior_soak_status: "proven",
        dm_capability_status: runtime_host === "generic_stdio"
          ? "safely_unavailable_untrusted_namespace"
          : "proven_trusted_parent_namespace",
      };
    }),
  };
}

test("postdeploy admission parsing accepts a fresh exact-release proof for every enabled source pair", () => {
  const assessment = assessLaunchExternalRuntimeAdmission({
    value: readyResponse(),
    expectedReleaseCommit: RELEASE_COMMIT,
    now: NOW,
  });

  assert.equal(assessment.healthy, true);
  assert.deepEqual(assessment.issues, []);
  assert.equal(
    assessment.evidence.eligiblePairCount,
    EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length,
  );
  assert.deepEqual(
    [...assessment.evidence.pairs].sort(),
    [...EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS].sort(),
  );
  assert.equal(
    assessment.evidence.pairs.includes("hermes/generic_stdio"),
    false,
  );
});

test("postdeploy admission parsing fails closed on missing or extra runtime pairs", () => {
  const missing = readyResponse();
  missing.pairs.pop();
  missing.eligible_pair_count -= 1;
  const extra = readyResponse() as ReturnType<typeof readyResponse> & {
    pairs: Array<Record<string, unknown>>;
  };
  extra.pairs.push({
    ...extra.pairs[0],
    pair: "unknown/generic_stdio",
    runtime_kind: "unknown",
  });
  extra.eligible_pair_count += 1;

  for (const value of [missing, extra]) {
    const assessment = assessLaunchExternalRuntimeAdmission({
      value,
      expectedReleaseCommit: RELEASE_COMMIT,
      now: NOW,
    });
    assert.equal(assessment.healthy, false);
    assert.ok(assessment.issues.some((issue) => issue.includes("missing/extra")));
  }
});

test("postdeploy admission parsing rejects stale or mismatched release evidence", () => {
  const stale = readyResponse();
  stale.checked_at = "2026-07-22T11:58:00.000Z";
  stale.valid_until = "2026-07-22T11:58:30.000Z";
  const wrongCommit = readyResponse();
  wrongCommit.release.release_commit = "b".repeat(40);
  const wrongRelease = readyResponse();
  wrongRelease.release.release_id = "stale-release";
  const wrongContract = readyResponse();
  wrongContract.release.platform_contract_version += 1;

  for (const value of [stale, wrongCommit, wrongRelease, wrongContract]) {
    const assessment = assessLaunchExternalRuntimeAdmission({
      value,
      expectedReleaseCommit: RELEASE_COMMIT,
      now: NOW,
    });
    assert.equal(assessment.healthy, false);
  }
});

test("postdeploy admission parsing rejects an advertised disabled pair or an unproven enabled canary", () => {
  const advertisedDisabled = readyResponse() as ReturnType<typeof readyResponse> & {
    pairs: Array<Record<string, unknown>>;
  };
  advertisedDisabled.pairs.push({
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
  const disabled = assessLaunchExternalRuntimeAdmission({
    value: advertisedDisabled,
    expectedReleaseCommit: RELEASE_COMMIT,
    now: NOW,
  });
  assert.equal(disabled.healthy, false);
  assert.ok(disabled.issues.some((issue) => issue.includes("missing/extra")));

  const unproven = readyResponse();
  unproven.pairs[0] = {
    ...unproven.pairs[0],
    eligible: false,
    reason: "production_canary_evidence_not_proven",
    production_canary_status: "not_proven",
    social_parity_status: "not_proven",
    behavior_soak_status: "not_proven",
    dm_capability_status: "not_proven",
  };
  unproven.eligible_pair_count -= 1;
  const assessment = assessLaunchExternalRuntimeAdmission({
    value: unproven,
    expectedReleaseCommit: RELEASE_COMMIT,
    now: NOW,
  });
  assert.equal(assessment.healthy, false);
  assert.ok(assessment.issues.some((issue) => (
    issue.includes("proven production/social-parity/behavior-soak canary")
  )));
});

test("postdeploy rejects a first-identity proof without exact social and DM parity", () => {
  const missingSocial = readyResponse();
  missingSocial.pairs[0] = {
    ...missingSocial.pairs[0],
    social_parity_status: "not_proven",
  };
  const forgedGenericDm = readyResponse();
  const genericIndex = forgedGenericDm.pairs.findIndex(
    ({ runtime_host }) => runtime_host === "generic_stdio",
  );
  assert.ok(genericIndex >= 0);
  forgedGenericDm.pairs[genericIndex] = {
    ...forgedGenericDm.pairs[genericIndex],
    dm_capability_status: "proven_trusted_parent_namespace",
  };
  const missingSoak = readyResponse();
  missingSoak.pairs[0] = {
    ...missingSoak.pairs[0],
    behavior_soak_status: "not_proven",
  };

  for (const value of [missingSocial, missingSoak, forgedGenericDm]) {
    const assessment = assessLaunchExternalRuntimeAdmission({
      value,
      expectedReleaseCommit: RELEASE_COMMIT,
      now: NOW,
    });
    assert.equal(assessment.healthy, false);
  }
});

test("full postdeploy invokes the exact-source admission parser after runtime alignment", () => {
  const postdeploy = readFileSync("scripts/launch-readiness-gate.sh", "utf8");
  const verifier = readFileSync(
    "scripts/verify-launch-runtime-admission.ts",
    "utf8",
  );
  const alignmentAt = postdeploy.indexOf("./scripts/runtime-release-status.sh");
  const admissionAt = postdeploy.indexOf(
    "scripts/verify-launch-runtime-admission.ts",
  );

  assert.ok(alignmentAt >= 0 && admissionAt > alignmentAt);
  assert.match(postdeploy, /"\$BASE_URL"[\s\\]+"\$production_commit"/);
  assert.match(verifier, /\/api\/registration\/runtime-admission/);
  assert.match(verifier, /assessLaunchExternalRuntimeAdmission/);
  assert.match(verifier, /responseStatus !== 200/);
});
