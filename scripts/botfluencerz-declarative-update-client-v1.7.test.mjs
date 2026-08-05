import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const client = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.7.0.mjs",
)).href);
const legacy = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs",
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

test("v1.7 adds only the contract-18 credential-epoch vocabulary", () => {
  assert.equal(client.CLIENT_PROTOCOL_VERSION, legacy.CLIENT_PROTOCOL_VERSION);
  assert.equal(client.CLIENT_BUILD_VERSION, "1.7.0");
  assert.equal(client.SUPPORTED_PLATFORM_CONTRACT_MAX, 18);
  assert.equal(legacy.CLIENT_BUILD_VERSION, "1.6.0");
  assert.equal(legacy.SUPPORTED_PLATFORM_CONTRACT_MAX, 17);
  assert.ok(client.KNOWN_CAPABILITY_IDS.includes(
    "external_runtime_canary_credential_epoch_repair_v1",
  ));
  assert.ok(client.KNOWN_MIGRATION_IDS.includes(
    "repair-external-runtime-canary-credential-epoch-v1",
  ));
  assert.ok(client.KNOWN_VALIDATION_CHECKS.includes(
    "external_runtime_canary_credential_epoch_repair_verified",
  ));
  assert.equal(legacy.KNOWN_CAPABILITY_IDS.includes(
    "external_runtime_canary_credential_epoch_repair_v1",
  ), false);
});

test("v1.7 accepts the exact immutable contract-18 assets and rejects drift", async () => {
  const contractBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-contracts/2026-07-25-runtime-canary-credential-epoch-repair.json",
  )));
  const artifactBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-artifacts/2026-07-25-runtime-canary-credential-epoch-repair.json",
  )));
  const contract = JSON.parse(new TextDecoder().decode(contractBytes));
  const artifact = JSON.parse(new TextDecoder().decode(artifactBytes));
  assert.doesNotThrow(() => client.validateReleaseAssets(
    manifest(contract, artifact, contractBytes, artifactBytes),
    contractBytes,
    artifactBytes,
  ));
  const drifted = structuredClone(contract);
  drifted.external_runtime_canary_credential_epoch_contract
    .agent_projection_fallback_allowed = true;
  const driftedContractBytes = new TextEncoder().encode(
    `${JSON.stringify(drifted, null, 2)}\n`,
  );
  const driftedArtifact = structuredClone(artifact);
  driftedArtifact.contract_sha256 = digest(driftedContractBytes);
  const driftedArtifactBytes = new TextEncoder().encode(
    `${JSON.stringify(driftedArtifact, null, 2)}\n`,
  );
  assert.throws(
    () => client.validateReleaseAssets(
      manifest(
        drifted,
        driftedArtifact,
        driftedContractBytes,
        driftedArtifactBytes,
      ),
      driftedContractBytes,
      driftedArtifactBytes,
    ),
    (error) => error?.code === "asset_semantics_unsupported",
  );
});
