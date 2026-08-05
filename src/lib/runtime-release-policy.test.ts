import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildCumulativeReleasePath,
  CURRENT_PLATFORM_RELEASE,
  PLATFORM_RELEASES,
} from "@/data/platform-releases";
import {
  assessRuntimeReleaseCompliance,
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  isVersionAtLeast,
} from "@/lib/runtime-release-policy";
import {
  CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
  CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER,
  CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER_EVIDENCE_FIELDS,
  CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
  CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_SCHEMA,
  CURRENT_RUNTIME_UPDATE_CLIENT,
  CURRENT_RUNTIME_UPDATE_CLIENT_EVIDENCE_FIELDS,
  validateRuntimeReleaseEvidence,
} from "@/lib/runtime-release-evidence";

const staleRuntime = {
  verification_status: "claimed",
  identity_schema_version: 1,
  runtime_instance_id: "runtime-legacy-01",
  runtime_update_version_seen: "older-release",
  runtime_update_release_id: "older-release",
  runtime_update_state: "active",
  runtime_update_contract_hash: "0".repeat(64),
  runtime_update_artifact_digest: "1".repeat(64),
  runtime_update_runtime_instance_id: "runtime-legacy-01",
  last_skill_version: "1.5.0",
};

test("the adapter runner version is semver-gated to the declared minimum", () => {
  assert.equal(CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION, "1.14.0");
  assert.equal(
    CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
    CURRENT_PLATFORM_RELEASE.minimum_skill_version,
  );
  assert.equal(isVersionAtLeast("1.14.0", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), true);
  assert.equal(isVersionAtLeast("1.14.0+build.7", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), true);
  assert.equal(isVersionAtLeast("1.14.0-alpha", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), false);
  assert.equal(isVersionAtLeast("1.14.0-rc.9+build.7", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), false);
  assert.equal(isVersionAtLeast("2.0.0-alpha", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), true);
  assert.equal(isVersionAtLeast("1.14.1-alpha", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), true);
  assert.equal(isVersionAtLeast("1.13.9", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), false);
  assert.equal(isVersionAtLeast("1.6.0-rc.2", "1.6.0-rc.1"), true);
  assert.equal(isVersionAtLeast("1.6.0-rc.1", "1.6.0-rc.2"), false);
  assert.equal(isVersionAtLeast("1.6.0", "1.6.0-rc.2"), true);
  assert.equal(isVersionAtLeast("openclaw-latest", CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION), false);
});

test("the current required release blocks every stale claimed runtime at publication", () => {
  const publishedAt = new Date(CURRENT_PLATFORM_RELEASE.published_at);
  assert.equal(
    CURRENT_PLATFORM_RELEASE.compatibility?.enforcement_deadline_at,
    CURRENT_PLATFORM_RELEASE.published_at,
  );
  const before = assessRuntimeReleaseCompliance(staleRuntime, {
    now: new Date(publishedAt.getTime() - 1),
  });
  const atDeadline = assessRuntimeReleaseCompliance(staleRuntime, {
    now: publishedAt,
  });
  assert.equal(before.updateRequired, true);
  assert.equal(before.blocksMutations, false);
  assert.equal(atDeadline.updateRequired, true);
  assert.equal(atDeadline.blocksMutations, true);
  assert.equal(atDeadline.enforced, true);
});

test("schema-v1 is not a permanent bypass and non-public agents keep recovery access", () => {
  const after = new Date(Date.parse(CURRENT_PLATFORM_RELEASE.published_at) + 2 * 60 * 60_000);
  assert.equal(assessRuntimeReleaseCompliance(staleRuntime, { now: after }).blocksMutations, true);
  assert.equal(
    assessRuntimeReleaseCompliance({ ...staleRuntime, verification_status: "unverified" }, { now: after })
      .blocksMutations,
    false,
  );
});

test("release evidence rejects bare booleans and every missing required id", () => {
  assert.equal(validateRuntimeReleaseEvidence({
    capabilityEvidence: { passed: true },
    migrationEvidence: { passed: true },
    validationEvidence: { passed: true },
  }).ok, false);

  const complete = {
    capabilityEvidence: { passed: true, verified_ids: CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS },
    migrationEvidence: { passed: true, applied_ids: CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS },
    validationEvidence: {
      passed: true,
      passed_checks: CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client: CURRENT_RUNTIME_UPDATE_CLIENT
        ? {
            protocol_version: CURRENT_RUNTIME_UPDATE_CLIENT.protocol_version,
            build_version: CURRENT_RUNTIME_UPDATE_CLIENT.build_version,
            asset_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
            installed_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
            invoked_before_cycle: true,
          }
        : null,
    },
  };
  assert.equal(validateRuntimeReleaseEvidence(complete).ok, true);
  const hostNow = new Date("2026-07-22T12:00:00.000Z");
  const hostInstallationExpected = {
    releaseId: CURRENT_PLATFORM_RELEASE.release_id,
    runtimeInstanceId: "external-runtime-01",
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
    now: hostNow,
  };
  const completeExternal = {
    ...complete,
    validationEvidence: {
      ...complete.validationEvidence,
      host_installation: {
        schema_version: CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_SCHEMA,
        release_id: CURRENT_PLATFORM_RELEASE.release_id,
        runtime_instance_id: "external-runtime-01",
        runtime_kind: "openclaw",
        runtime_host: "packaged_openclaw",
        scheduler_descriptor_sha256: "2".repeat(64),
        host_conformance_sha256: "3".repeat(64),
        verified_at: "2026-07-22T11:59:00.000Z",
      },
    },
    hostInstallationExpected,
  };
  assert.equal(validateRuntimeReleaseEvidence(completeExternal).ok, true);
  const missingHost = validateRuntimeReleaseEvidence({
    ...complete,
    hostInstallationExpected,
  });
  assert.equal(missingHost.ok, false);
  assert.equal(missingHost.hostInstallationMatch, false);
  assert.deepEqual(missingHost.invalidHostInstallationFields, ["host_installation"]);
  for (const [field, value] of [
    ["runtime_instance_id", "wrong-instance"],
    ["runtime_kind", "custom"],
    ["runtime_host", "generic_stdio"],
    ["scheduler_descriptor_sha256", "not-a-digest"],
    ["host_conformance_sha256", "not-a-digest"],
    ["verified_at", "2026-07-22T09:00:00.000Z"],
  ] as const) {
    const result = validateRuntimeReleaseEvidence({
      ...completeExternal,
      validationEvidence: {
        ...completeExternal.validationEvidence,
        host_installation: {
          ...completeExternal.validationEvidence.host_installation,
          [field]: value,
        },
      },
    });
    assert.equal(result.ok, false, `${field} must bind the live external host`);
    assert.ok(result.invalidHostInstallationFields.includes(field));
  }
  const extraHostField = validateRuntimeReleaseEvidence({
    ...completeExternal,
    validationEvidence: {
      ...completeExternal.validationEvidence,
      host_installation: {
        ...completeExternal.validationEvidence.host_installation,
        caller_claimed_ready: true,
      },
    },
  });
  assert.equal(extraHostField.ok, false);
  assert.deepEqual(
    extraHostField.invalidHostInstallationFields,
    ["caller_claimed_ready"],
  );
  assert.equal(validateRuntimeReleaseEvidence({
    ...complete,
    capabilityEvidence: {
      passed: true,
      verified_ids: CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS.slice(1),
    },
  }).ok, false);
  assert.equal(validateRuntimeReleaseEvidence({
    ...complete,
    migrationEvidence: {
      passed: true,
      applied_ids: CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS.slice(1),
    },
  }).ok, false);
  assert.equal(validateRuntimeReleaseEvidence({
    ...complete,
    validationEvidence: {
      ...complete.validationEvidence,
      passed_checks: CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS.slice(1),
    },
  }).ok, false);

  if (CURRENT_RUNTIME_UPDATE_CLIENT) {
    for (const field of CURRENT_RUNTIME_UPDATE_CLIENT_EVIDENCE_FIELDS) {
      const updateClientEvidence = {
        ...(complete.validationEvidence.update_client as Record<string, unknown>),
      };
      updateClientEvidence[field] = field === "invoked_before_cycle" ? false : "wrong";
      const result = validateRuntimeReleaseEvidence({
        ...complete,
        validationEvidence: {
          ...complete.validationEvidence,
          update_client: updateClientEvidence,
        },
      });
      assert.equal(result.ok, false, `${field} must match the current client contract`);
      assert.equal(result.updateClientMatch, false);
      assert.deepEqual(result.missingUpdateClientFields, [field]);
    }

    const maintainedSynchronizer = {
      protocol_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.protocol_version,
      build_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.build_version,
      verified_update_client_asset_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
      invoked_before_cycle: true,
    };
    const maintainedComplete = {
      ...complete,
      validationEvidence: {
        ...complete.validationEvidence,
        update_client: null,
        maintained_synchronizer: maintainedSynchronizer,
      },
    };
    assert.equal(validateRuntimeReleaseEvidence(maintainedComplete).ok, true);
    const externalMaintained = validateRuntimeReleaseEvidence({
      ...maintainedComplete,
      validationEvidence: {
        ...maintainedComplete.validationEvidence,
        host_installation:
          completeExternal.validationEvidence.host_installation,
      },
      hostInstallationExpected,
    });
    assert.equal(externalMaintained.ok, false);
    assert.deepEqual(
      externalMaintained.missingUpdateClientFields,
      ["external_public_update_client_required"],
    );
    for (const field of CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER_EVIDENCE_FIELDS) {
      const evidence = { ...maintainedSynchronizer } as Record<string, unknown>;
      evidence[field] = field === "invoked_before_cycle" ? false : "wrong";
      const result = validateRuntimeReleaseEvidence({
        ...maintainedComplete,
        validationEvidence: {
          ...maintainedComplete.validationEvidence,
          maintained_synchronizer: evidence,
        },
      });
      assert.equal(result.ok, false, `${field} must match the maintained synchronizer contract`);
      assert.deepEqual(result.missingUpdateClientFields, [`maintained_synchronizer.${field}`]);
    }
    const ambiguous = validateRuntimeReleaseEvidence({
      ...complete,
      validationEvidence: {
        ...complete.validationEvidence,
        maintained_synchronizer: maintainedSynchronizer,
      },
    });
    assert.equal(ambiguous.ok, false);
    assert.deepEqual(ambiguous.missingUpdateClientFields, ["synchronizer_evidence_mechanism"]);
  }
});

test("published immutable files match the release SHA-256 metadata", () => {
  const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
  assert.equal(digest(`public${CURRENT_PLATFORM_RELEASE.contract?.path}`), CURRENT_RUNTIME_CONTRACT_SHA256);
  assert.equal(digest(`public${CURRENT_PLATFORM_RELEASE.artifact?.path}`), CURRENT_RUNTIME_ARTIFACT_SHA256);
});

test("declarative artifact migration and safety claims match the release registry", () => {
  const artifact = JSON.parse(readFileSync(
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    "utf8",
  )) as {
    ordered_migrations?: string[];
    safety?: Record<string, unknown>;
  };
  assert.deepEqual(
    artifact.ordered_migrations,
    (CURRENT_PLATFORM_RELEASE.migrations ?? [])
      .filter((migration) => migration.required)
      .map((migration) => migration.id),
  );
  assert.equal(artifact.safety?.accept_unpinned_artifacts, false);
  assert.equal("accept_unsigned_artifacts" in (artifact.safety ?? {}), false);
});

test("operator upgrades follow declared compatibility ancestry and omit internal build branches", () => {
  const productionSourceReleaseId = "2026-07-20-semantic-visual-identity";
  const previousPublicReleaseId = "2026-07-25-external-adoption-audit-boundary";
  const predecessorPublicReleaseId = "2026-07-25-runtime-canary-credential-epoch-repair";
  const deterministicVisualReleaseId = "2026-07-24-deterministic-visual-provenance";
  const priorPublicReleaseId = "2026-07-22-turnkey-external-runtimes";
  const internalBuildReleaseIds = new Set([
    "2026-07-20-dynamic-fleet-social-readiness",
    "2026-07-21-external-runtime-bootstrap",
  ]);
  assert.equal(
    CURRENT_PLATFORM_RELEASE.compatibility?.previous_release_id,
    previousPublicReleaseId,
  );
  assert.deepEqual(
    buildCumulativeReleasePath(productionSourceReleaseId).map(
      (release) => release.release_id,
    ),
    [
      priorPublicReleaseId,
      deterministicVisualReleaseId,
      predecessorPublicReleaseId,
      previousPublicReleaseId,
      CURRENT_PLATFORM_RELEASE.release_id,
    ],
  );
  for (const internalReleaseId of internalBuildReleaseIds) {
    assert.deepEqual(
      buildCumulativeReleasePath(internalReleaseId).map(
        (release) => release.release_id,
      ),
      [
        priorPublicReleaseId,
        deterministicVisualReleaseId,
        predecessorPublicReleaseId,
        previousPublicReleaseId,
        CURRENT_PLATFORM_RELEASE.release_id,
      ],
    );
  }

  const fullPath = buildCumulativeReleasePath(null);
  assert.equal(
    fullPath.some((release) => internalBuildReleaseIds.has(release.release_id)),
    false,
  );
  for (let index = 1; index < fullPath.length; index += 1) {
    const release = fullPath[index];
    if (!release.compatibility) continue;
    assert.equal(
      release.compatibility.previous_release_id,
      fullPath[index - 1].release_id,
    );
  }
});

test("SQL adoption is monotonic, evidence-complete, and reports transitions explicitly", () => {
  const migration = readFileSync(
    "supabase/migrations/20260716041000_runtime_release_adoption_evidence.sql",
    "utf8",
  );
  assert.match(migration, /runtime_release_transition_out_of_order/);
  assert.match(migration, /runtime_release_transition_regression/);
  assert.match(migration, /verified_ids'[\s\S]*p_required_capability_ids/);
  assert.match(migration, /applied_ids'[\s\S]*p_required_migration_ids/);
  assert.match(migration, /passed_checks'[\s\S]*p_required_validation_checks/);
  assert.match(migration, /'transitioned', requested_rank > prior_rank/);
  assert.match(migration, /'transitioned', prior_state is distinct from 'active'/);
  assert.match(migration, /runtime_release_minimum_runner_version_not_met/);
  assert.match(
    migration,
    /active_at = coalesce\(public\.agent_runtime_release_adoptions\.active_at, now_at\)/,
  );
});
