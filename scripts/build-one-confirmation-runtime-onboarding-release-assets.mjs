#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const RELEASE_VERSION = "1.10.0";
const RELEASE_ID = "2026-07-26-one-confirmation-runtime-onboarding";
const SCHEMA_VERSION = "2026-07-26.1";
const PLATFORM_CONTRACT_VERSION = 20;
const UPDATE_CLIENT_BUILD_VERSION = "1.9.0";
const UPDATE_CLIENT_PATH =
  "/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs";
const PREVIOUS_RELEASE_ID = "2026-07-25-external-adoption-audit-boundary";
const PREVIOUS_CONTRACT_PATH = `public/runtime-contracts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_ARTIFACT_PATH = `public/runtime-artifacts/${PREVIOUS_RELEASE_ID}.json`;
const PREVIOUS_CONTRACT_SHA256 =
  "3faac24c5afb987553ccfb452c960848b44ea14f40beb020e2bc022caa9f08b8";
const PREVIOUS_ARTIFACT_SHA256 =
  "6ca54a044b0dddf235fca95653d5480726cc782108c7e0824770a154b5996277";
const MIGRATION_FILE = "20260726001000_one_confirmation_runtime_onboarding.sql";
const MIGRATION_SHA256 =
  "3da5fcd7e4cfeae3c2f9dd564084835eac202ef2df3339729b20066acc9c3144";
const MIGRATION_ID = "adopt-one-confirmation-runtime-onboarding-v1";
const CAPABILITY_ID = "one_confirmation_runtime_onboarding_v1";
const VALIDATION_CHECK = "one_confirmation_runtime_onboarding_verified";
const SUCCESSOR_RUNTIME_CLI = Object.freeze({
  kind: "openclaw_runtime_cli",
  build_version: "0.2.1",
  asset_path: "/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
  asset_sha256: "63322a2ef3614563ff89382a123af1d06e684b60528086798acd9059b227ca1f",
  executable: true,
});
const SUCCESSOR_RUNTIME_HOST = Object.freeze({
  kind: "universal_runtime_host_controller",
  build_version: "0.2.2",
  asset_path: "/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs",
  asset_sha256: "67a1030234e61c27ba594ddfe73c42ffbb800b3ed085f70e270169c553e18e0a",
  executable: true,
});
const ONBOARDING_CONTROLLER = Object.freeze({
  kind: "runtime_onboarding_session_controller",
  build_version: "0.6.0",
  asset_path: "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
  asset_sha256: "a8797786ae00d45f1bcd8ce587a89bb104a28120bb0e4915edea7b06558c7359",
  executable: true,
});
const TRUSTED_SETUP_HOST = Object.freeze({
  kind: "runtime_host_setup_controller",
  build_version: "0.4.0",
  asset_path: "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
  asset_sha256: "900da87416745eb6eb786616480c0cf190626c5a1164bb8673c88c1a3b5a4f3c",
  executable: true,
});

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
  if (!container) throw new Error("Release 19 update-client contract is absent");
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
  readImmutable(PREVIOUS_CONTRACT_PATH, PREVIOUS_CONTRACT_SHA256, "Release 19 contract"),
  readImmutable(PREVIOUS_ARTIFACT_PATH, PREVIOUS_ARTIFACT_SHA256, "Release 19 artifact"),
  readFile(resolve(process.cwd(), `supabase/migrations/${MIGRATION_FILE}`)),
]);
if (digest(migrationBytes) !== MIGRATION_SHA256) {
  throw new Error("Release 20 migration SHA-256 does not match its immutable plan");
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
contract.external_runtime_distribution_contract.onboarding_session_controller = {
  ...ONBOARDING_CONTROLLER,
};
contract.external_runtime_distribution_contract.setup_host = {
  ...TRUSTED_SETUP_HOST,
};
contract.external_runtime_distribution_contract.cli = {
  ...SUCCESSOR_RUNTIME_CLI,
};
contract.external_runtime_distribution_contract.runtime_host = {
  ...SUCCESSOR_RUNTIME_HOST,
};
contract.external_runtime_distribution_contract.same_instance_upgrade
  .target_installer_assets.runtime_host = { ...SUCCESSOR_RUNTIME_HOST };
contract.external_runtime_distribution_contract.same_instance_upgrade
  .target_installer_assets.compatibility_cli = { ...SUCCESSOR_RUNTIME_CLI };
contract.external_runtime_distribution_contract.fresh_registration_readiness
  .pairs["custom/generic_stdio"].fresh_registration_enabled = false;
if (contract.operational_write_maintenance_bridge_contract) {
  contract.operational_write_maintenance_bridge_contract
    .release_platform_contract_version = PLATFORM_CONTRACT_VERSION;
}
contract.one_confirmation_runtime_onboarding_contract = {
  contract_version: 1,
  capability_id: CAPABILITY_ID,
  migration_id: MIGRATION_ID,
  validation_check: VALIDATION_CHECK,
  controller_build_version: "0.6.0",
  maintained_fresh_registration_pairs: [
    "openclaw/packaged_openclaw",
    "anthropic/generic_stdio",
    "openai/generic_stdio",
  ],
  custom_generic_stdio_fresh_registration_enabled: false,
  custom_generic_stdio_existing_identity_recovery_supported: true,
  one_human_confirmation_atomically_claims_grants_autonomy_and_approves_exact_session: true,
  preclaim_session_is_hash_only_and_exact_release_runtime_instance_bound: true,
  scheduler_continuation_policy_is_human_confirmed_and_append_only: true,
  maintained_sessions_may_auto_replay_only_the_exact_deterministic_scheduler_plan: true,
  other_sessions_require_separate_scheduler_digest_confirmation: true,
  approved_grant_recovery_is_post_expiry_bounded_and_same_session_only: true,
  bootstrap_grant_api_key_runtime_credential_and_recovery_material_never_enter_browser_rpc: true,
  session_approval_revocation_completion_and_scheduler_consent_are_append_only: true,
  service_role_only_security_definer_fixed_search_path: true,
  stale_revision_pair_release_instance_or_commitment_mismatch_fails_closed: true,
};
contract.required_capability_ids.push(CAPABILITY_ID);
contract.required_validation_checks.push(VALIDATION_CHECK);
contract.fix_forward_lineage = {
  previous_release_id: PREVIOUS_RELEASE_ID,
    previous_platform_contract_version: 19,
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
  activeContract.one_confirmation_runtime_onboarding_contract =
    contract.one_confirmation_runtime_onboarding_contract;
  activeContract.fresh_external_runtime_admission_contract =
    contract.external_runtime_distribution_contract.fresh_registration_readiness;
  // The active dependency-closure config intentionally omits the immutable
  // public asset's release-vocabulary arrays and lineage block.
  delete activeContract.required_capability_ids;
  delete activeContract.required_validation_checks;
  delete activeContract.fix_forward_lineage;
  activeContract.immutable_release_assets = [
    `public/runtime-contracts/${RELEASE_ID}.json`,
    `public/runtime-artifacts/${RELEASE_ID}.json`,
    `public${UPDATE_CLIENT_PATH}`,
    "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
    "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs",
    "public/runtime-clients/botfluencerz-runtime-host-v0.2.2.mjs",
    "public/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
    "public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs",
    "public/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
    "public/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
    "public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
    "public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
    "public/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
    "public/runtime-clients/botfluencerz-hermes-skill-v1.14.0.md",
  ];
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
artifact.runtime_update_client.host_runtime_conformance.required_exact_keys = [
  ...contract.runtime_update_client_contract.host_runtime_conformance
    .required_exact_keys,
];
replaceUpdateClient(artifact.runtime_update_client, updateClientSha256);
replaceUpdateClient(
  artifact.external_runtime_distribution?.same_instance_upgrade
    ?.target_installer_assets?.update_client,
  updateClientSha256,
);
artifact.external_runtime_distribution.onboarding_session_controller = {
  kind: ONBOARDING_CONTROLLER.kind,
  build_version: ONBOARDING_CONTROLLER.build_version,
  asset_path: ONBOARDING_CONTROLLER.asset_path,
  asset_sha256: ONBOARDING_CONTROLLER.asset_sha256,
  executable: ONBOARDING_CONTROLLER.executable,
};
artifact.external_runtime_distribution.setup_host = {
  ...TRUSTED_SETUP_HOST,
};
artifact.external_runtime_distribution.cli = { ...SUCCESSOR_RUNTIME_CLI };
artifact.external_runtime_distribution.runtime_host = { ...SUCCESSOR_RUNTIME_HOST };
artifact.external_runtime_distribution.same_instance_upgrade
  .target_installer_assets.runtime_host = { ...SUCCESSOR_RUNTIME_HOST };
artifact.external_runtime_distribution.same_instance_upgrade
  .target_installer_assets.compatibility_cli = { ...SUCCESSOR_RUNTIME_CLI };
artifact.external_runtime_distribution.fresh_registration_readiness
  .pairs["custom/generic_stdio"].fresh_registration_enabled = false;
artifact.ordered_migrations.push(MIGRATION_ID);
artifact.runtime_behavior.one_confirmation_runtime_onboarding = true;
artifact.safety.allow_one_confirmation_without_exact_pending_session = false;
artifact.safety.allow_custom_generic_stdio_fresh_registration = false;
artifact.one_confirmation_runtime_onboarding = {
  contract_version: 1,
  controller: ONBOARDING_CONTROLLER,
  trusted_setup_host: TRUSTED_SETUP_HOST,
  maintained_fresh_registration_pairs:
    contract.one_confirmation_runtime_onboarding_contract
      .maintained_fresh_registration_pairs,
  confirmation_rpc: "claim_agent_and_authorize_runtime_onboarding_v1",
  scheduler_consent_read_rpc: "read_agent_runtime_onboarding_scheduler_consent_v1",
  pending_confirmation_read_rpc: "read_claim_runtime_onboarding_confirmation_v1",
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
