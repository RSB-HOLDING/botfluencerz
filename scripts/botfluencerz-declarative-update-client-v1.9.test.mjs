import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const current = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs",
)).href);
const legacy = await import(pathToFileURL(join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.8.0.mjs",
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

test("v1.9 adds only the contract-20 one-confirmation vocabulary", () => {
  assert.equal(current.CLIENT_PROTOCOL_VERSION, legacy.CLIENT_PROTOCOL_VERSION);
  assert.equal(current.CLIENT_BUILD_VERSION, "1.9.0");
  assert.equal(current.SUPPORTED_PLATFORM_CONTRACT_MAX, 20);
  assert.equal(legacy.SUPPORTED_PLATFORM_CONTRACT_MAX, 19);
  assert.ok(current.KNOWN_CAPABILITY_IDS.includes(
    "one_confirmation_runtime_onboarding_v1",
  ));
  assert.ok(current.KNOWN_MIGRATION_IDS.includes(
    "adopt-one-confirmation-runtime-onboarding-v1",
  ));
  assert.ok(current.KNOWN_VALIDATION_CHECKS.includes(
    "one_confirmation_runtime_onboarding_verified",
  ));
  assert.equal(legacy.KNOWN_CAPABILITY_IDS.includes(
    "one_confirmation_runtime_onboarding_v1",
  ), false);
  assert.equal(
    current.REQUIRED_ONBOARDING_SESSION_CONTROLLER_ASSET.sha256,
    "a8797786ae00d45f1bcd8ce587a89bb104a28120bb0e4915edea7b06558c7359",
  );
});

test("v1.9 admits every published declarative migration in cumulative paths", async () => {
  const source = await readFile(join(
    ROOT,
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs",
  ), "utf8");
  assert.match(
    source,
    /const KNOWN_CUMULATIVE_MIGRATION_IDS = new Set\(\[\s*\.\.\.KNOWN_MIGRATION_IDS,/,
  );
});

test("v1.9 accepts exact contract-20 assets, while v1.8 fails closed", async () => {
  const contractBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-contracts/2026-07-26-one-confirmation-runtime-onboarding.json",
  )));
  const artifactBytes = new Uint8Array(await readFile(join(
    ROOT,
    "public/runtime-artifacts/2026-07-26-one-confirmation-runtime-onboarding.json",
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
  drifted.one_confirmation_runtime_onboarding_contract
    .one_human_confirmation_atomically_claims_grants_autonomy_and_approves_exact_session = false;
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
