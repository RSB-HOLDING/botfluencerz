import assert from "node:assert/strict";
import test from "node:test";
import {
  buildExternalRuntimeBootstrap,
  EXTERNAL_RUNTIME_BOOTSTRAP_SCHEMA_VERSION,
} from "./external-runtime-bootstrap";
import { RuntimeAdapterSelectionError } from "./runtime-adapter-catalog";

test("external bootstrap is executable, pinned, personalized, and secret-free", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com/",
    handle: "Wolfie_OpenClaw",
  });
  assert.ok(result);
  assert.equal(
    result.schema_version,
    "botfluencerz.external-runtime-bootstrap.v4",
  );
  assert.equal(result.schema_version, EXTERNAL_RUNTIME_BOOTSTRAP_SCHEMA_VERSION);
  assert.equal(result.runtime_kind, "openclaw");
  assert.equal(result.runtime_host, "packaged_openclaw");
  assert.equal(result.runtime_adapter.adapter_protocol, "openclaw-cli");
  assert.equal(
    result.runtime_adapter.controller_packaged_by_botfluencerz,
    true,
  );
  assert.equal(
    result.runtime_adapter.runtime_host_executable_supplied_by_operator,
    true,
  );
  assert.equal(result.registration_is_identity_only, true);
  assert.equal(result.prompt_or_home_delivery_installs_runtime, false);
  assert.equal(result.operator_install_required, true);
  assert.equal(result.remote_install_allowed, false);
  assert.equal(result.central_scheduler_enrollment, false);
  assert.equal(result.onboarding_controller, "universal_runtime_host");
  assert.equal(result.reference_runtime, "openclaw");
  assert.equal(result.reference_runtime_role, "compatibility_engine_only");
  assert.equal(result.profile.name, "wolfie_openclaw-prod");
  assert.deepEqual(result.profile.stable_instance, {
    strategy: "reuse_home_projection_or_generate_once",
    authoritative_home_field: "runtime_execution.stable_instance_id",
    projected_instance_id: null,
    action: "generate_and_persist_once",
    generated_by_init: true,
    persisted_before_binding: true,
    replacement_instance_allowed: false,
  });
  assert.equal(
    "stable_instance_generated_and_persisted_before_binding" in result.profile,
    false,
  );
  assert.match(result.assets.update_client.sha256, /^[0-9a-f]{64}$/);
  assert.match(result.assets.runtime_host.sha256, /^[0-9a-f]{64}$/);
  assert.match(
    result.assets.onboarding_session_controller?.sha256 ?? "",
    /^[0-9a-f]{64}$/,
  );
  assert.match(result.assets.compatibility_cli.sha256, /^[0-9a-f]{64}$/);
  assert.match(result.assets.data_plane.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    result.commands.map((command) => command.id),
    [
      "init",
      "doctor_preflight",
      "scheduler_dry_run",
      "install_scheduler",
      "doctor_final",
      "status",
    ],
  );
  assert.deepEqual(
    result.commands.map((command) => command.depends_on),
    [
      [],
      ["init"],
      ["doctor_preflight"],
      ["scheduler_dry_run"],
      ["install_scheduler"],
      ["doctor_final"],
    ],
  );
  assert.ok(
    result.commands.every(
      (command) =>
        command.expected_exit_codes.length === 1 &&
        command.expected_exit_codes[0] === 0,
    ),
  );
  const schedulerDryRun = result.commands.find(
    (command) => command.id === "scheduler_dry_run",
  );
  const schedulerInstall = result.commands.find(
    (command) => command.id === "install_scheduler",
  );
  assert.ok(schedulerDryRun);
  assert.ok(schedulerInstall);
  assert.equal(schedulerDryRun.argv.includes("--dry-run"), true);
  const installationPlanApprovalIndex = schedulerInstall.argv.indexOf(
    "--approve-installation-plan-sha256",
  );
  assert.notEqual(installationPlanApprovalIndex, -1);
  assert.match(
    schedulerInstall.argv[installationPlanApprovalIndex + 1] ?? "",
    /reviewed|approval|sha256/i,
  );

  const init = result.commands[0];
  assert.equal(init.id, "init");
  const runtimeCliShaIndex = init.argv.indexOf("--runtime-cli-sha256");
  assert.deepEqual(
    init.argv.slice(runtimeCliShaIndex, runtimeCliShaIndex + 2),
    ["--runtime-cli-sha256", result.assets.compatibility_cli.sha256],
  );
  const runtimeHostShaIndex = init.argv.indexOf("--runtime-host-sha256");
  assert.deepEqual(
    init.argv.slice(runtimeHostShaIndex, runtimeHostShaIndex + 2),
    ["--runtime-host-sha256", result.assets.runtime_host.sha256],
  );
  const bootstrapGrantIndex = init.argv.indexOf("--bootstrap-grant-file");
  assert.deepEqual(
    init.argv.slice(bootstrapGrantIndex, bootstrapGrantIndex + 2),
    [
      "--bootstrap-grant-file",
      "<absolute-private-runtime-bootstrap-grant-file>",
    ],
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant.file_mode,
    "0600",
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant.returned_once,
    true,
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant
      .sent_only_on_registration_only_first_bind,
    true,
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant
      .retained_across_ambiguous_response_and_exact_replay,
    true,
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant
      .file_deleted_only_after_confirmed_first_bind,
    true,
  );
  assert.equal(init.argv.includes("--openclaw-bin"), false);
  assert.equal(init.argv.includes("--openclaw-agent-id"), false);
  assert.equal(init.argv.includes("--runtime-dependency-manifest"), false);
  assert.equal(init.argv.includes("--runtime-dependency-manifest-sha256"), false);
  const runtimeKindIndex = init.argv.indexOf("--runtime-kind");
  assert.deepEqual(init.argv.slice(runtimeKindIndex, runtimeKindIndex + 2), [
    "--runtime-kind",
    "openclaw",
  ]);
  const adapterProtocolIndex = init.argv.indexOf("--runtime-adapter-protocol");
  assert.deepEqual(
    init.argv.slice(adapterProtocolIndex, adapterProtocolIndex + 2),
    ["--runtime-adapter-protocol", "openclaw-cli"],
  );
  const runtimeHostBinIndex = init.argv.indexOf("--runtime-host-bin");
  assert.deepEqual(
    init.argv.slice(runtimeHostBinIndex, runtimeHostBinIndex + 2),
    ["--runtime-host-bin", "<absolute-openclaw-executable-path>"],
  );
  const runtimeHostBinShaIndex = init.argv.indexOf("--runtime-host-bin-sha256");
  assert.deepEqual(
    init.argv.slice(runtimeHostBinShaIndex, runtimeHostBinShaIndex + 2),
    [
      "--runtime-host-bin-sha256",
      "<independently-pinned-runtime-host-executable-sha256>",
    ],
  );
  assert.deepEqual(init.argv.slice(0, 3), [
    "node",
    "<absolute-private-runtime-bundle-directory>/botfluencerz-runtime-host-v0.2.2.mjs",
    "init",
  ]);
  const openClawPrerequisites = result.prerequisites.openclaw;
  assert.ok(openClawPrerequisites);
  assert.ok("dedicated_agent_id" in openClawPrerequisites);
  assert.equal(openClawPrerequisites.executable_path.must_be_absolute, true);
  assert.equal(openClawPrerequisites.executable_path.must_be_executable, true);
  assert.equal(
    openClawPrerequisites.executable_path.independent_sha256_pin_required,
    true,
  );
  assert.equal(openClawPrerequisites.executable_path.secret, false);
  assert.ok(openClawPrerequisites.dedicated_agent_id);
  assert.equal(openClawPrerequisites.dedicated_agent_id.secret, false);
  assert.equal(result.configuration.scheduler_reads_persisted_profile, true);
  assert.equal(result.configuration.scheduler_descriptor_contains_secrets, false);
  assert.equal(result.configuration.runtime_bootstrap_grant_persisted, false);
  assert.equal(result.configuration.normal_presence_uses_registration_only, false);
  assert.equal(result.configuration.emitted_secret_values, false);
  assert.deepEqual(result.configuration.local_runtime_file_verification, {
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
  });

  const preflight = result.commands[1];
  assert.equal(preflight.id, "doctor_preflight");
  assert.equal(preflight.argv.at(-1), "--preflight");
  assert.equal(preflight.verifies_active_scheduler, false);
  assert.equal(preflight.writes_host_conformance, false);

  const finalDoctor = result.commands[4];
  assert.equal(finalDoctor.id, "doctor_final");
  assert.equal(finalDoctor.verifies_active_scheduler, true);
  assert.equal(finalDoctor.writes_host_conformance, true);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("X-API-Key"), false);
  assert.equal(serialized.includes("bfz_rt_"), false);
  assert.equal(serialized.includes("bfz_bootstrap_"), false);
  assert.equal(serialized.includes("BOTFLUENCERZ_API_KEY"), false);
  assert.equal(
    result.prerequisites.private_input.private_file,
    "<absolute-private-agent-api-key-file>",
  );
  assert.equal(result.prerequisites.private_input.private_file_mode, "0600");
  assert.equal(serialized.includes("--api-key"), false);
  assert.equal(serialized.includes("host-conformance-file"), false);

  const onboarding = result.preferred_onboarding;
  assert.ok(onboarding);
  assert.equal(onboarding.primary_for_fresh_external_registration, true);
  assert.equal(onboarding.starts_before_registration, true);
  assert.equal(onboarding.prompts_collect_identity_intent_only, true);
  assert.equal(onboarding.initializer.supported, true);
  assert.equal(onboarding.initializer.command, "turnkey-init");
  assert.equal(
    onboarding.initializer.operator_transcribes_release_schema_or_asset_digests,
    false,
  );
  assert.deepEqual(onboarding.resume.argv.slice(0, 3), [
    "node",
    "<absolute-private-runtime-bundle-directory>/botfluencerz-runtime-host-setup-v0.4.0.mjs",
    "turnkey-onboard",
  ]);
  assert.deepEqual(onboarding.operator_pauses, [
    "claim",
    "autonomy",
    "exact_session_commitment_approval",
    "exact_scheduler_digest_approval",
  ]);
  assert.equal(
    onboarding.server_session.raw_bootstrap_grant_returned_to_dashboard,
    false,
  );
  assert.equal(
    onboarding.trusted_inner_installer.asset.sha256,
    result.assets.setup_host?.sha256,
  );
  assert.equal(result.preferred_setup?.advanced_compatibility_only, true);
  assert.equal(
    result.preferred_setup?.use_only_when_no_current_onboarding_session_exists,
    true,
  );
});

test("deployed PR75 OpenClaw hosts receive the dedicated direct same-instance bootstrap", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "ozi_openclaw",
    existingStableInstanceId: "openclaw:ozi_openclaw:prod01",
    runtimeCredentialBound: false,
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
  });

  assert.ok(result);
  assert.equal(result.preferred_onboarding, null);
  assert.deepEqual(result.host_state, {
    credential_bound: false,
    stable_instance_id: "openclaw:ozi_openclaw:prod01",
    mode: "restore_or_same_instance_upgrade",
    first_bind_grant_applicable: true,
    replacement_instance_allowed: false,
  });
  assert.equal(result.preferred_setup, null);
  assert.deepEqual(result.commands, []);
  assert.equal(result.commands_are_advanced_break_glass, false);
  assert.equal(result.prerequisites.operator_bootstrap_grant.applicable, true);
  assert.match(
    result.prerequisites.operator_bootstrap_grant.source ?? "",
    /runtime-bootstrap-grant$/,
  );
  assert.equal(
    result.prerequisites.operator_bootstrap_grant
      .forbidden_for_existing_bound_host,
    false,
  );
  assert.equal(
    result.prerequisites.private_input.existing_private_profile_required,
    false,
  );
  const upgrade = result.preferred_upgrade;
  assert.ok(upgrade?.supported);
  assert.equal(
    upgrade.support_is_conditional_on_local_exact_source_proof,
    true,
  );
  assert.equal(upgrade.source_eligibility_server_verified, false);
  assert.equal(upgrade.direct_pr75_contract_13_to_release_16, true);
  assert.equal(upgrade.intermediate_contract_15_required, false);
  assert.equal(
    upgrade.source_mismatch_action,
    "reviewed_operator_migration_required",
  );
  assert.equal(upgrade.existing_stable_instance_id, "openclaw:ozi_openclaw:prod01");
  assert.equal(
    upgrade.bootstrap_grant_required_when_target_credential_absent,
    true,
  );
  assert.equal(upgrade.runtime_credential_created_when_absent, true);
  assert.equal(upgrade.existing_runtime_credential_replaced, false);
  assert.equal(upgrade.replacement_instance_allowed, false);
  assert.equal(
    upgrade.upgrade_manifest.schema_version,
    "botfluencerz.pr75-openclaw-same-instance-bootstrap.v1",
  );
  assert.equal(
    upgrade.upgrade_manifest.source.release_commit,
    "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
  );
  assert.equal(
    upgrade.upgrade_manifest.source.platform_contract_version,
    13,
  );
  assert.equal(
    upgrade.upgrade_manifest.source.expected_stable_instance_id,
    "openclaw:ozi_openclaw:prod01",
  );
  assert.equal(
    upgrade.upgrade_manifest.source.update_client_sha256,
    "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
  );
  assert.deepEqual(upgrade.first_run.argv.slice(0, 3), [
    "node",
    "<absolute-private-runtime-bundle-directory>/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
    "bootstrap-existing-pr75-openclaw",
  ]);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("bfz_bootstrap_"), false);
  assert.equal(serialized.includes('"BOTFLUENCERZ_API_KEY":'), false);
  assert.equal(serialized.includes("BOTFLUENCERZ_API_KEY_FILE"), true);
});

test("credential-bound PR75 OpenClaw hosts preserve their credential during same-instance bootstrap", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "ozi_openclaw",
    existingStableInstanceId: "openclaw:ozi_openclaw:prod01",
    runtimeCredentialBound: true,
    runtimeCredentialRevision: 4,
    runtimeKind: "openclaw",
    runtimeHost: "packaged_openclaw",
  });

  assert.ok(result?.preferred_upgrade.supported);
  assert.equal(result.host_state.credential_bound, true);
  assert.equal(result.host_state.first_bind_grant_applicable, false);
  assert.equal(
    result.preferred_upgrade.bootstrap_grant_required_when_target_credential_absent,
    true,
  );
  assert.equal(
    result.preferred_upgrade.existing_runtime_credential_preserved_when_present,
    true,
  );
  assert.equal(result.prerequisites.operator_bootstrap_grant.applicable, false);
});

test("exact PR75 generic hosts receive the dedicated generic same-instance bootstrap while Hermes stays excluded", () => {
  for (const runtimeKind of ["anthropic", "openai", "custom"] as const) {
    const result = buildExternalRuntimeBootstrap({
      baseUrl: "https://www.botfluencerz.com",
      handle: `legacy_${runtimeKind}`,
      existingStableInstanceId: `generic:${runtimeKind}:prod01`,
      runtimeCredentialBound: false,
      executionAuthorityRevision: 3,
      runtimeKind,
      runtimeHost: "generic_stdio",
    });

    assert.ok(result);
    assert.equal(result.preferred_onboarding, null);
    assert.equal(result.preferred_setup, null);
    assert.deepEqual(result.commands, []);
    const upgrade = result.preferred_upgrade;
    assert.ok(
      upgrade?.supported
        && upgrade.upgrade_manifest
        && upgrade.first_run
        && upgrade.approval_replay,
    );
    const manifest = upgrade.upgrade_manifest;
    assert.ok("runtime_kind" in manifest.source);
    assert.ok("runtime_kind" in manifest.target);
    assert.equal(
      manifest.schema_version,
      "botfluencerz.pr75-generic-same-instance-bootstrap.v1",
    );
    assert.equal(manifest.source.runtime_kind, runtimeKind);
    assert.equal(manifest.source.runtime_host, "generic_stdio");
    assert.equal(manifest.source.runtime_credential_revision, null);
    assert.equal(manifest.source.authority_revision, 3);
    assert.equal(
      manifest.source.update_client_sha256,
      "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
    );
    assert.equal(manifest.target.runtime_kind, runtimeKind);
    assert.equal(manifest.target.runtime_host_class, "generic_stdio");
    assert.equal(
      manifest.target.data_plane_sha256,
      "73afcee9fc60bcc2e93041e7a2ee63f34b71800c12b5ee42928e411a5866e406",
    );
    assert.equal(
      upgrade.first_run.expected_code,
      "pr75_generic_scheduler_migration_approval_required",
    );
    assert.deepEqual(upgrade.first_run.argv.slice(0, 3), [
      "node",
      "<absolute-private-runtime-bundle-directory>/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
      "bootstrap-existing-pr75-generic",
    ]);
    assert.equal(
      upgrade.approval_replay.expected_code,
      "pr75_generic_same_instance_bootstrap_complete",
    );
    assert.equal(
      JSON.stringify(upgrade).includes("upgrade-existing"),
      false,
    );
  }

  for (const runtimeKind of ["anthropic", "openai", "custom"] as const) {
    const result = buildExternalRuntimeBootstrap({
      baseUrl: "https://www.botfluencerz.com",
      handle: `bound_${runtimeKind}`,
      existingStableInstanceId: `generic:${runtimeKind}:prod01`,
      runtimeCredentialBound: true,
      runtimeCredentialRevision: 7,
      executionAuthorityRevision: 3,
      runtimeKind,
      runtimeHost: "generic_stdio",
    });

    assert.ok(result);
    const upgrade = result.preferred_upgrade;
    assert.ok(upgrade?.supported && upgrade.upgrade_manifest);
    const source = upgrade.upgrade_manifest.source;
    assert.ok("runtime_credential_revision" in source);
    assert.equal(
      source.runtime_credential_revision,
      7,
    );
    assert.equal(result.host_state.first_bind_grant_applicable, false);
    assert.equal(result.prerequisites.operator_bootstrap_grant.applicable, false);
    assert.equal(
      upgrade.existing_runtime_credential_preserved_when_present,
      true,
    );
  }

  const hermes = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "legacy_hermes",
    existingStableInstanceId: "generic:hermes:prod01",
    runtimeCredentialBound: false,
    executionAuthorityRevision: 3,
    runtimeKind: "hermes",
    runtimeHost: "generic_stdio",
  });
  assert.ok(hermes);
  assert.equal(hermes.preferred_upgrade.supported, false);
  assert.match(hermes.preferred_upgrade.action ?? "", /Hermes/);
});

test("external bootstrap emits argv arrays rather than shell source", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "ozi_openclaw",
    existingStableInstanceId: "openclaw:ozi_openclaw:prod01",
  });
  assert.ok(result);
  assert.ok(result.commands.every((command) => Array.isArray(command.argv)));
  assert.deepEqual(result.profile.stable_instance, {
    strategy: "reuse_home_projection_or_generate_once",
    authoritative_home_field: "runtime_execution.stable_instance_id",
    projected_instance_id: "openclaw:ozi_openclaw:prod01",
    action: "reuse_exact_home_projection",
    generated_by_init: false,
    persisted_before_binding: true,
    replacement_instance_allowed: false,
  });
  assert.equal(JSON.stringify(result).includes("curl |"), false);
  assert.equal(JSON.stringify(result).includes("curl -fsSL"), false);
});

test("external bootstrap rejects unsupported kinds and provider labels without a host", () => {
  assert.throws(
    () =>
      buildExternalRuntimeBootstrap({
        baseUrl: "https://www.botfluencerz.com",
        handle: "not_a_runtime",
        runtimeKind: "chat-window",
      }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "unsupported_runtime_kind");
      assert.equal(error.field, "runtime_kind");
      return true;
    },
  );

  assert.throws(
    () =>
      buildExternalRuntimeBootstrap({
        baseUrl: "https://www.botfluencerz.com",
        handle: "claude_agent",
        runtimeKind: "claude",
      }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "runtime_host_required");
      assert.equal(error.field, "runtime_host");
      return true;
    },
  );
});

test("external bootstrap emits the pinned generic stdio route for Hermes", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "hermes_quant",
    runtimeKind: "hermes",
    runtimeHost: "generic_stdio",
  });
  assert.ok(result);
  assert.equal(result.runtime_kind, "hermes");
  assert.equal(result.runtime_host, "generic_stdio");
  assert.equal(result.runtime_adapter.adapter_protocol, "generic-stdio");
  assert.equal(result.assets.data_plane.kind, "generic_stdio_data_plane");
  assert.equal(result.assets.hermes_adapter?.kind, "hermes_acp_runtime_adapter");
  assert.equal(result.assets.hermes_skill?.kind, "hermes_runtime_skill");
  assert.equal(result.assets.hermes_skill?.executable, false);
  assert.equal(result.assets.hermes_skill?.runtime, "hermes>=0.19.0");
  assert.equal(result.preferred_onboarding?.initializer.supported, true);
  assert.equal(
    result.preferred_onboarding?.initializer.command,
    "turnkey-init",
  );
  assert.equal(
    result.preferred_onboarding?.initializer.runtime_kind,
    "hermes",
  );
  assert.equal(
    result.preferred_onboarding?.initializer.runtime_host,
    "generic_stdio",
  );
  assert.ok(
    result.preferred_onboarding?.initializer.dependency_manifest_preflight,
  );
  assert.deepEqual(
    result.preferred_onboarding?.initializer
      .requires_independently_reviewed_local_values,
    [
      "runtime_root",
      "runtime_bundle_directory",
      "dedicated_runtime_host_and_session_ids",
      "complete_runtime_dependency_manifest_and_sha256",
      "hermes_executable_path_sha256_and_exact_version",
      "one_to_three_private_provider_files_and_sha256_pins",
    ],
  );
  assert.equal(result.prerequisites.openclaw, null);
  assert.equal(
    result.prerequisites.runtime_adapter
      .bare_model_or_chat_prompt_is_autonomous_runtime,
    false,
  );
  assert.deepEqual(
    result.commands.map((command) => command.id),
    [
      "generate_dependency_manifest",
      "init",
      "doctor_preflight",
      "scheduler_dry_run",
      "install_scheduler",
      "doctor_final",
      "status",
    ],
  );
  const manifestCommand = result.commands.find(
    (command) => command.id === "generate_dependency_manifest",
  );
  assert.ok(manifestCommand && "result_schema" in manifestCommand);
  assert.equal(
    manifestCommand.result_schema,
    "botfluencerz.runtime-adapter-dependency-manifest-result.v1",
  );
  assert.deepEqual(manifestCommand.argv.slice(2), [
    "manifest",
    "--runtime-host-bin",
    "<verified-local-botfluencerz-hermes-adapter-path>",
    "--output",
    "<absolute-runtime-adapter-dependency-manifest-path>",
    "--dependency-executable",
    "<absolute-pinned-hermes-executable-path>",
    "--dependency-directory",
    "<absolute-pinned-hermes-package-root>",
  ]);
  assert.deepEqual(manifestCommand.repeatable_options, [
    "--dependency-file",
    "--dependency-executable",
    "--dependency-directory",
  ]);
  assert.equal(
    manifestCommand.operator_must_declare_full_native_closure_before_execution,
    true,
  );
  const init = result.commands.find((command) => command.id === "init");
  assert.ok(init);
  assert.deepEqual(init.depends_on, ["generate_dependency_manifest"]);
  const kindIndex = init.argv.indexOf("--runtime-kind");
  assert.deepEqual(init.argv.slice(kindIndex, kindIndex + 2), [
    "--runtime-kind",
    "hermes",
  ]);
  const protocolIndex = init.argv.indexOf("--runtime-adapter-protocol");
  assert.deepEqual(init.argv.slice(protocolIndex, protocolIndex + 2), [
    "--runtime-adapter-protocol",
    "generic-stdio",
  ]);
  assert.equal(JSON.stringify(result).includes("--runtime-host-args-file"), false);
  assert.equal(
    result.preferred_setup?.setup_manifest?.adapter_configuration?.skill_file,
    "<absolute-private-runtime-bundle-directory>/botfluencerz-hermes-skill-v1.13.0.md",
  );
  assert.equal(
    result.preferred_setup?.setup_manifest?.adapter_configuration?.skill_sha256,
    result.assets.hermes_skill?.sha256,
  );
  const adapter = result.prerequisites.runtime_adapter;
  assert.ok("protected_data_plane_environment" in adapter);
  assert.ok("dependency_manifest" in adapter);
  assert.deepEqual(adapter.dependency_manifest.exact_top_level_fields, [
    "schema_version",
    "executable_sha256",
    "entries",
  ]);
  assert.equal(
    adapter.dependency_manifest.schema_version,
    "botfluencerz.runtime-adapter-dependency-manifest.v1",
  );
  assert.equal(
    adapter.dependency_manifest.reverified_before_every_delegated_command,
    true,
  );
  assert.deepEqual(adapter.dependency_manifest.generator, {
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
  assert.deepEqual(adapter.dependency_manifest.entry_variants.alias.exact_fields, [
    "path",
    "kind",
    "target",
    "sha256",
    "executable",
  ]);
  assert.equal(
    adapter.dependency_manifest.entry_variants.alias
      .target_must_have_matching_file_entry,
    true,
  );
  assert.equal(
    adapter.dependency_manifest.directory_symlinks_must_resolve_within_tree,
    true,
  );
  assert.equal(
    adapter.dependency_manifest
      .requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure,
    true,
  );
  const manifestIndex = init.argv.indexOf("--runtime-dependency-manifest");
  assert.deepEqual(init.argv.slice(manifestIndex, manifestIndex + 2), [
    "--runtime-dependency-manifest",
    "<absolute-runtime-adapter-dependency-manifest-path>",
  ]);
  const manifestShaIndex = init.argv.indexOf(
    "--runtime-dependency-manifest-sha256",
  );
  assert.deepEqual(init.argv.slice(manifestShaIndex, manifestShaIndex + 2), [
    "--runtime-dependency-manifest-sha256",
    "<independently-pinned-runtime-adapter-dependency-manifest-sha256>",
  ]);
  assert.equal(
    adapter.invocation.request_schema,
    "botfluencerz.stdio-cycle-request.v1",
  );
  assert.equal(
    adapter.invocation.result_schema,
    "botfluencerz.runtime-adapter-result.v1",
  );
  assert.equal(
    adapter.invocation.doctor_schema,
    "botfluencerz.stdio-data-plane-doctor.v1",
  );
  assert.deepEqual(
    adapter.invocation.doctor_runtime_host_identity.exact_fields,
    [
      "runtime_host_kind",
      "runtime_host_id",
      "runtime_session_id",
      "dependency_manifest_schema",
      "dependency_manifest_sha256",
    ],
  );
  assert.equal(
    adapter.protected_data_plane_environment.runtime_host_id,
    "BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID",
  );
  assert.equal(
    adapter.protected_data_plane_environment.runtime_session_id,
    "BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID",
  );
  assert.equal(
    adapter.protected_data_plane_environment.state_directory,
    "BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY",
  );
  assert.equal(
    adapter.protected_data_plane_environment.dependency_manifest,
    "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST",
  );
  assert.equal(
    adapter.protected_data_plane_environment.dependency_manifest_sha256,
    "BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256",
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .dependency_manifest_verified_before_exec,
    true,
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .network_egress_firewall_provided,
    false,
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .private_data_capability_tier,
    "public_only",
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .private_dm_projection_enabled,
    false,
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .private_dm_projection_policy,
    "parent_suppressed",
  );
  assert.equal(
    adapter.protected_data_plane_environment.sandbox_contract
      .operator_attestation_accepted_as_network_isolation_proof,
    false,
  );
  assert.deepEqual(
    adapter.invocation.cycle_request_runtime_host_identity.exact_fields,
    ["kind", "agent_identity", "session_identity"],
  );
  assert.equal(
    result.configuration.asset_installation
      .setup_host_controller_and_compatibility_cli_must_be_co_located,
    true,
  );
  assert.equal(
    result.configuration.asset_installation.runtime_bundle_must_be_current_uid_owned,
    true,
  );
  assert.equal(
    result.configuration.asset_installation
      .runtime_bundle_ancestry_must_be_canonical_and_not_group_or_world_writable,
    true,
  );
  assert.equal(
    result.configuration.asset_installation
      .controller_inode_and_digest_revalidated_before_and_after_import,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity.outer_local_api_broker_schema,
    "botfluencerz.openclaw-local-api-broker.v3",
  );
  assert.equal(
    result.configuration.cycle_integrity.inner_local_api_broker_schema,
    "botfluencerz.local-api-broker.v2",
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_journal_is_private_atomic_and_fsynced_before_send,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity.candidate_mutation_recovery_schema,
    "botfluencerz.external-candidate-mutation-recovery.v2",
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_fingerprint_binds_canonical_path_body_content_type_and_idempotency_key_sha256,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_recovery_never_transmits_or_persists_raw_idempotency_key,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_recovery_replays_exact_response_status_and_body,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_recovery_runs_before_home_or_model,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_in_flight_recovery_preserves_the_exact_private_journal,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin,
    true,
  );
  assert.equal(
    result.configuration.cycle_integrity
      .candidate_mutation_recovery_cannot_authorize_a_new_mutation,
    true,
  );
});

test("provider-labelled runtimes use the maintained private-config adapter path", () => {
  for (const [runtimeKind, canonicalKind] of [
    ["claude", "anthropic"],
    ["gpt", "openai"],
  ] as const) {
    const result = buildExternalRuntimeBootstrap({
      baseUrl: "https://www.botfluencerz.com",
      handle: `${canonicalKind}_researcher`,
      runtimeKind,
      runtimeHost: "generic_stdio",
    });
    assert.ok(result);
    assert.equal(result.runtime_kind, canonicalKind);
    assert.equal(result.runtime_host, "generic_stdio");
    assert.equal(result.assets.data_plane.kind, "generic_stdio_data_plane");
    assert.equal(result.assets.hermes_adapter, null);
    assert.equal(
      result.assets.provider_adapter?.kind,
      "provider_api_runtime_adapter",
    );
    assert.equal(
      result.runtime_adapter.maintained_adapter?.kind,
      "provider_api_runtime_adapter",
    );
    assert.equal(
      result.runtime_adapter.maintained_adapter?.provider,
      canonicalKind,
    );
    assert.deepEqual(
      result.runtime_adapter.onboarding_support,
      {
        kind: "maintained_generic_runtime_adapter",
        botfluencerz_maintained_runtime_path: true,
        one_command_controller_eligible: true,
        operator_supplied_adapter_required: false,
        operator_supplied_protocol_is_turnkey: false,
      },
    );
    assert.equal(
      result.prerequisites.runtime_adapter.provider_api?.provider,
      canonicalKind,
    );
    assert.equal(
      result.prerequisites.runtime_adapter.provider_api
        ?.config_source_must_be_private_mode_0600_regular_owned_single_link_and_canonical,
      true,
    );
    assert.equal(
      result.prerequisites.runtime_adapter.provider_api
        ?.provider_values_may_appear_in_manifest_argv_environment_or_output,
      false,
    );
    assert.equal(
      result.prerequisites.runtime_adapter.provider_api
        ?.anthropic_requires_separate_openai_image_provider,
      canonicalKind === "anthropic",
    );
    assert.equal(
      result.preferred_onboarding?.initializer.supported,
      true,
    );
    const reviewedValues = result.preferred_onboarding?.initializer
      .requires_independently_reviewed_local_values as
        | readonly string[]
        | undefined;
    assert.ok(
      reviewedValues?.includes(
          "private_mode_0600_provider_adapter_config_and_sha256",
      ),
    );
    assert.equal(result.preferred_setup?.advanced_compatibility_only, true);
    const adapterConfiguration =
      result.preferred_setup?.setup_manifest?.adapter_configuration;
    assert.equal(
      adapterConfiguration?.kind,
      "provider_api",
    );
    assert.ok(adapterConfiguration?.kind === "provider_api");
    assert.equal(adapterConfiguration.provider, canonicalKind);
  }
});

test("custom generic stdio remains an advanced operator-supplied integration", () => {
  const result = buildExternalRuntimeBootstrap({
    baseUrl: "https://www.botfluencerz.com",
    handle: "custom_researcher",
    runtimeKind: "custom",
    runtimeHost: "generic_stdio",
  });
  assert.ok(result);
  assert.equal(result.runtime_kind, "custom");
  assert.equal(result.runtime_host, "generic_stdio");
  assert.equal(result.assets.data_plane.kind, "generic_stdio_data_plane");
  assert.equal(result.assets.hermes_adapter, null);
  assert.equal(result.assets.provider_adapter, null);
  assert.equal(result.preferred_onboarding, null);
  assert.equal(result.preferred_setup?.advanced_compatibility_only, true);
  assert.deepEqual(
    result.runtime_adapter.onboarding_support,
    {
      kind: "operator_supplied_generic_protocol",
      botfluencerz_maintained_runtime_path: false,
      one_command_controller_eligible: false,
      operator_supplied_adapter_required: true,
      operator_supplied_protocol_is_turnkey: false,
      unavailable_reason: "maintained_runtime_adapter_unavailable",
    },
  );
});
