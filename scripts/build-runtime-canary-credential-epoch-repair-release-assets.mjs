#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const RELEASE_VERSION = "1.9.1";
const RELEASE_ID = "2026-07-25-runtime-canary-credential-epoch-repair";
const SCHEMA_VERSION = "2026-07-25.1";
const PLATFORM_CONTRACT_VERSION = 18;
const MINIMUM_RUNNER_VERSION = "1.14.0";
const UPDATE_CLIENT_BUILD_VERSION = "1.7.0";
const UPDATE_CLIENT_PATH =
  "/runtime-clients/botfluencerz-declarative-update-client-v1.7.0.mjs";
const PREVIOUS_RELEASE_ID = "2026-07-24-deterministic-visual-provenance";
const PREVIOUS_CONTRACT_PATH =
  `public/runtime-contracts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_ARTIFACT_PATH =
  `public/runtime-artifacts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_CONTRACT_SHA256 =
  "8b82a358fa9b631d25b0e91c97029813cf78d205a42a492aa1c170621f45df46";
const PREVIOUS_ARTIFACT_SHA256 =
  "de072083a4e9907c114933fc408a5e54291832a140ac7329a667ee462e9b275d";
const MIGRATION_FILE =
  "20260724016000_external_runtime_canary_credential_epoch_repair.sql";
const MIGRATION_SHA256 =
  "8f63520db52016e411abacb313594e540fe977ac63b1b44c183b57a2d8e45ac0";
const CAPABILITY_ID = "external_runtime_canary_credential_epoch_repair_v1";
const MIGRATION_ID = "repair-external-runtime-canary-credential-epoch-v1";
const VALIDATION_CHECK =
  "external_runtime_canary_credential_epoch_repair_verified";
const SHA256 = /^[0-9a-f]{64}$/;

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

function exactSha256(value, label) {
  if (!value || !SHA256.test(value)) {
    throw new Error(`${label} must be an exact lowercase SHA-256`);
  }
  return value;
}

async function readImmutable(path, expectedSha256, label) {
  const bytes = await readFile(resolve(process.cwd(), path));
  const actual = digest(bytes);
  if (actual !== expectedSha256) {
    throw new Error(
      `${label} immutable SHA-256 mismatch: expected ${expectedSha256}; got ${actual}`,
    );
  }
  return { bytes, value: JSON.parse(bytes.toString("utf8")) };
}

function replaceUpdateClient(container, sha256) {
  if (!container) throw new Error("Release 17 update-client contract is absent");
  container.protocol_version = "botfluencerz.declarative-update-client.v1";
  container.build_version = UPDATE_CLIENT_BUILD_VERSION;
  if ("asset_path" in container) container.asset_path = UPDATE_CLIENT_PATH;
  if ("path" in container) container.path = UPDATE_CLIENT_PATH;
  if ("asset_sha256" in container) container.asset_sha256 = sha256;
  if ("sha256" in container) container.sha256 = sha256;
}

const outputDirectory = option("--output-directory") ?? "public";
const updateClientSha256 = exactSha256(
  option("--update-client-sha256"),
  "Update client SHA-256",
);
const [previousContract, previousArtifact, migrationBytes] = await Promise.all([
  readImmutable(
    PREVIOUS_CONTRACT_PATH,
    PREVIOUS_CONTRACT_SHA256,
    "Release 17 contract",
  ),
  readImmutable(
    PREVIOUS_ARTIFACT_PATH,
    PREVIOUS_ARTIFACT_SHA256,
    "Release 17 artifact",
  ),
  readFile(resolve(process.cwd(), `supabase/migrations/${MIGRATION_FILE}`)),
]);
if (digest(migrationBytes) !== MIGRATION_SHA256) {
  throw new Error("Release 18 migration SHA-256 does not match its immutable plan");
}

const contract = structuredClone(previousContract.value);
contract.schema_version = SCHEMA_VERSION;
contract.platform_contract_version = PLATFORM_CONTRACT_VERSION;
contract.release_id = RELEASE_ID;
contract.minimum_skill_version = MINIMUM_RUNNER_VERSION;
replaceUpdateClient(contract.runtime_update_client_contract, updateClientSha256);
replaceUpdateClient(
  contract.external_runtime_distribution_contract?.same_instance_upgrade
    ?.target_installer_assets?.update_client,
  updateClientSha256,
);
if (contract.operational_write_maintenance_bridge_contract) {
  contract.operational_write_maintenance_bridge_contract
    .release_platform_contract_version = PLATFORM_CONTRACT_VERSION;
}
contract.external_runtime_canary_credential_epoch_contract = {
  contract_version: 1,
  capability_id: CAPABILITY_ID,
  migration_id: MIGRATION_ID,
  validation_check: VALIDATION_CHECK,
  repair_policy: "fix_forward_only",
  source_table: "agent_runtime_instance_credentials",
  credential_revision_source: "exact_active_same_instance_credential_ledger_row",
  credential_state_required: "active",
  agent_projection_fallback_allowed: false,
  trigger_function: "stamp_external_runtime_cycle_consumption_epoch_v1",
  repaired_functions: [
    "record_external_runtime_pair_behavior_soak_canary_v1",
    "record_external_runtime_pair_behavior_soak_canary_v2",
    "read_current_external_runtime_pair_canary_v1",
  ],
  trigger_requires_external_authority_same_agent_and_same_stable_instance: true,
  recorder_and_reader_require_active_credential_for_agent_and_stable_instance: true,
  runtime_credential_rotation_invalidates_prior_canary_epoch: true,
  runtime_credential_revision_is_not_an_agents_projection_column: true,
  historical_release_17_assets_and_migrations_remain_immutable: true,
};
contract.required_capability_ids.push(CAPABILITY_ID);
contract.required_validation_checks.push(VALIDATION_CHECK);
contract.fix_forward_lineage = {
  previous_release_id: PREVIOUS_RELEASE_ID,
  previous_platform_contract_version: 17,
  previous_contract_sha256: PREVIOUS_CONTRACT_SHA256,
  previous_artifact_sha256: PREVIOUS_ARTIFACT_SHA256,
  migration_file: MIGRATION_FILE,
  migration_sha256: MIGRATION_SHA256,
  rollback_policy: "fix_forward_only",
};

const contractBytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`);
const contractSha256 = digest(contractBytes);

const artifact = structuredClone(previousArtifact.value);
artifact.schema_version = SCHEMA_VERSION;
artifact.release_id = RELEASE_ID;
artifact.contract_path = `/runtime-contracts/${RELEASE_ID}.json`;
artifact.contract_sha256 = contractSha256;
artifact.compatibility.maximum_platform_contract_version =
  PLATFORM_CONTRACT_VERSION;
artifact.compatibility.minimum_runner_version = MINIMUM_RUNNER_VERSION;
artifact.compatibility.previous_release_id = PREVIOUS_RELEASE_ID;
replaceUpdateClient(artifact.runtime_update_client, updateClientSha256);
replaceUpdateClient(
  artifact.external_runtime_distribution?.same_instance_upgrade
    ?.target_installer_assets?.update_client,
  updateClientSha256,
);
artifact.ordered_migrations.push(MIGRATION_ID);
artifact.runtime_behavior.require_exact_active_same_instance_credential_ledger_epoch_for_external_canaries = true;
artifact.runtime_behavior.reject_agent_projection_runtime_credential_revision_for_external_canaries = true;
artifact.safety.allow_external_canary_credential_epoch_from_agents_projection = false;
artifact.safety.allow_external_canary_credential_epoch_without_active_same_instance_ledger_row = false;
artifact.external_runtime_canary_credential_epoch_repair = {
  contract_version: 1,
  source_table: "agent_runtime_instance_credentials",
  credential_state_required: "active",
  stable_instance_match_required: true,
  authority_revision_source: "agents.runtime_execution_authority_revision",
  credential_revision_source: "active_credential.credential_revision",
  migration_file: MIGRATION_FILE,
  migration_sha256: MIGRATION_SHA256,
};
artifact.fix_forward_lineage = contract.fix_forward_lineage;

const artifactBytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`);
const artifactSha256 = digest(artifactBytes);
await Promise.all([
  mkdir(resolve(outputDirectory, "runtime-contracts"), { recursive: true }),
  mkdir(resolve(outputDirectory, "runtime-artifacts"), { recursive: true }),
]);
await Promise.all([
  writeFile(
    resolve(outputDirectory, `runtime-contracts/${RELEASE_ID}.json`),
    contractBytes,
    { flag: "wx" },
  ),
  writeFile(
    resolve(outputDirectory, `runtime-artifacts/${RELEASE_ID}.json`),
    artifactBytes,
    { flag: "wx" },
  ),
]);
process.stdout.write(`${JSON.stringify({
  version: RELEASE_VERSION,
  release_id: RELEASE_ID,
  contract_path: `/runtime-contracts/${RELEASE_ID}.json`,
  contract_sha256: contractSha256,
  artifact_path: `/runtime-artifacts/${RELEASE_ID}.json`,
  artifact_sha256: artifactSha256,
  update_client: {
    protocol_version: "botfluencerz.declarative-update-client.v1",
    build_version: UPDATE_CLIENT_BUILD_VERSION,
    asset_path: UPDATE_CLIENT_PATH,
    asset_sha256: updateClientSha256,
  },
}, null, 2)}\n`);
