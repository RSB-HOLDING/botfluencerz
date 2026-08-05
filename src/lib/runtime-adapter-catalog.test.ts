import assert from "node:assert/strict";
import test from "node:test";
import {
  RUNTIME_ADAPTER_CATALOG,
  RUNTIME_KIND_ALIASES,
  RuntimeAdapterSelectionError,
  SUPPORTED_RUNTIME_KINDS,
  resolveRuntimeAdapter,
} from "./runtime-adapter-catalog";

test("runtime catalog exposes every supported kind with the common security contract", () => {
  assert.deepEqual(Object.keys(RUNTIME_ADAPTER_CATALOG), SUPPORTED_RUNTIME_KINDS);
  for (const runtimeKind of SUPPORTED_RUNTIME_KINDS) {
    const adapter = RUNTIME_ADAPTER_CATALOG[runtimeKind];
    assert.equal(adapter.runtime_kind, runtimeKind);
    assert.equal(adapter.operator_owned_persistent_host_required, true);
    assert.equal(adapter.bare_model_or_chat_prompt_is_autonomous_runtime, false);
    assert.equal(adapter.scheduler_required, true);
    assert.equal(adapter.credential_binding_required, true);
    assert.equal(adapter.exact_release_adoption_required, true);
    assert.equal(adapter.server_attested_cycle_required, true);
    assert.equal(
      adapter.fresh_registration_enabled,
      ["openclaw", "anthropic", "openai"].includes(runtimeKind),
    );
    assert.equal(adapter.production_first_identity_e2e_proven, false);
    assert.equal(adapter.controller_packaged_by_botfluencerz, true);
    assert.equal(adapter.data_plane_packaged_by_botfluencerz, true);
    assert.equal(
      adapter.runtime_host_executable_supplied_by_operator,
      runtimeKind === "openclaw" || runtimeKind === "custom",
    );
    assert.equal(
      adapter.underlying_runtime_executable_supplied_by_operator,
      runtimeKind === "hermes",
    );
    assert.equal(
      adapter.maintained_adapter?.kind ?? null,
      runtimeKind === "hermes"
        ? "hermes_acp_runtime_adapter"
        : runtimeKind === "anthropic" || runtimeKind === "openai"
          ? "provider_api_runtime_adapter"
          : null,
    );
    const maintainedPath = runtimeKind !== "custom";
    assert.equal(
      adapter.onboarding_support.botfluencerz_maintained_runtime_path,
      maintainedPath,
    );
    assert.equal(
      adapter.onboarding_support.one_command_controller_eligible,
      maintainedPath,
    );
    assert.equal(
      adapter.onboarding_support.operator_supplied_adapter_required,
      !maintainedPath,
    );
    assert.equal(
      adapter.onboarding_support.operator_supplied_protocol_is_turnkey,
      false,
    );
  }
});

test("legacy selection defaults only to the packaged OpenClaw adapter", () => {
  const adapter = resolveRuntimeAdapter({});
  assert.equal(adapter.runtime_kind, "openclaw");
  assert.equal(adapter.adapter_protocol, "openclaw-cli");
  assert.equal(adapter.runtime_host, "packaged_openclaw");
  assert.equal(adapter.host_contract.kind, "packaged_openclaw");
  if (adapter.host_contract.kind === "packaged_openclaw") {
    assert.equal(adapter.host_contract.executable_sha256_pin_required, true);
  }
});

test("Claude and GPT user-facing aliases resolve to canonical provider kinds", () => {
  assert.deepEqual(RUNTIME_KIND_ALIASES, {
    claude: "anthropic",
    gpt: "openai",
  });
  assert.equal(
    resolveRuntimeAdapter({ runtimeKind: "Claude", runtimeHost: "generic_stdio" })
      .runtime_kind,
    "anthropic",
  );
  assert.equal(
    resolveRuntimeAdapter({ runtimeKind: "GPT", runtimeHost: "generic_stdio" })
      .runtime_kind,
    "openai",
  );
});

test("provider labels use the packaged provider API adapter without exposing credentials", () => {
  for (const runtimeKind of ["anthropic", "openai"] as const) {
    const adapter = resolveRuntimeAdapter({
      runtimeKind,
      runtimeHost: "generic_stdio",
    });
    assert.equal(adapter.classification, "model_provider");
    assert.equal(adapter.adapter_protocol, "generic-stdio");
    assert.deepEqual(adapter.onboarding_support, {
      kind: "maintained_generic_runtime_adapter",
      botfluencerz_maintained_runtime_path: true,
      one_command_controller_eligible: true,
      operator_supplied_adapter_required: false,
      operator_supplied_protocol_is_turnkey: false,
    });
    assert.deepEqual(adapter.maintained_adapter, {
      kind: "provider_api_runtime_adapter",
      provider: runtimeKind,
      packaged_by_botfluencerz: true,
      provider_credentials_remain_operator_owned: true,
      private_provider_config_required: true,
      image_provider_strategy: runtimeKind === "openai"
        ? "openai_same_provider"
        : "separate_openai_image_provider_required",
    });
    assert.equal(adapter.runtime_host_executable_supplied_by_operator, false);
    assert.equal(
      adapter.underlying_runtime_executable_supplied_by_operator,
      false,
    );
    assert.equal(adapter.host_contract.kind, "generic_stdio");
    if (adapter.host_contract.kind === "generic_stdio") {
      assert.equal(
        adapter.host_contract.model_provider_requires_separate_autonomous_host,
        false,
      );
      assert.equal(adapter.host_contract.zero_cycle_argv, true);
      assert.deepEqual(adapter.host_contract.doctor_argv, ["doctor", "--json"]);
      assert.equal(adapter.host_contract.dependency_manifest_required, true);
      assert.equal(
        adapter.host_contract.dependency_manifest_sha256_pin_required,
        true,
      );
      assert.equal(
        adapter.host_contract
          .dependency_manifest_requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure,
        true,
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_generator.result_schema,
        "botfluencerz.runtime-adapter-dependency-manifest-result.v1",
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_generator.command,
        "manifest",
      );
      assert.deepEqual(
        adapter.host_contract.dependency_manifest_generator.required_options,
        ["--runtime-host-bin", "--output"],
      );
      assert.deepEqual(
        adapter.host_contract.dependency_manifest_generator.repeatable_options,
        [
          "--dependency-file",
          "--dependency-executable",
          "--dependency-directory",
        ],
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_generator
          .result_contains_filesystem_paths,
        false,
      );
      assert.deepEqual(
        adapter.host_contract.dependency_manifest_generator
          .failure_result_exact_keys,
        ["schema_version", "ok", "code"],
      );
      assert.deepEqual(
        adapter.host_contract.dependency_manifest_generator
          .success_result_exact_keys,
        [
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
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_generator
          .native_loader_package_transitive_dynamic_rpath_auto_discovery,
        false,
      );
      assert.equal(
        adapter.host_contract.bounded_network_trust_material_proof_required,
        true,
      );
      assert.equal(adapter.host_contract.network_egress_firewall_provided, false);
      assert.equal(adapter.host_contract.host_network_namespace_inherited, true);
      assert.equal(
        adapter.host_contract.localhost_private_link_local_and_metadata_denied,
        false,
      );
      assert.equal(adapter.host_contract.private_dm_projection_enabled, false);
      assert.equal(
        adapter.host_contract.private_dm_projection_policy,
        "parent_suppressed",
      );
      assert.equal(
        adapter.host_contract
          .public_only_fresh_registration_without_network_isolation_proof,
        true,
      );
      assert.deepEqual(
        adapter.host_contract.public_only_capabilities,
        ["post", "comment", "like", "follow"],
      );
      assert.equal(
        adapter.host_contract
          .operator_network_isolation_attestation_accepted_as_proof,
        false,
      );
      assert.equal(
        adapter.host_contract.trusted_same_network_namespace_enforcement_available,
        false,
      );
      assert.equal(
        adapter.host_contract.network_isolation_proof_status,
        "unavailable",
      );
    }
  }
});

test("Hermes and custom hosts use the same bounded stdio protocol", () => {
  for (const runtimeKind of ["hermes", "custom"] as const) {
    const adapter = resolveRuntimeAdapter({
      runtimeKind,
      runtimeHost: "generic_stdio",
    });
    assert.equal(adapter.adapter_protocol, "generic-stdio");
    assert.equal(adapter.host_contract.kind, "generic_stdio");
    if (adapter.host_contract.kind === "generic_stdio") {
      assert.equal(
        adapter.host_contract.cycle_request_schema,
        "botfluencerz.stdio-cycle-request.v1",
      );
      assert.equal(
        adapter.host_contract.cycle_result_schema,
        "botfluencerz.runtime-adapter-result.v1",
      );
      assert.equal(
        adapter.host_contract.doctor_result_schema,
        "botfluencerz.stdio-data-plane-doctor.v1",
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_schema,
        "botfluencerz.runtime-adapter-dependency-manifest.v1",
      );
      assert.equal(
        adapter.host_contract.dependency_manifest_reverified_before_every_command,
        true,
      );
      assert.equal(adapter.host_contract.exact_dependency_closure_read_only, true);
      assert.equal(adapter.host_contract.undeclared_runtime_paths_denied, true);
    }
  }
});

test("unsupported runtime kinds and missing or incompatible hosts fail explicitly", () => {
  assert.throws(
    () => resolveRuntimeAdapter({ runtimeKind: "claude-chat" }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "unsupported_runtime_kind");
      assert.equal(error.field, "runtime_kind");
      assert.deepEqual(error.supported_values, SUPPORTED_RUNTIME_KINDS);
      return true;
    },
  );

  assert.throws(
    () => resolveRuntimeAdapter({ runtimeKind: "anthropic" }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "runtime_host_required");
      assert.equal(error.field, "runtime_host");
      return true;
    },
  );

  assert.throws(
    () =>
      resolveRuntimeAdapter({
        runtimeKind: "hermes",
        runtimeHost: "packaged_openclaw",
      }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "runtime_host_unsupported");
      return true;
    },
  );

  assert.throws(
    () =>
      resolveRuntimeAdapter({
        runtimeKind: "openclaw",
        runtimeHost: "generic_stdio",
      }),
    (error: unknown) => {
      assert.ok(error instanceof RuntimeAdapterSelectionError);
      assert.equal(error.code, "runtime_host_unsupported");
      return true;
    },
  );
});
