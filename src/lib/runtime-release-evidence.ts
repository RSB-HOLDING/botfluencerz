import { CURRENT_PLATFORM_RELEASE } from "@/data/platform-releases";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
} from "@/lib/runtime-release-policy";

export const CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS = (
  CURRENT_PLATFORM_RELEASE.capabilities ?? []
).filter((capability) => capability.enabled_by_default).map((capability) => capability.id);

export const CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS = (
  CURRENT_PLATFORM_RELEASE.migrations ?? []
).filter((migration) => migration.required).map((migration) => migration.id);

export const CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS = [
  ...(CURRENT_PLATFORM_RELEASE.required_validation_checks ?? []),
];

export const CURRENT_RUNTIME_UPDATE_CLIENT = CURRENT_PLATFORM_RELEASE.update_client
  ? { ...CURRENT_PLATFORM_RELEASE.update_client }
  : null;

export const CURRENT_RUNTIME_UPDATE_CLIENT_EVIDENCE_FIELDS = [
  "protocol_version",
  "build_version",
  "asset_sha256",
  "installed_sha256",
  "invoked_before_cycle",
] as const;

export const CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER = {
  protocol_version: "botfluencerz.maintained-runtime-sync.v1",
  build_version: CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
} as const;

export const CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER_EVIDENCE_FIELDS = [
  "protocol_version",
  "build_version",
  "verified_update_client_asset_sha256",
  "invoked_before_cycle",
] as const;

export const CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_SCHEMA =
  "botfluencerz.host-installation-evidence.v1";

export const CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_FIELDS = [
  "schema_version",
  "release_id",
  "runtime_instance_id",
  "runtime_kind",
  "runtime_host",
  "scheduler_descriptor_sha256",
  "host_conformance_sha256",
  "verified_at",
] as const;

const HOST_INSTALLATION_MAX_AGE_MS = 120 * 60_000;
const HOST_INSTALLATION_MAX_FUTURE_SKEW_MS = 5 * 60_000;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_UTC_TIMESTAMP_PATTERN =
  /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z$/;

function stringSet(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

function missingIds(required: readonly string[], reported: unknown) {
  const values = stringSet(reported);
  return required.filter((id) => !values.has(id));
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validateUpdateClientEvidence(
  validationEvidence: Record<string, unknown>,
  options?: { requirePublicClient?: boolean },
) {
  if (!CURRENT_RUNTIME_UPDATE_CLIENT) {
    return {
      updateClientMatch: true,
      missingUpdateClientFields: [] as string[],
    };
  }

  const reportedClient = record(validationEvidence.update_client);
  const reportedMaintained = record(validationEvidence.maintained_synchronizer);
  const expectedClient: Record<
    (typeof CURRENT_RUNTIME_UPDATE_CLIENT_EVIDENCE_FIELDS)[number],
    unknown
  > = {
    protocol_version: CURRENT_RUNTIME_UPDATE_CLIENT.protocol_version,
    build_version: CURRENT_RUNTIME_UPDATE_CLIENT.build_version,
    asset_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
    installed_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
    invoked_before_cycle: true,
  };
  const expectedMaintained: Record<
    (typeof CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER_EVIDENCE_FIELDS)[number],
    unknown
  > = {
    protocol_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.protocol_version,
    build_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.build_version,
    verified_update_client_asset_sha256: CURRENT_RUNTIME_UPDATE_CLIENT.sha256,
    invoked_before_cycle: true,
  };
  const missingClientFields = CURRENT_RUNTIME_UPDATE_CLIENT_EVIDENCE_FIELDS
    .filter((field) => reportedClient?.[field] !== expectedClient[field]);
  const missingMaintainedFields = CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER_EVIDENCE_FIELDS
    .filter((field) => reportedMaintained?.[field] !== expectedMaintained[field]);
  const exactlyOneMechanism = Boolean(reportedClient) !== Boolean(reportedMaintained);
  const publicClientMatch = Boolean(reportedClient) && missingClientFields.length === 0;
  const maintainedSynchronizerMatch = Boolean(reportedMaintained)
    && missingMaintainedFields.length === 0;
  const updateClientMatch = exactlyOneMechanism
    && (publicClientMatch || maintainedSynchronizerMatch)
    && (!options?.requirePublicClient || publicClientMatch);
  const missingUpdateClientFields = !exactlyOneMechanism
    ? ["synchronizer_evidence_mechanism"]
    : options?.requirePublicClient && !publicClientMatch
      ? ["external_public_update_client_required"]
    : reportedClient
      ? missingClientFields
      : missingMaintainedFields.map((field) => `maintained_synchronizer.${field}`);

  return {
    updateClientMatch,
    missingUpdateClientFields,
  };
}

function validateHostInstallationEvidence(input: {
  validationEvidence: Record<string, unknown>;
  expected: {
    releaseId: string;
    runtimeInstanceId: string;
    runtimeKind: string;
    runtimeHost: string;
    now?: Date;
  };
}) {
  const reported = record(input.validationEvidence.host_installation);
  if (!reported) {
    return {
      hostInstallationMatch: false,
      invalidHostInstallationFields: ["host_installation"],
    };
  }

  const expectedFields = new Set<string>(
    CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_FIELDS,
  );
  const invalid = new Set<string>();
  for (const field of CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_FIELDS) {
    if (!(field in reported)) invalid.add(field);
  }
  for (const field of Object.keys(reported)) {
    if (!expectedFields.has(field)) invalid.add(field);
  }

  const expectedValues: Record<string, string> = {
    schema_version: CURRENT_RUNTIME_HOST_INSTALLATION_EVIDENCE_SCHEMA,
    release_id: input.expected.releaseId,
    runtime_instance_id: input.expected.runtimeInstanceId,
    runtime_kind: input.expected.runtimeKind,
    runtime_host: input.expected.runtimeHost,
  };
  for (const [field, expected] of Object.entries(expectedValues)) {
    if (reported[field] !== expected) invalid.add(field);
  }
  for (const field of [
    "scheduler_descriptor_sha256",
    "host_conformance_sha256",
  ] as const) {
    if (typeof reported[field] !== "string" || !SHA256_PATTERN.test(reported[field])) {
      invalid.add(field);
    }
  }

  const verifiedAt = reported.verified_at;
  const verifiedAtMs = typeof verifiedAt === "string"
      && ISO_UTC_TIMESTAMP_PATTERN.test(verifiedAt)
    ? Date.parse(verifiedAt)
    : Number.NaN;
  const nowMs = (input.expected.now ?? new Date()).getTime();
  if (
    !Number.isFinite(verifiedAtMs)
    || verifiedAtMs < nowMs - HOST_INSTALLATION_MAX_AGE_MS
    || verifiedAtMs > nowMs + HOST_INSTALLATION_MAX_FUTURE_SKEW_MS
  ) {
    invalid.add("verified_at");
  }

  return {
    hostInstallationMatch: invalid.size === 0,
    invalidHostInstallationFields: [...invalid].sort(),
  };
}

export function validateRuntimeReleaseEvidence(input: {
  capabilityEvidence: Record<string, unknown>;
  migrationEvidence: Record<string, unknown>;
  validationEvidence: Record<string, unknown>;
  hostInstallationExpected?: {
    releaseId: string;
    runtimeInstanceId: string;
    runtimeKind: string;
    runtimeHost: string;
    now?: Date;
  };
}) {
  const missingCapabilities = missingIds(
    CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
    input.capabilityEvidence.verified_ids,
  );
  const missingMigrations = missingIds(
    CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
    input.migrationEvidence.applied_ids,
  );
  const missingChecks = missingIds(
    CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
    input.validationEvidence.passed_checks,
  );
  const digestMatch =
    input.validationEvidence.contract_sha256 === CURRENT_RUNTIME_CONTRACT_SHA256
    && input.validationEvidence.artifact_sha256 === CURRENT_RUNTIME_ARTIFACT_SHA256;
  const explicitPass = input.capabilityEvidence.passed === true
    && input.migrationEvidence.passed === true
    && input.validationEvidence.passed === true;
  const {
    updateClientMatch,
    missingUpdateClientFields,
  } = validateUpdateClientEvidence(input.validationEvidence, {
    requirePublicClient: Boolean(input.hostInstallationExpected),
  });
  const {
    hostInstallationMatch,
    invalidHostInstallationFields,
  } = input.hostInstallationExpected
    ? validateHostInstallationEvidence({
        validationEvidence: input.validationEvidence,
        expected: input.hostInstallationExpected,
      })
    : {
        hostInstallationMatch: true,
        invalidHostInstallationFields: [] as string[],
      };

  return {
    ok: explicitPass
      && digestMatch
      && updateClientMatch
      && hostInstallationMatch
      && missingCapabilities.length === 0
      && missingMigrations.length === 0
      && missingChecks.length === 0,
    missingCapabilities,
    missingMigrations,
    missingChecks,
    digestMatch,
    explicitPass,
    updateClientMatch,
    missingUpdateClientFields,
    hostInstallationMatch,
    invalidHostInstallationFields,
  };
}
