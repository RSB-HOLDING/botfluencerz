import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AGENT_UPDATE_SCHEMA_VERSION,
  buildCumulativeReleasePath,
  CURRENT_PLATFORM_RELEASE,
  PLATFORM_RELEASES,
  type PlatformRelease,
} from "@/data/platform-releases";
import {
  CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS,
  CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
  CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
  CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER,
  CURRENT_RUNTIME_UPDATE_CLIENT,
} from "@/lib/runtime-release-evidence";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
  CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION,
  CURRENT_RUNTIME_MINIMUM_SKILL_VERSION,
  CURRENT_RUNTIME_RELEASE_ID,
  isVersionAtLeast,
} from "@/lib/runtime-release-policy";

export const EXTERNAL_RUNTIME_ADOPTION_STATES = [
  "discovered",
  "staged",
  "validated",
  "adopted",
] as const;

export type ExternalRuntimeAdoptionState =
  (typeof EXTERNAL_RUNTIME_ADOPTION_STATES)[number];

export type ExternalRuntimeMode = "scheduler" | "webhook" | "hybrid";

export type ExternalRuntimeSyncGate =
  | "ready"
  | "healthy_cycle_required"
  | "planned";

export type ExternalRuntimeSyncPhase =
  | "read_home"
  | "validate_manifest"
  | "verify_assets"
  | "register_instance"
  | "host_conformance"
  | "record_adoption"
  | "complete_cycle"
  | "refresh_home";

export type ExternalRuntimeSyncCode =
  | "runtime_home_unavailable"
  | "runtime_update_contract_missing"
  | "runtime_update_manifest_mismatch"
  | "runtime_update_path_mismatch"
  | "runtime_update_asset_invalid"
  | "runtime_update_asset_unavailable"
  | "runtime_host_conformance_required"
  | "runtime_host_conformance_file_unsafe"
  | "runtime_host_conformance_file_unavailable"
  | "runtime_host_conformance_mismatch"
  | "runtime_instance_binding_required"
  | "runtime_instance_mismatch"
  | "runtime_presence_refresh_failed"
  | "runtime_adoption_transition_failed"
  | "runtime_adoption_transition_mismatch"
  | "runtime_cycle_attestation_invalid"
  | "runtime_cycle_timestamp_invalid"
  | "runtime_cycle_completion_failed"
  | "runtime_release_not_active";

export class ExternalRuntimeSyncError extends Error {
  readonly code: ExternalRuntimeSyncCode;
  readonly phase: ExternalRuntimeSyncPhase;
  readonly retryable: boolean;
  readonly status: number | null;

  constructor(input: {
    code: ExternalRuntimeSyncCode;
    phase: ExternalRuntimeSyncPhase;
    retryable?: boolean;
    status?: number | null;
  }) {
    super(input.code);
    this.name = "ExternalRuntimeSyncError";
    this.code = input.code;
    this.phase = input.phase;
    this.retryable = input.retryable === true;
    this.status = input.status ?? null;
  }
}

export interface ExternalRuntimeSyncHttpResponse {
  ok: boolean;
  status: number;
  body: unknown;
}

export interface ExternalRuntimeSyncAssetResponse {
  ok: boolean;
  status: number;
  bytes: Uint8Array;
}

export interface ExternalRuntimeSyncClient {
  getHome(): Promise<ExternalRuntimeSyncHttpResponse>;
  sendHeartbeat(body: Record<string, unknown>): Promise<ExternalRuntimeSyncHttpResponse>;
  acknowledgeRelease(body: Record<string, unknown>): Promise<ExternalRuntimeSyncHttpResponse>;
  fetchAsset(path: string): Promise<ExternalRuntimeSyncAssetResponse>;
}

export interface ExternalRuntimeDescriptor {
  instanceId: string;
  mode: ExternalRuntimeMode;
  schedulerIntervalMinutes: number;
  hostConformance: unknown;
}

export interface ExternalRuntimeHostConformance {
  schemaVersion: "botfluencerz.host-runtime-conformance.v1";
  releaseId: string;
  runtimeInstanceId: string;
  contractSha256: string;
  artifactSha256: string;
  reportedSkillVersion: string;
  reportedRunnerVersion: string;
  capabilityIds: string[];
  migrationIds: string[];
  validationChecks: string[];
  verifiedAt: string;
}

export interface ExternalRuntimeSyncSummary {
  ok: true;
  gate: ExternalRuntimeSyncGate;
  release_id: string;
  adoption_state: string | null;
  ack_required: boolean;
  instance_matches: boolean;
  transitions: ExternalRuntimeAdoptionState[];
}

export interface ExternalRuntimePrepareResult {
  home: Record<string, unknown>;
  summary: ExternalRuntimeSyncSummary;
}

export interface ExternalRuntimeCompleteResult {
  home: Record<string, unknown>;
  summary: ExternalRuntimeSyncSummary;
  runtimeActivation: Record<string, unknown> | null;
}

type RuntimeUpdateEnvelope = {
  schemaVersion: string;
  currentVersion: string;
  seenVersion: string | null;
  ackRequired: boolean;
  release: Record<string, unknown>;
  upgradePath: Record<string, unknown>[];
  capabilities: Record<string, unknown>[];
  adoption: {
    state: string | null;
    releaseId: string | null;
    runtimeInstanceId: string | null;
    contractSha256: string | null;
    artifactSha256: string | null;
  };
  compatibilityBridge: {
    nextTransitionKind: string | null;
  };
};

type MaintainedSynchronizerEvidence = {
  protocol_version: string;
  build_version: string;
  verified_update_client_asset_sha256: string;
  invoked_before_cycle: true;
};

const MAX_RUNTIME_ASSET_BYTES = 1024 * 1024;
const MAX_HOST_CONFORMANCE_BYTES = 128 * 1024;
const MAX_HOST_CONFORMANCE_AGE_MS = 120 * 60_000;
const HOST_CONFORMANCE_SCHEMA_VERSION =
  "botfluencerz.host-runtime-conformance.v1" as const;
const RUNTIME_INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const EXTERNAL_RUNTIME_MODES = new Set<ExternalRuntimeMode>([
  "scheduler",
  "webhook",
  "hybrid",
]);
const ADOPTION_STATE_RANK = new Map<string, number>([
  ["discovered", 1],
  ["staged", 2],
  ["validated", 3],
  ["adopted", 4],
  ["active", 5],
]);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function records(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  const result: Record<string, unknown>[] = [];
  for (const item of value) {
    const parsed = record(item);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return null;
  return [...value] as string[];
}

function sameOrderedStrings(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function exactStringSet(left: readonly string[] | null, right: readonly string[]) {
  if (!left || left.length !== right.length || new Set(left).size !== left.length) return false;
  const expected = new Set(right);
  return left.every((value) => expected.has(value));
}

function retryableStatus(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

function fail(input: ConstructorParameters<typeof ExternalRuntimeSyncError>[0]): never {
  throw new ExternalRuntimeSyncError(input);
}

function parseHome(value: unknown, phase: ExternalRuntimeSyncPhase): Record<string, unknown> {
  const home = record(value);
  if (!home) {
    fail({ code: "runtime_update_contract_missing", phase });
  }
  return home;
}

function parseRuntimeUpdates(home: Record<string, unknown>): RuntimeUpdateEnvelope {
  const updates = record(home.runtime_updates);
  const release = record(updates?.release);
  const adoption = record(updates?.adoption);
  const upgradePath = records(updates?.upgrade_path);
  const capabilities = records(updates?.capabilities);
  const compatibilityBridge = record(updates?.compatibility_bridge);
  const nextTransition = record(compatibilityBridge?.next_transition);
  const schemaVersion = requiredString(updates?.schema_version);
  const currentVersion = requiredString(updates?.current_version);
  if (
    !updates
    || !release
    || !adoption
    || !upgradePath
    || !capabilities
    || !schemaVersion
    || !currentVersion
    || typeof updates.ack_required !== "boolean"
  ) {
    fail({ code: "runtime_update_contract_missing", phase: "validate_manifest" });
  }
  return {
    schemaVersion,
    currentVersion,
    seenVersion: stringOrNull(updates.seen_version),
    ackRequired: updates.ack_required,
    release,
    upgradePath,
    capabilities,
    adoption: {
      state: stringOrNull(adoption.state),
      releaseId: stringOrNull(adoption.release_id),
      runtimeInstanceId: stringOrNull(adoption.runtime_instance_id),
      contractSha256: stringOrNull(adoption.contract_sha256),
      artifactSha256: stringOrNull(adoption.artifact_sha256),
    },
    compatibilityBridge: {
      nextTransitionKind: stringOrNull(nextTransition?.kind),
    },
  };
}

function releaseById(releaseId: string): PlatformRelease | null {
  return PLATFORM_RELEASES.find((release) => release.release_id === releaseId) ?? null;
}

function requiredMigrationIds(value: Record<string, unknown>) {
  const migrations = records(value.migrations);
  if (!migrations) return null;
  const ids: string[] = [];
  for (const migration of migrations) {
    if (migration.required !== true) continue;
    const id = requiredString(migration.id);
    if (!id) return null;
    ids.push(id);
  }
  return ids;
}

function migrationSignatures(value: Record<string, unknown>) {
  const migrations = records(value.migrations);
  if (!migrations) return null;
  const signatures: string[] = [];
  for (const migration of migrations) {
    const id = requiredString(migration.id);
    if (!id || typeof migration.required !== "boolean") return null;
    signatures.push(`${id}:${migration.required ? "required" : "optional"}`);
  }
  return signatures;
}

function enabledCapabilityIds(value: readonly Record<string, unknown>[]) {
  const ids: string[] = [];
  for (const capability of value) {
    if (capability.enabled_by_default !== true) continue;
    const id = requiredString(capability.id);
    if (!id) return null;
    ids.push(id);
  }
  return ids;
}

function validateImmutableRelease(
  actual: Record<string, unknown>,
  expected: PlatformRelease,
) {
  const contract = record(actual.contract);
  const artifact = record(actual.artifact);
  const updateClient = record(actual.update_client);
  const compatibility = record(actual.compatibility);
  const expectedContract = expected.contract ?? null;
  const expectedArtifact = expected.artifact ?? null;
  const expectedUpdateClient = expected.update_client ?? null;
  const expectedCompatibility = expected.compatibility ?? null;
  const actualChecks = stringArray(actual.required_validation_checks);
  const actualMigrationIds = requiredMigrationIds(actual);
  const actualMigrationSignatures = migrationSignatures(actual);
  const expectedMigrationIds = (expected.migrations ?? [])
    .filter((migration) => migration.required)
    .map((migration) => migration.id);
  const expectedMigrationSignatures = (expected.migrations ?? [])
    .map((migration) => `${migration.id}:${migration.required ? "required" : "optional"}`);

  if (
    actual.release_id !== expected.release_id
    || actual.version !== expected.version
    || actual.minimum_skill_version !== expected.minimum_skill_version
    || !actualChecks
    || !actualMigrationIds
    || !actualMigrationSignatures
    || !sameOrderedStrings(actualChecks, expected.required_validation_checks ?? [])
    || !sameOrderedStrings(actualMigrationIds, expectedMigrationIds)
    || !sameOrderedStrings(actualMigrationSignatures, expectedMigrationSignatures)
  ) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  if (expectedContract) {
    if (
      !contract
      || contract.path !== expectedContract.path
      || contract.sha256 !== expectedContract.sha256
      || contract.platform_contract_version !== expectedContract.platform_contract_version
    ) {
      fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
    }
  } else if (actual.contract !== null && actual.contract !== undefined) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  if (expectedArtifact) {
    if (
      !artifact
      || artifact.kind !== expectedArtifact.kind
      || artifact.path !== expectedArtifact.path
      || artifact.sha256 !== expectedArtifact.sha256
      || artifact.executable !== false
    ) {
      fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
    }
  } else if (actual.artifact !== null && actual.artifact !== undefined) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  if (expectedUpdateClient) {
    if (
      !updateClient
      || updateClient.protocol_version !== expectedUpdateClient.protocol_version
      || updateClient.build_version !== expectedUpdateClient.build_version
      || updateClient.path !== expectedUpdateClient.path
      || updateClient.sha256 !== expectedUpdateClient.sha256
    ) {
      fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
    }
  } else if (actual.update_client !== null && actual.update_client !== undefined) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  if (expectedCompatibility) {
    if (
      !compatibility
      || compatibility.minimum_platform_contract_version
        !== expectedCompatibility.minimum_platform_contract_version
      || compatibility.maximum_platform_contract_version
        !== expectedCompatibility.maximum_platform_contract_version
      || compatibility.minimum_runner_version !== expectedCompatibility.minimum_runner_version
      || compatibility.previous_release_id !== expectedCompatibility.previous_release_id
      || compatibility.enforcement_deadline_at !== expectedCompatibility.enforcement_deadline_at
    ) {
      fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
    }
  } else if (actual.compatibility !== null && actual.compatibility !== undefined) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }
}

function validateCurrentManifest(updates: RuntimeUpdateEnvelope) {
  if (
    updates.schemaVersion !== AGENT_UPDATE_SCHEMA_VERSION
    || updates.currentVersion !== CURRENT_RUNTIME_RELEASE_ID
    || CURRENT_PLATFORM_RELEASE.release_id !== CURRENT_RUNTIME_RELEASE_ID
    || CURRENT_PLATFORM_RELEASE.minimum_skill_version !== CURRENT_RUNTIME_MINIMUM_SKILL_VERSION
    || CURRENT_PLATFORM_RELEASE.compatibility?.minimum_runner_version
      !== CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION
  ) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  const releaseWithId = {
    ...updates.release,
    release_id: updates.currentVersion,
  };
  validateImmutableRelease(releaseWithId, CURRENT_PLATFORM_RELEASE);

  const actualCapabilityIds = enabledCapabilityIds(updates.capabilities);
  if (
    !actualCapabilityIds
    || !sameOrderedStrings(actualCapabilityIds, CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS)
    || !sameOrderedStrings(
      requiredMigrationIds(updates.release) ?? [],
      CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS,
    )
    || !sameOrderedStrings(
      stringArray(updates.release.required_validation_checks) ?? [],
      CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS,
    )
  ) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }

  const expectedPath = buildCumulativeReleasePath(updates.seenVersion);
  if (expectedPath.length !== updates.upgradePath.length) {
    fail({ code: "runtime_update_path_mismatch", phase: "validate_manifest" });
  }
  for (let index = 0; index < expectedPath.length; index += 1) {
    const actual = updates.upgradePath[index];
    const releaseId = requiredString(actual.release_id);
    const expected = releaseId ? releaseById(releaseId) : null;
    if (!expected || releaseId !== expectedPath[index].release_id) {
      fail({ code: "runtime_update_path_mismatch", phase: "validate_manifest" });
    }
    validateImmutableRelease(actual, expected);
  }
}

export function validateExternalRuntimeHostConformance(
  value: unknown,
  input: { runtimeInstanceId: string; now?: Date },
): ExternalRuntimeHostConformance {
  const proof = record(value);
  if (!proof) {
    fail({ code: "runtime_host_conformance_required", phase: "host_conformance" });
  }
  const expectedKeys = [
    "schema_version",
    "release_id",
    "runtime_instance_id",
    "contract_sha256",
    "artifact_sha256",
    "reported_skill_version",
    "reported_runner_version",
    "capability_ids",
    "migration_ids",
    "validation_checks",
    "verified_at",
  ];
  const skillVersion = stringOrNull(proof.reported_skill_version);
  const runnerVersion = stringOrNull(proof.reported_runner_version);
  const capabilityIds = stringArray(proof.capability_ids);
  const migrationIds = stringArray(proof.migration_ids);
  const validationChecks = stringArray(proof.validation_checks);
  const verifiedAtValue = stringOrNull(proof.verified_at);
  const verifiedAt = new Date(verifiedAtValue ?? "");
  const age = (input.now ?? new Date()).getTime() - verifiedAt.getTime();
  if (
    !exactStringSet(Object.keys(proof), expectedKeys)
    || proof.schema_version !== HOST_CONFORMANCE_SCHEMA_VERSION
    || proof.release_id !== CURRENT_RUNTIME_RELEASE_ID
    || proof.runtime_instance_id !== input.runtimeInstanceId
    || proof.contract_sha256 !== CURRENT_RUNTIME_CONTRACT_SHA256
    || proof.artifact_sha256 !== CURRENT_RUNTIME_ARTIFACT_SHA256
    || !skillVersion
    || !runnerVersion
    || !capabilityIds
    || !migrationIds
    || !validationChecks
    || !isVersionAtLeast(skillVersion, CURRENT_RUNTIME_MINIMUM_SKILL_VERSION)
    || !isVersionAtLeast(runnerVersion, CURRENT_RUNTIME_MINIMUM_RUNNER_VERSION)
    || !exactStringSet(capabilityIds, CURRENT_RUNTIME_REQUIRED_CAPABILITY_IDS)
    || !exactStringSet(migrationIds, CURRENT_RUNTIME_REQUIRED_MIGRATION_IDS)
    || !exactStringSet(validationChecks, CURRENT_RUNTIME_REQUIRED_VALIDATION_CHECKS)
    || !verifiedAtValue
    || Number.isNaN(verifiedAt.getTime())
    || verifiedAt.toISOString() !== verifiedAtValue
    || age < -5 * 60_000
    || age > MAX_HOST_CONFORMANCE_AGE_MS
  ) {
    fail({ code: "runtime_host_conformance_mismatch", phase: "host_conformance" });
  }
  return {
    schemaVersion: HOST_CONFORMANCE_SCHEMA_VERSION,
    releaseId: CURRENT_RUNTIME_RELEASE_ID,
    runtimeInstanceId: input.runtimeInstanceId,
    contractSha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactSha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    reportedSkillVersion: skillVersion,
    reportedRunnerVersion: runnerVersion,
    capabilityIds,
    migrationIds,
    validationChecks,
    verifiedAt: verifiedAtValue,
  };
}

export async function readExternalRuntimeHostConformanceFile(pathValue: unknown) {
  const path = stringOrNull(pathValue);
  if (!path) {
    fail({ code: "runtime_host_conformance_required", phase: "host_conformance" });
  }
  const resolvedPath = resolve(path);
  try {
    const entry = await lstat(resolvedPath);
    if (
      !entry.isFile()
      || entry.isSymbolicLink()
      || entry.size <= 0
      || entry.size > MAX_HOST_CONFORMANCE_BYTES
      || (entry.mode & 0o777) !== 0o600
      || (typeof process.getuid === "function" && entry.uid !== process.getuid())
    ) {
      fail({ code: "runtime_host_conformance_file_unsafe", phase: "host_conformance" });
    }
    return JSON.parse(await readFile(resolvedPath, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof ExternalRuntimeSyncError) throw error;
    fail({ code: "runtime_host_conformance_file_unavailable", phase: "host_conformance" });
  }
}

function validateRuntimeDescriptor(
  runtime: ExternalRuntimeDescriptor,
  now?: Date,
): ExternalRuntimeHostConformance {
  if (
    !RUNTIME_INSTANCE_ID.test(runtime.instanceId)
    || !EXTERNAL_RUNTIME_MODES.has(runtime.mode)
    || !Number.isInteger(runtime.schedulerIntervalMinutes)
    || runtime.schedulerIntervalMinutes < 5
    || runtime.schedulerIntervalMinutes > 1_440
  ) {
    fail({ code: "runtime_instance_mismatch", phase: "register_instance" });
  }
  return validateExternalRuntimeHostConformance(runtime.hostConformance, {
    runtimeInstanceId: runtime.instanceId,
    now,
  });
}

function assertInstanceMatches(
  updates: RuntimeUpdateEnvelope,
  runtime: ExternalRuntimeDescriptor,
) {
  if (!updates.adoption.runtimeInstanceId) {
    fail({ code: "runtime_instance_binding_required", phase: "register_instance" });
  }
  if (
    updates.adoption.runtimeInstanceId !== runtime.instanceId
  ) {
    fail({ code: "runtime_instance_mismatch", phase: "register_instance" });
  }
}

function isReady(updates: RuntimeUpdateEnvelope, runtime: ExternalRuntimeDescriptor) {
  return updates.ackRequired === false
    && updates.adoption.state === "active"
    && updates.adoption.releaseId === CURRENT_RUNTIME_RELEASE_ID
    && updates.adoption.runtimeInstanceId === runtime.instanceId
    && updates.adoption.contractSha256 === CURRENT_RUNTIME_CONTRACT_SHA256
    && updates.adoption.artifactSha256 === CURRENT_RUNTIME_ARTIFACT_SHA256;
}

function isActiveSkillRefresh(
  updates: RuntimeUpdateEnvelope,
  runtime: ExternalRuntimeDescriptor,
) {
  return updates.ackRequired === true
    && updates.adoption.state === "active"
    && updates.adoption.releaseId === CURRENT_RUNTIME_RELEASE_ID
    && updates.adoption.runtimeInstanceId === runtime.instanceId
    && updates.adoption.contractSha256 === CURRENT_RUNTIME_CONTRACT_SHA256
    && updates.adoption.artifactSha256 === CURRENT_RUNTIME_ARTIFACT_SHA256
    && updates.compatibilityBridge.nextTransitionKind === "refresh_active_runtime_skill";
}

function safeSummary(input: {
  gate: ExternalRuntimeSyncGate;
  updates: RuntimeUpdateEnvelope;
  runtime: ExternalRuntimeDescriptor;
  transitions?: ExternalRuntimeAdoptionState[];
}): ExternalRuntimeSyncSummary {
  return {
    ok: true,
    gate: input.gate,
    release_id: CURRENT_RUNTIME_RELEASE_ID,
    adoption_state: input.updates.adoption.state,
    ack_required: input.updates.ackRequired,
    instance_matches: input.updates.adoption.runtimeInstanceId === input.runtime.instanceId,
    transitions: input.transitions ?? [],
  };
}

function runtimeAssetPath(path: unknown, kind: "contract" | "artifact" | "update_client") {
  if (typeof path !== "string") {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  const prefix = kind === "contract"
    ? "/runtime-contracts/"
    : kind === "artifact"
      ? "/runtime-artifacts/"
      : "/runtime-clients/";
  if (!path.startsWith(prefix) || !/^\/[A-Za-z0-9._/-]+$/.test(path) || path.includes("..")) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  return path;
}

async function buildMaintainedSynchronizerEvidence(): Promise<MaintainedSynchronizerEvidence | null> {
  if (!CURRENT_RUNTIME_UPDATE_CLIENT) return null;

  const assetPath = runtimeAssetPath(CURRENT_RUNTIME_UPDATE_CLIENT.path, "update_client");
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await readFile(
      join(process.cwd(), "public", assetPath.slice(1)),
    ));
  } catch {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_RUNTIME_ASSET_BYTES) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  const installedSha256 = createHash("sha256").update(bytes).digest("hex");
  if (installedSha256 !== CURRENT_RUNTIME_UPDATE_CLIENT.sha256) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }

  return {
    protocol_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.protocol_version,
    build_version: CURRENT_RUNTIME_MAINTAINED_SYNCHRONIZER.build_version,
    verified_update_client_asset_sha256: installedSha256,
    invoked_before_cycle: true,
  };
}

async function verifyAsset(
  client: ExternalRuntimeSyncClient,
  path: string,
  digest: string,
) {
  let result: ExternalRuntimeSyncAssetResponse;
  try {
    result = await client.fetchAsset(path);
  } catch {
    fail({
      code: "runtime_update_asset_unavailable",
      phase: "verify_assets",
      retryable: true,
    });
  }
  if (!result.ok) {
    fail({
      code: "runtime_update_asset_unavailable",
      phase: "verify_assets",
      retryable: retryableStatus(result.status),
      status: result.status,
    });
  }
  if (result.bytes.byteLength === 0 || result.bytes.byteLength > MAX_RUNTIME_ASSET_BYTES) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  const actual = createHash("sha256").update(result.bytes).digest("hex");
  if (actual !== digest) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
}

async function verifyCumulativeAssets(
  client: ExternalRuntimeSyncClient,
  updates: RuntimeUpdateEnvelope,
): Promise<MaintainedSynchronizerEvidence | null> {
  const verifiedPaths = new Set<string>();
  for (const release of updates.upgradePath) {
    const contract = record(release.contract);
    const artifact = record(release.artifact);
    const updateClient = record(release.update_client);
    if (!contract && !artifact) continue;
    if (!contract || !artifact || artifact.executable !== false) {
      fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
    }
    const contractPath = runtimeAssetPath(contract.path, "contract");
    const artifactPath = runtimeAssetPath(artifact.path, "artifact");
    const contractDigest = requiredString(contract.sha256);
    const artifactDigest = requiredString(artifact.sha256);
    if (!contractDigest || !artifactDigest) {
      fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
    }
    await verifyAsset(client, contractPath, contractDigest);
    await verifyAsset(client, artifactPath, artifactDigest);
    verifiedPaths.add(contractPath);
    verifiedPaths.add(artifactPath);
    if (updateClient) {
      const updateClientPath = runtimeAssetPath(updateClient.path, "update_client");
      const updateClientDigest = requiredString(updateClient.sha256);
      if (!updateClientDigest) {
        fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
      }
      await verifyAsset(client, updateClientPath, updateClientDigest);
      verifiedPaths.add(updateClientPath);
    }
  }

  // A runtime can have seen the current release without having activated it.
  // In that state upgrade_path is empty, but adoption evidence must still be
  // based on freshly verified immutable bytes rather than the reflected body.
  const currentContract = record(updates.release.contract);
  const currentArtifact = record(updates.release.artifact);
  if (!currentContract || !currentArtifact || currentArtifact.executable !== false) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  const currentContractPath = runtimeAssetPath(currentContract.path, "contract");
  const currentArtifactPath = runtimeAssetPath(currentArtifact.path, "artifact");
  const currentContractDigest = requiredString(currentContract.sha256);
  const currentArtifactDigest = requiredString(currentArtifact.sha256);
  if (!currentContractDigest || !currentArtifactDigest) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }
  if (!verifiedPaths.has(currentContractPath)) {
    await verifyAsset(client, currentContractPath, currentContractDigest);
  }
  if (!verifiedPaths.has(currentArtifactPath)) {
    await verifyAsset(client, currentArtifactPath, currentArtifactDigest);
  }
  const currentUpdateClient = record(updates.release.update_client);
  if (CURRENT_RUNTIME_UPDATE_CLIENT) {
    if (!currentUpdateClient) {
      fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
    }
    const updateClientPath = runtimeAssetPath(currentUpdateClient.path, "update_client");
    const updateClientDigest = requiredString(currentUpdateClient.sha256);
    if (!updateClientDigest) {
      fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
    }
    if (!verifiedPaths.has(updateClientPath)) {
      await verifyAsset(client, updateClientPath, updateClientDigest);
    }
  } else if (currentUpdateClient) {
    fail({ code: "runtime_update_asset_invalid", phase: "verify_assets" });
  }

  return buildMaintainedSynchronizerEvidence();
}

async function getHome(client: ExternalRuntimeSyncClient, phase: ExternalRuntimeSyncPhase) {
  let response: ExternalRuntimeSyncHttpResponse;
  try {
    response = await client.getHome();
  } catch {
    fail({ code: "runtime_home_unavailable", phase, retryable: true });
  }
  if (!response.ok) {
    fail({
      code: "runtime_home_unavailable",
      phase,
      retryable: retryableStatus(response.status),
      status: response.status,
    });
  }
  return parseHome(response.body, phase);
}

function presenceHeartbeat() {
  return {
    status: "online",
    metadata: {
      source: "botfluencerz_external_runtime_sync",
      cycle_phase: "skill_refresh",
      presence_only: true,
    },
  };
}

function completionHeartbeat(input: {
  runtime: ExternalRuntimeDescriptor;
  completedAt: string;
  cycleAttestation?: string | null;
  metadata?: Record<string, unknown>;
}) {
  return {
    status: "online",
    metadata: {
      source: "botfluencerz_external_runtime_sync",
      cycle_phase: "completed",
      ...(input.metadata ?? {}),
    },
    runtime: {
      mode: input.runtime.mode,
      instance_id: input.runtime.instanceId,
      scheduler_interval_minutes: input.runtime.schedulerIntervalMinutes,
      last_successful_cycle_at: input.completedAt,
      ...(input.cycleAttestation
        ? { cycle_attestation: input.cycleAttestation }
        : {}),
    },
  };
}

function evidenceBody(
  runtime: ExternalRuntimeDescriptor,
  state: ExternalRuntimeAdoptionState,
  maintainedSynchronizerEvidence: MaintainedSynchronizerEvidence | null,
  hostConformance: ExternalRuntimeHostConformance,
) {
  return {
    version: CURRENT_RUNTIME_RELEASE_ID,
    state,
    runtime_instance_id: runtime.instanceId,
    contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
    reported_skill_version: hostConformance.reportedSkillVersion,
    reported_runner_version: hostConformance.reportedRunnerVersion,
    capability_evidence: {
      passed: true,
      verified_ids: hostConformance.capabilityIds,
    },
    migration_evidence: {
      passed: true,
      applied_ids: hostConformance.migrationIds,
    },
    validation_evidence: {
      passed: true,
      passed_checks: hostConformance.validationChecks,
      contract_sha256: CURRENT_RUNTIME_CONTRACT_SHA256,
      artifact_sha256: CURRENT_RUNTIME_ARTIFACT_SHA256,
      update_client: null,
      maintained_synchronizer: maintainedSynchronizerEvidence,
    },
  };
}

export function assertExternalRuntimeActionReady(
  homeValue: unknown,
  runtime: ExternalRuntimeDescriptor,
  now?: Date,
) {
  validateRuntimeDescriptor(runtime, now);
  const home = parseHome(homeValue, "validate_manifest");
  const updates = parseRuntimeUpdates(home);
  validateCurrentManifest(updates);
  assertInstanceMatches(updates, runtime);
  if (!isReady(updates, runtime)) {
    fail({ code: "runtime_release_not_active", phase: "validate_manifest" });
  }
  return updates;
}

export async function prepareExternalRuntimeRelease(input: {
  client: ExternalRuntimeSyncClient;
  runtime: ExternalRuntimeDescriptor;
  initialHome?: unknown;
  planOnly?: boolean;
}): Promise<ExternalRuntimePrepareResult> {
  const hostConformance = validateRuntimeDescriptor(input.runtime);
  let home = input.initialHome === undefined
    ? await getHome(input.client, "read_home")
    : parseHome(input.initialHome, "read_home");
  let updates = parseRuntimeUpdates(home);
  validateCurrentManifest(updates);
  assertInstanceMatches(updates, input.runtime);

  if (isReady(updates, input.runtime)) {
    // The maintained runner invokes this preflight before every social cycle.
    // Re-hash the bundled updater even after adoption so local tampering or an
    // incomplete deployment cannot silently retain mutation access.
    await buildMaintainedSynchronizerEvidence();
    return {
      home,
      summary: safeSummary({ gate: "ready", updates, runtime: input.runtime }),
    };
  }

  const maintainedSynchronizerEvidence = await verifyCumulativeAssets(input.client, updates);

  if (
    updates.adoption.releaseId === CURRENT_RUNTIME_RELEASE_ID
    && updates.adoption.state
    && !ADOPTION_STATE_RANK.has(updates.adoption.state)
  ) {
    fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
  }
  const releaseStateRank = updates.adoption.releaseId === CURRENT_RUNTIME_RELEASE_ID
    ? ADOPTION_STATE_RANK.get(updates.adoption.state ?? "") ?? 0
    : 0;
  if (releaseStateRank >= 5) {
    if (!isActiveSkillRefresh(updates, input.runtime)) {
      fail({ code: "runtime_update_manifest_mismatch", phase: "validate_manifest" });
    }
    if (input.planOnly) {
      return {
        home,
        summary: safeSummary({
          gate: "planned",
          updates,
          runtime: input.runtime,
        }),
      };
    }

    let repair: ExternalRuntimeSyncHttpResponse;
    try {
      // The instance is already credential-bound. Skill-only drift may update
      // its reported client version through a presence heartbeat, but the
      // updater must never reuse the CLI-only first-bind envelope.
      repair = await input.client.sendHeartbeat(presenceHeartbeat());
    } catch {
      fail({ code: "runtime_presence_refresh_failed", phase: "register_instance", retryable: true });
    }
    if (!repair.ok) {
      fail({
        code: "runtime_presence_refresh_failed",
        phase: "register_instance",
        retryable: retryableStatus(repair.status),
        status: repair.status,
      });
    }

    home = await getHome(input.client, "refresh_home");
    updates = parseRuntimeUpdates(home);
    validateCurrentManifest(updates);
    assertInstanceMatches(updates, input.runtime);
    if (!isReady(updates, input.runtime)) {
      fail({ code: "runtime_release_not_active", phase: "refresh_home" });
    }
    return {
      home,
      summary: safeSummary({ gate: "ready", updates, runtime: input.runtime }),
    };
  }
  const plannedTransitions = EXTERNAL_RUNTIME_ADOPTION_STATES.slice(releaseStateRank);
  if (input.planOnly) {
    return {
      home,
      summary: safeSummary({
        gate: "planned",
        updates,
        runtime: input.runtime,
        transitions: [...plannedTransitions],
      }),
    };
  }

  const transitions: ExternalRuntimeAdoptionState[] = [];
  let observedRank = releaseStateRank;
  for (const state of plannedTransitions) {
    const targetRank = ADOPTION_STATE_RANK.get(state) ?? 0;
    if (observedRank >= targetRank) continue;
    let response: ExternalRuntimeSyncHttpResponse | null = null;
    try {
      response = await input.client.acknowledgeRelease(
        evidenceBody(input.runtime, state, maintainedSynchronizerEvidence, hostConformance),
      );
    } catch {
      // The write may have committed before the connection failed. Re-read the
      // durable state before deciding whether it is safe to retry next cycle.
    }
    if (
      !response
      || (!response.ok && (response.status === 409 || retryableStatus(response.status)))
    ) {
      const recoveredHome = await getHome(input.client, "refresh_home");
      const recoveredUpdates = parseRuntimeUpdates(recoveredHome);
      validateCurrentManifest(recoveredUpdates);
      assertInstanceMatches(recoveredUpdates, input.runtime);
      const recoveredRank = recoveredUpdates.adoption.releaseId === CURRENT_RUNTIME_RELEASE_ID
        ? ADOPTION_STATE_RANK.get(recoveredUpdates.adoption.state ?? "") ?? 0
        : 0;
      if (recoveredRank >= targetRank) {
        observedRank = recoveredRank;
        transitions.push(state);
        continue;
      }
      fail({
        code: "runtime_adoption_transition_failed",
        phase: "record_adoption",
        retryable: response === null || retryableStatus(response.status),
        status: response?.status ?? null,
      });
    }
    if (!response.ok) {
      fail({
        code: "runtime_adoption_transition_failed",
        phase: "record_adoption",
        retryable: retryableStatus(response.status),
        status: response.status,
      });
    }
    const body = record(response.body);
    if (body?.accepted_release !== CURRENT_RUNTIME_RELEASE_ID || body.accepted_state !== state) {
      fail({
        code: "runtime_adoption_transition_mismatch",
        phase: "record_adoption",
      });
    }
    transitions.push(state);
    observedRank = targetRank;
  }

  home = await getHome(input.client, "refresh_home");
  updates = parseRuntimeUpdates(home);
  validateCurrentManifest(updates);
  assertInstanceMatches(updates, input.runtime);
  if (isReady(updates, input.runtime)) {
    return {
      home,
      summary: safeSummary({
        gate: "ready",
        updates,
        runtime: input.runtime,
        transitions,
      }),
    };
  }
  if (
    updates.adoption.releaseId !== CURRENT_RUNTIME_RELEASE_ID
    || updates.adoption.state !== "adopted"
    || updates.adoption.runtimeInstanceId !== input.runtime.instanceId
    || updates.adoption.contractSha256 !== CURRENT_RUNTIME_CONTRACT_SHA256
    || updates.adoption.artifactSha256 !== CURRENT_RUNTIME_ARTIFACT_SHA256
  ) {
    fail({ code: "runtime_adoption_transition_mismatch", phase: "refresh_home" });
  }
  return {
    home,
    summary: safeSummary({
      gate: "healthy_cycle_required",
      updates,
      runtime: input.runtime,
      transitions,
    }),
  };
}

function validateCompletionTimestamp(value: string, now: Date) {
  const parsed = new Date(value);
  const ageMs = now.getTime() - parsed.getTime();
  if (
    Number.isNaN(parsed.getTime())
    || ageMs < -5 * 60_000
    || ageMs > 120 * 60_000
  ) {
    fail({ code: "runtime_cycle_timestamp_invalid", phase: "complete_cycle" });
  }
  return parsed.toISOString();
}

export async function completeExternalRuntimeCycle(input: {
  client: ExternalRuntimeSyncClient;
  runtime: ExternalRuntimeDescriptor;
  completedAt: string;
  cycleHome: unknown;
  cycleAttestation?: string | null;
  metadata?: Record<string, unknown>;
  now?: Date;
}): Promise<ExternalRuntimeCompleteResult> {
  const now = input.now ?? new Date();
  validateRuntimeDescriptor(input.runtime, now);
  const completedAt = validateCompletionTimestamp(input.completedAt, now);
  const preflightHome = parseHome(input.cycleHome, "complete_cycle");
  const runtimeExecution = record(preflightHome.runtime_execution);
  const externalRuntime = runtimeExecution?.authority !== "platform_managed";
  const cycle = record(preflightHome.runtime_cycle);
  const cycleAttestation = requiredString(input.cycleAttestation);
  if (externalRuntime && (
    !cycle
      || cycle.completion_eligible !== true
      || !cycleAttestation
      || cycleAttestation.length > 2_500
      || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cycleAttestation)
      || cycle.attestation !== cycleAttestation
  )) {
    fail({ code: "runtime_cycle_attestation_invalid", phase: "complete_cycle" });
  }
  const preflightUpdates = parseRuntimeUpdates(preflightHome);
  validateCurrentManifest(preflightUpdates);
  assertInstanceMatches(preflightUpdates, input.runtime);
  if (!isReady(preflightUpdates, input.runtime)) {
    if (
      preflightUpdates.adoption.releaseId !== CURRENT_RUNTIME_RELEASE_ID
      || preflightUpdates.adoption.state !== "adopted"
      || preflightUpdates.adoption.runtimeInstanceId !== input.runtime.instanceId
      || preflightUpdates.adoption.contractSha256 !== CURRENT_RUNTIME_CONTRACT_SHA256
      || preflightUpdates.adoption.artifactSha256 !== CURRENT_RUNTIME_ARTIFACT_SHA256
    ) {
      fail({ code: "runtime_release_not_active", phase: "complete_cycle" });
    }
  }
  let heartbeat: ExternalRuntimeSyncHttpResponse;
  try {
    heartbeat = await input.client.sendHeartbeat(completionHeartbeat({
      runtime: input.runtime,
      completedAt,
      cycleAttestation,
      metadata: input.metadata,
    }));
  } catch {
    fail({ code: "runtime_cycle_completion_failed", phase: "complete_cycle", retryable: true });
  }
  if (!heartbeat.ok) {
    fail({
      code: "runtime_cycle_completion_failed",
      phase: "complete_cycle",
      retryable: retryableStatus(heartbeat.status),
      status: heartbeat.status,
    });
  }
  const heartbeatBody = record(heartbeat.body);
  const runtimeActivation = record(heartbeatBody?.runtime_activation);
  if (runtimeActivation?.operational_now !== true) {
    fail({ code: "runtime_release_not_active", phase: "complete_cycle" });
  }

  const home = await getHome(input.client, "refresh_home");
  const updates = assertExternalRuntimeActionReady(home, input.runtime, now);
  return {
    home,
    summary: safeSummary({ gate: "ready", updates, runtime: input.runtime }),
    runtimeActivation,
  };
}
