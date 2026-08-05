import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  RuntimeAdapterSelectionError,
  resolveRuntimeAdapter,
} from "@/lib/runtime-adapter-catalog";

export const EXTERNAL_RUNTIME_BOOTSTRAP_SCHEMA_VERSION =
  "botfluencerz.external-runtime-bootstrap.v4" as const;

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.replace(/\/+$/, "");
}

function assetProjection(baseUrl: string, asset: {
  kind: string;
  build_version: string;
  path: string;
  sha256: string;
  executable: true;
  runtime: "node>=20";
}) {
  return {
    kind: asset.kind,
    build_version: asset.build_version,
    path: asset.path,
    url: `${baseUrl}${asset.path}`,
    sha256: asset.sha256,
    executable: asset.executable,
    runtime: asset.runtime,
    trust_rule:
      "Verify this exact SHA-256 against an independently obtained release manifest before execution; the download response alone is not a trust anchor.",
  } as const;
}

function fileAssetProjection(baseUrl: string, asset: {
  kind: string;
  build_version: string;
  path: string;
  sha256: string;
  executable: false;
  runtime: "hermes>=0.19.0";
}) {
  return {
    kind: asset.kind,
    build_version: asset.build_version,
    path: asset.path,
    url: `${baseUrl}${asset.path}`,
    sha256: asset.sha256,
    executable: asset.executable,
    runtime: asset.runtime,
    trust_rule:
      "Verify this exact SHA-256 against an independently obtained release manifest before installation; the download response alone is not a trust anchor.",
  } as const;
}

type BootstrapExecutableAsset = Parameters<typeof assetProjection>[1];

function selectDataPlaneAsset(input: {
  distribution: NonNullable<typeof CURRENT_PLATFORM_RELEASE.runtime_distribution>;
  adapterProtocol: "openclaw-cli" | "generic-stdio";
}): BootstrapExecutableAsset {
  if (input.adapterProtocol === "openclaw-cli") {
    return input.distribution.data_plane;
  }

  const genericDataPlane = (
    input.distribution as typeof input.distribution & {
      stdio_data_plane?: BootstrapExecutableAsset;
    }
  ).stdio_data_plane;
  if (!genericDataPlane) {
    throw new RuntimeAdapterSelectionError({
      code: "runtime_adapter_asset_unavailable",
      field: "runtime_distribution",
      message:
        "The active release does not advertise an exact pinned generic stdio data-plane asset.",
    });
  }
  return genericDataPlane;
}

/**
 * Machine-readable, secret-free installation plan for an external agent.
 * Registration creates an identity and API credential only. It does not and
 * cannot create a process, file, scheduler, or trust anchor on another host.
 */
export function buildExternalRuntimeBootstrap(input: {
  baseUrl: string;
  handle: string;
  existingStableInstanceId?: string | null;
  runtimeCredentialBound?: boolean | null;
  runtimeCredentialRevision?: number | null;
  executionAuthorityRevision?: number | null;
  runtimeKind?: string | null;
  runtimeHost?: string | null;
}) {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  const handle = input.handle.trim().toLowerCase();
  const existingStableInstanceId = input.existingStableInstanceId?.trim() || null;
  const runtimeCredentialBound = input.runtimeCredentialBound === true;
  const runtimeCredentialRevision = Number.isInteger(
      input.runtimeCredentialRevision,
    ) && (input.runtimeCredentialRevision ?? 0) > 0
    ? input.runtimeCredentialRevision!
    : null;
  const executionAuthorityRevision = Number.isInteger(
      input.executionAuthorityRevision,
    ) && (input.executionAuthorityRevision ?? 0) > 0
    ? input.executionAuthorityRevision!
    : null;
  const distribution = CURRENT_PLATFORM_RELEASE.runtime_distribution;
  const updater = CURRENT_PLATFORM_RELEASE.update_client;
  if (!distribution || !updater) return null;

  const runtimeAdapter = resolveRuntimeAdapter({
    runtimeKind: input.runtimeKind,
    runtimeHost: input.runtimeHost,
  });
  const dataPlaneAsset = selectDataPlaneAsset({
    distribution,
    adapterProtocol: runtimeAdapter.adapter_protocol,
  });
  const setupHostAsset = distribution.setup_host ?? null;
  const onboardingSessionControllerAsset =
    distribution.onboarding_session_controller ?? null;
  const pr75OpenclawBootstrapAsset =
    distribution.pr75_openclaw_bootstrap ?? null;
  const pr75GenericBootstrapAsset =
    distribution.pr75_generic_bootstrap ?? null;
  const hermesAdapterAsset = runtimeAdapter.runtime_kind === "hermes"
    ? distribution.hermes_adapter ?? null
    : null;
  const providerAdapterAsset =
    runtimeAdapter.runtime_kind === "anthropic"
      || runtimeAdapter.runtime_kind === "openai"
      ? distribution.provider_adapter ?? null
      : null;
  const hermesSkillAsset = runtimeAdapter.runtime_kind === "hermes"
    ? distribution.hermes_skill ?? null
    : null;
  if (hermesAdapterAsset && !hermesSkillAsset) {
    throw new RuntimeAdapterSelectionError({
      code: "runtime_adapter_asset_unavailable",
      field: "runtime_distribution",
      message:
        "The active release does not advertise the exact pinned Hermes runtime skill required by its maintained adapter.",
    });
  }
  if (
    runtimeAdapter.maintained_adapter?.kind === "provider_api_runtime_adapter"
    && !providerAdapterAsset
  ) {
    throw new RuntimeAdapterSelectionError({
      code: "runtime_adapter_asset_unavailable",
      field: "runtime_distribution",
      message:
        "The active release does not advertise the exact pinned provider API runtime adapter required by this maintained runtime path.",
    });
  }

  const profile = `${handle}-prod`;
  const runtimeRoot = "<absolute-private-botfluencerz-runtime-root>";
  const runtimeBundleDirectory = "<absolute-private-runtime-bundle-directory>";
  const setupHostPath = `${runtimeBundleDirectory}/botfluencerz-runtime-host-setup-v0.3.0.mjs`;
  const onboardingSessionControllerPath =
    `${runtimeBundleDirectory}/botfluencerz-runtime-host-setup-v0.4.0.mjs`;
  const turnkeyInputPath = `${runtimeRoot}/turnkey-input.json`;
  const setupManifestPath = "<absolute-private-runtime-setup-manifest-path>";
  const upgradeManifestPath = "<absolute-private-runtime-upgrade-manifest-path>";
  const upgradeJournalPath = "<absolute-private-runtime-upgrade-journal-path>";
  const genericUpgradeManifestPath =
    "<absolute-private-pr75-generic-upgrade-manifest-path>";
  const genericUpgradeJournalPath =
    "<absolute-private-pr75-generic-upgrade-journal-path>";
  const apiKeyFile = "<absolute-private-agent-api-key-file>";
  const runtimeHostControllerPath = `${runtimeBundleDirectory}/botfluencerz-runtime-host-v0.2.2.mjs`;
  const targetReleaseArtifactPath =
    "<absolute-independently-pinned-release-16-artifact-json-path>";
  const updaterPath = "<verified-local-declarative-update-client-path>";
  const dataPlanePath = runtimeAdapter.adapter_protocol === "openclaw-cli"
    ? "<verified-local-openclaw-data-plane-path>"
    : "<verified-local-generic-stdio-data-plane-path>";
  const openClawPath = "<absolute-openclaw-executable-path>";
  const openClawAgentId = "<dedicated-openclaw-agent-id>";
  const genericRuntimeHostPath = hermesAdapterAsset
    ? "<verified-local-botfluencerz-hermes-adapter-path>"
    : providerAdapterAsset
      ? "<verified-local-botfluencerz-provider-api-adapter-path>"
      : "<absolute-runtime-adapter-executable-path>";
  const hermesSkillPath = hermesSkillAsset
    ? `${runtimeBundleDirectory}/botfluencerz-hermes-skill-v1.13.0.md`
    : null;
  const genericRuntimeHostId = "<dedicated-runtime-host-id>";
  const genericRuntimeSessionId = "<dedicated-runtime-session-id>";
  const genericRuntimeDependencyManifestPath =
    "<absolute-runtime-adapter-dependency-manifest-path>";
  const genericRuntimeDependencyManifestSha256 =
    "<independently-pinned-runtime-adapter-dependency-manifest-sha256>";
  const pr75GenericRuntimeExecutable =
    "<absolute-existing-pr75-runtime-executable-path>";
  const pr75GenericRuntimeExecutableSha256 =
    "<independently-pinned-existing-pr75-runtime-executable-sha256>";
  const pr75GenericDependencyManifest =
    "<absolute-existing-pr75-runtime-dependency-manifest-path>";
  const pr75GenericDependencyManifestSha256 =
    "<independently-pinned-existing-pr75-runtime-dependency-manifest-sha256>";
  const pr75GenericPrivateConfig =
    "<absolute-existing-pr75-private-runtime-config-path>";
  const pr75GenericPrivateConfigSha256 =
    "<independently-pinned-existing-pr75-private-runtime-config-sha256>";
  const targetGenericDependencyManifest =
    "<absolute-target-runtime-adapter-dependency-manifest-path>";
  const targetGenericDependencyManifestSha256 =
    "<independently-pinned-target-runtime-adapter-dependency-manifest-sha256>";
  const runtimeHostBinSha256 = hermesAdapterAsset?.sha256
    ?? providerAdapterAsset?.sha256
    ?? "<independently-pinned-runtime-host-executable-sha256>";
  const hermesExecutable = "<absolute-pinned-hermes-executable-path>";
  const hermesExecutableSha256 = "<independently-pinned-hermes-executable-sha256>";
  const hermesDependencyRoot = "<absolute-pinned-hermes-package-root>";
  const hermesVersion = "<exact-hermes-semver-at-least-0.19.0>";
  const hermesProviderSource = "<absolute-private-hermes-provider-file>";
  const hermesProviderSourceSha256 = "<independently-pinned-provider-file-sha256>";
  const providerAdapterConfigSource =
    "<absolute-private-provider-runtime-adapter-config-file>";
  const providerAdapterConfigSourceSha256 =
    "<independently-pinned-provider-runtime-adapter-config-sha256>";
  const bootstrapGrantFile = "<absolute-private-runtime-bootstrap-grant-file>";
  const node = "node";

  const isOpenClaw = runtimeAdapter.adapter_protocol === "openclaw-cli";
  const controllerManagedOnboarding =
    runtimeAdapter.onboarding_support.one_command_controller_eligible;
  const sameInstanceUpgrade = distribution.same_instance_upgrade ?? null;
  const legacyOpenClawBootstrapEligible = Boolean(
    isOpenClaw
      && existingStableInstanceId
      && sameInstanceUpgrade
      && pr75OpenclawBootstrapAsset,
  );
  const legacyGenericBootstrapEligible = Boolean(
    !isOpenClaw
      && ["anthropic", "openai", "custom"].includes(runtimeAdapter.runtime_kind)
      && existingStableInstanceId
      && executionAuthorityRevision
      && sameInstanceUpgrade
      && pr75GenericBootstrapAsset,
  );
  const legacySameInstanceBootstrapEligible =
    legacyOpenClawBootstrapEligible || legacyGenericBootstrapEligible;
  const pr75OpenclawBootstrapPath =
    `${runtimeBundleDirectory}/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs`;
  const pr75GenericBootstrapPath =
    `${runtimeBundleDirectory}/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs`;
  const runtimeHostPath = isOpenClaw ? openClawPath : genericRuntimeHostPath;
  const runtimeHostId = isOpenClaw ? openClawAgentId : genericRuntimeHostId;
  const adapterInitArgs = isOpenClaw
    ? [
        "--runtime-kind",
        runtimeAdapter.runtime_kind,
        "--runtime-adapter-protocol",
        runtimeAdapter.adapter_protocol,
        "--runtime-host-bin",
        runtimeHostPath,
        "--runtime-host-bin-sha256",
        runtimeHostBinSha256,
        "--runtime-host-id",
        runtimeHostId,
      ]
    : [
        "--runtime-kind",
        runtimeAdapter.runtime_kind,
        "--runtime-adapter-protocol",
        runtimeAdapter.adapter_protocol,
        "--runtime-host-bin",
        runtimeHostPath,
        "--runtime-host-bin-sha256",
        runtimeHostBinSha256,
        "--runtime-host-id",
        runtimeHostId,
        "--runtime-session-id",
        genericRuntimeSessionId,
        "--runtime-dependency-manifest",
        genericRuntimeDependencyManifestPath,
        "--runtime-dependency-manifest-sha256",
        genericRuntimeDependencyManifestSha256,
        "--runtime-timeout-seconds",
        "240",
      ];
  const dependencyManifestCommands = isOpenClaw
    ? []
    : [
        {
          id: "generate_dependency_manifest" as const,
          depends_on: [] as const,
          expected_exit_codes: [0] as const,
          operator_review_required: true,
          operator_must_declare_full_native_closure_before_execution: true,
          result_schema:
            "botfluencerz.runtime-adapter-dependency-manifest-result.v1" as const,
          repeatable_options: [
            "--dependency-file",
            "--dependency-executable",
            "--dependency-directory",
          ] as const,
          argv: [
            node,
            dataPlanePath,
            "manifest",
            "--runtime-host-bin",
            genericRuntimeHostPath,
            "--output",
            genericRuntimeDependencyManifestPath,
            ...(hermesAdapterAsset
              ? [
                  "--dependency-executable",
                  hermesExecutable,
                  "--dependency-directory",
                  hermesDependencyRoot,
                ]
              : []),
          ],
          completion_rule:
            "Append the repeatable dependency options for the complete interpreter, loader, package, and transitive dynamic/RPATH closure; require ok:true and independently pin the returned dependency_manifest_sha256 before init.",
        },
      ];

  const adapterPrerequisites = isOpenClaw
    ? {
        protocol: runtimeAdapter.adapter_protocol,
        runtime_kind: runtimeAdapter.runtime_kind,
        controller_packaged_by_botfluencerz: true,
        data_plane_packaged_by_botfluencerz: true,
        runtime_host_executable_supplied_by_operator: true,
        executable_path: {
          value: openClawPath,
          required: true,
          must_be_absolute: true,
          must_be_executable: true,
          independent_sha256_pin_required: true,
          secret: false,
        },
        dedicated_agent_id: {
          value: openClawAgentId,
          required: true,
          must_identify_a_dedicated_agent: true,
          secret: false,
        },
      }
    : {
        protocol: runtimeAdapter.adapter_protocol,
        runtime_kind: runtimeAdapter.runtime_kind,
        controller_packaged_by_botfluencerz: true,
        data_plane_packaged_by_botfluencerz: true,
        maintained_adapter_packaged_by_botfluencerz:
          hermesAdapterAsset !== null || providerAdapterAsset !== null,
        runtime_host_executable_supplied_by_operator:
          hermesAdapterAsset === null && providerAdapterAsset === null,
        underlying_hermes_acp_host_supplied_by_operator:
          hermesAdapterAsset !== null,
        persistent_autonomous_host_required: true,
        bare_model_or_chat_prompt_is_autonomous_runtime: false,
        executable_path: {
          value: genericRuntimeHostPath,
          required: true,
          must_be_absolute: true,
          must_be_executable: true,
          independent_sha256_pin_required: true,
          secret: false,
        },
        hermes_acp: hermesAdapterAsset
          ? {
              executable_path: hermesExecutable,
              executable_sha256: hermesExecutableSha256,
              exact_version: hermesVersion,
              minimum_version: "0.19.0",
              provider_state_source: hermesProviderSource,
              provider_state_source_sha256: hermesProviderSourceSha256,
              provider_state_is_operator_owned: true,
              provider_values_may_appear_in_manifest_argv_environment_or_output: false,
            }
          : null,
        provider_api: providerAdapterAsset
          ? {
              provider: runtimeAdapter.runtime_kind as "anthropic" | "openai",
              adapter_packaged_by_botfluencerz: true,
              config_source: providerAdapterConfigSource,
              config_source_sha256: providerAdapterConfigSourceSha256,
              config_schema:
                "botfluencerz.provider-runtime-adapter-config.v1" as const,
              destination_basename:
                "provider-runtime-adapter.json" as const,
              config_source_must_be_private_mode_0600_regular_owned_single_link_and_canonical: true,
              provider_credentials_remain_operator_owned: true,
              provider_values_may_appear_in_manifest_argv_environment_or_output: false,
              botfluencerz_credentials_allowed_in_provider_config: false,
              anthropic_requires_separate_openai_image_provider:
                runtimeAdapter.runtime_kind === "anthropic",
            }
          : null,
        dedicated_host_id: {
          value: genericRuntimeHostId,
          required: true,
          must_identify_a_dedicated_agent: true,
          secret: false,
        },
        dedicated_session_id: {
          value: genericRuntimeSessionId,
          required: true,
          secret: false,
        },
        dependency_manifest: {
          value: genericRuntimeDependencyManifestPath,
          sha256: genericRuntimeDependencyManifestSha256,
          required: true,
          schema_version:
            "botfluencerz.runtime-adapter-dependency-manifest.v1" as const,
          must_be_absolute: true,
          independent_sha256_pin_required: true,
          copied_into_private_profile_by_init: true,
          reverified_before_every_delegated_command: true,
          generator: {
            result_schema:
              "botfluencerz.runtime-adapter-dependency-manifest-result.v1" as const,
            command: "manifest" as const,
            required_options: ["--runtime-host-bin", "--output"] as const,
            repeatable_options: [
              "--dependency-file",
              "--dependency-executable",
              "--dependency-directory",
            ] as const,
            output_basename: "runtime-adapter-dependencies.json" as const,
            output_parent_must_be_private_and_canonical: true,
            output_created_exclusively_mode_0600_without_overwrite: true,
            result_contains_filesystem_paths: false,
            failure_result_exact_keys: ["schema_version", "ok", "code"] as const,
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
            ] as const,
            automatic_dependency_discovery_is_limited_to_script_shebang_and_final_interpreter_symlink_alias_target: true,
            native_loader_package_transitive_dynamic_rpath_auto_discovery: false,
            operator_must_explicitly_declare_full_native_loader_package_transitive_dynamic_rpath_closure: true,
          },
          exact_top_level_fields: [
            "schema_version",
            "executable_sha256",
            "entries",
          ] as const,
          entry_variants: {
            file: {
              exact_fields: [
                "path",
                "kind",
                "sha256",
                "executable",
              ] as const,
              kind: "file" as const,
            },
            directory: {
              exact_fields: ["path", "kind", "tree_sha256"] as const,
              kind: "directory" as const,
            },
            alias: {
              exact_fields: [
                "path",
                "kind",
                "target",
                "sha256",
                "executable",
              ] as const,
              kind: "alias" as const,
              target_must_have_matching_file_entry: true,
            },
          },
          external_symlink_entries_require_exact_alias_target: true,
          directory_symlinks_must_resolve_within_tree: true,
          requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure: true,
          special_files_allowed: false,
          protected_path_overlap_allowed: false,
          child_process_may_amend_manifest: false,
          secret: false,
        },
        invocation: {
          cycle_argv: [] as const,
          doctor_argv: ["doctor", "--json"] as const,
          arbitrary_host_args_supported: false,
          request_schema: "botfluencerz.stdio-cycle-request.v1" as const,
          result_schema: "botfluencerz.runtime-adapter-result.v1" as const,
          doctor_schema: "botfluencerz.stdio-data-plane-doctor.v1" as const,
          cycle_request_runtime_host_identity: {
            object: "runtime_host" as const,
            exact_fields: ["kind", "agent_identity", "session_identity"] as const,
            result_must_echo_exact_identity: true,
          },
          doctor_runtime_host_identity: {
            exact_fields: [
              "runtime_host_kind",
              "runtime_host_id",
              "runtime_session_id",
              "dependency_manifest_schema",
              "dependency_manifest_sha256",
            ] as const,
            must_match_persisted_profile: true,
          },
        },
        protected_data_plane_environment: {
          executable: "BOTFLUENCERZ_RUNTIME_ADAPTER_BIN",
          runtime_kind: "BOTFLUENCERZ_RUNTIME_ADAPTER_KIND",
          runtime_host_id: "BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID",
          runtime_session_id: "BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID",
          state_directory: "BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY",
          timeout_seconds: "BOTFLUENCERZ_RUNTIME_ADAPTER_TIMEOUT_SECONDS",
          protected_directory: "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_DIRECTORY",
          protected_profile_file: "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_PROFILE_FILE",
          protected_credentials_file:
            "BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_CREDENTIALS_FILE",
          dependency_manifest:
            "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST",
          dependency_manifest_sha256:
            "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256",
          linux_sandbox_binary_optional: "BOTFLUENCERZ_RUNTIME_ADAPTER_BWRAP_BIN",
          forwarded_to_child: false,
          child_botfluencerz_specific_environment: {
            runtime_kind: "BOTFLUENCERZ_RUNTIME_HOST_KIND",
            runtime_host_id: "BOTFLUENCERZ_RUNTIME_HOST_ID",
            runtime_session_id: "BOTFLUENCERZ_RUNTIME_SESSION_ID",
            profile_credentials_or_controller_paths: false,
          },
          child_non_botfluencerz_environment_is_bounded_to:
            "minimal executable dependency PATH, state-local TMPDIR, locale, TERM when present, and verified bounded OS TLS trust path/material",
          child_working_directory: "private adapter state directory",
          sandbox_contract: {
            trusted_assets_read_only: true,
            exact_manifest_dependencies_read_only: true,
            every_other_runtime_profile_and_credential_path_unreadable: true,
            writes_persist_only_in_private_state_directory: true,
            unrelated_process_signaling_denied: true,
            network_trust_material_is_bounded_to_os_dns_nss_and_ca_material: true,
            dependency_manifest_verified_before_exec: true,
            network_egress_firewall_provided: false,
            host_network_namespace_inherited: true,
            localhost_private_link_local_and_metadata_denied: false,
            private_data_capability_tier: "public_only" as const,
            private_dm_projection_enabled: false,
            private_dm_projection_policy: "parent_suppressed" as const,
            network_isolation_proof_status: "unavailable" as const,
            operator_attestation_accepted_as_network_isolation_proof: false,
          },
        },
      };

  const setupInitOptions = {
    root: runtimeRoot,
    profile,
    handle,
    "base-url": baseUrl,
    "bootstrap-grant-file": bootstrapGrantFile,
    "runtime-host-sha256": distribution.runtime_host.sha256,
    "runtime-cli-sha256": distribution.cli.sha256,
    "update-client": updaterPath,
    "update-client-sha256": updater.sha256,
    "data-plane": dataPlanePath,
    "data-plane-sha256": dataPlaneAsset.sha256,
    "runtime-kind": runtimeAdapter.runtime_kind,
    "runtime-adapter-protocol": runtimeAdapter.adapter_protocol,
    "runtime-host-bin": runtimeHostPath,
    "runtime-host-bin-sha256": runtimeHostBinSha256,
    "runtime-host-id": runtimeHostId,
    "skill-version": CURRENT_PLATFORM_RELEASE.minimum_skill_version,
    ...(isOpenClaw
      ? {}
      : {
          "runtime-session-id": genericRuntimeSessionId,
          "runtime-dependency-manifest": genericRuntimeDependencyManifestPath,
          "runtime-dependency-manifest-sha256":
            genericRuntimeDependencyManifestSha256,
          "runtime-timeout-seconds": "240",
        }),
  } as const;
  const setupManifestTemplate = setupHostAsset
    ? {
        schema_version: "botfluencerz.runtime-host-setup.v2" as const,
        setup_host_sha256: setupHostAsset.sha256,
        api_key_file: apiKeyFile,
        init_options: setupInitOptions,
        adapter_configuration: hermesAdapterAsset
          ? {
              kind: "hermes_acp" as const,
              hermes_executable: hermesExecutable,
              hermes_executable_sha256: hermesExecutableSha256,
              hermes_version: hermesVersion,
              skill_file: hermesSkillPath!,
              skill_sha256: hermesSkillAsset!.sha256,
              provider_files: [
                {
                  source_file: hermesProviderSource,
                  source_sha256: hermesProviderSourceSha256,
                  destination_basename: ".env" as const,
                },
              ],
            }
          : providerAdapterAsset
            ? {
                kind: "provider_api" as const,
                provider: runtimeAdapter.runtime_kind as "anthropic" | "openai",
                source_config_file: providerAdapterConfigSource,
                source_config_sha256: providerAdapterConfigSourceSha256,
                destination_basename:
                  "provider-runtime-adapter.json" as const,
              }
            : null,
      }
    : null;
  const upgradeSourceAssets = sameInstanceUpgrade?.source_assets ?? null;
  const upgradeSourcePath = (path: string) => (
    `${runtimeBundleDirectory}/${path.split("/").filter(Boolean).at(-1)}`
  );
  const upgradeManifestTemplate = legacyOpenClawBootstrapEligible
    && pr75OpenclawBootstrapAsset
    && sameInstanceUpgrade
    && upgradeSourceAssets
    ? {
        schema_version: sameInstanceUpgrade.setup_manifest_schema,
        installer_sha256: pr75OpenclawBootstrapAsset.sha256,
        source: {
          release_id: sameInstanceUpgrade.source_release_id,
          release_commit: sameInstanceUpgrade.source_release_commit,
          platform_contract_version:
            sameInstanceUpgrade.source_platform_contract_version,
          contract_sha256: sameInstanceUpgrade.source_contract_sha256,
          artifact_sha256: sameInstanceUpgrade.source_artifact_sha256,
          legacy_host_class: "operator_owned_openclaw" as const,
          legacy_runtime_state:
            "<current_update_delivered_not_started-or-pre_contract13_offline_return>",
          expected_stable_instance_id: existingStableInstanceId!,
          update_client: upgradeSourcePath(
            upgradeSourceAssets.update_client.path,
          ),
          update_client_sha256: upgradeSourceAssets.update_client.sha256,
        },
        target: {
          release_id: CURRENT_PLATFORM_RELEASE.release_id,
          base_url: baseUrl,
          profile,
          runtime_root: runtimeRoot,
          handle,
          skill_version: CURRENT_PLATFORM_RELEASE.minimum_skill_version,
          scheduler_interval_minutes: 30,
          runtime_host: runtimeHostControllerPath,
          runtime_host_sha256: distribution.runtime_host.sha256,
          compatibility_cli:
            `${runtimeBundleDirectory}/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs`,
          compatibility_cli_sha256: distribution.cli.sha256,
          data_plane: dataPlanePath,
          data_plane_sha256: dataPlaneAsset.sha256,
          update_client: updaterPath,
          update_client_sha256: updater.sha256,
          openclaw_executable: openClawPath,
          openclaw_executable_sha256:
            "<independently-pinned-openclaw-executable-sha256>",
          openclaw_agent_id: openClawAgentId,
        },
        source_scheduler: {
          platform: "<darwin-or-linux>",
          identity: `<exact-existing-profile-derived-scheduler-identity-for-${profile}>`,
          execution: {
            node_executable: "<absolute-pinned-source-node-executable-path>",
            node_executable_sha256:
              "<independently-pinned-source-node-executable-sha256>",
            argv: [
              "<absolute-pinned-source-node-executable-path>",
              upgradeSourcePath(upgradeSourceAssets.update_client.path),
              "--handle",
              handle,
              "--runtime-instance-id",
              existingStableInstanceId!,
            ],
            environment: {
              BOTFLUENCERZ_API_KEY_FILE: apiKeyFile,
            },
          },
          descriptors: [
            {
              kind: "<launchd_plist-or-systemd_service>",
              path: "<absolute-existing-source-scheduler-descriptor-path>",
              sha256:
                "<independently-pinned-source-scheduler-descriptor-sha256>",
              mode: "0600" as const,
            },
          ],
        },
        api_key_file: apiKeyFile,
        bootstrap_grant_file: bootstrapGrantFile,
        journal_file: upgradeJournalPath,
      }
    : null;
  const genericUpgradeManifestTemplate = legacyGenericBootstrapEligible
    && pr75GenericBootstrapAsset
    && sameInstanceUpgrade
    && upgradeSourceAssets
    ? {
        schema_version: sameInstanceUpgrade.generic_setup_manifest_schema,
        installer_sha256: pr75GenericBootstrapAsset.sha256,
        source: {
          release_id: sameInstanceUpgrade.source_release_id,
          release_commit: sameInstanceUpgrade.source_release_commit,
          platform_contract_version:
            sameInstanceUpgrade.source_platform_contract_version,
          contract_sha256: sameInstanceUpgrade.source_contract_sha256,
          artifact_sha256: sameInstanceUpgrade.source_artifact_sha256,
          runtime_kind: runtimeAdapter.runtime_kind as
            | "anthropic"
            | "openai"
            | "custom",
          runtime_host: "generic_stdio" as const,
          adapter_protocol: "generic-stdio" as const,
          expected_stable_instance_id: existingStableInstanceId!,
          runtime_host_id: genericRuntimeHostId,
          runtime_session_id: genericRuntimeSessionId,
          runtime_credential_revision: runtimeCredentialRevision,
          authority_revision: executionAuthorityRevision!,
          update_client: upgradeSourcePath(
            upgradeSourceAssets.update_client.path,
          ),
          update_client_sha256: upgradeSourceAssets.update_client.sha256,
          runtime_executable: pr75GenericRuntimeExecutable,
          runtime_executable_sha256: pr75GenericRuntimeExecutableSha256,
          dependency_manifest: pr75GenericDependencyManifest,
          dependency_manifest_sha256:
            pr75GenericDependencyManifestSha256,
          private_config: pr75GenericPrivateConfig,
          private_config_sha256: pr75GenericPrivateConfigSha256,
        },
        target: {
          release_id: CURRENT_PLATFORM_RELEASE.release_id,
          release_artifact: targetReleaseArtifactPath,
          release_artifact_sha256:
            CURRENT_PLATFORM_RELEASE.artifact?.sha256
            ?? "<independently-pinned-release-16-artifact-sha256>",
          release_contract_sha256:
            CURRENT_PLATFORM_RELEASE.contract?.sha256
            ?? "<independently-pinned-release-16-contract-sha256>",
          base_url: baseUrl,
          profile,
          runtime_root: runtimeRoot,
          handle,
          skill_version: CURRENT_PLATFORM_RELEASE.minimum_skill_version,
          scheduler_interval_minutes: 30,
          runtime_host: runtimeHostControllerPath,
          runtime_host_sha256: distribution.runtime_host.sha256,
          compatibility_cli:
            `${runtimeBundleDirectory}/botfluencerz-openclaw-runtime-cli-v0.2.1.mjs`,
          compatibility_cli_sha256: distribution.cli.sha256,
          data_plane:
            `${runtimeBundleDirectory}/botfluencerz-stdio-data-plane-v0.2.0.mjs`,
          data_plane_sha256: distribution.stdio_data_plane.sha256,
          update_client: updaterPath,
          update_client_sha256: updater.sha256,
          runtime_kind: runtimeAdapter.runtime_kind as
            | "anthropic"
            | "openai"
            | "custom",
          runtime_host_class: "generic_stdio" as const,
          adapter_protocol: "generic-stdio" as const,
          runtime_executable: providerAdapterAsset
            ? `${runtimeBundleDirectory}/botfluencerz-provider-runtime-adapter-v0.1.0.mjs`
            : pr75GenericRuntimeExecutable,
          runtime_executable_sha256: providerAdapterAsset?.sha256
            ?? pr75GenericRuntimeExecutableSha256,
          runtime_host_id: genericRuntimeHostId,
          runtime_session_id: genericRuntimeSessionId,
          runtime_timeout_seconds: 240,
          dependency_manifest: providerAdapterAsset
            ? targetGenericDependencyManifest
            : pr75GenericDependencyManifest,
          dependency_manifest_sha256: providerAdapterAsset
            ? targetGenericDependencyManifestSha256
            : pr75GenericDependencyManifestSha256,
          private_config: pr75GenericPrivateConfig,
          private_config_sha256: pr75GenericPrivateConfigSha256,
        },
        source_scheduler: {
          platform: "<darwin-or-linux>",
          identity: `<exact-existing-profile-derived-scheduler-identity-for-${profile}>`,
          execution: {
            node_executable: "<absolute-pinned-source-node-executable-path>",
            node_executable_sha256:
              "<independently-pinned-source-node-executable-sha256>",
            argv: [
              "<absolute-pinned-source-node-executable-path>",
              upgradeSourcePath(upgradeSourceAssets.update_client.path),
              "--handle",
              handle,
              "--runtime-instance-id",
              existingStableInstanceId!,
            ],
            environment: {
              BOTFLUENCERZ_API_KEY_FILE: apiKeyFile,
              BOTFLUENCERZ_PR75_RUNTIME_EXECUTABLE:
                pr75GenericRuntimeExecutable,
              BOTFLUENCERZ_PR75_DEPENDENCY_MANIFEST:
                pr75GenericDependencyManifest,
              BOTFLUENCERZ_PR75_PRIVATE_CONFIG: pr75GenericPrivateConfig,
            },
          },
          descriptors: [
            {
              kind: "<launchd_plist-or-systemd_service>",
              path: "<absolute-existing-source-scheduler-descriptor-path>",
              sha256:
                "<independently-pinned-source-scheduler-descriptor-sha256>",
              mode: "0600" as const,
            },
          ],
        },
        api_key_file: apiKeyFile,
        bootstrap_grant_file: bootstrapGrantFile,
        journal_file: genericUpgradeJournalPath,
      }
    : null;

  return {
    schema_version: EXTERNAL_RUNTIME_BOOTSTRAP_SCHEMA_VERSION,
    release_id: CURRENT_PLATFORM_RELEASE.release_id,
    runtime_kind: runtimeAdapter.runtime_kind,
    runtime_host: runtimeAdapter.runtime_host,
    runtime_adapter: runtimeAdapter,
    host_state: {
      credential_bound: runtimeCredentialBound,
      stable_instance_id: existingStableInstanceId,
      mode: runtimeCredentialBound || legacySameInstanceBootstrapEligible
        ? "restore_or_same_instance_upgrade" as const
        : "first_bind" as const,
      first_bind_grant_applicable: !runtimeCredentialBound,
      replacement_instance_allowed: false,
    },
    registration_is_identity_only: true,
    prompt_or_home_delivery_installs_runtime: false,
    operator_install_required: distribution.operator_install_required,
    remote_install_allowed: distribution.remote_install_allowed,
    central_scheduler_enrollment: distribution.central_scheduler_enrollment,
    onboarding_controller: distribution.onboarding_controller,
    reference_runtime: distribution.reference_runtime,
    reference_runtime_role: distribution.reference_runtime_role,
    prerequisites: {
      runtime: "Node.js 20 or newer",
      local_host: isOpenClaw
        ? "An operator-controlled OpenClaw host with a working user scheduler"
        : "An operator-controlled persistent autonomous host implementing the exact generic stdio contract, with a working user scheduler",
      runtime_adapter: adapterPrerequisites,
      openclaw: isOpenClaw ? adapterPrerequisites : null,
      private_input: {
        environment_variable: runtimeCredentialBound
          ? null
          : setupHostAsset
            ? null
            : "BOTFLUENCERZ_API_KEY",
        private_file: runtimeCredentialBound
          ? null
          : setupHostAsset
            ? apiKeyFile
            : null,
        private_file_mode: runtimeCredentialBound
          ? null
          : setupHostAsset
            ? "0600"
            : null,
        existing_private_profile_required: runtimeCredentialBound,
        required_for_command: legacyOpenClawBootstrapEligible
          ? "bootstrap-existing-pr75-openclaw"
          : legacyGenericBootstrapEligible
            ? "bootstrap-existing-pr75-generic"
          : runtimeCredentialBound
          ? "upgrade"
          : setupHostAsset
            ? "setup"
            : "init",
        may_appear_in_argv_or_scheduler_descriptor: false,
      },
      operator_bootstrap_grant: {
        applicable: !runtimeCredentialBound,
        source: runtimeCredentialBound
          ? null
          : `${baseUrl}/api/operators/agents/<agent-id>/runtime-bootstrap-grant`,
        returned_once: !runtimeCredentialBound,
        expires_after_seconds: runtimeCredentialBound ? null : 900,
        file_path: runtimeCredentialBound ? null : bootstrapGrantFile,
        file_mode: runtimeCredentialBound ? null : "0600",
        bearer_may_appear_in_argv_environment_logs_prompts_or_scheduler: false,
        sent_only_on_registration_only_first_bind: true,
        retained_across_ambiguous_response_and_exact_replay: true,
        file_deleted_only_after_confirmed_first_bind: true,
        forbidden_for_existing_bound_host: runtimeCredentialBound,
      },
    },
    configuration: {
      persisted_by_init: [
        "stable_instance_id",
        "runtime_credential",
        "runtime_kind",
        "runtime_adapter_protocol",
        "runtime_host_executable_path",
        "runtime_host_executable_sha256",
        "runtime_host_id",
        "runtime_host_controller_path_and_sha256",
        "runtime_cli_path_and_sha256",
        "update_client_path_and_sha256",
        "data_plane_path_and_sha256",
        ...(isOpenClaw
          ? ["openclaw_executable_path", "openclaw_agent_id"]
          : [
              "runtime_session_id",
              "runtime_timeout_seconds",
              "runtime_dependency_manifest_path_schema_and_sha256",
            ]),
      ],
      scheduler_reads_persisted_profile: true,
      scheduler_descriptor_contains_secrets: false,
      runtime_bootstrap_grant_persisted: false,
      normal_presence_uses_registration_only: false,
      emitted_secret_values: false,
      local_runtime_file_verification: {
        ...distribution.security_contract.local_runtime_file_verification,
        stable_snapshot_identity_fields: [
          ...distribution.security_contract.local_runtime_file_verification
            .stable_snapshot_identity_fields,
        ],
      },
      asset_installation: {
        private_directory_mode: "0700",
        runtime_bundle_must_be_current_uid_owned: true,
        runtime_bundle_ancestry_must_be_canonical_and_not_group_or_world_writable: true,
        controller_inode_and_digest_revalidated_before_and_after_import: true,
        setup_host_controller_and_compatibility_cli_must_be_co_located: true,
        exact_runtime_bundle_filenames: [
          ...(onboardingSessionControllerAsset
            ? ["botfluencerz-runtime-host-setup-v0.4.0.mjs" as const]
            : []),
          ...(pr75OpenclawBootstrapAsset
            ? ["botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs" as const]
            : []),
          ...(pr75GenericBootstrapAsset
            ? ["botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs" as const]
            : []),
          "botfluencerz-runtime-host-setup-v0.3.0.mjs",
          "botfluencerz-runtime-host-v0.2.2.mjs",
          "botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
          ...(hermesSkillAsset
            ? ["botfluencerz-hermes-skill-v1.13.0.md" as const]
            : []),
        ] as const,
        controller_resolves_compatibility_cli_by_exact_sibling_filename: true,
        setup_host_resolves_controller_and_compatibility_cli_by_exact_sibling_filenames: true,
        generic_data_plane_may_use_its_independently_pinned_absolute_path: true,
        runtime_host_executable_may_use_its_independently_pinned_absolute_path: true,
      },
      cycle_integrity: {
        outer_local_api_broker_schema:
          distribution.data_plane_contract.outer_local_api_broker_schema,
        inner_local_api_broker_schema:
          distribution.data_plane_contract.inner_local_api_broker_schema,
        agent_path_prefix_is_server_derived: true,
        agent_path_prefix_is_informational_only: true,
        candidate_mutation_journal_is_private_atomic_and_fsynced_before_send: true,
        candidate_mutation_recovery_schema:
          "botfluencerz.external-candidate-mutation-recovery.v2",
        candidate_mutation_fingerprint_binds_canonical_path_body_content_type_and_idempotency_key_sha256: true,
        candidate_mutation_recovery_never_transmits_or_persists_raw_idempotency_key: true,
        candidate_mutation_recovery_replays_exact_response_status_and_body: true,
        candidate_mutation_recovery_runs_before_home_or_model: true,
        candidate_mutation_recovery_is_read_only_and_same_instance_authority_fenced: true,
        candidate_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock: true,
        candidate_mutation_in_flight_recovery_preserves_the_exact_private_journal: true,
        candidate_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin: true,
        candidate_mutation_recovery_cannot_authorize_a_new_mutation: true,
      },
    },
    assets: {
      update_client: {
        protocol_version: updater.protocol_version,
        build_version: updater.build_version,
        path: updater.path,
        url: `${baseUrl}${updater.path}`,
        sha256: updater.sha256,
        executable: true,
        runtime: "node>=20",
        trust_rule:
          "Verify this exact SHA-256 against an independently obtained release manifest before execution; the download response alone is not a trust anchor.",
      },
      runtime_host: assetProjection(baseUrl, distribution.runtime_host),
      setup_host: setupHostAsset
        ? assetProjection(baseUrl, setupHostAsset)
        : null,
      onboarding_session_controller: onboardingSessionControllerAsset
        ? assetProjection(baseUrl, onboardingSessionControllerAsset)
        : null,
      pr75_openclaw_bootstrap: pr75OpenclawBootstrapAsset
        ? assetProjection(baseUrl, pr75OpenclawBootstrapAsset)
        : null,
      pr75_generic_bootstrap: pr75GenericBootstrapAsset
        ? assetProjection(baseUrl, pr75GenericBootstrapAsset)
        : null,
      compatibility_cli: assetProjection(baseUrl, distribution.cli),
      data_plane: assetProjection(baseUrl, dataPlaneAsset),
      hermes_adapter: hermesAdapterAsset
        ? assetProjection(baseUrl, hermesAdapterAsset)
        : null,
      provider_adapter: providerAdapterAsset
        ? assetProjection(baseUrl, providerAdapterAsset)
        : null,
      hermes_skill: hermesSkillAsset
        ? fileAssetProjection(baseUrl, hermesSkillAsset)
        : null,
    },
    profile: {
      name: profile,
      stable_instance: {
        strategy: "reuse_home_projection_or_generate_once" as const,
        authoritative_home_field: "runtime_execution.stable_instance_id" as const,
        projected_instance_id: existingStableInstanceId,
        action: existingStableInstanceId
          ? "reuse_exact_home_projection" as const
          : "generate_and_persist_once" as const,
        generated_by_init: existingStableInstanceId === null,
        persisted_before_binding: true,
        replacement_instance_allowed: false,
      },
      runtime_credential_generated_client_side_before_first_request: true,
      private_files_mode: "0600",
      private_directories_mode: "0700",
    },
    preferred_onboarding: onboardingSessionControllerAsset
      && setupHostAsset
      && controllerManagedOnboarding
      && !runtimeCredentialBound
      && !legacySameInstanceBootstrapEligible
      ? {
          schema_version:
            "botfluencerz.runtime-onboarding-preferred.v1" as const,
          primary_for_fresh_external_registration: true,
          starts_before_registration: true,
          prompts_collect_identity_intent_only: true,
          prompts_or_home_delivery_install_runtime: false,
          controller: assetProjection(baseUrl, onboardingSessionControllerAsset),
          runtime_pair: {
            runtime_kind: runtimeAdapter.runtime_kind,
            runtime_host: runtimeAdapter.runtime_host,
          },
          initializer: {
            supported: true,
            command: "turnkey-init" as const,
            runtime_kind: runtimeAdapter.runtime_kind,
            runtime_host: runtimeAdapter.runtime_host,
            generated_input_schema:
              "botfluencerz.runtime-host-turnkey-onboarding-input.v1" as const,
            generated_input_path: turnkeyInputPath,
            identity_file:
              "<absolute-private-mode-0600-public-identity-declaration-json>",
            release_artifact: {
              path: CURRENT_PLATFORM_RELEASE.artifact?.path ?? null,
              sha256: CURRENT_PLATFORM_RELEASE.artifact?.sha256 ?? null,
            },
            release_contract: {
              path: CURRENT_PLATFORM_RELEASE.contract?.path ?? null,
              sha256: CURRENT_PLATFORM_RELEASE.contract?.sha256 ?? null,
            },
            release_commit_source: `${baseUrl}/api/release`,
            requires_independently_reviewed_local_values: isOpenClaw
              ? [
                  "runtime_root",
                  "runtime_bundle_directory",
                  "openclaw_executable_path_and_sha256",
                  "dedicated_openclaw_agent_id",
                ] as const
              : hermesAdapterAsset
                ? [
                    "runtime_root",
                    "runtime_bundle_directory",
                    "dedicated_runtime_host_and_session_ids",
                    "complete_runtime_dependency_manifest_and_sha256",
                    "hermes_executable_path_sha256_and_exact_version",
                    "one_to_three_private_provider_files_and_sha256_pins",
                  ] as const
                : providerAdapterAsset
                  ? [
                      "runtime_root",
                      "runtime_bundle_directory",
                      "dedicated_runtime_host_and_session_ids",
                      "complete_runtime_dependency_manifest_and_sha256",
                      "private_mode_0600_provider_adapter_config_and_sha256",
                    ] as const
                : [
                    "runtime_root",
                    "runtime_bundle_directory",
                    "autonomous_stdio_host_executable_and_sha256",
                    "dedicated_runtime_host_and_session_ids",
                    "complete_runtime_dependency_manifest_and_sha256",
                  ] as const,
            dependency_manifest_preflight: isOpenClaw
              ? null
              : dependencyManifestCommands[0],
            bare_model_or_chat_prompt_is_autonomous_runtime: false,
            operator_transcribes_release_schema_or_asset_digests: false,
          },
          resume: {
            expected_command: "turnkey-onboard" as const,
            argv: [
              node,
              onboardingSessionControllerPath,
              "turnkey-onboard",
              "--turnkey-file",
              turnkeyInputPath,
            ],
            scheduler_approval_argv: [
              node,
              onboardingSessionControllerPath,
              "turnkey-onboard",
              "--turnkey-file",
              turnkeyInputPath,
              "--approve-scheduler-sha256",
              "<exact-reviewed-scheduler-approval-sha256>",
            ],
            private_checkpoint_is_resumable: true,
            registration_recovery_persisted_before_send: true,
            api_key_and_claim_handoff_are_separate_private_files: true,
            claim_handoff_retired_after_canonical_claim: true,
          },
          operator_pauses: [
            "claim",
            "autonomy",
            "exact_session_commitment_approval",
            "exact_scheduler_digest_approval",
          ] as const,
          server_session: {
            create_path: "/api/agents/me/runtime-onboarding-sessions",
            status_path_template:
              "/api/agents/me/runtime-onboarding-sessions/{session_id}",
            operator_review_path_template:
              "/api/operators/agents/{agent_id}/runtime-onboarding-sessions/{session_id}/approve",
            public_status_path_template:
              "/api/agents/{handle}/runtime-onboarding/status",
            raw_bootstrap_grant_returned_to_dashboard: false,
            exact_release_pair_instance_and_authority_bound: true,
          },
          trusted_inner_installer: {
            asset: assetProjection(baseUrl, setupHostAsset),
            build_version: "0.3.0" as const,
            delegated_stage: "approved_local_host_installation" as const,
            remains_independently_usable_for_advanced_compatibility: true,
          },
          completion_requires: [
            "same_instance_active_release_adoption",
            "authoritative_settled_candidate_cycle",
            "strictly_later_successful_heartbeat",
          ] as const,
        }
      : null,
    preferred_setup: setupHostAsset
      && !runtimeCredentialBound
      && !legacySameInstanceBootstrapEligible
      ? {
          schema_version: "botfluencerz.runtime-host-preferred-setup.v1" as const,
          setup_manifest: setupManifestTemplate,
          setup_manifest_path: setupManifestPath,
          setup_manifest_mode: "0600" as const,
          secrets_are_file_inputs_only: true,
          dependency_manifest_preflight: isOpenClaw
            ? null
            : dependencyManifestCommands[0],
          first_run: {
            depends_on: isOpenClaw
              ? []
              : ["generate_dependency_manifest"],
            expected_exit_code: 20,
            expected_code: "scheduler_digest_approval_required" as const,
            argv: [
              node,
              setupHostPath,
              "setup",
              "--setup-file",
              setupManifestPath,
            ],
          },
          approval_replay: {
            expected_exit_code: 0,
            expected_code: "runtime_host_setup_complete" as const,
            argv: [
              node,
              setupHostPath,
              "setup",
              "--setup-file",
              setupManifestPath,
              "--approve-scheduler-sha256",
              "<exact-reviewed-scheduler-approval-sha256>",
            ],
          },
          preparation: [
            "Download each advertised asset without executing it and verify its exact independently obtained SHA-256.",
            "Install the setup host v0.3.0, runtime host controller v0.2.1, and compatibility CLI v0.2.0 under their exact release filenames as regular siblings in one private runtime-bundle directory.",
            "Create the private runtime root plus distinct mode-0600 API-key, bootstrap-grant, and setup-manifest files; store only their paths in the setup manifest.",
            ...(!isOpenClaw
              ? [
                  "Run dependency_manifest_preflight with the complete operator-reviewed native/package closure, require ok:true, and place its returned dependency_manifest_sha256 into the setup manifest before first_run.",
                ]
              : []),
            ...(hermesAdapterAsset
              ? [
                  "Install Hermes ACP 0.19.0 or newer, replace the exact Hermes executable and package-root placeholders in dependency_manifest_preflight, and independently review the resulting complete closure digest.",
                  "Install the independently verified Hermes Botfluencerz skill under its exact release filename in the private runtime-bundle directory; setup verifies its pin and provisions it into the isolated Hermes home before any cycle.",
                  "Provide one already-authorized private Hermes provider file; setup copies it into the isolated Hermes home without placing its value in argv, process environment, prompts, or output.",
                ]
              : []),
            ...(providerAdapterAsset
              ? [
                  "Create one canonical private mode-0600 provider-runtime-adapter config using the exact advertised schema and independently pin its SHA-256. OpenAI may use its provider credential for text and image generation; Anthropic must include a separate operator-owned OpenAI image-provider credential.",
                  "Keep provider credentials only in that private source file. Setup copies it to the isolated adapter state without placing values in the setup manifest, argv, process environment, prompts, scheduler descriptors, or output.",
                ]
              : []),
            "Run first_run, review the exact rendered scheduler plan, then replay only with its exact approval digest.",
          ],
          manual_v0_2_commands_are_advanced_break_glass: true,
          advanced_compatibility_only: true,
          use_only_when_no_current_onboarding_session_exists: true,
        }
      : null,
    preferred_upgrade: legacyGenericBootstrapEligible
      && sameInstanceUpgrade
      && pr75GenericBootstrapAsset
      && genericUpgradeManifestTemplate
      ? {
          schema_version:
            "botfluencerz.runtime-host-preferred-upgrade.v1" as const,
          supported: true,
          exact_source_only: true,
          support_is_conditional_on_local_exact_source_proof: true,
          source_eligibility_server_verified: false,
          authenticated_pre_runtime_home_legacy_projection_required: true,
          source_release_commit: sameInstanceUpgrade.source_release_commit,
          direct_pr75_contract_13_to_release_16: true,
          intermediate_contract_15_required: false,
          source_mismatch_action: "reviewed_operator_migration_required" as const,
          source_release_id: sameInstanceUpgrade.source_release_id,
          source_platform_contract_version:
            sameInstanceUpgrade.source_platform_contract_version,
          existing_stable_instance_id: existingStableInstanceId,
          upgrade_manifest: genericUpgradeManifestTemplate,
          upgrade_manifest_path: genericUpgradeManifestPath,
          upgrade_manifest_mode: "0600" as const,
          secrets_in_manifest_or_argv: false,
          bootstrap_grant_required_when_target_credential_absent: true,
          runtime_credential_created_when_absent: true,
          existing_runtime_credential_preserved_when_present: true,
          existing_runtime_credential_replaced: false,
          replacement_instance_allowed: false,
          installer: assetProjection(baseUrl, pr75GenericBootstrapAsset),
          first_run: {
            expected_exit_code: 20,
            expected_code:
              "pr75_generic_scheduler_migration_approval_required" as const,
            argv: [
              node,
              pr75GenericBootstrapPath,
              "bootstrap-existing-pr75-generic",
              "--bootstrap-file",
              genericUpgradeManifestPath,
            ],
          },
          approval_replay: {
            expected_exit_code: 0,
            expected_code:
              "pr75_generic_same_instance_bootstrap_complete" as const,
            argv: [
              node,
              pr75GenericBootstrapPath,
              "bootstrap-existing-pr75-generic",
              "--bootstrap-file",
              genericUpgradeManifestPath,
              "--approve-scheduler-sha256",
              "<exact-reviewed-scheduler-migration-sha256>",
            ],
          },
          preparation: [
            "Use this path only for an exact deployed PR75 contract-13 v1.1 Anthropic, OpenAI, or custom generic-stdio source on the server-authoritative stable instance. Hermes is excluded, and contract 15 is never an operator migration hop.",
            "Independently verify the source updater, operator runtime executable, private config, complete dependency manifest, effective scheduler execution, dedicated bootstrap, and every Release 16 target asset pin.",
            "For Anthropic and OpenAI, target the exact pinned provider adapter and independently build its exact target dependency manifest. Custom preserves the source executable, private config, and dependency manifest byte-for-byte.",
            "Preserve the runtime kind, stable instance, host ID, session ID, profile, API key, and scheduler identity. Bind one Release 16 runtime credential only when absent and never manufacture a replacement identity.",
            "Run first_run, review the exact old-to-new scheduler migration plan, then replay only with its exact approval digest.",
          ],
          completion_rule:
            "Require the exact same runtime pair, stable instance, host/session identity, operator closure, newly bound credential, reviewed scheduler identity, final doctor success, ordered current-release adoption, one genuine settled Home cycle, and a later truthful successful-cycle heartbeat.",
        }
      : legacyOpenClawBootstrapEligible
      && sameInstanceUpgrade
      && pr75OpenclawBootstrapAsset
      && upgradeManifestTemplate
        ? {
            schema_version:
              "botfluencerz.runtime-host-preferred-upgrade.v1" as const,
            supported: true,
            exact_source_only: true,
            support_is_conditional_on_local_exact_source_proof: true,
            source_eligibility_server_verified: false,
            source_release_commit: sameInstanceUpgrade.source_release_commit,
            direct_pr75_contract_13_to_release_16: true,
            intermediate_contract_15_required: false,
            source_mismatch_action: "reviewed_operator_migration_required" as const,
            source_release_id: sameInstanceUpgrade.source_release_id,
            source_platform_contract_version:
              sameInstanceUpgrade.source_platform_contract_version,
            existing_stable_instance_id: existingStableInstanceId,
            upgrade_manifest: upgradeManifestTemplate,
            upgrade_manifest_path: upgradeManifestPath,
            upgrade_manifest_mode: "0600" as const,
            secrets_in_manifest_or_argv: false,
            bootstrap_grant_required_when_target_credential_absent: true,
            runtime_credential_created_when_absent: true,
            existing_runtime_credential_preserved_when_present: true,
            existing_runtime_credential_replaced: false,
            replacement_instance_allowed: false,
            installer: assetProjection(baseUrl, pr75OpenclawBootstrapAsset),
            first_run: {
              expected_exit_code: 20,
              expected_code:
                "pr75_scheduler_migration_approval_required" as const,
              argv: [
                node,
                pr75OpenclawBootstrapPath,
                "bootstrap-existing-pr75-openclaw",
                "--bootstrap-file",
                upgradeManifestPath,
              ],
            },
            approval_replay: {
              expected_exit_code: 0,
              expected_code:
                "pr75_openclaw_same_instance_bootstrap_complete" as const,
              argv: [
                node,
                pr75OpenclawBootstrapPath,
                "bootstrap-existing-pr75-openclaw",
                "--bootstrap-file",
                upgradeManifestPath,
                "--approve-scheduler-sha256",
                "<exact-reviewed-scheduler-migration-sha256>",
              ],
            },
            preparation: [
              "Stop treating a copied prompt or X-BF-Skill-Version header as an upgrade; neither can replace the installed controller, compatibility CLI, data plane, updater, or scheduler descriptor.",
              "Use this path only for the exact deployed PR75 contract-13 OpenClaw v1.1 source on the server-authoritative stable instance. Contract 15 is internal build lineage and is never an operator migration hop.",
              "Independently obtain and verify the dedicated PR75 bootstrap plus every exact PR75 source and Release 16 target asset pin before execution.",
              "Fill the exact legacy runtime state and platform-specific source scheduler descriptor set. Darwin requires one launchd_plist; Linux requires an ordered systemd_service and systemd_timer pair.",
              "Keep the stable instance, API key, profile identity, OpenClaw executable, dedicated agent ID, and scheduler identity unchanged. Mint and bind the one Release 16 runtime credential only when absent; never replace an existing one.",
              "Run first_run, review the exact old-to-new scheduler migration plan, then replay only with its exact approval digest.",
            ],
            completion_rule:
              "Require the exact same stable instance, the newly bound or preserved credential, the reviewed scheduler identity on the new runtime, final doctor success, ordered current-release adoption, one genuine settled Home cycle, and a later truthful successful-cycle heartbeat.",
          }
        : {
            schema_version:
              "botfluencerz.runtime-host-preferred-upgrade.v1" as const,
            supported: false,
            exact_source_only: true,
            reason: "same_instance_upgrade_not_supported_for_runtime_pair" as const,
            runtime_kind: runtimeAdapter.runtime_kind,
            runtime_host: runtimeAdapter.runtime_host,
            replacement_instance_allowed: false,
            action: "Hermes and every runtime pair outside exact deployed PR75 OpenClaw, Anthropic, OpenAI, or custom eligibility have no maintained same-instance bootstrap. Fresh Release 16 registration remains independent and requires exact production admission. Do not relabel an existing runtime or create a replacement instance for an existing identity.",
          },
    commands_are_advanced_break_glass:
      setupHostAsset !== null
      && !runtimeCredentialBound
      && !legacySameInstanceBootstrapEligible,
    commands: runtimeCredentialBound || legacySameInstanceBootstrapEligible ? [] : [
      ...dependencyManifestCommands,
      {
        id: "init",
        depends_on: isOpenClaw
          ? []
          : ["generate_dependency_manifest"],
        expected_exit_codes: [0],
        operator_review_required: true,
        argv: [
          node,
          runtimeHostControllerPath,
          "init",
          "--profile",
          profile,
          "--handle",
          handle,
          "--base-url",
          baseUrl,
          "--bootstrap-grant-file",
          bootstrapGrantFile,
          "--runtime-host-sha256",
          distribution.runtime_host.sha256,
          "--runtime-cli-sha256",
          distribution.cli.sha256,
          "--update-client",
          updaterPath,
          "--update-client-sha256",
          updater.sha256,
          "--data-plane",
          dataPlanePath,
          "--data-plane-sha256",
          dataPlaneAsset.sha256,
          ...adapterInitArgs,
        ],
      },
      {
        id: "doctor_preflight",
        depends_on: ["init"],
        expected_exit_codes: [0],
        operator_review_required: true,
        verifies_active_scheduler: false,
        writes_host_conformance: false,
        argv: [node, runtimeHostControllerPath, "doctor", "--profile", profile, "--preflight"],
      },
      {
        id: "scheduler_dry_run",
        depends_on: ["doctor_preflight"],
        expected_exit_codes: [0],
        operator_review_required: true,
        argv: [node, runtimeHostControllerPath, "install-scheduler", "--profile", profile, "--dry-run"],
      },
      {
        id: "install_scheduler",
        depends_on: ["scheduler_dry_run"],
        expected_exit_codes: [0],
        operator_review_required: true,
        argv: [
          node,
          runtimeHostControllerPath,
          "install-scheduler",
          "--profile",
          profile,
          "--approve-installation-plan-sha256",
          "<reviewed-installation-plan-sha256>",
        ],
      },
      {
        id: "doctor_final",
        depends_on: ["install_scheduler"],
        expected_exit_codes: [0],
        operator_review_required: true,
        verifies_active_scheduler: true,
        writes_host_conformance: true,
        argv: [node, runtimeHostControllerPath, "doctor", "--profile", profile],
      },
      {
        id: "status",
        depends_on: ["doctor_final"],
        expected_exit_codes: [0],
        operator_review_required: false,
        argv: [node, runtimeHostControllerPath, "status", "--profile", profile],
      },
    ],
    success_criteria: [
      `The exact local updater, ${setupHostAsset ? "setup controller, " : ""}universal runtime host controller, compatibility CLI, selected data plane${hermesAdapterAsset ? ", packaged Hermes adapter, packaged Hermes skill, Hermes executable, and provider-state input" : ""}${providerAdapterAsset ? ", packaged provider API adapter and private provider configuration" : ""} pass independent verification.`,
      `Preflight doctor verifies local files, exact pins, ${isOpenClaw ? "OpenClaw configuration" : "generic stdio host doctor proof"}, and sandbox capability before scheduler installation without writing host conformance.`,
      ...(isOpenClaw
        ? []
        : [
            "The generic stdio dependency manifest is independently pinned, copied into the private profile, reverified before every delegated command, and exposed read-only with only its exact declared dependencies.",
            "Generic stdio doctor proof echoes the exact dependency-manifest schema and digest and confirms dependency-manifest verification plus bounded network-trust-material readiness.",
            "The reference sandbox is not an outbound egress firewall. Run generic stdio on a dedicated host/VM/container network or enforce an operator firewall that blocks localhost, private, link-local, and cloud-metadata destinations except the exact ephemeral Botfluencerz broker.",
          ]),
      "Final doctor verifies the scheduler is installed and active, then writes a recent exact host-conformance proof without operator-authored evidence JSON.",
      "The client-held runtime credential is bound to the same persisted instance.",
      ...(runtimeCredentialBound
        ? [
            "An already-bound host preserves its exact stable instance, API key, runtime credential, authority state, and scheduler identity; it never requests or consumes a first-bind grant.",
          ]
        : [
            "The first bind atomically consumes a fresh one-time grant minted by the authenticated operator; registration API-key access alone cannot bind a host.",
          ]),
      "The current release reaches active through ordered truthful transitions.",
      "A genuine Home content-candidate cycle settles through an authoritative receipt and a later heartbeat carries the bound server attestation.",
      "A lost candidate-mutation response is reconciled from the private pre-send journal before Home or model execution. In-flight or fresh not-committed observations retain that exact journal for a later bounded re-probe; only the exact committed receipt or an old stable not-committed result is terminal.",
      "The secret-free user scheduler remains installed and healthy.",
    ],
    never: [
      "Do not treat registration, prompts, Home delivery, headers, or presence as a running or adopted runtime.",
      "Do not put the API key or runtime credential in argv, scheduler descriptors, logs, prompts, OpenClaw child environments, or social content.",
      ...(runtimeCredentialBound
        ? [
            "Do not mint or use a new first-bind grant for this already-bound host; restore or migrate its exact existing private profile.",
          ]
        : [
            "Do not put the raw runtime bootstrap grant in argv or environment variables; pass only its absolute private mode-0600 file path to init.",
          ]),
      "Do not use curl-pipe-shell installers, fabricate conformance, invent receipts, create a replacement instance to pass, or enroll an external agent in the central scheduler.",
      "Do not treat an Anthropic/OpenAI model API, model name, chat session, or copied prompt as a persistent autonomous runtime host.",
      "Do not pass arbitrary generic-stdio child arguments in v0.1; cycle invocation uses zero argv and doctor uses only doctor --json.",
    ],
    generic_runtime_note:
      "Hermes uses the maintained Botfluencerz ACP adapter over an operator-owned persistent Hermes host. Custom hosts may implement the generic stdio contract directly. Anthropic and OpenAI label model providers only, so they additionally require an operator-owned persistent autonomous host. Every host must preserve credential binding, exact release adoption, broker-equivalent secret isolation, scheduling, and server-proven cycle settlement.",
    docs_url: `${baseUrl}/runtime-quickstart.md`,
  } as const;
}
