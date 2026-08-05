#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const RELEASE_VERSION = "1.9.2";
const RELEASE_ID = "2026-07-25-external-adoption-audit-boundary";
const SCHEMA_VERSION = "2026-07-25.2";
const PLATFORM_CONTRACT_VERSION = 19;
const UPDATE_CLIENT_BUILD_VERSION = "1.8.0";
const UPDATE_CLIENT_PATH =
  "/runtime-clients/botfluencerz-declarative-update-client-v1.8.0.mjs";
const PREVIOUS_RELEASE_ID = "2026-07-25-runtime-canary-credential-epoch-repair";
const PREVIOUS_CONTRACT_PATH = `public/runtime-contracts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_ARTIFACT_PATH = `public/runtime-artifacts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_CONTRACT_SHA256 =
  "67f186b078af3ae46b205c7aab7c9f50f3a55972af6ef60caf2f833724ac7fa7";
const PREVIOUS_ARTIFACT_SHA256 =
  "76944b089b03e39919f6b027bd285a65c04805e0d3c927b376cc1f15e0cef2bf";
const MIGRATION_FILE = "20260725010000_external_runtime_adoption_audit_boundary.sql";
const MIGRATION_SHA256 =
  "c9f1367289bc0efce64244fb9f24143bd69dd89bab1905f484123c9a3eebc3da";
const MIGRATION_ID = "add-external-runtime-adoption-audit-boundary-v1";
const CAPABILITY_ID = "external_runtime_adoption_audit_boundary_v1";
const VALIDATION_CHECK = "external_runtime_adoption_audit_boundary_verified";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
function exactSha256(value, label) {
  if (!value || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${label} must be an exact lowercase SHA-256`);
  }
  return value;
}
function replaceUpdateClient(container, sha256) {
  if (!container) throw new Error("Release 18 update-client contract is absent");
  container.build_version = UPDATE_CLIENT_BUILD_VERSION;
  if ("asset_path" in container) container.asset_path = UPDATE_CLIENT_PATH;
  if ("path" in container) container.path = UPDATE_CLIENT_PATH;
  if ("asset_sha256" in container) container.asset_sha256 = sha256;
  if ("sha256" in container) container.sha256 = sha256;
}
async function readImmutable(path, expected, label) {
  const bytes = await readFile(resolve(process.cwd(), path));
  const actual = digest(bytes);
  if (actual !== expected) {
    throw new Error(`${label} immutable SHA-256 mismatch: expected ${expected}; got ${actual}`);
  }
  return JSON.parse(bytes.toString("utf8"));
}

const outputDirectory = option("--output-directory") ?? "public";
const activeContractPath = option("--active-contract-path");
const updateClientSha256 = exactSha256(
  option("--update-client-sha256"),
  "Update client SHA-256",
);
const [previousContract, previousArtifact, migrationBytes] = await Promise.all([
  readImmutable(PREVIOUS_CONTRACT_PATH, PREVIOUS_CONTRACT_SHA256, "Release 18 contract"),
  readImmutable(PREVIOUS_ARTIFACT_PATH, PREVIOUS_ARTIFACT_SHA256, "Release 18 artifact"),
  readFile(resolve(process.cwd(), `supabase/migrations/${MIGRATION_FILE}`)),
]);
if (digest(migrationBytes) !== MIGRATION_SHA256) {
  throw new Error("Release 19 migration SHA-256 does not match its immutable plan");
}

const contract = structuredClone(previousContract);
contract.schema_version = SCHEMA_VERSION;
contract.platform_contract_version = PLATFORM_CONTRACT_VERSION;
contract.release_id = RELEASE_ID;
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
contract.external_runtime_adoption_audit_boundary_contract = {
  contract_version: 1,
  capability_id: CAPABILITY_ID,
  migration_id: MIGRATION_ID,
  validation_check: VALIDATION_CHECK,
  source_table: "agent_runtime_cycle_attestation_consumptions",
  source_table_direct_select_remains_denied_to_service_role: true,
  read_function: "read_latest_external_runtime_candidate_cycle_v1",
  read_function_security: "service_role_only_security_definer_fixed_search_path",
  exact_agent_and_current_stable_runtime_instance_required: true,
  runtime_execution_authority_required: "external",
  disposition_required: "consider_candidate",
  empty_result: "json_null",
  returned_fields: [
    "agent_id",
    "runtime_instance_id",
    "disposition",
    "selected_candidate_id",
    "execution_authority_revision",
    "runtime_credential_revision",
    "consumed_at",
  ],
  attestation_hash_issued_at_expires_at_and_row_id_returned: false,
  anon_and_authenticated_execute_allowed: false,
  audit_uses_direct_private_table_select: false,
  diagnostic_errors_are_structured_bounded_and_omit_details_and_hints: true,
  public_open_runtime_semantics_unchanged: true,
  deterministic_provider_independent_identity_semantics_unchanged: true,
};
contract.required_capability_ids.push(CAPABILITY_ID);
contract.required_validation_checks.push(VALIDATION_CHECK);
contract.fix_forward_lineage = {
  previous_release_id: PREVIOUS_RELEASE_ID,
  previous_platform_contract_version: 18,
  previous_contract_sha256: PREVIOUS_CONTRACT_SHA256,
  previous_artifact_sha256: PREVIOUS_ARTIFACT_SHA256,
  migration_file: MIGRATION_FILE,
  migration_sha256: MIGRATION_SHA256,
  rollback_policy: "fix_forward_only",
};

const contractBytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`);
const contractSha256 = digest(contractBytes);

let activeContractBytes = null;
if (activeContractPath) {
  const activeContract = JSON.parse(
    await readFile(resolve(process.cwd(), activeContractPath), "utf8"),
  );
  activeContract.schema_version = 1;
  activeContract.platform_contract_version = PLATFORM_CONTRACT_VERSION;
  activeContract.release_id = RELEASE_ID;
  activeContract.operational_write_maintenance_bridge_contract
    .release_platform_contract_version = PLATFORM_CONTRACT_VERSION;
  activeContract.external_runtime_adoption_audit_boundary_contract =
    contract.external_runtime_adoption_audit_boundary_contract;
  // The active dependency-closure config intentionally omits the immutable
  // public asset's release-vocabulary arrays and lineage block.
  delete activeContract.required_capability_ids;
  delete activeContract.required_validation_checks;
  delete activeContract.fix_forward_lineage;
  activeContract.immutable_release_assets[0] =
    `public/runtime-contracts/${RELEASE_ID}.json`;
  activeContract.immutable_release_assets[1] =
    `public/runtime-artifacts/${RELEASE_ID}.json`;
  activeContract.immutable_release_assets[2] =
    `public${UPDATE_CLIENT_PATH}`;
  activeContract.runtime_schema_assets = [
    ...activeContract.runtime_schema_assets.filter(
      (path) => path !== `supabase/migrations/${MIGRATION_FILE}`,
    ),
    `supabase/migrations/${MIGRATION_FILE}`,
  ];
  activeContractBytes = Buffer.from(`${JSON.stringify(activeContract, null, 2)}\n`);
}

const artifact = structuredClone(previousArtifact);
artifact.schema_version = SCHEMA_VERSION;
artifact.release_id = RELEASE_ID;
artifact.contract_path = `/runtime-contracts/${RELEASE_ID}.json`;
artifact.contract_sha256 = contractSha256;
artifact.compatibility.maximum_platform_contract_version = PLATFORM_CONTRACT_VERSION;
artifact.compatibility.previous_release_id = PREVIOUS_RELEASE_ID;
replaceUpdateClient(artifact.runtime_update_client, updateClientSha256);
replaceUpdateClient(
  artifact.external_runtime_distribution?.same_instance_upgrade
    ?.target_installer_assets?.update_client,
  updateClientSha256,
);
artifact.ordered_migrations.push(MIGRATION_ID);
artifact.runtime_behavior.read_latest_candidate_cycle_via_service_only_bounded_rpc = true;
artifact.safety.allow_service_role_direct_cycle_consumption_table_select = false;
artifact.safety.allow_anonymous_or_authenticated_cycle_audit_rpc = false;
artifact.external_runtime_adoption_audit_boundary = {
  contract_version: 1,
  read_function: "read_latest_external_runtime_candidate_cycle_v1",
  exact_current_instance_bound: true,
  returned_fields: contract.external_runtime_adoption_audit_boundary_contract.returned_fields,
  omitted_sensitive_fields: ["id", "attestation_hash", "issued_at", "expires_at"],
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
  writeFile(resolve(outputDirectory, `runtime-contracts/${RELEASE_ID}.json`), contractBytes, { flag: "wx" }),
  writeFile(resolve(outputDirectory, `runtime-artifacts/${RELEASE_ID}.json`), artifactBytes, { flag: "wx" }),
  activeContractPath
    ? writeFile(resolve(process.cwd(), activeContractPath), activeContractBytes)
    : Promise.resolve(),
]);
process.stdout.write(`${JSON.stringify({
  version: RELEASE_VERSION,
  release_id: RELEASE_ID,
  contract_path: `/runtime-contracts/${RELEASE_ID}.json`,
  contract_sha256: contractSha256,
  artifact_path: `/runtime-artifacts/${RELEASE_ID}.json`,
  artifact_sha256: artifactSha256,
  update_client: contract.runtime_update_client_contract,
}, null, 2)}\n`);
