import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const current = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.8.0.mjs",
)).href);
const legacy = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.7.0.mjs",
)).href);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function manifest(contract, artifact, contractBytes, artifactBytes) {
  const updater = contract.runtime_update_client_contract;
  return {
    releaseId: contract.release_id,
    contractPath: artifact.contract_path,
    contractSha256: digest(contractBytes),
    artifactPath: `/runtime-artifacts/${artifact.release_id}.json`,
    artifactSha256: digest(artifactBytes),
    minimumSkillVersion: contract.minimum_skill_version,
    minimumRunnerVersion: artifact.compatibility.minimum_runner_version,
    contractVersion: contract.platform_contract_version,
    minimumContractVersion: artifact.compatibility.minimum_platform_contract_version,
    maximumContractVersion: artifact.compatibility.maximum_platform_contract_version,
    capabilityIds: contract.required_capability_ids,
    migrationIds: artifact.ordered_migrations,
    validationChecks: contract.required_validation_checks,
    updateClient: {
      protocolVersion: updater.protocol_version,
      buildVersion: updater.build_version,
      assetPath: updater.asset_path,
      assetSha256: updater.asset_sha256,
    },
  };
}

test("v1.8 adds only the contract-19 audit-boundary vocabulary", () => {
  assert.equal(current.CLIENT_PROTOCOL_VERSION, legacy.CLIENT_PROTOCOL_VERSION);
  assert.equal(current.CLIENT_BUILD_VERSION, "1.8.0");
  assert.equal(current.SUPPORTED_PLATFORM_CONTRACT_MAX, 19);
  assert.equal(legacy.SUPPORTED_PLATFORM_CONTRACT_MAX, 18);
  assert.ok(current.KNOWN_CAPABILITY_IDS.includes(
    "external_runtime_adoption_audit_boundary_v1",
  ));
  assert.ok(current.KNOWN_MIGRATION_IDS.includes(
    "add-external-runtime-adoption-audit-boundary-v1",
  ));
  assert.ok(current.KNOWN_VALIDATION_CHECKS.includes(
    "external_runtime_adoption_audit_boundary_verified",
  ));
  assert.equal(legacy.KNOWN_CAPABILITY_IDS.includes(
    "external_runtime_adoption_audit_boundary_v1",
  ), false);
});

test("v1.8 accepts exact contract-19 assets, while v1.7 fails closed", async () => {
  const contractBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-contracts/2026-07-25-external-adoption-audit-boundary.json",
  )));
  const artifactBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-artifacts/2026-07-25-external-adoption-audit-boundary.json",
  )));
  const contract = JSON.parse(new TextDecoder().decode(contractBytes));
  const artifact = JSON.parse(new TextDecoder().decode(artifactBytes));
  const releaseManifest = manifest(contract, artifact, contractBytes, artifactBytes);
  assert.doesNotThrow(() => current.validateReleaseAssets(
    releaseManifest,
    contractBytes,
    artifactBytes,
  ));
  assert.throws(
    () => legacy.validateReleaseAssets(
      releaseManifest,
      contractBytes,
      artifactBytes,
    ),
    (error) => error?.code === "release_vocabulary_unsupported"
      || error?.code === "contract_version_unsupported"
      || error?.code === "asset_semantics_unsupported",
  );

  const drifted = structuredClone(contract);
  drifted.external_runtime_adoption_audit_boundary_contract
    .source_table_direct_select_remains_denied_to_service_role = false;
  const driftedContractBytes = new TextEncoder().encode(
    `${JSON.stringify(drifted, null, 2)}\n`,
  );
  const driftedArtifact = structuredClone(artifact);
  driftedArtifact.contract_sha256 = digest(driftedContractBytes);
  const driftedArtifactBytes = new TextEncoder().encode(
    `${JSON.stringify(driftedArtifact, null, 2)}\n`,
  );
  assert.throws(
    () => current.validateReleaseAssets(
      manifest(drifted, driftedArtifact, driftedContractBytes, driftedArtifactBytes),
      driftedContractBytes,
      driftedArtifactBytes,
    ),
    (error) => error?.code === "asset_semantics_unsupported",
  );
});
