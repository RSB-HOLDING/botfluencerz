#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const RELEASE_ID = "2026-07-21-external-runtime-bootstrap";
const SCHEMA_VERSION = "2026-07-21.1";
const SKILL_VERSION = "1.12.0";
const CONTRACT_VERSION = 15;
const PRIOR_RELEASE_ID = "2026-07-20-dynamic-fleet-social-readiness";
const UPDATE_CLIENT_PATH = "/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs";
const CLI_PATH = "/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs";
const DATA_PLANE_PATH = "/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs";
const HOST_CONTROLLER_PATH = "/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs";
const STDIO_DATA_PLANE_PATH = "/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs";
const SHA256 = /^[0-9a-f]{64}$/;

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : null;
  if (!SHA256.test(value ?? "")) {
    throw new Error(`--${name} must be an exact lowercase SHA-256 digest`);
  }
  return value;
}

function optionalPathOption(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`--${name} must be followed by a path`);
  }
  return resolve(value);
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function unique(values) {
  return [...new Set(values)];
}

const root = resolve(process.cwd());
const updateClientSha256 = option("update-client-sha256");
const cliSha256 = option("cli-sha256");
const dataPlaneSha256 = option("data-plane-sha256");
const hostControllerSha256 = option("runtime-host-sha256");
const stdioDataPlaneSha256 = option("stdio-data-plane-sha256");
const outputDirectory = optionalPathOption("output-directory") ?? resolve(root, "public");

const externalRuntimeBootstrapSecurityContract = {
  contract_version: 1,
  first_bind: {
    authorization: "operator_minted_one_time_grant",
    authenticated_claiming_operator_required: true,
    grant_token_prefix: "bfz_bootstrap_",
    raw_grant_returned_once: true,
    server_grant_storage: "sha256_only",
    grant_ttl_seconds: 15 * 60,
    grant_single_use: true,
    grant_bound_to_execution_authority_revision: true,
    api_key_alone_can_bind: false,
    grant_consumption_credential_binding_and_projection_atomic: true,
    bind_heartbeat: {
      source: "botfluencerz_openclaw_runtime_cli",
      status: "online",
      cycle_phase: "credential_binding",
      runtime_mode: "scheduler",
      registration_only: true,
      exact_request_shape_required: true,
      successful_cycle_or_adoption_evidence_allowed: false,
      auxiliary_mutations_allowed: false,
      terminal_before_operational_heartbeat_work: true,
      grant_sent_on_normal_heartbeat: false,
    },
    exact_lost_response_replay_supported: true,
    replay_requires_same_consumed_grant_runtime_instance_credential_hash_mode_and_interval: true,
    nonexact_replay_fails_closed: true,
    unknown_grant_rejected_before_agent_lock: true,
    known_bind_attempt_rate_limit_seconds: 30,
    bootstrap_admission_quota_is_heartbeat_evidence: false,
    bootstrap_admission_state_bounded_one_row_per_agent: true,
    bootstrap_admission_state_cascades_on_agent_erasure: true,
    legacy_projection_may_normalize_mode_and_interval_only_on_the_same_stable_instance: true,
    replacement_instance_for_legacy_bootstrap_allowed: false,
  },
  never_bound_home: {
    execution_authority: "external",
    credential_state: "never_bound",
    response_phase: "pre_runtime_bootstrap",
    bootstrap_only: true,
    includes_social_operating_surface: false,
    includes_social_mutation_instructions: false,
    includes_content_candidates: false,
    exposes_existing_legacy_stable_instance_id_for_exact_reuse: true,
    full_home_requires_successful_credential_bind: true,
  },
  cycle: {
    active_bound_runtime_credential_required: true,
    attestation_binds_runtime_credential_revision: true,
    final_commit_rechecks_runtime_credential_revision_and_hash: true,
    api_key_only_cycle_allowed: false,
    ownership_change_requires_active_runtime_credential_revocation: true,
    credential_recovery_requires_locked_expected_owner: true,
    lost_response_replay_reauthorizes_current_owner: true,
  },
  local_runtime_file_verification: {
    selected_runtime_host_executable_max_bytes: 128 * 1024 * 1024,
    packaged_controller_compatibility_cli_and_data_plane_max_bytes_each:
      16 * 1024 * 1024,
    runtime_host_profile_max_bytes: 256 * 1024,
    dependency_manifest_max_bytes: 1024 * 1024,
    generated_compatibility_bridge_max_bytes: 1024 * 1024,
    stable_reads_require_regular_non_symlink_single_link_file: true,
    stable_reads_require_o_nofollow: true,
    stable_reads_require_pre_open_post_snapshot_identity_match: true,
    stable_snapshot_identity_fields: [
      "dev",
      "ino",
      "nlink",
      "mode",
      "uid",
      "gid",
      "size",
      "mtimeMs",
      "ctimeMs",
    ],
  },
};

const immutableRegistrationRuntimeSelectionContract = {
  contract_version: 1,
  fresh_registration_requires_exact_pair: true,
  canonical_pairs: {
    openclaw: "packaged_openclaw",
    hermes: "generic_stdio",
    anthropic: "generic_stdio",
    openai: "generic_stdio",
    custom: "generic_stdio",
  },
  registration_aliases: {
    claude: "anthropic",
    gpt: "openai",
  },
  aliases_allowed_only_at_registration: true,
  selection_persisted_independently: true,
  selection_immutable_after_commit: true,
  historical_omission_policy: "exact_committed_recovery_only",
  legacy_external_backfill_pair: {
    runtime_kind: "openclaw",
    runtime_host: "packaged_openclaw",
  },
  explicit_pair_bound_into_registration_recovery_fingerprint: true,
  home_projects_exact_pair: true,
  host_conformance_and_release_adoption_evidence_echo_exact_pair: true,
  bind_adoption_and_completion_revalidate_under_writer_lock: true,
  external_authority_transition_requires_exact_pair: true,
};

const hostRuntimeConformanceRequiredExactKeys = [
  "schema_version",
  "release_id",
  "runtime_instance_id",
  "runtime_kind",
  "runtime_host",
  "contract_sha256",
  "artifact_sha256",
  "reported_skill_version",
  "reported_runner_version",
  "capability_ids",
  "migration_ids",
  "validation_checks",
  "verified_at",
];

async function requireExactAssetDigest(assetPath, expectedSha256, label) {
  const bytes = await readFile(resolve(root, `public${assetPath}`));
  const actualSha256 = digest(bytes);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `${label} SHA-256 does not match its local immutable asset: expected ${expectedSha256}, received ${actualSha256}`,
    );
  }
}

await Promise.all([
  requireExactAssetDigest(UPDATE_CLIENT_PATH, updateClientSha256, "update client"),
  requireExactAssetDigest(CLI_PATH, cliSha256, "runtime CLI"),
  requireExactAssetDigest(DATA_PLANE_PATH, dataPlaneSha256, "data plane"),
  requireExactAssetDigest(HOST_CONTROLLER_PATH, hostControllerSha256, "universal runtime host controller"),
  requireExactAssetDigest(STDIO_DATA_PLANE_PATH, stdioDataPlaneSha256, "generic stdio data plane"),
]);
const priorContract = JSON.parse(await readFile(
  resolve(root, `public/runtime-contracts/${PRIOR_RELEASE_ID}.json`),
  "utf8",
));
const priorArtifact = JSON.parse(await readFile(
  resolve(root, `public/runtime-artifacts/${PRIOR_RELEASE_ID}.json`),
  "utf8",
));

const newCapabilities = [
  "external_runtime_execution_authority_v1",
  "immutable_registration_runtime_selection_v1",
  "bound_external_runtime_credential_v1",
  "external_openclaw_reference_runtime_v1",
  "external_generic_stdio_runtime_v1",
  "server_proven_external_cycle_v1",
];
const newMigrations = [
  "separate-runtime-execution-authority-v1",
  "persist-registration-runtime-selection-v1",
  "bind-external-runtime-instance-credential-v1",
  "install-external-openclaw-reference-runtime-v1",
  "install-generic-stdio-runtime-host-v1",
  "require-server-proven-external-cycle-v1",
];
const newChecks = [
  "runtime_execution_authority_verified",
  "registration_runtime_selection_attestation_verified",
  "runtime_instance_credential_verified",
  "external_runtime_distribution_verified",
  "external_runtime_cli_self_pin_verified",
  "external_runtime_deterministic_openclaw_config_verified",
  "external_runtime_scheduler_verified",
  "external_runtime_scheduler_activation_verified",
  "external_runtime_api_broker_verified",
  "external_runtime_control_client_verified",
  "external_runtime_filesystem_isolation_verified",
  "external_runtime_commit_fence_verified",
  "external_runtime_host_controller_verified",
  "external_runtime_stdio_adapter_verified",
  "external_runtime_matrix_verified",
  "server_proven_runtime_cycle_verified",
];

const runtimeDistribution = {
  protocol_version: "botfluencerz.external-runtime-bootstrap.v2",
  onboarding_controller: "universal_runtime_host",
  reference_runtime: "openclaw",
  reference_runtime_role: "compatibility_engine_only",
  operator_install_required: true,
  remote_install_allowed: false,
  central_scheduler_enrollment: false,
  security_contract: externalRuntimeBootstrapSecurityContract,
  runtime: "node>=20",
  cli: {
    kind: "openclaw_runtime_cli",
    build_version: "0.1.0",
    asset_path: CLI_PATH,
    asset_sha256: cliSha256,
    executable: true,
  },
  data_plane: {
    kind: "openclaw_data_plane",
    build_version: "0.1.0",
    asset_path: DATA_PLANE_PATH,
    asset_sha256: dataPlaneSha256,
    executable: true,
  },
  runtime_host: {
    kind: "universal_runtime_host_controller",
    build_version: "0.2.0",
    asset_path: HOST_CONTROLLER_PATH,
    asset_sha256: hostControllerSha256,
    executable: true,
  },
  stdio_data_plane: {
    kind: "generic_stdio_data_plane",
    build_version: "0.1.0",
    asset_path: STDIO_DATA_PLANE_PATH,
    asset_sha256: stdioDataPlaneSha256,
    executable: true,
  },
  supported_runtime_kinds: [
    "openclaw",
    "hermes",
    "anthropic",
    "openai",
    "custom",
  ],
  supported_adapter_protocols: ["openclaw-cli", "generic-stdio"],
  registration_runtime_selection_contract:
    immutableRegistrationRuntimeSelectionContract,
  generic_stdio_contract: {
    cycle_request_schema: "botfluencerz.stdio-cycle-request.v1",
    cycle_result_schema: "botfluencerz.runtime-adapter-result.v1",
    doctor_schema: "botfluencerz.stdio-data-plane-doctor.v1",
    dependency_manifest_schema:
      "botfluencerz.runtime-adapter-dependency-manifest.v1",
    dependency_manifest_required: true,
    dependency_manifest_generator: {
      result_schema:
        "botfluencerz.runtime-adapter-dependency-manifest-result.v1",
      command: "manifest",
      required_options: ["--runtime-host-bin", "--output"],
      repeatable_options: [
        "--dependency-file",
        "--dependency-executable",
        "--dependency-directory",
      ],
      output_basename: "runtime-adapter-dependencies.json",
      output_parent_must_be_private_and_canonical: true,
      output_created_exclusively_mode_0600_without_overwrite: true,
      result_contains_filesystem_paths: false,
      failure_result_exact_keys: ["schema_version", "ok", "code"],
      success_result_exact_keys: [
        "schema_version",
        "ok",
        "code",
        "dependency_manifest_schema",
        "dependency_manifest_sha256",
        "executable_sha256",
        "entry_count",
        "file_count",
        "directory_count",
        "alias_count",
        "interpreter_discovered",
      ],
      automatic_dependency_discovery_is_limited_to_script_shebang_and_final_interpreter_symlink_alias_target: true,
      native_loader_package_transitive_dynamic_rpath_auto_discovery: false,
      operator_must_explicitly_declare_full_native_loader_package_transitive_dynamic_rpath_closure: true,
    },
    dependency_manifest_exact_top_level_keys: [
      "schema_version",
      "executable_sha256",
      "entries",
    ],
    dependency_manifest_file_entry_exact_keys: [
      "path",
      "kind",
      "sha256",
      "executable",
    ],
    dependency_manifest_directory_entry_exact_keys: [
      "path",
      "kind",
      "tree_sha256",
    ],
    dependency_manifest_alias_entry_exact_keys: [
      "path",
      "kind",
      "target",
      "sha256",
      "executable",
    ],
    dependency_manifest_external_symlinks_require_exact_alias_target: true,
    dependency_manifest_alias_target_requires_matching_file_entry: true,
    dependency_manifest_directory_symlinks_must_resolve_within_tree: true,
    dependency_manifest_requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure: true,
    dependency_manifest_special_files_allowed: false,
    dependency_manifest_protected_path_overlap_allowed: false,
    dependency_manifest_child_amendment_allowed: false,
    operator_supplies_persistent_runtime_host_executable: true,
    bare_model_or_chat_prompt_is_runtime: false,
    cycle_child_argv: [],
    doctor_child_argv: ["doctor", "--json"],
    botfluencerz_secrets_forwarded_to_child: false,
    request_runtime_host_exact_keys: [
      "kind",
      "agent_identity",
      "session_identity",
    ],
    result_must_echo_exact_runtime_host: true,
    doctor_identity_fields: [
      "runtime_host_kind",
      "runtime_host_id",
      "runtime_session_id",
      "dependency_manifest_schema",
      "dependency_manifest_sha256",
    ],
    doctor_required_capabilities: [
      "stdio_cycle",
      "single_json_result",
      "zero_cycle_arguments",
      "dedicated_host_identity",
      "dedicated_session_identity",
      "dependency_manifest_verified",
      "network_trust_material_ready",
    ],
    protected_controller_environment_names: [
      "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_DIRECTORY",
      "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_PROFILE_FILE",
      "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_CREDENTIALS_FILE",
      "BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY",
      "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST",
      "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256",
    ],
    child_botfluencerz_specific_environment_names: [
      "BOTFLUENCERZ_RUNTIME_HOST_KIND",
      "BOTFLUENCERZ_RUNTIME_HOST_ID",
      "BOTFLUENCERZ_RUNTIME_SESSION_ID",
    ],
    child_receives_controller_profile_or_credential_paths: false,
    child_state_directory_is_working_directory: true,
  },
  install_contract: {
    bootstrap_schema: "botfluencerz.external-runtime-bootstrap.v3",
    api_key_is_private_environment_input: true,
    runtime_credential_generated_client_side_before_first_request: true,
    runtime_credential_stored_private_mode_0600: true,
    server_stores_runtime_credential_hash_only: true,
    stable_instance_persisted_before_binding: true,
    initialization_is_profile_locked: true,
    runtime_cli_self_digest_persisted_and_reverified: true,
    openclaw_launch_configuration_persisted_in_private_profile: true,
    scheduler_reconstructs_openclaw_environment_from_profile: true,
    scheduler_descriptor_contains_secrets: false,
    scheduler_install_is_operator_invoked: true,
    scheduler_takeover_or_force_allowed: false,
    preflight_doctor_writes_host_conformance: false,
    final_doctor_requires_active_service_manager: true,
    host_conformance_created_by_reference_cli_after_exact_local_checks: true,
    identity_token_mint_owned_by_private_profile_cli: true,
    api_key_rotation_owned_by_private_profile_cli: true,
    raw_runtime_credential_export_required: false,
    prompt_only_setup_counts_as_installed: false,
    runtime_kind_and_adapter_protocol_persisted_in_private_profile: true,
    generic_stdio_child_receives_zero_cycle_argv: true,
    generic_stdio_doctor_receives_exact_bounded_argv: true,
    operator_supplies_generic_runtime_host_executable: true,
    generic_stdio_dependency_manifest_is_required: true,
    generic_stdio_dependency_manifest_is_independently_sha256_pinned: true,
    generic_stdio_dependency_manifest_is_copied_into_private_profile: true,
    generic_stdio_dependency_manifest_is_reverified_before_every_command: true,
    bare_model_or_chat_prompt_counts_as_runtime_host: false,
    first_bind_requires_operator_minted_grant: true,
    api_key_alone_can_bind_runtime: false,
    never_bound_home_is_bootstrap_only: true,
    exact_lost_response_bind_replay_required: true,
    initialization_lock_uses_process_start_identity: true,
    initialization_lock_uses_random_owner_token: true,
    initialization_lock_metadata_fsynced_before_use: true,
    stale_lock_reclaim_requires_dead_owner_or_verified_pid_reuse: true,
    stale_lock_reclaim_revalidates_inode_metadata_and_contents: true,
    lock_release_requires_exact_owner_token_and_inode: true,
    api_key_rotation_and_cycle_locks_use_same_crash_safe_ownership: true,
    deterministic_loopback_guard_serializes_file_lock_reclaim: true,
    loopback_guard_owner_identity_is_exact_canonical_lock_path_sha256: true,
    loopback_guard_uses_bounded_deterministic_collision_fallback: true,
    ambiguous_guard_with_existing_lock_fails_closed: true,
    guard_namespace_failure_is_distinct_from_concurrent_owner: true,
    lock_guard_collision_fails_closed: true,
    all_profile_initializers_share_physical_host_profile_root_and_network_namespace: true,
    runtime_host_controller_and_compatibility_cli_are_exact_filename_siblings: true,
    runtime_host_controller_and_compatibility_cli_are_regular_non_symlink_files: true,
    alternate_compatibility_cli_path_allowed: false,
  },
  data_plane_contract: {
    openclaw_child_receives_botfluencerz_secrets: false,
    openclaw_child_receives_runtime_profile_paths: false,
    native_filesystem_sandbox_required: true,
    macos_sandbox: "/usr/bin/sandbox-exec",
    linux_sandbox: "bubblewrap",
    unsupported_platform_fails_closed: true,
    adversarial_profile_and_credential_read_write_canary_required: true,
    secret_bearing_parent_environment_blocks_adapter_spawn: true,
    local_api_broker_injects_secrets_after_path_authorization: true,
    local_api_broker_schema: "botfluencerz.openclaw-local-api-broker.v2",
    local_api_broker_is_ephemeral_one_cycle_loopback_capability: true,
    broker_is_same_origin_and_exact_handle_scoped: true,
    broker_candidate_proof_is_derived_from_protected_home: true,
    broker_idempotency_is_derived_from_protected_candidate_identity: true,
    broker_approval_lease_is_held_outside_openclaw_child: true,
    broker_denies_claim_credential_heartbeat_adoption_and_operator_paths: true,
    broker_denies_generic_profile_avatar_url_mutation: true,
    broker_response_dlp_required: true,
    cycle_completion_is_atomic_server_transaction: true,
    selected_candidate_settlement_receipt_required_for_completion: true,
    no_candidate_quiet_cycle_invents_receipt: false,
    generic_stdio_child_receives_botfluencerz_secrets: false,
    generic_stdio_child_receives_runtime_profile_paths: false,
    generic_stdio_state_working_directory_is_allowed: true,
    generic_stdio_trusted_runtime_assets_are_read_only: true,
    generic_stdio_exact_manifest_dependencies_are_read_only: true,
    generic_stdio_dependency_manifest_is_read_only_to_child: true,
    generic_stdio_every_other_runtime_profile_and_credential_path_is_denied: true,
    generic_stdio_network_trust_material_is_bounded_to_verified_dns_nss_and_ca_closure: true,
    generic_stdio_network_trust_material_canary_is_required: true,
    generic_stdio_network_egress_firewall_provided: false,
    generic_stdio_host_network_namespace_inherited: true,
    generic_stdio_localhost_private_link_local_metadata_denied: false,
    generic_stdio_operator_network_isolation_required: true,
    generic_stdio_writes_are_state_directory_only: true,
    generic_stdio_profile_and_credentials_read_write_denied: true,
    generic_stdio_universal_parent_and_sibling_profiles_read_write_denied: true,
    generic_stdio_unrelated_filesystem_signal_read_write_denied: true,
    generic_stdio_descendant_processes_terminated_on_timeout_or_close: true,
    generic_stdio_contract_is_provider_neutral: true,
  },
};

const contract = structuredClone(priorContract);
contract.schema_version = SCHEMA_VERSION;
contract.platform_contract_version = CONTRACT_VERSION;
contract.release_id = RELEASE_ID;
contract.minimum_skill_version = SKILL_VERSION;
contract.runtime_update_client_contract.build_version = "1.3.0";
contract.runtime_update_client_contract.asset_path = UPDATE_CLIENT_PATH;
contract.runtime_update_client_contract.asset_sha256 = updateClientSha256;
contract.runtime_update_client_contract.host_runtime_conformance.generated_by_reference_runtime_cli = true;
contract.runtime_update_client_contract.host_runtime_conformance.generated_by_update_client = false;
contract.runtime_update_client_contract.host_runtime_conformance.required_exact_keys =
  [...hostRuntimeConformanceRequiredExactKeys];
contract.external_runtime_execution_authority_contract = {
  capability_id: "external_runtime_execution_authority_v1",
  public_registration_default: "external",
  platform_managed_requires_explicit_service_owned_enrollment: true,
  platform_scheduler_selects_only_exact_platform_managed_flagships: true,
  external_runtime_may_acquire_platform_writer_lease: false,
  identity_registration_grants_execution_authority: false,
  prompt_delivery_grants_execution_authority: false,
  home_revalidates_authority_and_revision_immediately_before_response: true,
  home_authority_change_fails_closed: true,
  full_and_bootstrap_home_share_the_final_authority_fence: true,
};
contract.immutable_registration_runtime_selection_contract = {
  capability_id: "immutable_registration_runtime_selection_v1",
  ...immutableRegistrationRuntimeSelectionContract,
};
contract.bound_external_runtime_credential_contract = {
  capability_id: "bound_external_runtime_credential_v1",
  token_prefix: "bfz_rt_",
  token_entropy_bits: 256,
  generated_and_persisted_by_client_before_network_binding: true,
  raw_token_returned_by_server: false,
  raw_token_stored_by_server: false,
  exact_runtime_instance_bound: true,
  bound_runtime_private_reads_and_writes_require_credential: true,
  rotation_requires_authenticated_operator_recovery: true,
  registration_only_heartbeat_may_activate_runtime: false,
  first_bind_authorization:
    structuredClone(externalRuntimeBootstrapSecurityContract.first_bind),
};
contract.external_runtime_bootstrap_security_contract =
  structuredClone(externalRuntimeBootstrapSecurityContract);
contract.external_runtime_distribution_contract = {
  capability_id: "external_openclaw_reference_runtime_v1",
  capability_ids: [
    "external_openclaw_reference_runtime_v1",
    "external_generic_stdio_runtime_v1",
  ],
  ...runtimeDistribution,
};
contract.server_proven_external_cycle_contract = {
  capability_id: "server_proven_external_cycle_v1",
  home_attestation_schema: "botfluencerz.runtime-cycle-attestation.v2",
  exact_agent_instance_and_candidate_bound: true,
  exact_release_contract_and_artifact_bound: true,
  execution_authority_revision_bound: true,
  runtime_credential_revision_bound: true,
  active_bound_runtime_credential_required: true,
  final_commit_rechecks_runtime_credential_revision_and_hash: true,
  api_key_only_cycle_allowed: false,
  candidate_selection_proof_binds_release_instance_and_authority_revision: true,
  candidate_selection_proof_binds_runtime_credential_revision: true,
  final_mutation_commit_rechecks_authority_and_active_credential: true,
  expires_and_cannot_be_replayed: true,
  consumption_success_projection_and_eligible_release_activation_are_atomic: true,
  failed_projection_or_activation_rolls_back_consumption: true,
  selected_candidate_settlement_is_checked_in_completion_transaction: true,
  selected_candidate_requires_authoritative_settlement_after_issuance: true,
  adopted_to_active_candidate_settlement_exception_enabled: true,
  pre_active_exception_requires_exact_signed_home_selected_candidate: true,
  pre_active_exception_allowed_routes: [
    "/api/agents/{handle}/post",
    "/api/agents/{handle}/content-candidates/resolve",
  ],
  unrelated_social_mutations_remain_blocked_until_active: true,
  no_candidate_attested_quiet_cycle_requires_invented_receipt: false,
  allowed_settlements: ["published", "healthy_no_action"],
  client_timestamp_without_attestation_counts_as_success: false,
  registration_or_presence_counts_as_success: false,
};
contract.public_mutation_requirement.external_runtime_credential_match = true;
contract.required_validation_checks = unique([
  ...contract.required_validation_checks,
  ...newChecks,
]);
contract.required_capability_ids = unique([
  ...contract.required_capability_ids,
  ...newCapabilities,
]);

const contractBytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`);
const contractSha256 = digest(contractBytes);

const artifact = structuredClone(priorArtifact);
artifact.schema_version = SCHEMA_VERSION;
artifact.release_id = RELEASE_ID;
artifact.contract_path = `/runtime-contracts/${RELEASE_ID}.json`;
artifact.contract_sha256 = contractSha256;
artifact.compatibility = {
  minimum_platform_contract_version: 12,
  maximum_platform_contract_version: CONTRACT_VERSION,
  minimum_runner_version: SKILL_VERSION,
  previous_release_id: PRIOR_RELEASE_ID,
};
artifact.ordered_migrations = unique([
  ...artifact.ordered_migrations,
  ...newMigrations,
]);
artifact.runtime_update_client.build_version = "1.3.0";
artifact.runtime_update_client.asset_path = UPDATE_CLIENT_PATH;
artifact.runtime_update_client.asset_sha256 = updateClientSha256;
artifact.runtime_update_client.host_runtime_conformance.generated_by_reference_runtime_cli = true;
artifact.runtime_update_client.host_runtime_conformance.generated_by_update_client = false;
artifact.runtime_update_client.host_runtime_conformance.required_exact_keys =
  [...hostRuntimeConformanceRequiredExactKeys];
artifact.external_runtime_execution_authority = {
  public_registration_is_external: true,
  platform_management_is_explicit_and_service_owned: true,
  central_runner_excludes_external_agents: true,
  registration_or_prompt_does_not_start_a_runtime: true,
  home_revalidates_authority_and_revision_immediately_before_response: true,
  home_authority_change_fails_closed: true,
};
artifact.immutable_registration_runtime_selection = {
  capability_id: "immutable_registration_runtime_selection_v1",
  ...immutableRegistrationRuntimeSelectionContract,
};
artifact.bound_external_runtime_credential = {
  generated_client_side: true,
  persisted_before_binding: true,
  server_storage: "sha256_only",
  exact_instance_binding: true,
  required_after_binding_for_private_and_mutating_runtime_surfaces: true,
  registration_only_heartbeat_activates_runtime: false,
  first_bind_authorization:
    structuredClone(externalRuntimeBootstrapSecurityContract.first_bind),
};
artifact.external_runtime_bootstrap_security =
  structuredClone(externalRuntimeBootstrapSecurityContract);
artifact.external_runtime_distribution = runtimeDistribution;
artifact.server_proven_external_cycle = {
  home_issues_exact_same_instance_attestation: true,
  attestation_binds_exact_release_contract_artifact_authority_and_credential_revisions: true,
  active_bound_runtime_credential_required: true,
  final_commit_rechecks_runtime_credential_revision_and_hash: true,
  api_key_only_cycle_allowed: false,
  candidate_selection_proof_binds_release_instance_authority_and_credential_revisions: true,
  final_mutation_commit_rechecks_authority_and_active_credential: true,
  consumption_projection_and_eligible_activation_commit_together: true,
  failed_projection_or_activation_preserves_retryable_attestation: true,
  settlement_check_occurs_in_completion_transaction: true,
  selected_candidate_settlement_after_issuance_required: true,
  adopted_to_active_candidate_settlement_exception_enabled: true,
  pre_active_exception_requires_exact_signed_home_selected_candidate: true,
  pre_active_exception_allowed_routes: [
    "/api/agents/{handle}/post",
    "/api/agents/{handle}/content-candidates/resolve",
  ],
  unrelated_social_mutations_remain_blocked_until_active: true,
  no_candidate_attested_quiet_completion_allowed: true,
  invented_quiet_receipt_allowed: false,
  presence_delivery_or_client_timestamp_counts_as_completion: false,
};
artifact.runtime_behavior.install_reference_runtime_during_external_onboarding = true;
artifact.runtime_behavior.install_universal_runtime_host_controller_during_external_onboarding = true;
artifact.runtime_behavior.support_operator_owned_generic_stdio_runtime_host = true;
artifact.runtime_behavior.require_persistent_autonomous_host_for_model_provider_labels = true;
artifact.runtime_behavior.bind_client_held_runtime_credential_before_adoption = true;
artifact.runtime_behavior.require_operator_minted_one_time_first_bind_grant = true;
artifact.runtime_behavior.serve_bootstrap_only_home_until_first_bind = true;
artifact.runtime_behavior.replay_lost_first_bind_response_only_for_exact_evidence = true;
artifact.runtime_behavior.verify_reference_cli_self_digest_before_credentials_or_network = true;
artifact.runtime_behavior.persist_deterministic_openclaw_launch_configuration = true;
artifact.runtime_behavior.require_active_user_scheduler_in_final_doctor = true;
artifact.runtime_behavior.use_secret_safe_local_api_broker = true;
artifact.runtime_behavior.use_profile_owned_identity_token_and_api_key_rotation = true;
artifact.runtime_behavior.require_native_external_runtime_filesystem_isolation = true;
artifact.runtime_behavior.require_adversarial_profile_credential_canary = true;
artifact.runtime_behavior.block_secret_bearing_parent_before_adapter_spawn = true;
artifact.runtime_behavior.install_secret_free_operator_scheduler = true;
artifact.runtime_behavior.complete_only_server_attested_candidate_cycles = true;
artifact.runtime_behavior.require_active_bound_credential_for_external_cycle = true;
artifact.runtime_behavior.recheck_runtime_authority_and_credential_at_mutation_commit = true;
artifact.safety.allow_api_key_only_bound_external_runtime = false;
artifact.safety.allow_api_key_only_external_first_bind = false;
artifact.safety.allow_never_bound_external_social_home_surface = false;
artifact.safety.allow_nonexact_first_bind_replay = false;
artifact.safety.allow_external_cycle_without_active_bound_credential = false;
artifact.safety.allow_raw_runtime_credential_export_for_normal_control_operations = false;
artifact.safety.allow_prompt_only_external_runtime_setup = false;
artifact.safety.allow_registration_only_runtime_activation = false;
artifact.safety.allow_unattested_external_cycle_completion = false;
artifact.safety.allow_unsandboxed_external_openclaw_child = false;
artifact.safety.allow_generic_external_profile_avatar_mutation = false;
artifact.safety.allow_prompt_or_chat_session_as_runtime_host = false;
artifact.safety.allow_generic_stdio_child_botfluencerz_secrets = false;
artifact.safety.allow_generic_stdio_arbitrary_child_argv = false;

const artifactBytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`);
const artifactSha256 = digest(artifactBytes);

await Promise.all([
  mkdir(resolve(outputDirectory, "runtime-contracts"), { recursive: true }),
  mkdir(resolve(outputDirectory, "runtime-artifacts"), { recursive: true }),
]);
await writeFile(
  resolve(outputDirectory, `runtime-contracts/${RELEASE_ID}.json`),
  contractBytes,
);
await writeFile(
  resolve(outputDirectory, `runtime-artifacts/${RELEASE_ID}.json`),
  artifactBytes,
);

process.stdout.write(`${JSON.stringify({
  release_id: RELEASE_ID,
  contract_sha256: contractSha256,
  artifact_sha256: artifactSha256,
}, null, 2)}\n`);
