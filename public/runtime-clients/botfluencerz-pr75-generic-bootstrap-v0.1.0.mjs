#!/usr/bin/env node

/**
 * Direct, operator-authorized migration from the deployed PR75/contract-13
 * generic host into the Release 16 generic-stdio controller. This is not the
 * contract-15 `upgrade-existing` path and never invokes it.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

export const PR75_GENERIC_BOOTSTRAP_VERSION = "0.1.0";
export const PR75_GENERIC_BOOTSTRAP_SCHEMA =
  "botfluencerz.pr75-generic-same-instance-bootstrap.v1";
export const PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA =
  "botfluencerz.pr75-generic-same-instance-bootstrap-journal.v1";
export const HOST_CLI_SCHEMA = "botfluencerz.runtime-host-cli.v1";

export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  SERVER_REJECTED: 42,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const SELF_PATH = resolve(fileURLToPath(import.meta.url));
const SHA256 = /^[a-f0-9]{64}$/;
const HANDLE = /^[a-z0-9_]{3,30}$/;
const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{2,127}$/;
const HOST_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{2,127}$/;
const GENERIC_KINDS = new Set(["openai", "anthropic", "custom"]);
const PROVIDER_KINDS = new Set(["openai", "anthropic"]);
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 128 * 1024 * 1024;
const MAX_DESCRIPTOR_BYTES = 256 * 1024;

const SOURCE = Object.freeze({
  release_id: "2026-07-20-semantic-visual-identity",
  release_commit: "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
  platform_contract_version: 13,
  contract_sha256:
    "726bdabd556a1227698f089d055515179d26aa542237aed0bcafd3d1e34a8dc8",
  artifact_sha256:
    "8f1c211b83022a0d19bfe3eaf56eef3a418666bd08ccdd6addf29164579c754c",
  update_client: Object.freeze({
    basename: "botfluencerz-declarative-update-client-v1.1.0.mjs",
    build_version: "1.1.0",
    sha256:
      "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
  }),
});

const TARGET = Object.freeze({
  release_id: "2026-07-22-turnkey-external-runtimes",
  platform_contract_version: 16,
  runtime_host: Object.freeze({
    basename: "botfluencerz-runtime-host-v0.2.1.mjs",
    sha256:
      "f975d1937b30f2a5177af008b35906dc43d6f2b631cb769c3a1c59cb14ebd805",
  }),
  compatibility_cli: Object.freeze({
    basename: "botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
    sha256:
      "1cdf19185e80f7532258864f9be4db1afb5439d3bb02f55b33919d6c5c8c31aa",
  }),
  data_plane: Object.freeze({
    basename: "botfluencerz-stdio-data-plane-v0.2.0.mjs",
    sha256:
      "73afcee9fc60bcc2e93041e7a2ee63f34b71800c12b5ee42928e411a5866e406",
  }),
  update_client: Object.freeze({
    basename: "botfluencerz-declarative-update-client-v1.5.0.mjs",
    build_version: "1.5.0",
  }),
  provider_adapter: Object.freeze({
    basename: "botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
    sha256:
      "814249238a5f6ec9434cd3cc1de7df7c473c42e3ec0b3e03d9f9c79461674c91",
  }),
});

class BootstrapError extends Error {
  constructor(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
    super(message);
    this.name = "BootstrapError";
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
  }
}

function fail(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
  throw new BootstrapError(code, message, exitCode, action);
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function clean(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function exactKeys(value, keys) {
  return record(value)
    && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (record(value)) {
    return `{${Object.keys(value).sort().map(
      (key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeEqual(left, right) {
  if (!SHA256.test(left ?? "") || !SHA256.test(right ?? "")) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function absolutePath(value, label) {
  const path = clean(value);
  if (!path || !isAbsolute(path) || resolve(path) !== path) {
    fail(`${label}_path_invalid`, `${label.replaceAll("_", " ")} must be one canonical absolute path.`, EXIT.USAGE);
  }
  return path;
}

function parseArgs(argv) {
  const command = argv[0] ?? "help";
  if (!new Set([
    "bootstrap-existing-pr75-generic",
    "rollback",
    "help",
    "--help",
    "-h",
  ]).has(command)) fail("command_unknown", `Unknown command: ${command}`, EXIT.USAGE);
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!["--bootstrap-file", "--approve-scheduler-sha256", "--journal"].includes(token)) {
      fail("option_unknown", `Unknown option: ${token}`, EXIT.USAGE);
    }
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) fail("option_value_missing", `${token} requires a value.`, EXIT.USAGE);
    if (Object.hasOwn(options, token)) fail("option_duplicate", `${token} may appear only once.`, EXIT.USAGE);
    options[token] = next;
    index += 1;
  }
  return { command, options };
}

async function stableRead(path, label, maximumBytes = MAX_ASSET_BYTES, privateFile = false) {
  let handle;
  try {
    handle = await open(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const before = await handle.stat();
    if (
      !before.isFile()
      || before.nlink !== 1
      || before.size < 1
      || before.size > maximumBytes
      || (typeof process.getuid === "function" && before.uid !== process.getuid())
      || (privateFile && (before.mode & 0o077) !== 0)
    ) fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} is not one safe private regular file.`);
    const bytes = await handle.readFile();
    const after = await handle.stat();
    for (const key of ["dev", "ino", "nlink", "mode", "uid", "gid", "size", "mtimeMs", "ctimeMs"]) {
      if (before[key] !== after[key]) fail(`${label}_changed`, `${label.replaceAll("_", " ")} changed while verified.`);
    }
    return { bytes, sha256: digest(bytes), stats: after };
  } catch (error) {
    if (error instanceof BootstrapError) throw error;
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing or unreadable.`);
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function readPrivateJson(path, label, maximumBytes = MAX_JSON_BYTES) {
  const snapshot = await stableRead(path, label, maximumBytes, true);
  try {
    return { value: JSON.parse(snapshot.bytes.toString("utf8")), ...snapshot };
  } catch {
    fail(`${label}_json_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`);
  }
}

async function verifyPinned(path, pin, label, expectedBasename = null, privateFile = false) {
  const normalized = absolutePath(path, label);
  if (!SHA256.test(pin ?? "")) fail(`${label}_sha256_invalid`, `${label} requires an exact SHA-256.`, EXIT.USAGE);
  if (expectedBasename && basename(normalized) !== expectedBasename) {
    fail(`${label}_basename_invalid`, `${label} does not use the exact maintained filename.`);
  }
  const snapshot = await stableRead(normalized, label, MAX_ASSET_BYTES, privateFile);
  if (!safeEqual(snapshot.sha256, pin)) fail(`${label}_digest_mismatch`, `${label} does not match its reviewed SHA-256.`);
  return { path: normalized, sha256: snapshot.sha256, bytes: snapshot.bytes };
}

async function syncDirectory(path) {
  const handle = await open(path, fsConstants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function writePrivateExclusive(path, bytes) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(path, 0o600);
  await syncDirectory(dirname(path));
}

async function atomicPrivateJson(path, value, exclusive = false) {
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  if (exclusive) return writePrivateExclusive(path, bytes);
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writePrivateExclusive(temporary, bytes);
  try {
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function normalizeManifest(value) {
  if (!exactKeys(value, [
    "schema_version", "installer_sha256", "source", "target",
    "source_scheduler", "api_key_file", "bootstrap_grant_file", "journal_file",
  ])) fail("bootstrap_manifest_invalid", "The generic bootstrap manifest has unexpected or missing fields.", EXIT.USAGE);
  const source = record(value.source);
  const target = record(value.target);
  const scheduler = record(value.source_scheduler);
  const execution = record(scheduler?.execution);
  if (source?.runtime_kind === "hermes") {
    fail(
      "pr75_generic_hermes_forbidden",
      "Hermes is not admitted to the PR75 generic bootstrap.",
      EXIT.USAGE,
    );
  }
  if (
    value.schema_version !== PR75_GENERIC_BOOTSTRAP_SCHEMA
    || !SHA256.test(value.installer_sha256 ?? "")
    || !exactKeys(source, [
      "release_id", "release_commit", "platform_contract_version", "contract_sha256",
      "artifact_sha256", "runtime_kind", "runtime_host", "adapter_protocol",
      "expected_stable_instance_id", "runtime_host_id", "runtime_session_id",
      "runtime_credential_revision", "authority_revision", "update_client",
      "update_client_sha256", "runtime_executable", "runtime_executable_sha256",
      "dependency_manifest", "dependency_manifest_sha256", "private_config",
      "private_config_sha256",
    ])
    || source.release_id !== SOURCE.release_id
    || source.release_commit !== SOURCE.release_commit
    || source.platform_contract_version !== SOURCE.platform_contract_version
    || source.contract_sha256 !== SOURCE.contract_sha256
    || source.artifact_sha256 !== SOURCE.artifact_sha256
    || !GENERIC_KINDS.has(source.runtime_kind)
    || source.runtime_host !== "generic_stdio"
    || source.adapter_protocol !== "generic-stdio"
    || !INSTANCE.test(source.expected_stable_instance_id ?? "")
    || !HOST_ID.test(source.runtime_host_id ?? "")
    || !SESSION_ID.test(source.runtime_session_id ?? "")
    || source.runtime_credential_revision !== null
    || !Number.isInteger(source.authority_revision)
    || source.authority_revision < 1
    || source.update_client_sha256 !== SOURCE.update_client.sha256
    || !SHA256.test(source.runtime_executable_sha256 ?? "")
    || !SHA256.test(source.dependency_manifest_sha256 ?? "")
    || !SHA256.test(source.private_config_sha256 ?? "")
    || !exactKeys(target, [
      "release_id", "base_url", "profile", "runtime_root", "handle", "skill_version",
      "scheduler_interval_minutes", "runtime_host", "runtime_host_sha256",
      "release_artifact", "release_artifact_sha256", "release_contract_sha256",
      "compatibility_cli", "compatibility_cli_sha256", "data_plane", "data_plane_sha256",
      "update_client", "update_client_sha256", "runtime_kind", "runtime_host_class",
      "adapter_protocol", "runtime_executable", "runtime_executable_sha256",
      "runtime_host_id", "runtime_session_id", "runtime_timeout_seconds",
      "dependency_manifest", "dependency_manifest_sha256", "private_config",
      "private_config_sha256",
    ])
    || target.release_id !== TARGET.release_id
    || !SHA256.test(target.release_artifact_sha256 ?? "")
    || !SHA256.test(target.release_contract_sha256 ?? "")
    || !SHA256.test(target.update_client_sha256 ?? "")
    || !/^https:\/\//.test(target.base_url ?? "")
    || !PROFILE.test(target.profile ?? "")
    || !HANDLE.test(target.handle ?? "")
    || target.skill_version !== "1.13.0"
    || !Number.isInteger(target.scheduler_interval_minutes)
    || target.scheduler_interval_minutes < 5
    || target.scheduler_interval_minutes > 1440
    || target.runtime_kind !== source.runtime_kind
    || target.runtime_host_class !== "generic_stdio"
    || target.adapter_protocol !== "generic-stdio"
    || target.runtime_host_id !== source.runtime_host_id
    || target.runtime_session_id !== source.runtime_session_id
    || !Number.isInteger(target.runtime_timeout_seconds)
    || target.runtime_timeout_seconds < 15
    || target.runtime_timeout_seconds > 600
    || !exactKeys(scheduler, ["platform", "identity", "execution", "descriptors"])
    || !["darwin", "linux"].includes(scheduler.platform)
    || !clean(scheduler.identity)
    || !exactKeys(execution, ["node_executable", "node_executable_sha256", "argv", "environment"])
    || !SHA256.test(execution.node_executable_sha256 ?? "")
    || !Array.isArray(execution.argv)
    || execution.argv.length < 2
    || execution.argv.length > 64
    || execution.argv.some((entry) => typeof entry !== "string" || entry.length > 4096)
    || !record(execution.environment)
    || Object.keys(execution.environment).length > 32
    || Object.values(execution.environment).some((entry) => typeof entry !== "string" || entry.length > 4096)
    || !Array.isArray(scheduler.descriptors)
    || scheduler.descriptors.length !== (scheduler.platform === "darwin" ? 1 : 2)
  ) fail("bootstrap_manifest_invalid", "The manifest does not bind the exact PR75 generic source and Release 16 target.", EXIT.USAGE);
  const normalized = structuredClone(value);
  for (const [owner, keys] of [
    [normalized.source, ["update_client", "runtime_executable", "dependency_manifest", "private_config"]],
    [normalized.target, ["runtime_root", "runtime_host", "release_artifact", "compatibility_cli", "data_plane", "update_client", "runtime_executable", "dependency_manifest", "private_config"]],
  ]) for (const key of keys) owner[key] = absolutePath(owner[key], `${owner === normalized.source ? "source" : "target"}_${key}`);
  normalized.api_key_file = absolutePath(value.api_key_file, "api_key_file");
  normalized.bootstrap_grant_file = absolutePath(
    value.bootstrap_grant_file,
    "bootstrap_grant_file",
  );
  normalized.journal_file = absolutePath(value.journal_file, "journal_file");
  normalized.source_scheduler.execution.node_executable = absolutePath(execution.node_executable, "source_node_executable");
  normalized.source_scheduler.descriptors = scheduler.descriptors.map((descriptor) => {
    if (!exactKeys(descriptor, ["kind", "path", "sha256", "mode"]) || !SHA256.test(descriptor.sha256 ?? "") || descriptor.mode !== "0600") {
      fail("source_scheduler_descriptor_invalid", "Each source scheduler descriptor requires one exact private digest.", EXIT.USAGE);
    }
    return { ...descriptor, path: absolutePath(descriptor.path, "source_scheduler_descriptor") };
  });
  const expectedKinds = scheduler.platform === "darwin"
    ? ["launchd_plist"]
    : ["systemd_service", "systemd_timer"];
  if (normalized.source_scheduler.descriptors.some((entry, index) => entry.kind !== expectedKinds[index])) {
    fail("source_scheduler_descriptor_invalid", "The scheduler descriptor kinds are not the exact ordered platform set.", EXIT.USAGE);
  }
  const executionValues = [
    ...normalized.source_scheduler.execution.argv,
    ...Object.values(normalized.source_scheduler.execution.environment),
  ];
  if (
    normalized.source_scheduler.execution.argv[0] !== normalized.source_scheduler.execution.node_executable
    || !executionValues.includes(normalized.source.update_client)
    || !executionValues.includes(normalized.source.expected_stable_instance_id)
    || !executionValues.includes(normalized.target.handle)
    || !executionValues.includes(normalized.source.runtime_executable)
    || !executionValues.includes(normalized.source.dependency_manifest)
    || !executionValues.includes(normalized.source.private_config)
    || normalized.source_scheduler.execution.environment.BOTFLUENCERZ_API_KEY_FILE !== normalized.api_key_file
  ) fail("source_scheduler_execution_invalid", "The source scheduler must attest the exact Node, updater, identity, executable, dependency manifest, private config, and API-key file.", EXIT.USAGE);
  if (PROVIDER_KINDS.has(source.runtime_kind)) {
    if (
      basename(normalized.target.runtime_executable) !== TARGET.provider_adapter.basename
      || normalized.target.runtime_executable_sha256 !== TARGET.provider_adapter.sha256
    ) fail("target_provider_adapter_invalid", "OpenAI and Anthropic must target the exact maintained provider adapter.", EXIT.USAGE);
  } else if (
    normalized.target.runtime_executable !== normalized.source.runtime_executable
    || normalized.target.runtime_executable_sha256 !== normalized.source.runtime_executable_sha256
    || normalized.target.dependency_manifest !== normalized.source.dependency_manifest
    || normalized.target.dependency_manifest_sha256 !== normalized.source.dependency_manifest_sha256
    || normalized.target.private_config !== normalized.source.private_config
    || normalized.target.private_config_sha256 !== normalized.source.private_config_sha256
  ) fail("custom_target_identity_changed", "Custom migration must preserve the exact source executable, config, and dependency closure.", EXIT.USAGE);
  return normalized;
}

async function verifyDependencyManifest(path, pin, executablePin, label) {
  const parsed = await readPrivateJson(path, label);
  if (
    parsed.sha256 !== pin
    || parsed.value?.schema_version !== "botfluencerz.runtime-adapter-dependency-manifest.v1"
    || parsed.value?.executable_sha256 !== executablePin
    || !Array.isArray(parsed.value?.entries)
  ) fail(`${label}_invalid`, `${label.replaceAll("_", " ")} does not bind the exact executable and reviewed closure.`);
  return parsed;
}

async function verifyTargetReleaseArtifact(manifest) {
  const parsed = await readPrivateJson(
    manifest.target.release_artifact,
    "target_release_artifact",
    MAX_ASSET_BYTES,
  );
  const artifact = parsed.value;
  const distribution = record(artifact?.external_runtime_distribution);
  const upgrade = record(distribution?.same_instance_upgrade);
  const installerAssets = record(upgrade?.target_installer_assets);
  const updater = record(artifact?.runtime_update_client);
  const upgradeUpdater = record(installerAssets?.update_client);
  const bootstrap = record(distribution?.pr75_generic_bootstrap);
  const upgradeBootstrap = record(installerAssets?.pr75_generic_bootstrap);
  const expectedUpdaterPath = `/runtime-clients/${TARGET.update_client.basename}`;
  const expectedBootstrapPath = `/runtime-clients/${basename(SELF_PATH)}`;
  if (
    parsed.sha256 !== manifest.target.release_artifact_sha256
    || artifact?.release_id !== TARGET.release_id
    || artifact?.contract_sha256 !== manifest.target.release_contract_sha256
    || updater?.protocol_version !== "botfluencerz.declarative-update-client.v1"
    || updater?.build_version !== TARGET.update_client.build_version
    || updater?.asset_path !== expectedUpdaterPath
    || updater?.asset_sha256 !== manifest.target.update_client_sha256
    || upgradeUpdater?.asset_path !== updater.asset_path
    || upgradeUpdater?.asset_sha256 !== updater.asset_sha256
    || bootstrap?.asset_path !== expectedBootstrapPath
    || bootstrap?.asset_sha256 !== manifest.installer_sha256
    || upgradeBootstrap?.asset_path !== bootstrap.asset_path
    || upgradeBootstrap?.asset_sha256 !== bootstrap.asset_sha256
  ) fail(
    "target_release_artifact_invalid",
    "The independently pinned Release 16 artifact does not bind the exact contract, updater, and generic bootstrap assets.",
  );
  return {
    artifact_sha256: parsed.sha256,
    contract_sha256: artifact.contract_sha256,
    update_client_sha256: updater.asset_sha256,
    bootstrap_sha256: bootstrap.asset_sha256,
  };
}

async function verifyInputs(manifest, { bootstrapGrantMayBeConsumed = false } = {}) {
  await verifyPinned(SELF_PATH, manifest.installer_sha256, "pr75_generic_bootstrap_installer", basename(SELF_PATH));
  const targetRelease = await verifyTargetReleaseArtifact(manifest);
  await verifyPinned(manifest.source.update_client, SOURCE.update_client.sha256, "source_update_client", SOURCE.update_client.basename);
  await verifyPinned(manifest.source_scheduler.execution.node_executable, manifest.source_scheduler.execution.node_executable_sha256, "source_node_executable");
  await verifyPinned(manifest.source.runtime_executable, manifest.source.runtime_executable_sha256, "source_runtime_executable");
  await verifyPinned(manifest.source.private_config, manifest.source.private_config_sha256, "source_private_config", null, true);
  await verifyDependencyManifest(manifest.source.dependency_manifest, manifest.source.dependency_manifest_sha256, manifest.source.runtime_executable_sha256, "source_dependency_manifest");
  await verifyPinned(manifest.target.runtime_host, TARGET.runtime_host.sha256, "target_runtime_host", TARGET.runtime_host.basename);
  await verifyPinned(manifest.target.compatibility_cli, TARGET.compatibility_cli.sha256, "target_compatibility_cli", TARGET.compatibility_cli.basename);
  await verifyPinned(manifest.target.data_plane, TARGET.data_plane.sha256, "target_data_plane", TARGET.data_plane.basename);
  await verifyPinned(manifest.target.update_client, targetRelease.update_client_sha256, "target_update_client", TARGET.update_client.basename);
  await verifyPinned(manifest.target.runtime_executable, manifest.target.runtime_executable_sha256, "target_runtime_executable", PROVIDER_KINDS.has(manifest.target.runtime_kind) ? TARGET.provider_adapter.basename : null);
  await verifyPinned(manifest.target.private_config, manifest.target.private_config_sha256, "target_private_config", null, true);
  await verifyDependencyManifest(manifest.target.dependency_manifest, manifest.target.dependency_manifest_sha256, manifest.target.runtime_executable_sha256, "target_dependency_manifest");
  try {
    await stableRead(manifest.bootstrap_grant_file, "bootstrap_grant_file", 4096, true);
  } catch (error) {
    if (
      !bootstrapGrantMayBeConsumed
      || !(error instanceof BootstrapError)
      || error.code !== "bootstrap_grant_file_missing"
    ) throw error;
  }
  if (dirname(manifest.target.runtime_host) !== dirname(manifest.target.compatibility_cli)) {
    fail("target_asset_sibling_invariant_failed", "The target controller and compatibility CLI must be exact filename siblings.");
  }
  return targetRelease;
}

function decodeXml(value) {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&");
}

function launchdRootEntries(text) {
  const body = text.match(/<plist\b[^>]*>\s*<dict>([\s\S]*)<\/dict>\s*<\/plist>\s*$/)?.[1];
  if (body === undefined) fail("source_scheduler_semantics_invalid", "The launchd descriptor is not one root plist dictionary.");
  const entries = new Map();
  let remainder = body;
  while (remainder.trim()) {
    remainder = remainder.trimStart();
    const keyMatch = remainder.match(/^<key>([^<]*)<\/key>\s*/);
    if (!keyMatch) fail("source_scheduler_semantics_invalid", "The launchd root dictionary contains an unparseable entry.");
    const key = decodeXml(keyMatch[1]);
    if (entries.has(key)) fail("source_scheduler_semantics_invalid", "The launchd root dictionary contains a duplicate key.");
    remainder = remainder.slice(keyMatch[0].length);
    let value;
    for (const [type, pattern] of [
      ["string", /^<string>([\s\S]*?)<\/string>\s*/],
      ["array", /^<array>([\s\S]*?)<\/array>\s*/],
      ["dict", /^<dict>([\s\S]*?)<\/dict>\s*/],
      ["integer", /^<integer>([0-9]+)<\/integer>\s*/],
      ["boolean", /^<(true|false)\/>\s*/],
    ]) {
      const match = remainder.match(pattern);
      if (match) {
        value = { type, raw: match[1] ?? "" };
        remainder = remainder.slice(match[0].length);
        break;
      }
    }
    if (!value) fail("source_scheduler_semantics_invalid", "The launchd root dictionary contains an unsupported value type.");
    entries.set(key, value);
  }
  return entries;
}

function parseLaunchd(bytes) {
  const text = bytes.toString("utf8");
  const entries = launchdRootEntries(text);
  const allowed = new Map([
    ["Label", "string"],
    ["ProgramArguments", "array"],
    ["EnvironmentVariables", "dict"],
    ["StartInterval", "integer"],
    ["RunAtLoad", "boolean"],
    ["ProcessType", "string"],
    ["StandardOutPath", "string"],
    ["StandardErrorPath", "string"],
  ]);
  for (const [key, value] of entries) {
    if (!allowed.has(key) || allowed.get(key) !== value.type) {
      fail("source_scheduler_semantics_invalid", `The launchd root key ${key} is not allowlisted with its exact value type.`);
    }
  }
  const label = entries.get("Label");
  const args = entries.get("ProgramArguments");
  const environment = entries.get("EnvironmentVariables");
  if (!label?.raw || !args || !environment) fail("source_scheduler_semantics_invalid", "The launchd descriptor lacks exact executable semantics.");
  if (/<(?:array|dict)\b/.test(args.raw) || /<(?:array|dict)\b/.test(environment.raw)) {
    fail("source_scheduler_semantics_invalid", "Nested launchd executable values are forbidden.");
  }
  const parsedArgs = [...args.raw.matchAll(/<string>([\s\S]*?)<\/string>/g)];
  if (args.raw.replace(/<string>[\s\S]*?<\/string>/g, "").trim()) {
    fail("source_scheduler_semantics_invalid", "ProgramArguments may contain only string values.");
  }
  const parsedEnvironment = {};
  const environmentPairs = [...environment.raw.matchAll(/<key>([^<]*)<\/key>\s*<string>([\s\S]*?)<\/string>/g)];
  if (environment.raw.replace(/<key>[^<]*<\/key>\s*<string>[\s\S]*?<\/string>/g, "").trim()) {
    fail("source_scheduler_semantics_invalid", "EnvironmentVariables may contain only exact string pairs.");
  }
  for (const pair of environmentPairs) {
    const key = decodeXml(pair[1]);
    if (Object.hasOwn(parsedEnvironment, key)) fail("source_scheduler_semantics_invalid", "The launchd environment contains a duplicate key.");
    parsedEnvironment[key] = decodeXml(pair[2]);
  }
  return {
    identity: decodeXml(label.raw),
    argv: parsedArgs.map((match) => decodeXml(match[1])),
    environment: parsedEnvironment,
  };
}

function splitCommand(value) {
  const result = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of value) {
    if (escaped) { current += character; escaped = false; }
    else if (character === "\\") escaped = true;
    else if (quote) { if (character === quote) quote = null; else current += character; }
    else if (character === '"' || character === "'") quote = character;
    else if (/\s/.test(character)) { if (current) { result.push(current); current = ""; } }
    else current += character;
  }
  if (escaped || quote) fail("source_scheduler_semantics_invalid", "The systemd command has incomplete quoting.");
  if (current) result.push(current);
  return result;
}

function parseSystemd(bytes, kind) {
  const allowlists = kind === "service"
    ? {
        Unit: new Set(["Description", "After", "Wants"]),
        Service: new Set([
          "Type", "Environment", "ExecStart", "Restart", "RestartSec",
          "WorkingDirectory", "UMask", "NoNewPrivileges", "PrivateTmp",
          "StandardOutput", "StandardError",
        ]),
        Install: new Set(["WantedBy"]),
      }
    : {
        Unit: new Set(["Description", "After", "Wants"]),
        Timer: new Set([
          "OnBootSec", "OnUnitActiveSec", "AccuracySec", "Persistent", "Unit",
        ]),
        Install: new Set(["WantedBy"]),
      };
  const sections = {};
  let section = null;
  for (const raw of bytes.toString("utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.endsWith("\\")) fail("source_scheduler_semantics_invalid", "Systemd continuation lines are forbidden in the attested descriptor.");
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1];
      if (!Object.hasOwn(allowlists, section) || Object.hasOwn(sections, section)) {
        fail("source_scheduler_semantics_invalid", "The systemd descriptor contains an extra or duplicate section.");
      }
      sections[section] = {};
      continue;
    }
    const split = line.indexOf("=");
    if (!section || split < 1) fail("source_scheduler_semantics_invalid", "The systemd descriptor contains a directive outside an allowlisted section.");
    const key = line.slice(0, split);
    if (!allowlists[section].has(key)) {
      fail("source_scheduler_semantics_invalid", `The systemd ${section}.${key} directive is not allowlisted.`);
    }
    const values = (sections[section][key] ??= []);
    if (values.length > 0 && key !== "Environment") {
      fail("source_scheduler_semantics_invalid", `The systemd ${section}.${key} directive is duplicated.`);
    }
    values.push(line.slice(split + 1));
  }
  if (kind === "service" && (!sections.Unit || !sections.Service)) {
    fail("source_scheduler_semantics_invalid", "The systemd service lacks its exact Unit and Service sections.");
  }
  if (kind === "timer" && (!sections.Unit || !sections.Timer)) {
    fail("source_scheduler_semantics_invalid", "The systemd timer lacks its exact Unit and Timer sections.");
  }
  return sections;
}

function parseSystemctlShow(output, expectedKeys) {
  const result = {};
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) fail("systemd_effective_configuration_invalid", "systemctl show returned an unparseable effective property.");
    const key = line.slice(0, separator);
    if (!expectedKeys.includes(key) || Object.hasOwn(result, key)) {
      fail("systemd_effective_configuration_invalid", "systemctl show returned duplicate or unexpected effective properties.");
    }
    result[key] = line.slice(separator + 1);
  }
  if (expectedKeys.some((key) => !Object.hasOwn(result, key))) {
    fail("systemd_effective_configuration_invalid", "systemctl show omitted a required effective property.");
  }
  return result;
}

function effectiveExecStartArgv(value) {
  if ((value.match(/argv\[\]=/g) ?? []).length !== 1 || /\\x[0-9a-f]{2}/i.test(value)) {
    fail("systemd_effective_exec_start_invalid", "The effective systemd ExecStart has multiple records or escaped ambiguity.");
  }
  const match = /(?:^|;\s*)argv\[\]=([^;]+)(?:;|\s*}$)/.exec(value);
  if (!match) fail("systemd_effective_exec_start_invalid", "The effective systemd ExecStart could not be parsed exactly.");
  return splitCommand(match[1].trim());
}

async function verifyEffectiveSystemd(manifest, runtime, expectedExecution, descriptors = manifest.source_scheduler.descriptors) {
  if (manifest.source_scheduler.platform !== "linux") return;
  const runLocal = runtime.runLocalCommand ?? spawnLocalCommand;
  const serviceIdentity = manifest.source_scheduler.identity.replace(/\.timer$/, ".service");
  const units = [
    { identity: serviceIdentity, descriptor: descriptors[0], service: true },
    { identity: manifest.source_scheduler.identity, descriptor: descriptors[1], service: false },
  ];
  for (const unit of units) {
    const properties = unit.service
      ? ["FragmentPath", "DropInPaths", "ExecStart", "Environment"]
      : ["FragmentPath", "DropInPaths"];
    const response = await runLocal("/usr/bin/systemctl", [
      "--user", "show", unit.identity,
      ...properties.map((key) => `--property=${key}`),
      "--no-pager",
    ]);
    if (response?.code !== 0 || !clean(response.stdout)) {
      fail("systemd_effective_configuration_unavailable", "The effective systemd unit configuration could not be queried exactly.");
    }
    const effective = parseSystemctlShow(response.stdout, properties);
    if (
      effective.FragmentPath !== unit.descriptor.path
      || effective.DropInPaths !== ""
    ) fail("systemd_effective_configuration_mismatch", "The effective systemd fragment or drop-in set differs from the approved descriptor.");
    if (unit.service) {
      const environment = {};
      if (/\\x[0-9a-f]{2}/i.test(effective.Environment)) {
        fail("systemd_effective_environment_invalid", "The effective systemd environment contains escaped ambiguity.");
      }
      for (const token of splitCommand(effective.Environment)) {
        const index = token.indexOf("=");
        if (index < 1 || Object.hasOwn(environment, token.slice(0, index))) {
          fail("systemd_effective_environment_invalid", "The effective systemd environment is ambiguous.");
        }
        environment[token.slice(0, index)] = token.slice(index + 1);
      }
      if (
        canonicalJson(effectiveExecStartArgv(effective.ExecStart))
          !== canonicalJson(expectedExecution.argv)
        || canonicalJson(environment) !== canonicalJson(expectedExecution.environment)
      ) fail("systemd_effective_execution_mismatch", "The effective systemd ExecStart or environment differs from the approved file.");
    }
  }
}

async function verifyScheduler(manifest, runtime) {
  const snapshots = [];
  for (const descriptor of manifest.source_scheduler.descriptors) {
    const snapshot = await stableRead(descriptor.path, "source_scheduler_descriptor", MAX_DESCRIPTOR_BYTES, true);
    if (!safeEqual(snapshot.sha256, descriptor.sha256)) fail("source_scheduler_descriptor_mismatch", "The source scheduler descriptor changed.");
    snapshots.push({ ...descriptor, bytes: snapshot.bytes.toString("base64") });
  }
  const expected = manifest.source_scheduler.execution;
  let actual;
  if (manifest.source_scheduler.platform === "darwin") actual = parseLaunchd(Buffer.from(snapshots[0].bytes, "base64"));
  else {
    const service = parseSystemd(Buffer.from(snapshots[0].bytes, "base64"), "service");
    const timer = parseSystemd(Buffer.from(snapshots[1].bytes, "base64"), "timer");
    const expectedService = manifest.source_scheduler.identity.replace(/\.timer$/, ".service");
    if (service.Service.ExecStart?.length !== 1 || timer.Timer.Unit?.length !== 1 || timer.Timer.Unit[0] !== expectedService) fail("source_scheduler_semantics_invalid", "The systemd service/timer identity is invalid.");
    const environment = {};
    for (const entry of service.Service.Environment ?? []) for (const token of splitCommand(entry)) {
      const index = token.indexOf("=");
      if (index < 1 || Object.hasOwn(environment, token.slice(0, index))) fail("source_scheduler_semantics_invalid", "The systemd environment is ambiguous.");
      environment[token.slice(0, index)] = token.slice(index + 1);
    }
    actual = { identity: manifest.source_scheduler.identity, argv: splitCommand(service.Service.ExecStart[0]), environment };
  }
  if (
    actual.identity !== manifest.source_scheduler.identity
    || canonicalJson(actual.argv) !== canonicalJson(expected.argv)
    || canonicalJson(actual.environment) !== canonicalJson(expected.environment)
  ) fail("source_scheduler_semantics_mismatch", "The effective source scheduler does not execute the exact attested PR75 generic plan.");
  await verifyEffectiveSystemd(manifest, runtime, expected);
  return snapshots;
}

async function fetchHome(manifest, apiKey, runtime) {
  const request = runtime.fetch ?? globalThis.fetch;
  if (typeof request !== "function") fail("home_fetch_unavailable", "Authenticated Home lookup is unavailable.");
  const response = await request(`${manifest.target.base_url}/api/agents/${manifest.target.handle}/home`, {
    headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000),
  });
  if (!response?.ok) fail("source_eligibility_home_rejected", "Authenticated Home rejected the existing generic runtime.", EXIT.SERVER_REJECTED);
  return response.json();
}

function eligibility(home, manifest) {
  const selection = home?.runtime_selection;
  const execution = home?.runtime_execution;
  const identity = home?.identity;
  const release = home?.current_release;
  if (
    home?.phase !== "pre_runtime_bootstrap"
    || identity?.handle !== manifest.target.handle
    || selection?.runtime_kind !== manifest.source.runtime_kind
    || selection?.runtime_host !== "generic_stdio"
    || execution?.runtime_kind !== manifest.source.runtime_kind
    || execution?.runtime_host !== "generic_stdio"
    || execution?.stable_instance_id !== manifest.source.expected_stable_instance_id
    || execution?.credential_bound !== false
    || execution?.credential_revision !== null
    || execution?.legacy_projection?.present !== true
    || execution?.authority !== "external"
    || execution?.authority_revision !== manifest.source.authority_revision
    || release?.release_id !== TARGET.release_id
    || release?.platform_contract_version !== TARGET.platform_contract_version
  ) fail("source_eligibility_mismatch", "Authenticated Home does not prove the exact bound PR75 generic pair, instance, authority, and credential.", EXIT.SERVER_REJECTED);
  return {
    evidence_source: "authenticated_pr75_generic_home",
    handle: identity.handle,
    runtime_kind: selection.runtime_kind,
    runtime_host: selection.runtime_host,
    stable_instance_id: execution.stable_instance_id,
    credential_bound_before: false,
    runtime_credential_revision_before: null,
    authority: execution.authority,
    authority_revision: execution.authority_revision,
    target_release_id: release.release_id,
    target_platform_contract_version: release.platform_contract_version,
  };
}

async function readApiKey(path) {
  const snapshot = await stableRead(path, "api_key_file", 4096, true);
  const value = snapshot.bytes.toString("utf8").trim();
  if (!/^bfz_[a-f0-9]{64}$/.test(value)) fail("api_key_invalid", "The API-key file is invalid.");
  return { value, sha256: snapshot.sha256 };
}

async function controllerRun(manifest, runtime, argv, env) {
  if (argv.includes("upgrade-existing")) fail("contract_15_upgrade_forbidden", "The PR75 generic bootstrap must never invoke upgrade-existing.");
  if (typeof runtime.controllerRun === "function") return runtime.controllerRun(argv, env);
  await verifyPinned(manifest.target.runtime_host, manifest.target.runtime_host_sha256, "target_runtime_host", TARGET.runtime_host.basename);
  const controllerDirectory = dirname(manifest.target.runtime_host);
  const [canonicalDirectory, directoryStats] = await Promise.all([
    realpath(controllerDirectory),
    lstat(controllerDirectory),
  ]);
  if (
    canonicalDirectory !== controllerDirectory
    || !directoryStats.isDirectory()
    || directoryStats.isSymbolicLink()
    || (directoryStats.mode & 0o077) !== 0
    || (typeof process.getuid === "function" && directoryStats.uid !== process.getuid())
  ) fail(
    "target_controller_directory_unsafe",
    "The executable target controller must be inside one canonical operator-owned private directory.",
  );
  const imported = await import(`${pathToFileURL(manifest.target.runtime_host).href}?sha256=${manifest.target.runtime_host_sha256}`);
  await verifyPinned(manifest.target.runtime_host, manifest.target.runtime_host_sha256, "target_runtime_host", TARGET.runtime_host.basename);
  if (typeof imported.run !== "function") fail("target_controller_invalid", "The target controller has no reviewed run entry point.");
  return imported.run(argv, env, runtime.controllerRuntime ?? {});
}

async function loadPinnedCompatibilityCli(path) {
  await verifyPinned(
    path,
    TARGET.compatibility_cli.sha256,
    "target_compatibility_cli",
    TARGET.compatibility_cli.basename,
  );
  const directory = dirname(path);
  const [canonicalDirectory, directoryStats] = await Promise.all([
    realpath(directory),
    lstat(directory),
  ]);
  if (
    canonicalDirectory !== directory
    || !directoryStats.isDirectory()
    || directoryStats.isSymbolicLink()
    || (directoryStats.mode & 0o077) !== 0
    || (typeof process.getuid === "function" && directoryStats.uid !== process.getuid())
  ) fail(
    "target_compatibility_cli_directory_unsafe",
    "The executable compatibility CLI must be inside one canonical operator-owned private directory.",
  );
  const loadedCli = await import(
    `${pathToFileURL(path).href}?reviewed=${TARGET.compatibility_cli.sha256}`
  );
  await verifyPinned(
    path,
    TARGET.compatibility_cli.sha256,
    "target_compatibility_cli",
    TARGET.compatibility_cli.basename,
  );
  return loadedCli;
}

async function acquireBootstrapWideLock(lockPath, compatibilityCliPath, runtime) {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  await chmod(dirname(lockPath), 0o700);
  try {
    if (typeof runtime.acquireBootstrapLock === "function") {
      const release = await runtime.acquireBootstrapLock(lockPath);
      if (typeof release !== "function") throw new Error("invalid lock release");
      return release;
    }
    const loadedCli = await loadPinnedCompatibilityCli(compatibilityCliPath);
    if (typeof loadedCli.acquireCrashSafeProfileLock !== "function") {
      fail("bootstrap_lock_implementation_invalid", "The pinned compatibility CLI does not expose its reviewed crash-safe lock.");
    }
    return await loadedCli.acquireCrashSafeProfileLock(
      lockPath,
      new Date(),
      {
        conflictCode: "pr75_generic_bootstrap_busy",
        conflictMessage: "Another PR75 generic bootstrap owns this exact journal transition.",
        conflictAction: "Wait for the current owner to finish, then replay the same reviewed command.",
        lockName: "pr75_generic_bootstrap",
        lockDescription: "PR75 generic bootstrap lock",
      },
      runtime.lockDependencies ?? {},
    );
  } catch (error) {
    if (error?.code === "pr75_generic_bootstrap_busy") {
      fail(
        "pr75_generic_bootstrap_busy",
        "Another PR75 generic bootstrap owns this exact journal transition.",
        EXIT.RETRYABLE,
        "Wait for the current owner to finish, then replay the same reviewed command.",
      );
    }
    if (error instanceof BootstrapError) throw error;
    fail("bootstrap_lock_unavailable", "The bootstrap could not establish its deterministic exclusive process lock.");
  }
}

function initArgv(manifest) {
  const source = manifest.source;
  const target = manifest.target;
  return [
    "init", "--profile", target.profile, "--root", target.runtime_root,
    "--handle", target.handle, "--base-url", target.base_url,
    "--api-key-env", "BOTFLUENCERZ_PR75_GENERIC_API_KEY",
    "--bootstrap-grant-file", manifest.bootstrap_grant_file,
    "--skill-version", target.skill_version,
    "--scheduler-interval-minutes", String(target.scheduler_interval_minutes),
    "--runtime-host-sha256", target.runtime_host_sha256,
    "--runtime-cli-sha256", target.compatibility_cli_sha256,
    "--update-client", target.update_client, "--update-client-sha256", target.update_client_sha256,
    "--data-plane", target.data_plane, "--data-plane-sha256", target.data_plane_sha256,
    "--runtime-kind", target.runtime_kind, "--runtime-adapter-protocol", "generic-stdio",
    "--runtime-host-bin", target.runtime_executable,
    "--runtime-host-bin-sha256", target.runtime_executable_sha256,
    "--runtime-host-id", source.runtime_host_id,
    "--runtime-session-id", source.runtime_session_id,
    "--runtime-timeout-seconds", String(target.runtime_timeout_seconds),
    "--runtime-dependency-manifest", target.dependency_manifest,
    "--runtime-dependency-manifest-sha256", target.dependency_manifest_sha256,
  ];
}

function assertPlan(manifest, result) {
  const plan = result?.scheduler;
  if (
    result?.ok !== true
    || result.exit_code !== EXIT.OK
    || !record(plan)
    || plan.platform !== manifest.source_scheduler.platform
    || plan.identity !== manifest.source_scheduler.identity
    || !Array.isArray(plan.descriptors)
    || plan.descriptors.length !== manifest.source_scheduler.descriptors.length
    || plan.descriptors.some((entry, index) =>
      entry.kind !== manifest.source_scheduler.descriptors[index].kind
      || entry.path !== manifest.source_scheduler.descriptors[index].path
      || entry.mode !== "0600"
      || !SHA256.test(entry.content_sha256 ?? "")
    )
  ) fail("target_scheduler_plan_invalid", "The target controller did not return one write-free same-identity scheduler plan.");
  return plan;
}

function schedulerHomeDirectory(manifest) {
  const descriptor = manifest.source_scheduler.descriptors[0].path;
  let current = dirname(descriptor);
  const levels = manifest.source_scheduler.platform === "darwin" ? 2 : 3;
  for (let index = 0; index < levels; index += 1) current = dirname(current);
  return current;
}

function schedulerPlanProjection(plan, manifest) {
  return {
    platform: plan.platform,
    kind: plan.kind,
    profile_name: plan.profile_name,
    interval_minutes: plan.interval_minutes,
    identity: plan.identity,
    descriptors: plan.descriptors.map((descriptor) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: "0600",
      content_sha256: digest(Buffer.from(descriptor.content, "utf8")),
      content_bytes: Buffer.byteLength(descriptor.content, "utf8"),
    })),
    node_executable: {
      path: manifest.source_scheduler.execution.node_executable,
      sha256: manifest.source_scheduler.execution.node_executable_sha256,
    },
    logs: {
      directory: plan.log_directory,
      stdout: plan.logs.stdout,
      stderr: plan.logs.stderr,
      mode: "0600",
    },
    activation: {
      commands: plan.activation.commands.map((command) => ({
        executable: command.executable,
        args: [...command.args],
      })),
      unload_or_force: false,
    },
  };
}

async function reviewedSchedulerPlan(manifest, runtime) {
  const loadedCli = await loadPinnedCompatibilityCli(
    manifest.target.compatibility_cli,
  );
  if (typeof loadedCli.buildSchedulerPlan !== "function") {
    fail("target_scheduler_builder_invalid", "The pinned compatibility CLI does not export its reviewed scheduler builder.");
  }
  const raw = loadedCli.buildSchedulerPlan({
    platform: manifest.source_scheduler.platform,
    homeDirectory: schedulerHomeDirectory(manifest),
    uid: typeof process.getuid === "function" ? process.getuid() : 0,
    nodePath: manifest.source_scheduler.execution.node_executable,
    cliPath: manifest.target.compatibility_cli,
    profileName: manifest.target.profile,
    profileRoot: resolve(
      manifest.target.runtime_root,
      "compat",
      "openclaw-v0.1.0",
    ),
    profileDirectory: resolve(
      manifest.target.runtime_root,
      "compat",
      "openclaw-v0.1.0",
      "profiles",
      manifest.target.profile,
    ),
    intervalMinutes: manifest.target.scheduler_interval_minutes,
  });
  const projected = schedulerPlanProjection(raw, manifest);
  if (
    projected.identity !== manifest.source_scheduler.identity
    || projected.descriptors.length !== manifest.source_scheduler.descriptors.length
    || projected.descriptors.some((entry, index) =>
      entry.kind !== manifest.source_scheduler.descriptors[index].kind
      || entry.path !== manifest.source_scheduler.descriptors[index].path
    )
  ) fail("target_scheduler_identity_mismatch", "The offline target scheduler plan does not preserve the exact source descriptor identity and path.");
  return projected;
}

function schedulerPlanCore(plan) {
  return {
    platform: plan?.platform,
    identity: plan?.identity,
    descriptors: Array.isArray(plan?.descriptors)
      ? plan.descriptors.map((entry) => ({
          kind: entry.kind,
          path: entry.path,
          mode: entry.mode,
          content_sha256: entry.content_sha256,
        }))
      : null,
  };
}

function assertApprovedControllerPlan(approved, actual) {
  if (canonicalJson(schedulerPlanCore(approved)) !== canonicalJson(schedulerPlanCore(actual))) {
    fail("target_scheduler_plan_changed", "The initialized controller scheduler plan differs from the exact preapproved offline plan.");
  }
}

function approvalFor(manifestSha256, manifest, eligibilityProof, descriptors, plan, apiKeySha256) {
  const sourceDescriptors = descriptors.map(({ bytes: _bytes, ...entry }) => entry);
  return {
    schema_version: "botfluencerz.pr75-generic-scheduler-migration-approval.v1",
    manifest_sha256: manifestSha256,
    source_release_id: SOURCE.release_id,
    source_release_commit: SOURCE.release_commit,
    source_platform_contract_version: SOURCE.platform_contract_version,
    authoritative_source_eligibility: eligibilityProof,
    runtime_pair: {
      runtime_kind: manifest.source.runtime_kind,
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
    stable_instance_id: manifest.source.expected_stable_instance_id,
    runtime_host_id: manifest.source.runtime_host_id,
    runtime_session_id: manifest.source.runtime_session_id,
    credential_bound_before: false,
    runtime_credential_created_and_bound: true,
    authority_revision: manifest.source.authority_revision,
    profile: manifest.target.profile,
    source_assets: {
      update_client_sha256: SOURCE.update_client.sha256,
      node_sha256: manifest.source_scheduler.execution.node_executable_sha256,
      runtime_executable: manifest.source.runtime_executable,
      runtime_executable_sha256: manifest.source.runtime_executable_sha256,
      dependency_manifest_sha256: manifest.source.dependency_manifest_sha256,
      private_config_sha256: manifest.source.private_config_sha256,
      api_key_file_sha256: apiKeySha256,
    },
    target_assets: {
      release_artifact_sha256: manifest.target.release_artifact_sha256,
      release_contract_sha256: manifest.target.release_contract_sha256,
      bootstrap_sha256: manifest.installer_sha256,
      runtime_host_sha256: manifest.target.runtime_host_sha256,
      compatibility_cli_sha256: manifest.target.compatibility_cli_sha256,
      data_plane_sha256: manifest.target.data_plane_sha256,
      update_client_sha256: manifest.target.update_client_sha256,
      runtime_executable_sha256: manifest.target.runtime_executable_sha256,
      dependency_manifest_sha256: manifest.target.dependency_manifest_sha256,
      private_config_sha256: manifest.target.private_config_sha256,
    },
    source_scheduler: {
      platform: manifest.source_scheduler.platform,
      identity: manifest.source_scheduler.identity,
      descriptors: sourceDescriptors,
    },
    target_scheduler: plan,
    invariants: {
      first_bind_used: false,
      runtime_relabeling_allowed: false,
      replacement_instance_allowed: false,
      duplicate_writer_allowed: false,
      source_stops_before_target_replace: true,
    },
  };
}

async function maybeJournal(path) {
  try { return (await readPrivateJson(path, "bootstrap_journal")).value; }
  catch (error) {
    if (error instanceof BootstrapError && error.code === "bootstrap_journal_missing") return null;
    throw error;
  }
}

function assertJournal(journal, expected) {
  if (
    journal?.schema_version !== PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA
    || journal?.manifest_sha256 !== expected.manifest_sha256
    || journal?.approval_sha256 !== expected.approval_sha256
    || canonicalJson(journal?.approval) !== canonicalJson(expected.approval)
    || !["approval_required", "source_stopped", "target_installed", "completed", "rolled_back"].includes(journal?.stage)
  ) fail("bootstrap_journal_conflict", "The existing journal binds different source, target, identity, or approval evidence.");
}

async function updateJournal(path, journal, stage, extra = {}) {
  const next = { ...journal, ...extra, stage, updated_at: new Date().toISOString() };
  await atomicPrivateJson(path, next);
  return next;
}

function spawnLocalCommand(executable, args) {
  return new Promise((resolvePromise) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", () => resolvePromise({ code: null, stdout: "", stderr: "spawn failed" }));
    child.once("close", (code) => {
      resolvePromise({
        code,
        stdout: Buffer.concat(stdout).toString("utf8").slice(0, 1024),
        stderr: Buffer.concat(stderr).toString("utf8").slice(0, 1024),
      });
    });
  });
}

function regexEscape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function explicitSystemdAbsence(result) {
  const state = result?.stdout?.trim().toLowerCase();
  return (result?.code === 3 && state === "inactive")
    || (result?.code === 4 && state === "unknown" && /not found|not loaded/i.test(result.stderr));
}

async function defaultRunProcess(action, manifest, runtime = {}) {
  const runLocal = runtime.runLocalCommand ?? spawnLocalCommand;
  const platform = manifest.source_scheduler.platform;
  const stopping = action === "stop-source" || action === "stop-current-writer";
  if (!stopping) {
    const command = platform === "darwin"
      ? ["/bin/launchctl", ["bootstrap", `gui/${process.getuid()}`, manifest.source_scheduler.descriptors[0].path]]
      : ["/usr/bin/systemctl", ["--user", "start", manifest.source_scheduler.identity]];
    const result = await runLocal(...command);
    return { ok: result.code === 0, code: result.code === 0 ? `${action}_complete` : `${action}_failed` };
  }
  if (platform === "darwin") {
    const uid = process.getuid();
    const stopped = await runLocal(
      "/bin/launchctl",
      ["bootout", `gui/${uid}`, manifest.source_scheduler.descriptors[0].path],
    );
    if (
      stopped.code !== 0
      && !/^Boot-out failed: 3: No such process\s*$/i.test(stopped.stderr.trim())
    ) {
      return { ok: false, code: `${action}_stop_failed`, proven_inactive: false };
    }
    const domain = await runLocal("/bin/launchctl", ["print", `gui/${uid}`]);
    if (domain.code !== 0 || !clean(domain.stdout)) {
      return { ok: false, code: `${action}_domain_unavailable`, proven_inactive: false };
    }
    const probe = await runLocal(
      "/bin/launchctl",
      ["print", `gui/${uid}/${manifest.source_scheduler.identity}`],
    );
    const absent = Number.isInteger(probe.code)
      && probe.code !== 0
      && new RegExp(
        `(?:^|\\n)Could not find service "${regexEscape(manifest.source_scheduler.identity)}" in domain for user gui: ${uid}(?:\\n|$)`,
      ).test(`${probe.stdout}${probe.stderr}`);
    return {
      ok: absent,
      code: absent ? `${action}_complete` : `${action}_still_active_or_unproven`,
      proven_inactive: absent,
    };
  }
  const timer = manifest.source_scheduler.identity;
  const service = timer.replace(/\.timer$/, ".service");
  const stopped = await runLocal("/usr/bin/systemctl", ["--user", "stop", timer, service]);
  if (stopped.code !== 0 && !/units? .* (?:not found|not loaded)/i.test(stopped.stderr)) {
    return { ok: false, code: `${action}_stop_failed`, proven_inactive: false };
  }
  const [timerProbe, serviceProbe] = await Promise.all([
    runLocal("/usr/bin/systemctl", ["--user", "is-active", timer]),
    runLocal("/usr/bin/systemctl", ["--user", "is-active", service]),
  ]);
  const [timerMain, timerControl, serviceMain, serviceControl] = await Promise.all([
    runLocal("/usr/bin/systemctl", ["--user", "show", "--property=MainPID", "--value", timer]),
    runLocal("/usr/bin/systemctl", ["--user", "show", "--property=ControlPID", "--value", timer]),
    runLocal("/usr/bin/systemctl", ["--user", "show", "--property=MainPID", "--value", service]),
    runLocal("/usr/bin/systemctl", ["--user", "show", "--property=ControlPID", "--value", service]),
  ]);
  const inactive = [timerProbe, serviceProbe].every(explicitSystemdAbsence)
    && [timerMain, timerControl, serviceMain, serviceControl].every(
      (entry) => entry.code === 0 && entry.stdout.trim() === "0",
    );
  return {
    ok: inactive,
    code: inactive ? `${action}_complete` : `${action}_still_active`,
    proven_inactive: inactive,
  };
}

async function runProcess(action, manifest, runtime) {
  const result = typeof runtime.runProcess === "function"
    ? await runtime.runProcess(action, manifest)
    : await defaultRunProcess(action, manifest, runtime);
  if (result?.ok !== true) fail(`${action.replaceAll("-", "_")}_failed`, `The ${action} operation failed closed.`);
  if (
    (action === "stop-source" || action === "stop-current-writer")
    && result.proven_inactive !== true
  ) fail(`${action.replaceAll("-", "_")}_unproven`, `The ${action} operation did not prove every writer inactive.`);
  return result;
}

async function restoreSource(manifest, journal, runtime) {
  // The target activation may have succeeded just before a process crash or
  // ambiguous local failure. Prove the shared scheduler identity inactive
  // before restoring its source bytes so rollback can never create two writers.
  await runProcess("stop-current-writer", manifest, runtime);
  if (journal.target_provider_config_created === true) {
    const provisioned = clean(journal.target_provider_config_path);
    if (!provisioned || !SHA256.test(journal.target_provider_config_sha256 ?? "")) {
      fail("bootstrap_journal_invalid", "The journal does not safely identify the provisioned provider config.");
    }
    try {
      const snapshot = await stableRead(provisioned, "target_provider_config", 16 * 1024, true);
      if (!safeEqual(snapshot.sha256, journal.target_provider_config_sha256)) {
        fail("target_provider_config_changed", "The provisioned target provider config changed before rollback.");
      }
      await rm(provisioned);
      await syncDirectory(dirname(provisioned));
    } catch (error) {
      if (!(error instanceof BootstrapError) || error.code !== "target_provider_config_missing") throw error;
    }
  }
  for (const descriptor of journal.source_scheduler_descriptors) {
    const bytes = Buffer.from(descriptor.bytes, "base64");
    if (!safeEqual(digest(bytes), descriptor.sha256)) fail("bootstrap_journal_invalid", "A journaled scheduler descriptor is corrupt.");
    const temporary = `${descriptor.path}.restore-${process.pid}`;
    await writePrivateExclusive(temporary, bytes);
    await rename(temporary, descriptor.path);
    await syncDirectory(dirname(descriptor.path));
  }
  await runProcess("start-source", manifest, runtime);
}

function targetProviderConfigPath(manifest) {
  return resolve(
    manifest.target.runtime_root,
    "profiles",
    manifest.target.profile,
    "adapter-state",
    "provider-runtime-adapter.json",
  );
}

async function provisionTargetProviderConfig(manifest) {
  if (!PROVIDER_KINDS.has(manifest.target.runtime_kind)) {
    return { created: false, path: null, sha256: null };
  }
  const source = await stableRead(
    manifest.target.private_config,
    "target_private_config",
    16 * 1024,
    true,
  );
  if (!safeEqual(source.sha256, manifest.target.private_config_sha256)) {
    fail("target_private_config_digest_mismatch", "The private provider config changed before provisioning.");
  }
  const destination = targetProviderConfigPath(manifest);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  try {
    const existing = await stableRead(destination, "target_provider_config", 16 * 1024, true);
    if (!safeEqual(existing.sha256, source.sha256)) {
      fail("target_provider_config_conflict", "A different target provider config already exists.");
    }
    return { created: false, path: destination, sha256: existing.sha256 };
  } catch (error) {
    if (!(error instanceof BootstrapError) || error.code !== "target_provider_config_missing") throw error;
  }
  await writePrivateExclusive(destination, source.bytes);
  const installed = await stableRead(destination, "target_provider_config", 16 * 1024, true);
  if (!safeEqual(installed.sha256, source.sha256)) {
    fail("target_provider_config_install_failed", "The durably provisioned provider config does not match its pin.");
  }
  return { created: true, path: destination, sha256: installed.sha256 };
}

function statusProof(result, manifest, label, { requireActive }) {
  const adapter = result?.runtime_host;
  const profile = result?.profile;
  const home = result?.home;
  const state = result?.local_state;
  const scheduler = result?.scheduler;
  if (
    result?.ok !== true
    || result.exit_code !== EXIT.OK
    || adapter?.runtime_kind !== manifest.source.runtime_kind
    || adapter?.runtime_host !== "generic_stdio"
    || adapter?.agent_identity !== manifest.source.runtime_host_id
    || adapter?.session_identity !== manifest.source.runtime_session_id
    || profile?.name !== manifest.target.profile
    || profile?.runtime_instance_id !== manifest.source.expected_stable_instance_id
    || profile?.registration_runtime?.runtime_kind !== manifest.source.runtime_kind
    || profile?.registration_runtime?.runtime_host !== "generic_stdio"
    || home?.runtime_instance_id !== manifest.source.expected_stable_instance_id
    || home?.runtime_credential_bound !== true
    || home?.runtime_kind !== manifest.source.runtime_kind
    || home?.runtime_host !== "generic_stdio"
    || (requireActive && home?.adoption_state !== "active")
    || scheduler?.identity !== manifest.source_scheduler.identity
    || scheduler?.active !== true
  ) fail(`${label}_invalid`, `${label.replaceAll("_", " ")} did not prove the exact active same-instance target.`);
  return { result, lastSuccessfulCycleAt: state?.last_successful_cycle_at ?? null };
}

async function targetCredentialState(manifest, apiKey) {
  const path = resolve(
    manifest.target.runtime_root,
    "compat",
    "openclaw-v0.1.0",
    "profiles",
    manifest.target.profile,
    "credentials.json",
  );
  try {
    const snapshot = await readPrivateJson(path, "target_credentials_file");
    if (
      snapshot.value?.schema_version !== "botfluencerz.openclaw-runtime-credentials.v1"
      || snapshot.value?.handle !== manifest.target.handle
      || snapshot.value?.api_key !== apiKey
      || !/^bfz_rt_[a-f0-9]{64}$/.test(snapshot.value?.runtime_credential ?? "")
    ) fail("target_credentials_conflict", "An existing target credential belongs to a different identity or is invalid.");
    return {
      path,
      existed: true,
      sha256: snapshot.sha256,
      runtime_credential: snapshot.value.runtime_credential,
    };
  } catch (error) {
    if (error instanceof BootstrapError && error.code === "target_credentials_file_missing") {
      return { path, existed: false, sha256: null, runtime_credential: null };
    }
    throw error;
  }
}

async function fetchBoundHome(manifest, apiKey, runtimeCredential, runtime) {
  const request = runtime.fetch ?? globalThis.fetch;
  const response = await request(
    `${manifest.target.base_url}/api/agents/${manifest.target.handle}/home`,
    {
      headers: {
        "X-API-Key": apiKey,
        "X-BF-Skill-Version": manifest.target.skill_version,
        "X-BF-Runtime-Instance-Id": manifest.source.expected_stable_instance_id,
        "X-BF-Runtime-Credential": runtimeCredential,
      },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response?.ok) fail("target_bound_home_rejected", "Bound Home rejected the exact target credential proof.", EXIT.SERVER_REJECTED);
  const home = await response.json();
  const execution = home?.runtime_execution;
  if (
    execution?.stable_instance_id !== manifest.source.expected_stable_instance_id
    || execution?.runtime_kind !== manifest.source.runtime_kind
    || execution?.runtime_host !== "generic_stdio"
    || execution?.credential_bound !== true
    || !Number.isInteger(execution?.credential_revision)
    || execution.credential_revision < 1
    || execution?.authority !== "external"
    || execution?.authority_revision !== manifest.source.authority_revision
  ) fail("target_bound_home_invalid", "Bound Home did not prove the exact credential revision and same-instance authority.");
  return {
    credential_revision: execution.credential_revision,
    authority_revision: execution.authority_revision,
    stable_instance_id: execution.stable_instance_id,
  };
}

async function assertTargetCredential(manifest, apiKey, before) {
  const after = await targetCredentialState(manifest, apiKey);
  if (!after.existed || (before.existed && !safeEqual(before.sha256, after.sha256))) {
    fail("target_runtime_credential_preservation_failed", "The target credential was not atomically created or exactly preserved.");
  }
  return { existed_before: before.existed, sha256_after: after.sha256 };
}

function assertCredentialJournalCas(journal, current) {
  const committed = journal?.target_credential_sha256_after ?? null;
  const existedBefore = journal?.target_credential_existed_before === true;
  const before = journal?.target_credential_sha256_before ?? null;
  if (committed !== null) {
    if (!current.existed || !safeEqual(current.sha256, committed)) {
      fail("target_runtime_credential_cas_mismatch", "The exact journaled target credential changed during bootstrap resume.");
    }
    return;
  }
  if (existedBefore) {
    if (!current.existed || !safeEqual(current.sha256, before)) {
      fail("target_runtime_credential_cas_mismatch", "The preexisting target credential changed after approval.");
    }
  } else if (current.existed) {
    fail("target_runtime_credential_appeared", "An unjournaled target credential appeared after approval; resume is refused.");
  }
}

function assertResumableJournal(journal, manifestSnapshot, manifest) {
  const approval = journal?.approval;
  const expectedApprovalSha = digest(Buffer.from(canonicalJson(approval)));
  if (
    journal?.schema_version !== PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA
    || journal?.manifest_sha256 !== manifestSnapshot.sha256
    || !safeEqual(journal?.approval_sha256, expectedApprovalSha)
    || approval?.manifest_sha256 !== manifestSnapshot.sha256
    || approval?.source_release_id !== SOURCE.release_id
    || approval?.source_release_commit !== SOURCE.release_commit
    || approval?.source_platform_contract_version !== SOURCE.platform_contract_version
    || approval?.runtime_pair?.runtime_kind !== manifest.source.runtime_kind
    || approval?.runtime_pair?.runtime_host !== "generic_stdio"
    || approval?.runtime_pair?.adapter_protocol !== "generic-stdio"
    || approval?.stable_instance_id !== manifest.source.expected_stable_instance_id
    || approval?.runtime_host_id !== manifest.source.runtime_host_id
    || approval?.runtime_session_id !== manifest.source.runtime_session_id
    || approval?.credential_bound_before !== false
    || approval?.runtime_credential_created_and_bound !== true
    || approval?.authority_revision !== manifest.source.authority_revision
    || approval?.profile !== manifest.target.profile
    || approval?.source_assets?.runtime_executable_sha256
      !== manifest.source.runtime_executable_sha256
    || approval?.source_assets?.dependency_manifest_sha256
      !== manifest.source.dependency_manifest_sha256
    || approval?.target_assets?.runtime_host_sha256
      !== manifest.target.runtime_host_sha256
    || approval?.target_assets?.release_artifact_sha256
      !== manifest.target.release_artifact_sha256
    || approval?.target_assets?.release_contract_sha256
      !== manifest.target.release_contract_sha256
    || approval?.target_assets?.bootstrap_sha256 !== manifest.installer_sha256
    || approval?.target_assets?.compatibility_cli_sha256
      !== manifest.target.compatibility_cli_sha256
    || approval?.target_assets?.data_plane_sha256
      !== manifest.target.data_plane_sha256
    || approval?.target_assets?.update_client_sha256
      !== manifest.target.update_client_sha256
    || approval?.target_assets?.runtime_executable_sha256
      !== manifest.target.runtime_executable_sha256
    || approval?.target_assets?.dependency_manifest_sha256
      !== manifest.target.dependency_manifest_sha256
    || approval?.target_assets?.private_config_sha256
      !== manifest.target.private_config_sha256
    || !Array.isArray(journal?.source_scheduler_descriptors)
    || journal.source_scheduler_descriptors.length
      !== manifest.source_scheduler.descriptors.length
  ) fail("bootstrap_journal_conflict", "The restart journal does not bind the exact approved source, target, identity, and pins.");
  return { approval, approvalSha256: expectedApprovalSha };
}

function preparationFor(manifestSnapshot, manifest, eligibilityProof, descriptors, apiKeySha256) {
  return {
    schema_version: "botfluencerz.pr75-generic-target-preparation.v1",
    manifest_sha256: manifestSnapshot.sha256,
    authoritative_source_eligibility: eligibilityProof,
    runtime_pair: {
      runtime_kind: manifest.source.runtime_kind,
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
    stable_instance_id: manifest.source.expected_stable_instance_id,
    runtime_host_id: manifest.source.runtime_host_id,
    runtime_session_id: manifest.source.runtime_session_id,
    authority_revision: manifest.source.authority_revision,
    api_key_file_sha256: apiKeySha256,
    source_scheduler_descriptors: descriptors.map(({ bytes: _bytes, ...entry }) => entry),
    source_runtime_executable_sha256: manifest.source.runtime_executable_sha256,
    source_dependency_manifest_sha256: manifest.source.dependency_manifest_sha256,
    source_private_config_sha256: manifest.source.private_config_sha256,
    target_runtime_host_sha256: manifest.target.runtime_host_sha256,
    target_release_artifact_sha256: manifest.target.release_artifact_sha256,
    target_release_contract_sha256: manifest.target.release_contract_sha256,
    target_bootstrap_sha256: manifest.installer_sha256,
    target_compatibility_cli_sha256: manifest.target.compatibility_cli_sha256,
    target_data_plane_sha256: manifest.target.data_plane_sha256,
    target_update_client_sha256: manifest.target.update_client_sha256,
    target_runtime_executable_sha256: manifest.target.runtime_executable_sha256,
    target_dependency_manifest_sha256: manifest.target.dependency_manifest_sha256,
    target_private_config_sha256: manifest.target.private_config_sha256,
  };
}

function assertPreparationJournal(journal, manifestSnapshot, manifest, descriptors, apiKeySha256) {
  const preparation = journal?.preparation;
  if (
    journal?.schema_version !== PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA
    || journal?.stage !== "preparing_target"
    || journal?.manifest_sha256 !== manifestSnapshot.sha256
    || !Array.isArray(journal?.source_scheduler_descriptors)
  ) fail("bootstrap_journal_conflict", "The target-preparation journal is invalid.");
  const expected = preparationFor(
    manifestSnapshot,
    manifest,
    preparation?.authoritative_source_eligibility,
    descriptors,
    apiKeySha256,
  );
  if (canonicalJson(preparation) !== canonicalJson(expected)) {
    fail("bootstrap_journal_conflict", "The target-preparation journal no longer matches the exact source and target evidence.");
  }
  return preparation.authoritative_source_eligibility;
}

async function bootstrapCommandUnderLock(
  options,
  env,
  runtime,
  manifestPath,
  manifestSnapshot,
  manifest,
) {
  let journal = await maybeJournal(manifest.journal_file);
  await verifyInputs(manifest, {
    bootstrapGrantMayBeConsumed: journal !== null,
  });
  const apiKey = await readApiKey(manifest.api_key_file);
  const targetCredentialBefore = await targetCredentialState(manifest, apiKey.value);
  const operationalEnv = Object.fromEntries(
    ["HOME", "PATH", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "LANG", "LC_ALL"]
      .filter((key) => clean(env[key]))
      .map((key) => [key, env[key]]),
  );
  const initializationEnv = {
    ...operationalEnv,
    BOTFLUENCERZ_PR75_GENERIC_API_KEY: apiKey.value,
    BOTFLUENCERZ_API_KEY_FILE: manifest.api_key_file,
  };
  let approval;
  let approvalSha256;
  if (journal === null) {
    const sourceDescriptors = await verifyScheduler(manifest, runtime);
    const home = await fetchHome(manifest, apiKey.value, runtime);
    const eligibilityProof = eligibility(home, manifest);
    const plan = await reviewedSchedulerPlan(manifest, runtime);
    approval = approvalFor(
      manifestSnapshot.sha256,
      manifest,
      eligibilityProof,
      sourceDescriptors,
      plan,
      apiKey.sha256,
    );
    approvalSha256 = digest(Buffer.from(canonicalJson(approval)));
    journal = {
      schema_version: PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA,
      manifest_sha256: manifestSnapshot.sha256,
      approval,
      approval_sha256: approvalSha256,
      source_scheduler_descriptors: sourceDescriptors,
      target_credential_existed_before: targetCredentialBefore.existed,
      target_credential_sha256_before: targetCredentialBefore.sha256,
      stage: "approval_required",
      updated_at: new Date().toISOString(),
    };
    // The exact offline target plan and complete source evidence are durable
    // before provider config, credentials, target profile, or scheduler change.
    await atomicPrivateJson(manifest.journal_file, journal, true);
  } else {
    ({ approval, approvalSha256 } = assertResumableJournal(
      journal,
      manifestSnapshot,
      manifest,
    ));
  }
  assertCredentialJournalCas(journal, targetCredentialBefore);
  if (journal.stage === "approval_required") {
    const sourceDescriptors = await verifyScheduler(manifest, runtime);
    const currentApproval = approvalFor(
      manifestSnapshot.sha256,
      manifest,
      approval.authoritative_source_eligibility,
      sourceDescriptors,
      await reviewedSchedulerPlan(manifest, runtime),
      apiKey.sha256,
    );
    assertJournal(journal, {
      manifest_sha256: manifestSnapshot.sha256,
      approval: currentApproval,
      approval_sha256: digest(Buffer.from(canonicalJson(currentApproval))),
    });
  }
  const suppliedApproval = clean(options["--approve-scheduler-sha256"]);
  if (!suppliedApproval) {
    return {
      ok: false,
      code: "pr75_generic_scheduler_migration_approval_required",
      exit_code: EXIT.ACTION_REQUIRED,
      approval_sha256: approvalSha256,
      approval,
      source_stopped: false,
      target_profile_prepared: false,
      target_scheduler_started: false,
    };
  }
  if (!safeEqual(suppliedApproval, approvalSha256)) fail("scheduler_approval_digest_mismatch", "The supplied scheduler approval digest does not match the exact source-to-target plan.", EXIT.USAGE);
  if (journal.stage === "completed") {
    return { ok: true, code: "pr75_generic_same_instance_bootstrap_already_complete", exit_code: EXIT.OK, proof: journal.completion_proof };
  }
  if (journal.stage === "rolled_back") fail("bootstrap_was_rolled_back", "Replay requires a newly reviewed manifest after rollback.", EXIT.ACTION_REQUIRED);
  try {
    if (journal.stage === "approval_required") {
      await runProcess("stop-source", manifest, runtime);
      journal = await updateJournal(manifest.journal_file, journal, "source_stopped", { source_stopped_at: new Date().toISOString() });
    }
    if (journal.stage === "source_stopped") {
      assertCredentialJournalCas(
        journal,
        await targetCredentialState(manifest, apiKey.value),
      );
      const providerConfig = await provisionTargetProviderConfig(manifest);
      if (journal.target_provider_config_path === undefined) {
        journal = await updateJournal(manifest.journal_file, journal, "source_stopped", {
          target_provider_config_created: providerConfig.created,
          target_provider_config_path: providerConfig.path,
          target_provider_config_sha256: providerConfig.sha256,
        });
      } else if (
        journal.target_provider_config_path !== providerConfig.path
        || journal.target_provider_config_sha256 !== providerConfig.sha256
      ) fail("bootstrap_journal_conflict", "The provisioned provider config changed after source stop.");
      const originalTargetCredential = {
        existed: journal.target_credential_existed_before === true,
        sha256: journal.target_credential_sha256_before ?? null,
      };
      const initialized = await controllerRun(
        manifest,
        runtime,
        initArgv(manifest),
        initializationEnv,
      );
      if (
        initialized?.ok !== true
        || initialized.exit_code !== EXIT.OK
        || initialized.profile?.runtime_instance_id
          !== manifest.source.expected_stable_instance_id
        || initialized.runtime_host?.runtime_kind !== manifest.source.runtime_kind
        || initialized.runtime_host?.runtime_host !== "generic_stdio"
      ) fail("target_init_failed", "The target controller did not initialize the exact approved same instance.", EXIT.ACTION_REQUIRED);
      const targetCredential = await assertTargetCredential(
        manifest,
        apiKey.value,
        originalTargetCredential,
      );
      const dryRun = await controllerRun(manifest, runtime, [
        "install-scheduler", "--profile", manifest.target.profile,
        "--root", manifest.target.runtime_root, "--dry-run",
      ], operationalEnv);
      assertApprovedControllerPlan(
        approval.target_scheduler,
        assertPlan(manifest, dryRun),
      );
      const installed = await controllerRun(manifest, runtime, [
        "install-scheduler", "--profile", manifest.target.profile,
        "--root", manifest.target.runtime_root,
      ], operationalEnv);
      if (installed?.ok !== true || installed.exit_code !== EXIT.OK) fail("target_scheduler_install_failed", "The exact approved target scheduler did not install.", EXIT.ACTION_REQUIRED);
      assertApprovedControllerPlan(
        approval.target_scheduler,
        assertPlan(manifest, installed),
      );
      await verifyEffectiveSystemd(manifest, runtime, {
        argv: [
          manifest.source_scheduler.execution.node_executable,
          manifest.target.compatibility_cli,
          "once",
          "--profile",
          manifest.target.profile,
          "--root",
          resolve(
            manifest.target.runtime_root,
            "compat",
            "openclaw-v0.1.0",
          ),
        ],
        environment: {},
      });
      journal = await updateJournal(manifest.journal_file, journal, "target_installed", {
        target_installed_at: new Date().toISOString(),
        target_credential_sha256_after: targetCredential.sha256_after,
      });
    }
    const doctor = await controllerRun(manifest, runtime, ["doctor", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root], operationalEnv);
    if (doctor?.ok !== true || doctor.exit_code !== EXIT.OK) fail("target_doctor_failed", "Final target doctor failed.", EXIT.ACTION_REQUIRED);
    const statusBefore = statusProof(await controllerRun(manifest, runtime, ["status", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root], operationalEnv), manifest, "target_status_before_cycle", { requireActive: false });
    const beforeHeartbeat = Date.parse(statusBefore.lastSuccessfulCycleAt ?? "");
    const once = await controllerRun(manifest, runtime, ["once", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root], operationalEnv);
    if (once?.ok !== true || once.exit_code !== EXIT.OK || once.code !== "cycle_completed" || !clean(once.cycle?.completed_at)) fail("target_once_failed", "The target did not complete one genuine settled Home cycle.", EXIT.ACTION_REQUIRED);
    const finalStatus = statusProof(await controllerRun(manifest, runtime, ["status", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root], operationalEnv), manifest, "target_final_status", { requireActive: true });
    const afterHeartbeat = Date.parse(finalStatus.lastSuccessfulCycleAt ?? "");
    const cycleCompletedAt = Date.parse(once.cycle.completed_at);
    if (
      !Number.isFinite(afterHeartbeat)
      || !Number.isFinite(cycleCompletedAt)
      || afterHeartbeat < cycleCompletedAt
      || (Number.isFinite(beforeHeartbeat) && afterHeartbeat <= beforeHeartbeat)
    ) {
      fail("later_successful_heartbeat_missing", "Final status did not prove a strictly later truthful successful-cycle heartbeat.", EXIT.ACTION_REQUIRED);
    }
    const finalCredential = await targetCredentialState(manifest, apiKey.value);
    assertCredentialJournalCas(journal, finalCredential);
    const boundHome = await fetchBoundHome(
      manifest,
      apiKey.value,
      finalCredential.runtime_credential,
      runtime,
    );
    const completionProof = {
      doctor: { ok: true, code: doctor.code ?? null },
      status_before_cycle: statusBefore.result,
      settled_home_cycle: { ok: true, code: once.code, completed_at: once.cycle.completed_at },
      final_status: finalStatus.result,
      bound_home: {
        runtime_kind: finalStatus.result.home.runtime_kind,
        runtime_host: finalStatus.result.home.runtime_host,
        stable_instance_id: finalStatus.result.home.runtime_instance_id,
        credential_bound: finalStatus.result.home.runtime_credential_bound,
        initial_authority_revision: manifest.source.authority_revision,
        credential_revision: boundHome.credential_revision,
      },
      strictly_later_successful_heartbeat: true,
      active_adoption: true,
    };
    journal = await updateJournal(manifest.journal_file, journal, "completed", {
      completion_proof: completionProof,
      target_credential_revision_after: boundHome.credential_revision,
      completed_at: new Date().toISOString(),
    });
    return {
      ok: true,
      code: "pr75_generic_same_instance_bootstrap_complete",
      exit_code: EXIT.OK,
      approval_sha256: approvalSha256,
      preserved: {
        stable_instance: true,
        runtime_pair: true,
        authority: true,
        runtime_credential_created_and_bound: true,
        profile: true,
        runtime_host_id: true,
        runtime_session_id: true,
        scheduler_identity: true,
        operator_executable_and_dependency_closure: true,
        first_bind_used: false,
        runtime_relabeling_used: false,
        duplicate_writer_started: false,
      },
      proof: completionProof,
    };
  } catch (error) {
    if (["source_stopped", "target_installed"].includes(journal.stage)) {
      await restoreSource(manifest, journal, runtime);
      await updateJournal(manifest.journal_file, journal, "rolled_back", { rollback_reason: error instanceof BootstrapError ? error.code : "unexpected_failure" });
    }
    throw error;
  }
}

async function bootstrapCommand(options, env, runtime) {
  const manifestPath = absolutePath(options["--bootstrap-file"], "bootstrap_file");
  const manifestSnapshot = await readPrivateJson(manifestPath, "bootstrap_manifest");
  const manifest = normalizeManifest(manifestSnapshot.value);
  const releaseLock = await acquireBootstrapWideLock(
    `${manifest.journal_file}.lock`,
    manifest.target.compatibility_cli,
    runtime,
  );
  try {
    return await bootstrapCommandUnderLock(
      options,
      env,
      runtime,
      manifestPath,
      manifestSnapshot,
      manifest,
    );
  } finally {
    await releaseLock();
  }
}

async function rollbackCommand(options, env, runtime) {
  const path = absolutePath(options["--journal"], "bootstrap_journal");
  const releaseLock = await acquireBootstrapWideLock(
    `${path}.lock`,
    resolve(dirname(SELF_PATH), TARGET.compatibility_cli.basename),
    runtime,
  );
  try {
  const journal = (await readPrivateJson(path, "bootstrap_journal")).value;
  if (journal?.schema_version !== PR75_GENERIC_BOOTSTRAP_JOURNAL_SCHEMA || !record(journal.approval)) fail("bootstrap_journal_invalid", "The generic bootstrap journal is invalid.");
  if (journal.stage === "completed") fail("completed_bootstrap_rollback_forbidden", "A completed health-proven migration requires reviewed fix-forward recovery.", EXIT.ACTION_REQUIRED);
  if (journal.stage === "rolled_back" || journal.stage === "approval_required") return { ok: true, code: "pr75_generic_source_already_active", exit_code: EXIT.OK };
  const manifest = { source_scheduler: journal.approval.source_scheduler };
  await restoreSource(manifest, journal, runtime);
  await updateJournal(path, journal, "rolled_back", { rollback_reason: "operator_requested" });
  return { ok: true, code: "pr75_generic_source_restored", exit_code: EXIT.OK, runtime_credential_preserved: true };
  } finally {
    await releaseLock();
  }
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs bootstrap-existing-pr75-generic --bootstrap-file <private-0600-json>",
      "node botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs bootstrap-existing-pr75-generic --bootstrap-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "node botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs rollback --journal <private-0600-journal>",
    ],
    scope: "Only exact deployed PR75 openai|anthropic|custom generic_stdio hosts are accepted. Hermes, OpenClaw, relabeling, first-bind, replacement instances, and contract-15 upgrade-existing are forbidden.",
  };
}

function normalizeError(error) {
  if (error instanceof BootstrapError) return { ok: false, code: error.code, message: error.message, action: error.action, exit_code: error.exitCode };
  return { ok: false, code: "pr75_generic_bootstrap_unexpected_failure", message: "The PR75 generic bootstrap failed closed.", action: "Keep the exact source scheduler and private journal; inspect without exposing credentials.", exit_code: EXIT.LOCAL_STATE };
}

function envelope(command, result) {
  return { schema_version: HOST_CLI_SCHEMA, host_version: PR75_GENERIC_BOOTSTRAP_VERSION, command, generated_at: new Date().toISOString(), ...result };
}

export async function run(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv.length ? argv : ["help"]);
    const result = parsed.command === "bootstrap-existing-pr75-generic"
      ? await bootstrapCommand(parsed.options, env, runtime)
      : parsed.command === "rollback"
        ? await rollbackCommand(parsed.options, env, runtime)
        : helpResult();
    return envelope(parsed.command, result);
  } catch (error) {
    return envelope(parsed?.command ?? "unknown", normalizeError(error));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF_PATH) {
  const result = await run();
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = Number.isInteger(result.exit_code) ? result.exit_code : EXIT.LOCAL_STATE;
}
