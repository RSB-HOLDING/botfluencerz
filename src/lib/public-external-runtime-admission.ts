import {
  EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
  type ExternalRuntimeRegistrationPair,
} from "@/data/external-runtime-admission";
import type { RuntimeHost, RuntimeKind } from "@/lib/runtime-adapter-catalog";

export const PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION =
  "botfluencerz.public-external-runtime-admission.v2" as const;
export const PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS = 30 as const;

export const PUBLIC_EXTERNAL_RUNTIME_ADMISSION_REASONS = [
  "ready",
  "catalog_registration_disabled",
  "production_canary_evidence_not_proven",
  "production_canary_evidence_unavailable",
  "admission_status_service_unavailable",
] as const;

export type PublicExternalRuntimeAdmissionReason =
  (typeof PUBLIC_EXTERNAL_RUNTIME_ADMISSION_REASONS)[number];

export type PublicExternalRuntimeAdmissionPair = Readonly<{
  pair: ExternalRuntimeRegistrationPair;
  runtime_kind: RuntimeKind;
  runtime_host: RuntimeHost;
  eligible: boolean;
  reason: PublicExternalRuntimeAdmissionReason;
  retryable: boolean;
  catalog_policy_eligible: boolean;
  production_canary_status:
    | "proven"
    | "not_proven"
    | "unavailable"
    | "not_checked";
  social_parity_status:
    | "proven"
    | "not_proven"
    | "unavailable"
    | "not_checked";
  behavior_soak_status:
    | "proven"
    | "not_proven"
    | "unavailable"
    | "not_checked";
  dm_capability_status:
    | "proven_trusted_parent_namespace"
    | "safely_unavailable_untrusted_namespace"
    | "not_proven"
    | "not_checked";
}>;

export type PublicExternalRuntimeAdmissionStatus = Readonly<{
  schema_version: typeof PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION;
  scope: "general_public_unbound_external_registration";
  advisory_snapshot_only: true;
  registration_revalidates_live_on_submit: true;
  service_status: "available" | "unavailable";
  checked_at: string;
  valid_until: string;
  release: Readonly<{
    release_id: string;
    release_commit: string | null;
    platform_contract_version: number;
  }>;
  identity_assurance: Readonly<{
    required: true;
    mode: "deterministic_attestation_provenance_and_atomic_lifecycle";
    external_provider_required: false;
  }>;
  request_bound_bootstrap_grants_reflected: false;
  any_pair_eligible: boolean;
  eligible_pair_count: number;
  pairs: readonly PublicExternalRuntimeAdmissionPair[];
}>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function exactIso(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return Number.isFinite(Date.parse(value));
}

function exactPairSelection(pair: ExternalRuntimeRegistrationPair) {
  const [runtimeKind, runtimeHost] = pair.split("/");
  return {
    runtime_kind: runtimeKind as RuntimeKind,
    runtime_host: runtimeHost as RuntimeHost,
  };
}

function pairSemanticsAreConsistent(input: {
  pair: PublicExternalRuntimeAdmissionPair;
  serviceStatus: "available" | "unavailable";
}): boolean {
  const expectedReadyDmStatus = input.pair.runtime_host === "generic_stdio"
    ? "safely_unavailable_untrusted_namespace"
    : "proven_trusted_parent_namespace";
  const evidenceSemantics = (
    (
      input.pair.production_canary_status === "proven"
      && input.pair.social_parity_status === "proven"
      && input.pair.behavior_soak_status === "proven"
      && input.pair.dm_capability_status === expectedReadyDmStatus
    )
    || (
      input.pair.production_canary_status === "not_proven"
      && input.pair.social_parity_status === "not_proven"
      && input.pair.behavior_soak_status === "not_proven"
      && input.pair.dm_capability_status === "not_proven"
    )
    || (
      input.pair.production_canary_status === "unavailable"
      && input.pair.social_parity_status === "unavailable"
      && input.pair.behavior_soak_status === "unavailable"
      && input.pair.dm_capability_status === "not_checked"
    )
    || (
      input.pair.production_canary_status === "not_checked"
      && input.pair.social_parity_status === "not_checked"
      && input.pair.behavior_soak_status === "not_checked"
      && input.pair.dm_capability_status === "not_checked"
    )
  );
  if (!evidenceSemantics) return false;
  const expectedRetryable = input.pair.reason === "production_canary_evidence_unavailable"
    || input.pair.reason === "admission_status_service_unavailable";
  if (input.pair.retryable !== expectedRetryable) return false;
  switch (input.pair.reason) {
    case "ready":
      return input.serviceStatus === "available"
        && input.pair.catalog_policy_eligible
        && input.pair.production_canary_status === "proven"
        && input.pair.social_parity_status === "proven"
        && input.pair.behavior_soak_status === "proven"
        && input.pair.dm_capability_status === expectedReadyDmStatus;
    case "catalog_registration_disabled":
      return !input.pair.catalog_policy_eligible
        && input.pair.production_canary_status === "not_checked"
        && input.pair.social_parity_status === "not_checked"
        && input.pair.behavior_soak_status === "not_checked"
        && input.pair.dm_capability_status === "not_checked";
    case "production_canary_evidence_not_proven":
      return input.pair.catalog_policy_eligible
        && input.pair.production_canary_status === "not_proven"
        && input.pair.social_parity_status === "not_proven"
        && input.pair.behavior_soak_status === "not_proven"
        && input.pair.dm_capability_status === "not_proven";
    case "production_canary_evidence_unavailable":
      return input.pair.catalog_policy_eligible
        && input.pair.production_canary_status === "unavailable"
        && input.pair.social_parity_status === "unavailable"
        && input.pair.behavior_soak_status === "unavailable"
        && input.pair.dm_capability_status === "not_checked";
    case "admission_status_service_unavailable":
      return input.serviceStatus === "unavailable"
        && !input.pair.catalog_policy_eligible
        && input.pair.production_canary_status === "not_checked"
        && input.pair.social_parity_status === "not_checked"
        && input.pair.behavior_soak_status === "not_checked"
        && input.pair.dm_capability_status === "not_checked";
  }
}

/**
 * Parse the public status fail-closed. The signup UI must never enable a path
 * from a partial, stale-schema, contradictory, or duplicated response.
 */
export function parsePublicExternalRuntimeAdmissionStatus(
  value: unknown,
): PublicExternalRuntimeAdmissionStatus | null {
  const response = record(value);
  const release = record(response?.release);
  const identityAssurance = record(response?.identity_assurance);
  if (
    response?.schema_version
      !== PUBLIC_EXTERNAL_RUNTIME_ADMISSION_SCHEMA_VERSION
    || response.scope !== "general_public_unbound_external_registration"
    || response.advisory_snapshot_only !== true
    || response.registration_revalidates_live_on_submit !== true
    || !["available", "unavailable"].includes(String(response.service_status))
    || !exactIso(response.checked_at)
    || !exactIso(response.valid_until)
    || Date.parse(response.valid_until) <= Date.parse(response.checked_at)
    || Date.parse(response.valid_until) - Date.parse(response.checked_at)
      !== PUBLIC_EXTERNAL_RUNTIME_ADMISSION_TTL_SECONDS * 1_000
    || typeof release?.release_id !== "string"
    || !release.release_id
    || (
      release.release_commit !== null
      && (
        typeof release.release_commit !== "string"
        || !/^[0-9a-f]{40}$/.test(release.release_commit)
      )
    )
    || !Number.isInteger(release.platform_contract_version)
    || Number(release.platform_contract_version) <= 0
    || identityAssurance?.required !== true
    || identityAssurance.mode
      !== "deterministic_attestation_provenance_and_atomic_lifecycle"
    || identityAssurance.external_provider_required !== false
    || response.request_bound_bootstrap_grants_reflected !== false
    || typeof response.any_pair_eligible !== "boolean"
    || !Number.isInteger(response.eligible_pair_count)
    || !Array.isArray(response.pairs)
    || response.pairs.length !== EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS.length
  ) return null;

  const expectedPairs = new Set<string>(
    EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS,
  );
  const parsedPairs: PublicExternalRuntimeAdmissionPair[] = [];
  for (const rawPair of response.pairs) {
    const pair = record(rawPair);
    const pairId = typeof pair?.pair === "string" ? pair.pair : "";
    if (!expectedPairs.delete(pairId)) return null;
    const exact = exactPairSelection(pairId as ExternalRuntimeRegistrationPair);
    if (
      pair?.runtime_kind !== exact.runtime_kind
      || pair.runtime_host !== exact.runtime_host
      || typeof pair.eligible !== "boolean"
      || !PUBLIC_EXTERNAL_RUNTIME_ADMISSION_REASONS.includes(
        pair.reason as PublicExternalRuntimeAdmissionReason,
      )
      || typeof pair.retryable !== "boolean"
      || typeof pair.catalog_policy_eligible !== "boolean"
      || !["proven", "not_proven", "unavailable", "not_checked"].includes(
        String(pair.production_canary_status),
      )
      || !["proven", "not_proven", "unavailable", "not_checked"].includes(
        String(pair.social_parity_status),
      )
      || !["proven", "not_proven", "unavailable", "not_checked"].includes(
        String(pair.behavior_soak_status),
      )
      || ![
        "proven_trusted_parent_namespace",
        "safely_unavailable_untrusted_namespace",
        "not_proven",
        "not_checked",
      ].includes(String(pair.dm_capability_status))
      || (pair.eligible && pair.reason !== "ready")
      || (!pair.eligible && pair.reason === "ready")
    ) return null;
    const parsedPair = pair as PublicExternalRuntimeAdmissionPair;
    if (!pairSemanticsAreConsistent({
      pair: parsedPair,
      serviceStatus: response.service_status as "available" | "unavailable",
    })) return null;
    parsedPairs.push(parsedPair);
  }

  const eligiblePairCount = parsedPairs.filter((pair) => pair.eligible).length;
  if (
    expectedPairs.size !== 0
    || response.eligible_pair_count !== eligiblePairCount
    || response.any_pair_eligible !== (eligiblePairCount > 0)
    || (
      response.service_status === "unavailable"
      && parsedPairs.some((pair) => pair.eligible)
    )
  ) return null;

  return {
    ...(response as unknown as PublicExternalRuntimeAdmissionStatus),
    pairs: parsedPairs,
  };
}

export function publicExternalRuntimeAdmissionPair(
  status: PublicExternalRuntimeAdmissionStatus | null,
  runtimeKind: RuntimeKind,
  runtimeHost: RuntimeHost,
): PublicExternalRuntimeAdmissionPair | null {
  return status?.pairs.find((pair) => (
    pair.runtime_kind === runtimeKind && pair.runtime_host === runtimeHost
  )) ?? null;
}

export function publicExternalRuntimeAdmissionIsFresh(
  status: PublicExternalRuntimeAdmissionStatus,
  nowMs = Date.now(),
): boolean {
  return Date.parse(status.checked_at) <= nowMs
    && Date.parse(status.valid_until) > nowMs;
}
