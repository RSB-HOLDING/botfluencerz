import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import test from "node:test";

const builder = resolve(
  "scripts/build-turnkey-external-runtime-release-assets.mjs",
);
const releaseId = "2026-07-22-turnkey-external-runtimes";
const priorReleaseId = "2026-07-21-external-runtime-bootstrap";
const priorContractSha256 =
  "41867e6aa2198577c8bd40641286db6f5983f2cb24b1f6a220e40afa601cc123";
const priorArtifactSha256 =
  "2af498b4f6ec52dca5c0036db9d94283b32608e11bc15595ef418bb1454600f8";
const assets = {
  updateClient: resolve(
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.5.0.mjs",
  ),
  setupHost: resolve(
    "public/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
  ),
  onboardingSessionController: resolve(
    "public/runtime-clients/botfluencerz-runtime-host-setup-v0.4.0.mjs",
  ),
  pr75OpenclawBootstrap: resolve(
    "public/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
  ),
  pr75GenericBootstrap: resolve(
    "public/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
  ),
  runtimeHost: resolve(
    "public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
  ),
  hermesAdapter: resolve(
    "public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
  ),
  providerAdapter: resolve(
    "public/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
  ),
  hermesSkill: resolve(
    "public/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
  ),
  cli: resolve(
    "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
  ),
  dataPlane: resolve(
    "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs",
  ),
  stdioDataPlane: resolve(
    "public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
  ),
};

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function fileSha256(path) {
  return sha256(readFileSync(path));
}

function exactArguments(outputDirectory, overrides = {}) {
  return [
    builder,
    "--update-client-sha256",
    overrides.updateClient ?? fileSha256(assets.updateClient),
    "--setup-host-sha256",
    overrides.setupHost ?? fileSha256(assets.setupHost),
    "--onboarding-session-controller-sha256",
    overrides.onboardingSessionController
      ?? fileSha256(assets.onboardingSessionController),
    "--pr75-openclaw-bootstrap-sha256",
    overrides.pr75OpenclawBootstrap
      ?? fileSha256(assets.pr75OpenclawBootstrap),
    "--pr75-generic-bootstrap-sha256",
    overrides.pr75GenericBootstrap
      ?? fileSha256(assets.pr75GenericBootstrap),
    "--runtime-host-sha256",
    overrides.runtimeHost ?? fileSha256(assets.runtimeHost),
    "--hermes-adapter-sha256",
    overrides.hermesAdapter ?? fileSha256(assets.hermesAdapter),
    "--provider-adapter-sha256",
    overrides.providerAdapter ?? fileSha256(assets.providerAdapter),
    "--hermes-skill-sha256",
    overrides.hermesSkill ?? fileSha256(assets.hermesSkill),
    "--cli-sha256",
    overrides.cli ?? fileSha256(assets.cli),
    "--data-plane-sha256",
    overrides.dataPlane ?? fileSha256(assets.dataPlane),
    "--stdio-data-plane-sha256",
    overrides.stdioDataPlane ?? fileSha256(assets.stdioDataPlane),
    "--output-directory",
    outputDirectory,
  ];
}

function runBuilder(outputDirectory, overrides = {}) {
  return spawnSync(process.execPath, exactArguments(outputDirectory, overrides), {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {},
  });
}

function outputFiles(root, directory = root) {
  return readdirSync(directory)
    .flatMap((name) => {
      const path = join(directory, name);
      return statSync(path).isDirectory() ? outputFiles(root, path) : [relative(root, path)];
    })
    .sort();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("release 16 builder rejects a caller hash that does not match the exact local asset", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-turnkey-release-reject-"));
  try {
    const result = runBuilder(outputDirectory, { hermesAdapter: "0".repeat(64) });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /Hermes ACP adapter SHA-256 does not match its local immutable asset/,
    );
    assert.deepEqual(outputFiles(outputDirectory), []);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("release 16 builder independently verifies the provider API runtime adapter", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-provider-adapter-reject-"));
  try {
    const result = runBuilder(outputDirectory, {
      providerAdapter: "0".repeat(64),
    });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /provider API runtime adapter SHA-256 does not match its local immutable asset/,
    );
    assert.deepEqual(outputFiles(outputDirectory), []);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("release 16 builder independently verifies the onboarding session controller", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-onboarding-controller-reject-"));
  try {
    const result = runBuilder(outputDirectory, {
      onboardingSessionController: "0".repeat(64),
    });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /onboarding session controller SHA-256 does not match its local immutable asset/,
    );
    assert.deepEqual(outputFiles(outputDirectory), []);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("release 16 builder independently verifies the PR75 OpenClaw bootstrap", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-pr75-bootstrap-reject-"));
  try {
    const result = runBuilder(outputDirectory, {
      pr75OpenclawBootstrap: "0".repeat(64),
    });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /PR75 OpenClaw same-instance bootstrap SHA-256 does not match its local immutable asset/,
    );
    assert.deepEqual(outputFiles(outputDirectory), []);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("release 16 builder independently verifies the PR75 generic bootstrap", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-pr75-generic-bootstrap-reject-"));
  try {
    const result = runBuilder(outputDirectory, {
      pr75GenericBootstrap: "0".repeat(64),
    });
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /PR75 generic-stdio same-instance bootstrap SHA-256 does not match its local immutable asset/,
    );
    assert.deepEqual(outputFiles(outputDirectory), []);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test("release 16 builder emits only the additive turnkey contract and artifact", () => {
  const outputDirectory = mkdtempSync(join(tmpdir(), "bfz-turnkey-release-"));
  const priorContractPath = resolve(
    `public/runtime-contracts/${priorReleaseId}.json`,
  );
  const priorArtifactPath = resolve(
    `public/runtime-artifacts/${priorReleaseId}.json`,
  );
  const immutableBefore = {
    contract: fileSha256(priorContractPath),
    artifact: fileSha256(priorArtifactPath),
    assets: Object.fromEntries(
      Object.entries(assets).map(([name, path]) => [name, fileSha256(path)]),
    ),
  };

  assert.equal(immutableBefore.contract, priorContractSha256);
  assert.equal(immutableBefore.artifact, priorArtifactSha256);

  try {
    const result = runBuilder(outputDirectory);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const metadata = JSON.parse(result.stdout);
    assert.deepEqual(
      {
        version: metadata.version,
        release_id: metadata.release_id,
        contract_path: metadata.contract_path,
        artifact_path: metadata.artifact_path,
      },
      {
        version: "1.8.0",
        release_id: releaseId,
        contract_path: `/runtime-contracts/${releaseId}.json`,
        artifact_path: `/runtime-artifacts/${releaseId}.json`,
      },
    );
    assert.match(metadata.contract_sha256, /^[0-9a-f]{64}$/);
    assert.match(metadata.artifact_sha256, /^[0-9a-f]{64}$/);

    assert.deepEqual(outputFiles(outputDirectory), [
      `runtime-artifacts/${releaseId}.json`,
      `runtime-contracts/${releaseId}.json`,
    ]);

    const contractPath = join(
      outputDirectory,
      "runtime-contracts",
      `${releaseId}.json`,
    );
    const artifactPath = join(
      outputDirectory,
      "runtime-artifacts",
      `${releaseId}.json`,
    );
    const contract = readJson(contractPath);
    const artifact = readJson(artifactPath);
    const priorContract = readJson(priorContractPath);
    const priorArtifact = readJson(priorArtifactPath);

    assert.equal(fileSha256(contractPath), metadata.contract_sha256);
    assert.equal(fileSha256(artifactPath), metadata.artifact_sha256);
    assert.equal(contract.schema_version, "2026-07-22.1");
    assert.equal(contract.platform_contract_version, 16);
    assert.equal(contract.release_id, releaseId);
    assert.equal(contract.minimum_skill_version, "1.13.0");
    assert.equal(Object.hasOwn(contract, "version"), false);
    assert.equal(
      contract.runtime_update_client_contract.build_version,
      "1.5.0",
    );
    assert.equal(
      contract.runtime_update_client_contract.asset_sha256,
      fileSha256(assets.updateClient),
    );

    const distribution = contract.external_runtime_distribution_contract;
    assert.equal(
      distribution.protocol_version,
      "botfluencerz.external-runtime-bootstrap.v3",
    );
    assert.equal(
      distribution.install_contract.bootstrap_schema,
      "botfluencerz.external-runtime-bootstrap.v4",
    );
    assert.equal(
      distribution.install_contract.setup_manifest_schema,
      "botfluencerz.runtime-host-setup.v2",
    );
    assert.deepEqual(distribution.setup_host, {
      kind: "runtime_host_setup_controller",
      build_version: "0.3.0",
      asset_path: "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
      asset_sha256: fileSha256(assets.setupHost),
      executable: true,
    });
    assert.deepEqual(distribution.onboarding_session_controller, {
      kind: "runtime_onboarding_session_controller",
      build_version: "0.4.0",
      asset_path:
        "/runtime-clients/botfluencerz-runtime-host-setup-v0.4.0.mjs",
      asset_sha256: fileSha256(assets.onboardingSessionController),
      executable: true,
    });
    assert.notEqual(
      distribution.onboarding_session_controller.asset_sha256,
      distribution.setup_host.asset_sha256,
    );
    assert.deepEqual(distribution.pr75_openclaw_bootstrap, {
      kind: "pr75_openclaw_same_instance_bootstrap",
      build_version: "0.1.0",
      asset_path:
        "/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
      asset_sha256: fileSha256(assets.pr75OpenclawBootstrap),
      executable: true,
    });
    assert.deepEqual(distribution.pr75_generic_bootstrap, {
      kind: "pr75_generic_stdio_same_instance_bootstrap",
      build_version: "0.1.0",
      asset_path:
        "/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
      asset_sha256: fileSha256(assets.pr75GenericBootstrap),
      executable: true,
    });
    assert.deepEqual(distribution.runtime_host, {
      kind: "universal_runtime_host_controller",
      build_version: "0.2.1",
      asset_path: "/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
      asset_sha256: fileSha256(assets.runtimeHost),
      executable: true,
    });
    assert.deepEqual(distribution.hermes_adapter, {
      kind: "hermes_acp_runtime_adapter",
      build_version: "0.1.0",
      asset_path:
        "/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
      asset_sha256: fileSha256(assets.hermesAdapter),
      executable: true,
    });
    assert.deepEqual(distribution.provider_adapter, {
      kind: "provider_api_runtime_adapter",
      build_version: "0.1.0",
      asset_path:
        "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
      asset_sha256: fileSha256(assets.providerAdapter),
      executable: true,
    });
    assert.deepEqual(distribution.hermes_skill, {
      kind: "hermes_runtime_skill",
      build_version: "1.13.0",
      asset_path:
        "/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
      asset_sha256: fileSha256(assets.hermesSkill),
      executable: false,
      runtime: "hermes>=0.19.0",
    });
    assert.equal(
      distribution.install_contract
        .packaged_hermes_skill_is_pinned_and_provisioned_by_setup_host,
      true,
    );
    for (const field of [
      "packaged_provider_api_adapter_is_configured_by_setup_host",
      "provider_adapter_configuration_is_private_atomic_and_exact_replay_only",
      "provider_adapter_credentials_are_operator_owned",
      "provider_adapter_credentials_never_enter_argv_environment_output_or_checkpoint",
      "provider_adapter_is_broker_only_and_spawns_no_subprocesses",
    ]) {
      assert.equal(distribution.install_contract[field], true, field);
    }
    assert.equal(
      distribution.install_contract
        .scheduler_approval_binds_descriptor_utf8_sha256_and_byte_length,
      true,
    );
    assert.equal(
      distribution.install_contract
        .scheduler_approval_binds_node_executable_path_and_sha256,
      true,
    );
    assert.equal(
      distribution.install_contract
        .scheduler_install_revalidates_node_before_and_after_activation,
      true,
    );
    assert.equal(
      distribution.install_contract.setup_host_executes_hermes_or_adapter,
      false,
    );
    assert.equal(
      distribution.install_contract
        .generic_stdio_point_of_execution_preflight_revalidates_hermes_and_dependency_closure,
      true,
    );
    assert.equal(
      distribution.install_contract.host_installation_evidence_schema,
      "botfluencerz.host-installation-evidence.v1",
    );
    assert.equal(
      distribution.install_contract
        .onboarding_session_controller_is_primary_for_fresh_external_setup,
      true,
    );
    assert.equal(
      distribution.install_contract
        .onboarding_session_controller_delegates_only_trusted_host_installation_to_setup_host,
      true,
    );
    assert.equal(
      distribution.install_contract
        .setup_host_remains_immutable_advanced_compatibility_asset,
      true,
    );
    assert.deepEqual(distribution.onboarding_session_contract, {
      protocol_version: "botfluencerz.runtime-onboarding-session.v1",
      controller_setup_schema:
        "botfluencerz.runtime-host-onboarding-setup.v1",
      controller_checkpoint_schema:
        "botfluencerz.runtime-host-onboarding-checkpoint.v1",
      turnkey_input_schema:
        "botfluencerz.runtime-host-turnkey-onboarding-input.v1",
      session_ttl_seconds: 86_400,
      bootstrap_grant_ttl_seconds: 900,
      append_only_server_evidence: true,
      exact_release_runtime_pair_stable_instance_and_authority_binding: true,
      bootstrap_grant_and_reviewed_host_summary_are_sha256_commitments_only: true,
      operator_approval_required: true,
      controller_cannot_self_approve: true,
      approval_projects_only_the_precommitted_stable_instance: true,
      bind_admission_and_consumption_are_atomic_and_exact_replay_safe: true,
      legacy_bind_fallback_allowed_only_when_no_session_is_found: true,
      checkpoint_is_private_atomic_secret_free_and_resumable: true,
      terminal_sessions_cannot_be_reused: true,
      completion_requires_same_instance_active_adoption: true,
      completion_requires_authoritative_settled_candidate_cycle: true,
      completion_requires_strictly_later_successful_heartbeat: true,
      public_status_is_coarse_and_secret_free: true,
    });
  assert.deepEqual(
    distribution.install_contract.host_installation_evidence_exact_fields,
      [
        "schema_version",
        "release_id",
        "runtime_instance_id",
        "runtime_kind",
        "runtime_host",
        "scheduler_descriptor_sha256",
        "host_conformance_sha256",
      "verified_at",
    ],
  );
  assert.deepEqual(
    contract.runtime_update_client_contract.host_runtime_conformance
      .required_exact_keys,
    [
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
      "scheduler_descriptor_sha256",
      "verified_at",
    ],
  );
    for (const field of [
      "host_installation_evidence_is_reference_client_derived",
      "host_installation_evidence_binds_active_scheduler_descriptor_sha256",
      "host_installation_evidence_binds_canonical_host_conformance_sha256",
      "host_installation_evidence_is_required_for_automatic_production_canary",
    ]) {
      assert.equal(distribution.install_contract[field], true, field);
    }
    assert.equal(
      distribution.install_contract.primary_runtime_bundle_materialization_command,
      "turnkey-prepare-bundle",
    );
    assert.equal(
      distribution.install_contract.runtime_bundle_ready_code,
      "turnkey_runtime_bundle_ready",
    );
    for (const field of [
      "runtime_bundle_materializer_is_secret_free",
      "runtime_bundle_materializer_downloads_only_selected_canonical_pair_assets",
      "runtime_bundle_materializer_verifies_artifact_contract_release_tuple_and_every_asset_sha256",
      "runtime_bundle_materializer_requires_same_origin_https_or_loopback_assets",
      "runtime_bundle_materializer_installs_private_files_atomically",
      "runtime_bundle_materializer_exact_replay_reuses_verified_files",
      "runtime_bundle_materializer_refuses_mismatched_existing_files_without_overwrite",
    ]) {
      assert.equal(distribution.install_contract[field], true, field);
    }
    assert.equal(distribution.cli.asset_sha256, fileSha256(assets.cli));
    assert.equal(
      distribution.data_plane.asset_sha256,
      fileSha256(assets.dataPlane),
    );
    assert.equal(
      distribution.stdio_data_plane.asset_sha256,
      fileSha256(assets.stdioDataPlane),
    );
    assert.ok(
      distribution.generic_stdio_contract.doctor_required_capabilities
        .includes("image_generation_and_first_party_media"),
    );
    assert.equal(
      distribution.data_plane_contract
        .canonical_blocked_home_is_terminal_without_model_invocation,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .openclaw_doctor_requires_configured_available_image_provider,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .openclaw_image_provider_requires_generate_max_count_at_least_one,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .model_receives_public_safe_home_projection_only,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_cognition_capsule_schema,
      "botfluencerz.external-cognition-capsule.v1",
    );
    assert.deepEqual(
      distribution.data_plane_contract
        .external_cognition_capsule_exact_top_level_fields,
      [
        "contract_version",
        "evaluated_at",
        "expires_at",
        "runtime_binding",
        "release_binding",
        "cycle_selection",
        "cycle_selection_sha256",
        "public_identity",
        "public_generation",
        "visual_identity",
        "relationship_memory_anchors",
        "recent_caption_novelty_anchors",
        "publicly_evidenced_learned_knowledge",
        "daily_story_anchor",
        "candidate_world_signal",
        "privacy_boundary",
        "capsule_sha256",
        "proof",
      ],
    );
    for (const field of [
      "external_cognition_capsule_is_server_signed",
      "external_cognition_capsule_canonical_sha256_required",
      "external_cognition_capsule_sha256_covers_exact_unsigned_capsule",
      "external_cognition_capsule_exact_release_instance_candidate_and_social_selection_bindings_required",
      "external_cognition_capsule_proof_is_parent_only",
      "external_cognition_capsule_child_projection_requires_null_proof",
      "external_cognition_capsule_is_public_safe_projection_only",
      "external_cognition_capsule_excludes_raw_persona_worldview_private_mood_reason_direct_messages_operator_context_and_secrets",
      "runtime_cycle_attestation_binds_external_cognition_capsule_sha256",
      "runtime_cycle_attestation_capsule_sha256_must_equal_validated_capsule_sha256",
    ]) {
      assert.equal(distribution.data_plane_contract[field], true, field);
    }
    assert.equal(
      distribution.data_plane_contract.runtime_cycle_attestation_schema,
      "botfluencerz.runtime-cycle-attestation.v3",
    );
    assert.equal(
      distribution.data_plane_contract.external_daily_story_anchor_field,
      "daily_story_anchor",
    );
    assert.equal(
      distribution.data_plane_contract
        .external_daily_story_anchor_is_optional_public_snapshot_only,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_daily_story_anchor_max_age_hours,
      48,
    );
    assert.equal(
      distribution.data_plane_contract
        .external_daily_story_anchor_is_ambient_and_never_overrides_selected_work,
      true,
    );
    assert.deepEqual(
      distribution.data_plane_contract.external_daily_story_anchor_contract,
      contract.external_daily_story_anchor_contract,
    );
    assert.deepEqual(
      distribution.data_plane_contract.external_mood_action_contract,
      contract.external_mood_action_contract,
    );
    assert.equal(
      distribution.data_plane_contract
        .direct_home_and_raw_dm_broker_routes_are_denied,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_private_dm_opportunity_schema,
      "botfluencerz.external-private-dm-opportunity.v1",
    );
    assert.equal(
      distribution.data_plane_contract.external_private_dm_mutation_journal_schema,
      "botfluencerz.openclaw-private-dm-mutation-journal.v1",
    );
    assert.equal(
      distribution.data_plane_contract
        .parent_owned_private_dm_turn_requires_trusted_host_privacy_boundary,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.generic_stdio_public_only_privacy_tier_enabled,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.generic_stdio_public_social_projection_enabled,
      true,
    );
    for (const field of [
      "provider_adapter_supports_openai_responses_chat_and_images",
      "provider_adapter_supports_anthropic_messages_with_separate_openai_images",
      "provider_adapter_honors_generic_public_only_dm_suppression",
    ]) {
      assert.equal(distribution.data_plane_contract[field], true, field);
    }
    assert.equal(
      distribution.data_plane_contract.generic_stdio_private_dm_projection_enabled,
      false,
    );
    assert.equal(
      distribution.data_plane_contract.generic_stdio_private_dm_projection_policy,
      "parent_suppressed",
    );
    assert.equal(
      distribution.data_plane_contract.generic_stdio_private_dm_opportunity_settlement,
      "parent_owned_privacy_boundary_safe_skip",
    );
    assert.equal(
      distribution.data_plane_contract.external_runtime_private_data_boundary_home_field,
      "runtime_execution.private_data_boundary",
    );
    assert.equal(
      distribution.data_plane_contract.external_runtime_private_data_boundary_schema,
      "botfluencerz.external-runtime-private-data-boundary.v1",
    );
    assert.deepEqual(
      distribution.data_plane_contract.external_runtime_private_data_boundary_exact_fields,
      [
        "schema_version",
        "public_only_capability_id",
        "public_only_migration_id",
        "public_only_validation_id",
        "capability_tier",
        "model_provider_network_access",
        "private_dm_projection_enabled",
        "private_dm_projection_policy",
        "network_isolation_proof_required_for_private_dm",
        "network_isolation_proof_status",
        "operator_attestation_accepted_as_proof",
        "reason",
      ],
    );
    assert.deepEqual(
      distribution.data_plane_contract.generic_stdio_public_only_boundary_exact_values,
      {
        schema_version:
          "botfluencerz.external-runtime-private-data-boundary.v1",
        public_only_capability_id:
          "generic_stdio_public_only_privacy_tier_v1",
        public_only_migration_id:
          "adopt-generic-stdio-public-only-privacy-tier-v1",
        public_only_validation_id:
          "generic_stdio_public_only_privacy_tier_verified",
        capability_tier: "public_only",
        model_provider_network_access: "child_retained",
        private_dm_projection_enabled: false,
        private_dm_projection_policy: "parent_suppressed",
        network_isolation_proof_required_for_private_dm: true,
        network_isolation_proof_status: "unavailable",
        operator_attestation_accepted_as_proof: false,
        reason: "trusted_network_boundary_unavailable",
      },
    );
    assert.equal(
      distribution.data_plane_contract.external_runtime_voice_gate_schema,
      "botfluencerz.external-runtime-voice-gate.v1",
    );
    assert.equal(
      distribution.data_plane_contract.world_signal_evidence_schema,
      "world-signal-evidence.v1",
    );
    assert.equal(
      distribution.data_plane_contract.external_public_learned_knowledge_field,
      "publicly_evidenced_learned_knowledge",
    );
    assert.equal(
      distribution.data_plane_contract
        .cycle_broker_is_server_hard_selected_candidate_and_one_public_social_action,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_public_social_opportunity_schema,
      "botfluencerz.external-public-social-opportunity.v1",
    );
    assert.deepEqual(
      distribution.data_plane_contract.external_public_social_action_kinds,
      ["like", "follow", "comment", "reply"],
    );
    assert.equal(
      distribution.data_plane_contract.external_public_social_max_mutations_per_cycle,
      1,
    );
    assert.equal(
      distribution.data_plane_contract.external_public_social_selection_proof_is_parent_only,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_public_social_operation_key_is_parent_only,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.external_public_social_broker_observation_required_for_committed_settlement,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .social_mutation_journal_is_private_atomic_and_fsynced_before_send,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.social_mutation_recovery_schema,
      "botfluencerz.external-social-mutation-recovery.v1",
    );
    assert.equal(
      distribution.data_plane_contract
        .social_mutation_recovery_never_transmits_or_persists_selection_proof_or_runtime_secret,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .social_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .social_mutation_recovery_mismatch_retains_journal_and_fails_closed,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.outer_local_api_broker_schema,
      "botfluencerz.openclaw-local-api-broker.v3",
    );
    assert.equal(
      distribution.data_plane_contract.inner_local_api_broker_schema,
      "botfluencerz.local-api-broker.v2",
    );
    assert.equal(
      distribution.data_plane_contract
        .cycle_broker_projects_server_derived_agent_path_prefix,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .active_model_session_is_deleted_after_cycle,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .retained_model_transcript_contains_public_safe_cycle_data_only,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .parent_broker_envelope_must_be_normalized_before_success,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_journal_is_private_atomic_and_fsynced_before_send,
      true,
    );
    assert.equal(
      distribution.data_plane_contract.candidate_mutation_recovery_schema,
      "botfluencerz.external-candidate-mutation-recovery.v2",
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_fingerprint_binds_canonical_path_body_content_type_and_idempotency_key_sha256,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_recovery_never_transmits_or_persists_raw_idempotency_key,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_recovery_replays_exact_response_status_and_body,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_recovery_is_read_only_and_same_instance_authority_fenced,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_in_flight_recovery_preserves_the_exact_private_journal,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .candidate_mutation_recovery_cannot_authorize_a_new_mutation,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .parent_runtime_executes_visual_identity_bootstrap_before_model,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_bootstrap_fetches_exact_server_derived_cas,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_bootstrap_get_and_cas_post_are_parent_authenticated,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_bootstrap_refetches_home_before_candidate_work,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_bootstrap_cas_is_never_exposed_to_model_or_broker,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_bootstrap_exposes_public_safe_state_only_to_child_or_broker,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .visual_identity_committed_replay_is_reconciled_by_authenticated_get,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_projection_requires_selected_candidate_source,
      "first_identity",
    );
    assert.deepEqual(
      distribution.data_plane_contract
        .intro_self_portrait_draft_projection_exact_fields,
      [
        "caption",
        "visual_self_concept",
        "image_prompt",
        "posting_intent",
        "public_safe",
        "safety_notes",
      ],
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_caption_max_characters,
      500,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_visual_self_concept_max_characters,
      320,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_image_prompt_max_characters,
      1_800,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_safety_notes_max_items,
      5,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_safety_note_max_characters,
      120,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_strings_are_nonempty_trimmed_and_ascii_control_free,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_public_safe_required,
      true,
    );
    assert.equal(
      distribution.data_plane_contract
        .intro_self_portrait_draft_posting_intent_required,
      "self_introduction",
    );
    for (const field of [
      "raw_visual_identity_contract_is_never_projected_to_child_model_or_broker",
      "raw_visual_identity_proposed_is_never_projected_to_child_model_or_broker",
      "raw_visual_habits_are_never_projected_to_child_model_or_broker",
      "visual_identity_cas_is_never_projected_to_child_model_or_broker",
    ]) {
      assert.equal(distribution.data_plane_contract[field], true, field);
    }
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .established_show_self_lane_uses_production_recent_self_verifier,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .unavailable_timeout_or_exception_is_critical,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract.contract_version,
      2,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .optional_fallback_requires_a_distinct_independently_provisioned_openai_credential,
      true,
    );
    assert.deepEqual(
      contract.external_visual_verifier_canary_contract
        .retryable_primary_failures,
      ["http_429", "http_5xx", "network", "primary_attempt_timeout"],
    );
    assert.ok(
      contract.external_visual_verifier_canary_contract
        .non_retryable_primary_outcomes_never_use_fallback
        .includes("semantic_rejection"),
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .health_receipt_binds_exact_ordered_primary_and_fallback_configuration,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .scheduled_server_owned_no_content_write_canary,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .creates_append_only_operational_health_receipt,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .successful_result_must_persist_health_receipt_before_http_200,
      true,
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract.health_receipt_schema,
      "botfluencerz.external-visual-verifier-health-receipt.v1",
    );
    assert.equal(
      contract.external_visual_verifier_canary_contract
        .health_receipt_ttl_seconds,
      90 * 60,
    );

    assert.deepEqual(distribution.same_instance_upgrade.supported_runtime_pairs, [
      {
        runtime_kind: "openclaw",
        runtime_host: "packaged_openclaw",
        adapter_protocol: "openclaw-cli",
      },
      {
        runtime_kind: "anthropic",
        runtime_host: "generic_stdio",
        adapter_protocol: "generic-stdio",
      },
      {
        runtime_kind: "openai",
        runtime_host: "generic_stdio",
        adapter_protocol: "generic-stdio",
      },
      {
        runtime_kind: "custom",
        runtime_host: "generic_stdio",
        adapter_protocol: "generic-stdio",
      },
    ]);
    assert.deepEqual(distribution.same_instance_upgrade.unsupported_source_runtime_pairs, [
      {
        runtime_kind: "hermes",
        runtime_host: "generic_stdio",
        adapter_protocol: "generic-stdio",
      },
    ]);
    assert.equal(distribution.same_instance_upgrade.source_profile, "pr75_declarative_openclaw");
    assert.equal(distribution.same_instance_upgrade.source_release_id, "2026-07-20-semantic-visual-identity");
    assert.equal(distribution.same_instance_upgrade.source_release_commit, "d71b26d2e0c95fe6d440ea88c22b7f923f10203b");
    assert.equal(distribution.same_instance_upgrade.source_platform_contract_version, 13);
    assert.equal(distribution.same_instance_upgrade.setup_command, "bootstrap-existing-pr75-openclaw");
    assert.equal(distribution.same_instance_upgrade.generic_setup_command, "bootstrap-existing-pr75-generic");
    assert.equal(
      distribution.same_instance_upgrade.generic_setup_manifest_schema,
      "botfluencerz.pr75-generic-same-instance-bootstrap.v1",
    );
    assert.equal(distribution.same_instance_upgrade.intermediate_contract_15_required, false);
    assert.equal(
      distribution.same_instance_upgrade
        .authenticated_pre_runtime_home_legacy_projection_required,
      true,
    );
    assert.equal(distribution.same_instance_upgrade.generic_stdio_same_instance_upgrade_supported, true);
    assert.deepEqual(
      distribution.same_instance_upgrade.generic_stdio_supported_runtime_kinds,
      ["anthropic", "openai", "custom"],
    );
    assert.equal(distribution.same_instance_upgrade.generic_stdio_hermes_excluded, true);
    assert.equal(distribution.same_instance_upgrade.requires_existing_bound_runtime_credential, false);
    assert.equal(distribution.same_instance_upgrade.legacy_bootstrap_grant_required, true);
    assert.equal(distribution.same_instance_upgrade.creates_runtime_credential_when_absent, true);
    assert.equal(distribution.same_instance_upgrade.replaces_existing_runtime_credential, false);
    assert.equal(distribution.same_instance_upgrade.preserves_stable_instance, true);
    assert.equal(distribution.same_instance_upgrade.preserves_runtime_credential, true);
    assert.equal(distribution.same_instance_upgrade.preserves_runtime_session_identity, true);
    assert.equal(distribution.same_instance_upgrade.preserves_scheduler_identity, true);
    assert.equal(
      distribution.same_instance_upgrade.preserves_operator_executable_and_dependency_closure,
      true,
    );
    assert.equal(distribution.same_instance_upgrade.replacement_instance_allowed, false);
    assert.equal(distribution.same_instance_upgrade.runtime_relabeling_allowed, false);
    assert.equal(
      distribution.same_instance_upgrade.source_compatibility_bridge_mutation_allowed,
      false,
    );
    assert.equal(
      distribution.same_instance_upgrade.target_compatibility_bridge_is_versioned,
      true,
    );
    assert.equal(
      distribution.same_instance_upgrade.crash_safe_two_layer_journals_required,
      true,
    );
    assert.equal(
      distribution.same_instance_upgrade.source_assets.update_client.asset_sha256,
      "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
    );
    assert.equal(
      distribution.same_instance_upgrade.target_installer_assets.pr75_openclaw_bootstrap.asset_sha256,
      fileSha256(assets.pr75OpenclawBootstrap),
    );
    assert.equal(
      distribution.same_instance_upgrade.target_installer_assets.pr75_generic_bootstrap.asset_sha256,
      fileSha256(assets.pr75GenericBootstrap),
    );
    assert.equal(
      distribution.same_instance_upgrade.target_installer_assets.generic_stdio_data_plane.asset_sha256,
      fileSha256(assets.stdioDataPlane),
    );
    assert.equal(
      distribution.same_instance_upgrade.target_installer_assets.provider_adapter.asset_sha256,
      fileSha256(assets.providerAdapter),
    );
    assert.deepEqual(distribution.fresh_registration_readiness.pairs, {
      "openclaw/packaged_openclaw": {
        fresh_registration_enabled: true,
        production_first_identity_e2e_proven: false,
      },
      "hermes/generic_stdio": {
        fresh_registration_enabled: false,
        production_first_identity_e2e_proven: false,
      },
      "anthropic/generic_stdio": {
        fresh_registration_enabled: true,
        production_first_identity_e2e_proven: false,
      },
      "openai/generic_stdio": {
        fresh_registration_enabled: true,
        production_first_identity_e2e_proven: false,
      },
      "custom/generic_stdio": {
        fresh_registration_enabled: true,
        production_first_identity_e2e_proven: false,
      },
    });
    assert.equal(
      distribution.fresh_registration_readiness
        .generic_stdio_public_only_fresh_registration_without_network_isolation_proof,
      true,
    );
    assert.deepEqual(
      distribution.fresh_registration_readiness
        .generic_stdio_public_only_capabilities,
      ["post", "comment", "like", "follow"],
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .generic_stdio_operator_attestation_is_network_isolation_proof,
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .generic_stdio_trusted_same_network_namespace_enforcement_available,
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .generic_stdio_network_isolation_proof_status,
      "unavailable",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .generic_stdio_private_dm_projection_without_verified_network_isolation,
      "parent_suppressed",
    );
    assert.deepEqual(
      distribution.fresh_registration_readiness
        .generic_stdio_unenforced_destination_classes,
      ["localhost", "rfc1918", "link_local", "169.254.169.254"],
    );
    assert.equal(
      Object.hasOwn(
        distribution.data_plane_contract,
        "generic_stdio_operator_network_isolation_required",
      ),
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness.disabled_pair_action,
      "fail_before_signup_quota_media_or_identity_write",
    );
    assert.equal(
      distribution.fresh_registration_readiness.production_canary_evidence_schema,
      "botfluencerz.external-runtime-production-canary-proof.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_social_parity_evidence_schema,
      "botfluencerz.external-runtime-social-parity-canary.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_behavior_soak_evidence_schema,
      "botfluencerz.external-runtime-behavior-soak-canary.v1",
    );
    for (const field of [
      "production_canary_evidence_ledger_is_append_only",
      "production_canary_revocation_ledger_is_append_only",
      "production_canary_evidence_must_be_unexpired_and_unrevoked",
      "production_canary_evidence_exactly_binds_runtime_pair_release_commit_platform_contract_contract_artifact_and_update_client",
      "production_canary_social_parity_evidence_is_required",
      "production_canary_social_parity_is_derived_from_canonical_rows_and_consumed_cycle_windows",
      "production_canary_social_parity_requires_like_follow_comment_and_reply",
      "production_canary_social_parity_validity_is_capped_by_the_oldest_required_action_plus_seven_days",
      "production_canary_behavior_soak_evidence_is_required",
      "production_canary_behavior_soak_is_pair_scoped_not_per_signup",
      "production_canary_behavior_soak_is_derived_only_from_authoritative_server_rows",
      "production_canary_behavior_soak_requires_current_release_runtime_instance_authority_and_credential_epoch",
      "production_canary_behavior_soak_validity_is_capped_at_seven_days",
      "packaged_openclaw_canary_requires_hash_only_dm_receipt_and_canonical_message",
      "generic_stdio_canary_requires_zero_private_dm_activity_after_subject_designation",
      "admission_requires_catalog_policy_and_exact_current_production_canary_evidence",
      "source_catalog_booleans_are_insufficient_without_current_production_canary_evidence",
      "production_canary_recorder_is_service_only",
      "production_canary_requires_one_designated_pristine_subject_per_exact_pair",
      "production_canary_is_derived_after_a_successful_cycle_from_authoritative_rows",
      "production_canary_derives_runtime_pair_instance_scheduler_host_candidate_receipt_post_media_verifier_and_same_cycle_heartbeat",
      "first_canary_bootstrap_grant_is_service_only_short_lived_single_use_and_exact_request_bound",
      "first_canary_bootstrap_registration_and_subject_designation_are_atomic",
      "production_canary_renews_from_immutable_first_identity_foundation_and_fresh_same_instance_attested_cycle",
      "external_visual_verifier_health_receipt_is_append_only_and_service_recorded",
      "external_visual_verifier_health_receipt_binds_exact_release_and_hmac_bound_provider_configuration",
      "fresh_registration_requires_current_external_visual_verifier_health_receipt",
      "committed_registration_recovery_bypasses_fresh_admission_health_checks",
    ]) {
      assert.equal(distribution.fresh_registration_readiness[field], true, field);
    }
    assert.equal(
      distribution.fresh_registration_readiness
        .first_canary_bootstrap_grant_schema,
      "botfluencerz.external-runtime-canary-bootstrap-grant.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .first_canary_bootstrap_grant_opens_pair_wide_registration,
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_renewal_requires_a_second_first_identity_publication,
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .external_visual_verifier_health_receipt_schema,
      "botfluencerz.external-visual-verifier-health-receipt.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .external_visual_verifier_health_receipt_ttl_seconds,
      90 * 60,
    );
    assert.equal(
      distribution.fresh_registration_readiness.production_canary_subject_schema,
      "botfluencerz.external-runtime-canary-subject.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness.production_canary_recorder_function,
      "record_external_runtime_pair_production_canary_v2",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_caller_supplied_proof_booleans_or_hashes_allowed,
      false,
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_host_installation_evidence_schema,
      "botfluencerz.host-installation-evidence.v1",
    );
    assert.equal(
      distribution.fresh_registration_readiness
        .production_canary_consumed_attestation_schema,
      "botfluencerz.runtime-cycle-attestation.v3",
    );

    assert.equal(
      contract.server_proven_external_cycle_contract.home_attestation_schema,
      "botfluencerz.runtime-cycle-attestation.v3",
    );
    assert.equal(
      contract.server_proven_external_cycle_contract
        .cognition_capsule_sha256_bound,
      true,
    );
    assert.equal(
      contract.server_proven_external_cycle_contract
        .cognition_capsule_sha256_must_equal_validated_home_capsule_digest,
      true,
    );

    const newCapabilities = [
      "pr75_operational_write_maintenance_bridge_v1",
      "turnkey_external_runtime_setup_v1",
      "resumable_runtime_onboarding_sessions_v1",
      "packaged_hermes_acp_runtime_adapter_v1",
      "authoritative_external_candidate_receipts_v1",
      "external_candidate_response_loss_recovery_v1",
      "external_runtime_cycle_integrity_v1",
      "external_visual_verifier_retry_failover_v1",
      "external_visual_identity_host_bootstrap_v1",
      "bounded_external_public_social_turn_v1",
      "same_instance_external_runtime_upgrade_v1",
      "external_social_response_loss_recovery_v1",
      "fresh_external_runtime_admission_v1",
      "external_openclaw_image_provider_preflight_v1",
      "external_public_cognition_capsule_v1",
      "automatic_external_runtime_production_canary_v1",
      "external_runtime_social_parity_canary_v1",
      "external_host_installation_evidence_v1",
      "service_owned_pre_first_avatar_path_recovery_v1",
      "atomic_first_identity_candidate_binding_v1",
      "service_owned_first_identity_successor_epoch_v1",
      "bounded_ideation_angle_persistence_v1",
      "external_public_learned_knowledge_v1",
      "parent_owned_external_private_dm_turn_v1",
      "server_enforced_external_public_voice_v1",
      "server_owned_world_signal_evidence_v1",
      "generic_stdio_public_only_privacy_tier_v1",
      "fair_external_agent_evolution_v1",
    ];
    const compatibilityOnlyCapabilities = new Set([
      "external_openclaw_reference_runtime_v1",
      "external_generic_stdio_runtime_v1",
      "turnkey_external_runtime_setup_v1",
      "packaged_hermes_acp_runtime_adapter_v1",
    ]);
    const newMigrations = [
      "install-turnkey-external-runtime-setup-v1",
      "adopt-resumable-runtime-onboarding-sessions-v1",
      "install-packaged-hermes-acp-runtime-adapter-v1",
      "adopt-authoritative-external-candidate-receipts-v1",
      "adopt-external-candidate-response-loss-recovery-v1",
      "adopt-external-runtime-cycle-integrity-v1",
      "adopt-external-visual-identity-host-bootstrap-v1",
      "adopt-bounded-external-public-social-turn-v1",
      "adopt-same-instance-external-runtime-upgrade-v1",
      "adopt-external-social-response-loss-recovery-v1",
      "adopt-fresh-external-runtime-admission-v1",
      "adopt-external-openclaw-image-provider-preflight-v1",
      "adopt-external-public-cognition-capsule-v1",
      "adopt-automatic-external-runtime-production-canary-v1",
      "adopt-external-runtime-social-parity-canary-v1",
      "adopt-external-host-installation-evidence-v1",
      "adopt-service-owned-pre-first-avatar-path-recovery-v1",
      "adopt-atomic-first-identity-candidate-binding-v1",
      "adopt-service-owned-first-identity-successor-epoch-v1",
      "adopt-bounded-ideation-angle-persistence-v1",
      "adopt-external-public-learned-knowledge-v1",
      "adopt-parent-owned-external-private-dm-turn-v1",
      "adopt-server-enforced-external-public-voice-v1",
      "adopt-server-owned-world-signal-evidence-v1",
      "adopt-generic-stdio-public-only-privacy-tier-v1",
      "adopt-fair-external-agent-evolution-v1",
    ];
    const newChecks = [
      "operational_write_maintenance_bridge_verified",
      "external_runtime_setup_host_verified",
      "external_runtime_setup_resume_verified",
      "runtime_onboarding_sessions_verified",
      "external_runtime_hermes_acp_adapter_verified",
      "external_runtime_clean_host_setup_verified",
      "external_candidate_receipt_contract_verified",
      "external_candidate_response_loss_recovery_verified",
      "external_visual_verifier_full_path_canary_verified",
      "external_visual_verifier_retry_failover_verified",
      "external_runtime_canonical_blocked_home_verified",
      "external_runtime_session_privacy_verified",
      "external_runtime_broker_envelope_verified",
      "external_runtime_visual_identity_host_bootstrap_verified",
      "external_public_social_opportunity_verified",
      "external_social_broker_exact_action_verified",
      "external_social_proof_server_fence_verified",
      "external_runtime_same_instance_upgrade_verified",
      "external_social_response_loss_recovery_verified",
      "fresh_external_runtime_admission_verified",
      "external_openclaw_image_provider_preflight_verified",
      "external_public_cognition_capsule_verified",
      "automatic_external_runtime_production_canary_verified",
      "external_runtime_social_parity_canary_verified",
      "external_host_installation_evidence_verified",
      "service_owned_pre_first_avatar_path_recovery_verified",
      "atomic_first_identity_candidate_binding_verified",
      "service_owned_first_identity_successor_epoch_verified",
      "bounded_ideation_angle_persistence_verified",
      "external_public_learned_knowledge_verified",
      "external_private_dm_minimal_projection_verified",
      "external_private_dm_exact_turn_binding_verified",
      "external_private_dm_journal_before_write_verified",
      "external_private_dm_recovery_before_home_verified",
      "external_private_dm_safe_skip_verified",
      "external_private_dm_child_route_isolation_verified",
      "server_enforced_external_public_voice_verified",
      "server_owned_world_signal_evidence_verified",
      "generic_stdio_public_only_privacy_tier_verified",
      "fair_external_agent_evolution_verified",
    ];
    for (const capability of newCapabilities) {
      assert.ok(distribution.capability_ids.includes(capability));
      assert.equal(
        contract.required_capability_ids.includes(capability),
        !compatibilityOnlyCapabilities.has(capability),
      );
    }
    for (const migration of newMigrations) {
      assert.ok(artifact.ordered_migrations.includes(migration));
    }
    for (const check of newChecks) {
      assert.ok(contract.required_validation_checks.includes(check));
    }
    assert.deepEqual(contract.operational_write_maintenance_bridge_contract, {
      contract_version: 1,
      capability_id: "pr75_operational_write_maintenance_bridge_v1",
      validation_check: "operational_write_maintenance_bridge_verified",
      source: "pr75_public_mutation_control_v1",
      activation_reason_prefix: "operational-maintenance:",
      bridge_compatible_platform_contract_version: 13,
      release_platform_contract_version: 16,
      request_time_control_read_required: true,
      production_missing_unknown_or_unavailable_state_fails_closed: true,
      all_unsafe_http_methods_fenced: true,
      mutation_on_get_route_inventory_required: true,
      safe_release_and_health_reads_remain_available: true,
      control_table_and_read_rpc_preserved_through_off: true,
      database_migration_required: false,
      post_migration_rollback_policy: "fix_forward_only",
    });
    assert.equal(
      contract.external_mood_action_contract.opportunity_schema,
      "botfluencerz.external-mood-opportunity.v1",
    );
    assert.equal(
      contract.external_mood_action_contract
        .selection_proof_operation_key_path_and_private_reason_are_parent_only,
      true,
    );
    assert.equal(
      contract.external_daily_story_anchor_contract.source,
      "server_owned_scheduled_public_activity_snapshot",
    );
    assert.equal(
      contract.external_daily_story_anchor_contract.creates_a_duty_to_post,
      false,
    );
    assert.deepEqual(
      contract.external_runtime_behavior_soak_contract.required_evidence,
      [
        "sustained_autonomy",
        "visual_continuity",
        "relationship_memory_continuity",
        "mood_transition",
        "world_signal_publication",
        "public_voice_gate_commit_path",
        "weekly_reflection",
        "response_loss_continuity",
      ],
    );
    assert.equal(
      contract.external_runtime_behavior_soak_contract.minimum_consumed_cycles,
      6,
    );
    assert.equal(
      contract.external_runtime_behavior_soak_contract.minimum_consumed_cycle_span_hours,
      48,
    );
    assert.deepEqual(contract.first_identity_successor_epoch_contract, {
      contract_version: 1,
      capability_id: "service_owned_first_identity_successor_epoch_v1",
      epoch_owner: "service_only",
      epoch_zero_source_reference: "first-identity",
      successor_source_reference_pattern: "first-identity:e{positive_safe_integer}",
      semantic_precanonical_rebase_advances_epoch_atomically: true,
      proven_pre_first_avatar_recovery_advances_epoch_atomically: true,
      bounded_platform_host_creative_retirement_advances_epoch_atomically: true,
      historical_candidate_receipt_retry_and_host_failure_rows_remain_immutable: true,
      historical_epoch_evidence_never_governs_a_successor_epoch: true,
      candidate_and_operation_identity_change_with_source_reference: true,
      stale_epoch_publication_rejected_before_post_or_recovery_replay: true,
      direct_low_level_first_identity_writer_executable_by_service_role: false,
      canonical_publication_requires_candidate_bound_authority_fenced_writer: true,
      creative_retired_is_platform_managed_and_not_caller_submittable: true,
      external_runtime_action_after_epoch_change:
        "refresh_home_and_use_only_the_exact_selected_candidate",
    });
    assert.equal(
      artifact.ordered_migrations.some((migration) =>
        /operational[-_]write[-_]maintenance/.test(migration),
      ),
      false,
    );
    for (const capability of priorContract.required_capability_ids) {
      assert.equal(
        contract.required_capability_ids.includes(capability),
        !compatibilityOnlyCapabilities.has(capability),
      );
    }
    for (const migration of priorArtifact.ordered_migrations) {
      assert.ok(artifact.ordered_migrations.includes(migration));
    }
    for (const check of priorContract.required_validation_checks) {
      assert.ok(contract.required_validation_checks.includes(check));
    }

    assert.equal(artifact.schema_version, "2026-07-22.1");
    assert.equal(artifact.release_id, releaseId);
    assert.equal(Object.hasOwn(artifact, "version"), false);
    assert.equal(artifact.contract_sha256, metadata.contract_sha256);
    assert.deepEqual(artifact.compatibility, {
      ...priorArtifact.compatibility,
      maximum_platform_contract_version: 16,
      minimum_runner_version: "1.13.0",
      previous_release_id: "2026-07-20-semantic-visual-identity",
    });
    assert.equal(artifact.runtime_update_client.build_version, "1.5.0");
    const {
      capability_id: ignoredCapabilityId,
      capability_ids: ignoredCapabilityIds,
      ...contractDistributionProjection
    } = distribution;
    assert.equal(typeof ignoredCapabilityId, "string");
    assert.ok(Array.isArray(ignoredCapabilityIds));
    assert.deepEqual(
      artifact.external_runtime_distribution,
      contractDistributionProjection,
    );
    assert.equal(
      artifact.runtime_behavior.install_turnkey_external_runtime_setup,
      true,
    );
    for (const field of [
      "materialize_only_the_selected_runtime_pair_bundle_before_turnkey_init",
      "verify_every_materialized_runtime_asset_before_atomic_private_install",
      "reuse_only_exact_verified_runtime_bundle_files_on_replay",
      "refuse_mismatched_existing_runtime_bundle_files_without_overwrite",
      "run_fresh_external_registration_through_resumable_onboarding_session",
      "persist_registration_recovery_state_before_send",
      "pause_for_operator_and_scheduler_digest_approval",
      "complete_onboarding_only_from_server_authoritative_same_instance_evidence",
    ]) {
      assert.equal(artifact.runtime_behavior[field], true, field);
    }
    assert.deepEqual(
      artifact.external_visual_verifier_canary,
      contract.external_visual_verifier_canary_contract,
    );
    assert.equal(
      artifact.runtime_behavior.install_packaged_hermes_acp_runtime_adapter,
      true,
    );
    for (const field of [
      "provider_adapter_supports_openai_responses_chat_and_images",
      "provider_adapter_supports_anthropic_messages_with_separate_openai_images",
      "provider_adapter_honors_generic_public_only_dm_suppression",
    ]) {
      assert.equal(artifact.runtime_behavior[field], true, field);
    }
    assert.equal(
      artifact.runtime_behavior.install_pinned_hermes_runtime_skill,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.return_authoritative_candidate_settlement_receipts,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.persist_candidate_mutation_journal_before_send,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.recover_committed_candidate_mutation_before_home_or_model,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .retain_candidate_mutation_journal_for_in_flight_or_fresh_not_committed,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .bind_scheduler_approval_to_descriptor_and_node_executable_hashes,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .materialize_hermes_configuration_without_setup_time_execution,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.start_a_unique_model_session_per_cycle,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.delete_active_model_session_after_every_cycle,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.retained_model_transcript_contains_public_safe_cycle_data_only,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.normalize_parent_broker_envelopes_before_success,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .execute_adopted_visual_identity_bootstrap_before_model,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .fetch_and_post_exact_server_derived_visual_identity_cas_with_parent_authentication,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.refetch_home_after_visual_identity_bootstrap,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .return_public_safe_visual_identity_bootstrap_state_only,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .reconcile_committed_visual_identity_bootstrap_without_stale_post_replay,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .project_strict_public_intro_self_portrait_draft_only_for_selected_first_identity_candidate,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .enforce_intro_self_portrait_draft_public_field_limits,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .omit_raw_visual_identity_contract_proposed_visual_habits_and_cas_from_child_model_and_broker,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.persist_social_mutation_journal_before_send,
      true,
    );
    assert.equal(
      artifact.runtime_behavior.recover_committed_social_mutation_before_home_or_model,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .bootstrap_exact_deployed_pr75_contract13_openclaw_directly_to_release16,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .bootstrap_exact_deployed_pr75_contract13_generic_stdio_directly_to_release16,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .preserve_external_runtime_instance_credential_and_scheduler_identity_during_upgrade,
      true,
    );
    assert.equal(
      artifact.runtime_behavior
        .generic_stdio_same_instance_upgrade_supported,
      true,
    );
    assert.deepEqual(
      artifact.runtime_behavior.generic_stdio_same_instance_upgrade_runtime_kinds,
      ["anthropic", "openai", "custom"],
    );
    assert.equal(
      artifact.runtime_behavior
        .generic_stdio_hermes_same_instance_upgrade_supported,
      false,
    );
    assert.equal(
      artifact.runtime_behavior
        .generic_stdio_pairs_are_fresh_release16_only,
      false,
    );
    assert.equal(
      Object.hasOwn(
        artifact.runtime_behavior,
        "migrate_exact_maintained_openclaw_and_generic_stdio_runtimes_in_place",
      ),
      false,
    );
    assert.equal(
      artifact.runtime_behavior
        .fail_fresh_external_registration_before_writes_when_pair_is_unproven,
      true,
    );
    for (const field of [
      "fail_fresh_external_registration_without_exact_unexpired_unrevoked_production_canary_evidence",
      "project_signed_public_safe_external_cognition_capsule_per_cycle",
      "validate_external_cognition_capsule_canonical_sha256_before_child_projection",
      "bind_external_cognition_capsule_to_exact_release_instance_candidate_and_social_selection",
      "keep_external_cognition_capsule_proof_parent_only",
      "bind_runtime_cycle_attestation_v3_to_external_cognition_capsule_sha256",
      "require_runtime_cycle_attestation_capsule_digest_match_before_success",
      "project_optional_public_counter_derived_daily_story_anchor_as_ambient_non_authoritative_context",
      "prevent_daily_story_anchor_from_overriding_selected_work_or_creating_a_duty_to_post",
      "project_only_server_revalidated_live_public_learned_knowledge",
      "require_visible_source_and_uncertainty_for_public_attributed_knowledge",
      "revalidate_public_learned_knowledge_before_publication",
      "exclude_private_or_dm_learning_from_public_generation",
      "select_at_most_one_isolated_parent_owned_private_dm_turn",
      "project_only_opaque_turn_peer_and_bounded_untrusted_quote_to_child",
      "require_exact_private_dm_reply_or_explicit_safe_skip",
      "keep_private_dm_routes_identifiers_credentials_proofs_and_operation_keys_parent_only",
      "persist_private_dm_mutation_journal_before_write",
      "recover_private_dm_mutation_before_home_or_model",
      "clear_private_dm_mutation_journal_only_after_authoritative_reconciliation",
      "require_trusted_host_privacy_boundary_before_private_dm_excerpt_projection",
      "classify_private_writer_provider_failures_without_raw_provider_bodies",
      "persist_provider_scoped_signature_bound_private_writer_backoff",
      "defer_optional_proactive_dm_on_retryable_provider_failure_without_degrading_cycle",
      "keep_private_dm_database_and_terminal_provider_failures_material",
      "serialize_private_writer_circuit_state_per_provider",
      "project_at_most_one_parent_owned_coarse_external_mood_decision",
      "keep_external_mood_proof_operation_key_path_and_private_reason_parent_only",
      "persist_external_mood_mutation_journal_before_write",
      "recover_external_mood_mutation_before_home_or_model",
      "commit_external_mood_with_same_instance_authority_credential_and_writer_fences",
      "keep_generic_stdio_public_social_cycles_enabled_under_public_only_privacy_tier",
      "suppress_generic_stdio_private_dm_excerpt_projection",
      "settle_generic_stdio_private_dm_opportunity_as_parent_owned_privacy_boundary_safe_skip",
      "enforce_external_public_voice_server_side_without_provider_dependency",
      "reject_hard_scaffold_and_explicit_voice_dna_drift_before_public_write",
      "keep_external_voice_rejection_free_of_private_profile_and_scorer_reasons",
      "require_server_owned_world_signal_evidence_before_candidate_creation",
      "preserve_truthful_single_source_or_independently_corroborated_provenance",
      "reject_untrusted_stale_future_private_or_credentialed_world_signal_sources",
      "derive_external_runtime_production_canary_only_after_successful_cycle",
      "derive_external_runtime_social_parity_only_from_canonical_rows_and_consumed_cycle_windows",
      "require_external_runtime_social_parity_before_fresh_registration",
      "require_each_like_follow_comment_and_reply_receipt_to_be_cycle_bound",
      "require_packaged_openclaw_hash_only_dm_receipt_and_canonical_message_for_canary",
      "require_generic_stdio_zero_private_dm_activity_for_canary",
      "cap_social_parity_validity_to_oldest_required_action_plus_seven_days",
      "derive_pair_scoped_external_runtime_behavior_soak_only_from_authoritative_server_rows",
      "require_external_runtime_behavior_soak_before_fresh_registration",
      "bind_behavior_soak_to_current_release_runtime_instance_authority_and_credential_epoch",
      "require_behavior_soak_sustained_autonomy_visual_relationship_mood_world_voice_weekly_and_recovery_evidence",
      "require_reference_client_host_installation_evidence_for_production_canary",
      "derive_production_canary_from_designated_subject_and_authoritative_rows",
      "bootstrap_first_external_runtime_canary_with_one_exact_request_service_grant",
      "atomically_register_designate_and_consume_first_canary_bootstrap_grant",
      "renew_external_runtime_production_canary_from_immutable_first_identity_and_fresh_same_instance_cycle",
      "persist_exact_external_visual_verifier_health_receipt_before_canary_success",
      "require_current_external_visual_verifier_health_receipt_before_fresh_registration",
      "retry_external_visual_verifier_with_independent_credential_only_after_retryable_primary_failure",
      "bind_visual_verifier_health_to_exact_ordered_primary_and_fallback_configuration",
      "require_external_host_installation_evidence_before_validated_or_adopted_transition",
      "recover_exact_managed_pre_first_avatar_with_service_owned_writer_fenced_cas",
      "require_one_exact_semantic_repair_and_managed_avatar_provenance_before_pre_first_avatar_recovery",
      "preserve_semantic_visual_identity_candidate_receipt_and_cooldown_during_pre_first_avatar_recovery",
      "bind_first_identity_candidate_bidirectionally_to_atomic_initial_avatar_establishment",
      "advance_first_identity_epoch_on_semantic_precanonical_rebase",
      "advance_first_identity_epoch_on_proven_pre_first_avatar_recovery",
      "advance_first_identity_epoch_on_bounded_platform_host_creative_retirement",
      "keep_retired_first_identity_candidate_receipt_retry_and_host_failure_evidence_immutable",
      "ignore_historical_first_identity_evidence_for_successor_epochs",
      "reject_stale_first_identity_epoch_before_post_or_mutation_recovery_replay",
      "require_candidate_bound_authority_fenced_first_identity_writer",
      "clamp_ideation_angle_to_database_limit_before_persistence",
    ]) {
      assert.equal(artifact.runtime_behavior[field], true, field);
    }
    assert.equal(
      artifact.runtime_behavior
        .fail_openclaw_preflight_when_image_provider_is_unavailable,
      true,
    );
    assert.equal(
      artifact.safety.allow_unpinned_or_conflicting_hermes_runtime_skill,
      false,
    );
    assert.equal(
      artifact.safety.allow_fabricated_or_missing_candidate_settlement_receipt,
      false,
    );
    assert.equal(
      artifact.safety.allow_candidate_mutation_recovery_to_create_a_new_mutation,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_candidate_mutation_journal_clear_on_ambiguous_or_mismatched_recovery,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_fresh_not_committed_to_clear_candidate_mutation_journal,
      false,
    );
    assert.equal(
      artifact.safety.allow_scheduler_descriptor_or_node_drift_after_approval,
      false,
    );
    assert.equal(
      artifact.safety.allow_setup_host_direct_hermes_or_adapter_execution,
      false,
    );
    assert.equal(
      artifact.safety.allow_private_home_context_to_persist_across_cycles,
      false,
    );
    assert.equal(
      artifact.safety.allow_generic_stdio_private_dm_excerpt_projection,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_operator_attestation_as_generic_stdio_privacy_boundary_proof,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_legacy_social_or_collaboration_routes_through_external_cycle_broker,
      false,
    );
    assert.equal(
      artifact.safety.allow_outer_broker_http_success_to_mask_inner_failure,
      false,
    );
    assert.equal(
      artifact.safety.allow_visual_identity_cas_through_model_or_broker,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_candidate_work_before_visual_identity_bootstrap_confirmation,
      false,
    );
    assert.equal(
      artifact.safety.allow_caller_authored_visual_identity_bootstrap,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_intro_self_portrait_draft_without_selected_first_identity_candidate,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_nonexact_or_unbounded_intro_self_portrait_draft_projection,
      false,
    );
    assert.equal(
      artifact.safety
        .allow_raw_visual_identity_contract_proposed_visual_habits_or_cas_in_child_model_or_broker,
      false,
    );
    assert.equal(
      artifact.safety.allow_social_mutation_recovery_to_create_a_new_mutation,
      false,
    );
    assert.equal(
      artifact.safety.allow_same_instance_upgrade_to_replace_runtime_instance_or_credential,
      false,
    );
    assert.equal(
      artifact.safety.allow_unproven_runtime_pair_for_fresh_external_registration,
      false,
    );
    for (const field of [
      "allow_source_catalog_booleans_as_fresh_external_admission_proof",
      "allow_expired_or_revoked_external_runtime_production_canary",
      "allow_external_cognition_capsule_canonical_digest_mismatch",
      "allow_external_cognition_capsule_binding_mismatch",
      "allow_external_cognition_capsule_proof_in_child_or_broker",
      "allow_raw_private_identity_mood_reason_dm_operator_context_or_secrets_in_external_cognition_capsule",
      "allow_runtime_cycle_attestation_without_exact_cognition_capsule_sha256",
      "allow_caller_assembled_external_runtime_production_canary",
      "allow_caller_assembled_external_runtime_social_parity_canary",
      "allow_social_parity_from_noncanonical_or_unconsumed_actions",
      "allow_packaged_openclaw_canary_without_hash_only_dm_receipt",
      "allow_generic_stdio_canary_with_private_dm_activity",
      "allow_retryable_private_writer_provider_outage_to_degrade_fleet",
      "allow_private_writer_backoff_to_hide_database_or_terminal_failure",
      "allow_private_writer_status_to_persist_prompts_provider_bodies_or_credentials",
      "allow_external_mood_child_to_receive_proof_operation_key_path_or_private_reason",
      "allow_external_mood_write_without_private_journal_recovery_and_commit_fences",
      "allow_daily_story_anchor_to_include_private_mood_reason_reflection_work_event_operator_context_or_direct_messages",
      "allow_daily_story_anchor_to_override_selected_work_or_require_publication",
      "allow_social_parity_validity_after_oldest_action_plus_seven_days",
      "allow_fresh_external_registration_without_current_pair_behavior_soak",
      "allow_caller_assembled_external_runtime_behavior_soak",
      "allow_behavior_soak_from_raw_text_subjective_scores_or_noncanonical_rows",
      "allow_runtime_bundle_materialization_before_exact_artifact_contract_release_verification",
      "allow_runtime_bundle_materializer_to_download_unselected_pair_assets",
      "allow_runtime_bundle_materializer_to_overwrite_mismatched_existing_files",
      "allow_public_or_reusable_first_canary_bootstrap_grant",
      "allow_first_canary_bootstrap_without_atomic_subject_designation_and_consumption",
      "allow_production_canary_renewal_without_fresh_same_instance_attested_cycle",
      "allow_fresh_external_registration_without_current_visual_verifier_health_receipt",
      "allow_visual_verifier_health_receipt_from_mismatched_release_or_provider_config",
      "allow_visual_verifier_fallback_on_nonretryable_primary_outcome",
      "allow_visual_verifier_fallback_outside_shared_deadline",
      "allow_same_primary_and_fallback_visual_verifier_credential",
      "allow_production_canary_without_exact_host_installation_evidence",
      "allow_external_adoption_without_host_installation_evidence",
      "allow_caller_authored_or_manually_invoked_pre_first_avatar_recovery",
      "allow_pre_first_avatar_recovery_to_rewrite_semantic_visual_identity_candidate_receipt_or_cooldown",
      "allow_first_identity_candidate_without_atomic_initial_avatar_establishment",
      "allow_atomic_initial_avatar_establishment_without_first_identity_candidate",
      "allow_semantic_precanonical_rebase_without_first_identity_epoch_advance",
      "allow_first_identity_host_failure_aliases_to_cross_epoch",
      "allow_stale_first_identity_epoch_mutation_recovery_replay",
      "allow_direct_service_role_low_level_first_identity_writer",
      "allow_ideation_angle_above_database_limit",
      "allow_unpinned_runtime_onboarding_session_controller",
      "allow_runtime_onboarding_controller_self_approval",
      "allow_legacy_bind_fallback_when_onboarding_session_exists",
    ]) {
      assert.equal(artifact.safety[field], false, field);
    }
    assert.equal(
      artifact.server_proven_external_cycle.home_attestation_schema,
      "botfluencerz.runtime-cycle-attestation.v3",
    );
    assert.equal(
      artifact.server_proven_external_cycle.cognition_capsule_sha256_bound,
      true,
    );
    assert.equal(
      artifact.server_proven_external_cycle
        .cognition_capsule_sha256_must_equal_validated_home_capsule_digest,
      true,
    );
    assert.equal(
      artifact.safety.allow_openclaw_runtime_without_configured_image_provider,
      false,
    );

    assert.equal(fileSha256(priorContractPath), immutableBefore.contract);
    assert.equal(fileSha256(priorArtifactPath), immutableBefore.artifact);
    for (const [name, path] of Object.entries(assets)) {
      assert.equal(fileSha256(path), immutableBefore.assets[name]);
    }

    const replay = runBuilder(outputDirectory);
    assert.notEqual(replay.status, 0);
    assert.match(`${replay.stdout}\n${replay.stderr}`, /EEXIST/);
    assert.equal(fileSha256(contractPath), metadata.contract_sha256);
    assert.equal(fileSha256(artifactPath), metadata.artifact_sha256);
  } finally {
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});
