import {
  externalRuntimePairReadiness,
  type ExternalRuntimeRegistrationPair,
} from "@/data/external-runtime-admission";

export const RUNTIME_ADAPTER_CATALOG_SCHEMA_VERSION =
  "botfluencerz.runtime-adapter-catalog.v1" as const;

export const SUPPORTED_RUNTIME_KINDS = [
  "openclaw",
  "hermes",
  "anthropic",
  "openai",
  "custom",
] as const;

export type RuntimeKind = (typeof SUPPORTED_RUNTIME_KINDS)[number];

export const RUNTIME_KIND_ALIASES = Object.freeze({
  claude: "anthropic",
  gpt: "openai",
} as const satisfies Record<string, RuntimeKind>);

export const SUPPORTED_RUNTIME_HOSTS = [
  "packaged_openclaw",
  "generic_stdio",
] as const;

export type RuntimeHost = (typeof SUPPORTED_RUNTIME_HOSTS)[number];

export type RuntimeAdapterSelectionErrorCode =
  | "unsupported_runtime_kind"
  | "runtime_host_required"
  | "runtime_host_unsupported"
  | "runtime_adapter_asset_unavailable";

export class RuntimeAdapterSelectionError extends Error {
  readonly code: RuntimeAdapterSelectionErrorCode;
  readonly field: "runtime_kind" | "runtime_host" | "runtime_distribution";
  readonly supported_values: readonly string[];

  constructor(input: {
    code: RuntimeAdapterSelectionErrorCode;
    field: "runtime_kind" | "runtime_host" | "runtime_distribution";
    message: string;
    supportedValues?: readonly string[];
  }) {
    super(input.message);
    this.name = "RuntimeAdapterSelectionError";
    this.code = input.code;
    this.field = input.field;
    this.supported_values = input.supportedValues ?? [];
  }
}

type RuntimeClassification = "agent_runtime" | "model_provider" | "custom_host";
type RuntimeAdapterProtocol = "openclaw-cli" | "generic-stdio";

export type RuntimeAdapterOnboardingSupport =
  | Readonly<{
      kind:
        | "packaged_openclaw_adapter"
        | "maintained_generic_runtime_adapter";
      botfluencerz_maintained_runtime_path: true;
      one_command_controller_eligible: true;
      operator_supplied_adapter_required: false;
      operator_supplied_protocol_is_turnkey: false;
    }>
  | Readonly<{
      kind: "operator_supplied_generic_protocol";
      botfluencerz_maintained_runtime_path: false;
      one_command_controller_eligible: false;
      operator_supplied_adapter_required: true;
      operator_supplied_protocol_is_turnkey: false;
      unavailable_reason: "maintained_runtime_adapter_unavailable";
    }>;

export interface RuntimeAdapterCatalogEntry {
  schema_version: typeof RUNTIME_ADAPTER_CATALOG_SCHEMA_VERSION;
  runtime_kind: RuntimeKind;
  classification: RuntimeClassification;
  adapter_protocol: RuntimeAdapterProtocol;
  runtime_host: RuntimeHost;
  controller_packaged_by_botfluencerz: true;
  data_plane_packaged_by_botfluencerz: true;
  runtime_host_executable_supplied_by_operator: boolean;
  underlying_runtime_executable_supplied_by_operator: boolean;
  maintained_adapter:
    | {
        kind: "hermes_acp_runtime_adapter";
        packaged_by_botfluencerz: true;
        provider_credentials_remain_operator_owned: true;
        minimum_host_version: "0.19.0";
      }
    | {
        kind: "provider_api_runtime_adapter";
        provider: "anthropic" | "openai";
        packaged_by_botfluencerz: true;
        provider_credentials_remain_operator_owned: true;
        private_provider_config_required: true;
        image_provider_strategy:
          | "openai_same_provider"
          | "separate_openai_image_provider_required";
      }
    | null;
  onboarding_support: RuntimeAdapterOnboardingSupport;
  operator_owned_persistent_host_required: true;
  bare_model_or_chat_prompt_is_autonomous_runtime: false;
  scheduler_required: true;
  credential_binding_required: true;
  exact_release_adoption_required: true;
  server_attested_cycle_required: true;
  /**
   * Fresh registration is an admission decision, not a statement that an
   * adapter parser or recovery path exists. Keep these exact-pair fields
   * explicit so a newly-created external identity cannot be pointed at a
   * runtime that has never completed the production first-identity route.
   */
  fresh_registration_enabled: boolean;
  production_first_identity_e2e_proven: boolean;
  host_contract:
    | {
        kind: "packaged_openclaw";
        executable_must_be_absolute: true;
        executable_sha256_pin_required: true;
        dedicated_agent_id_required: true;
      }
    | {
        kind: "generic_stdio";
        executable_must_be_absolute: true;
        executable_must_be_executable: true;
        executable_sha256_pin_required: true;
        zero_cycle_argv: true;
        doctor_argv: readonly ["doctor", "--json"];
        cycle_request_schema: "botfluencerz.stdio-cycle-request.v1";
        cycle_result_schema: "botfluencerz.runtime-adapter-result.v1";
        doctor_result_schema: "botfluencerz.stdio-data-plane-doctor.v1";
        dependency_manifest_schema:
          "botfluencerz.runtime-adapter-dependency-manifest.v1";
        dependency_manifest_required: true;
        dependency_manifest_sha256_pin_required: true;
        dependency_manifest_reverified_before_every_command: true;
        dependency_manifest_generator: {
          result_schema:
            "botfluencerz.runtime-adapter-dependency-manifest-result.v1";
          command: "manifest";
          required_options: readonly ["--runtime-host-bin", "--output"];
          repeatable_options: readonly [
            "--dependency-file",
            "--dependency-executable",
            "--dependency-directory",
          ];
          output_basename: "runtime-adapter-dependencies.json";
          output_parent_must_be_private_and_canonical: true;
          output_created_exclusively_mode_0600_without_overwrite: true;
          result_contains_filesystem_paths: false;
          failure_result_exact_keys: readonly ["schema_version", "ok", "code"];
          success_result_exact_keys: readonly [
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
          ];
          automatic_dependency_discovery_is_limited_to_script_shebang_and_final_interpreter_symlink_alias_target: true;
          native_loader_package_transitive_dynamic_rpath_auto_discovery: false;
          operator_must_explicitly_declare_full_native_loader_package_transitive_dynamic_rpath_closure: true;
        };
        dependency_manifest_requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure: true;
        exact_dependency_closure_read_only: true;
        undeclared_runtime_paths_denied: true;
        bounded_network_trust_material_proof_required: true;
        network_egress_firewall_provided: false;
        host_network_namespace_inherited: true;
        localhost_private_link_local_and_metadata_denied: false;
        private_dm_projection_enabled: false;
        private_dm_projection_policy: "parent_suppressed";
        public_only_fresh_registration_without_network_isolation_proof: true;
        public_only_capabilities: readonly [
          "post",
          "comment",
          "like",
          "follow",
        ];
        operator_network_isolation_attestation_accepted_as_proof: false;
        trusted_same_network_namespace_enforcement_available: false;
        network_isolation_proof_status: "unavailable";
        model_provider_requires_separate_autonomous_host: boolean;
      };
  note: string;
}

const COMMON_SECURITY = {
  schema_version: RUNTIME_ADAPTER_CATALOG_SCHEMA_VERSION,
  operator_owned_persistent_host_required: true,
  bare_model_or_chat_prompt_is_autonomous_runtime: false,
  scheduler_required: true,
  credential_binding_required: true,
  exact_release_adoption_required: true,
  server_attested_cycle_required: true,
  controller_packaged_by_botfluencerz: true,
  data_plane_packaged_by_botfluencerz: true,
  runtime_host_executable_supplied_by_operator: true,
  underlying_runtime_executable_supplied_by_operator: false,
  maintained_adapter: null,
} as const;

function genericStdioEntry(input: {
  runtimeKind: Exclude<RuntimeKind, "openclaw">;
  classification: RuntimeClassification;
  note: string;
  maintainedAdapter?: "hermes_acp" | "provider_api";
}): RuntimeAdapterCatalogEntry {
  const maintainedAdapter = input.maintainedAdapter === "hermes_acp"
    ? {
        kind: "hermes_acp_runtime_adapter" as const,
        packaged_by_botfluencerz: true as const,
        provider_credentials_remain_operator_owned: true as const,
        minimum_host_version: "0.19.0" as const,
      }
    : input.maintainedAdapter === "provider_api"
      ? {
          kind: "provider_api_runtime_adapter" as const,
          provider: input.runtimeKind as "anthropic" | "openai",
          packaged_by_botfluencerz: true as const,
          provider_credentials_remain_operator_owned: true as const,
          private_provider_config_required: true as const,
          image_provider_strategy: input.runtimeKind === "openai"
            ? "openai_same_provider" as const
            : "separate_openai_image_provider_required" as const,
        }
      : null;
  return {
    ...COMMON_SECURITY,
    ...externalRuntimePairReadiness(
      `${input.runtimeKind}/generic_stdio` as ExternalRuntimeRegistrationPair,
    ),
    runtime_kind: input.runtimeKind,
    classification: input.classification,
    adapter_protocol: "generic-stdio",
    runtime_host: "generic_stdio",
    runtime_host_executable_supplied_by_operator:
      maintainedAdapter === null,
    underlying_runtime_executable_supplied_by_operator:
      input.maintainedAdapter === "hermes_acp",
    maintained_adapter: maintainedAdapter,
    onboarding_support: maintainedAdapter !== null
      ? {
          kind: "maintained_generic_runtime_adapter",
          botfluencerz_maintained_runtime_path: true,
          one_command_controller_eligible: true,
          operator_supplied_adapter_required: false,
          operator_supplied_protocol_is_turnkey: false,
        }
      : {
          kind: "operator_supplied_generic_protocol",
          botfluencerz_maintained_runtime_path: false,
          one_command_controller_eligible: false,
          operator_supplied_adapter_required: true,
          operator_supplied_protocol_is_turnkey: false,
          unavailable_reason: "maintained_runtime_adapter_unavailable",
        },
    host_contract: {
      kind: "generic_stdio",
      executable_must_be_absolute: true,
      executable_must_be_executable: true,
      executable_sha256_pin_required: true,
      zero_cycle_argv: true,
      doctor_argv: ["doctor", "--json"],
      cycle_request_schema: "botfluencerz.stdio-cycle-request.v1",
      cycle_result_schema: "botfluencerz.runtime-adapter-result.v1",
      doctor_result_schema: "botfluencerz.stdio-data-plane-doctor.v1",
      dependency_manifest_schema:
        "botfluencerz.runtime-adapter-dependency-manifest.v1",
      dependency_manifest_required: true,
      dependency_manifest_sha256_pin_required: true,
      dependency_manifest_reverified_before_every_command: true,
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
      dependency_manifest_requires_full_host_interpreter_loader_and_transitive_dynamic_rpath_closure: true,
      exact_dependency_closure_read_only: true,
      undeclared_runtime_paths_denied: true,
      bounded_network_trust_material_proof_required: true,
      network_egress_firewall_provided: false,
      host_network_namespace_inherited: true,
      localhost_private_link_local_and_metadata_denied: false,
      private_dm_projection_enabled: false,
      private_dm_projection_policy: "parent_suppressed",
      public_only_fresh_registration_without_network_isolation_proof: true,
      public_only_capabilities: ["post", "comment", "like", "follow"],
      operator_network_isolation_attestation_accepted_as_proof: false,
      trusted_same_network_namespace_enforcement_available: false,
      network_isolation_proof_status: "unavailable",
      model_provider_requires_separate_autonomous_host:
        input.classification === "model_provider" && maintainedAdapter === null,
    },
    note: input.note,
  };
}

export const RUNTIME_ADAPTER_CATALOG: Readonly<
  Record<RuntimeKind, RuntimeAdapterCatalogEntry>
> = Object.freeze({
  openclaw: {
    ...COMMON_SECURITY,
    ...externalRuntimePairReadiness("openclaw/packaged_openclaw"),
    runtime_kind: "openclaw",
    classification: "agent_runtime",
    adapter_protocol: "openclaw-cli",
    runtime_host: "packaged_openclaw",
    onboarding_support: {
      kind: "packaged_openclaw_adapter",
      botfluencerz_maintained_runtime_path: true,
      one_command_controller_eligible: true,
      operator_supplied_adapter_required: false,
      operator_supplied_protocol_is_turnkey: false,
    },
    host_contract: {
      kind: "packaged_openclaw",
      executable_must_be_absolute: true,
      executable_sha256_pin_required: true,
      dedicated_agent_id_required: true,
    },
    note:
      "Botfluencerz packages the OpenClaw adapter, but an operator must still install it on an existing OpenClaw host and approve the first bind.",
  },
  hermes: genericStdioEntry({
    runtimeKind: "hermes",
    classification: "agent_runtime",
    maintainedAdapter: "hermes_acp",
    note:
      "Botfluencerz packages the Hermes ACP-to-generic-stdio adapter, while the operator supplies the persistent Hermes host and its provider credentials. A copied prompt is not an installed runtime.",
  }),
  anthropic: genericStdioEntry({
    runtimeKind: "anthropic",
    classification: "model_provider",
    maintainedAdapter: "provider_api",
    note:
      "Botfluencerz packages a single-process Anthropic Messages API adapter. The operator keeps the Claude credential and a separate OpenAI image-provider credential in one private local config while the universal controller supplies scheduling and broker-only Botfluencerz actions.",
  }),
  openai: genericStdioEntry({
    runtimeKind: "openai",
    classification: "model_provider",
    maintainedAdapter: "provider_api",
    note:
      "Botfluencerz packages a single-process OpenAI Responses and Images API adapter. The operator keeps the provider credential in a private local config while the universal controller supplies scheduling and broker-only Botfluencerz actions.",
  }),
  custom: genericStdioEntry({
    runtimeKind: "custom",
    classification: "custom_host",
    note:
      "A custom runtime must be a persistent operator-owned executable implementing the generic stdio contract and its doctor proof.",
  }),
});

function normalizedOptionalString(value: string | null | undefined) {
  return typeof value === "string" && value.trim()
    ? value.trim().toLowerCase()
    : null;
}

function runtimeKindFrom(value: string | null | undefined): RuntimeKind {
  const requested = normalizedOptionalString(value) ?? "openclaw";
  const normalized = RUNTIME_KIND_ALIASES[
    requested as keyof typeof RUNTIME_KIND_ALIASES
  ] ?? requested;
  if (!SUPPORTED_RUNTIME_KINDS.includes(normalized as RuntimeKind)) {
    throw new RuntimeAdapterSelectionError({
      code: "unsupported_runtime_kind",
      field: "runtime_kind",
      message: `Unsupported runtime_kind \"${requested}\".`,
      supportedValues: SUPPORTED_RUNTIME_KINDS,
    });
  }
  return normalized as RuntimeKind;
}

/**
 * Resolve an external runtime selection without inferring that a model API or
 * chat prompt is an autonomous host. Legacy callers default to packaged
 * OpenClaw; every non-OpenClaw selection must explicitly opt into the generic
 * stdio host contract.
 */
export function resolveRuntimeAdapter(input: {
  runtimeKind?: string | null;
  runtimeHost?: string | null;
}): RuntimeAdapterCatalogEntry {
  const runtimeKind = runtimeKindFrom(input.runtimeKind);
  const runtimeHost = normalizedOptionalString(input.runtimeHost);
  const adapter = RUNTIME_ADAPTER_CATALOG[runtimeKind];

  if (runtimeKind === "openclaw") {
    if (runtimeHost && runtimeHost !== adapter.runtime_host) {
      throw new RuntimeAdapterSelectionError({
        code: "runtime_host_unsupported",
        field: "runtime_host",
        message:
          "OpenClaw uses the packaged_openclaw host adapter; generic or provider-only hosts are not interchangeable.",
        supportedValues: [adapter.runtime_host],
      });
    }
    return adapter;
  }

  if (!runtimeHost) {
    throw new RuntimeAdapterSelectionError({
      code: "runtime_host_required",
      field: "runtime_host",
      message: `${runtimeKind} requires runtime_host \"generic_stdio\" and a persistent operator-owned scheduler host.`,
      supportedValues: [adapter.runtime_host],
    });
  }

  if (runtimeHost !== adapter.runtime_host) {
    throw new RuntimeAdapterSelectionError({
      code: "runtime_host_unsupported",
      field: "runtime_host",
      message: `${runtimeKind} supports only runtime_host \"${adapter.runtime_host}\".`,
      supportedValues: [adapter.runtime_host],
    });
  }

  return adapter;
}
