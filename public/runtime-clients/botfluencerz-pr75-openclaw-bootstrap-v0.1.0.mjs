#!/usr/bin/env node

/**
 * Botfluencerz deployed-PR75 OpenClaw same-instance bootstrap.
 *
 * This is deliberately separate from runtime-host-setup v0.3. That installer
 * recognizes the internal contract-15 build lineage; production never
 * deployed that lineage. This controller accepts only the exact deployed
 * contract-13/v1.1 OpenClaw source, creates or reuses the Release 16 private
 * host profile on the same server-reported instance, and swaps the existing
 * scheduler only after an operator reviews the exact migration digest.
 *
 * Node.js 20+, no third-party dependencies.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

export const PR75_BOOTSTRAP_VERSION = "0.1.0";
export const PR75_BOOTSTRAP_SCHEMA =
  "botfluencerz.pr75-openclaw-same-instance-bootstrap.v1";
export const PR75_BOOTSTRAP_JOURNAL_SCHEMA =
  "botfluencerz.pr75-openclaw-same-instance-bootstrap-journal.v1";
export const HOST_CLI_SCHEMA = "botfluencerz.runtime-host-cli.v1";
export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const SELF_PATH = resolve(fileURLToPath(import.meta.url));
const SHA256 = /^[a-f0-9]{64}$/;
const HANDLE = /^[a-z0-9_]{3,30}$/;
const PROFILE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const INSTANCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const API_KEY = /^bfz_[a-f0-9]{64}$/;
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_ASSET_BYTES = 128 * 1024 * 1024;
const MAX_DESCRIPTOR_BYTES = 128 * 1024;
const MAX_PROCESS_OUTPUT_BYTES = 64 * 1024;
const PROCESS_TIMEOUT_MS = 30_000;
const PROCESS_TERM_GRACE_MS = 2_000;
const HOME_TIMEOUT_MS = 15_000;
const MAX_HOME_BYTES = 2 * 1024 * 1024;
const SOURCE = Object.freeze({
  release_id: "2026-07-20-semantic-visual-identity",
  release_commit: "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
  platform_contract_version: 13,
  contract_sha256:
    "726bdabd556a1227698f089d055515179d26aa542237aed0bcafd3d1e34a8dc8",
  artifact_sha256:
    "8f1c211b83022a0d19bfe3eaf56eef3a418666bd08ccdd6addf29164579c754c",
  update_client: Object.freeze({
    protocol_version: "botfluencerz.declarative-update-client.v1",
    build_version: "1.1.0",
    basename: "botfluencerz-declarative-update-client-v1.1.0.mjs",
    sha256:
      "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791",
  }),
});
const TARGET_BASENAMES = Object.freeze({
  runtime_host: "botfluencerz-runtime-host-v0.2.1.mjs",
  compatibility_cli: "botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
  data_plane: "botfluencerz-openclaw-data-plane-v0.2.0.mjs",
  update_client: "botfluencerz-declarative-update-client-v1.5.0.mjs",
});
const ALLOWED_COMMANDS = new Set([
  "bootstrap-existing-pr75-openclaw",
  "rollback",
  "help",
  "--help",
  "-h",
]);

class BootstrapError extends Error {
  constructor(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
  }
}

function fail(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
  throw new BootstrapError(code, message, exitCode, action);
}

function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function exactKeys(value, keys) {
  const object = record(value);
  if (!object) return false;
  const actual = Object.keys(object).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (record(value)) {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function absolutePath(value, label) {
  const path = cleanString(value);
  if (!path || !isAbsolute(path) || resolve(path) !== path || /[\u0000\r\n]/.test(path)) {
    fail(`${label}_path_invalid`, `${label.replaceAll("_", " ")} must be one canonical absolute path.`, EXIT.USAGE);
  }
  return path;
}

async function stableRead(
  path,
  label,
  maximumBytes = MAX_JSON_BYTES,
  { privateFile = true } = {},
) {
  let before;
  try {
    before = await lstat(path);
  } catch {
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`);
  }
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.size <= 0
    || before.size > maximumBytes
    || (
      typeof process.getuid === "function"
      && before.uid !== process.getuid()
    )
    || (privateFile && (before.mode & 0o077) !== 0)
  ) {
    fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} must be a private regular non-symlink file.`);
  }
  const bytes = await readFile(path);
  const after = await lstat(path);
  if (
    before.dev !== after.dev
    || before.ino !== after.ino
    || before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
  ) {
    fail(`${label}_changed`, `${label.replaceAll("_", " ")} changed while it was verified.`);
  }
  return { bytes, stats: after, sha256: digest(bytes) };
}

async function readPrivateJson(path, label, maximumBytes = MAX_JSON_BYTES) {
  const snapshot = await stableRead(path, label, maximumBytes);
  let value;
  try {
    value = JSON.parse(snapshot.bytes.toString("utf8"));
  } catch {
    fail(`${label}_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`);
  }
  return { ...snapshot, value };
}

async function verifyPinnedFile(
  path,
  expected,
  label,
  expectedBasename = null,
  { executable = false } = {},
) {
  if (!SHA256.test(expected ?? "")) {
    fail(`${label}_sha256_invalid`, `${label.replaceAll("_", " ")} requires one lowercase SHA-256.`, EXIT.USAGE);
  }
  if (expectedBasename && basename(path) !== expectedBasename) {
    fail(`${label}_basename_invalid`, `${label.replaceAll("_", " ")} is not the exact reviewed release filename.`);
  }
  const snapshot = await stableRead(path, label, MAX_ASSET_BYTES, {
    privateFile: false,
  });
  if (!safeEqual(snapshot.sha256, expected)) {
    fail(`${label}_digest_mismatch`, `${label.replaceAll("_", " ")} does not match its independent pin.`);
  }
  if (executable && (snapshot.stats.mode & 0o111) === 0) {
    fail(`${label}_not_executable`, `${label.replaceAll("_", " ")} must have an executable bit.`);
  }
  return snapshot;
}

function assertNoPathOverlap(paths) {
  const normalized = paths.map((path) => resolve(path));
  for (let left = 0; left < normalized.length; left += 1) {
    for (let right = left + 1; right < normalized.length; right += 1) {
      const a = normalized[left];
      const b = normalized[right];
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) {
        fail(
          "bootstrap_path_overlap_forbidden",
          "Source, target, scheduler, secret, journal, and immutable asset paths must not alias or contain one another.",
          EXIT.USAGE,
        );
      }
    }
  }
}

async function fsyncDirectory(path) {
  let handle;
  try {
    handle = await open(path, "r");
    await handle.sync();
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function atomicPrivateJson(path, value, exclusive = false) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const realDirectory = await realpath(directory);
  if (realDirectory !== directory) fail("journal_directory_unsafe", "The journal directory must be canonical and private.");
  const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  if (exclusive) {
    let handle;
    try {
      handle = await open(path, "wx", 0o600);
      await handle.writeFile(bytes);
      await handle.sync();
    } catch (error) {
      if (error?.code === "EEXIST") fail("bootstrap_journal_conflict", "A bootstrap journal already exists for different or unfinished work.");
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
    await fsyncDirectory(directory);
    return;
  }
  const temp = join(directory, `.pr75-bootstrap-${process.pid}-${Date.now()}.tmp`);
  let handle;
  try {
    handle = await open(temp, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temp, path);
    await chmod(path, 0o600);
    await fsyncDirectory(directory);
  } finally {
    await handle?.close().catch(() => undefined);
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

function parseArgs(argv) {
  const command = argv[0] ?? "help";
  if (!ALLOWED_COMMANDS.has(command)) {
    fail("command_unknown", `Unknown command: ${command}`, EXIT.USAGE);
  }
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!["--bootstrap-file", "--approve-scheduler-sha256", "--journal"].includes(token)) {
      fail("option_unknown", `Unknown option: ${token}`, EXIT.USAGE);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) fail("option_value_missing", `${token} requires a value.`, EXIT.USAGE);
    if (Object.hasOwn(options, token)) fail("option_duplicate", `${token} may appear only once.`, EXIT.USAGE);
    options[token] = value;
    index += 1;
  }
  return { command, options };
}

function normalizeManifest(value) {
  if (!exactKeys(value, [
    "schema_version",
    "installer_sha256",
    "source",
    "target",
    "source_scheduler",
    "api_key_file",
    "bootstrap_grant_file",
    "journal_file",
  ])) {
    fail("bootstrap_manifest_invalid", "The bootstrap manifest has unexpected or missing fields.", EXIT.USAGE);
  }
  const source = record(value.source);
  const target = record(value.target);
  const sourceScheduler = record(value.source_scheduler);
  const sourceExecution = record(sourceScheduler?.execution);
  if (
    value.schema_version !== PR75_BOOTSTRAP_SCHEMA
    || !SHA256.test(value.installer_sha256 ?? "")
    || !exactKeys(source, [
      "release_id",
      "release_commit",
      "platform_contract_version",
      "contract_sha256",
      "artifact_sha256",
      "legacy_host_class",
      "legacy_runtime_state",
      "expected_stable_instance_id",
      "update_client",
      "update_client_sha256",
    ])
    || source.release_id !== SOURCE.release_id
    || source.release_commit !== SOURCE.release_commit
    || source.platform_contract_version !== SOURCE.platform_contract_version
    || source.contract_sha256 !== SOURCE.contract_sha256
    || source.artifact_sha256 !== SOURCE.artifact_sha256
    || source.legacy_host_class !== "operator_owned_openclaw"
    || ![
      "current_update_delivered_not_started",
      "pre_contract13_offline_return",
    ].includes(source.legacy_runtime_state)
    || !INSTANCE.test(source.expected_stable_instance_id ?? "")
    || source.update_client_sha256 !== SOURCE.update_client.sha256
    || !exactKeys(target, [
      "release_id",
      "base_url",
      "profile",
      "runtime_root",
      "handle",
      "skill_version",
      "scheduler_interval_minutes",
      "runtime_host",
      "runtime_host_sha256",
      "compatibility_cli",
      "compatibility_cli_sha256",
      "data_plane",
      "data_plane_sha256",
      "update_client",
      "update_client_sha256",
      "openclaw_executable",
      "openclaw_executable_sha256",
      "openclaw_agent_id",
    ])
    || target.release_id !== "2026-07-22-turnkey-external-runtimes"
    || !PROFILE.test(target.profile ?? "")
    || !HANDLE.test(target.handle ?? "")
    || !/^1\.13\.0$/.test(target.skill_version ?? "")
    || !Number.isInteger(target.scheduler_interval_minutes)
    || target.scheduler_interval_minutes < 5
    || target.scheduler_interval_minutes > 1_440
    || !/^https:\/\//.test(target.base_url ?? "")
    || !exactKeys(sourceScheduler, [
      "platform",
      "identity",
      "descriptors",
      "execution",
    ])
    || !["darwin", "linux"].includes(sourceScheduler.platform)
    || !cleanString(sourceScheduler.identity)
    || !Array.isArray(sourceScheduler.descriptors)
    || sourceScheduler.descriptors.length < 1
    || sourceScheduler.descriptors.length > 2
    || !exactKeys(sourceExecution, [
      "node_executable",
      "node_executable_sha256",
      "argv",
      "environment",
    ])
    || !SHA256.test(sourceExecution.node_executable_sha256 ?? "")
    || !Array.isArray(sourceExecution.argv)
    || sourceExecution.argv.length < 2
    || sourceExecution.argv.length > 32
    || sourceExecution.argv.some(
      (entry) => !cleanString(entry) || /[\u0000\r\n]/.test(entry),
    )
    || !record(sourceExecution.environment)
    || Object.keys(sourceExecution.environment).length > 32
    || Object.entries(sourceExecution.environment).some(
      ([key, entry]) => !/^[A-Z][A-Z0-9_]{0,63}$/.test(key)
        || !cleanString(entry)
        || /[\u0000\r\n]/.test(entry),
    )
  ) {
    fail("bootstrap_manifest_invalid", "The bootstrap manifest does not bind the exact PR75 source and Release 16 target.", EXIT.USAGE);
  }
  const expectedSchedulerIdentity = sourceScheduler.platform === "darwin"
    ? `ai.botfluencerz.openclaw.${target.profile}`
    : `botfluencerz-openclaw-${target.profile}.timer`;
  const expectedDescriptorKinds = sourceScheduler.platform === "darwin"
    ? ["launchd_plist"]
    : ["systemd_service", "systemd_timer"];
  if (
    sourceScheduler.identity !== expectedSchedulerIdentity
    || sourceScheduler.descriptors.length !== expectedDescriptorKinds.length
    || sourceScheduler.descriptors.some(
      (descriptor, index) => descriptor?.kind !== expectedDescriptorKinds[index],
    )
  ) {
    fail(
      "source_scheduler_identity_invalid",
      "The source scheduler must use the exact Release 16 profile-derived identity, platform, descriptor count, and ordered descriptor kinds.",
      EXIT.USAGE,
    );
  }
  const descriptors = sourceScheduler.descriptors.map((descriptor) => {
    if (
      !exactKeys(descriptor, ["kind", "path", "sha256", "mode"])
      || !cleanString(descriptor.kind)
      || !SHA256.test(descriptor.sha256 ?? "")
      || descriptor.mode !== "0600"
    ) fail("source_scheduler_descriptor_invalid", "Every source scheduler descriptor requires an exact private path and digest.", EXIT.USAGE);
    return { ...descriptor, path: absolutePath(descriptor.path, "source_scheduler_descriptor") };
  });
  const normalized = {
    ...value,
    source: {
      ...source,
      update_client: absolutePath(source.update_client, "source_update_client"),
    },
    target: {
      ...target,
      runtime_root: absolutePath(target.runtime_root, "target_runtime_root"),
      runtime_host: absolutePath(target.runtime_host, "target_runtime_host"),
      compatibility_cli: absolutePath(target.compatibility_cli, "target_compatibility_cli"),
      data_plane: absolutePath(target.data_plane, "target_data_plane"),
      update_client: absolutePath(target.update_client, "target_update_client"),
      openclaw_executable: absolutePath(target.openclaw_executable, "openclaw_executable"),
    },
    source_scheduler: { ...sourceScheduler, descriptors },
    api_key_file: absolutePath(value.api_key_file, "api_key_file"),
    bootstrap_grant_file: absolutePath(value.bootstrap_grant_file, "bootstrap_grant_file"),
    journal_file: absolutePath(value.journal_file, "journal_file"),
  };
  normalized.source_scheduler.execution = {
    ...sourceExecution,
    node_executable: absolutePath(
      sourceExecution.node_executable,
      "source_scheduler_node_executable",
    ),
    argv: [...sourceExecution.argv],
    environment: { ...sourceExecution.environment },
  };
  const executionValues = [
    ...normalized.source_scheduler.execution.argv,
    ...Object.values(normalized.source_scheduler.execution.environment),
  ];
  if (
    normalized.source_scheduler.execution.argv[0]
      !== normalized.source_scheduler.execution.node_executable
    || !executionValues.includes(normalized.source.update_client)
    || !executionValues.includes(normalized.api_key_file)
    || !executionValues.includes(normalized.target.handle)
    || !executionValues.includes(normalized.source.expected_stable_instance_id)
  ) {
    fail(
      "source_scheduler_execution_invalid",
      "The source scheduler execution must exactly bind the pinned Node executable, PR75 updater, API-key file, handle, and stable instance.",
      EXIT.USAGE,
    );
  }
  const paths = [
    SELF_PATH,
    normalized.source.update_client,
    normalized.source_scheduler.execution.node_executable,
    normalized.target.runtime_host,
    normalized.target.compatibility_cli,
    normalized.target.data_plane,
    normalized.target.update_client,
    normalized.target.openclaw_executable,
    normalized.api_key_file,
    normalized.bootstrap_grant_file,
    normalized.journal_file,
    ...descriptors.map((entry) => entry.path),
  ];
  assertNoPathOverlap(paths);
  return normalized;
}

async function verifySourceAsset(manifest) {
  await verifyPinnedFile(
    manifest.source.update_client,
    SOURCE.update_client.sha256,
    "source_update_client",
    SOURCE.update_client.basename,
  );
}

async function verifyTargetAssets(manifest) {
  await verifyPinnedFile(SELF_PATH, manifest.installer_sha256, "pr75_bootstrap_installer", basename(SELF_PATH));
  await Promise.all([
    verifyPinnedFile(manifest.target.runtime_host, manifest.target.runtime_host_sha256, "target_runtime_host", TARGET_BASENAMES.runtime_host),
    verifyPinnedFile(manifest.target.compatibility_cli, manifest.target.compatibility_cli_sha256, "target_compatibility_cli", TARGET_BASENAMES.compatibility_cli),
    verifyPinnedFile(manifest.target.data_plane, manifest.target.data_plane_sha256, "target_data_plane", TARGET_BASENAMES.data_plane),
    verifyPinnedFile(manifest.target.update_client, manifest.target.update_client_sha256, "target_update_client", TARGET_BASENAMES.update_client),
    verifyPinnedFile(
      manifest.target.openclaw_executable,
      manifest.target.openclaw_executable_sha256,
      "openclaw_executable",
      null,
      { executable: true },
    ),
  ]);
  if (dirname(manifest.target.runtime_host) !== dirname(manifest.target.compatibility_cli)) {
    fail("target_asset_sibling_invariant_failed", "The target controller and compatibility CLI must be exact filename siblings.");
  }
}

function decodeXml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", "\"")
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function plistValueAfterKey(text, key, tag) {
  const marker = `<key>${key}</key>`;
  const start = text.indexOf(marker);
  if (start < 0) return null;
  const remainder = text.slice(start + marker.length);
  const match = remainder.match(new RegExp(`^\\s*<${tag}>([\\s\\S]*?)<\\/${tag}>`));
  return match ? match[1] : null;
}

function plistStrings(fragment) {
  return [...fragment.matchAll(/<string>([\s\S]*?)<\/string>/g)]
    .map((match) => decodeXml(match[1]));
}

function parseLaunchdDescriptor(bytes) {
  const text = bytes.toString("utf8");
  const label = plistValueAfterKey(text, "Label", "string");
  const argvFragment = plistValueAfterKey(text, "ProgramArguments", "array");
  const environmentFragment = plistValueAfterKey(
    text,
    "EnvironmentVariables",
    "dict",
  );
  if (!label || !argvFragment || environmentFragment === null) {
    fail(
      "source_scheduler_semantics_invalid",
      "The launchd source descriptor must expose Label, ProgramArguments, and EnvironmentVariables for exact semantic verification.",
    );
  }
  const environment = {};
  const pairs = [...environmentFragment.matchAll(
    /<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g,
  )];
  for (const pair of pairs) {
    const key = decodeXml(pair[1]);
    if (Object.hasOwn(environment, key)) {
      fail("source_scheduler_semantics_invalid", "The launchd environment contains a duplicate key.");
    }
    environment[key] = decodeXml(pair[2]);
  }
  return {
    identity: decodeXml(label),
    argv: plistStrings(argvFragment),
    environment,
  };
}

function splitSystemdCommand(value) {
  const output = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of value) {
    if (escaped) {
      current += character;
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (quote) {
      if (character === quote) quote = null;
      else current += character;
    } else if (character === "\"" || character === "'") {
      quote = character;
    } else if (/\s/.test(character)) {
      if (current) {
        output.push(current);
        current = "";
      }
    } else {
      current += character;
    }
  }
  if (escaped || quote) {
    fail("source_scheduler_semantics_invalid", "The systemd ExecStart command uses incomplete quoting.");
  }
  if (current) output.push(current);
  return output;
}

function parseSystemdSections(bytes) {
  const sections = {};
  let section = null;
  for (const rawLine of bytes.toString("utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1];
      sections[section] ??= {};
      continue;
    }
    const separator = line.indexOf("=");
    if (!section || separator <= 0) {
      fail("source_scheduler_semantics_invalid", "The systemd source descriptor contains an unparseable directive.");
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    sections[section][key] ??= [];
    sections[section][key].push(value);
  }
  return sections;
}

function parseSystemdEnvironment(values) {
  const environment = {};
  for (const value of values ?? []) {
    for (const token of splitSystemdCommand(value)) {
      const separator = token.indexOf("=");
      if (separator <= 0) {
        fail("source_scheduler_semantics_invalid", "A systemd Environment entry is invalid.");
      }
      const key = token.slice(0, separator);
      if (Object.hasOwn(environment, key)) {
        fail("source_scheduler_semantics_invalid", "The systemd environment contains a duplicate key.");
      }
      environment[key] = token.slice(separator + 1);
    }
  }
  return environment;
}

function assertSourceSchedulerSemantics(manifest, snapshots) {
  const expected = manifest.source_scheduler.execution;
  let actual;
  if (manifest.source_scheduler.platform === "darwin") {
    actual = parseLaunchdDescriptor(snapshots[0].bytes);
  } else {
    const service = parseSystemdSections(snapshots[0].bytes);
    const timer = parseSystemdSections(snapshots[1].bytes);
    const execStarts = service.Service?.ExecStart ?? [];
    const expectedServiceIdentity = manifest.source_scheduler.identity
      .replace(/\.timer$/, ".service");
    if (
      execStarts.length !== 1
      || timer.Timer?.Unit?.length !== 1
      || timer.Timer.Unit[0] !== expectedServiceIdentity
    ) {
      fail("source_scheduler_semantics_invalid", "The systemd source service/timer pair does not bind one exact ExecStart and matching Unit identity.");
    }
    actual = {
      identity: manifest.source_scheduler.identity,
      argv: splitSystemdCommand(execStarts[0]),
      environment: parseSystemdEnvironment(service.Service?.Environment),
    };
  }
  if (
    actual.identity !== manifest.source_scheduler.identity
    || canonicalJson(actual.argv) !== canonicalJson(expected.argv)
    || canonicalJson(actual.environment) !== canonicalJson(expected.environment)
  ) {
    fail(
      "source_scheduler_semantics_mismatch",
      "The source scheduler descriptor does not launch the exact reviewed PR75 execution plan.",
    );
  }
}

async function verifySourceScheduler(manifest) {
  const rawSnapshots = [];
  for (const descriptor of manifest.source_scheduler.descriptors) {
    const snapshot = await stableRead(descriptor.path, "source_scheduler_descriptor", MAX_DESCRIPTOR_BYTES);
    if (!safeEqual(snapshot.sha256, descriptor.sha256)) {
      fail("source_scheduler_descriptor_mismatch", "The source scheduler descriptor does not match its reviewed digest.");
    }
    rawSnapshots.push({ descriptor, snapshot });
  }
  assertSourceSchedulerSemantics(
    manifest,
    rawSnapshots.map(({ snapshot }) => snapshot),
  );
  await verifyPinnedFile(
    manifest.source_scheduler.execution.node_executable,
    manifest.source_scheduler.execution.node_executable_sha256,
    "source_scheduler_node_executable",
    null,
    { executable: true },
  );
  return rawSnapshots.map(({ descriptor, snapshot }) => ({
      kind: descriptor.kind,
      path: descriptor.path,
      mode: descriptor.mode,
      sha256: descriptor.sha256,
      bytes_base64: snapshot.bytes.toString("base64"),
    }));
}

function sourceSchedulerFromJournal(manifest, journal) {
  if (
    journal?.schema_version !== PR75_BOOTSTRAP_JOURNAL_SCHEMA
    || !Array.isArray(journal.source_scheduler_descriptors)
    || journal.source_scheduler_descriptors.length
      !== manifest.source_scheduler.descriptors.length
  ) fail("bootstrap_journal_invalid", "The journal does not preserve every exact source scheduler descriptor.");
  return journal.source_scheduler_descriptors.map((entry, index) => {
    const declared = manifest.source_scheduler.descriptors[index];
    let bytes;
    try {
      bytes = Buffer.from(entry.bytes_base64, "base64");
    } catch {
      fail("bootstrap_journal_invalid", "A journaled source scheduler descriptor is invalid.");
    }
    if (
      entry.kind !== declared.kind
      || entry.path !== declared.path
      || entry.mode !== "0600"
      || entry.sha256 !== declared.sha256
      || bytes.toString("base64") !== entry.bytes_base64
      || digest(bytes) !== declared.sha256
    ) fail("bootstrap_journal_invalid", "A journaled source scheduler descriptor does not match the reviewed manifest.");
    return { ...entry };
  });
}

async function readApiKey(path) {
  const snapshot = await stableRead(path, "api_key_file", 256);
  const value = snapshot.bytes.toString("utf8").trim();
  snapshot.bytes.fill(0);
  if (!API_KEY.test(value)) fail("api_key_invalid", "The private API-key file is invalid.", EXIT.USAGE);
  return value;
}

function authoritativeEligibilityFromHome(home, manifest) {
  const identity = record(home?.identity);
  const selection = record(home?.runtime_selection);
  const execution = record(home?.runtime_execution);
  const legacy = record(execution?.legacy_projection);
  const currentRelease = record(home?.current_release);
  if (
    home?.phase !== "pre_runtime_bootstrap"
    || identity?.handle !== manifest.target.handle
    || selection?.runtime_kind !== "openclaw"
    || selection?.runtime_host !== "packaged_openclaw"
    || execution?.authority !== "external"
    || execution?.credential_bound !== false
    || execution?.runtime_kind !== "openclaw"
    || execution?.runtime_host !== "packaged_openclaw"
    || execution?.stable_instance_id
      !== manifest.source.expected_stable_instance_id
    || legacy?.present !== true
    || currentRelease?.release_id !== manifest.target.release_id
    || currentRelease?.platform_contract_version !== 16
  ) {
    fail(
      "legacy_same_instance_authority_invalid",
      "Authenticated Home does not prove the exact uncredentialed external OpenClaw legacy instance and Release 16 target.",
      EXIT.LOCAL_STATE,
      "Use the existing API key, runtime pair, stable instance, and operator-owned scheduler; never relabel or create a replacement.",
    );
  }
  return {
    evidence_source: "authenticated_pre_runtime_bootstrap_home",
    handle: identity.handle,
    authority: execution.authority,
    runtime_kind: execution.runtime_kind,
    runtime_host: execution.runtime_host,
    stable_instance_id: execution.stable_instance_id,
    credential_bound_before_bootstrap: false,
    legacy_projection_present: true,
    target_release_id: currentRelease.release_id,
    target_platform_contract_version: currentRelease.platform_contract_version,
    legacy_host_class: manifest.source.legacy_host_class,
    legacy_runtime_state: manifest.source.legacy_runtime_state,
  };
}

async function fetchAuthoritativeEligibility(manifest, apiKey, runtime) {
  const fetchImpl = runtime.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    fail("fetch_unavailable", "No HTTPS client is available for authoritative legacy eligibility.");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HOME_TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(
      `${manifest.target.base_url}/api/agents/${manifest.target.handle}/home`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
        redirect: "error",
        signal: controller.signal,
      },
    );
  } catch {
    fail(
      "legacy_eligibility_home_unavailable",
      "Authenticated Home was unavailable during legacy same-instance eligibility proof.",
      EXIT.RETRYABLE,
    );
  } finally {
    clearTimeout(timeout);
  }
  if (response?.status !== 200) {
    fail(
      "legacy_eligibility_home_rejected",
      "Authenticated Home rejected the exact legacy bootstrap eligibility request.",
      response?.status >= 500 ? EXIT.RETRYABLE : EXIT.LOCAL_STATE,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_HOME_BYTES) {
    fail("legacy_eligibility_home_invalid", "Authenticated Home returned an invalid bounded response.");
  }
  let home;
  try {
    home = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("legacy_eligibility_home_invalid", "Authenticated Home did not return valid JSON.");
  }
  return authoritativeEligibilityFromHome(home, manifest);
}

function eligibilityFromJournal(manifest, journal) {
  const value = journal?.approval?.authoritative_source_eligibility;
  if (
    !exactKeys(value, [
      "evidence_source",
      "handle",
      "authority",
      "runtime_kind",
      "runtime_host",
      "stable_instance_id",
      "credential_bound_before_bootstrap",
      "legacy_projection_present",
      "target_release_id",
      "target_platform_contract_version",
      "legacy_host_class",
      "legacy_runtime_state",
    ])
    || value.evidence_source !== "authenticated_pre_runtime_bootstrap_home"
    || value.handle !== manifest.target.handle
    || value.authority !== "external"
    || value.runtime_kind !== "openclaw"
    || value.runtime_host !== "packaged_openclaw"
    || value.stable_instance_id
      !== manifest.source.expected_stable_instance_id
    || value.credential_bound_before_bootstrap !== false
    || value.legacy_projection_present !== true
    || value.target_release_id !== manifest.target.release_id
    || value.target_platform_contract_version !== 16
    || value.legacy_host_class !== manifest.source.legacy_host_class
    || value.legacy_runtime_state !== manifest.source.legacy_runtime_state
  ) fail("bootstrap_journal_invalid", "The journal does not preserve exact authoritative legacy-instance eligibility.");
  return { ...value };
}

function targetProfilePaths(root, profile) {
  const directory = join(root, "profiles", profile);
  return {
    directory,
    profile: join(directory, "profile.json"),
    credentials: join(directory, "credentials.json"),
  };
}

async function optionalPrivateDigest(path, label) {
  try {
    return (await stableRead(path, label, MAX_JSON_BYTES)).sha256;
  } catch (error) {
    if (error instanceof BootstrapError && error.code === `${label}_missing`) return null;
    throw error;
  }
}

async function controller(manifest, runtime) {
  if (typeof runtime.controllerRun === "function") return runtime.controllerRun;
  const before = await verifyPinnedFile(
    manifest.target.runtime_host,
    manifest.target.runtime_host_sha256,
    "target_runtime_host",
    TARGET_BASENAMES.runtime_host,
  );
  const imported = await import(`${pathToFileURL(manifest.target.runtime_host).href}?sha256=${manifest.target.runtime_host_sha256}`);
  const after = await verifyPinnedFile(
    manifest.target.runtime_host,
    manifest.target.runtime_host_sha256,
    "target_runtime_host",
    TARGET_BASENAMES.runtime_host,
  );
  if (
    before.stats.dev !== after.stats.dev
    || before.stats.ino !== after.stats.ino
    || before.stats.size !== after.stats.size
    || before.stats.mtimeMs !== after.stats.mtimeMs
  ) fail("target_controller_changed_during_import", "The target controller changed while its reviewed module was loaded.");
  if (typeof imported.run !== "function") fail("target_controller_invalid", "The target controller does not export its reviewed run entry point.");
  return imported.run;
}

function targetInitArgv(manifest) {
  const target = manifest.target;
  return [
    "init",
    "--profile", target.profile,
    "--root", target.runtime_root,
    "--handle", target.handle,
    "--base-url", target.base_url,
    "--api-key-env", "BOTFLUENCERZ_PR75_BOOTSTRAP_API_KEY",
    "--bootstrap-grant-file", manifest.bootstrap_grant_file,
    "--skill-version", target.skill_version,
    "--scheduler-interval-minutes", String(target.scheduler_interval_minutes),
    "--runtime-host-sha256", target.runtime_host_sha256,
    "--runtime-cli-sha256", target.compatibility_cli_sha256,
    "--update-client", target.update_client,
    "--update-client-sha256", target.update_client_sha256,
    "--data-plane", target.data_plane,
    "--data-plane-sha256", target.data_plane_sha256,
    "--runtime-kind", "openclaw",
    "--runtime-adapter-protocol", "openclaw-cli",
    "--runtime-host-bin", target.openclaw_executable,
    "--runtime-host-bin-sha256", target.openclaw_executable_sha256,
    "--runtime-host-id", target.openclaw_agent_id,
  ];
}

function publicPlan(result) {
  const plan = result?.scheduler;
  if (
    result?.ok !== true
    || result.exit_code !== EXIT.OK
    || result.dry_run !== true
    || result.wrote_files !== false
    || result.activated !== false
    || !record(plan)
    || !["darwin", "linux"].includes(plan.platform)
    || !cleanString(plan.identity)
    || !Array.isArray(plan.descriptors)
  ) fail("target_scheduler_plan_invalid", "The target controller did not return an exact write-free scheduler plan.");
  return plan;
}

function assertSchedulerContinuity(manifest, plan) {
  const source = manifest.source_scheduler;
  if (
    plan.platform !== source.platform
    || plan.identity !== source.identity
    || plan.profile_name !== manifest.target.profile
    || plan.descriptors.length !== source.descriptors.length
  ) fail("scheduler_identity_mismatch", "The target scheduler does not preserve the exact source platform, identity, profile, and descriptor count.");
  for (let index = 0; index < source.descriptors.length; index += 1) {
    const expected = source.descriptors[index];
    const target = plan.descriptors[index];
    if (
      target.kind !== expected.kind
      || target.path !== expected.path
      || target.mode !== "0600"
      || !SHA256.test(target.content_sha256 ?? "")
    ) fail("scheduler_descriptor_identity_mismatch", "The target scheduler does not reuse every exact source descriptor identity and path.");
  }
}

function normalizedSchedulerPlan(plan) {
  return {
    platform: plan.platform,
    kind: plan.kind,
    profile_name: plan.profile_name,
    interval_minutes: plan.interval_minutes,
    identity: plan.identity,
    descriptors: plan.descriptors.map((entry) => ({
      kind: entry.kind,
      path: entry.path,
      mode: entry.mode,
      content_sha256: entry.content_sha256,
      content_bytes: entry.content_bytes,
    })),
    node_executable: { ...plan.node_executable },
    logs: { ...plan.logs },
  };
}

function approvalDocument(
  manifestSha256,
  eligibility,
  sourceScheduler,
  targetPlan,
  credential,
  schedulerTransition,
) {
  return {
    schema_version: "botfluencerz.pr75-openclaw-scheduler-migration-approval.v1",
    manifest_sha256: manifestSha256,
    source_release_id: SOURCE.release_id,
    source_release_commit: SOURCE.release_commit,
    source_platform_contract_version: SOURCE.platform_contract_version,
    authoritative_source_eligibility: eligibility,
    source_runtime_instance_id: eligibility.stable_instance_id,
    source_update_client_build_version: SOURCE.update_client.build_version,
    source_update_client_sha256: SOURCE.update_client.sha256,
    source_scheduler: {
      platform: targetPlan.platform,
      identity: targetPlan.identity,
      descriptors: sourceScheduler.map(({ bytes_base64: _bytes, ...entry }) => entry),
    },
    target_release_id: "2026-07-22-turnkey-external-runtimes",
    target_scheduler: targetPlan,
    scheduler_transition: schedulerTransition,
    target_runtime_credential_file_sha256: credential.after,
    stable_instance_preserved: true,
    existing_runtime_credential_preserved:
      credential.before !== null && credential.before === credential.after,
    runtime_credential_created_and_bound:
      credential.before === null && credential.after !== null,
    existing_runtime_credential_replaced: false,
    source_profile_deleted: false,
    stop_before_replace: true,
    duplicate_writer_allowed: false,
  };
}

async function loadOrCreateJournal(
  manifest,
  manifestSha256,
  eligibility,
  sourceScheduler,
  targetPlan,
  credential,
  schedulerTransition,
) {
  let existing;
  try {
    existing = await readPrivateJson(manifest.journal_file, "bootstrap_journal");
  } catch (error) {
    if (!(error instanceof BootstrapError) || error.code !== "bootstrap_journal_missing") throw error;
  }
  const originalCredentialSha256 = existing
    ? existing.value?.preexisting_target_credential_file_sha256 ?? null
    : credential.before;
  const approval = approvalDocument(
    manifestSha256,
    eligibility,
    sourceScheduler,
    targetPlan,
    { before: originalCredentialSha256, after: credential.after },
    schedulerTransition,
  );
  const approvalSha256 = digest(Buffer.from(canonicalJson(approval)));
  if (!existing) {
    const journal = {
      schema_version: PR75_BOOTSTRAP_JOURNAL_SCHEMA,
      manifest_sha256: manifestSha256,
      approval_sha256: approvalSha256,
      approval,
      source_scheduler_descriptors: sourceScheduler,
      target_credential_file_sha256: credential.after,
      preexisting_target_credential_file_sha256: originalCredentialSha256,
      stage: "prepared",
      updated_at: new Date().toISOString(),
    };
    await atomicPrivateJson(manifest.journal_file, journal, true);
    return journal;
  }
  const journal = existing.value;
  if (
    journal?.schema_version !== PR75_BOOTSTRAP_JOURNAL_SCHEMA
    || journal?.manifest_sha256 !== manifestSha256
    || journal?.approval_sha256 !== approvalSha256
    || canonicalJson(journal?.approval) !== canonicalJson(approval)
    || journal?.target_credential_file_sha256 !== credential.after
    || journal?.preexisting_target_credential_file_sha256
      !== originalCredentialSha256
    || ![
      "prepared",
      "stop_requested",
      "source_stopped",
      "target_installed",
      "completed",
      "source_restored_target_profile_bound",
    ].includes(journal?.stage)
  ) fail("bootstrap_journal_conflict", "The existing bootstrap journal binds different source, target, credential, or scheduler evidence.");
  return journal;
}

async function updateJournal(path, journal, stage) {
  const next = { ...journal, stage, updated_at: new Date().toISOString() };
  await atomicPrivateJson(path, next);
  return next;
}

function defaultRunProcess(executable, args, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      env: options.env ?? {},
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let size = 0;
    let settled = false;
    let killTimer = null;
    const terminate = () => {
      if (settled) return;
      child.kill("SIGTERM");
      if (killTimer === null) {
        killTimer = setTimeout(() => {
          if (!settled) child.kill("SIGKILL");
        }, PROCESS_TERM_GRACE_MS);
      }
    };
    const timer = setTimeout(terminate, options.timeoutMs ?? PROCESS_TIMEOUT_MS);
    const clearTimers = () => {
      clearTimeout(timer);
      if (killTimer !== null) clearTimeout(killTimer);
    };
    const collect = (target) => (chunk) => {
      size += chunk.length;
      if (size > MAX_PROCESS_OUTPUT_BYTES) terminate();
      else target.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimers();
      rejectPromise(error);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolvePromise({
        code: Number.isInteger(code) ? code : null,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    });
  });
}

function schedulerEnvironment(env) {
  return Object.fromEntries(["HOME", "PATH", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "LANG", "LC_ALL"]
    .filter((key) => cleanString(env[key]))
    .map((key) => [key, env[key]]));
}

function stopCommand(plan, runtime) {
  if (plan.platform === "darwin") {
    const uid = Number.isInteger(runtime.uid) ? runtime.uid : process.getuid();
    return { executable: "/bin/launchctl", args: ["bootout", `gui/${uid}/${plan.identity}`] };
  }
  return { executable: "/usr/bin/systemctl", args: ["--user", "disable", "--now", plan.identity] };
}

function startCommands(plan, runtime) {
  if (plan.platform === "darwin") {
    const uid = Number.isInteger(runtime.uid) ? runtime.uid : process.getuid();
    return [{ executable: "/bin/launchctl", args: ["bootstrap", `gui/${uid}`, plan.descriptors[0].path] }];
  }
  return [
    { executable: "/usr/bin/systemctl", args: ["--user", "daemon-reload"] },
    { executable: "/usr/bin/systemctl", args: ["--user", "enable", "--now", plan.identity] },
  ];
}

async function runSchedulerCommands(commands, runtime, env, label) {
  const runProcess = runtime.runProcess ?? defaultRunProcess;
  for (const command of commands) {
    const result = await runProcess(command.executable, command.args, {
      timeoutMs: PROCESS_TIMEOUT_MS,
      env: schedulerEnvironment(env),
    });
    if (result?.code !== 0) {
      fail(`${label}_failed`, `${label.replaceAll("_", " ")} failed closed.`, EXIT.ACTION_REQUIRED);
    }
  }
}

async function removeSourceDescriptors(journal) {
  for (const descriptor of journal.source_scheduler_descriptors) {
    const snapshot = await stableRead(descriptor.path, "source_scheduler_descriptor", MAX_DESCRIPTOR_BYTES);
    if (snapshot.sha256 !== descriptor.sha256) fail("source_scheduler_changed", "The source scheduler descriptor changed after approval.");
    await rm(descriptor.path);
    await fsyncDirectory(dirname(descriptor.path));
  }
}

async function restoreSourceDescriptors(journal) {
  for (const descriptor of journal.source_scheduler_descriptors) {
    const bytes = Buffer.from(descriptor.bytes_base64, "base64");
    if (digest(bytes) !== descriptor.sha256) fail("bootstrap_journal_invalid", "The journaled source descriptor bytes are invalid.");
    await mkdir(dirname(descriptor.path), { recursive: true, mode: 0o700 });
    await rm(descriptor.path, { force: true });
    const handle = await open(descriptor.path, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fsyncDirectory(dirname(descriptor.path));
  }
}

async function rollbackScheduler(manifest, journal, runtime, env) {
  const plan = journal.approval.target_scheduler;
  await runSchedulerCommands(
    [journal.approval.scheduler_transition.source_stop],
    runtime,
    env,
    "target_scheduler_stop",
  ).catch(() => undefined);
  for (const descriptor of plan.descriptors) {
    await rm(descriptor.path, { force: true });
    await fsyncDirectory(dirname(descriptor.path));
  }
  await restoreSourceDescriptors(journal);
  await runSchedulerCommands(
    journal.approval.scheduler_transition.source_restore,
    runtime,
    env,
    "source_scheduler_restore",
  );
  return updateJournal(
    manifest.journal_file,
    journal,
    "source_restored_target_profile_bound",
  );
}

async function prepare(manifest, manifestSha256, env, runtime) {
  const hostPlatform = cleanString(runtime.platform) ?? process.platform;
  if (manifest.source_scheduler.platform !== hostPlatform) {
    fail(
      "source_scheduler_platform_mismatch",
      "The reviewed source scheduler platform does not match the current host.",
    );
  }
  await verifySourceAsset(manifest);
  await verifyTargetAssets(manifest);
  let existingJournal = null;
  try {
    existingJournal = (await readPrivateJson(
      manifest.journal_file,
      "bootstrap_journal",
    )).value;
  } catch (error) {
    if (!(error instanceof BootstrapError) || error.code !== "bootstrap_journal_missing") throw error;
  }
  const sourceScheduler = existingJournal
    && [
      "stop_requested",
      "source_stopped",
      "target_installed",
      "completed",
    ].includes(
      existingJournal.stage,
    )
    ? sourceSchedulerFromJournal(manifest, existingJournal)
    : await verifySourceScheduler(manifest);
  const paths = targetProfilePaths(manifest.target.runtime_root, manifest.target.profile);
  const credentialBefore = await optionalPrivateDigest(paths.credentials, "target_credentials");
  const apiKey = await readApiKey(manifest.api_key_file);
  const eligibility = existingJournal
    ? eligibilityFromJournal(manifest, existingJournal)
    : await fetchAuthoritativeEligibility(manifest, apiKey, runtime);
  const controllerRun = await controller(manifest, runtime);
  const controllerEnvironment = {
    ...schedulerEnvironment(env),
    HOME: env.HOME ?? homedir(),
    BOTFLUENCERZ_PR75_BOOTSTRAP_API_KEY: apiKey,
  };
  const initialized = await controllerRun(targetInitArgv(manifest), controllerEnvironment, runtime.controllerRuntime ?? {});
  if (initialized?.ok !== true || initialized.exit_code !== EXIT.OK) {
    fail("target_profile_initialization_failed", "The Release 16 host profile could not be initialized on the existing PR75 instance.", initialized?.exit_code ?? EXIT.LOCAL_STATE);
  }
  if (
    initialized?.profile?.runtime_instance_id
      !== eligibility.stable_instance_id
  ) {
    fail("stable_instance_replacement_forbidden", "The target profile did not reuse the exact PR75 stable instance.");
  }
  const credentialAfter = await optionalPrivateDigest(paths.credentials, "target_credentials");
  if (!credentialAfter) fail("target_credentials_missing", "The target controller did not persist its private runtime credential.");
  if (credentialBefore !== null && credentialBefore !== credentialAfter) {
    fail("runtime_credential_replacement_forbidden", "An existing target runtime credential changed during bootstrap.");
  }
  const dryRun = await controllerRun([
    "install-scheduler",
    "--profile", manifest.target.profile,
    "--root", manifest.target.runtime_root,
    "--dry-run",
  ], schedulerEnvironment(env), runtime.controllerRuntime ?? {});
  const targetPlan = publicPlan(dryRun);
  assertSchedulerContinuity(manifest, targetPlan);
  const schedulerTransition = {
    source_stop: stopCommand(targetPlan, runtime),
    source_restore: startCommands(targetPlan, runtime),
    target_installation: {
      controller: manifest.target.runtime_host,
      argv: [
        "install-scheduler",
        "--profile", manifest.target.profile,
        "--root", manifest.target.runtime_root,
      ],
    },
  };
  const journal = await loadOrCreateJournal(
    manifest,
    manifestSha256,
    eligibility,
    sourceScheduler,
    targetPlan,
    { before: credentialBefore, after: credentialAfter },
    schedulerTransition,
  );
  return {
    journal,
    controllerRun,
    controllerEnvironment,
    credential: { before: credentialBefore, after: credentialAfter },
  };
}

async function bootstrapCommand(options, env, runtime) {
  const bootstrapFile = absolutePath(options["--bootstrap-file"], "bootstrap_manifest");
  const parsed = await readPrivateJson(bootstrapFile, "bootstrap_manifest");
  const manifest = normalizeManifest(parsed.value);
  if (manifest.journal_file === bootstrapFile) fail("bootstrap_path_alias_forbidden", "The manifest and journal paths must differ.", EXIT.USAGE);
  assertNoPathOverlap([
    bootstrapFile,
    manifest.source.update_client,
    manifest.target.runtime_root,
    manifest.target.runtime_host,
    manifest.target.compatibility_cli,
    manifest.target.data_plane,
    manifest.target.update_client,
    manifest.target.openclaw_executable,
    manifest.api_key_file,
    manifest.bootstrap_grant_file,
    manifest.journal_file,
    ...manifest.source_scheduler.descriptors.map((entry) => entry.path),
  ]);
  const prepared = await prepare(manifest, parsed.sha256, env, runtime);
  let { journal } = prepared;
  const suppliedApproval = cleanString(options["--approve-scheduler-sha256"]);
  if (!suppliedApproval) {
    return {
      ok: false,
      code: "pr75_scheduler_migration_approval_required",
      exit_code: EXIT.ACTION_REQUIRED,
      action: "Review the exact PR75 source and Release 16 target scheduler plan, then replay with its exact approval SHA-256.",
      approval_sha256: journal.approval_sha256,
      approval: journal.approval,
      journal_file: manifest.journal_file,
      preserved: {
        stable_instance: true,
        existing_runtime_credential:
          journal.approval.existing_runtime_credential_preserved,
        runtime_credential_created_and_bound:
          journal.approval.runtime_credential_created_and_bound,
        source_profile: true,
        source_scheduler_active: true,
      },
    };
  }
  if (!SHA256.test(suppliedApproval) || !safeEqual(suppliedApproval, journal.approval_sha256)) {
    fail("scheduler_approval_mismatch", "The supplied scheduler approval does not match the exact journaled migration.", EXIT.ACTION_REQUIRED);
  }
  if (journal.stage === "completed") {
    return {
      ok: true,
      code: "pr75_openclaw_same_instance_bootstrap_already_complete",
      exit_code: EXIT.OK,
      approval_sha256: journal.approval_sha256,
    };
  }
  try {
    if (journal.stage === "stop_requested") {
      journal = await rollbackScheduler(manifest, journal, runtime, env);
      fail(
        "interrupted_scheduler_stop_rolled_back",
        "An interrupted scheduler stop was restored from the exact journal. Create a new manifest and journal before retrying.",
        EXIT.ACTION_REQUIRED,
      );
    }
    if (
      journal.stage === "prepared"
      || journal.stage === "source_restored_target_profile_bound"
    ) {
      journal = await updateJournal(
        manifest.journal_file,
        journal,
        "stop_requested",
      );
      await runSchedulerCommands(
        [journal.approval.scheduler_transition.source_stop],
        runtime,
        env,
        "source_scheduler_stop",
      );
      journal = await updateJournal(manifest.journal_file, journal, "source_stopped");
    }
    if (journal.stage === "source_stopped") {
      await removeSourceDescriptors(journal);
      const installed = await prepared.controllerRun([
        "install-scheduler",
        "--profile", manifest.target.profile,
        "--root", manifest.target.runtime_root,
      ], schedulerEnvironment(env), runtime.controllerRuntime ?? {});
      if (installed?.ok !== true || installed.exit_code !== EXIT.OK || installed.activated !== true) {
        fail("target_scheduler_install_failed", "The Release 16 scheduler failed to install and activate.", EXIT.ACTION_REQUIRED);
      }
      const targetPlan = publicPlan({
        ...installed,
        dry_run: true,
        wrote_files: false,
        activated: false,
      });
      if (
        canonicalJson(normalizedSchedulerPlan(targetPlan))
          !== canonicalJson(normalizedSchedulerPlan(
            journal.approval.target_scheduler,
          ))
      ) {
        fail("target_scheduler_install_mismatch", "The installed target descriptor plan differs from the reviewed plan.");
      }
      journal = await updateJournal(manifest.journal_file, journal, "target_installed");
    }
    const doctor = await prepared.controllerRun([
      "doctor", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root,
    ], schedulerEnvironment(env), runtime.controllerRuntime ?? {});
    const status = await prepared.controllerRun([
      "status", "--profile", manifest.target.profile, "--root", manifest.target.runtime_root,
    ], schedulerEnvironment(env), runtime.controllerRuntime ?? {});
    if (doctor?.ok !== true || doctor.exit_code !== EXIT.OK || status?.ok !== true || status.exit_code !== EXIT.OK) {
      fail("target_final_health_failed", "The Release 16 scheduler activated but final doctor/status did not pass.", EXIT.ACTION_REQUIRED);
    }
    journal = await updateJournal(manifest.journal_file, journal, "completed");
    return {
      ok: true,
      code: "pr75_openclaw_same_instance_bootstrap_complete",
      exit_code: EXIT.OK,
      approval_sha256: journal.approval_sha256,
      preserved: {
        stable_instance: true,
        existing_runtime_credential:
          journal.approval.existing_runtime_credential_preserved,
        runtime_credential_created_and_bound:
          journal.approval.runtime_credential_created_and_bound,
        source_profile: true,
        scheduler_identity: true,
        duplicate_writer_started: false,
        replacement_instance_created: false,
      },
    };
  } catch (error) {
    if (["stop_requested", "source_stopped", "target_installed"].includes(journal.stage)) {
      await rollbackScheduler(manifest, journal, runtime, env).catch(() => {
        fail("bootstrap_rollback_failed", "The target migration and exact source-scheduler restoration both failed closed. Keep all writers stopped and recover only from the private journal.");
      });
    }
    throw error;
  }
}

async function rollbackCommand(options, env, runtime) {
  const journalPath = absolutePath(options["--journal"], "bootstrap_journal");
  const parsed = await readPrivateJson(journalPath, "bootstrap_journal");
  const journal = parsed.value;
  if (
    journal?.schema_version !== PR75_BOOTSTRAP_JOURNAL_SCHEMA
    || !SHA256.test(journal?.approval_sha256 ?? "")
    || !record(journal?.approval?.target_scheduler)
    || !Array.isArray(journal?.source_scheduler_descriptors)
  ) fail("bootstrap_journal_invalid", "The private bootstrap journal is invalid.");
  if (journal.stage === "source_restored_target_profile_bound") {
    return {
      ok: true,
      code: "pr75_openclaw_same_instance_bootstrap_source_already_restored",
      exit_code: EXIT.OK,
      fix_forward_replay_allowed: true,
    };
  }
  if (journal.stage === "completed") {
    fail("completed_bootstrap_rollback_forbidden", "A completed and health-verified bootstrap cannot be rolled back by this compatibility tool; use reviewed fix-forward recovery.", EXIT.ACTION_REQUIRED);
  }
  const manifest = { journal_file: journalPath };
  await rollbackScheduler(manifest, journal, runtime, env);
  return {
    ok: true,
    code: "pr75_openclaw_same_instance_bootstrap_source_restored",
    exit_code: EXIT.OK,
    fix_forward_replay_allowed: true,
    runtime_credential_remains_bound: true,
  };
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs bootstrap-existing-pr75-openclaw --bootstrap-file <private-0600-json>",
      "node botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs bootstrap-existing-pr75-openclaw --bootstrap-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "node botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs rollback --journal <private-0600-journal>",
    ],
    scope: "Only the exact deployed PR75 contract-13 OpenClaw v1.1 source is accepted. Generic-stdio and contract-15 sources are forbidden.",
  };
}

function normalizeError(error) {
  if (error instanceof BootstrapError) {
    return { ok: false, code: error.code, message: error.message, action: error.action, exit_code: error.exitCode };
  }
  return {
    ok: false,
    code: "pr75_openclaw_bootstrap_unexpected_failure",
    message: "The PR75 OpenClaw bootstrap encountered an unexpected local failure.",
    action: "Keep the exact source scheduler and private journal; inspect local state without exposing credentials.",
    exit_code: EXIT.LOCAL_STATE,
  };
}

function envelope(command, result) {
  return {
    schema_version: HOST_CLI_SCHEMA,
    host_version: PR75_BOOTSTRAP_VERSION,
    command,
    generated_at: new Date().toISOString(),
    ...result,
  };
}

export async function run(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  let parsed;
  try {
    parsed = parseArgs(argv.length ? argv : ["help"]);
    const result = parsed.command === "bootstrap-existing-pr75-openclaw"
      ? await bootstrapCommand(parsed.options, env, runtime)
      : parsed.command === "rollback"
        ? await rollbackCommand(parsed.options, env, runtime)
        : helpResult();
    return envelope(parsed.command, result);
  } catch (error) {
    return envelope(parsed?.command ?? "unknown", normalizeError(error));
  }
}

async function main() {
  const result = await run();
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = Number.isInteger(result.exit_code) ? result.exit_code : EXIT.LOCAL_STATE;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF_PATH) await main();
