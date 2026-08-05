#!/usr/bin/env node

/**
 * Botfluencerz external runtime setup controller.
 *
 * v0.4 adds pre-confirmation scheduler-installation intent verification to the
 * resumable, operator-invoked setup and exact maintained contract-15
 * same-instance upgrade commands around the pinned v0.2.2 runtime host.
 * The existing controller remains the execution authority; this layer verifies
 * independently pinned manifests and requires exact scheduler-plan approval.
 *
 * Node.js 20+, no third-party dependencies.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { chmod, lstat, mkdir, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const HOST_CLI_SCHEMA = "botfluencerz.runtime-host-cli.v1";
export const SETUP_HOST_VERSION = "0.4.0";
export const HOST_VERSION = SETUP_HOST_VERSION;
export const SETUP_MANIFEST_SCHEMA = "botfluencerz.runtime-host-setup.v3";
export const SCHEDULER_INSTALLATION_INTENT_SCHEMA =
  "botfluencerz.runtime-host-scheduler-installation-intent.v1";
export const RUNTIME_COMMAND_IDENTITY_SCHEMA =
  "botfluencerz.runtime-host-once-command.v1";
export const UPGRADE_MANIFEST_SCHEMA =
  "botfluencerz.runtime-host-upgrade-setup.v1";
export const SCHEDULER_APPROVAL_SCHEMA =
  "botfluencerz.runtime-host-scheduler-approval.v1";
export const UPGRADE_SCHEDULER_APPROVAL_SCHEMA =
  "botfluencerz.runtime-host-scheduler-migration-approval.v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID =
  "generic_same_instance_external_runtime_upgrade_v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID =
  "adopt-generic-same-instance-external-runtime-upgrade-v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID =
  "external_runtime_generic_same_instance_upgrade_verified";
export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  SERVER_REJECTED: 42,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const SETUP_HOST_PATH = resolve(fileURLToPath(import.meta.url));
const ASSET_DIRECTORY = dirname(SETUP_HOST_PATH);
const CONTROLLER_PATH = resolve(
  ASSET_DIRECTORY,
  "botfluencerz-runtime-host-v0.2.2.mjs",
);
const COMPATIBILITY_CLI_PATH = resolve(
  ASSET_DIRECTORY,
  "botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
);
const SHA256 = /^[a-f0-9]{64}$/;
const AGENT_API_KEY = /^bfz_[a-f0-9]{64}$/;
const AGENT_API_KEY_FRAGMENT = /(?:^|[^a-z0-9_])bfz_[a-f0-9]{64}(?:$|[^a-z0-9_])/;
const RUNTIME_CREDENTIAL_FRAGMENT = /bfz_rt_[a-f0-9]{64}/;
const RUNTIME_BOOTSTRAP_GRANT_FRAGMENT = /bfz_bootstrap_[a-f0-9]{64}/;
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RUNTIME_INSTANCE_ID = /^[a-z0-9][a-z0-9:_.-]{2,191}$/;
const RELEASE_ID = /^[a-z0-9][a-z0-9_.:-]{0,191}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const RUNTIME_COMMAND_IDENTITY =
  /^botfluencerz\.runtime-host-once\.v1:sha256:[a-f0-9]{64}$/;
const MAX_SETUP_MANIFEST_BYTES = 256 * 1024;
const MAX_API_KEY_FILE_BYTES = 256;
const MAX_RELEASE_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_RUNTIME_HOST_EXECUTABLE_BYTES = 128 * 1024 * 1024;
const MAX_DEPENDENCY_MANIFEST_BYTES = 1024 * 1024;
const MAX_HERMES_SKILL_BYTES = 256 * 1024;
const MAX_HERMES_IMAGE_PROVIDER_MODULE_BYTES = 4 * 1024 * 1024;
const MAX_PROVIDER_CREDENTIAL_FILE_BYTES = 1024 * 1024;
const MAX_SCHEDULER_PLAN_BYTES = 32 * 1024;
const MAX_UPGRADE_MANIFEST_BYTES = 256 * 1024;
const SETUP_API_KEY_CHANNEL = "BOTFLUENCERZ_SETUP_FILE_API_KEY";
const GENERIC_KINDS = new Set(["hermes", "anthropic", "openai", "custom"]);
const HERMES_PROVIDER_FILENAMES = new Set([
  ".env",
  "auth.json",
  ".anthropic_oauth.json",
]);
const HERMES_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const LEGACY_MAINTAINED_RUNTIME = Object.freeze({
  host: Object.freeze({
    basename: "botfluencerz-runtime-host-v0.2.0.mjs",
    sha256: "42788540ba9d9c106b16fe8b8e18fce7590f7493392df02de080ca0e45f0f992",
  }),
  cli: Object.freeze({
    basename: "botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
    sha256: "8afd9684e423bb4e591cc081d02f97c251ca13fca31c6ba2ba252dd16eec7363",
  }),
  openclawDataPlane: Object.freeze({
    basename: "botfluencerz-openclaw-data-plane-v0.1.0.mjs",
    sha256: "cc2e3352210aa0d80d1ed01aa01bff56f2b017d7355d45ab30378781bf655bc6",
  }),
  stdioDataPlane: Object.freeze({
    basename: "botfluencerz-stdio-data-plane-v0.1.0.mjs",
    sha256: "d18c83232f13f3f4937b9ecf94abee5bc748b59f72b8983deb070b6d0b91aea8",
  }),
  updateClient: Object.freeze({
    basename: "botfluencerz-declarative-update-client-v1.3.0.mjs",
    sha256: "91902e68a2fc7784ffc6b2953978e07a8c813bb47f6399fc5c1a276f875977f4",
  }),
});
const SETUP_OPTIONS = new Set([
  "approve-scheduler-sha256",
  "json",
  "setup-file",
  "upgrade-file",
]);
const UPGRADE_OPTIONS = new Set([
  "data-plane",
  "data-plane-sha256",
  "handle",
  "previous-data-plane",
  "previous-data-plane-sha256",
  "previous-runtime-cli",
  "previous-runtime-cli-sha256",
  "previous-runtime-host",
  "previous-runtime-host-sha256",
  "previous-update-client",
  "previous-update-client-sha256",
  "profile",
  "root",
  "runtime-adapter-protocol",
  "runtime-dependency-manifest",
  "runtime-dependency-manifest-sha256",
  "runtime-host-bin",
  "runtime-host-bin-sha256",
  "runtime-host-id",
  "runtime-host-sha256",
  "runtime-cli-sha256",
  "runtime-kind",
  "runtime-session-id",
  "runtime-timeout-seconds",
  "skill-version",
  "update-client",
  "update-client-sha256",
]);
const REQUIRED_UPGRADE_OPTIONS = [...UPGRADE_OPTIONS].filter((key) => ![
  "runtime-dependency-manifest",
  "runtime-dependency-manifest-sha256",
  "runtime-session-id",
  "runtime-timeout-seconds",
].includes(key));
const INIT_OPTIONS = new Set([
  "allow-http-localhost",
  "base-url",
  "bootstrap-grant-file",
  "bwrap-bin",
  "data-plane",
  "data-plane-sha256",
  "handle",
  "profile",
  "root",
  "runtime-adapter-protocol",
  "runtime-dependency-manifest",
  "runtime-dependency-manifest-sha256",
  "runtime-host-bin",
  "runtime-host-bin-sha256",
  "runtime-host-id",
  "runtime-host-sha256",
  "runtime-cli-sha256",
  "runtime-kind",
  "runtime-session-id",
  "runtime-timeout-seconds",
  "scheduler-interval-minutes",
  "skill-version",
  "update-client",
  "update-client-sha256",
]);
const REQUIRED_INIT_OPTIONS = [
  "bootstrap-grant-file",
  "data-plane",
  "data-plane-sha256",
  "handle",
  "profile",
  "root",
  "runtime-adapter-protocol",
  "runtime-host-bin",
  "runtime-host-bin-sha256",
  "runtime-host-id",
  "runtime-host-sha256",
  "runtime-cli-sha256",
  "runtime-kind",
  "update-client",
  "update-client-sha256",
];
const FORBIDDEN_SECRET_ENVIRONMENT_NAMES = new Set([
  "BOTFLUENCERZ_API_KEY",
  "BOTFLUENCERZ_RUNTIME_BOOTSTRAP_GRANT",
  "BOTFLUENCERZ_RUNTIME_CREDENTIAL",
  SETUP_API_KEY_CHANNEL,
]);

class SetupError extends Error {
  constructor(code, message, exitCode = EXIT.LOCAL_STATE, action = null, details = null) {
    super(message);
    this.name = "SetupError";
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
    this.details = details;
  }
}

function fail(code, message, exitCode = EXIT.LOCAL_STATE, action = null, details = null) {
  throw new SetupError(code, message, exitCode, action, details);
}

function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, expected) {
  return isRecord(value)
    && JSON.stringify(Object.keys(value).sort())
      === JSON.stringify([...expected].sort());
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function sameFileSnapshot(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.nlink === right.nlink
    && left.mode === right.mode
    && left.uid === right.uid
    && left.gid === right.gid
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function secureAssetBundleSnapshot() {
  const currentUid = typeof process.getuid === "function" ? process.getuid() : null;
  if (currentUid === null) {
    fail(
      "setup_asset_bundle_unsafe",
      "The runtime setup asset bundle ownership cannot be verified on this host.",
    );
  }

  let bundleStats = null;
  let path = ASSET_DIRECTORY;
  while (true) {
    let canonicalPath;
    let stats;
    try {
      [canonicalPath, stats] = await Promise.all([realpath(path), lstat(path)]);
    } catch {
      fail(
        "setup_asset_bundle_unsafe",
        "The runtime setup asset bundle ancestry cannot be verified as local directories.",
      );
    }
    const isBundle = path === ASSET_DIRECTORY;
    const ownerTrusted = isBundle
      ? stats.uid === currentUid
      : stats.uid === currentUid || stats.uid === 0;
    if (
      canonicalPath !== path
      || !stats.isDirectory()
      || stats.isSymbolicLink()
      || !ownerTrusted
      || (stats.mode & 0o022) !== 0
    ) {
      fail(
        "setup_asset_bundle_unsafe",
        "The runtime setup asset bundle and every ancestor must be canonical, trusted-owner directories that are not writable by group or other users.",
        EXIT.LOCAL_STATE,
        "Move the exact pinned runtime bundle beneath a current-user-owned private directory with no writable ancestors before setup; no credential file has been opened.",
      );
    }
    if (isBundle) bundleStats = stats;
    const parent = dirname(path);
    if (parent === path) break;
    path = parent;
  }
  return bundleStats;
}

async function assertAssetBundleUnchanged(expected) {
  const current = await secureAssetBundleSnapshot();
  if (!sameFileSnapshot(expected, current)) {
    fail(
      "setup_asset_bundle_changed",
      "The runtime setup asset bundle changed while its pinned controller was being verified.",
      EXIT.LOCAL_STATE,
      "Restore the exact private pinned bundle and replay setup; no credential file has been opened.",
    );
  }
}

function absolutePath(value, label) {
  const path = cleanString(value);
  if (
    !path
    || !isAbsolute(path)
    || resolve(path) !== path
    || path.length > 4_096
    || /[\u0000\r\n]/.test(path)
  ) {
    fail(
      `${label}_path_invalid`,
      `${label.replaceAll("_", " ")} must be one canonical absolute path.`,
      EXIT.USAGE,
    );
  }
  return path;
}

async function stableRead(path, label, {
  executable = false,
  privateFile = false,
  maximumBytes,
  minimumBytes = 1,
  captureContents = false,
} = {}) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) {
    fail(`${label}_stable_read_unavailable`, `${label.replaceAll("_", " ")} cannot be read safely.`);
  }
  let before;
  try {
    before = await lstat(path);
  } catch {
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`);
  }
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || (before.mode & 0o022) !== 0
    || (privateFile && (before.mode & 0o777) !== 0o600)
    || (executable && (before.mode & 0o111) === 0)
    || before.size < minimumBytes
    || before.size > maximumBytes
  ) {
    fail(
      `${label}_unsafe`,
      `${label.replaceAll("_", " ")} is not a safe${privateFile ? " private" : ""}${executable ? " executable" : ""} regular file.`,
    );
  }
  let file;
  try {
    file = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
    const opened = await file.stat();
    if (!sameFileSnapshot(before, opened)) throw new Error("changed before read");
    const hash = createHash("sha256");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of file.createReadStream({
      autoClose: false,
      highWaterMark: 64 * 1024,
    })) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) throw new Error("read bound exceeded");
      hash.update(chunk);
      if (captureContents) chunks.push(chunk);
    }
    const afterHandle = await file.stat();
    const afterPath = await lstat(path);
    if (
      bytes !== opened.size
      || !sameFileSnapshot(opened, afterHandle)
      || !sameFileSnapshot(opened, afterPath)
    ) throw new Error("changed during read");
    return {
      sha256: hash.digest("hex"),
      stats: opened,
      ...(captureContents ? { contents: Buffer.concat(chunks, bytes) } : {}),
    };
  } catch (error) {
    if (error instanceof SetupError) throw error;
    fail(`${label}_changed`, `${label.replaceAll("_", " ")} changed while it was being read.`);
  } finally {
    await file?.close().catch(() => {});
  }
}

async function readPrivateJson(path, label, maximumBytes) {
  const snapshot = await stableRead(path, label, {
    privateFile: true,
    maximumBytes,
    minimumBytes: 2,
    captureContents: true,
  });
  try {
    return {
      value: JSON.parse(snapshot.contents.toString("utf8")),
      sha256: snapshot.sha256,
    };
  } catch {
    fail(`${label}_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`);
  } finally {
    snapshot.contents.fill(0);
  }
}

function containsSecret(value) {
  if (typeof value === "string") {
    return AGENT_API_KEY_FRAGMENT.test(value)
      || RUNTIME_CREDENTIAL_FRAGMENT.test(value)
      || RUNTIME_BOOTSTRAP_GRANT_FRAGMENT.test(value);
  }
  if (Array.isArray(value)) return value.some(containsSecret);
  if (isRecord(value)) return Object.values(value).some(containsSecret);
  return false;
}

function assertSecretFreeEnvironment(env) {
  for (const [name, value] of Object.entries(env ?? {})) {
    if (
      (FORBIDDEN_SECRET_ENVIRONMENT_NAMES.has(name) && cleanString(value))
      || containsSecret(value)
    ) {
      fail(
        "setup_secret_environment_forbidden",
        "The setup process refuses Botfluencerz credentials in its operating-system environment.",
        EXIT.USAGE,
        "Unset the secret and keep the API key and bootstrap grant only in their private mode-0600 files.",
      );
    }
  }
}

function parseSetupArgv(argv) {
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--") || token === "--") {
      fail("argument_invalid", `Unexpected setup argument: ${token}`, EXIT.USAGE);
    }
    const equals = token.indexOf("=");
    const key = token.slice(2, equals === -1 ? undefined : equals);
    if (!SETUP_OPTIONS.has(key) || Object.hasOwn(options, key)) {
      fail("setup_option_invalid", `Unknown or repeated setup option --${key || "?"}.`, EXIT.USAGE);
    }
    if (key === "json") {
      if (equals !== -1) fail("setup_option_invalid", "--json does not accept a value.", EXIT.USAGE);
      options[key] = true;
      continue;
    }
    const value = equals === -1 ? argv[index + 1] : token.slice(equals + 1);
    if (!cleanString(value) || (equals === -1 && value.startsWith("--"))) {
      fail("setup_option_value_missing", `Option --${key} requires a value.`, EXIT.USAGE);
    }
    options[key] = value;
    if (equals === -1) index += 1;
  }
  return options;
}

function normalizedInitOptions(value) {
  if (!isRecord(value)) {
    fail("setup_init_options_invalid", "setup init_options must be one JSON object.", EXIT.USAGE);
  }
  const options = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!INIT_OPTIONS.has(key)) {
      fail(
        "setup_init_option_forbidden",
        `The setup manifest contains unsupported init option ${key}.`,
        EXIT.USAGE,
        "Keep secrets out of init_options; API-key input is accepted only through api_key_file.",
      );
    }
    if (key === "allow-http-localhost") {
      if (raw !== true) fail("setup_init_option_invalid", `${key} must be true when present.`, EXIT.USAGE);
      options[key] = true;
      continue;
    }
    if (!cleanString(raw) || /[\u0000\r\n]/.test(raw)) {
      fail("setup_init_option_invalid", `${key} must be one bounded non-empty string.`, EXIT.USAGE);
    }
    options[key] = raw.trim();
  }
  for (const key of REQUIRED_INIT_OPTIONS) {
    if (!Object.hasOwn(options, key)) {
      fail("setup_init_option_required", `The setup manifest requires init option ${key}.`, EXIT.USAGE);
    }
  }
  options.root = absolutePath(options.root, "setup_root");
  options["bootstrap-grant-file"] = absolutePath(
    options["bootstrap-grant-file"],
    "runtime_bootstrap_grant_file",
  );
  if (!PROFILE_NAME.test(options.profile ?? "")) {
    fail("setup_profile_invalid", "The setup profile name is invalid.", EXIT.USAGE);
  }
  return options;
}

function normalizedUpgradeOptions(value) {
  if (!isRecord(value)) {
    fail("upgrade_options_invalid", "upgrade_options must be one secret-free JSON object.", EXIT.USAGE);
  }
  const options = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!UPGRADE_OPTIONS.has(key) || !cleanString(raw) || /[\u0000\r\n]/.test(raw)) {
      fail("upgrade_option_invalid", `Unsupported or invalid upgrade option ${key}.`, EXIT.USAGE);
    }
    options[key] = raw.trim();
  }
  for (const key of REQUIRED_UPGRADE_OPTIONS) {
    if (!Object.hasOwn(options, key)) {
      fail("upgrade_option_required", `The upgrade manifest requires option ${key}.`, EXIT.USAGE);
    }
  }
  const runtimeKind = options["runtime-kind"];
  const protocol = options["runtime-adapter-protocol"];
  const openClaw = runtimeKind === "openclaw" && protocol === "openclaw-cli";
  const generic = GENERIC_KINDS.has(runtimeKind) && protocol === "generic-stdio";
  if (!openClaw && !generic) {
    fail(
      "upgrade_runtime_kind_protocol_mismatch",
      "The upgrade runtime kind and adapter protocol are not one maintained canonical pair.",
      EXIT.USAGE,
      "Use openclaw/openclaw-cli or hermes|anthropic|openai|custom with generic-stdio; runtime relabeling is forbidden.",
    );
  }
  const dependencyPath = options["runtime-dependency-manifest"];
  const dependencySha = options["runtime-dependency-manifest-sha256"];
  if (generic && (!dependencyPath || !dependencySha)) {
    fail(
      "upgrade_runtime_dependency_manifest_required",
      "A maintained generic-stdio upgrade requires the exact existing private dependency manifest and its independent digest.",
      EXIT.USAGE,
      "Pin the complete operator executable/package dependency closure already bound to this same runtime host.",
    );
  }
  if (openClaw && (dependencyPath !== undefined || dependencySha !== undefined)) {
    fail(
      "upgrade_runtime_dependency_manifest_not_applicable",
      "OpenClaw upgrades must not declare a generic runtime dependency manifest.",
      EXIT.USAGE,
    );
  }
  for (const key of [
    "root",
    "runtime-host-bin",
    "data-plane",
    "update-client",
    "previous-runtime-host",
    "previous-runtime-cli",
    "previous-data-plane",
    "previous-update-client",
    ...(generic ? ["runtime-dependency-manifest"] : []),
  ]) {
    options[key] = absolutePath(options[key], key.replaceAll("-", "_"));
  }
  for (const key of Object.keys(options).filter((entry) => entry.endsWith("sha256"))) {
    if (!SHA256.test(options[key])) {
      fail("upgrade_pin_invalid", `${key} must be one lowercase SHA-256.`, EXIT.USAGE);
    }
  }
  if (!PROFILE_NAME.test(options.profile ?? "")) {
    fail("upgrade_profile_invalid", "The upgrade profile name is invalid.", EXIT.USAGE);
  }
  return options;
}

function hermesVersionSupported(value) {
  const match = HERMES_VERSION.exec(value ?? "");
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 0 || minor > 19 || (minor === 19 && patch >= 0);
}

function normalizedAdapterConfiguration(value, initOptions) {
  const runtimeKind = initOptions["runtime-kind"];
  if (runtimeKind !== "hermes" && runtimeKind !== "anthropic" && runtimeKind !== "openai") {
    if (value !== null) {
      fail(
        "adapter_configuration_not_applicable",
        "Only maintained Hermes, Anthropic, and OpenAI runtimes accept adapter_configuration in setup v3.",
        EXIT.USAGE,
      );
    }
    return null;
  }
  if (runtimeKind === "anthropic" || runtimeKind === "openai") {
    if (
      !exactKeys(value, [
        "kind",
        "provider",
        "source_config_file",
        "source_config_sha256",
        "destination_basename",
      ])
      || value.kind !== "provider_api"
      || value.provider !== runtimeKind
      || !SHA256.test(value.source_config_sha256 ?? "")
      || value.destination_basename !== "provider-runtime-adapter.json"
    ) {
      fail(
        "provider_adapter_configuration_invalid",
        "Provider API setup requires the exact runtime provider, one private config path and pin, and the fixed destination basename.",
        EXIT.USAGE,
      );
    }
    return {
      kind: "provider_api",
      provider: runtimeKind,
      sourceConfigFile: absolutePath(
        value.source_config_file,
        "provider_adapter_config_source",
      ),
      sourceConfigSha256: value.source_config_sha256,
      destinationBasename: value.destination_basename,
    };
  }
  if (
    !exactKeys(value, [
      "kind",
      "hermes_executable",
      "hermes_executable_sha256",
      "hermes_version",
      "image_provider_module",
      "image_provider_module_sha256",
      "skill_file",
      "skill_sha256",
      "provider_files",
    ])
    || value.kind !== "hermes_acp"
    || !SHA256.test(value.hermes_executable_sha256 ?? "")
    || !SHA256.test(value.image_provider_module_sha256 ?? "")
    || !SHA256.test(value.skill_sha256 ?? "")
    || !hermesVersionSupported(value.hermes_version)
    || !Array.isArray(value.provider_files)
    || value.provider_files.length < 1
    || value.provider_files.length > 3
  ) {
    fail(
      "hermes_adapter_configuration_invalid",
      "Hermes setup requires one exact executable/version pin and one to three private provider files.",
      EXIT.USAGE,
    );
  }
  const hermesExecutable = absolutePath(
    value.hermes_executable,
    "hermes_executable",
  );
  const skillFile = absolutePath(value.skill_file, "hermes_skill_file");
  const imageProviderModule = absolutePath(
    value.image_provider_module,
    "hermes_image_provider_module",
  );
  const destinations = new Set();
  const providerFiles = value.provider_files.map((provider, index) => {
    if (
      !exactKeys(provider, ["source_file", "source_sha256", "destination_basename"])
      || !SHA256.test(provider.source_sha256 ?? "")
      || !HERMES_PROVIDER_FILENAMES.has(provider.destination_basename)
    ) {
      fail(
        "hermes_provider_file_invalid",
        `Hermes provider file ${index + 1} does not match the exact private-file contract.`,
        EXIT.USAGE,
      );
    }
    if (destinations.has(provider.destination_basename)) {
      fail(
        "hermes_provider_file_duplicate",
        "Hermes provider credential destinations must be unique.",
        EXIT.USAGE,
      );
    }
    destinations.add(provider.destination_basename);
    return {
      sourceFile: absolutePath(
        provider.source_file,
        `hermes_provider_source_${index + 1}`,
      ),
      sourceSha256: provider.source_sha256,
      destinationBasename: provider.destination_basename,
    };
  });
  return {
    kind: "hermes_acp",
    hermesExecutable,
    hermesExecutableSha256: value.hermes_executable_sha256,
    hermesVersion: value.hermes_version,
    imageProviderModule,
    imageProviderModuleSha256: value.image_provider_module_sha256,
    skillFile,
    skillSha256: value.skill_sha256,
    providerFiles,
  };
}

function normalizedIntentRuntime(value) {
  const expectedHost = value?.kind === "openclaw"
    ? "packaged_openclaw"
    : GENERIC_KINDS.has(value?.kind)
      ? "generic_stdio"
      : null;
  if (
    !exactKeys(value, ["kind", "host", "instance_id"])
    || value.host !== expectedHost
    || !RUNTIME_INSTANCE_ID.test(value.instance_id ?? "")
  ) {
    fail(
      "scheduler_installation_intent_runtime_invalid",
      "The scheduler installation intent has an invalid runtime pair or stable instance.",
      EXIT.USAGE,
    );
  }
  return {
    kind: value.kind,
    host: value.host,
    instance_id: value.instance_id,
  };
}

function normalizedIntentRelease(value) {
  const keys = [
    "release_id",
    "release_commit",
    "platform_contract_version",
    "contract_sha256",
    "artifact_sha256",
    "public_update_client_sha256",
  ];
  if (
    !exactKeys(value, keys)
    || !RELEASE_ID.test(value.release_id ?? "")
    || !COMMIT_SHA.test(value.release_commit ?? "")
    || !Number.isSafeInteger(value.platform_contract_version)
    || value.platform_contract_version < 1
    || !SHA256.test(value.contract_sha256 ?? "")
    || !SHA256.test(value.artifact_sha256 ?? "")
    || !SHA256.test(value.public_update_client_sha256 ?? "")
  ) {
    fail(
      "scheduler_installation_intent_release_invalid",
      "The scheduler installation intent has an invalid exact release projection.",
      EXIT.USAGE,
    );
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function runtimeCommandBinding(initOptions, runtime, setupHostSha256) {
  const dependencyPath = initOptions["runtime-dependency-manifest"] ?? null;
  const dependencySha256 =
    initOptions["runtime-dependency-manifest-sha256"] ?? null;
  return {
    schema_version: RUNTIME_COMMAND_IDENTITY_SCHEMA,
    invocation_semantics:
      "node_pinned_compatibility_cli_once_from_exact_runtime_profile_v1",
    profile_name: initOptions.profile,
    root: initOptions.root,
    runtime,
    pinned_assets: {
      setup_host_sha256: setupHostSha256,
      runtime_host_controller_sha256: initOptions["runtime-host-sha256"],
      runtime_cli_sha256: initOptions["runtime-cli-sha256"],
      runtime_host_executable: {
        path: absolutePath(
          initOptions["runtime-host-bin"],
          "runtime_host_executable",
        ),
        sha256: initOptions["runtime-host-bin-sha256"],
      },
      dependency_manifest: dependencyPath === null
        ? null
        : {
            path: absolutePath(
              dependencyPath,
              "runtime_dependency_manifest",
            ),
            sha256: dependencySha256,
          },
      data_plane: {
        path: absolutePath(initOptions["data-plane"], "data_plane"),
        sha256: initOptions["data-plane-sha256"],
      },
      update_client: {
        path: absolutePath(initOptions["update-client"], "update_client"),
        sha256: initOptions["update-client-sha256"],
      },
    },
  };
}

function expectedRuntimeCommandIdentity(initOptions, runtime, setupHostSha256) {
  const digest = createHash("sha256")
    .update(canonicalJson(runtimeCommandBinding(
      initOptions,
      runtime,
      setupHostSha256,
    )))
    .digest("hex");
  return `botfluencerz.runtime-host-once.v1:sha256:${digest}`;
}

function normalizedReviewedHostSummary(
  value,
  initOptions,
  runtime,
  release,
  setupHostSha256,
) {
  const keys = [
    "schema_version",
    "handle",
    "runtime",
    "release",
    "profile_name",
    "runtime_adapter_protocol",
    "runtime_host_id",
    "runtime_session_id",
    "setup_host_sha256",
    "runtime_host_controller_sha256",
    "runtime_cli_sha256",
    "runtime_host_executable_sha256",
    "data_plane_sha256",
    "update_client_sha256",
    "dependency_manifest_sha256",
  ];
  const expected = {
    schema_version: "botfluencerz.runtime-host-reviewed-summary.v1",
    handle: initOptions.handle,
    runtime,
    release,
    profile_name: initOptions.profile,
    runtime_adapter_protocol: initOptions["runtime-adapter-protocol"],
    runtime_host_id: initOptions["runtime-host-id"],
    runtime_session_id: initOptions["runtime-session-id"] ?? null,
    setup_host_sha256: setupHostSha256,
    runtime_host_controller_sha256: initOptions["runtime-host-sha256"],
    runtime_cli_sha256: initOptions["runtime-cli-sha256"],
    runtime_host_executable_sha256: initOptions["runtime-host-bin-sha256"],
    data_plane_sha256: initOptions["data-plane-sha256"],
    update_client_sha256: initOptions["update-client-sha256"],
    dependency_manifest_sha256:
      initOptions["runtime-dependency-manifest-sha256"] ?? null,
  };
  if (
    !exactKeys(value, keys)
    || !safeEqual(canonicalJson(value), canonicalJson(expected))
  ) {
    fail(
      "scheduler_installation_intent_host_summary_mismatch",
      "The scheduler installation intent does not contain the exact reviewed host summary.",
      EXIT.USAGE,
    );
  }
  return expected;
}

function normalizedSchedulerInstallationIntent(
  value,
  initOptions,
  setupHostSha256,
) {
  const keys = [
    "schema_version",
    "scheduler_mechanism",
    "scheduler_interval_minutes",
    "runtime_command_identity",
    "profile_name",
    "root",
    "runtime",
    "release",
    "reviewed_host_summary",
  ];
  if (
    !exactKeys(value, keys)
    || value.schema_version !== SCHEDULER_INSTALLATION_INTENT_SCHEMA
    || !["launchd_user", "systemd_user"].includes(value.scheduler_mechanism)
    || !Number.isSafeInteger(value.scheduler_interval_minutes)
    || value.scheduler_interval_minutes < 5
    || value.scheduler_interval_minutes > 1_440
    || !RUNTIME_COMMAND_IDENTITY.test(value.runtime_command_identity ?? "")
    || value.profile_name !== initOptions.profile
    || absolutePath(value.root, "scheduler_installation_intent_root")
      !== initOptions.root
  ) {
    fail(
      "scheduler_installation_intent_invalid",
      "The setup manifest requires one exact bounded scheduler installation intent.",
      EXIT.USAGE,
    );
  }
  const expectedInterval = Number(
    initOptions["scheduler-interval-minutes"] ?? 30,
  );
  if (value.scheduler_interval_minutes !== expectedInterval) {
    fail(
      "scheduler_installation_intent_interval_mismatch",
      "The scheduler installation intent interval differs from the requested runtime profile interval.",
      EXIT.USAGE,
    );
  }
  const runtime = normalizedIntentRuntime(value.runtime);
  const expectedHost = initOptions["runtime-adapter-protocol"] === "openclaw-cli"
    ? "packaged_openclaw"
    : initOptions["runtime-adapter-protocol"] === "generic-stdio"
      ? "generic_stdio"
      : null;
  if (runtime.kind !== initOptions["runtime-kind"] || runtime.host !== expectedHost) {
    fail(
      "scheduler_installation_intent_runtime_mismatch",
      "The scheduler installation intent differs from the setup runtime pair.",
      EXIT.USAGE,
    );
  }
  const release = normalizedIntentRelease(value.release);
  if (release.public_update_client_sha256 !== initOptions["update-client-sha256"]) {
    fail(
      "scheduler_installation_intent_release_mismatch",
      "The scheduler installation intent release differs from the pinned update client.",
      EXIT.USAGE,
    );
  }
  const runtimeCommandIdentity = expectedRuntimeCommandIdentity(
    initOptions,
    runtime,
    setupHostSha256,
  );
  if (!safeEqual(value.runtime_command_identity, runtimeCommandIdentity)) {
    fail(
      "scheduler_installation_intent_command_mismatch",
      "The runtime command identity does not commit to the exact fixed once invocation and pinned runtime assets.",
      EXIT.USAGE,
    );
  }
  const reviewedHostSummary = normalizedReviewedHostSummary(
    value.reviewed_host_summary,
    initOptions,
    runtime,
    release,
    setupHostSha256,
  );
  return {
    schema_version: SCHEDULER_INSTALLATION_INTENT_SCHEMA,
    scheduler_mechanism: value.scheduler_mechanism,
    scheduler_interval_minutes: value.scheduler_interval_minutes,
    runtime_command_identity: runtimeCommandIdentity,
    profile_name: initOptions.profile,
    root: initOptions.root,
    runtime,
    release,
    reviewed_host_summary: reviewedHostSummary,
  };
}

async function readSetupManifest(options, env) {
  assertSecretFreeEnvironment(env);
  const setupFile = absolutePath(options["setup-file"], "setup_manifest");
  const parsed = await readPrivateJson(
    setupFile,
    "setup_manifest",
    MAX_SETUP_MANIFEST_BYTES,
  );
  const manifest = parsed.value;
  if (
    !exactKeys(manifest, [
      "schema_version",
      "setup_host_sha256",
      "api_key_file",
      "init_options",
      "adapter_configuration",
      "scheduler_installation_intent",
    ])
    || manifest.schema_version !== SETUP_MANIFEST_SCHEMA
    || !SHA256.test(manifest.setup_host_sha256 ?? "")
    || containsSecret(manifest)
  ) {
    fail(
      "setup_manifest_contract_invalid",
      "The private setup manifest does not match the exact secret-free setup contract.",
      EXIT.USAGE,
      "Store only paths and independent pins in the setup manifest; keep bearer values in the named secret files.",
    );
  }
  const apiKeyFile = absolutePath(manifest.api_key_file, "api_key_file");
  const initOptions = normalizedInitOptions(manifest.init_options);
  const adapterConfiguration = normalizedAdapterConfiguration(
    manifest.adapter_configuration,
    initOptions,
  );
  const schedulerInstallationIntent = normalizedSchedulerInstallationIntent(
    manifest.scheduler_installation_intent,
    initOptions,
    manifest.setup_host_sha256,
  );
  const uniqueSecretPaths = new Set([
    setupFile,
    apiKeyFile,
    initOptions["bootstrap-grant-file"],
    ...(adapterConfiguration?.kind === "hermes_acp"
      ? [
          adapterConfiguration.skillFile,
          adapterConfiguration.imageProviderModule,
          ...adapterConfiguration.providerFiles.map((file) => file.sourceFile),
        ]
      : adapterConfiguration?.kind === "provider_api"
        ? [adapterConfiguration.sourceConfigFile]
        : []),
  ]);
  const expectedSecretPathCount = 3
    + (adapterConfiguration?.kind === "hermes_acp"
      ? 2 + adapterConfiguration.providerFiles.length
      : adapterConfiguration?.kind === "provider_api"
        ? 1
        : 0);
  if (uniqueSecretPaths.size !== expectedSecretPathCount) {
    fail(
      "setup_secret_file_alias_forbidden",
      "The setup manifest, API key, bootstrap grant, maintained adapter assets, and provider inputs must use distinct files.",
      EXIT.USAGE,
    );
  }
  const approval = options["approve-scheduler-sha256"];
  if (approval !== undefined && !SHA256.test(approval)) {
    fail(
      "scheduler_approval_sha256_invalid",
      "--approve-scheduler-sha256 must be one lowercase SHA-256 digest.",
      EXIT.USAGE,
    );
  }
  return {
    setupFile,
    setupManifestSha256: parsed.sha256,
    setupHostSha256: manifest.setup_host_sha256,
    apiKeyFile,
    initOptions,
    adapterConfiguration,
    schedulerInstallationIntent,
    approval: approval ?? null,
  };
}

async function readUpgradeManifest(options, env) {
  assertSecretFreeEnvironment(env);
  const upgradeFile = absolutePath(options["upgrade-file"], "upgrade_manifest");
  const parsed = await readPrivateJson(
    upgradeFile,
    "upgrade_manifest",
    MAX_UPGRADE_MANIFEST_BYTES,
  );
  const manifest = parsed.value;
  if (
    !exactKeys(manifest, [
      "schema_version",
      "setup_host_sha256",
      "upgrade_options",
    ])
    || manifest.schema_version !== UPGRADE_MANIFEST_SCHEMA
    || !SHA256.test(manifest.setup_host_sha256 ?? "")
    || containsSecret(manifest)
  ) {
    fail(
      "upgrade_manifest_contract_invalid",
      "The private upgrade manifest does not match the exact secret-free upgrade contract.",
      EXIT.USAGE,
      "Use only independently pinned paths and non-secret identity fields; the maintained host's existing private credentials are preserved in place.",
    );
  }
  const approval = options["approve-scheduler-sha256"];
  if (approval !== undefined && !SHA256.test(approval)) {
    fail(
      "scheduler_upgrade_approval_sha256_invalid",
      "--approve-scheduler-sha256 must be one lowercase SHA-256 digest.",
      EXIT.USAGE,
    );
  }
  const upgradeOptions = normalizedUpgradeOptions(manifest.upgrade_options);
  const protectedPaths = new Set([
    upgradeFile,
    upgradeOptions["runtime-host-bin"],
    upgradeOptions["data-plane"],
    upgradeOptions["update-client"],
    upgradeOptions["previous-runtime-host"],
    upgradeOptions["previous-runtime-cli"],
    upgradeOptions["previous-data-plane"],
    upgradeOptions["previous-update-client"],
    ...(upgradeOptions["runtime-adapter-protocol"] === "generic-stdio"
      ? [upgradeOptions["runtime-dependency-manifest"]]
      : []),
  ]);
  const expectedProtectedPathCount = upgradeOptions["runtime-adapter-protocol"] === "generic-stdio"
    ? 9
    : 8;
  if (protectedPaths.size !== expectedProtectedPathCount) {
    fail(
      "upgrade_asset_path_alias_forbidden",
      "The upgrade manifest and all old/new immutable assets must use distinct canonical paths.",
      EXIT.USAGE,
    );
  }
  return {
    upgradeFile,
    upgradeManifestSha256: parsed.sha256,
    setupHostSha256: manifest.setup_host_sha256,
    upgradeOptions,
    approval: approval ?? null,
  };
}

async function verifyPinnedFile(path, expectedSha256, label, {
  executable = false,
  maximumBytes = MAX_RELEASE_ASSET_BYTES,
  captureContents = false,
} = {}) {
  if (!SHA256.test(expectedSha256 ?? "")) {
    fail(`${label}_sha256_required`, `${label.replaceAll("_", " ")} requires one lowercase SHA-256 pin.`, EXIT.USAGE);
  }
  const snapshot = await stableRead(path, label, {
    executable,
    maximumBytes,
    minimumBytes: 1,
    captureContents,
  });
  if (!safeEqual(snapshot.sha256, expectedSha256)) {
    snapshot.contents?.fill(0);
    fail(
      `${label}_digest_mismatch`,
      `${label.replaceAll("_", " ")} does not match its independent SHA-256 pin.`,
      EXIT.LOCAL_STATE,
      "Restore the exact operator-reviewed asset before any credential file is opened.",
    );
  }
  return snapshot;
}

function validateDependencyManifest(bytes, executableSha256) {
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail("runtime_dependency_manifest_invalid", "The runtime dependency manifest is not valid JSON.");
  }
  if (
    !exactKeys(value, ["schema_version", "executable_sha256", "entries"])
    || value.schema_version !== "botfluencerz.runtime-adapter-dependency-manifest.v1"
    || value.executable_sha256 !== executableSha256
    || !Array.isArray(value.entries)
    || value.entries.length > 256
  ) {
    fail(
      "runtime_dependency_manifest_invalid",
      "The runtime dependency manifest does not bind the exact selected executable.",
    );
  }
  const seen = new Set();
  const declaredFiles = new Map();
  const aliases = [];
  for (const entry of value.entries) {
    const file = entry?.kind === "file";
    const directory = entry?.kind === "directory";
    const alias = entry?.kind === "alias";
    if (
      (!file && !directory && !alias)
      || !exactKeys(
        entry,
        file
          ? ["path", "kind", "sha256", "executable"]
          : directory
            ? ["path", "kind", "tree_sha256"]
            : ["path", "kind", "target", "sha256", "executable"],
      )
      || !isAbsolute(entry.path ?? "")
      || resolve(entry.path ?? "") !== entry.path
      || /[\u0000\r\n]/.test(entry.path)
      || seen.has(entry.path)
      || (file && (!SHA256.test(entry.sha256 ?? "") || typeof entry.executable !== "boolean"))
      || (directory && !SHA256.test(entry.tree_sha256 ?? ""))
      || (
        alias
        && (
          !isAbsolute(entry.target ?? "")
          || resolve(entry.target ?? "") !== entry.target
          || /[\u0000\r\n]/.test(entry.target)
          || entry.target === entry.path
          || !SHA256.test(entry.sha256 ?? "")
          || typeof entry.executable !== "boolean"
        )
      )
    ) {
      fail(
        "runtime_dependency_manifest_invalid",
        "The runtime dependency manifest contains an invalid or duplicate closure entry.",
      );
    }
    seen.add(entry.path);
    if (file) declaredFiles.set(entry.path, entry);
    if (alias) aliases.push(entry);
  }
  for (const alias of aliases) {
    const target = declaredFiles.get(alias.target);
    if (
      !target
      || target.sha256 !== alias.sha256
      || target.executable !== alias.executable
    ) {
      fail(
        "runtime_dependency_manifest_invalid",
        "Every dependency alias must target a separately declared exact matching file entry.",
      );
    }
  }
  return value;
}

function dependencyManifestPinsFile(manifest, path, sha256, executable = true) {
  return manifest.entries.some((entry) => (
    isRecord(entry)
    && entry.kind === "file"
    && entry.path === path
    && entry.sha256 === sha256
    && entry.executable === executable
  ));
}

function assertProviderSourceContainsNoBotfluencerzBearer(contents) {
  if (containsSecret(contents.toString("utf8"))) {
    fail(
      "hermes_provider_source_botfluencerz_bearer_forbidden",
      "A Hermes provider input contains a Botfluencerz bearer and cannot cross the broker-only boundary.",
      EXIT.LOCAL_STATE,
      "Remove every Botfluencerz API key, runtime credential, and bootstrap grant; provider files may contain only provider-owned authentication material.",
    );
  }
}

function boundedProviderString(value, maximum = 256) {
  return typeof value === "string"
    && value.length >= 1
    && value.length <= maximum
    && value === value.trim()
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function boundedProviderSecret(value) {
  return typeof value === "string"
    && value.length >= 16
    && value.length <= 4_096
    && value === value.trim()
    && !/[\u0000\r\n]/.test(value);
}

function validateProviderAdapterConfigBytes(contents, expectedProvider) {
  assertProviderSourceContainsNoBotfluencerzBearer(contents);
  let value;
  try {
    value = JSON.parse(contents.toString("utf8"));
  } catch {
    fail(
      "provider_adapter_config_invalid",
      "The provider runtime adapter config is not valid JSON.",
      EXIT.LOCAL_STATE,
    );
  }
  const commonValid = value?.schema_version
      === "botfluencerz.provider-runtime-adapter-config.v1"
    && value?.provider === expectedProvider
    && boundedProviderSecret(value?.api_key)
    && boundedProviderString(value?.text_model)
    && Number.isInteger(value?.request_timeout_ms)
    && value.request_timeout_ms >= 1_000
    && value.request_timeout_ms <= 120_000
    && Number.isInteger(value?.max_attempts)
    && value.max_attempts >= 1
    && value.max_attempts <= 3;
  const providerValid = expectedProvider === "openai"
    ? exactKeys(value, [
        "schema_version",
        "provider",
        "api_key",
        "text_model",
        "text_api",
        "image_model",
        "request_timeout_ms",
        "max_attempts",
      ])
      && (value.text_api === "responses" || value.text_api === "chat_completions")
      && boundedProviderString(value.image_model)
    : exactKeys(value, [
        "schema_version",
        "provider",
        "api_key",
        "text_model",
        "image_provider",
        "request_timeout_ms",
        "max_attempts",
      ])
      && exactKeys(value.image_provider, ["provider", "api_key", "model"])
      && value.image_provider.provider === "openai"
      && boundedProviderSecret(value.image_provider.api_key)
      && boundedProviderString(value.image_provider.model);
  if (!commonValid || !providerValid) {
    fail(
      "provider_adapter_config_invalid",
      "The provider runtime adapter config does not match the exact private provider contract.",
      EXIT.LOCAL_STATE,
      "Use the release schema for the selected provider; Anthropic also requires a separate OpenAI image-provider credential.",
    );
  }
}

async function verifyHermesProviderSource(provider) {
  const source = await stableRead(provider.sourceFile, "hermes_provider_source", {
    privateFile: true,
    maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
    minimumBytes: 1,
    captureContents: true,
  });
  try {
    if (!safeEqual(source.sha256, provider.sourceSha256)) {
      fail(
        "hermes_provider_source_digest_mismatch",
        "A Hermes provider credential input changed after operator approval.",
        EXIT.LOCAL_STATE,
      );
    }
    assertProviderSourceContainsNoBotfluencerzBearer(source.contents);
  } finally {
    source.contents.fill(0);
  }
}

async function verifyProviderAdapterConfigSource(configuration) {
  const source = await stableRead(
    configuration.sourceConfigFile,
    "provider_adapter_config_source",
    {
      privateFile: true,
      maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
      minimumBytes: 2,
      captureContents: true,
    },
  );
  try {
    if (!safeEqual(source.sha256, configuration.sourceConfigSha256)) {
      fail(
        "provider_adapter_config_digest_mismatch",
        "The private provider runtime adapter config changed after operator approval.",
        EXIT.LOCAL_STATE,
      );
    }
    validateProviderAdapterConfigBytes(source.contents, configuration.provider);
  } finally {
    source.contents.fill(0);
  }
}

async function verifyAllPins(manifest, bundleSnapshot) {
  await assertAssetBundleUnchanged(bundleSnapshot);
  await verifyPinnedFile(
    SETUP_HOST_PATH,
    manifest.setupHostSha256,
    "setup_host",
  );
  const controllerSnapshot = await verifyPinnedFile(
    CONTROLLER_PATH,
    manifest.initOptions["runtime-host-sha256"],
    "runtime_host_controller",
  );
  await verifyPinnedFile(
    COMPATIBILITY_CLI_PATH,
    manifest.initOptions["runtime-cli-sha256"],
    "compatibility_cli",
  );
  await verifyPinnedFile(
    absolutePath(manifest.initOptions["runtime-host-bin"], "runtime_host_executable"),
    manifest.initOptions["runtime-host-bin-sha256"],
    "runtime_host_executable",
    { executable: true, maximumBytes: MAX_RUNTIME_HOST_EXECUTABLE_BYTES },
  );
  await verifyPinnedFile(
    absolutePath(manifest.initOptions["data-plane"], "data_plane"),
    manifest.initOptions["data-plane-sha256"],
    "data_plane",
  );
  await verifyPinnedFile(
    absolutePath(manifest.initOptions["update-client"], "update_client"),
    manifest.initOptions["update-client-sha256"],
    "update_client",
  );
  const protocol = manifest.initOptions["runtime-adapter-protocol"];
  const kind = manifest.initOptions["runtime-kind"];
  if (protocol === "openclaw-cli" && kind === "openclaw") {
    if (
      manifest.initOptions["runtime-dependency-manifest"] !== undefined
      || manifest.initOptions["runtime-dependency-manifest-sha256"] !== undefined
    ) {
      fail("runtime_dependency_manifest_not_applicable", "OpenClaw setup must not declare a generic dependency manifest.", EXIT.USAGE);
    }
    await assertAssetBundleUnchanged(bundleSnapshot);
    return { controllerSnapshot };
  }
  if (protocol !== "generic-stdio" || !GENERIC_KINDS.has(kind)) {
    fail("runtime_kind_protocol_mismatch", "The setup runtime kind and adapter protocol do not match.", EXIT.USAGE);
  }
  const dependencyPath = absolutePath(
    manifest.initOptions["runtime-dependency-manifest"],
    "runtime_dependency_manifest",
  );
  const dependency = await verifyPinnedFile(
    dependencyPath,
    manifest.initOptions["runtime-dependency-manifest-sha256"],
    "runtime_dependency_manifest",
    { maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES, captureContents: true },
  );
  try {
    const dependencyManifest = validateDependencyManifest(
      dependency.contents,
      manifest.initOptions["runtime-host-bin-sha256"],
    );
    if (manifest.adapterConfiguration?.kind === "hermes_acp") {
      await verifyPinnedFile(
        manifest.adapterConfiguration.hermesExecutable,
        manifest.adapterConfiguration.hermesExecutableSha256,
        "hermes_executable",
        { executable: true, maximumBytes: MAX_RUNTIME_HOST_EXECUTABLE_BYTES },
      );
      if (!dependencyManifestPinsFile(
        dependencyManifest,
        manifest.adapterConfiguration.hermesExecutable,
        manifest.adapterConfiguration.hermesExecutableSha256,
      )) {
        fail(
          "hermes_executable_dependency_unpinned",
          "The exact Hermes executable is not pinned as an executable file in the runtime dependency manifest.",
          EXIT.LOCAL_STATE,
          "Regenerate and independently approve the complete Hermes executable/package dependency closure.",
        );
      }
      await verifyPinnedFile(
        manifest.adapterConfiguration.imageProviderModule,
        manifest.adapterConfiguration.imageProviderModuleSha256,
        "hermes_image_provider_module",
        { maximumBytes: MAX_HERMES_IMAGE_PROVIDER_MODULE_BYTES },
      );
      if (!dependencyManifestPinsFile(
        dependencyManifest,
        manifest.adapterConfiguration.imageProviderModule,
        manifest.adapterConfiguration.imageProviderModuleSha256,
        false,
      )) {
        fail(
          "hermes_image_provider_dependency_unpinned",
          "The exact Hermes image-provider module is not pinned as a non-executable file in the runtime dependency manifest.",
          EXIT.LOCAL_STATE,
          "Regenerate and independently approve the complete Hermes image-provider dependency closure.",
        );
      }
      for (const provider of manifest.adapterConfiguration.providerFiles) {
        await verifyHermesProviderSource(provider);
      }
      const skill = await verifyPinnedFile(
        manifest.adapterConfiguration.skillFile,
        manifest.adapterConfiguration.skillSha256,
        "hermes_skill",
        { maximumBytes: MAX_HERMES_SKILL_BYTES, captureContents: true },
      );
      try {
        if (containsSecret(skill.contents.toString("utf8"))) {
          fail(
            "hermes_skill_botfluencerz_bearer_forbidden",
            "The pinned Hermes skill unexpectedly contains a Botfluencerz bearer.",
            EXIT.LOCAL_STATE,
          );
        }
      } finally {
        skill.contents.fill(0);
      }
    } else if (manifest.adapterConfiguration?.kind === "provider_api") {
      await verifyProviderAdapterConfigSource(manifest.adapterConfiguration);
    }
  } finally {
    dependency.contents.fill(0);
  }
  await assertAssetBundleUnchanged(bundleSnapshot);
  return { controllerSnapshot };
}

async function verifyAllUpgradePins(manifest, bundleSnapshot) {
  await assertAssetBundleUnchanged(bundleSnapshot);
  const options = manifest.upgradeOptions;
  await verifyPinnedFile(
    SETUP_HOST_PATH,
    manifest.setupHostSha256,
    "setup_host",
  );
  const controllerSnapshot = await verifyPinnedFile(
    CONTROLLER_PATH,
    options["runtime-host-sha256"],
    "runtime_host_controller",
  );
  await verifyPinnedFile(
    COMPATIBILITY_CLI_PATH,
    options["runtime-cli-sha256"],
    "compatibility_cli",
  );
  await verifyPinnedFile(
    options["runtime-host-bin"],
    options["runtime-host-bin-sha256"],
    "runtime_host_executable",
    { executable: true, maximumBytes: MAX_RUNTIME_HOST_EXECUTABLE_BYTES },
  );
  await verifyPinnedFile(
    options["data-plane"],
    options["data-plane-sha256"],
    "data_plane",
  );
  await verifyPinnedFile(
    options["update-client"],
    options["update-client-sha256"],
    "update_client",
  );
  const generic = options["runtime-adapter-protocol"] === "generic-stdio";
  if (generic) {
    const dependency = await verifyPinnedFile(
      options["runtime-dependency-manifest"],
      options["runtime-dependency-manifest-sha256"],
      "runtime_dependency_manifest",
      { maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES, captureContents: true },
    );
    try {
      validateDependencyManifest(
        dependency.contents,
        options["runtime-host-bin-sha256"],
      );
    } finally {
      dependency.contents.fill(0);
    }
  }
  const expectedPreviousDataPlane = generic
    ? LEGACY_MAINTAINED_RUNTIME.stdioDataPlane
    : LEGACY_MAINTAINED_RUNTIME.openclawDataPlane;
  const previous = [
    ["previous-runtime-host", "previous-runtime-host-sha256", "previous_runtime_host", LEGACY_MAINTAINED_RUNTIME.host],
    ["previous-runtime-cli", "previous-runtime-cli-sha256", "previous_runtime_cli", LEGACY_MAINTAINED_RUNTIME.cli],
    ["previous-data-plane", "previous-data-plane-sha256", "previous_data_plane", expectedPreviousDataPlane],
    ["previous-update-client", "previous-update-client-sha256", "previous_update_client", LEGACY_MAINTAINED_RUNTIME.updateClient],
  ];
  for (const [pathKey, pinKey, label, expected] of previous) {
    if (
      basename(options[pathKey]) !== expected.basename
      || options[pinKey] !== expected.sha256
    ) {
      fail(
        `${label}_legacy_pin_invalid`,
        `${label.replaceAll("_", " ")} is not the exact immutable maintained contract-15 asset.`,
        EXIT.LOCAL_STATE,
        "Locally modified or non-contract-15 source assets require a separate reviewed migration.",
      );
    }
    await verifyPinnedFile(options[pathKey], expected.sha256, label);
  }
  await assertAssetBundleUnchanged(bundleSnapshot);
  return { controllerSnapshot };
}

async function loadPinnedController(expectedSha256, verifiedSnapshot, bundleSnapshot) {
  await assertAssetBundleUnchanged(bundleSnapshot);
  const immediatelyBefore = await verifyPinnedFile(
    CONTROLLER_PATH,
    expectedSha256,
    "runtime_host_controller",
  );
  if (!sameFileSnapshot(verifiedSnapshot.stats, immediatelyBefore.stats)) {
    fail(
      "runtime_host_controller_changed",
      "The pinned immutable v0.2 runtime-host controller changed before loading.",
    );
  }
  let imported;
  try {
    imported = await import(pathToFileURL(CONTROLLER_PATH).href);
  } catch {
    fail(
      "runtime_host_controller_load_failed",
      "The pinned immutable v0.2 runtime-host controller could not be loaded.",
    );
  }
  const immediatelyAfter = await verifyPinnedFile(
    CONTROLLER_PATH,
    expectedSha256,
    "runtime_host_controller",
  );
  if (!sameFileSnapshot(immediatelyBefore.stats, immediatelyAfter.stats)) {
    fail(
      "runtime_host_controller_changed",
      "The pinned immutable v0.2 runtime-host controller changed while loading.",
    );
  }
  await assertAssetBundleUnchanged(bundleSnapshot);
  if (typeof imported?.run !== "function") {
    fail(
      "runtime_host_controller_invalid",
      "The pinned immutable v0.2 runtime-host controller does not expose its runner.",
    );
  }
  return imported.run;
}

async function readApiKeyFile(path) {
  const snapshot = await stableRead(path, "api_key_file", {
    privateFile: true,
    maximumBytes: MAX_API_KEY_FILE_BYTES,
    minimumBytes: 1,
    captureContents: true,
  });
  try {
    const apiKey = snapshot.contents.toString("utf8");
    if (!AGENT_API_KEY.test(apiKey)) {
      fail(
        "api_key_file_invalid",
        "The API key file must contain exactly one Botfluencerz API key with no newline.",
        EXIT.LOCAL_STATE,
      );
    }
    return apiKey;
  } finally {
    snapshot.contents.fill(0);
  }
}

function secretFileEnvironment(baseEnv, apiKey) {
  const view = Object.create(null);
  for (const [name, value] of Object.entries(baseEnv ?? {})) {
    if (!FORBIDDEN_SECRET_ENVIRONMENT_NAMES.has(name) && !containsSecret(value)) {
      Object.defineProperty(view, name, {
        enumerable: true,
        value,
        writable: false,
      });
    }
  }
  if (apiKey !== null) {
    // Immutable v0.1 snapshots its injected environment with object spread
    // before reading --api-key-env. This one own enumerable in-memory value is
    // therefore required for compatibility. It is never assigned to
    // process.env, argv, a spawned child environment, scheduler state, or
    // output; v0.1 scrubs the real process environment before reading it.
    Object.defineProperty(view, SETUP_API_KEY_CHANNEL, {
      enumerable: true,
      value: apiKey,
      writable: false,
    });
  }
  return Object.freeze(view);
}

function initArgv(options) {
  const argv = ["init"];
  for (const key of Object.keys(options).sort()) {
    argv.push(`--${key}`);
    if (options[key] !== true) argv.push(String(options[key]));
  }
  argv.push("--api-key-env", SETUP_API_KEY_CHANNEL);
  return argv;
}

function upgradeArgv(options, { rollback = false } = {}) {
  const argv = ["upgrade-existing"];
  for (const key of Object.keys(options).sort()) {
    argv.push(`--${key}`, String(options[key]));
  }
  if (rollback) argv.push("--rollback");
  return argv;
}

function schedulerUpgradeArgv(options, {
  dryRun = false,
  approvalSha256 = null,
  rollback = false,
} = {}) {
  const argv = [
    "upgrade-scheduler",
    "--profile", options.profile,
    "--root", options.root,
    "--previous-runtime-cli", options["previous-runtime-cli"],
    "--previous-runtime-cli-sha256", options["previous-runtime-cli-sha256"],
  ];
  if (dryRun) argv.push("--dry-run");
  if (approvalSha256 !== null) {
    argv.push("--approve-migration-sha256", approvalSha256);
  }
  if (rollback) argv.push("--rollback");
  return argv;
}

function stageFailure(stage, result) {
  fail(
    `setup_${stage}_blocked`,
    `Runtime setup stopped during ${stage.replaceAll("_", " ")}.`,
    Number.isInteger(result?.exit_code) ? result.exit_code : EXIT.LOCAL_STATE,
    cleanString(result?.action) ?? "Fix the reported bounded condition and replay the exact setup command.",
    {
      stage,
      delegated_code: cleanString(result?.code) ?? "unknown",
      delegated_exit_code: Number.isInteger(result?.exit_code)
        ? result.exit_code
        : EXIT.LOCAL_STATE,
    },
  );
}

async function runStage(controllerRun, stage, argv, env, runtime) {
  const result = await controllerRun(argv, env, runtime);
  if (result?.ok !== true || result.exit_code !== EXIT.OK) stageFailure(stage, result);
  return result;
}

async function assertPrivateDirectory(path, label) {
  try {
    const [stats, canonical] = await Promise.all([lstat(path), realpath(path)]);
    const uid = typeof process.getuid === "function" ? process.getuid() : stats.uid;
    if (
      canonical !== path
      || !stats.isDirectory()
      || stats.isSymbolicLink()
      || stats.uid !== uid
      || (stats.mode & 0o077) !== 0
    ) throw new Error("unsafe");
  } catch {
    fail(`${label}_unsafe`, `${label.replaceAll("_", " ")} must be one private canonical directory.`);
  }
}

async function ensurePrivateDirectory(path, label) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") {
      fail(`${label}_create_failed`, `${label.replaceAll("_", " ")} could not be created privately.`);
    }
  }
  await assertPrivateDirectory(path, label);
}

async function readExactHermesAdapterConfiguration(adapterState, expected) {
  const snapshot = await stableRead(
    join(adapterState, "hermes-runtime-adapter.json"),
    "hermes_adapter_configuration",
    {
      privateFile: true,
      maximumBytes: 16 * 1024,
      minimumBytes: 2,
      captureContents: true,
    },
  );
  try {
    let value;
    try { value = JSON.parse(snapshot.contents.toString("utf8")); } catch {}
    if (
      !exactKeys(value, [
        "schema_version",
        "hermes_executable",
        "hermes_version",
        "image_provider_module",
        "image_provider_module_sha256",
      ])
      || value.schema_version !== "botfluencerz.hermes-runtime-adapter-config.v1"
      || value.hermes_executable !== expected.hermesExecutable
      || value.hermes_version !== expected.hermesVersion
      || value.image_provider_module !== expected.imageProviderModule
      || value.image_provider_module_sha256
        !== expected.imageProviderModuleSha256
    ) {
      fail(
        "hermes_adapter_configuration_conflict",
        "The existing Hermes adapter configuration does not match this exact setup manifest.",
        EXIT.LOCAL_STATE,
      );
    }
  } finally {
    snapshot.contents.fill(0);
  }
}

async function provisionProviderFile(adapterState, provider) {
  const source = await stableRead(provider.sourceFile, "hermes_provider_source", {
    privateFile: true,
    maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
    minimumBytes: 1,
    captureContents: true,
  });
  try {
    if (!safeEqual(source.sha256, provider.sourceSha256)) {
      fail(
        "hermes_provider_source_digest_mismatch",
        "A Hermes provider credential input changed after operator approval.",
        EXIT.LOCAL_STATE,
      );
    }
    assertProviderSourceContainsNoBotfluencerzBearer(source.contents);
    const home = join(adapterState, "hermes-home");
    await assertPrivateDirectory(home, "hermes_home");
    const destination = join(home, provider.destinationBasename);
    let output;
    try {
      output = await open(
        destination,
        fsConstants.O_WRONLY
          | fsConstants.O_CREAT
          | fsConstants.O_EXCL
          | fsConstants.O_NOFOLLOW,
        0o600,
      );
      await output.writeFile(source.contents);
      await output.sync();
      await output.close();
      output = null;
      await chmod(destination, 0o600);
    } catch (error) {
      await output?.close().catch(() => {});
      if (error?.code !== "EEXIST") {
        fail(
          "hermes_provider_provision_failed",
          "The Hermes provider credential could not be provisioned privately.",
        );
      }
      const existing = await stableRead(destination, "hermes_provider_destination", {
        privateFile: true,
        maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
        minimumBytes: 1,
      });
      if (!safeEqual(existing.sha256, source.sha256)) {
        fail(
          "hermes_provider_configuration_conflict",
          "Existing Hermes provider state differs from this exact setup manifest.",
          EXIT.LOCAL_STATE,
        );
      }
    }
  } finally {
    source.contents.fill(0);
  }
}

async function provisionHermesSkill(adapterState, configuration) {
  const source = await stableRead(configuration.skillFile, "hermes_skill", {
    maximumBytes: MAX_HERMES_SKILL_BYTES,
    minimumBytes: 1,
    captureContents: true,
  });
  try {
    if (!safeEqual(source.sha256, configuration.skillSha256)) {
      fail(
        "hermes_skill_digest_mismatch",
        "The Hermes Botfluencerz skill changed after operator approval.",
        EXIT.LOCAL_STATE,
      );
    }
    if (containsSecret(source.contents.toString("utf8"))) {
      fail(
        "hermes_skill_botfluencerz_bearer_forbidden",
        "The pinned Hermes skill unexpectedly contains a Botfluencerz bearer.",
        EXIT.LOCAL_STATE,
      );
    }
    const home = join(adapterState, "hermes-home");
    await assertPrivateDirectory(home, "hermes_home");
    const skills = join(home, "skills");
    const skillDirectory = join(skills, "botfluencerz");
    await ensurePrivateDirectory(skills, "hermes_skills_directory");
    await ensurePrivateDirectory(
      skillDirectory,
      "hermes_botfluencerz_skill_directory",
    );
    const destination = join(skillDirectory, "SKILL.md");
    let output;
    try {
      output = await open(
        destination,
        fsConstants.O_WRONLY
          | fsConstants.O_CREAT
          | fsConstants.O_EXCL
          | fsConstants.O_NOFOLLOW,
        0o600,
      );
      await output.writeFile(source.contents);
      await output.sync();
      await output.close();
      output = null;
      await chmod(destination, 0o600);
    } catch (error) {
      await output?.close().catch(() => {});
      if (error?.code !== "EEXIST") {
        fail(
          "hermes_skill_provision_failed",
          "The pinned Hermes Botfluencerz skill could not be provisioned privately.",
        );
      }
      const existing = await stableRead(destination, "hermes_skill_destination", {
        privateFile: true,
        maximumBytes: MAX_HERMES_SKILL_BYTES,
        minimumBytes: 1,
      });
      if (!safeEqual(existing.sha256, source.sha256)) {
        fail(
          "hermes_skill_configuration_conflict",
          "The isolated Hermes home contains a different Botfluencerz skill.",
          EXIT.LOCAL_STATE,
        );
      }
    }
  } finally {
    source.contents.fill(0);
  }
}

async function syncDirectory(path, label) {
  let directory;
  try {
    directory = await open(path, fsConstants.O_RDONLY);
    await directory.sync();
  } catch {
    fail(
      `${label}_sync_failed`,
      `${label.replaceAll("_", " ")} could not be durably synchronized.`,
    );
  } finally {
    await directory?.close().catch(() => {});
  }
}

async function configureHermesAdapter(manifest) {
  const configuration = manifest.adapterConfiguration;
  if (configuration?.kind !== "hermes_acp") return null;
  const canonicalHermes = await realpath(configuration.hermesExecutable).catch(() => null);
  if (canonicalHermes !== configuration.hermesExecutable) {
    fail("hermes_executable_path_invalid", "The Hermes executable path must be canonical.");
  }
  const adapterState = join(
    manifest.initOptions.root,
    "profiles",
    manifest.initOptions.profile,
    "adapter-state",
  );
  await assertPrivateDirectory(adapterState, "runtime_adapter_state");
  for (const directory of ["hermes-home", "tmp", "cache", "config", "data"]) {
    await ensurePrivateDirectory(
      join(adapterState, directory),
      `hermes_${directory.replaceAll("-", "_")}_directory`,
    );
  }

  const configPath = join(adapterState, "hermes-runtime-adapter.json");
  const configBytes = Buffer.from(`${JSON.stringify({
    schema_version: "botfluencerz.hermes-runtime-adapter-config.v1",
    hermes_executable: configuration.hermesExecutable,
    hermes_version: configuration.hermesVersion,
    image_provider_module: configuration.imageProviderModule,
    image_provider_module_sha256: configuration.imageProviderModuleSha256,
  })}\n`, "utf8");
  let output;
  let exactReplay = false;
  try {
    output = await open(
      configPath,
      fsConstants.O_WRONLY
        | fsConstants.O_CREAT
        | fsConstants.O_EXCL
        | fsConstants.O_NOFOLLOW,
      0o600,
    );
    await output.writeFile(configBytes);
    await output.sync();
    await output.close();
    output = null;
    await chmod(configPath, 0o600);
    await syncDirectory(adapterState, "hermes_adapter_state_directory");
  } catch (error) {
    await output?.close().catch(() => {});
    if (error?.code !== "EEXIST") {
      fail(
        "hermes_adapter_configuration_failed",
        "The exact Hermes adapter configuration could not be materialized privately.",
        EXIT.LOCAL_STATE,
      );
    }
    exactReplay = true;
  }
  await readExactHermesAdapterConfiguration(adapterState, configuration);
  await provisionHermesSkill(adapterState, configuration);
  for (const provider of configuration.providerFiles) {
    await provisionProviderFile(adapterState, provider);
  }
  // The setup host intentionally executes neither Hermes nor its adapter.
  // The generic stdio preflight that follows revalidates the executable and
  // complete dependency closure at the actual point of execution, then runs
  // the adapter doctor inside its isolation boundary.
  return exactReplay
    ? "hermes_adapter_configuration_exact"
    : "hermes_adapter_configured";
}

async function configureProviderApiAdapter(manifest) {
  const configuration = manifest.adapterConfiguration;
  if (configuration?.kind !== "provider_api") return null;
  const adapterState = join(
    manifest.initOptions.root,
    "profiles",
    manifest.initOptions.profile,
    "adapter-state",
  );
  await assertPrivateDirectory(adapterState, "runtime_adapter_state");
  const source = await stableRead(
    configuration.sourceConfigFile,
    "provider_adapter_config_source",
    {
      privateFile: true,
      maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
      minimumBytes: 2,
      captureContents: true,
    },
  );
  try {
    if (!safeEqual(source.sha256, configuration.sourceConfigSha256)) {
      fail(
        "provider_adapter_config_digest_mismatch",
        "The private provider runtime adapter config changed after operator approval.",
        EXIT.LOCAL_STATE,
      );
    }
    validateProviderAdapterConfigBytes(source.contents, configuration.provider);
    const destination = join(
      adapterState,
      configuration.destinationBasename,
    );
    let output;
    let exactReplay = false;
    try {
      output = await open(
        destination,
        fsConstants.O_WRONLY
          | fsConstants.O_CREAT
          | fsConstants.O_EXCL
          | fsConstants.O_NOFOLLOW,
        0o600,
      );
      await output.writeFile(source.contents);
      await output.sync();
      await output.close();
      output = null;
      await chmod(destination, 0o600);
      await syncDirectory(adapterState, "provider_adapter_state_directory");
    } catch (error) {
      await output?.close().catch(() => {});
      if (error?.code !== "EEXIST") {
        fail(
          "provider_adapter_configuration_failed",
          "The exact provider API adapter configuration could not be materialized privately.",
          EXIT.LOCAL_STATE,
        );
      }
      exactReplay = true;
    }
    const existing = await stableRead(
      destination,
      "provider_adapter_configuration",
      {
        privateFile: true,
        maximumBytes: MAX_PROVIDER_CREDENTIAL_FILE_BYTES,
        minimumBytes: 2,
        captureContents: true,
      },
    );
    try {
      validateProviderAdapterConfigBytes(
        existing.contents,
        configuration.provider,
      );
      if (!safeEqual(existing.sha256, source.sha256)) {
        fail(
          "provider_adapter_configuration_conflict",
          "Existing provider API adapter state differs from this exact setup manifest.",
          EXIT.LOCAL_STATE,
        );
      }
    } finally {
      existing.contents.fill(0);
    }
    return exactReplay
      ? "provider_adapter_configuration_exact"
      : "provider_adapter_configured";
  } finally {
    source.contents.fill(0);
  }
}

async function configureMaintainedAdapter(manifest) {
  if (manifest.adapterConfiguration?.kind === "hermes_acp") {
    return configureHermesAdapter(manifest);
  }
  if (manifest.adapterConfiguration?.kind === "provider_api") {
    return configureProviderApiAdapter(manifest);
  }
  return null;
}

function boundedString(value, label, maximum = 4_096) {
  const cleaned = cleanString(value);
  if (!cleaned || cleaned.length > maximum || /[\u0000-\u001f\u007f]/.test(cleaned)) {
    fail("scheduler_plan_invalid", `Scheduler ${label} is invalid.`);
  }
  return cleaned;
}

function normalizedSchedulerPlan(value) {
  if (!isRecord(value) || JSON.stringify(value).length > MAX_SCHEDULER_PLAN_BYTES) {
    fail("scheduler_plan_invalid", "The scheduler dry-run did not return one bounded plan.");
  }
  if (containsSecret(value)) {
    fail("scheduler_plan_secret_detected", "The scheduler plan unexpectedly contains a Botfluencerz credential.");
  }
  const descriptors = Array.isArray(value.descriptors) ? value.descriptors : [];
  const commands = Array.isArray(value.activation?.commands)
    ? value.activation.commands
    : [];
  if (
    descriptors.length < 1
    || descriptors.length > 2
    || commands.length < 1
    || commands.length > 3
    || value.activation?.unload_or_force !== false
  ) {
    fail("scheduler_plan_invalid", "The scheduler dry-run returned an unsupported descriptor or activation plan.");
  }
  const normalizedDescriptors = descriptors.map((descriptor) => {
    if (
      !isRecord(descriptor)
      || descriptor.mode !== "0600"
      || !SHA256.test(descriptor.content_sha256 ?? "")
      || !Number.isSafeInteger(descriptor.content_bytes)
      || descriptor.content_bytes < 1
      || descriptor.content_bytes > MAX_SCHEDULER_PLAN_BYTES
    ) {
      fail(
        "scheduler_plan_invalid",
        "Every scheduler descriptor must be private mode 0600 and bind its exact UTF-8 content digest and byte length.",
      );
    }
    return {
      kind: boundedString(descriptor.kind, "descriptor kind", 128),
      path: absolutePath(descriptor.path, "scheduler_descriptor"),
      mode: "0600",
      content_sha256: descriptor.content_sha256,
      content_bytes: descriptor.content_bytes,
    };
  });
  const normalizedCommands = commands.map((command) => {
    if (!isRecord(command) || !Array.isArray(command.args) || command.args.length > 16) {
      fail("scheduler_plan_invalid", "A scheduler activation command is invalid.");
    }
    const executable = absolutePath(command.executable, "scheduler_activation_executable");
    const args = command.args.map((arg) => boundedString(arg, "activation argument", 1_024));
    if (args.includes("--force") || args.includes("bootout")) {
      fail("scheduler_plan_takeover_forbidden", "Scheduler activation may not unload or force-take over an existing job.");
    }
    return { executable, args };
  });
  const logs = value.logs;
  if (!isRecord(logs) || logs.mode !== "0600") {
    fail("scheduler_plan_invalid", "Scheduler logs must use private mode 0600 files.");
  }
  const nodeExecutable = value.node_executable;
  if (
    !isRecord(nodeExecutable)
    || !SHA256.test(nodeExecutable.sha256 ?? "")
  ) {
    fail(
      "scheduler_plan_invalid",
      "The scheduler plan must bind the exact Node executable path and SHA-256 digest.",
    );
  }
  if (
    !Number.isInteger(value.interval_minutes)
    || value.interval_minutes < 5
    || value.interval_minutes > 1_440
  ) {
    fail("scheduler_plan_invalid", "The scheduler interval is invalid.");
  }
  return {
    platform: boundedString(value.platform, "platform", 32),
    kind: boundedString(value.kind, "kind", 128),
    profile_name: boundedString(value.profile_name, "profile", 64),
    interval_minutes: value.interval_minutes,
    identity: boundedString(value.identity, "identity", 256),
    descriptors: normalizedDescriptors,
    node_executable: {
      path: absolutePath(nodeExecutable.path, "scheduler_node_executable"),
      sha256: nodeExecutable.sha256,
    },
    logs: {
      directory: absolutePath(logs.directory, "scheduler_log_directory"),
      stdout: absolutePath(logs.stdout, "scheduler_stdout"),
      stderr: absolutePath(logs.stderr, "scheduler_stderr"),
      mode: "0600",
    },
    activation: {
      commands: normalizedCommands,
      unload_or_force: false,
    },
  };
}

function assertSchedulerPlanMatchesInstallationIntent(plan, intent) {
  const schedulerMechanism = plan.platform === "darwin"
    && plan.kind === "launchd_user_agent"
    ? "launchd_user"
    : plan.platform === "linux" && plan.kind === "systemd_user_timer"
      ? "systemd_user"
      : null;
  if (schedulerMechanism === null) {
    fail(
      "scheduler_installation_mechanism_unsupported",
      "The scheduler dry-run did not use the supported per-user launchd or systemd mechanism.",
      EXIT.LOCAL_STATE,
    );
  }
  if (
    schedulerMechanism !== intent.scheduler_mechanism
    || plan.interval_minutes !== intent.scheduler_interval_minutes
    || plan.profile_name !== intent.profile_name
  ) {
    fail(
      "scheduler_installation_intent_dry_run_mismatch",
      "The normalized scheduler dry-run mechanism, interval, or profile differs from the human-approved installation intent.",
      EXIT.LOCAL_STATE,
    );
  }
}

function normalizedSchedulerMigration(value, options) {
  if (
    !isRecord(value)
    || JSON.stringify(value).length > MAX_SCHEDULER_PLAN_BYTES
    || containsSecret(value)
    || !exactKeys(value, [
      "schema_version",
      "profile_name",
      "runtime_instance_id",
      "platform",
      "identity",
      "node_executable",
      "source_cli",
      "target_cli",
      "source_descriptors",
      "target_descriptors",
      "stop_before_replace",
      "duplicate_writer_allowed",
      "rollback_source_descriptors_retained_privately",
      "source_descriptor_states",
      "target_descriptor_states",
      "approval_sha256",
    ])
    || value.schema_version !== "botfluencerz.openclaw-scheduler-migration-plan.v1"
    || value.profile_name !== options.profile
    || value.stop_before_replace !== true
    || value.duplicate_writer_allowed !== false
    || value.rollback_source_descriptors_retained_privately !== true
    || !SHA256.test(value.approval_sha256 ?? "")
  ) {
    fail(
      "scheduler_upgrade_plan_invalid",
      "The scheduler migration dry-run did not return the exact bounded stop-before-replace contract.",
      EXIT.LOCAL_STATE,
    );
  }
  const normalizedPinnedAsset = (asset, label, expectedPath, expectedSha256) => {
    if (
      !exactKeys(asset, ["path", "sha256"])
      || absolutePath(asset.path, label) !== expectedPath
      || asset.sha256 !== expectedSha256
    ) {
      fail("scheduler_upgrade_plan_invalid", `The scheduler ${label.replaceAll("_", " ")} pin changed.`, EXIT.LOCAL_STATE);
    }
    return { path: expectedPath, sha256: expectedSha256 };
  };
  const normalizedDescriptorSet = (descriptors, label) => {
    if (!Array.isArray(descriptors) || descriptors.length < 1 || descriptors.length > 2) {
      fail("scheduler_upgrade_plan_invalid", `The scheduler ${label} descriptor set is invalid.`, EXIT.LOCAL_STATE);
    }
    return descriptors.map((descriptor) => {
      if (
        !exactKeys(descriptor, ["kind", "path", "mode", "content_sha256", "content_bytes"])
        || descriptor.mode !== "0600"
        || !SHA256.test(descriptor.content_sha256 ?? "")
        || !Number.isSafeInteger(descriptor.content_bytes)
        || descriptor.content_bytes < 1
        || descriptor.content_bytes > MAX_SCHEDULER_PLAN_BYTES
      ) {
        fail("scheduler_upgrade_plan_invalid", `A scheduler ${label} descriptor is invalid.`, EXIT.LOCAL_STATE);
      }
      return {
        kind: boundedString(descriptor.kind, `${label} descriptor kind`, 128),
        path: absolutePath(descriptor.path, `${label}_scheduler_descriptor`),
        mode: "0600",
        content_sha256: descriptor.content_sha256,
        content_bytes: descriptor.content_bytes,
      };
    });
  };
  const sourceDescriptors = normalizedDescriptorSet(value.source_descriptors, "source");
  const targetDescriptors = normalizedDescriptorSet(value.target_descriptors, "target");
  if (
    sourceDescriptors.length !== targetDescriptors.length
    || sourceDescriptors.some((entry, index) => entry.path !== targetDescriptors[index].path)
  ) {
    fail(
      "scheduler_upgrade_identity_conflict",
      "The target scheduler does not preserve the prior descriptor paths.",
      EXIT.LOCAL_STATE,
    );
  }
  const normalizedStates = (states, label) => {
    if (!Array.isArray(states) || states.length !== sourceDescriptors.length) {
      fail("scheduler_upgrade_plan_invalid", `The scheduler ${label} states are invalid.`, EXIT.LOCAL_STATE);
    }
    return states.map((state) => {
      if (
        !exactKeys(state, ["state", "reason"])
        || !["exact", "missing", "conflict"].includes(state.state)
        || !(state.reason === null || cleanString(state.reason))
      ) {
        fail("scheduler_upgrade_plan_invalid", `A scheduler ${label} state is invalid.`, EXIT.LOCAL_STATE);
      }
      return { state: state.state, reason: state.reason };
    });
  };
  const sourceStates = normalizedStates(value.source_descriptor_states, "source descriptor");
  const targetStates = normalizedStates(value.target_descriptor_states, "target descriptor");
  if (
    !sourceStates.every((entry) => entry.state === "exact")
    && !targetStates.every((entry) => entry.state === "exact")
  ) {
    fail(
      "scheduler_upgrade_descriptor_conflict",
      "The installed scheduler matches neither the maintained source nor the reviewed target descriptors.",
      EXIT.LOCAL_STATE,
    );
  }
  if (
    !exactKeys(value.node_executable, ["path", "sha256"])
    || !SHA256.test(value.node_executable.sha256 ?? "")
  ) {
    fail("scheduler_upgrade_plan_invalid", "The scheduler Node executable pin is invalid.", EXIT.LOCAL_STATE);
  }
  const migration = {
    schema_version: "botfluencerz.openclaw-scheduler-migration-plan.v1",
    profile_name: options.profile,
    runtime_instance_id: boundedString(value.runtime_instance_id, "runtime instance", 256),
    platform: boundedString(value.platform, "platform", 32),
    identity: boundedString(value.identity, "identity", 256),
    node_executable: {
      path: absolutePath(value.node_executable.path, "scheduler_node_executable"),
      sha256: value.node_executable.sha256,
    },
    source_cli: normalizedPinnedAsset(
      value.source_cli,
      "source_cli",
      options["previous-runtime-cli"],
      options["previous-runtime-cli-sha256"],
    ),
    target_cli: normalizedPinnedAsset(
      value.target_cli,
      "target_cli",
      COMPATIBILITY_CLI_PATH,
      options["runtime-cli-sha256"],
    ),
    source_descriptors: sourceDescriptors,
    target_descriptors: targetDescriptors,
    stop_before_replace: true,
    duplicate_writer_allowed: false,
    rollback_source_descriptors_retained_privately: true,
  };
  const computed = createHash("sha256").update(canonicalJson(migration)).digest("hex");
  if (!safeEqual(computed, value.approval_sha256)) {
    fail(
      "scheduler_upgrade_controller_digest_mismatch",
      "The delegated scheduler migration digest does not bind the returned immutable plan.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    migration,
    delegatedApprovalSha256: value.approval_sha256,
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function schedulerApproval(manifest, scheduler) {
  const hostProfile = join(
    manifest.initOptions.root,
    "profiles",
    manifest.initOptions.profile,
    "runtime-host.json",
  );
  const profileSnapshot = await stableRead(hostProfile, "runtime_host_profile", {
    privateFile: true,
    maximumBytes: 256 * 1024,
    minimumBytes: 2,
  });
  const schedulerDescriptorPlan = normalizedSchedulerPlan(scheduler);
  assertSchedulerPlanMatchesInstallationIntent(
    schedulerDescriptorPlan,
    manifest.schedulerInstallationIntent,
  );
  const document = {
    schema_version: SCHEDULER_APPROVAL_SCHEMA,
    setup_host_sha256: manifest.setupHostSha256,
    setup_manifest_sha256: manifest.setupManifestSha256,
    runtime_host_profile_sha256: profileSnapshot.sha256,
    profile_name: manifest.initOptions.profile,
    scheduler_installation_intent: manifest.schedulerInstallationIntent,
    scheduler_descriptor_plan: schedulerDescriptorPlan,
  };
  return {
    sha256: createHash("sha256").update(canonicalJson(document)).digest("hex"),
    document,
  };
}

function schedulerUpgradeApproval(manifest, migrationResult) {
  const document = {
    schema_version: UPGRADE_SCHEDULER_APPROVAL_SCHEMA,
    setup_host_sha256: manifest.setupHostSha256,
    upgrade_manifest_sha256: manifest.upgradeManifestSha256,
    profile_name: manifest.upgradeOptions.profile,
    scheduler_migration_plan: migrationResult.migration,
  };
  return {
    sha256: createHash("sha256").update(canonicalJson(document)).digest("hex"),
    delegated_approval_sha256: migrationResult.delegatedApprovalSha256,
    document,
  };
}

async function setupCommand(options, env, runtime) {
  if (!options["setup-file"] || options["upgrade-file"]) {
    fail(
      "setup_file_required",
      "setup requires only --setup-file pointing to one private mode-0600 manifest.",
      EXIT.USAGE,
    );
  }
  // The controller is executable code that will later receive an in-memory
  // API-key view. Refuse a shared/writable bundle before reading even the
  // setup manifest, then bind the directory and controller inode across pin
  // verification and ESM evaluation. This closes verify-to-import swaps by a
  // different local user.
  const bundleSnapshot = await secureAssetBundleSnapshot();
  const manifest = await readSetupManifest(options, env);

  // Every executable/configuration pin is checked before the API-key file is
  // opened or the immutable v0.2 controller module is executed. The v0.2
  // controller repeats its own checks before Home.
  const verified = await verifyAllPins(manifest, bundleSnapshot);
  const controllerRun = await loadPinnedController(
    manifest.initOptions["runtime-host-sha256"],
    verified.controllerSnapshot,
    bundleSnapshot,
  );

  const apiKey = await readApiKeyFile(manifest.apiKeyFile);
  const initEnvironment = secretFileEnvironment(env, apiKey);
  const secretFreeEnvironment = secretFileEnvironment(env, null);
  const init = await runStage(
    controllerRun,
    "init",
    initArgv(manifest.initOptions),
    initEnvironment,
    runtime,
  );
  const adapterConfiguration = await configureMaintainedAdapter(manifest);
  const profileArgs = [
    "--profile", manifest.initOptions.profile,
    "--root", manifest.initOptions.root,
  ];
  const preflight = await runStage(
    controllerRun,
    "preflight_doctor",
    ["doctor", ...profileArgs, "--preflight"],
    secretFreeEnvironment,
    runtime,
  );
  const dryRun = await runStage(
    controllerRun,
    "scheduler_plan",
    ["install-scheduler", ...profileArgs, "--dry-run"],
    secretFreeEnvironment,
    runtime,
  );
  if (dryRun.dry_run !== true || dryRun.wrote_files !== false || dryRun.activated !== false) {
    fail("scheduler_plan_not_dry_run", "The scheduler review stage did not remain write-free.");
  }
  const approval = await schedulerApproval(manifest, dryRun.scheduler);
  if (manifest.approval === null) {
    return {
      ok: false,
      code: "scheduler_digest_approval_required",
      exit_code: EXIT.ACTION_REQUIRED,
      action: "Review the rendered scheduler_descriptor_plan, then replay setup with its exact --approve-scheduler-sha256 digest.",
      resumable: true,
      scheduler_approval: approval,
      stages: {
        pins_verified: true,
        init: init.code,
        adapter_configuration: adapterConfiguration,
        preflight_doctor: preflight.code,
        scheduler_plan: dryRun.code,
      },
    };
  }
  if (!safeEqual(manifest.approval, approval.sha256)) {
    fail(
      "scheduler_digest_approval_mismatch",
      "The supplied scheduler approval digest does not match the current exact plan.",
      EXIT.ACTION_REQUIRED,
      "Review the newly rendered plan and approve only its exact digest.",
      { expected_sha256: approval.sha256, supplied_sha256: manifest.approval },
    );
  }
  const installed = await runStage(
    controllerRun,
    "scheduler_install",
    [
      "install-scheduler",
      ...profileArgs,
      "--approve-installation-plan-sha256",
      createHash("sha256")
        .update(canonicalJson(approval.document.scheduler_descriptor_plan))
        .digest("hex"),
    ],
    secretFreeEnvironment,
    runtime,
  );
  const installedPlan = normalizedSchedulerPlan(installed.scheduler);
  if (
    !safeEqual(
      canonicalJson(installedPlan),
      canonicalJson(approval.document.scheduler_descriptor_plan),
    )
  ) {
    fail(
      "scheduler_install_plan_mismatch",
      "The installed scheduler result no longer matches the exact operator-approved descriptor and Node executable hashes.",
      EXIT.LOCAL_STATE,
      "Inspect the changed local executable or rendered descriptor and restart setup from a new dry-run review.",
    );
  }
  const doctor = await runStage(
    controllerRun,
    "final_doctor",
    ["doctor", ...profileArgs],
    secretFreeEnvironment,
    runtime,
  );
  const status = await runStage(
    controllerRun,
    "status",
    ["status", ...profileArgs],
    secretFreeEnvironment,
    runtime,
  );
  return {
    ok: true,
    code: "runtime_host_setup_complete",
    exit_code: EXIT.OK,
    resumable: true,
    scheduler_approval: approval,
    stages: {
      pins_verified: true,
      init: init.code,
      adapter_configuration: adapterConfiguration,
      preflight_doctor: preflight.code,
      scheduler_plan: dryRun.code,
      scheduler_install: installed.code,
      final_doctor: doctor.code,
      status: status.code,
    },
  };
}

async function rollbackUpgradeProfiles(controllerRun, manifest, env, runtime, reason) {
  const result = await controllerRun(
    upgradeArgv(manifest.upgradeOptions, { rollback: true }),
    env,
    runtime,
  );
  if (result?.ok !== true || result.exit_code !== EXIT.OK) {
    fail(
      "upgrade_profile_rollback_failed",
      "The scheduler was left on its exact source descriptors, but the two-layer runtime profile rollback failed closed.",
      EXIT.LOCAL_STATE,
      "Keep the single legacy scheduler stopped if it cannot run; inspect the private upgrade journals and restore only their exact source profiles.",
      {
        reason,
        delegated_code: cleanString(result?.code) ?? "unknown",
        delegated_exit_code: Number.isInteger(result?.exit_code)
          ? result.exit_code
          : EXIT.LOCAL_STATE,
      },
    );
  }
  return result;
}

function assertInstalledSchedulerMatchesMigration(installed, migration) {
  if (
    installed?.approval_sha256 !== migration.delegatedApprovalSha256
    || (installed.wrote_files !== true && installed.wrote_files !== false)
    || (installed.activated !== true && installed.activated !== false)
  ) {
    fail(
      "scheduler_upgrade_result_invalid",
      "The scheduler migration result did not bind the reviewed delegated approval.",
      EXIT.LOCAL_STATE,
    );
  }
  const installedPlan = normalizedSchedulerPlan(installed.scheduler);
  const expected = migration.migration;
  if (
    installedPlan.profile_name !== expected.profile_name
    || installedPlan.platform !== expected.platform
    || installedPlan.identity !== expected.identity
    || canonicalJson(installedPlan.node_executable) !== canonicalJson(expected.node_executable)
    || canonicalJson(installedPlan.descriptors) !== canonicalJson(expected.target_descriptors)
  ) {
    fail(
      "scheduler_upgrade_result_mismatch",
      "The installed scheduler does not match the exact reviewed target identity, descriptors, and Node pin.",
      EXIT.LOCAL_STATE,
      "Keep the single scheduler identity stopped and recover from the private source-descriptor journal; never launch a duplicate writer.",
    );
  }
}

async function upgradeExistingCommand(options, env, runtime) {
  if (!options["upgrade-file"] || options["setup-file"]) {
    fail(
      "upgrade_file_required",
      "upgrade-existing requires only --upgrade-file pointing to one private mode-0600 manifest.",
      EXIT.USAGE,
    );
  }
  const bundleSnapshot = await secureAssetBundleSnapshot();
  const manifest = await readUpgradeManifest(options, env);
  const verified = await verifyAllUpgradePins(manifest, bundleSnapshot);
  const controllerRun = await loadPinnedController(
    manifest.upgradeOptions["runtime-host-sha256"],
    verified.controllerSnapshot,
    bundleSnapshot,
  );
  const secretFreeEnvironment = secretFileEnvironment(env, null);
  let profileUpgrade;
  try {
    profileUpgrade = await runStage(
      controllerRun,
      "profile_upgrade",
      upgradeArgv(manifest.upgradeOptions),
      secretFreeEnvironment,
      runtime,
    );
  } catch (error) {
    // Both immutable controllers journal before changing either non-secret
    // profile. Attempt the exact source rollback even when a delegated result
    // failed after one layer changed; otherwise preserve the journals and fail
    // closed without touching scheduler ownership.
    try {
      await rollbackUpgradeProfiles(
        controllerRun,
        manifest,
        secretFreeEnvironment,
        runtime,
        "profile_upgrade_failed",
      );
    } catch (rollbackError) {
      throw rollbackError;
    }
    throw error;
  }
  const profileArgs = [
    "--profile", manifest.upgradeOptions.profile,
    "--root", manifest.upgradeOptions.root,
  ];
  let preflight;
  let dryRun;
  try {
    preflight = await runStage(
      controllerRun,
      "upgrade_preflight_doctor",
      ["doctor", ...profileArgs, "--preflight"],
      secretFreeEnvironment,
      runtime,
    );
    dryRun = await runStage(
      controllerRun,
      "scheduler_upgrade_plan",
      schedulerUpgradeArgv(manifest.upgradeOptions, { dryRun: true }),
      secretFreeEnvironment,
      runtime,
    );
  } catch (error) {
    await rollbackUpgradeProfiles(
      controllerRun,
      manifest,
      secretFreeEnvironment,
      runtime,
      "pre_scheduler_stage_failed",
    );
    throw error;
  }
  if (dryRun.dry_run !== true || dryRun.wrote_files !== false || dryRun.activated !== false) {
    await rollbackUpgradeProfiles(
      controllerRun,
      manifest,
      secretFreeEnvironment,
      runtime,
      "scheduler_plan_not_dry_run",
    );
    fail(
      "scheduler_upgrade_plan_not_dry_run",
      "The scheduler migration review stage did not remain write-free.",
      EXIT.LOCAL_STATE,
    );
  }
  const migration = normalizedSchedulerMigration(
    dryRun.scheduler_migration,
    manifest.upgradeOptions,
  );
  const approval = schedulerUpgradeApproval(manifest, migration);
  if (manifest.approval === null) {
    const rollback = await rollbackUpgradeProfiles(
      controllerRun,
      manifest,
      secretFreeEnvironment,
      runtime,
      "awaiting_scheduler_approval",
    );
    return {
      ok: false,
      code: "scheduler_upgrade_digest_approval_required",
      exit_code: EXIT.ACTION_REQUIRED,
      action: "Review the exact stop-before-replace source/target scheduler plan, then replay this same upgrade-existing command with its --approve-scheduler-sha256 digest.",
      resumable: true,
      scheduler_approval: approval,
      stages: {
        pins_verified: true,
        profile_upgrade: profileUpgrade.code,
        preflight_doctor: preflight.code,
        scheduler_plan: dryRun.code,
        profile_rollback: rollback.code,
      },
      preserved: {
        stable_instance: true,
        api_key: true,
        runtime_credential: true,
        scheduler_identity: true,
        scheduler_ownership: true,
        first_bind_grant_used: false,
      },
    };
  }
  if (!safeEqual(manifest.approval, approval.sha256)) {
    await rollbackUpgradeProfiles(
      controllerRun,
      manifest,
      secretFreeEnvironment,
      runtime,
      "scheduler_approval_mismatch",
    );
    fail(
      "scheduler_upgrade_digest_approval_mismatch",
      "The supplied scheduler migration approval does not match the current exact old/new descriptor plan.",
      EXIT.ACTION_REQUIRED,
      "Review the newly rendered plan and approve only its exact digest.",
      { expected_sha256: approval.sha256, supplied_sha256: manifest.approval },
    );
  }
  const installed = await controllerRun(
    schedulerUpgradeArgv(manifest.upgradeOptions, {
      approvalSha256: migration.delegatedApprovalSha256,
    }),
    secretFreeEnvironment,
    runtime,
  );
  if (installed?.ok !== true || installed.exit_code !== EXIT.OK) {
    await rollbackUpgradeProfiles(
      controllerRun,
      manifest,
      secretFreeEnvironment,
      runtime,
      "scheduler_upgrade_failed",
    );
    stageFailure("scheduler_upgrade", installed);
  }
  assertInstalledSchedulerMatchesMigration(installed, migration);
  const doctor = await runStage(
    controllerRun,
    "upgrade_final_doctor",
    ["doctor", ...profileArgs],
    secretFreeEnvironment,
    runtime,
  );
  const status = await runStage(
    controllerRun,
    "upgrade_status",
    ["status", ...profileArgs],
    secretFreeEnvironment,
    runtime,
  );
  return {
    ok: true,
    code: "runtime_host_same_instance_upgrade_complete",
    exit_code: EXIT.OK,
    resumable: true,
    supported_source: "maintained_contract15_same_instance",
    ...(manifest.upgradeOptions["runtime-adapter-protocol"] === "generic-stdio"
      ? {
          capability_id: GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID,
          migration_id: GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID,
          validation_id: GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID,
        }
      : {}),
    scheduler_approval: approval,
    stages: {
      pins_verified: true,
      profile_upgrade: profileUpgrade.code,
      preflight_doctor: preflight.code,
      scheduler_plan: dryRun.code,
      scheduler_upgrade: installed.code,
      final_doctor: doctor.code,
      status: status.code,
    },
    preserved: {
      stable_instance: true,
      api_key: true,
      runtime_credential: true,
      authority_state: true,
      operator_executable_and_dependency_closure: true,
      scheduler_identity: true,
      scheduler_ownership: true,
      duplicate_writer_started: false,
      first_bind_grant_used: false,
    },
  };
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-runtime-host-installer-v0.4.0.mjs setup --setup-file <absolute-private-0600-json>",
      "node botfluencerz-runtime-host-installer-v0.4.0.mjs setup --setup-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "node botfluencerz-runtime-host-installer-v0.4.0.mjs upgrade-existing --upgrade-file <absolute-private-0600-json>",
      "node botfluencerz-runtime-host-installer-v0.4.0.mjs upgrade-existing --upgrade-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "Invoke the pinned v0.2.2 controller directly for individual lifecycle commands; installer v0.4 accepts setup, upgrade-existing, and help.",
    ],
    setup_contract: {
      secret_inputs: "The API key and one-time bootstrap grant are read only from distinct private mode-0600 files; bearer values are forbidden in argv, the setup manifest, process.env, and output.",
      pins: "The v0.4 installer, immutable v0.2 controller, compatibility CLI, runtime executable, data plane, update client, and optional dependency manifest are verified before the API-key file is opened.",
      hermes: "Maintained Hermes setup additionally pins Hermes ACP, its dependency closure, and the immutable Botfluencerz Hermes skill; it configures the packaged adapter after init and provisions the skill plus only operator-approved private provider files into the isolated Hermes home before preflight doctor.",
      approval: "The first run performs init, preflight doctor, and a write-free scheduler render. Installation requires the exact rendered-plan SHA-256 on a replay.",
      resume: "Exact init and scheduler operations are idempotent. The approval digest omits mutable missing/exact descriptor state so the same reviewed digest can resume after partial installation.",
      same_instance_upgrade: "upgrade-existing supports the exact maintained contract-15 OpenClaw and generic-stdio Hermes, Anthropic, OpenAI, and custom hosts. It verifies immutable source pins plus the generic executable dependency closure, authenticates Home with the preserved credential and instance, journals both profile layers, stops and replaces the same scheduler identity, and never requests a first-bind grant or starts a duplicate writer.",
      unsupported_legacy_hosts: "Runtime relabeling, locally modified source assets, incomplete dependency closures, first-bind attempts, and replacement instances fail closed and require a separately reviewed migration.",
    },
  };
}

function normalizeError(error) {
  if (error instanceof SetupError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      action: error.action,
      details: error.details,
      exit_code: error.exitCode,
    };
  }
  return {
    ok: false,
    code: "runtime_host_setup_unexpected_failure",
    message: "The runtime-host setup controller encountered an unexpected local failure.",
    action: "Inspect private local state without exposing credentials, then replay the exact setup command.",
    details: null,
    exit_code: EXIT.LOCAL_STATE,
  };
}

function envelope(command, result) {
  return {
    schema_version: HOST_CLI_SCHEMA,
    host_version: HOST_VERSION,
    command,
    generated_at: new Date().toISOString(),
    ...result,
  };
}

export async function run(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  const command = argv[0] ?? "help";
  if (
    command !== "setup"
    && command !== "upgrade-existing"
    && command !== "help"
    && command !== "--help"
    && command !== "-h"
  ) {
    return envelope(command, {
      ok: false,
      code: "command_unknown",
      message: `Unknown installer v0.4 command: ${command}`,
      action: "Use setup, upgrade-existing, or help. Invoke the independently pinned v0.2.2 controller directly for individual lifecycle commands.",
      details: null,
      exit_code: EXIT.USAGE,
    });
  }
  try {
    const result = command === "setup"
      ? await setupCommand(parseSetupArgv(argv), env, runtime)
      : command === "upgrade-existing"
        ? await upgradeExistingCommand(parseSetupArgv(argv), env, runtime)
        : helpResult();
    return envelope(command, result);
  } catch (error) {
    return envelope(command, normalizeError(error));
  }
}

async function main() {
  const result = await run();
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = Number.isInteger(result.exit_code)
    ? result.exit_code
    : EXIT.LOCAL_STATE;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === SETUP_HOST_PATH;
if (isMain) await main();
