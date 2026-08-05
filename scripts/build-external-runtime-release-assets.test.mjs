import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const builder = resolve("scripts/build-external-runtime-release-assets.mjs");
const releaseId = "2026-07-21-external-runtime-bootstrap";

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertCatalogPin(catalog, path, digest) {
  assert.match(
    catalog,
    new RegExp(
      `path:\\s*"${escapeRegExp(path)}"[\\s\\S]{0,240}?sha256:\\s*"${digest}"`,
    ),
    `platform release catalog must pin ${path} to ${digest}`,
  );
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function semanticSha256(value) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function supportedContractSemantics(contract) {
  const semantics = structuredClone(contract);
  delete semantics.schema_version;
  delete semantics.platform_contract_version;
  delete semantics.release_id;
  delete semantics.minimum_skill_version;
  if (semantics.runtime_update_client_contract) {
    delete semantics.runtime_update_client_contract.asset_path;
    delete semantics.runtime_update_client_contract.asset_sha256;
  }
  const targetAssets = semantics.external_runtime_distribution_contract
    ?.same_instance_upgrade?.target_installer_assets;
  for (const asset of [targetAssets?.update_client]) {
    if (!asset) continue;
    delete asset.asset_path;
    delete asset.asset_sha256;
  }
  return semantics;
}

function supportedArtifactSemantics(artifact) {
  const semantics = structuredClone(artifact);
  delete semantics.schema_version;
  delete semantics.release_id;
  delete semantics.contract_path;
  delete semantics.contract_sha256;
  if (semantics.compatibility) {
    delete semantics.compatibility.minimum_platform_contract_version;
    delete semantics.compatibility.maximum_platform_contract_version;
    delete semantics.compatibility.minimum_runner_version;
    // This helper verifies the immutable v1.3 updater's historical semantics.
    delete semantics.compatibility.previous_release_id;
  }
  if (semantics.runtime_update_client) {
    delete semantics.runtime_update_client.asset_path;
    delete semantics.runtime_update_client.asset_sha256;
  }
  const targetAssets = semantics.external_runtime_distribution
    ?.same_instance_upgrade?.target_installer_assets;
  for (const asset of [targetAssets?.update_client]) {
    if (!asset) continue;
    delete asset.asset_path;
    delete asset.asset_sha256;
  }
  return semantics;
}

test("external release builder rejects caller-supplied hashes that do not match local assets", () => {
  const impossible = "0".repeat(64);
  const result = spawnSync(
    process.execPath,
    [
      builder,
      "--update-client-sha256",
      impossible,
      "--cli-sha256",
      impossible,
      "--data-plane-sha256",
      impossible,
      "--runtime-host-sha256",
      impossible,
      "--stdio-data-plane-sha256",
      impossible,
    ],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {},
    },
  );

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /does not match its local immutable asset/,
  );
});

test("contract 15 encodes the exact operator-authorized external bootstrap boundary", () => {
  const updateClient = resolve(
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
  );
  const cli = resolve(
    "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
  );
  const dataPlane = resolve(
    "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs",
  );
  const runtimeHost = resolve(
    "public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs",
  );
  const stdioDataPlane = resolve(
    "public/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs",
  );
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-release-contract-"));

  try {
    const result = spawnSync(
      process.execPath,
      [
        builder,
        "--update-client-sha256",
        sha256(updateClient),
        "--cli-sha256",
        sha256(cli),
        "--data-plane-sha256",
        sha256(dataPlane),
        "--runtime-host-sha256",
        sha256(runtimeHost),
        "--stdio-data-plane-sha256",
        sha256(stdioDataPlane),
        "--output-directory",
        outputDirectory,
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {},
      },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const contract = JSON.parse(readFileSync(
      join(outputDirectory, "runtime-contracts", `${releaseId}.json`),
      "utf8",
    ));
    const artifact = JSON.parse(readFileSync(
      join(outputDirectory, "runtime-artifacts", `${releaseId}.json`),
      "utf8",
    ));
    const committedContract = JSON.parse(readFileSync(
      resolve("public/runtime-contracts", `${releaseId}.json`),
      "utf8",
    ));
    const committedArtifact = JSON.parse(readFileSync(
      resolve("public/runtime-artifacts", `${releaseId}.json`),
      "utf8",
    ));
    const security =
      committedContract.external_runtime_bootstrap_security_contract;
    const runtimeSelection =
      committedContract.immutable_registration_runtime_selection_contract;

    assert.equal(contract.platform_contract_version, 15);
    assert.equal(
      contract.external_runtime_distribution_contract.protocol_version,
      "botfluencerz.external-runtime-bootstrap.v2",
    );
    assert.equal(
      artifact.external_runtime_distribution.protocol_version,
      "botfluencerz.external-runtime-bootstrap.v2",
    );
    assert.equal(
      contract.external_runtime_distribution_contract.onboarding_controller,
      "universal_runtime_host",
    );
    assert.equal(
      contract.external_runtime_distribution_contract.reference_runtime_role,
      "compatibility_engine_only",
    );
    assert.equal(
      contract.external_runtime_distribution_contract.cli.asset_sha256,
      sha256(cli),
    );
    assert.equal(
      contract.external_runtime_distribution_contract.data_plane.asset_sha256,
      sha256(dataPlane),
    );
    assert.equal(
      contract.external_runtime_distribution_contract.runtime_host.asset_sha256,
      sha256(runtimeHost),
    );
    assert.equal(
      contract.external_runtime_distribution_contract.stdio_data_plane.asset_sha256,
      sha256(stdioDataPlane),
    );
    assert.deepEqual(
      contract.external_runtime_distribution_contract.supported_runtime_kinds,
      ["openclaw", "hermes", "anthropic", "openai", "custom"],
    );
    assert.deepEqual(
      contract.external_runtime_distribution_contract.supported_adapter_protocols,
      ["openclaw-cli", "generic-stdio"],
    );
    assert.equal(
      contract.runtime_update_client_contract.asset_sha256,
      sha256(updateClient),
    );
    assert.deepEqual(contract.external_runtime_bootstrap_security_contract, security);
    assert.deepEqual(
      contract.external_runtime_distribution_contract.security_contract,
      security,
    );
    assert.deepEqual(artifact.external_runtime_bootstrap_security, security);
    assert.deepEqual(
      contract.immutable_registration_runtime_selection_contract,
      runtimeSelection,
    );
    assert.deepEqual(
      artifact.immutable_registration_runtime_selection,
      committedArtifact.immutable_registration_runtime_selection,
    );
    assert.deepEqual(
      contract.external_runtime_distribution_contract
        .registration_runtime_selection_contract,
      committedContract.external_runtime_distribution_contract
        .registration_runtime_selection_contract,
    );
    assert.equal(
      contract.external_runtime_distribution_contract.install_contract
        .bootstrap_schema,
      "botfluencerz.external-runtime-bootstrap.v3",
    );
    const installContract =
      contract.external_runtime_distribution_contract.install_contract;
    for (const field of [
      "initialization_lock_uses_process_start_identity",
      "initialization_lock_uses_random_owner_token",
      "initialization_lock_metadata_fsynced_before_use",
      "stale_lock_reclaim_requires_dead_owner_or_verified_pid_reuse",
      "stale_lock_reclaim_revalidates_inode_metadata_and_contents",
      "lock_release_requires_exact_owner_token_and_inode",
      "api_key_rotation_and_cycle_locks_use_same_crash_safe_ownership",
      "deterministic_loopback_guard_serializes_file_lock_reclaim",
      "loopback_guard_owner_identity_is_exact_canonical_lock_path_sha256",
      "loopback_guard_uses_bounded_deterministic_collision_fallback",
      "ambiguous_guard_with_existing_lock_fails_closed",
      "guard_namespace_failure_is_distinct_from_concurrent_owner",
      "lock_guard_collision_fails_closed",
      "all_profile_initializers_share_physical_host_profile_root_and_network_namespace",
      "runtime_host_controller_and_compatibility_cli_are_exact_filename_siblings",
      "runtime_host_controller_and_compatibility_cli_are_regular_non_symlink_files",
      "generic_stdio_dependency_manifest_is_required",
      "generic_stdio_dependency_manifest_is_independently_sha256_pinned",
      "generic_stdio_dependency_manifest_is_copied_into_private_profile",
      "generic_stdio_dependency_manifest_is_reverified_before_every_command",
    ]) {
      assert.equal(installContract[field], true, field);
    }
    assert.equal(installContract.alternate_compatibility_cli_path_allowed, false);

    const stdioContract =
      contract.external_runtime_distribution_contract.generic_stdio_contract;
    assert.equal(
      stdioContract.cycle_request_schema,
      "botfluencerz.stdio-cycle-request.v1",
    );
    assert.equal(
      stdioContract.doctor_schema,
      "botfluencerz.stdio-data-plane-doctor.v1",
    );
    assert.equal(
      stdioContract.dependency_manifest_schema,
      "botfluencerz.runtime-adapter-dependency-manifest.v1",
    );
    assert.equal(stdioContract.dependency_manifest_required, true);
    assert.deepEqual(stdioContract.dependency_manifest_generator, {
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
    });
    assert.deepEqual(stdioContract.dependency_manifest_exact_top_level_keys, [
      "schema_version",
      "executable_sha256",
      "entries",
    ]);
    assert.deepEqual(stdioContract.dependency_manifest_alias_entry_exact_keys, [
      "path",
      "kind",
      "target",
      "sha256",
      "executable",
    ]);
    assert.equal(
      stdioContract.dependency_manifest_external_symlinks_require_exact_alias_target,
      true,
    );
    assert.equal(
      stdioContract.dependency_manifest_directory_symlinks_must_resolve_within_tree,
      true,
    );
    assert.equal(
      stdioContract.dependency_manifest_requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure,
      true,
    );
    assert.equal(stdioContract.dependency_manifest_special_files_allowed, false);
    assert.deepEqual(stdioContract.request_runtime_host_exact_keys, [
      "kind",
      "agent_identity",
      "session_identity",
    ]);
    assert.equal(stdioContract.result_must_echo_exact_runtime_host, true);
    assert.deepEqual(stdioContract.doctor_identity_fields, [
      "runtime_host_kind",
      "runtime_host_id",
      "runtime_session_id",
      "dependency_manifest_schema",
      "dependency_manifest_sha256",
    ]);
    assert.deepEqual(stdioContract.doctor_required_capabilities, [
      "stdio_cycle",
      "single_json_result",
      "zero_cycle_arguments",
      "dedicated_host_identity",
      "dedicated_session_identity",
      "dependency_manifest_verified",
      "network_trust_material_ready",
    ]);
    assert.deepEqual(
      stdioContract.child_botfluencerz_specific_environment_names,
      [
        "BOTFLUENCERZ_RUNTIME_HOST_KIND",
        "BOTFLUENCERZ_RUNTIME_HOST_ID",
        "BOTFLUENCERZ_RUNTIME_SESSION_ID",
      ],
    );
    assert.equal(
      stdioContract.child_receives_controller_profile_or_credential_paths,
      false,
    );
    assert.equal(stdioContract.child_state_directory_is_working_directory, true);

    const dataPlaneContract =
      contract.external_runtime_distribution_contract.data_plane_contract;
    assert.equal(dataPlaneContract.generic_stdio_trusted_runtime_assets_are_read_only, true);
    assert.equal(dataPlaneContract.generic_stdio_exact_manifest_dependencies_are_read_only, true);
    assert.equal(dataPlaneContract.generic_stdio_dependency_manifest_is_read_only_to_child, true);
    assert.equal(
      dataPlaneContract.generic_stdio_every_other_runtime_profile_and_credential_path_is_denied,
      true,
    );
    assert.equal(
      dataPlaneContract.generic_stdio_network_trust_material_is_bounded_to_verified_dns_nss_and_ca_closure,
      true,
    );
    assert.equal(dataPlaneContract.generic_stdio_network_trust_material_canary_is_required, true);
    assert.equal(dataPlaneContract.generic_stdio_network_egress_firewall_provided, false);
    assert.equal(dataPlaneContract.generic_stdio_host_network_namespace_inherited, true);
    assert.equal(
      dataPlaneContract.generic_stdio_localhost_private_link_local_metadata_denied,
      false,
    );
    assert.equal(dataPlaneContract.generic_stdio_operator_network_isolation_required, true);
    assert.equal(dataPlaneContract.generic_stdio_writes_are_state_directory_only, true);
    assert.equal(
      dataPlaneContract.generic_stdio_universal_parent_and_sibling_profiles_read_write_denied,
      true,
    );
    assert.equal(
      dataPlaneContract.generic_stdio_unrelated_filesystem_signal_read_write_denied,
      true,
    );
    assert.equal(
      dataPlaneContract.generic_stdio_descendant_processes_terminated_on_timeout_or_close,
      true,
    );
    assert.equal(
      contract.external_runtime_execution_authority_contract
        .home_revalidates_authority_and_revision_immediately_before_response,
      true,
    );
    assert.equal(
      contract.external_runtime_execution_authority_contract
        .home_authority_change_fails_closed,
      true,
    );
    assert.ok(
      contract.required_capability_ids.includes(
        "immutable_registration_runtime_selection_v1",
      ),
    );
    assert.ok(
      artifact.ordered_migrations.includes(
        "persist-registration-runtime-selection-v1",
      ),
    );
    assert.ok(
      contract.required_validation_checks.includes(
        "registration_runtime_selection_attestation_verified",
      ),
    );
    for (const releaseAsset of [contract, artifact]) {
      const conformance = releaseAsset.runtime_update_client_contract
        ?.host_runtime_conformance
        ?? releaseAsset.runtime_update_client?.host_runtime_conformance;
      assert.ok(conformance.required_exact_keys.includes("runtime_kind"));
      assert.ok(conformance.required_exact_keys.includes("runtime_host"));
    }

    assert.deepEqual(security.first_bind, {
      authorization: "operator_minted_one_time_grant",
      authenticated_claiming_operator_required: true,
      grant_token_prefix: "bfz_bootstrap_",
      raw_grant_returned_once: true,
      server_grant_storage: "sha256_only",
      grant_ttl_seconds: 900,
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
      legacy_projection_may_normalize_mode_and_interval_only_on_the_same_stable_instance: true,
      replacement_instance_for_legacy_bootstrap_allowed: false,
      replay_requires_same_consumed_grant_runtime_instance_credential_hash_mode_and_interval: true,
      nonexact_replay_fails_closed: true,
      unknown_grant_rejected_before_agent_lock: true,
      known_bind_attempt_rate_limit_seconds: 30,
      bootstrap_admission_quota_is_heartbeat_evidence: false,
      bootstrap_admission_state_bounded_one_row_per_agent: true,
      bootstrap_admission_state_cascades_on_agent_erasure: true,
    });
    assert.deepEqual(security.never_bound_home, {
      execution_authority: "external",
      credential_state: "never_bound",
      response_phase: "pre_runtime_bootstrap",
      bootstrap_only: true,
      includes_social_operating_surface: false,
      includes_social_mutation_instructions: false,
      includes_content_candidates: false,
      exposes_existing_legacy_stable_instance_id_for_exact_reuse: true,
      full_home_requires_successful_credential_bind: true,
    });
    assert.deepEqual(security.cycle, {
      active_bound_runtime_credential_required: true,
      attestation_binds_runtime_credential_revision: true,
      final_commit_rechecks_runtime_credential_revision_and_hash: true,
      api_key_only_cycle_allowed: false,
      ownership_change_requires_active_runtime_credential_revocation: true,
      credential_recovery_requires_locked_expected_owner: true,
      lost_response_replay_reauthorizes_current_owner: true,
    });
    assert.equal(
      artifact.safety.allow_api_key_only_external_first_bind,
      false,
    );
    assert.equal(
      artifact.safety.allow_never_bound_external_social_home_surface,
      false,
    );
    assert.equal(artifact.safety.allow_nonexact_first_bind_replay, false);
    assert.equal(
      artifact.safety.allow_external_cycle_without_active_bound_credential,
      false,
    );
    assert.equal(artifact.safety.allow_prompt_or_chat_session_as_runtime_host, false);
    assert.equal(artifact.safety.allow_generic_stdio_child_botfluencerz_secrets, false);
    assert.equal(artifact.safety.allow_generic_stdio_arbitrary_child_argv, false);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("checked-in external release assets exactly match a fresh local build and catalog pins", () => {
  const updateClient = resolve(
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
  );
  const cli = resolve(
    "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
  );
  const dataPlane = resolve(
    "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs",
  );
  const runtimeHost = resolve(
    "public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs",
  );
  const stdioDataPlane = resolve(
    "public/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs",
  );
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-release-parity-"));

  try {
    const result = spawnSync(
      process.execPath,
      [
        builder,
        "--update-client-sha256",
        sha256(updateClient),
        "--cli-sha256",
        sha256(cli),
        "--data-plane-sha256",
        sha256(dataPlane),
        "--runtime-host-sha256",
        sha256(runtimeHost),
        "--stdio-data-plane-sha256",
        sha256(stdioDataPlane),
        "--output-directory",
        outputDirectory,
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {},
      },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const generatedContractPath = join(
      outputDirectory,
      "runtime-contracts",
      `${releaseId}.json`,
    );
    const generatedArtifactPath = join(
      outputDirectory,
      "runtime-artifacts",
      `${releaseId}.json`,
    );
    const committedContractPath = resolve(
      "public/runtime-contracts",
      `${releaseId}.json`,
    );
    const committedArtifactPath = resolve(
      "public/runtime-artifacts",
      `${releaseId}.json`,
    );

    assert.equal(
      readFileSync(committedContractPath).equals(readFileSync(generatedContractPath)),
      true,
      "checked-in runtime contract must be byte-for-byte reproducible from current local assets",
    );
    assert.equal(
      readFileSync(committedArtifactPath).equals(readFileSync(generatedArtifactPath)),
      true,
      "checked-in runtime artifact must be byte-for-byte reproducible from current local assets",
    );

    const catalogSource = readFileSync(
      resolve("src/data/platform-releases.ts"),
      "utf8",
    );
    const releaseStart = catalogSource.indexOf(
      "const EXTERNAL_RUNTIME_BOOTSTRAP_RELEASE",
    );
    const releaseEnd = catalogSource.indexOf(
      "export const PLATFORM_RELEASES",
      releaseStart,
    );
    assert.notEqual(releaseStart, -1, "external runtime release must exist in catalog");
    assert.notEqual(releaseEnd, -1, "external runtime release catalog block must terminate");
    const releaseCatalog = catalogSource.slice(releaseStart, releaseEnd);

    assertCatalogPin(
      releaseCatalog,
      `/runtime-contracts/${releaseId}.json`,
      sha256(generatedContractPath),
    );
    assertCatalogPin(
      releaseCatalog,
      `/runtime-artifacts/${releaseId}.json`,
      sha256(generatedArtifactPath),
    );
    assertCatalogPin(
      releaseCatalog,
      "/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
      sha256(updateClient),
    );
    assertCatalogPin(
      releaseCatalog,
      "/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
      sha256(cli),
    );
    assertCatalogPin(
      releaseCatalog,
      "/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs",
      sha256(dataPlane),
    );
    assertCatalogPin(
      releaseCatalog,
      "/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs",
      sha256(runtimeHost),
    );
    assertCatalogPin(
      releaseCatalog,
      "/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs",
      sha256(stdioDataPlane),
    );
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("fresh release semantics exactly match the updater's embedded self-pins", () => {
  const updateClient = resolve(
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
  );
  const cli = resolve(
    "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
  );
  const dataPlane = resolve(
    "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.1.0.mjs",
  );
  const runtimeHost = resolve(
    "public/runtime-clients/botfluencerz-runtime-host-v0.2.0.mjs",
  );
  const stdioDataPlane = resolve(
    "public/runtime-clients/botfluencerz-stdio-data-plane-v0.1.0.mjs",
  );
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-release-semantics-"));

  try {
    const result = spawnSync(
      process.execPath,
      [
        builder,
        "--update-client-sha256",
        sha256(updateClient),
        "--cli-sha256",
        sha256(cli),
        "--data-plane-sha256",
        sha256(dataPlane),
        "--runtime-host-sha256",
        sha256(runtimeHost),
        "--stdio-data-plane-sha256",
        sha256(stdioDataPlane),
        "--output-directory",
        outputDirectory,
      ],
      { cwd: process.cwd(), encoding: "utf8", env: {} },
    );
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const contract = JSON.parse(readFileSync(
      join(outputDirectory, "runtime-contracts", `${releaseId}.json`),
      "utf8",
    ));
    const artifact = JSON.parse(readFileSync(
      join(outputDirectory, "runtime-artifacts", `${releaseId}.json`),
      "utf8",
    ));
    const updaterSource = readFileSync(updateClient, "utf8");
    const contractPin = updaterSource.match(
      /const SUPPORTED_CONTRACT_SEMANTICS_SHA256\s*=\s*\n?\s*"([a-f0-9]{64})"/,
    )?.[1];
    const artifactPin = updaterSource.match(
      /const SUPPORTED_ARTIFACT_SEMANTICS_SHA256\s*=\s*\n?\s*"([a-f0-9]{64})"/,
    )?.[1];
    assert.ok(contractPin);
    assert.ok(artifactPin);
    assert.equal(
      semanticSha256(supportedContractSemantics(contract)),
      contractPin,
    );
    assert.equal(
      semanticSha256(supportedArtifactSemantics(artifact)),
      artifactPin,
    );
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});
