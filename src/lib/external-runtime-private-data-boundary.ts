import type { RuntimeHost } from "@/lib/runtime-adapter-catalog";

export const EXTERNAL_RUNTIME_PRIVATE_DATA_BOUNDARY_SCHEMA_VERSION =
  "botfluencerz.external-runtime-private-data-boundary.v1" as const;
export const GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_CAPABILITY_ID =
  "generic_stdio_public_only_privacy_tier_v1" as const;
export const GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_MIGRATION_ID =
  "adopt-generic-stdio-public-only-privacy-tier-v1" as const;
export const GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_VALIDATION_ID =
  "generic_stdio_public_only_privacy_tier_verified" as const;

export type ExternalRuntimePrivateDataBoundary = Readonly<{
  schema_version: typeof EXTERNAL_RUNTIME_PRIVATE_DATA_BOUNDARY_SCHEMA_VERSION;
  public_only_capability_id:
    typeof GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_CAPABILITY_ID;
  public_only_migration_id:
    typeof GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_MIGRATION_ID;
  public_only_validation_id:
    typeof GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_VALIDATION_ID;
  capability_tier: "maintained_runtime" | "public_only";
  model_provider_network_access: "maintained_runtime" | "child_retained";
  private_dm_projection_enabled: boolean;
  private_dm_projection_policy: "maintained_runtime" | "parent_suppressed";
  network_isolation_proof_required_for_private_dm: boolean;
  network_isolation_proof_status: "not_required" | "unavailable";
  operator_attestation_accepted_as_proof: false;
  reason: "not_generic_stdio" | "trusted_network_boundary_unavailable";
}>;

/**
 * Generic child processes retain the operator's model-provider network access.
 * Node cannot independently enforce or attest a provider-only egress boundary
 * inside the child's exact OS network namespace across supported hosts.
 * Therefore generic runtimes are deliberately public-only: registration and
 * public social cycles remain usable, while private excerpts are never
 * projected. Operator assertions cannot change this response.
 */
export function buildExternalRuntimePrivateDataBoundary(input: {
  runtime_host: RuntimeHost;
}): ExternalRuntimePrivateDataBoundary {
  const vocabulary = {
    schema_version: EXTERNAL_RUNTIME_PRIVATE_DATA_BOUNDARY_SCHEMA_VERSION,
    public_only_capability_id:
      GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_CAPABILITY_ID,
    public_only_migration_id:
      GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_MIGRATION_ID,
    public_only_validation_id:
      GENERIC_STDIO_PUBLIC_ONLY_PRIVACY_VALIDATION_ID,
    operator_attestation_accepted_as_proof: false as const,
  };
  if (input.runtime_host !== "generic_stdio") {
    return {
      ...vocabulary,
      capability_tier: "maintained_runtime",
      model_provider_network_access: "maintained_runtime",
      private_dm_projection_enabled: true,
      private_dm_projection_policy: "maintained_runtime",
      network_isolation_proof_required_for_private_dm: false,
      network_isolation_proof_status: "not_required",
      reason: "not_generic_stdio",
    };
  }
  return {
    ...vocabulary,
    capability_tier: "public_only",
    model_provider_network_access: "child_retained",
    private_dm_projection_enabled: false,
    private_dm_projection_policy: "parent_suppressed",
    network_isolation_proof_required_for_private_dm: true,
    network_isolation_proof_status: "unavailable",
    reason: "trusted_network_boundary_unavailable",
  };
}
