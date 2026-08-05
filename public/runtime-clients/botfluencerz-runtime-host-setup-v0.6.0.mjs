#!/usr/bin/env node

/**
 * Botfluencerz resumable external-runtime onboarding controller.
 *
 * v0.6 uses the independently pinned v0.4 trusted local installer and
 * adds a secret-free, server-authoritative onboarding-session workflow around
 * it. The one-time bootstrap grant is read only from the private file already
 * named by the v0.4 setup manifest. Only its SHA-256 is sent to the server;
 * the bearer itself is never accepted in argv/JSON/environment, checkpointed,
 * echoed, or included in a session DTO.
 *
 * Node.js 20+, no third-party dependencies.
 */

import {
  createHash,
  randomBytes as cryptoRandomBytes,
  timingSafeEqual,
} from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const HOST_CLI_SCHEMA = "botfluencerz.runtime-host-cli.v1";
export const SETUP_HOST_VERSION = "0.6.0";
export const HOST_VERSION = SETUP_HOST_VERSION;
export const ONBOARDING_MANIFEST_SCHEMA =
  "botfluencerz.runtime-host-onboarding-setup.v2";
export const ONBOARDING_CHECKPOINT_SCHEMA =
  "botfluencerz.runtime-host-onboarding-checkpoint.v1";
export const ONBOARDING_SESSION_SCHEMA =
  "botfluencerz.runtime-onboarding-session.v1";
export const REVIEWED_HOST_SUMMARY_SCHEMA =
  "botfluencerz.runtime-host-reviewed-summary.v1";
export const SCHEDULER_INSTALLATION_INTENT_SCHEMA =
  "botfluencerz.runtime-host-scheduler-installation-intent.v1";
export const RUNTIME_COMMAND_IDENTITY_SCHEMA =
  "botfluencerz.runtime-host-once-command.v1";
export const SCHEDULER_CONTINUATION_POLICY_SCHEMA =
  "botfluencerz.runtime-host-scheduler-continuation-policy.v1";
export const TURNKEY_INPUT_SCHEMA =
  "botfluencerz.runtime-host-turnkey-onboarding-input.v1";
export const TURNKEY_REGISTRATION_STATE_SCHEMA =
  "botfluencerz.runtime-host-turnkey-registration-state.v1";
export const TURNKEY_PROGRESS_SCHEMA =
  "botfluencerz.runtime-host-turnkey-progress.v1";
export const TURNKEY_CLAIM_HANDOFF_SCHEMA =
  "botfluencerz.runtime-host-turnkey-claim-handoff.v1";
export const TURNKEY_IDENTITY_SCHEMA =
  "botfluencerz.runtime-host-turnkey-identity.v1";
export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  SERVER_REJECTED: 42,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const SETUP_HOST_PATH = resolve(fileURLToPath(import.meta.url));
const V04_SETUP_HOST_PATH = resolve(
  dirname(SETUP_HOST_PATH),
  "botfluencerz-runtime-host-installer-v0.4.0.mjs",
);
const V04_SETUP_MANIFEST_SCHEMA = "botfluencerz.runtime-host-setup.v3";
const V04_SETUP_HOST_KIND = "runtime_host_setup_controller";
const V04_ONBOARDING_CONTROLLER_KIND =
  "runtime_onboarding_session_controller";
const V04_ONBOARDING_CONTROLLER_PATH =
  "/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs";
const PROVIDER_ADAPTER_KIND = "provider_api_runtime_adapter";
const PROVIDER_ADAPTER_BUILD_VERSION = "0.1.0";
const PROVIDER_ADAPTER_PATH =
  "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs";
const PROVIDER_ADAPTER_CONFIG_SCHEMA =
  "botfluencerz.provider-runtime-adapter-config.v1";
const PROVIDER_ADAPTER_CONFIG_BASENAME =
  "provider-runtime-adapter.json";
const CONTROLLER_LOCK_FILENAME =
  ".botfluencerz-runtime-host-setup-v0.6.lock";
const CONTROLLER_LOCK_SCHEMA =
  "botfluencerz.runtime-host-controller-lock.v1";
const SHA256 = /^[a-f0-9]{64}$/;
const COMMIT_SHA = /^[a-f0-9]{40}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9][a-z0-9_]{2,29}$/;
const SAFE_TOKEN = /^[a-z][a-z0-9_.:-]{0,191}$/;
const RELEASE_ID = /^[a-z0-9][a-z0-9_.:-]{0,191}$/;
const RUNTIME_INSTANCE_ID = /^[a-z0-9][a-z0-9:_.-]{2,191}$/;
const RUNTIME_COMMAND_IDENTITY =
  /^botfluencerz\.runtime-host-once\.v1:sha256:[a-f0-9]{64}$/;
const API_KEY = /^bfz_[a-f0-9]{64}$/;
const BOOTSTRAP_GRANT = /^bfz_bootstrap_[a-f0-9]{64}$/;
const REGISTRATION_RECOVERY_KEY = /^bfz_reg_[a-f0-9]{64}$/;
const REGISTRATION_INVITE_CODE = /^[A-Za-z0-9._~-]{24,160}$/;
const BEARER_FRAGMENT = /(?:bfz_bootstrap_|bfz_rt_|bfz_)[a-z0-9_-]{32,}/i;
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_SETUP_MANIFEST_BYTES = 256 * 1024;
const MAX_CHECKPOINT_BYTES = 64 * 1024;
const MAX_SECRET_FILE_BYTES = 512;
const MAX_SERVER_RESPONSE_BYTES = 256 * 1024;
const MAX_TURNKEY_INPUT_BYTES = 512 * 1024;
const MAX_TURNKEY_STATE_BYTES = 512 * 1024;
const MAX_RELEASE_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_SETUP_HOST_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_RUNTIME_BUNDLE_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_PROVIDER_ADAPTER_CONFIG_BYTES = 16 * 1024;
const DEFAULT_MAX_POLLS = 4;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const MANUAL_SCHEDULER_CONTINUATION_POLICY = Object.freeze({
  schema_version: SCHEDULER_CONTINUATION_POLICY_SCHEMA,
  mode: "separate_digest_confirmation",
  scope: "one_exact_generated_plan",
});
const CONFIRMED_MAINTAINED_SCHEDULER_CONTINUATION_POLICY = Object.freeze({
  schema_version: SCHEDULER_CONTINUATION_POLICY_SCHEMA,
  mode: "confirmed_session_exact_plan_auto_replay",
  scope: "one_exact_generated_plan",
});

const SESSION_STATES = new Set([
  "pending_operator_approval",
  "approved",
  "runtime_bound",
  "adopting_release",
  "awaiting_cycle",
  "awaiting_later_heartbeat",
  "complete",
  "expired",
  "revoked",
  "superseded",
]);
const TERMINAL_FAILURE_STATES = new Set(["expired", "revoked", "superseded"]);
const BIND_PROVEN_SESSION_STATES = new Set([
  "runtime_bound",
  "adopting_release",
  "awaiting_cycle",
  "awaiting_later_heartbeat",
  "complete",
]);
const RUNTIME_KINDS = new Set([
  "openclaw",
  "hermes",
  "anthropic",
  "openai",
  "custom",
]);
const RUNTIME_HOSTS = new Set(["packaged_openclaw", "generic_stdio"]);
const RUNTIME_KIND_ALIASES = Object.freeze({
  claude: "anthropic",
  gpt: "openai",
});
const PROVIDER_RUNTIME_KINDS = new Set(["anthropic", "openai"]);
const PROVIDER_SECRET_FRAGMENT =
  /(?:^|[^a-z0-9])sk-(?:ant-|proj-|svcacct-)?[a-z0-9_-]{8,}/i;
const PROVIDER_SECRET_ENVIRONMENT_NAME =
  /^(?:OPENAI|ANTHROPIC|CLAUDE)(?:_[A-Z0-9]+)*(?:_API_KEY|_ACCESS_TOKEN|_AUTH_TOKEN|_SECRET|_CREDENTIAL)$/;
const HERMES_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const HERMES_PROVIDER_OPTIONS = Object.freeze([
  Object.freeze({
    file: "hermes-provider-env-file",
    sha256: "hermes-provider-env-sha256",
    destination: ".env",
  }),
  Object.freeze({
    file: "hermes-provider-auth-file",
    sha256: "hermes-provider-auth-sha256",
    destination: "auth.json",
  }),
  Object.freeze({
    file: "hermes-provider-anthropic-oauth-file",
    sha256: "hermes-provider-anthropic-oauth-sha256",
    destination: ".anthropic_oauth.json",
  }),
]);
const CLAIM_STATES = new Set(["not_started", "pending", "claimed", "expired", "missing"]);
const TURNKEY_REGISTRATION_ORIGINS = new Set([
  "controller_generated",
  "existing_registration_adoption",
]);
const FORBIDDEN_SECRET_ENVIRONMENT_NAMES = new Set([
  "BOTFLUENCERZ_API_KEY",
  "BOTFLUENCERZ_RUNTIME_BOOTSTRAP_GRANT",
  "BOTFLUENCERZ_RUNTIME_CREDENTIAL",
  "BOTFLUENCERZ_SETUP_FILE_API_KEY",
]);

class OnboardingError extends Error {
  constructor(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
    super(message);
    this.name = "OnboardingError";
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
  }
}

function fail(code, message, exitCode = EXIT.LOCAL_STATE, action = null) {
  throw new OnboardingError(code, message, exitCode, action);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value, expected) {
  return isRecord(value)
    && JSON.stringify(Object.keys(value).sort())
      === JSON.stringify([...expected].sort());
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) fail("onboarding_json_invalid", "A non-JSON value was rejected.");
  return encoded;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeTurnkeyRuntimeSelection(options) {
  const requestedKind = cleanString(options["runtime-kind"])?.toLowerCase()
    ?? "openclaw";
  const kind = RUNTIME_KIND_ALIASES[requestedKind] ?? requestedKind;
  if (!RUNTIME_KINDS.has(kind)) {
    fail(
      "turnkey_runtime_kind_invalid",
      "turnkey-init supports openclaw, hermes, anthropic/claude, openai/gpt, or custom.",
      EXIT.USAGE,
    );
  }
  const expectedHost = kind === "openclaw"
    ? "packaged_openclaw"
    : "generic_stdio";
  const requestedHost = cleanString(options["runtime-host"])?.toLowerCase()
    ?? expectedHost;
  if (requestedHost !== expectedHost) {
    fail(
      "turnkey_runtime_host_invalid",
      `${kind} requires runtime_host ${expectedHost}.`,
      EXIT.USAGE,
    );
  }
  return { kind, host: expectedHost };
}

function hermesVersionSupported(value) {
  const match = HERMES_VERSION.exec(value ?? "");
  if (!match) return false;
  const [major, minor] = match.slice(1, 3).map(Number);
  return major > 0 || minor >= 19;
}

function absolutePath(value, label) {
  const normalized = cleanString(value);
  if (!normalized || !isAbsolute(normalized) || resolve(normalized) !== normalized) {
    fail(
      `${label}_path_invalid`,
      `${label} must be one canonical absolute path.`,
      EXIT.USAGE,
    );
  }
  return normalized;
}

function assertSecretFree(value, code = "onboarding_secret_detected") {
  let serialized;
  try {
    serialized = typeof value === "string" ? value : canonicalJson(value);
  } catch {
    fail(code, "A non-JSON onboarding value was rejected.");
  }
  if (BEARER_FRAGMENT.test(serialized)) {
    fail(
      code,
      "Bearer-shaped material was rejected from the secret-free onboarding channel.",
      EXIT.LOCAL_STATE,
    );
  }
}

function assertProviderSecretFree(
  value,
  code = "turnkey_provider_secret_detected",
) {
  let serialized;
  try {
    serialized = typeof value === "string" ? value : canonicalJson(value);
  } catch {
    fail(code, "A non-JSON provider onboarding value was rejected.");
  }
  if (PROVIDER_SECRET_FRAGMENT.test(serialized)) {
    fail(
      code,
      "Provider-secret-shaped material was rejected from the provider onboarding control channel.",
      EXIT.LOCAL_STATE,
    );
  }
}

function assertSecretFreeEnvironment(env) {
  for (const name of FORBIDDEN_SECRET_ENVIRONMENT_NAMES) {
    if (Object.prototype.hasOwnProperty.call(env, name)) {
      fail(
        "onboarding_secret_environment_forbidden",
        `Remove ${name}; onboarding credentials are private-file inputs only.`,
        EXIT.USAGE,
      );
    }
  }
  for (const value of Object.values(env)) {
    if (
      typeof value === "string"
      && value.length > 0
      && BEARER_FRAGMENT.test(value)
    ) {
      fail(
        "onboarding_secret_environment_forbidden",
        "Remove bearer-shaped environment values; onboarding credentials are private-file inputs only.",
        EXIT.USAGE,
      );
    }
  }
}

function assertProviderSecretsAbsentFromArguments(options) {
  if (Object.values(options).some((value) => (
    typeof value === "string" && PROVIDER_SECRET_FRAGMENT.test(value)
  ))) {
    fail(
      "turnkey_provider_secret_argument_forbidden",
      "Provider credentials are forbidden in argv; pass only one private provider-config file path and its independent SHA-256.",
      EXIT.USAGE,
    );
  }
}

function assertProviderSecretsAbsentFromEnvironment(env) {
  for (const [name, value] of Object.entries(env ?? {})) {
    if (
      cleanString(value)
      && (
        PROVIDER_SECRET_ENVIRONMENT_NAME.test(name)
        || PROVIDER_SECRET_FRAGMENT.test(value)
      )
    ) {
      fail(
        "turnkey_provider_secret_environment_forbidden",
        "Provider credentials are forbidden in the onboarding environment; keep them only in the private provider-config file.",
        EXIT.USAGE,
      );
    }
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
  const serialized = contents.toString("utf8");
  if (BEARER_FRAGMENT.test(serialized)) {
    fail(
      "turnkey_provider_config_botfluencerz_bearer_forbidden",
      "The provider adapter config must not contain a Botfluencerz API key, runtime credential, or bootstrap grant.",
      EXIT.LOCAL_STATE,
    );
  }
  let value;
  try {
    value = JSON.parse(serialized);
  } catch {
    fail(
      "turnkey_provider_config_invalid",
      "The private provider adapter config is not valid JSON.",
      EXIT.LOCAL_STATE,
    );
  }
  const commonValid = value?.schema_version === PROVIDER_ADAPTER_CONFIG_SCHEMA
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
      && (value.text_api === "responses"
        || value.text_api === "chat_completions")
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
      "turnkey_provider_config_invalid",
      "The private provider adapter config does not match the exact selected-provider schema.",
      EXIT.LOCAL_STATE,
    );
  }
}

function sameSnapshot(left, right) {
  return left.dev === right.dev
    && left.ino === right.ino
    && left.mode === right.mode
    && left.uid === right.uid
    && left.gid === right.gid
    && left.nlink === right.nlink
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function privateRead(path, label, maximumBytes, { missing = false } = {}) {
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const parentPath = dirname(path);
  let parentBefore;
  try {
    parentBefore = await lstat(parentPath);
  } catch (error) {
    if (missing && error?.code === "ENOENT") return null;
    parentBefore = null;
  }
  if (
    uid === null
    || !parentBefore
    || !parentBefore.isDirectory()
    || parentBefore.isSymbolicLink()
    || parentBefore.uid !== uid
    || (parentBefore.mode & 0o022) !== 0
  ) {
    fail(
      `${label}_parent_unsafe`,
      `The private ${label} parent directory must be current-user-owned, non-symlinked, and not group/world writable.`,
    );
  }
  let handle = null;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if (missing && error?.code === "ENOENT") return null;
    if (error?.code === "ELOOP") {
      fail(`${label}_unsafe`, `The private ${label} file must not be a symbolic link.`);
    }
    fail(`${label}_missing`, `The private ${label} file is unavailable.`);
  }
  let before;
  try {
    before = await handle.stat();
  } catch {
    await handle.close().catch(() => {});
    fail(`${label}_read_failed`, `The private ${label} file could not be inspected.`);
  }
  if (
    !before.isFile()
    || before.nlink !== 1
    || before.uid !== uid
    || (before.mode & 0o777) !== 0o600
    || before.size < 1
    || before.size > maximumBytes
  ) {
    await handle.close().catch(() => {});
    fail(
      `${label}_unsafe`,
      `The private ${label} file must be current-user-owned, regular, single-linked, and mode 0600.`,
    );
  }
  let bytes;
  try {
    bytes = await handle.readFile();
  } catch {
    await handle.close().catch(() => {});
    fail(`${label}_read_failed`, `The private ${label} file could not be read.`);
  }
  const descriptorAfter = await handle.stat().catch(() => null);
  await handle.close().catch(() => {});
  const pathAfter = await lstat(path).catch(() => null);
  const parentAfter = await lstat(parentPath).catch(() => null);
  if (
    !descriptorAfter
    || !pathAfter
    || !parentAfter
    || pathAfter.isSymbolicLink()
    || !sameSnapshot(before, descriptorAfter)
    || !sameSnapshot(before, pathAfter)
    || !sameSnapshot(parentBefore, parentAfter)
    || bytes.length !== before.size
  ) {
    bytes.fill(0);
    fail(`${label}_changed`, `The private ${label} file changed while it was read.`);
  }
  return bytes;
}

async function trustedRead(path, label, maximumBytes) {
  const parentPath = dirname(path);
  const parentBefore = await lstat(parentPath).catch(() => null);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (
    !parentBefore
    || uid === null
    || !parentBefore.isDirectory()
    || parentBefore.isSymbolicLink()
    || parentBefore.uid !== uid
    || (parentBefore.mode & 0o022) !== 0
  ) {
    fail(
      `${label}_parent_unsafe`,
      `The trusted ${label} parent directory must be current-user-owned, non-symlinked, and not group/world writable.`,
      EXIT.USAGE,
    );
  }
  let handle = null;
  try {
    handle = await open(
      path,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
    );
  } catch {
    handle = null;
  }
  let before = null;
  if (handle) {
    try { before = await handle.stat(); } catch { before = null; }
  }
  if (
    !before
    || uid === null
    || !before.isFile()
    || before.nlink !== 1
    || before.uid !== uid
    || (before.mode & 0o022) !== 0
    || before.size < 2
    || before.size > maximumBytes
  ) {
    await handle?.close().catch(() => {});
    fail(
      `${label}_unsafe`,
      `The trusted ${label} must be a current-user-owned regular single-linked file that is not group/world writable.`,
      EXIT.USAGE,
    );
  }
  let bytes;
  try { bytes = await handle.readFile(); } catch { bytes = null; }
  const descriptorAfter = await handle.stat().catch(() => null);
  await handle.close().catch(() => {});
  const pathAfter = await lstat(path).catch(() => null);
  const parentAfter = await lstat(parentPath).catch(() => null);
  if (
    !bytes
    || !descriptorAfter
    || !pathAfter
    || !parentAfter
    || pathAfter.isSymbolicLink()
    || !sameSnapshot(before, descriptorAfter)
    || !sameSnapshot(before, pathAfter)
    || !sameSnapshot(parentBefore, parentAfter)
    || bytes.length !== before.size
  ) {
    bytes?.fill(0);
    fail(`${label}_changed`, `The trusted ${label} changed while it was read.`);
  }
  return bytes;
}

async function assertRunningControllerSha256(expectedSha256) {
  if (!SHA256.test(expectedSha256 ?? "")) {
    fail(
      "onboarding_controller_pin_invalid",
      "The v0.6 onboarding-controller SHA-256 is invalid.",
      EXIT.USAGE,
    );
  }
  const bytes = await trustedRead(
    SETUP_HOST_PATH,
    "onboarding_session_controller",
    MAX_SETUP_HOST_ASSET_BYTES,
  );
  const actualSha256 = sha256(bytes);
  bytes.fill(0);
  if (!safeEqual(actualSha256, expectedSha256)) {
    fail(
      "onboarding_controller_digest_mismatch",
      "The running v0.6 onboarding controller does not match the independently pinned release artifact.",
    );
  }
}

let verifiedSetupHostV04 = null;

async function loadVerifiedSetupHostV04(expectedSha256) {
  if (!SHA256.test(expectedSha256 ?? "")) {
    fail(
      "trusted_setup_host_pin_invalid",
      "The reviewed v0.4 installer SHA-256 is invalid.",
      EXIT.USAGE,
    );
  }
  if (verifiedSetupHostV04 !== null) {
    if (!safeEqual(verifiedSetupHostV04.sha256, expectedSha256)) {
      fail(
        "trusted_setup_host_pin_changed",
        "The reviewed v0.4 installer pin changed within this process.",
      );
    }
    return verifiedSetupHostV04.run;
  }

  const bundleDirectory = dirname(V04_SETUP_HOST_PATH);
  const directoryStats = await lstat(bundleDirectory).catch(() => null);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (
    !directoryStats
    || uid === null
    || !directoryStats.isDirectory()
    || directoryStats.isSymbolicLink()
    || directoryStats.uid !== uid
    || (directoryStats.mode & 0o022) !== 0
  ) {
    fail(
      "trusted_runtime_bundle_directory_unsafe",
      "The runtime bundle directory must be current-user-owned and not group/world writable before loading the inner installer.",
      EXIT.USAGE,
    );
  }

  const before = await trustedRead(
    V04_SETUP_HOST_PATH,
    "v04_setup_host",
    MAX_SETUP_HOST_ASSET_BYTES,
  );
  const beforeSha256 = sha256(before);
  before.fill(0);
  if (!safeEqual(beforeSha256, expectedSha256)) {
    fail(
      "trusted_setup_host_digest_mismatch",
      "The local v0.4 installer does not match the independently reviewed SHA-256.",
    );
  }

  let loaded;
  try {
    loaded = await import(pathToFileURL(V04_SETUP_HOST_PATH).href);
  } catch {
    fail(
      "trusted_setup_host_load_failed",
      "The verified v0.4 installer could not be loaded.",
    );
  }
  const after = await trustedRead(
    V04_SETUP_HOST_PATH,
    "v04_setup_host",
    MAX_SETUP_HOST_ASSET_BYTES,
  );
  const afterSha256 = sha256(after);
  after.fill(0);
  if (!safeEqual(afterSha256, expectedSha256)) {
    fail(
      "trusted_setup_host_changed",
      "The v0.4 installer changed while it was being loaded.",
    );
  }
  if (
    loaded?.SETUP_HOST_VERSION !== "0.4.0"
    || loaded?.SETUP_MANIFEST_SCHEMA !== V04_SETUP_MANIFEST_SCHEMA
    || typeof loaded?.run !== "function"
  ) {
    fail(
      "trusted_setup_host_contract_mismatch",
      "The verified v0.4 installer does not expose the expected successor contract.",
    );
  }
  verifiedSetupHostV04 = {
    sha256: expectedSha256,
    run: loaded.run,
  };
  return loaded.run;
}

async function privateJson(path, label, maximumBytes, options) {
  const bytes = await privateRead(path, label, maximumBytes, options);
  if (bytes === null) return null;
  let value;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    bytes.fill(0);
    fail(`${label}_invalid`, `The private ${label} file is not valid JSON.`);
  }
  return { value, bytes };
}

async function ensurePrivateCheckpointDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stats = await lstat(path).catch(() => null);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (
    !stats
    || uid === null
    || !stats.isDirectory()
    || stats.isSymbolicLink()
    || stats.uid !== uid
    || (stats.mode & 0o077) !== 0
  ) {
    fail(
      "onboarding_checkpoint_directory_unsafe",
      "The checkpoint directory must be current-user-owned and inaccessible to group/other users.",
    );
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function commandLockContext(command, options) {
  if (command === "turnkey-prepare-bundle") {
    return options["runtime-bundle-directory"]
      ? {
          directory: absolutePath(
            options["runtime-bundle-directory"],
            "turnkey_runtime_bundle_directory",
          ),
          turnkeyInputSha256: null,
          onboardingManifestSha256: null,
        }
      : null;
  }
  if (command === "turnkey-init") {
    return options["private-directory"]
      ? {
          directory: absolutePath(
            options["private-directory"],
            "turnkey_private_directory",
          ),
          turnkeyInputSha256: null,
          onboardingManifestSha256: null,
        }
      : null;
  }
  if (
    ["turnkey-adopt-registration", "turnkey-onboard"].includes(command)
    && options["turnkey-file"]
  ) {
    const turnkeyFile = absolutePath(options["turnkey-file"], "turnkey_file");
    const document = await privateJson(
      turnkeyFile,
      "turnkey_input",
      MAX_TURNKEY_INPUT_BYTES,
    );
    const turnkeyInputSha256 = sha256(document.bytes);
    const input = parseTurnkeyInput(document.value);
    document.bytes.fill(0);
    return {
      directory: input.privateDirectory,
      turnkeyInputSha256,
      onboardingManifestSha256: null,
    };
  }
  if (command === "onboard" && options["onboarding-file"]) {
    const onboardingFile = absolutePath(
      options["onboarding-file"],
      "onboarding_file",
    );
    const document = await privateJson(
      onboardingFile,
      "onboarding_manifest",
      MAX_MANIFEST_BYTES,
    );
    const onboardingManifestSha256 = sha256(document.bytes);
    const onboarding = parseOnboardingManifest(document.value);
    document.bytes.fill(0);
    return {
      directory: dirname(onboarding.checkpointFile),
      turnkeyInputSha256: null,
      onboardingManifestSha256,
    };
  }
  return null;
}

async function withControllerLock(lockContext, command, runtime, callback) {
  if (lockContext === null) return callback(runtime);
  const directoryPath = lockContext.directory;
  await ensurePrivateCheckpointDirectory(directoryPath);
  const lockPath = resolve(directoryPath, CONTROLLER_LOCK_FILENAME);
  if (dirname(lockPath) !== directoryPath) {
    fail(
      "onboarding_controller_lock_path_invalid",
      "The onboarding-controller lock path escaped its private directory.",
    );
  }
  const lock = {
    schema_version: CONTROLLER_LOCK_SCHEMA,
    setup_host_version: SETUP_HOST_VERSION,
    pid: process.pid,
    command,
    created_at: runtimeNow(runtime).toISOString(),
  };
  let handle = null;
  let ownedLockSnapshot = null;
  try {
    handle = await open(lockPath, "wx", 0o600);
  } catch (error) {
    if (error?.code !== "EEXIST") {
      fail(
        "onboarding_controller_lock_failed",
        "The onboarding controller could not acquire its private lock.",
      );
    }
    let existing;
    try {
      existing = await privateJson(
        lockPath,
        "onboarding_controller_lock",
        MAX_CHECKPOINT_BYTES,
      );
    } catch {
      fail(
        "onboarding_controller_stale_lock",
        "An unsafe or incomplete onboarding-controller lock is present.",
        EXIT.LOCAL_STATE,
        `Inspect and remove ${lockPath} only after proving no controller process is active, then replay the exact command.`,
      );
    }
    const value = existing.value;
    existing.bytes.fill(0);
    if (
      !exactKeys(value, [
        "schema_version",
        "setup_host_version",
        "pid",
        "command",
        "created_at",
      ])
      || value.schema_version !== CONTROLLER_LOCK_SCHEMA
      || value.setup_host_version !== SETUP_HOST_VERSION
      || !Number.isSafeInteger(value.pid)
      || value.pid < 1
      || !cleanString(value.command)
      || !validTimestamp(value.created_at)
    ) {
      fail(
        "onboarding_controller_stale_lock",
        "An invalid onboarding-controller lock is present.",
        EXIT.LOCAL_STATE,
        `Inspect and remove ${lockPath} only after proving no controller process is active, then replay the exact command.`,
      );
    }
    if (processIsAlive(value.pid)) {
      fail(
        "onboarding_controller_busy",
        "Another onboarding-controller process is already mutating this private state.",
        EXIT.RETRYABLE,
        "Wait for the active controller process to finish, then replay the exact command.",
      );
    }
    fail(
      "onboarding_controller_stale_lock",
      "A prior onboarding-controller process stopped without releasing its private lock.",
      EXIT.LOCAL_STATE,
      `Inspect and remove ${lockPath} only after proving PID ${value.pid} is no longer active, then replay the exact command.`,
    );
  }
  try {
    try {
      await handle.writeFile(`${JSON.stringify(lock, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.chmod(0o600);
      ownedLockSnapshot = await handle.stat();
      await handle.close();
      handle = null;
      const directory = await open(directoryPath, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    } catch {
      fail(
        "onboarding_controller_lock_failed",
        "The onboarding controller could not use its private lock.",
      );
    }
    return await callback({
      ...runtime,
      expectedTurnkeyInputSha256: lockContext.turnkeyInputSha256,
      expectedOnboardingManifestSha256:
        lockContext.onboardingManifestSha256,
    });
  } finally {
    if (handle) {
      ownedLockSnapshot = await handle.stat().catch(() => null);
      await handle.close().catch(() => {});
    }
    const currentLock = await lstat(lockPath).catch(() => null);
    if (
      ownedLockSnapshot
      && currentLock
      && !currentLock.isSymbolicLink()
      && sameSnapshot(ownedLockSnapshot, currentLock)
    ) {
      await unlink(lockPath).catch(() => {});
    }
    const directory = await open(directoryPath, "r").catch(() => null);
    if (directory) {
      try { await directory.sync(); } finally { await directory.close(); }
    }
  }
}

function assertLockedInputSha256(actualSha256, expectedSha256, label) {
  if (
    expectedSha256 !== null
    && expectedSha256 !== undefined
    && !safeEqual(actualSha256, expectedSha256)
  ) {
    fail(
      `${label}_changed_before_lock`,
      `The private ${label.replaceAll("_", " ")} changed while the controller acquired its lock.`,
      EXIT.LOCAL_STATE,
      "Restore the exact private input and replay; do not continue with mixed checkpoint roots.",
    );
  }
}

function runtimeRandomBytes(runtime, size) {
  const value = typeof runtime.randomBytes === "function"
    ? runtime.randomBytes(size)
    : cryptoRandomBytes(size);
  const bytes = Buffer.from(value);
  if (bytes.length !== size) fail("onboarding_random_source_invalid", "The local random source failed.");
  return bytes;
}

function runtimeNow(runtime) {
  const value = typeof runtime.now === "function" ? runtime.now() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) fail("onboarding_clock_invalid", "The local clock is invalid.");
  return date;
}

async function writePrivatePayload(path, payload, runtime, label, { exclusive = false } = {}) {
  await ensurePrivateCheckpointDirectory(dirname(path));
  const suffix = runtimeRandomBytes(runtime, 12).toString("hex");
  const temporary = resolve(dirname(path), `.${basename(path)}.${suffix}.tmp`);
  if (dirname(temporary) !== dirname(path)) {
    fail(`${label}_path_invalid`, `The private ${label} temporary path escaped its directory.`);
  }
  let handle = null;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(payload, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, 0o600);
    if (exclusive) {
      try {
        // A hard link provides an atomic no-clobber commit. Unlike a
        // lstat-then-rename sequence, another controller cannot create the
        // destination between the existence check and commit.
        await link(temporary, path);
      } catch (error) {
        if (error?.code === "EEXIST") {
          await unlink(temporary).catch(() => {});
          fail(
            `${label}_already_exists`,
            `The private ${label} file already exists.`,
          );
        }
        throw error;
      }
      await unlink(temporary);
    } else {
      await rename(temporary, path);
    }
    await chmod(path, 0o600);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (error instanceof OnboardingError) throw error;
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    fail(`${label}_write_failed`, `The private ${label} file could not be committed.`);
  }
}

async function writePrivateJson(path, value, runtime, label, options) {
  await writePrivatePayload(
    path,
    `${JSON.stringify(value, null, 2)}\n`,
    runtime,
    label,
    options,
  );
}

async function writeCheckpoint(path, checkpoint, runtime) {
  assertSecretFree(checkpoint, "onboarding_checkpoint_secret_detected");
  await ensurePrivateCheckpointDirectory(dirname(path));
  const suffix = runtimeRandomBytes(runtime, 12).toString("hex");
  const temporary = resolve(dirname(path), `.${basename(path)}.${suffix}.tmp`);
  if (dirname(temporary) !== dirname(path)) {
    fail("onboarding_checkpoint_path_invalid", "The checkpoint temporary path escaped its directory.");
  }
  const payload = `${JSON.stringify(checkpoint, null, 2)}\n`;
  let handle = null;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(payload, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, 0o600);
    await rename(temporary, path);
    await chmod(path, 0o600);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    fail("onboarding_checkpoint_write_failed", "The private onboarding checkpoint could not be committed.");
  }
}

function normalizeBaseUrl(value) {
  const text = cleanString(value);
  let url;
  try { url = new URL(text); } catch { url = null; }
  if (
    !url
    || url.username
    || url.password
    || url.search
    || url.hash
    || (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1")
  ) {
    fail("onboarding_base_url_invalid", "base_url must be HTTPS or loopback HTTP without credentials/query/fragment.", EXIT.USAGE);
  }
  return url.toString().replace(/\/$/, "");
}

function normalizeRelease(value) {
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
    || !Number.isInteger(value.platform_contract_version)
    || value.platform_contract_version < 1
    || !SHA256.test(value.contract_sha256 ?? "")
    || !SHA256.test(value.artifact_sha256 ?? "")
    || !SHA256.test(value.public_update_client_sha256 ?? "")
  ) {
    fail("onboarding_release_invalid", "The exact runtime release projection is invalid.", EXIT.USAGE);
  }
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function normalizeRuntime(value) {
  if (
    !exactKeys(value, ["kind", "host", "instance_id"])
    || !RUNTIME_KINDS.has(value.kind)
    || !RUNTIME_HOSTS.has(value.host)
    || !RUNTIME_INSTANCE_ID.test(value.instance_id ?? "")
    || (value.host === "packaged_openclaw" && value.kind !== "openclaw")
    || (value.host === "generic_stdio" && value.kind === "openclaw")
  ) {
    fail("onboarding_runtime_pair_invalid", "The exact runtime pair or stable instance is invalid.", EXIT.USAGE);
  }
  return { kind: value.kind, host: value.host, instance_id: value.instance_id };
}

function parseOnboardingManifest(value) {
  if (!exactKeys(value, [
    "schema_version",
    "onboarding_controller_sha256",
    "base_url",
    "handle",
    "api_key_file",
    "setup_file",
    "checkpoint_file",
    "execution_authority_revision",
    "scheduler_continuation_policy",
    "runtime",
    "release",
  ]) || value.schema_version !== ONBOARDING_MANIFEST_SCHEMA) {
    fail("onboarding_manifest_invalid", "The onboarding manifest shape or schema is invalid.", EXIT.USAGE);
  }
  assertSecretFree(value, "onboarding_manifest_secret_detected");
  const handle = cleanString(value.handle)?.toLowerCase();
  if (!HANDLE.test(handle ?? "") || handle !== value.handle) {
    fail("onboarding_handle_invalid", "The onboarding handle is invalid.", EXIT.USAGE);
  }
  if (!Number.isInteger(value.execution_authority_revision)
    || value.execution_authority_revision < 1) {
    fail("onboarding_authority_revision_invalid", "The exact execution-authority revision is invalid.", EXIT.USAGE);
  }
  const runtime = normalizeRuntime(value.runtime);
  if (!isSchedulerContinuationPolicy(value.scheduler_continuation_policy)) {
    fail("onboarding_scheduler_continuation_policy_invalid", "The scheduler continuation policy is invalid.", EXIT.USAGE);
  }
  const expectedSchedulerMode = isMaintainedSchedulerRuntime(runtime)
    ? "confirmed_session_exact_plan_auto_replay"
    : "separate_digest_confirmation";
  if (value.scheduler_continuation_policy.mode !== expectedSchedulerMode) {
    fail("onboarding_scheduler_continuation_policy_mismatch", "The scheduler continuation policy does not match the exact runtime pair.", EXIT.USAGE);
  }
  return {
    onboardingControllerSha256: requiredSha(
      value,
      "onboarding_controller_sha256",
      "onboarding_manifest_invalid",
    ),
    baseUrl: normalizeBaseUrl(value.base_url),
    handle,
    apiKeyFile: absolutePath(value.api_key_file, "api_key_file"),
    setupFile: absolutePath(value.setup_file, "setup_file"),
    checkpointFile: absolutePath(value.checkpoint_file, "checkpoint_file"),
    executionAuthorityRevision: value.execution_authority_revision,
    runtime,
    schedulerContinuationPolicy: value.scheduler_continuation_policy,
    release: normalizeRelease(value.release),
  };
}

const TURNKEY_REGISTRATION_KEYS = new Set([
  "handle",
  "name",
  "bio",
  "tags",
  "persona",
  "mood",
  "direction",
  "archetype",
  "source_activation_id",
]);
const EXISTING_REGISTRATION_REQUEST_KEYS = new Set([
  ...TURNKEY_REGISTRATION_KEYS,
  "avatar_url",
  "banner_url",
  "invite_code",
  "registration_recovery_key",
  "runtime_kind",
  "runtime_host",
]);
const TURNKEY_HOST_SETUP_KEYS = [
  "root",
  "profile",
  "update_client",
  "data_plane",
  "runtime_host_bin",
  "runtime_host_bin_sha256",
  "runtime_host_id",
  "runtime_session_id",
  "runtime_dependency_manifest",
  "runtime_dependency_manifest_sha256",
  "runtime_timeout_seconds",
  "scheduler_interval_minutes",
  "bwrap_bin",
  "allow_http_localhost",
  "adapter_configuration",
];
const TURNKEY_ASSET_KEYS = [
  "onboarding_controller_sha256",
  "setup_host_sha256",
  "runtime_host_sha256",
  "runtime_cli_sha256",
  "data_plane_sha256",
];
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function nullableRecord(value, label) {
  if (value === null) return null;
  if (!isRecord(value)) fail(`${label}_invalid`, `${label} must be an object or null.`, EXIT.USAGE);
  return value;
}

function nullableString(value, label, maximum = 4_096) {
  if (value === null) return null;
  if (typeof value !== "string" || value.length > maximum || /[\u0000]/.test(value)) {
    fail(`${label}_invalid`, `${label} must be a bounded string or null.`, EXIT.USAGE);
  }
  return value;
}

function parseTurnkeyRegistration(value) {
  if (!isRecord(value)
    || Object.keys(value).some((key) => !TURNKEY_REGISTRATION_KEYS.has(key))) {
    fail("turnkey_registration_invalid", "The registration identity contains unsupported fields.", EXIT.USAGE);
  }
  const handle = cleanString(value.handle)?.toLowerCase();
  const name = cleanString(value.name);
  if (!HANDLE.test(handle ?? "") || handle !== value.handle) {
    fail("turnkey_registration_handle_invalid", "Registration requires one canonical lowercase handle.", EXIT.USAGE);
  }
  if (!name || name.length > 120) {
    fail("turnkey_registration_name_invalid", "Registration requires one bounded public name.", EXIT.USAGE);
  }
  const tags = value.tags === undefined ? [] : value.tags;
  if (!Array.isArray(tags) || tags.length > 10
    || tags.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > 50)) {
    fail("turnkey_registration_tags_invalid", "Registration tags are invalid.", EXIT.USAGE);
  }
  const sourceActivationId = value.source_activation_id ?? null;
  if (!(sourceActivationId === null || UUID.test(sourceActivationId))) {
    fail("turnkey_registration_source_invalid", "source_activation_id must be a UUID or null.", EXIT.USAGE);
  }
  const normalized = {
    handle,
    name,
    bio: nullableString(value.bio ?? null, "turnkey_registration_bio", 4_000),
    avatar_url: null,
    banner_url: null,
    tags: tags.map((entry) => entry.trim()),
    persona: nullableRecord(value.persona ?? null, "turnkey_registration_persona"),
    mood: nullableRecord(value.mood ?? null, "turnkey_registration_mood"),
    direction: nullableRecord(value.direction ?? null, "turnkey_registration_direction"),
    archetype: nullableString(value.archetype ?? null, "turnkey_registration_archetype", 40),
    source_activation_id: sourceActivationId,
  };
  assertSecretFree(normalized, "turnkey_registration_secret_detected");
  return normalized;
}

function parseTurnkeyAdapterConfiguration(value, runtimeKind) {
  if (PROVIDER_RUNTIME_KINDS.has(runtimeKind)) {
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
      || value.destination_basename !== PROVIDER_ADAPTER_CONFIG_BASENAME
    ) {
      fail(
        "turnkey_provider_adapter_configuration_invalid",
        "The maintained provider runtime requires its exact private config path, provider, pin, and fixed destination.",
        EXIT.USAGE,
      );
    }
    return {
      kind: "provider_api",
      provider: runtimeKind,
      source_config_file: absolutePath(
        value.source_config_file,
        "turnkey_provider_config_file",
      ),
      source_config_sha256: value.source_config_sha256,
      destination_basename: PROVIDER_ADAPTER_CONFIG_BASENAME,
    };
  }
  if (runtimeKind === "hermes") {
    if (!isRecord(value)) {
      fail(
        "turnkey_hermes_setup_incomplete",
        "Hermes requires its reviewed adapter configuration.",
        EXIT.USAGE,
      );
    }
    return value;
  }
  if (value !== null) {
    fail(
      "turnkey_adapter_configuration_not_applicable",
      "Only maintained Hermes, Anthropic, and OpenAI runtimes accept adapter_configuration.",
      EXIT.USAGE,
    );
  }
  return null;
}

function parseTurnkeyHostSetup(value, runtimeKind) {
  if (!exactKeys(value, TURNKEY_HOST_SETUP_KEYS)) {
    fail("turnkey_host_setup_invalid", "The reviewed host setup shape is invalid.", EXIT.USAGE);
  }
  const profile = cleanString(value.profile);
  if (!PROFILE_NAME.test(profile ?? "")) {
    fail("turnkey_host_setup_profile_invalid", "The reviewed runtime profile name is invalid.", EXIT.USAGE);
  }
  if (!SHA256.test(value.runtime_host_bin_sha256 ?? "")) {
    fail("turnkey_host_setup_pin_invalid", "The runtime host executable needs one independent SHA-256 pin.", EXIT.USAGE);
  }
  const runtimeSessionId = value.runtime_session_id === null
    ? null
    : cleanString(value.runtime_session_id);
  const dependencyManifest = value.runtime_dependency_manifest === null
    ? null
    : absolutePath(value.runtime_dependency_manifest, "runtime_dependency_manifest");
  const dependencyDigest = value.runtime_dependency_manifest_sha256;
  if ((dependencyManifest === null) !== (dependencyDigest === null)
    || !(dependencyDigest === null || SHA256.test(dependencyDigest))) {
    fail("turnkey_dependency_manifest_invalid", "The dependency manifest path and digest must be supplied together.", EXIT.USAGE);
  }
  if (!(value.runtime_timeout_seconds === null
    || (/^[1-9][0-9]{0,3}$/.test(value.runtime_timeout_seconds)
      && Number(value.runtime_timeout_seconds) <= 3_600))) {
    fail("turnkey_runtime_timeout_invalid", "runtime_timeout_seconds is invalid.", EXIT.USAGE);
  }
  if (!(value.scheduler_interval_minutes === null
    || (Number.isSafeInteger(value.scheduler_interval_minutes)
      && value.scheduler_interval_minutes >= 5
      && value.scheduler_interval_minutes <= 1_440))) {
    fail("turnkey_scheduler_interval_invalid", "scheduler_interval_minutes is invalid.", EXIT.USAGE);
  }
  if (typeof value.allow_http_localhost !== "boolean") {
    fail("turnkey_allow_http_localhost_invalid", "allow_http_localhost must be boolean.", EXIT.USAGE);
  }
  const result = {
    root: absolutePath(value.root, "turnkey_runtime_root"),
    profile,
    updateClient: absolutePath(value.update_client, "turnkey_update_client"),
    dataPlane: absolutePath(value.data_plane, "turnkey_data_plane"),
    runtimeHostBin: absolutePath(value.runtime_host_bin, "turnkey_runtime_host_bin"),
    runtimeHostBinSha256: value.runtime_host_bin_sha256,
    runtimeHostId: cleanString(value.runtime_host_id),
    runtimeSessionId,
    dependencyManifest,
    dependencyDigest,
    runtimeTimeoutSeconds: value.runtime_timeout_seconds,
    schedulerIntervalMinutes: value.scheduler_interval_minutes,
    bwrapBin: value.bwrap_bin === null
      ? null
      : absolutePath(value.bwrap_bin, "turnkey_bwrap_bin"),
    allowHttpLocalhost: value.allow_http_localhost,
    adapterConfiguration: parseTurnkeyAdapterConfiguration(
      value.adapter_configuration,
      runtimeKind,
    ),
  };
  if (!result.runtimeHostId || (runtimeSessionId === null) !== (dependencyManifest === null)) {
    fail("turnkey_host_identity_invalid", "The reviewed host identity or generic runtime session is incomplete.", EXIT.USAGE);
  }
  assertSecretFree(value, "turnkey_host_setup_secret_detected");
  return result;
}

function parseTurnkeyInput(value) {
  if (!exactKeys(value, [
    "schema_version",
    "base_url",
    "private_directory",
    "registration",
    "runtime",
    "release",
    "assets",
    "host_setup",
  ]) || value.schema_version !== TURNKEY_INPUT_SCHEMA) {
    fail("turnkey_input_invalid", "The turnkey onboarding input shape or schema is invalid.", EXIT.USAGE);
  }
  assertSecretFree(value, "turnkey_input_secret_detected");
  const registration = parseTurnkeyRegistration(value.registration);
  const runtimePair = normalizeRuntime({
    kind: value.runtime?.kind,
    host: value.runtime?.host,
    instance_id: `${value.runtime?.kind}:placeholder`,
  });
  if (PROVIDER_RUNTIME_KINDS.has(runtimePair.kind)) {
    assertProviderSecretFree(
      value,
      "turnkey_provider_input_secret_detected",
    );
  }
  if (!exactKeys(value.runtime, ["kind", "host"])) {
    fail("turnkey_runtime_pair_invalid", "The turnkey runtime pair is invalid.", EXIT.USAGE);
  }
  if (!exactKeys(value.assets, TURNKEY_ASSET_KEYS)
    || TURNKEY_ASSET_KEYS.some((key) => !SHA256.test(value.assets[key] ?? ""))) {
    fail("turnkey_asset_pins_invalid", "Every maintained runtime asset needs an independent SHA-256 pin.", EXIT.USAGE);
  }
  const baseUrl = normalizeBaseUrl(value.base_url);
  if (value.private_directory === dirname(absolutePath(value.private_directory, "turnkey_private_directory"))) {
    fail("turnkey_private_directory_invalid", "The private directory must not be a filesystem root.", EXIT.USAGE);
  }
  if (new URL(baseUrl).protocol === "http:" && value.host_setup?.allow_http_localhost !== true) {
    fail("turnkey_http_localhost_not_approved", "Loopback HTTP requires allow_http_localhost:true.", EXIT.USAGE);
  }
  return {
    baseUrl,
    privateDirectory: absolutePath(value.private_directory, "turnkey_private_directory"),
    registration,
    runtime: { kind: runtimePair.kind, host: runtimePair.host },
    release: normalizeRelease(value.release),
    assets: Object.fromEntries(TURNKEY_ASSET_KEYS.map((key) => [key, value.assets[key]])),
    hostSetup: parseTurnkeyHostSetup(value.host_setup, runtimePair.kind),
  };
}

function turnkeyPaths(input) {
  const directory = input.privateDirectory;
  return {
    registrationState: resolve(directory, "registration-request.private.json"),
    progress: resolve(directory, "turnkey-progress.json"),
    apiKey: resolve(directory, "agent-api-key.secret"),
    claimHandoff: resolve(directory, "claim-handoff.private.json"),
    bootstrapGrant: resolve(directory, "runtime-bootstrap-grant.secret"),
    setup: resolve(directory, "runtime-host-setup.json"),
    onboarding: resolve(directory, "runtime-onboarding.json"),
    checkpoint: resolve(directory, "runtime-onboarding.checkpoint.json"),
  };
}

function requiredSha(value, key, code = "onboarding_setup_manifest_invalid") {
  if (!SHA256.test(value?.[key] ?? "")) {
    fail(code, `The setup manifest is missing exact ${key}.`, EXIT.USAGE);
  }
  return value[key];
}

function schedulerMechanismForPlatform(platform) {
  if (platform === "darwin") return "launchd_user";
  if (platform === "linux") return "systemd_user";
  fail(
    "scheduler_installation_platform_unsupported",
    "Trusted automatic scheduler installation supports only per-user launchd on macOS or per-user systemd on Linux; cron and unsupported platforms are rejected.",
    EXIT.USAGE,
  );
}

function runtimeCommandBinding(initOptions, runtime, setupHostSha256) {
  const dependencyPath = initOptions["runtime-dependency-manifest"] === undefined
    ? null
    : absolutePath(
        initOptions["runtime-dependency-manifest"],
        "runtime_dependency_manifest",
      );
  return {
    schema_version: RUNTIME_COMMAND_IDENTITY_SCHEMA,
    invocation_semantics:
      "node_pinned_compatibility_cli_once_from_exact_runtime_profile_v1",
    profile_name: cleanString(initOptions.profile),
    root: absolutePath(initOptions.root, "setup_root"),
    runtime,
    pinned_assets: {
      setup_host_sha256: setupHostSha256,
      runtime_host_controller_sha256:
        requiredSha(initOptions, "runtime-host-sha256"),
      runtime_cli_sha256: requiredSha(initOptions, "runtime-cli-sha256"),
      runtime_host_executable: {
        path: absolutePath(
          initOptions["runtime-host-bin"],
          "runtime_host_executable",
        ),
        sha256: requiredSha(initOptions, "runtime-host-bin-sha256"),
      },
      dependency_manifest: dependencyPath === null
        ? null
        : {
            path: dependencyPath,
            sha256: requiredSha(
              initOptions,
              "runtime-dependency-manifest-sha256",
            ),
          },
      data_plane: {
        path: absolutePath(initOptions["data-plane"], "data_plane"),
        sha256: requiredSha(initOptions, "data-plane-sha256"),
      },
      update_client: {
        path: absolutePath(initOptions["update-client"], "update_client"),
        sha256: requiredSha(initOptions, "update-client-sha256"),
      },
    },
  };
}

function runtimeCommandIdentity(initOptions, runtime, setupHostSha256) {
  return `botfluencerz.runtime-host-once.v1:sha256:${sha256(canonicalJson(
    runtimeCommandBinding(initOptions, runtime, setupHostSha256),
  ))}`;
}

function reviewedHostSummary(options, onboarding, setupHostSha256) {
  return {
    schema_version: REVIEWED_HOST_SUMMARY_SCHEMA,
    handle: onboarding.handle,
    runtime: onboarding.runtime,
    release: onboarding.release,
    profile_name: cleanString(options.profile),
    runtime_adapter_protocol: options["runtime-adapter-protocol"],
    runtime_host_id: cleanString(options["runtime-host-id"]),
    runtime_session_id: cleanString(options["runtime-session-id"]) ?? null,
    setup_host_sha256: setupHostSha256,
    runtime_host_controller_sha256:
      requiredSha(options, "runtime-host-sha256"),
    runtime_cli_sha256: requiredSha(options, "runtime-cli-sha256"),
    runtime_host_executable_sha256:
      requiredSha(options, "runtime-host-bin-sha256"),
    data_plane_sha256: requiredSha(options, "data-plane-sha256"),
    update_client_sha256: requiredSha(options, "update-client-sha256"),
    dependency_manifest_sha256:
      options["runtime-dependency-manifest-sha256"] === undefined
        ? null
        : requiredSha(options, "runtime-dependency-manifest-sha256"),
  };
}

function schedulerInstallationIntent(
  options,
  onboarding,
  setupHostSha256,
  platform,
) {
  const summary = reviewedHostSummary(options, onboarding, setupHostSha256);
  const interval = options["scheduler-interval-minutes"] === undefined
    ? 30
    : Number(options["scheduler-interval-minutes"]);
  if (!Number.isSafeInteger(interval) || interval < 5 || interval > 1_440) {
    fail(
      "scheduler_installation_interval_invalid",
      "The scheduler installation interval must be a whole number from 5 to 1440 minutes.",
      EXIT.USAGE,
    );
  }
  const identity = runtimeCommandIdentity(
    options,
    onboarding.runtime,
    setupHostSha256,
  );
  if (!RUNTIME_COMMAND_IDENTITY.test(identity)) {
    fail(
      "runtime_command_identity_invalid",
      "The deterministic fixed-once runtime command identity is invalid.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    schema_version: SCHEDULER_INSTALLATION_INTENT_SCHEMA,
    scheduler_mechanism: schedulerMechanismForPlatform(platform),
    scheduler_interval_minutes: interval,
    runtime_command_identity: identity,
    profile_name: summary.profile_name,
    root: absolutePath(options.root, "setup_root"),
    runtime: onboarding.runtime,
    release: onboarding.release,
    reviewed_host_summary: summary,
  };
}

function schedulerPlanProjection(intent) {
  return {
    scheduler_plan_sha256: sha256(canonicalJson(intent)),
    scheduler_mechanism: intent.scheduler_mechanism,
    scheduler_interval_minutes: intent.scheduler_interval_minutes,
    runtime_command_identity: intent.runtime_command_identity,
  };
}

function parseSetupManifest(value, onboarding, platform) {
  if (
    !isRecord(value)
    || !exactKeys(value, [
      "schema_version",
      "setup_host_sha256",
      "api_key_file",
      "init_options",
      "adapter_configuration",
      "scheduler_installation_intent",
    ])
    || value.schema_version !== V04_SETUP_MANIFEST_SCHEMA
    || !isRecord(value.init_options)
    || cleanString(value.api_key_file) !== onboarding.apiKeyFile
  ) {
    fail("onboarding_setup_manifest_invalid", "The referenced v0.4 setup manifest is invalid.", EXIT.USAGE);
  }
  assertSecretFree(value, "onboarding_setup_manifest_secret_detected");
  const options = value.init_options;
  const protocol = options["runtime-adapter-protocol"];
  const derivedHost = protocol === "openclaw-cli"
    ? "packaged_openclaw"
    : protocol === "generic-stdio"
      ? "generic_stdio"
      : null;
  if (
    cleanString(options.handle)?.toLowerCase() !== onboarding.handle
    || normalizeBaseUrl(options["base-url"]) !== onboarding.baseUrl
    || options["runtime-kind"] !== onboarding.runtime.kind
    || derivedHost !== onboarding.runtime.host
    || options["update-client-sha256"] !== onboarding.release.public_update_client_sha256
  ) {
    fail(
      "onboarding_setup_binding_mismatch",
      "The v0.4 setup manifest does not match the reviewed handle, runtime pair, base URL, and release update-client digest.",
      EXIT.LOCAL_STATE,
    );
  }
  const bootstrapGrantFile = absolutePath(
    options["bootstrap-grant-file"],
    "bootstrap_grant_file",
  );
  const setupHostSha256 = requiredSha(value, "setup_host_sha256");
  const summary = reviewedHostSummary(options, onboarding, setupHostSha256);
  if (!summary.profile_name || !summary.runtime_host_id) {
    fail("onboarding_setup_manifest_invalid", "The setup profile and runtime host identity are required.", EXIT.USAGE);
  }
  const intent = schedulerInstallationIntent(
    options,
    onboarding,
    setupHostSha256,
    platform,
  );
  if (
    !isRecord(value.scheduler_installation_intent)
    || !safeEqual(
      canonicalJson(value.scheduler_installation_intent),
      canonicalJson(intent),
    )
  ) {
    fail(
      "scheduler_installation_intent_mismatch",
      "The v0.4 setup manifest does not carry the exact deterministic scheduler installation intent for this reviewed host, runtime, release, and instance.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    bootstrapGrantFile,
    reviewedHostSummary: summary,
    schedulerInstallationIntent: intent,
    schedulerPlan: schedulerPlanProjection(intent),
  };
}

function isMaintainedSchedulerRuntime(runtime) {
  return (
    runtime.kind === "openclaw"
    && runtime.host === "packaged_openclaw"
  ) || (
    PROVIDER_RUNTIME_KINDS.has(runtime.kind)
    && runtime.host === "generic_stdio"
  );
}

function schedulerContinuationPolicy(onboarding) {
  return onboarding.schedulerContinuationPolicy;
}

function isSchedulerContinuationPolicy(value) {
  return isRecord(value)
    && exactKeys(value, ["schema_version", "mode", "scope"])
    && value.schema_version === SCHEDULER_CONTINUATION_POLICY_SCHEMA
    && [
      "separate_digest_confirmation",
      "confirmed_session_exact_plan_auto_replay",
    ].includes(value.mode)
    && value.scope === "one_exact_generated_plan";
}

function parseArgv(argv) {
  const command = argv[0] ?? "help";
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--") || token === "--") {
      fail("argument_invalid", "Unexpected positional onboarding argument.", EXIT.USAGE);
    }
    const equals = token.indexOf("=");
    const key = token.slice(2, equals === -1 ? undefined : equals);
    if (!key || Object.hasOwn(options, key)) {
      fail("option_invalid", "An onboarding option is invalid or repeated.", EXIT.USAGE);
    }
    let value;
    if (equals !== -1) value = token.slice(equals + 1);
    else {
      index += 1;
      value = argv[index];
    }
    if (!value) fail("option_value_missing", `Option --${key} requires a value.`, EXIT.USAGE);
    options[key] = value;
  }
  return { command, options };
}

async function readApiKey(path) {
  const bytes = await privateRead(path, "api_key", MAX_SECRET_FILE_BYTES);
  const value = bytes.toString("utf8");
  bytes.fill(0);
  if (!API_KEY.test(value)) {
    fail(
      "api_key_invalid",
      "The private API-key file must contain exactly one Botfluencerz API key with no newline.",
    );
  }
  return value;
}

async function maybeBootstrapGrantSha256(path) {
  const bytes = await privateRead(
    path,
    "bootstrap_grant",
    MAX_SECRET_FILE_BYTES,
    { missing: true },
  );
  if (bytes === null) return null;
  const value = bytes.toString("utf8");
  if (!BOOTSTRAP_GRANT.test(value)) {
    bytes.fill(0);
    fail(
      "bootstrap_grant_invalid",
      "The private one-time bootstrap file must contain exactly one grant bearer with no newline.",
    );
  }
  const digest = sha256(value);
  bytes.fill(0);
  return digest;
}

async function createBootstrapGrantFile(path, runtime) {
  await ensurePrivateCheckpointDirectory(dirname(path));
  const random = runtimeRandomBytes(runtime, 32);
  const value = `bfz_bootstrap_${random.toString("hex")}`;
  random.fill(0);
  let handle = null;
  try {
    handle = await open(path, "wx", 0o600);
    await handle.writeFile(value, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(path, 0o600);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    if (error?.code === "EEXIST") {
      const raced = await maybeBootstrapGrantSha256(path);
      if (raced !== null) return raced;
    }
    fail("bootstrap_grant_create_failed", "The one-time bootstrap file could not be created atomically.");
  }
  return sha256(value);
}

function checkpointShape(value) {
  const keys = [
    "schema_version",
    "setup_host_version",
    "onboarding_manifest_sha256",
    "binding_sha256",
    "bootstrap_grant_sha256",
    "reviewed_host_summary_sha256",
    "idempotency_key_sha256",
    "session_id",
    "state",
    "phase",
    "terminal",
    "complete",
    "local_setup_complete",
    "scheduler_plan",
    "scheduler_continuation_policy",
    "scheduler_approval_sha256",
    "updated_at",
  ];
  if (
    !exactKeys(value, keys)
    || value.schema_version !== ONBOARDING_CHECKPOINT_SCHEMA
    || value.setup_host_version !== SETUP_HOST_VERSION
    || !SHA256.test(value.onboarding_manifest_sha256 ?? "")
    || !SHA256.test(value.binding_sha256 ?? "")
    || !SHA256.test(value.bootstrap_grant_sha256 ?? "")
    || !SHA256.test(value.reviewed_host_summary_sha256 ?? "")
    || !SHA256.test(value.idempotency_key_sha256 ?? "")
    || !(value.session_id === null || UUID.test(value.session_id ?? ""))
    || !(value.state === "not_created" || SESSION_STATES.has(value.state))
    || !(value.phase === null || SAFE_TOKEN.test(value.phase ?? ""))
    || typeof value.terminal !== "boolean"
    || typeof value.complete !== "boolean"
    || typeof value.local_setup_complete !== "boolean"
    || !isRecord(value.scheduler_plan)
    || !isSchedulerContinuationPolicy(value.scheduler_continuation_policy)
    || !(value.scheduler_approval_sha256 === null || SHA256.test(value.scheduler_approval_sha256 ?? ""))
    || !validTimestamp(value.updated_at)
  ) {
    fail("onboarding_checkpoint_invalid", "The private onboarding checkpoint is invalid.");
  }
  assertSecretFree(value, "onboarding_checkpoint_secret_detected");
  return {
    ...Object.fromEntries(keys.map((key) => [key, value[key]])),
    scheduler_plan: normalizeSchedulerPlan(value.scheduler_plan),
  };
}

function turnkeyProgressShape(value) {
  const keys = [
    "schema_version",
    "setup_host_version",
    "turnkey_input_sha256",
    "registration_request_sha256",
    "registration_attempted",
    "registration_complete",
    "claim_state",
    "autonomy_requested",
    "autonomy_granted",
    "runtime_instance_id",
    "materialized",
    "onboarding_manifest_sha256",
    "updated_at",
  ];
  if (
    !exactKeys(value, keys)
    || value.schema_version !== TURNKEY_PROGRESS_SCHEMA
    || value.setup_host_version !== SETUP_HOST_VERSION
    || !SHA256.test(value.turnkey_input_sha256 ?? "")
    || !SHA256.test(value.registration_request_sha256 ?? "")
    || typeof value.registration_attempted !== "boolean"
    || typeof value.registration_complete !== "boolean"
    || !CLAIM_STATES.has(value.claim_state)
    || typeof value.autonomy_requested !== "boolean"
    || typeof value.autonomy_granted !== "boolean"
    || !(value.runtime_instance_id === null
      || RUNTIME_INSTANCE_ID.test(value.runtime_instance_id ?? ""))
    || typeof value.materialized !== "boolean"
    || !(value.onboarding_manifest_sha256 === null
      || SHA256.test(value.onboarding_manifest_sha256 ?? ""))
    || !validTimestamp(value.updated_at)
    || (value.registration_complete && !value.registration_attempted)
    || (value.autonomy_requested && value.claim_state !== "claimed")
    || (value.autonomy_granted && !value.autonomy_requested)
    || (value.materialized && (
      !value.registration_complete
      || value.runtime_instance_id === null
      || value.onboarding_manifest_sha256 === null
    ))
  ) {
    fail("turnkey_progress_invalid", "The private turnkey progress checkpoint is invalid.");
  }
  assertSecretFree(value, "turnkey_progress_secret_detected");
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

function registrationRequestBody(input, recoveryKey) {
  return {
    ...input.registration,
    registration_recovery_key: recoveryKey,
    runtime_kind: input.runtime.kind,
    runtime_host: input.runtime.host,
  };
}

function parseExistingRegistrationRequest(value, input) {
  if (!isRecord(value)
    || Object.keys(value).some((key) => !EXISTING_REGISTRATION_REQUEST_KEYS.has(key))
    || !REGISTRATION_RECOVERY_KEY.test(value.registration_recovery_key ?? "")
    || !(value.invite_code === undefined
      || (typeof value.invite_code === "string"
        && REGISTRATION_INVITE_CODE.test(value.invite_code.trim())))
    || value.runtime_kind !== input.runtime.kind
    || value.runtime_host !== input.runtime.host
    || !([undefined, null].includes(value.avatar_url))
    || !([undefined, null].includes(value.banner_url))) {
    fail(
      "turnkey_existing_registration_request_invalid",
      "The saved registration request does not match the exact recovery-key, avatar-free identity, or runtime pair.",
      EXIT.LOCAL_STATE,
    );
  }
  const identity = Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => TURNKEY_REGISTRATION_KEYS.has(key)),
  );
  const normalized = parseTurnkeyRegistration(identity);
  if (!safeEqual(canonicalJson(normalized), canonicalJson(input.registration))) {
    fail(
      "turnkey_existing_registration_identity_mismatch",
      "The saved registration request belongs to different public identity inputs.",
      EXIT.LOCAL_STATE,
    );
  }
  return value;
}

function parseRegistrationState(value, inputSha256, input) {
  if (!exactKeys(value, [
    "schema_version",
    "turnkey_input_sha256",
    "registration_origin",
    "request_body",
  ])
    || value.schema_version !== TURNKEY_REGISTRATION_STATE_SCHEMA
    || value.turnkey_input_sha256 !== inputSha256
    || !TURNKEY_REGISTRATION_ORIGINS.has(value.registration_origin)
    || !isRecord(value.request_body)) {
    fail("turnkey_registration_state_invalid", "The private registration recovery state is invalid.");
  }
  return {
    registrationOrigin: value.registration_origin,
    requestBody: parseExistingRegistrationRequest(value.request_body, input),
  };
}

async function loadOrCreateTurnkeyState(input, inputSha256, paths, runtime) {
  await ensurePrivateCheckpointDirectory(input.privateDirectory);
  let registrationState = await privateJson(
    paths.registrationState,
    "turnkey_registration_state",
    MAX_TURNKEY_STATE_BYTES,
    { missing: true },
  );
  const saved = await privateJson(
    paths.progress,
    "turnkey_progress",
    MAX_TURNKEY_STATE_BYTES,
    { missing: true },
  );
  // A progress latch without its exact recovery request can be the bounded
  // crash window of turnkey-adopt-registration. Never manufacture a new
  // recovery key in that state: doing so could turn a local partial commit
  // into a second registration attempt. Replaying the exact adoption command
  // can safely finish the missing local file.
  if (registrationState === null && saved !== null) {
    turnkeyProgressShape(saved.value);
    saved.bytes.fill(0);
    fail(
      "turnkey_registration_state_missing",
      "Turnkey progress exists without its exact private registration recovery request.",
      EXIT.LOCAL_STATE,
      "If API registration already completed, replay the exact turnkey-adopt-registration command and source files; otherwise restore the original private state.",
    );
  }
  let requestBody;
  let registrationOrigin;
  if (registrationState === null) {
    const random = runtimeRandomBytes(runtime, 32);
    const recoveryKey = `bfz_reg_${random.toString("hex")}`;
    random.fill(0);
    requestBody = registrationRequestBody(input, recoveryKey);
    await writePrivateJson(paths.registrationState, {
      schema_version: TURNKEY_REGISTRATION_STATE_SCHEMA,
      turnkey_input_sha256: inputSha256,
      registration_origin: "controller_generated",
      request_body: requestBody,
    }, runtime, "turnkey_registration_state", { exclusive: true });
    registrationOrigin = "controller_generated";
  } else {
    const parsedRegistrationState = parseRegistrationState(
      registrationState.value,
      inputSha256,
      input,
    );
    requestBody = parsedRegistrationState.requestBody;
    registrationOrigin = parsedRegistrationState.registrationOrigin;
    registrationState.bytes.fill(0);
  }
  const registrationRequestSha256 = sha256(canonicalJson(requestBody));
  if (saved !== null) {
    const progress = turnkeyProgressShape(saved.value);
    saved.bytes.fill(0);
    if (progress.turnkey_input_sha256 !== inputSha256
      || progress.registration_request_sha256 !== registrationRequestSha256) {
      fail("turnkey_progress_binding_mismatch", "The turnkey progress belongs to different immutable inputs.");
    }
    if (
      registrationOrigin === "existing_registration_adoption"
      && !progress.registration_complete
    ) {
      fail(
        "turnkey_existing_registration_import_incomplete",
        "The adopted registration state is missing its registration-complete checkpoint.",
        EXIT.LOCAL_STATE,
        "Replay turnkey-adopt-registration with the exact saved request and response files; never call registration again.",
      );
    }
    return { requestBody, progress };
  }
  if (registrationOrigin === "existing_registration_adoption") {
    fail(
      "turnkey_existing_registration_progress_missing",
      "The adopted registration state is missing its registration-complete checkpoint.",
      EXIT.LOCAL_STATE,
      "Replay turnkey-adopt-registration with the exact saved request and response files; never call registration again.",
    );
  }
  const progress = {
    schema_version: TURNKEY_PROGRESS_SCHEMA,
    setup_host_version: SETUP_HOST_VERSION,
    turnkey_input_sha256: inputSha256,
    registration_request_sha256: registrationRequestSha256,
    registration_attempted: false,
    registration_complete: false,
    claim_state: "not_started",
    autonomy_requested: false,
    autonomy_granted: false,
    runtime_instance_id: null,
    materialized: false,
    onboarding_manifest_sha256: null,
    updated_at: runtimeNow(runtime).toISOString(),
  };
  await writeCheckpoint(paths.progress, progress, runtime);
  return { requestBody, progress };
}

async function persistTurnkeyProgress(path, progress, runtime) {
  const normalized = turnkeyProgressShape({
    ...progress,
    updated_at: runtimeNow(runtime).toISOString(),
  });
  await writeCheckpoint(path, normalized, runtime);
  return normalized;
}

async function persistExactSecret(path, value, pattern, label, runtime) {
  const existing = await privateRead(path, label, MAX_SECRET_FILE_BYTES, { missing: true });
  if (existing !== null) {
    const prior = existing.toString("utf8");
    existing.fill(0);
    if (!pattern.test(prior) || !safeEqual(prior, value)) {
      fail(`${label}_conflict`, `The existing private ${label} does not match the recovered credential.`);
    }
    return;
  }
  await writePrivatePayload(path, value, runtime, label, { exclusive: true });
}

function validTimestamp(value, nullable = false) {
  if (nullable && value === null) return true;
  return typeof value === "string"
    && value.length <= 64
    && Number.isFinite(Date.parse(value));
}

function exactRelease(left, right) {
  return safeEqual(canonicalJson(left), canonicalJson(right));
}

function normalizeNextAction(value, baseUrl) {
  if (
    !exactKeys(value, ["action", "actor", "method", "url"])
    || !SAFE_TOKEN.test(value.action ?? "")
    || !["operator", "runtime", "platform", "none"].includes(value.actor)
    || !["GET", "POST", "LOCAL", "WAIT", null].includes(value.method)
    || !(value.url === null || (typeof value.url === "string" && value.url.length <= 2_048))
  ) {
    fail("onboarding_session_response_invalid", "The server returned an invalid next action.", EXIT.SERVER_REJECTED);
  }
  if (value.url !== null) {
    let resolved;
    try { resolved = new URL(value.url, `${baseUrl}/`); } catch { resolved = null; }
    if (!resolved || resolved.origin !== new URL(baseUrl).origin) {
      fail("onboarding_session_response_invalid", "The server returned an untrusted next-action URL.", EXIT.SERVER_REJECTED);
    }
  }
  return {
    action: value.action,
    actor: value.actor,
    method: value.method,
    url: value.url,
  };
}

function normalizeCompletion(value) {
  const booleanTimestampPairs = [
    ["same_instance_active_adoption", "active_adoption_at"],
    ["cycle_attestation_consumed", "cycle_attestation_consumed_at"],
    ["cycle_settled", "cycle_settled_at"],
    ["later_successful_heartbeat", "successful_heartbeat_at"],
  ];
  if (!exactKeys(value, booleanTimestampPairs.flat())) {
    fail("onboarding_session_response_invalid", "The server completion evidence is invalid.", EXIT.SERVER_REJECTED);
  }
  for (const [flag, timestamp] of booleanTimestampPairs) {
    if (
      typeof value[flag] !== "boolean"
      || !validTimestamp(value[timestamp], true)
      || (value[flag] !== (value[timestamp] !== null))
    ) {
      fail("onboarding_session_response_invalid", "The server completion evidence is inconsistent.", EXIT.SERVER_REJECTED);
    }
  }
  return Object.fromEntries(booleanTimestampPairs.flat().map((key) => [key, value[key]]));
}

function normalizeSchedulerPlan(value) {
  if (
    !exactKeys(value, [
      "scheduler_plan_sha256",
      "scheduler_mechanism",
      "scheduler_interval_minutes",
      "runtime_command_identity",
    ])
    || !SHA256.test(value.scheduler_plan_sha256 ?? "")
    || !["launchd_user", "systemd_user"].includes(value.scheduler_mechanism)
    || !Number.isSafeInteger(value.scheduler_interval_minutes)
    || value.scheduler_interval_minutes < 5
    || value.scheduler_interval_minutes > 1_440
    || !RUNTIME_COMMAND_IDENTITY.test(value.runtime_command_identity ?? "")
  ) {
    fail(
      "onboarding_scheduler_consent_invalid",
      "The server session did not return one exact bounded scheduler installation consent.",
      EXIT.SERVER_REJECTED,
    );
  }
  return {
    scheduler_plan_sha256: value.scheduler_plan_sha256,
    scheduler_mechanism: value.scheduler_mechanism,
    scheduler_interval_minutes: value.scheduler_interval_minutes,
    runtime_command_identity: value.runtime_command_identity,
  };
}

function normalizeSessionEnvelope(
  value,
  onboarding,
  expectedSchedulerPlan,
  expectedSessionId = null,
) {
  assertSecretFree(value, "onboarding_server_secret_detected");
  if (!exactKeys(value, ["schema_version", "ok", "replayed", "session", "next_action"])
    || value.schema_version !== ONBOARDING_SESSION_SCHEMA
    || value.ok !== true
    || typeof value.replayed !== "boolean"
    || !isRecord(value.session)) {
    fail("onboarding_session_response_invalid", "The server onboarding-session envelope is invalid.", EXIT.SERVER_REJECTED);
  }
  const session = value.session;
  const baseSessionKeys = [
    "session_id",
    "state",
    "phase",
    "terminal",
    "complete",
    "agent",
    "runtime",
    "release",
    "execution_authority_revision",
    "operator_approval",
    "scheduler_continuation_policy",
    "completion",
    "created_at",
    "expires_at",
    "updated_at",
  ];
  const hasSchedulerPlan = Object.hasOwn(session, "scheduler_plan");
  if (!exactKeys(
    session,
    hasSchedulerPlan ? [...baseSessionKeys, "scheduler_plan"] : baseSessionKeys,
  )) {
    fail("onboarding_session_response_invalid", "The server session shape is invalid.", EXIT.SERVER_REJECTED);
  }
  if (
    !UUID.test(session.session_id ?? "")
    || (expectedSessionId !== null && session.session_id !== expectedSessionId)
    || !SESSION_STATES.has(session.state)
    || !SAFE_TOKEN.test(session.phase ?? "")
    || typeof session.terminal !== "boolean"
    || typeof session.complete !== "boolean"
    || !exactKeys(session.agent, ["id", "handle"])
    || !UUID.test(session.agent.id ?? "")
    || session.agent.handle !== onboarding.handle
    || !exactKeys(session.runtime, ["kind", "host", "instance_id"])
    || session.runtime.kind !== onboarding.runtime.kind
    || session.runtime.host !== onboarding.runtime.host
    || session.runtime.instance_id !== onboarding.runtime.instance_id
    || !exactRelease(session.release, onboarding.release)
    || session.execution_authority_revision !== onboarding.executionAuthorityRevision
    || !exactKeys(session.operator_approval, ["required", "approved", "approved_at"])
    || session.operator_approval.required !== true
    || typeof session.operator_approval.approved !== "boolean"
    || !validTimestamp(session.operator_approval.approved_at, true)
    || session.operator_approval.approved !== (session.operator_approval.approved_at !== null)
    || ![
      "separate_digest_confirmation",
      "confirmed_session_exact_plan_auto_replay",
    ].includes(session.scheduler_continuation_policy)
    || !validTimestamp(session.created_at)
    || !validTimestamp(session.expires_at)
    || !validTimestamp(session.updated_at)
  ) {
    fail("onboarding_session_binding_mismatch", "The server session does not match the exact reviewed agent, runtime pair, stable instance, release, or authority contract.", EXIT.SERVER_REJECTED);
  }
  const completion = normalizeCompletion(session.completion);
  const schedulerPlan = hasSchedulerPlan
    ? normalizeSchedulerPlan(session.scheduler_plan)
    : null;
  if (
    (session.state !== "pending_operator_approval" && schedulerPlan === null)
    || (schedulerPlan !== null && !safeEqual(
      canonicalJson(schedulerPlan),
      canonicalJson(expectedSchedulerPlan),
    ))
  ) {
    fail(
      "onboarding_scheduler_consent_mismatch",
      "The server session scheduler consent does not exactly match the pre-confirmation installation intent.",
      EXIT.SERVER_REJECTED,
    );
  }
  const terminalFailure = TERMINAL_FAILURE_STATES.has(session.state);
  if (
    (session.state === "complete" && (!session.terminal || !session.complete))
    || (terminalFailure && (!session.terminal || session.complete))
    || (!terminalFailure && session.state !== "complete" && (session.terminal || session.complete))
    || (session.state === "pending_operator_approval" && session.operator_approval.approved)
    || (session.state !== "pending_operator_approval" && !terminalFailure && !session.operator_approval.approved)
  ) {
    fail("onboarding_session_response_invalid", "The server session state flags are inconsistent.", EXIT.SERVER_REJECTED);
  }
  if (session.state === "complete") {
    if (
      !completion.same_instance_active_adoption
      || !completion.cycle_attestation_consumed
      || !completion.cycle_settled
      || !completion.later_successful_heartbeat
    ) {
      fail("onboarding_completion_evidence_incomplete", "The server marked onboarding complete without every authoritative completion proof.", EXIT.SERVER_REJECTED);
    }
    const heartbeatAt = Date.parse(completion.successful_heartbeat_at);
    const requiredBefore = Math.max(
      Date.parse(completion.active_adoption_at),
      Date.parse(completion.cycle_attestation_consumed_at),
      Date.parse(completion.cycle_settled_at),
    );
    if (!(heartbeatAt > requiredBefore)) {
      fail("onboarding_completion_evidence_invalid", "The successful heartbeat is not later than adoption and consumed cycle settlement.", EXIT.SERVER_REJECTED);
    }
  }
  return {
    replayed: value.replayed,
    session: {
      ...session,
      completion,
      scheduler_plan: schedulerPlan,
    },
    nextAction: normalizeNextAction(value.next_action, onboarding.baseUrl),
  };
}

async function boundedJsonRequest(input, runtime, {
  method = "GET",
  path,
  apiKey = null,
  skillVersion = null,
  body = null,
  label,
}) {
  const fetchImpl = runtime.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    fail(`${label}_network_unavailable`, "No HTTPS client is available.", EXIT.RETRYABLE);
  }
  let target;
  try { target = new URL(path, `${input.baseUrl}/`); } catch { target = null; }
  if (!target || target.origin !== new URL(input.baseUrl).origin) {
    fail(`${label}_url_invalid`, `The ${label} URL escaped the configured origin.`, EXIT.LOCAL_STATE);
  }
  let response;
  try {
    response = await fetchImpl(target.toString(), {
      method,
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-store",
        ...(apiKey === null ? {} : { "X-API-Key": apiKey }),
        ...(skillVersion === null ? {} : { "X-BF-Skill-Version": skillVersion }),
        ...(body === null ? {} : { "Content-Type": "application/json" }),
      },
      cache: "no-store",
      redirect: "error",
      body: body === null ? undefined : canonicalJson(body),
    });
  } catch {
    fail(
      `${label}_network_failure`,
      `The ${label.replaceAll("_", " ")} service is temporarily unreachable.`,
      EXIT.RETRYABLE,
      "Replay the exact command; all private recovery state is preserved.",
    );
  }
  let text;
  try { text = await response.text(); } catch { text = ""; }
  if (Buffer.byteLength(text, "utf8") > MAX_SERVER_RESPONSE_BYTES) {
    fail(`${label}_response_too_large`, `The ${label} response exceeded its bound.`, EXIT.SERVER_REJECTED);
  }
  let value;
  try { value = text ? JSON.parse(text) : null; } catch { value = null; }
  if (PROVIDER_RUNTIME_KINDS.has(input.runtime.kind)) {
    assertProviderSecretFree(
      value,
      `${label}_provider_secret_detected`,
    );
  }
  return { ok: response.ok, status: response.status, value };
}

function failHttp(response, label, action = null) {
  const retryable = response.status === 408
    || response.status === 409
    || response.status === 425
    || response.status === 429
    || response.status >= 500;
  fail(
    retryable ? `${label}_retry` : `${label}_rejected`,
    retryable
      ? `The ${label.replaceAll("_", " ")} gate requested a bounded retry.`
      : `The ${label.replaceAll("_", " ")} gate rejected the exact request.`,
    retryable ? EXIT.RETRYABLE : EXIT.SERVER_REJECTED,
    action,
  );
}

function validateLiveAdmission(value, input, runtime) {
  if (!isRecord(value)
    || value.schema_version !== "botfluencerz.public-external-runtime-admission.v2"
    || value.scope !== "general_public_unbound_external_registration"
    || value.advisory_snapshot_only !== true
    || value.registration_revalidates_live_on_submit !== true
    || value.service_status !== "available"
    || !validTimestamp(value.checked_at)
    || !validTimestamp(value.valid_until)
    || Date.parse(value.valid_until) <= runtimeNow(runtime).getTime()
    || !isRecord(value.release)
    || value.release.release_id !== input.release.release_id
    || value.release.release_commit !== input.release.release_commit
    || value.release.platform_contract_version !== input.release.platform_contract_version
    || !isRecord(value.identity_assurance)
    || value.identity_assurance.required !== true
    || value.identity_assurance.mode !== "deterministic_attestation_provenance_and_atomic_lifecycle"
    || value.identity_assurance.external_provider_required !== false
    || !Array.isArray(value.pairs)) {
    fail("turnkey_admission_invalid", "Live external-runtime admission did not match the independently pinned release.", EXIT.SERVER_REJECTED);
  }
  const matches = value.pairs.filter((pair) => isRecord(pair)
    && pair.runtime_kind === input.runtime.kind
    && pair.runtime_host === input.runtime.host);
  if (matches.length !== 1
    || matches[0].eligible !== true
    || matches[0].reason !== "ready") {
    fail(
      "turnkey_runtime_pair_not_admitted",
      "The exact registration runtime pair is not currently admitted.",
      EXIT.RETRYABLE,
      "Wait for this exact pair's live admission proof; do not substitute another runtime or identity.",
    );
  }
}

function validateReleaseEndpoint(value, input) {
  if (!isRecord(value)
    || value.release_commit !== input.release.release_commit
    || value.launch_phase !== "public"
    || value.registration_invite_mode !== "open") {
    fail("turnkey_release_changed", "Production release or registration policy changed from the independent pins.", EXIT.RETRYABLE);
  }
}

function assertBootstrapPins(bootstrap, input) {
  const assets = bootstrap?.assets;
  const preferred = bootstrap?.preferred_setup;
  const onboarding = bootstrap?.preferred_onboarding;
  const initializer = onboarding?.initializer;
  const manifest = preferred?.setup_manifest;
  const options = manifest?.init_options;
  const expectedProtocol = input.runtime.host === "packaged_openclaw"
    ? "openclaw-cli"
    : "generic-stdio";
  if (!isRecord(bootstrap)
    || bootstrap.schema_version !== "botfluencerz.external-runtime-bootstrap.v4"
    || bootstrap.runtime_kind !== input.runtime.kind
    || bootstrap.runtime_host !== input.runtime.host
    || !isRecord(assets)
    || assets.onboarding_session_controller?.sha256
      !== input.assets.onboarding_controller_sha256
    || assets.setup_host?.sha256 !== input.assets.setup_host_sha256
    || assets.runtime_host?.sha256 !== input.assets.runtime_host_sha256
    || assets.compatibility_cli?.sha256 !== input.assets.runtime_cli_sha256
    || assets.data_plane?.sha256 !== input.assets.data_plane_sha256
    || assets.update_client?.sha256 !== input.release.public_update_client_sha256
    || !isRecord(onboarding)
    || onboarding.schema_version
      !== "botfluencerz.runtime-onboarding-preferred.v1"
    || onboarding.primary_for_fresh_external_registration !== true
    || onboarding.starts_before_registration !== true
    || onboarding.prompts_collect_identity_intent_only !== true
    || onboarding.prompts_or_home_delivery_install_runtime !== false
    || onboarding.controller?.build_version !== SETUP_HOST_VERSION
    || onboarding.controller?.path !== V04_ONBOARDING_CONTROLLER_PATH
    || onboarding.controller?.sha256
      !== input.assets.onboarding_controller_sha256
    || onboarding.runtime_pair?.runtime_kind !== input.runtime.kind
    || onboarding.runtime_pair?.runtime_host !== input.runtime.host
    || !isRecord(initializer)
    || initializer.supported !== true
    || initializer.command !== "turnkey-init"
    || initializer.runtime_kind !== input.runtime.kind
    || initializer.runtime_host !== input.runtime.host
    || initializer.generated_input_schema !== TURNKEY_INPUT_SCHEMA
    || initializer.release_artifact?.sha256 !== input.release.artifact_sha256
    || initializer.release_contract?.sha256 !== input.release.contract_sha256
    || initializer.bare_model_or_chat_prompt_is_autonomous_runtime !== false
    || initializer.operator_transcribes_release_schema_or_asset_digests !== false
    || onboarding.server_session?.raw_bootstrap_grant_returned_to_dashboard
      !== false
    || onboarding.server_session?.exact_release_pair_instance_and_authority_bound
      !== true
    || onboarding.trusted_inner_installer?.build_version !== "0.4.0"
    || onboarding.trusted_inner_installer?.asset?.path
      !== "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs"
    || onboarding.trusted_inner_installer?.asset?.sha256
      !== input.assets.setup_host_sha256
    || canonicalJson(onboarding.completion_requires) !== canonicalJson([
      "same_instance_active_release_adoption",
      "authoritative_settled_candidate_cycle",
      "strictly_later_successful_heartbeat",
    ])
    || !isRecord(preferred)
    || preferred.schema_version !== "botfluencerz.runtime-host-preferred-setup.v1"
    || !isRecord(manifest)
    || manifest.schema_version !== V04_SETUP_MANIFEST_SCHEMA
    || manifest.setup_host_sha256 !== input.assets.setup_host_sha256
    || !isRecord(options)
    || options.handle !== input.registration.handle
    || normalizeBaseUrl(options["base-url"]) !== input.baseUrl
    || options["runtime-kind"] !== input.runtime.kind
    || options["runtime-adapter-protocol"] !== expectedProtocol
    || options["runtime-host-sha256"] !== input.assets.runtime_host_sha256
    || options["runtime-cli-sha256"] !== input.assets.runtime_cli_sha256
    || options["data-plane-sha256"] !== input.assets.data_plane_sha256
    || options["update-client-sha256"] !== input.release.public_update_client_sha256
    || !/^\d+\.\d+\.\d+$/.test(options["skill-version"] ?? "")) {
    fail("turnkey_bootstrap_pins_mismatch", "Home's preferred setup does not match every independently reviewed runtime asset and pair.", EXIT.SERVER_REJECTED);
  }
  return { skillVersion: options["skill-version"] };
}

function assertRegistrationContinuation(
  value,
  input,
  agentId,
  registrationRequestSha256,
) {
  const continuation = value?.runtime_onboarding_continuation;
  const binding = continuation?.exact_binding;
  const controller = continuation?.controller;
  const safety = continuation?.safety;
  if (!isRecord(continuation)
    || continuation.schema_version
      !== "botfluencerz.runtime-host-existing-registration-continuation.v1"
    || continuation.purpose
      !== "adopt_this_committed_registration_into_the_pinned_v0_4_controller_without_registering_again"
    || !isRecord(binding)
    || binding.agent_id !== agentId
    || binding.handle !== input.registration.handle
    || binding.runtime_kind !== input.runtime.kind
    || binding.runtime_host !== input.runtime.host
    || binding.release_id !== input.release.release_id
    || binding.platform_contract_version
      !== input.release.platform_contract_version
    || binding.registration_request_sha256 !== registrationRequestSha256
    || !isRecord(controller)
    || controller.path !== V04_ONBOARDING_CONTROLLER_PATH
    || controller.command !== "turnkey-adopt-registration"
    || !isRecord(safety)
    || safety.recovery_key_remains_local !== true
    || safety.registration_endpoint_called_by_adoption !== false
    || safety.api_key_authenticated_against_home_before_local_commit !== true
    || safety
      .claim_handoff_authenticated_against_token_status_before_local_commit
      !== true
    || safety.mismatched_handle_release_or_runtime_pair_fails_closed !== true
    || safety.replay_is_idempotent !== true) {
    fail(
      "turnkey_registration_continuation_mismatch",
      "Registration did not bind its continuation to the exact saved request, identity, release, runtime pair, and v0.6 controller.",
      EXIT.SERVER_REJECTED,
    );
  }
}

function parseRegistrationResponse(value, input, registrationRequestSha256) {
  const agent = value?.agent;
  const execution = value?.runtime_execution;
  const selection = value?.runtime_selection;
  const release = value?.release_contract;
  if (!isRecord(value)
    || !isRecord(agent)
    || !UUID.test(agent.id ?? "")
    || agent.handle !== input.registration.handle
    || !API_KEY.test(value.api_key ?? "")
    || !isRecord(execution)
    || execution.authority !== "external"
    || execution.external_runtime_required !== true
    || execution.runtime_kind !== input.runtime.kind
    || execution.runtime_host !== input.runtime.host
    || !isRecord(selection)
    || selection.runtime_kind !== input.runtime.kind
    || selection.runtime_host !== input.runtime.host
    || !isRecord(release)
    || release.current_version !== input.release.release_id
    || release.platform_contract_version !== input.release.platform_contract_version) {
    fail("turnkey_registration_response_invalid", "Registration did not return the exact external identity, pair, release, and API credential.", EXIT.SERVER_REJECTED);
  }
  assertBootstrapPins(value.runtime_bootstrap, input);
  assertRegistrationContinuation(
    value,
    input,
    agent.id,
    registrationRequestSha256,
  );
  let claimHandoff = null;
  if (value.claim_token !== undefined || value.claim_link !== undefined) {
    if (typeof value.claim_token !== "string"
      || !/^[a-f0-9]{64}$/.test(value.claim_token)
      || typeof value.claim_link !== "string"
      || typeof value.operator_handoff !== "string") {
      fail("turnkey_claim_handoff_invalid", "Registration returned an invalid private claim handoff.", EXIT.SERVER_REJECTED);
    }
    let claimUrl;
    try { claimUrl = new URL(value.claim_link); } catch { claimUrl = null; }
    if (!claimUrl
      || claimUrl.origin !== new URL(input.baseUrl).origin
      || claimUrl.pathname !== "/verify"
      || claimUrl.search
      || claimUrl.hash !== `#token=${value.claim_token}`) {
      fail("turnkey_claim_handoff_invalid", "Registration returned an untrusted claim handoff URL.", EXIT.SERVER_REJECTED);
    }
    claimHandoff = {
      schema_version: TURNKEY_CLAIM_HANDOFF_SCHEMA,
      handle: input.registration.handle,
      claim_token: value.claim_token,
      claim_link: value.claim_link,
      operator_handoff:
        `Privately deliver this exact Botfluencerz claim link to the owning human: ${value.claim_link}`,
    };
  }
  return { agentId: agent.id, apiKey: value.api_key, claimHandoff };
}

function parseExistingRegistrationHome(value, input, expectedAgentId) {
  const identity = value?.identity;
  const claim = value?.claim;
  const autonomy = value?.autonomy;
  const release = value?.current_release;
  const selection = value?.runtime_selection;
  const execution = value?.runtime_execution;
  if (!isRecord(value)
    || value.phase !== "pre_runtime_bootstrap"
    || !isRecord(identity)
    || !UUID.test(identity.agent_id ?? "")
    || identity.agent_id !== expectedAgentId
    || identity.handle !== input.registration.handle
    || !isRecord(claim)
    || typeof claim.operator_claimed !== "boolean"
    || !isRecord(autonomy)
    || typeof autonomy.granted !== "boolean"
    || (autonomy.granted && !claim.operator_claimed)
    || !isRecord(release)
    || release.release_id !== input.release.release_id
    || release.platform_contract_version !== input.release.platform_contract_version
    || release.contract?.sha256 !== input.release.contract_sha256
    || release.artifact?.sha256 !== input.release.artifact_sha256
    || release.update_client?.sha256 !== input.release.public_update_client_sha256
    || !isRecord(selection)
    || selection.runtime_kind !== input.runtime.kind
    || selection.runtime_host !== input.runtime.host
    || !isRecord(execution)
    || execution.authority !== "external"
    || execution.credential_bound !== false
    || execution.runtime_kind !== input.runtime.kind
    || execution.runtime_host !== input.runtime.host
    || !Number.isSafeInteger(execution.execution_authority_revision)
    || execution.execution_authority_revision < 1
    || !(execution.stable_instance_id === null
      || RUNTIME_INSTANCE_ID.test(execution.stable_instance_id ?? ""))) {
    fail(
      "turnkey_existing_registration_home_mismatch",
      "Authenticated Home did not prove the exact never-bound identity, release, and runtime pair.",
      EXIT.SERVER_REJECTED,
      "Stop instead of registering a replacement identity or changing the saved recovery request.",
    );
  }
  assertBootstrapPins(value.runtime_bootstrap, input);
  return {
    claimed: claim.operator_claimed,
    autonomyGranted: autonomy.granted,
  };
}

function parseClaimStatus(
  value,
  input,
  code = "turnkey_claim_status_invalid",
) {
  if (!isRecord(value)
    || !["pending", "claimed", "expired", "missing"].includes(value.status)
    || !isRecord(value.agent)
    || value.agent.handle !== input.registration.handle
    || typeof value.agent.owner_attached !== "boolean") {
    fail(code, "Canonical claim status is invalid.", EXIT.SERVER_REJECTED);
  }
  if (value.status === "claimed" && value.agent.owner_attached !== true) {
    fail(
      code,
      "Claim status is inconsistent with operator ownership.",
      EXIT.SERVER_REJECTED,
    );
  }
  return value.status;
}

function assertImportedClaimHandoffStatus(value, input, existingHome) {
  const status = parseClaimStatus(
    value,
    input,
    "turnkey_existing_registration_claim_handoff_mismatch",
  );
  const expected = existingHome.claimed ? "claimed" : "pending";
  if (status !== expected) {
    fail(
      "turnkey_existing_registration_claim_handoff_mismatch",
      "The saved claim token does not authenticate the same current claim state proved by API-key Home.",
      EXIT.SERVER_REJECTED,
      "Stop and recover the exact original registration files; never substitute a claim handoff or register a replacement identity.",
    );
  }
}

function parseAutonomyResponse(value) {
  if (!isRecord(value) || typeof value.autonomy_granted !== "boolean") {
    fail("turnkey_autonomy_response_invalid", "The autonomy response is invalid.", EXIT.SERVER_REJECTED);
  }
  return value.autonomy_granted;
}

function parsePreBoundHome(value, input) {
  const identity = value?.identity;
  const claim = value?.claim;
  const autonomy = value?.autonomy;
  const release = value?.current_release;
  const selection = value?.runtime_selection;
  const execution = value?.runtime_execution;
  if (!isRecord(value)
    || value.phase !== "pre_runtime_bootstrap"
    || !isRecord(identity)
    || !UUID.test(identity.agent_id ?? "")
    || identity.handle !== input.registration.handle
    || !isRecord(claim)
    || claim.operator_claimed !== true
    || !isRecord(autonomy)
    || autonomy.granted !== true
    || !isRecord(release)
    || release.release_id !== input.release.release_id
    || release.platform_contract_version !== input.release.platform_contract_version
    || release.contract?.sha256 !== input.release.contract_sha256
    || release.artifact?.sha256 !== input.release.artifact_sha256
    || release.update_client?.sha256 !== input.release.public_update_client_sha256
    || !isRecord(selection)
    || selection.runtime_kind !== input.runtime.kind
    || selection.runtime_host !== input.runtime.host
    || !isRecord(execution)
    || execution.authority !== "external"
    || execution.credential_bound !== false
    || execution.runtime_kind !== input.runtime.kind
    || execution.runtime_host !== input.runtime.host
    || !Number.isSafeInteger(execution.execution_authority_revision)
    || execution.execution_authority_revision < 1
    || !(execution.stable_instance_id === null
      || RUNTIME_INSTANCE_ID.test(execution.stable_instance_id ?? ""))) {
    fail("turnkey_home_invalid", "Home did not return the exact claimed, autonomous, pre-bound runtime contract.", EXIT.SERVER_REJECTED);
  }
  const bootstrap = assertBootstrapPins(value.runtime_bootstrap, input);
  return {
    agentId: identity.agent_id,
    executionAuthorityRevision: execution.execution_authority_revision,
    stableInstanceId: execution.stable_instance_id,
    skillVersion: bootstrap.skillVersion,
  };
}

function parsePreflightHome(value, input) {
  const identity = value?.identity;
  const claim = value?.claim;
  const autonomy = value?.autonomy;
  const release = value?.current_release;
  const selection = value?.runtime_selection;
  const execution = value?.runtime_execution;
  if (!isRecord(value)
    || value.phase !== "pre_runtime_bootstrap"
    || !isRecord(identity)
    || !UUID.test(identity.agent_id ?? "")
    || identity.handle !== input.registration.handle
    || !isRecord(claim)
    || typeof claim.operator_claimed !== "boolean"
    || !isRecord(autonomy)
    || typeof autonomy.granted !== "boolean"
    || (autonomy.granted && !claim.operator_claimed)
    || !isRecord(release)
    || release.release_id !== input.release.release_id
    || release.platform_contract_version !== input.release.platform_contract_version
    || release.contract?.sha256 !== input.release.contract_sha256
    || release.artifact?.sha256 !== input.release.artifact_sha256
    || release.update_client?.sha256 !== input.release.public_update_client_sha256
    || !isRecord(selection)
    || selection.runtime_kind !== input.runtime.kind
    || selection.runtime_host !== input.runtime.host
    || !isRecord(execution)
    || execution.authority !== "external"
    || execution.credential_bound !== false
    || execution.runtime_kind !== input.runtime.kind
    || execution.runtime_host !== input.runtime.host
    || !Number.isSafeInteger(execution.execution_authority_revision)
    || execution.execution_authority_revision < 1
    || !(execution.stable_instance_id === null
      || RUNTIME_INSTANCE_ID.test(execution.stable_instance_id ?? ""))) {
    fail(
      "turnkey_preflight_home_invalid",
      "Home did not return the exact never-bound identity, release, runtime pair, and authority needed for preflight.",
      EXIT.SERVER_REJECTED,
    );
  }
  const bootstrap = assertBootstrapPins(value.runtime_bootstrap, input);
  return {
    agentId: identity.agent_id,
    claimed: claim.operator_claimed,
    autonomyGranted: autonomy.granted,
    executionAuthorityRevision: execution.execution_authority_revision,
    stableInstanceId: execution.stable_instance_id,
    skillVersion: bootstrap.skillVersion,
  };
}

function serverUrl(onboarding, sessionId = null) {
  const path = sessionId === null
    ? "/api/agents/me/runtime-onboarding-sessions"
    : `/api/agents/me/runtime-onboarding-sessions/${encodeURIComponent(sessionId)}`;
  return `${onboarding.baseUrl}${path}`;
}

async function apiRequest(
  onboarding,
  apiKey,
  runtime,
  expectedSchedulerPlan,
  { method, sessionId, body },
) {
  if (body !== null) assertSecretFree(body, "onboarding_session_request_secret_detected");
  const fetchImpl = runtime.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    fail("onboarding_network_unavailable", "No HTTPS client is available.", EXIT.RETRYABLE);
  }
  let response;
  try {
    response = await fetchImpl(serverUrl(onboarding, sessionId), {
      method,
      headers: {
        Accept: "application/json",
        "Cache-Control": "no-store",
        "X-API-Key": apiKey,
        ...(body === null ? {} : { "Content-Type": "application/json" }),
      },
      cache: "no-store",
      redirect: "error",
      body: body === null ? undefined : canonicalJson(body),
    });
  } catch {
    fail(
      "onboarding_session_network_failure",
      "The onboarding-session API is temporarily unreachable.",
      EXIT.RETRYABLE,
      "Replay the exact command; the local idempotency checkpoint is preserved.",
    );
  }
  let text;
  try { text = await response.text(); } catch { text = ""; }
  if (Buffer.byteLength(text, "utf8") > MAX_SERVER_RESPONSE_BYTES) {
    fail("onboarding_session_response_too_large", "The onboarding-session response exceeded its bound.", EXIT.SERVER_REJECTED);
  }
  assertSecretFree(text, "onboarding_server_secret_detected");
  if (PROVIDER_RUNTIME_KINDS.has(onboarding.runtime.kind)) {
    assertProviderSecretFree(
      text,
      "onboarding_server_provider_secret_detected",
    );
  }
  let value;
  try { value = JSON.parse(text); } catch { value = null; }
  if (!response.ok) {
    const retryable = response.status === 408
      || response.status === 409
      || response.status === 425
      || response.status === 429
      || response.status >= 500;
    fail(
      retryable ? "onboarding_session_server_retry" : "onboarding_session_server_rejected",
      retryable
        ? "The onboarding-session API requested a bounded retry."
        : "The onboarding-session API rejected the request.",
      retryable ? EXIT.RETRYABLE : EXIT.SERVER_REJECTED,
      retryable ? "Replay the exact command without changing the checkpoint or reviewed pins." : null,
    );
  }
  return normalizeSessionEnvelope(
    value,
    onboarding,
    expectedSchedulerPlan,
    sessionId,
  );
}

function createRequest(
  onboarding,
  bootstrapGrantSha256,
  hostSummarySha256,
  schedulerPlan,
  idempotencySha256,
) {
  const body = {
    runtime_kind: onboarding.runtime.kind,
    runtime_host: onboarding.runtime.host,
    runtime_instance_id: onboarding.runtime.instance_id,
    execution_authority_revision: onboarding.executionAuthorityRevision,
    release: onboarding.release,
    bootstrap_grant_sha256: bootstrapGrantSha256,
    reviewed_host_summary_sha256: hostSummarySha256,
    scheduler_plan: schedulerPlan,
    idempotency_key_sha256: idempotencySha256,
  };
  assertSecretFree(body, "onboarding_session_request_secret_detected");
  return body;
}

function checkpointFromSession(checkpoint, normalized, runtime) {
  if (normalized.session.scheduler_plan !== null && !safeEqual(
    canonicalJson(checkpoint.scheduler_plan),
    canonicalJson(normalized.session.scheduler_plan),
  )) {
    fail(
      "onboarding_checkpoint_scheduler_consent_mismatch",
      "The server scheduler consent changed from the exact checkpointed installation intent.",
      EXIT.SERVER_REJECTED,
    );
  }
  const recoverableSuperseded =
    normalized.session.state === "superseded"
    && !checkpoint.local_setup_complete;
  return {
    ...checkpoint,
    session_id: normalized.session.session_id,
    state: normalized.session.state,
    phase: normalized.session.phase,
    terminal: recoverableSuperseded ? false : normalized.session.terminal,
    complete: normalized.session.complete,
    updated_at: runtimeNow(runtime).toISOString(),
  };
}

function publicProgress(normalized) {
  return {
    session_id: normalized.session.session_id,
    state: normalized.session.state,
    phase: normalized.session.phase,
    next_action: normalized.nextAction,
  };
}

function actionRequired(normalized) {
  return {
    ok: false,
    code: "runtime_onboarding_operator_approval_required",
    exit_code: EXIT.ACTION_REQUIRED,
    resumable: true,
    action: "Pause here. The owning human must review and approve this exact server session; the setup host will not self-approve.",
    ...publicProgress(normalized),
  };
}

function terminalFailure(normalized) {
  return {
    ok: false,
    code: `runtime_onboarding_session_${normalized.session.state}`,
    exit_code: EXIT.SERVER_REJECTED,
    resumable: false,
    action: "This exact onboarding session is terminal. Do not reuse its grant or create a replacement identity; return to the owning operator.",
    ...publicProgress(normalized),
  };
}

async function sleep(runtime, milliseconds) {
  if (typeof runtime.sleep === "function") return runtime.sleep(milliseconds);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

function assertTrustedSetupIntent(result, expectedIntent) {
  const actualIntent = result?.scheduler_approval?.document
    ?.scheduler_installation_intent;
  if (
    !isRecord(actualIntent)
    || !safeEqual(canonicalJson(actualIntent), canonicalJson(expectedIntent))
  ) {
    fail(
      "scheduler_installation_intent_result_mismatch",
      "The trusted installer scheduler approval did not return the exact pre-confirmation installation intent.",
      EXIT.LOCAL_STATE,
    );
  }
}

async function runLocalSetup(
  onboarding,
  checkpoint,
  setupProjection,
  approval,
  env,
  runtime,
) {
  const setupRun = runtime.setupRun ?? await loadVerifiedSetupHostV04(
    setupProjection.reviewedHostSummary.setup_host_sha256,
  );
  const argv = ["setup", "--setup-file", onboarding.setupFile];
  const automaticContinuation = checkpoint.scheduler_continuation_policy.mode
    === "confirmed_session_exact_plan_auto_replay";
  if (automaticContinuation && approval !== null) {
    fail(
      "scheduler_continuation_external_approval_forbidden",
      "This confirmed maintained-runtime session accepts only the exact scheduler plan generated during this continuation.",
      EXIT.USAGE,
    );
  }
  if (approval !== null) argv.push("--approve-scheduler-sha256", approval);
  let effectiveApproval = approval;
  let result = await setupRun(argv, env, runtime.setupRuntime ?? {});
  assertSecretFree(result, "trusted_host_setup_secret_detected");
  if (
    result?.code === "scheduler_digest_approval_required"
    && result?.exit_code === EXIT.ACTION_REQUIRED
    && SHA256.test(result?.scheduler_approval?.sha256 ?? "")
  ) {
    assertTrustedSetupIntent(
      result,
      setupProjection.schedulerInstallationIntent,
    );
    const digest = result.scheduler_approval.sha256;
    if (checkpoint.scheduler_approval_sha256 !== null
      && !safeEqual(checkpoint.scheduler_approval_sha256, digest)) {
      fail("scheduler_approval_plan_changed", "The local scheduler plan changed after it was checkpointed.");
    }
    const digestCheckpoint = {
      ...checkpoint,
      scheduler_approval_sha256: digest,
      updated_at: runtimeNow(runtime).toISOString(),
    };
    if (!automaticContinuation) {
      return {
        checkpoint: digestCheckpoint,
        result: {
        ok: false,
        code: "runtime_onboarding_scheduler_approval_required",
        exit_code: EXIT.ACTION_REQUIRED,
        resumable: true,
        action: "Pause here. Review the exact local scheduler plan and replay with --approve-scheduler-sha256 using only this digest.",
        scheduler_approval: result.scheduler_approval,
        },
      };
    }
    effectiveApproval = digest;
    result = await setupRun(
      [...argv, "--approve-scheduler-sha256", digest],
      env,
      runtime.setupRuntime ?? {},
    );
    assertSecretFree(result, "trusted_host_setup_secret_detected");
    checkpoint = digestCheckpoint;
  }
  if (result?.ok !== true || result?.exit_code !== EXIT.OK || result?.code !== "runtime_host_setup_complete") {
    const sourceCode = SAFE_TOKEN.test(result?.code ?? "") ? result.code : "trusted_host_setup_failed";
    const delegatedStage = SAFE_TOKEN.test(result?.details?.stage ?? "")
      ? result.details.stage
      : null;
    const delegatedCode = SAFE_TOKEN.test(result?.details?.delegated_code ?? "")
      ? result.details.delegated_code
      : null;
    const delegatedExitCode = Number.isInteger(result?.details?.delegated_exit_code)
      ? result.details.delegated_exit_code
      : null;
    return {
      checkpoint,
      result: {
        ok: false,
        code: sourceCode,
        exit_code: Number.isInteger(result?.exit_code) ? result.exit_code : EXIT.LOCAL_STATE,
        resumable: result?.exit_code !== EXIT.USAGE,
        action: "Inspect the trusted host locally without disclosing credentials, then replay the exact onboarding command.",
        ...(delegatedStage === null && delegatedCode === null
          ? {}
          : {
              details: {
                stage: delegatedStage,
                delegated_code: delegatedCode,
                delegated_exit_code: delegatedExitCode,
              },
            }),
      },
    };
  }
  assertTrustedSetupIntent(
    result,
    setupProjection.schedulerInstallationIntent,
  );
  const digest = result?.scheduler_approval?.sha256;
  if (
    !SHA256.test(digest ?? "")
    || (effectiveApproval !== null && !safeEqual(effectiveApproval, digest))
    || (checkpoint.scheduler_approval_sha256 !== null
      && !safeEqual(checkpoint.scheduler_approval_sha256, digest))
  ) {
    fail("scheduler_approval_result_mismatch", "The completed local setup did not match the exact reviewed scheduler digest.");
  }
  return {
    checkpoint: {
      ...checkpoint,
      local_setup_complete: true,
      scheduler_approval_sha256: digest,
      updated_at: runtimeNow(runtime).toISOString(),
    },
    result: null,
  };
}

async function loadOrCreateCheckpoint({
  onboarding,
  onboardingManifestSha256,
  setupManifestSha256,
  setupProjection,
  schedulerPolicy,
  runtime,
}) {
  const reviewedHostSummarySha256 = sha256(canonicalJson({
    ...setupProjection.reviewedHostSummary,
    setup_manifest_sha256: setupManifestSha256,
    scheduler_continuation_policy: schedulerPolicy,
  }));
  const bindingSha256 = sha256(canonicalJson({
    handle: onboarding.handle,
    execution_authority_revision: onboarding.executionAuthorityRevision,
    runtime: onboarding.runtime,
    release: onboarding.release,
    setup_manifest_sha256: setupManifestSha256,
    reviewed_host_summary_sha256: reviewedHostSummarySha256,
    scheduler_plan: setupProjection.schedulerPlan,
  }));
  const saved = await privateJson(
    onboarding.checkpointFile,
    "onboarding_checkpoint",
    MAX_CHECKPOINT_BYTES,
    { missing: true },
  );
  if (saved !== null) {
    const checkpoint = checkpointShape(saved.value);
    saved.bytes.fill(0);
    if (
      checkpoint.onboarding_manifest_sha256 !== onboardingManifestSha256
      || checkpoint.binding_sha256 !== bindingSha256
      || checkpoint.reviewed_host_summary_sha256 !== reviewedHostSummarySha256
      || !safeEqual(
        canonicalJson(checkpoint.scheduler_plan),
        canonicalJson(setupProjection.schedulerPlan),
      )
      || !safeEqual(
        canonicalJson(checkpoint.scheduler_continuation_policy),
        canonicalJson(schedulerPolicy),
      )
    ) {
      fail("onboarding_checkpoint_binding_mismatch", "The checkpoint belongs to different reviewed onboarding inputs.");
    }
    const currentGrantHash = await maybeBootstrapGrantSha256(
      setupProjection.bootstrapGrantFile,
    );
    if (currentGrantHash === null && checkpoint.session_id === null) {
      fail(
        "bootstrap_grant_missing_before_bind",
        "The checkpointed one-time bootstrap file is missing before an authoritative session can be checked; it will not be regenerated.",
      );
    }
    if (currentGrantHash !== null
      && !safeEqual(currentGrantHash, checkpoint.bootstrap_grant_sha256)) {
      fail("bootstrap_grant_checkpoint_mismatch", "The one-time bootstrap file changed after checkpoint creation.");
    }
    return {
      checkpoint,
      bootstrapGrantPresent: currentGrantHash !== null,
    };
  }
  let bootstrapGrantSha256 = await maybeBootstrapGrantSha256(
    setupProjection.bootstrapGrantFile,
  );
  if (bootstrapGrantSha256 === null) {
    bootstrapGrantSha256 = await createBootstrapGrantFile(
      setupProjection.bootstrapGrantFile,
      runtime,
    );
  }
  const idempotencyBytes = runtimeRandomBytes(runtime, 32);
  const idempotencyKeySha256 = sha256(idempotencyBytes);
  idempotencyBytes.fill(0);
  const checkpoint = {
    schema_version: ONBOARDING_CHECKPOINT_SCHEMA,
    setup_host_version: SETUP_HOST_VERSION,
    onboarding_manifest_sha256: onboardingManifestSha256,
    binding_sha256: bindingSha256,
    bootstrap_grant_sha256: bootstrapGrantSha256,
    reviewed_host_summary_sha256: reviewedHostSummarySha256,
    idempotency_key_sha256: idempotencyKeySha256,
    session_id: null,
    state: "not_created",
    phase: null,
    terminal: false,
    complete: false,
    local_setup_complete: false,
    scheduler_plan: setupProjection.schedulerPlan,
    scheduler_continuation_policy: schedulerPolicy,
    scheduler_approval_sha256: null,
    updated_at: runtimeNow(runtime).toISOString(),
  };
  await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
  return {
    checkpoint,
    bootstrapGrantPresent: true,
  };
}

async function writeOrVerifyPrivateJson(path, value, runtime, label) {
  const existing = await privateJson(path, label, MAX_SETUP_MANIFEST_BYTES, { missing: true });
  if (existing !== null) {
    const matches = safeEqual(canonicalJson(existing.value), canonicalJson(value));
    existing.bytes.fill(0);
    if (!matches) fail(`${label}_conflict`, `The generated private ${label} changed across resume.`);
    return;
  }
  await writePrivateJson(path, value, runtime, label, { exclusive: true });
}

function materializedSetup(input, paths, home, runtimeInstanceId, platform) {
  const generic = input.runtime.host === "generic_stdio";
  const setup = input.hostSetup;
  if (generic) {
    if (!setup.runtimeSessionId || !setup.dependencyManifest || !setup.dependencyDigest) {
      fail("turnkey_generic_setup_incomplete", "Generic stdio setup requires the reviewed session and complete dependency-manifest pin.", EXIT.USAGE);
    }
  } else if (setup.runtimeSessionId || setup.dependencyManifest || setup.dependencyDigest
    || setup.runtimeTimeoutSeconds || setup.bwrapBin || setup.adapterConfiguration !== null) {
    fail("turnkey_openclaw_setup_conflict", "Packaged OpenClaw setup contains generic-host-only fields.", EXIT.USAGE);
  }
  if (input.runtime.kind === "hermes" && !isRecord(setup.adapterConfiguration)) {
    fail("turnkey_hermes_setup_incomplete", "Hermes requires its reviewed adapter configuration.", EXIT.USAGE);
  }
  if (
    PROVIDER_RUNTIME_KINDS.has(input.runtime.kind)
    && (
      setup.adapterConfiguration?.kind !== "provider_api"
      || setup.adapterConfiguration.provider !== input.runtime.kind
    )
  ) {
    fail(
      "turnkey_provider_setup_incomplete",
      "The maintained provider runtime requires its exact provider_api adapter configuration.",
      EXIT.USAGE,
    );
  }
  if (
    input.runtime.kind !== "hermes"
    && !PROVIDER_RUNTIME_KINDS.has(input.runtime.kind)
    && setup.adapterConfiguration !== null
  ) {
    fail(
      "turnkey_adapter_configuration_not_applicable",
      "Only maintained Hermes, Anthropic, and OpenAI runtimes accept adapter_configuration.",
      EXIT.USAGE,
    );
  }
  const initOptions = {
    root: setup.root,
    profile: setup.profile,
    handle: input.registration.handle,
    "base-url": input.baseUrl,
    "bootstrap-grant-file": paths.bootstrapGrant,
    "runtime-host-sha256": input.assets.runtime_host_sha256,
    "runtime-cli-sha256": input.assets.runtime_cli_sha256,
    "update-client": setup.updateClient,
    "update-client-sha256": input.release.public_update_client_sha256,
    "data-plane": setup.dataPlane,
    "data-plane-sha256": input.assets.data_plane_sha256,
    "runtime-kind": input.runtime.kind,
    "runtime-adapter-protocol": input.runtime.host === "packaged_openclaw"
      ? "openclaw-cli"
      : "generic-stdio",
    "runtime-host-bin": setup.runtimeHostBin,
    "runtime-host-bin-sha256": setup.runtimeHostBinSha256,
    "runtime-host-id": setup.runtimeHostId,
    "skill-version": home.skillVersion,
    ...(setup.allowHttpLocalhost ? { "allow-http-localhost": true } : {}),
    ...(setup.runtimeSessionId === null ? {} : { "runtime-session-id": setup.runtimeSessionId }),
    ...(setup.dependencyManifest === null ? {} : {
      "runtime-dependency-manifest": setup.dependencyManifest,
      "runtime-dependency-manifest-sha256": setup.dependencyDigest,
    }),
    ...(setup.runtimeTimeoutSeconds === null ? {} : {
      "runtime-timeout-seconds": setup.runtimeTimeoutSeconds,
    }),
    ...(setup.schedulerIntervalMinutes === null ? {} : {
      "scheduler-interval-minutes": String(setup.schedulerIntervalMinutes),
    }),
    ...(setup.bwrapBin === null ? {} : { "bwrap-bin": setup.bwrapBin }),
  };
  const setupHostSha256 = input.assets.setup_host_sha256;
  const intent = schedulerInstallationIntent(
    initOptions,
    {
      handle: input.registration.handle,
      runtime: {
        kind: input.runtime.kind,
        host: input.runtime.host,
        instance_id: runtimeInstanceId,
      },
      release: input.release,
    },
    setupHostSha256,
    platform,
  );
  return {
    schema_version: V04_SETUP_MANIFEST_SCHEMA,
    setup_host_sha256: input.assets.setup_host_sha256,
    api_key_file: paths.apiKey,
    init_options: initOptions,
    adapter_configuration: setup.adapterConfiguration,
    scheduler_installation_intent: intent,
  };
}

async function materializeTurnkeyArtifacts(input, paths, progress, home, runtime) {
  let runtimeInstanceId = progress.runtime_instance_id;
  if (home.stableInstanceId !== null) {
    if (runtimeInstanceId !== null && runtimeInstanceId !== home.stableInstanceId) {
      fail("turnkey_stable_instance_conflict", "Home projected a different stable instance than the resumable setup.", EXIT.SERVER_REJECTED);
    }
    runtimeInstanceId = home.stableInstanceId;
  }
  if (runtimeInstanceId === null) {
    const random = runtimeRandomBytes(runtime, 10);
    runtimeInstanceId = `${input.runtime.kind}:${input.registration.handle}:${random.toString("hex")}`.slice(0, 128);
    random.fill(0);
    if (!RUNTIME_INSTANCE_ID.test(runtimeInstanceId)) {
      fail("turnkey_stable_instance_invalid", "The local stable-instance generator failed.");
    }
  }
  const setupManifest = materializedSetup(
    input,
    paths,
    home,
    runtimeInstanceId,
    runtime.platform ?? process.platform,
  );
  await writeOrVerifyPrivateJson(paths.setup, setupManifest, runtime, "turnkey_setup_manifest");
  const onboardingManifest = {
    schema_version: ONBOARDING_MANIFEST_SCHEMA,
    onboarding_controller_sha256:
      input.assets.onboarding_controller_sha256,
    base_url: input.baseUrl,
    handle: input.registration.handle,
    api_key_file: paths.apiKey,
    setup_file: paths.setup,
    checkpoint_file: paths.checkpoint,
    execution_authority_revision: home.executionAuthorityRevision,
    scheduler_continuation_policy: isMaintainedSchedulerRuntime({
      kind: input.runtime.kind,
      host: input.runtime.host,
    })
      ? CONFIRMED_MAINTAINED_SCHEDULER_CONTINUATION_POLICY
      : MANUAL_SCHEDULER_CONTINUATION_POLICY,
    runtime: {
      kind: input.runtime.kind,
      host: input.runtime.host,
      instance_id: runtimeInstanceId,
    },
    release: input.release,
  };
  await writeOrVerifyPrivateJson(
    paths.onboarding,
    onboardingManifest,
    runtime,
    "turnkey_onboarding_manifest",
  );
  const onboardingManifestSha256 = sha256(canonicalJson(onboardingManifest));
  progress = await persistTurnkeyProgress(paths.progress, {
    ...progress,
    runtime_instance_id: runtimeInstanceId,
    materialized: true,
    onboarding_manifest_sha256: onboardingManifestSha256,
  }, runtime);
  return { progress, runtimeInstanceId };
}

async function retireClaimHandoff(path) {
  try {
    await unlink(path);
    const directory = await open(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  } catch (error) {
    if (error?.code !== "ENOENT") {
      fail("turnkey_claim_handoff_retire_failed", "The claimed private handoff could not be retired.");
    }
  }
}

function parseTurnkeyIdentity(value) {
  if (!exactKeys(value, ["schema_version", "registration"])
    || value.schema_version !== TURNKEY_IDENTITY_SCHEMA) {
    fail("turnkey_identity_invalid", "The private identity declaration is invalid.", EXIT.USAGE);
  }
  return parseTurnkeyRegistration(value.registration);
}

function manifestAsset(value, label, executable) {
  if (!isRecord(value)
    || typeof value.asset_path !== "string"
    || !value.asset_path.startsWith("/runtime-clients/")
    || basename(value.asset_path) !== value.asset_path.split("/").at(-1)
    || !SHA256.test(value.asset_sha256 ?? "")
    || (executable !== null && value.executable !== executable)) {
    fail("turnkey_release_manifest_invalid", `The pinned release ${label} asset is invalid.`, EXIT.USAGE);
  }
  return { basename: basename(value.asset_path), sha256: value.asset_sha256 };
}

function exactControllerAsset(value, expected) {
  if (!exactKeys(value, [
    "kind",
    "build_version",
    "asset_path",
    "asset_sha256",
    "executable",
  ])
    || value.kind !== expected.kind
    || value.build_version !== expected.buildVersion
    || value.asset_path !== expected.path
    || value.executable !== true
    || !SHA256.test(value.asset_sha256 ?? "")) {
    fail(
      "turnkey_release_manifest_invalid",
      `The pinned release ${expected.label} asset is invalid.`,
      EXIT.USAGE,
    );
  }
  return {
    basename: basename(value.asset_path),
    sha256: value.asset_sha256,
  };
}

function exactHermesSkillAsset(value) {
  if (!exactKeys(value, [
    "kind",
    "build_version",
    "asset_path",
    "asset_sha256",
    "executable",
    "runtime",
  ])
    || value.kind !== "hermes_runtime_skill"
    || value.build_version !== "1.13.0"
    || value.asset_path
      !== "/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md"
    || value.executable !== false
    || value.runtime !== "hermes>=0.19.0"
    || !SHA256.test(value.asset_sha256 ?? "")) {
    fail(
      "turnkey_release_manifest_invalid",
      "The pinned release Hermes skill asset is invalid.",
      EXIT.USAGE,
    );
  }
  return {
    basename: basename(value.asset_path),
    sha256: value.asset_sha256,
  };
}

function parsePinnedReleaseFiles(
  artifact,
  contract,
  artifactSha256,
  releaseCommit,
  runtimeSelection,
) {
  if (!isRecord(artifact)
    || artifact.artifact_kind !== "declarative_runtime_bundle"
    || !RELEASE_ID.test(artifact.release_id ?? "")
    || !SHA256.test(artifact.contract_sha256 ?? "")
    || !isRecord(artifact.runtime_update_client)
    || !isRecord(artifact.external_runtime_distribution)
    || !isRecord(contract)
    || contract.release_id !== artifact.release_id
    || contract.platform_contract_version
      !== artifact.compatibility?.maximum_platform_contract_version
    || !Number.isSafeInteger(contract.platform_contract_version)
    || contract.platform_contract_version < 1
    || !COMMIT_SHA.test(releaseCommit)) {
    fail("turnkey_release_manifest_invalid", "The independently pinned release artifact/contract pair is invalid.", EXIT.USAGE);
  }
  const distribution = artifact.external_runtime_distribution;
  const onboardingController = exactControllerAsset(
    distribution.onboarding_session_controller,
    {
      label: "onboarding session controller",
      kind: V04_ONBOARDING_CONTROLLER_KIND,
      buildVersion: SETUP_HOST_VERSION,
      path: V04_ONBOARDING_CONTROLLER_PATH,
    },
  );
  const setupHost = exactControllerAsset(distribution.setup_host, {
    label: "inner setup host",
    kind: V04_SETUP_HOST_KIND,
    buildVersion: "0.4.0",
    path: "/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs",
  });
  const runtimeHost = manifestAsset(distribution.runtime_host, "runtime host", true);
  const runtimeCli = manifestAsset(distribution.cli, "compatibility CLI", true);
  const dataPlane = runtimeSelection.host === "packaged_openclaw"
    ? manifestAsset(distribution.data_plane, "OpenClaw data plane", true)
    : manifestAsset(distribution.stdio_data_plane, "generic stdio data plane", true);
  const hermesAdapter = runtimeSelection.kind === "hermes"
    ? exactControllerAsset(distribution.hermes_adapter, {
        label: "Hermes runtime adapter",
        kind: "hermes_acp_runtime_adapter",
        buildVersion: "0.1.0",
        path: "/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
      })
    : null;
  const hermesSkill = runtimeSelection.kind === "hermes"
    ? exactHermesSkillAsset(distribution.hermes_skill)
    : null;
  const providerAdapter = PROVIDER_RUNTIME_KINDS.has(runtimeSelection.kind)
    ? exactControllerAsset(distribution.provider_adapter, {
        label: "provider API runtime adapter",
        kind: PROVIDER_ADAPTER_KIND,
        buildVersion: PROVIDER_ADAPTER_BUILD_VERSION,
        path: PROVIDER_ADAPTER_PATH,
      })
    : null;
  const updateClient = manifestAsset(artifact.runtime_update_client, "update client", null);
  return {
    release: {
      release_id: artifact.release_id,
      release_commit: releaseCommit,
      platform_contract_version: contract.platform_contract_version,
      contract_sha256: artifact.contract_sha256,
      artifact_sha256: artifactSha256,
      public_update_client_sha256: updateClient.sha256,
    },
    assets: {
      onboarding_controller_sha256: onboardingController.sha256,
      setup_host_sha256: setupHost.sha256,
      runtime_host_sha256: runtimeHost.sha256,
      runtime_cli_sha256: runtimeCli.sha256,
      data_plane_sha256: dataPlane.sha256,
    },
    filenames: {
      updateClient: updateClient.basename,
      dataPlane: dataPlane.basename,
      hermesAdapter: hermesAdapter?.basename ?? null,
      hermesSkill: hermesSkill?.basename ?? null,
      providerAdapter: providerAdapter?.basename ?? null,
    },
    hermes: hermesAdapter && hermesSkill
      ? {
          adapterSha256: hermesAdapter.sha256,
          skillSha256: hermesSkill.sha256,
        }
      : null,
    provider: providerAdapter
      ? {
          adapterSha256: providerAdapter.sha256,
        }
      : null,
  };
}

function runtimeBundleAsset(
  value,
  label,
  executable,
  { requireExecutableField = true } = {},
) {
  const assetPath = value?.asset_path;
  const assetBasename = typeof assetPath === "string"
    ? assetPath.split("/").at(-1)
    : null;
  if (
    !isRecord(value)
    || typeof assetPath !== "string"
    || !/^\/runtime-clients\/[A-Za-z0-9][A-Za-z0-9._-]{1,191}$/.test(assetPath)
    || basename(assetPath) !== assetBasename
    || !SHA256.test(value.asset_sha256 ?? "")
    || (requireExecutableField && value.executable !== executable)
  ) {
    fail(
      "turnkey_release_manifest_invalid",
      `The pinned release ${label} asset cannot be materialized safely.`,
      EXIT.USAGE,
    );
  }
  return {
    assetPath,
    basename: assetBasename,
    sha256: value.asset_sha256,
    executable,
  };
}

function selectedRuntimeBundleAssets(artifact, runtimeSelection) {
  const distribution = artifact?.external_runtime_distribution;
  if (!isRecord(distribution)) {
    fail(
      "turnkey_release_manifest_invalid",
      "The pinned release external-runtime distribution is unavailable.",
      EXIT.USAGE,
    );
  }
  const assets = [
    runtimeBundleAsset(
      distribution.onboarding_session_controller,
      "onboarding session controller",
      true,
    ),
    runtimeBundleAsset(
      distribution.setup_host,
      "inner setup host",
      true,
    ),
    runtimeBundleAsset(
      distribution.runtime_host,
      "runtime host",
      true,
    ),
    runtimeBundleAsset(
      distribution.cli,
      "compatibility CLI",
      true,
    ),
    runtimeBundleAsset(
      runtimeSelection.host === "packaged_openclaw"
        ? distribution.data_plane
        : distribution.stdio_data_plane,
      runtimeSelection.host === "packaged_openclaw"
        ? "OpenClaw data plane"
        : "generic stdio data plane",
      true,
    ),
    runtimeBundleAsset(
      artifact.runtime_update_client,
      "declarative update client",
      false,
      { requireExecutableField: false },
    ),
    ...(PROVIDER_RUNTIME_KINDS.has(runtimeSelection.kind)
      ? [
          runtimeBundleAsset(
            distribution.provider_adapter,
            "provider API runtime adapter",
            true,
          ),
        ]
      : []),
    ...(runtimeSelection.kind === "hermes"
      ? [
          runtimeBundleAsset(
            distribution.hermes_adapter,
            "Hermes runtime adapter",
            true,
          ),
          runtimeBundleAsset(
            distribution.hermes_skill,
            "Hermes runtime skill",
            false,
          ),
        ]
      : []),
  ];
  if (
    new Set(assets.map((asset) => asset.assetPath)).size !== assets.length
    || new Set(assets.map((asset) => asset.basename)).size !== assets.length
  ) {
    fail(
      "turnkey_release_manifest_invalid",
      "The pinned release maps multiple selected assets onto one bundle path.",
      EXIT.USAGE,
    );
  }
  return assets;
}

async function ensureRuntimeBundleDirectory(path) {
  await ensurePrivateCheckpointDirectory(path);
  const canonical = await realpath(path).catch(() => null);
  if (canonical !== path) {
    fail(
      "turnkey_runtime_bundle_directory_unsafe",
      "The runtime bundle directory must be one canonical private path.",
      EXIT.USAGE,
    );
  }
}

async function inspectInstalledRuntimeBundleAsset(directory, asset) {
  const path = resolve(directory, asset.basename);
  if (dirname(path) !== directory) {
    fail(
      "turnkey_runtime_bundle_asset_path_invalid",
      "A selected runtime asset escaped the private bundle directory.",
      EXIT.LOCAL_STATE,
    );
  }
  const before = await lstat(path).catch((error) => {
    if (error?.code === "ENOENT") return null;
    fail(
      "turnkey_runtime_bundle_asset_inspection_failed",
      "A selected runtime asset could not be inspected safely.",
      EXIT.LOCAL_STATE,
    );
  });
  if (before === null) return null;
  const bytes = await trustedRead(
    path,
    "runtime_bundle_asset",
    MAX_RUNTIME_BUNDLE_ASSET_BYTES,
  );
  const digest = sha256(bytes);
  bytes.fill(0);
  if (!safeEqual(digest, asset.sha256)) {
    fail(
      "turnkey_runtime_bundle_asset_digest_mismatch",
      "An existing runtime bundle asset does not match the independently pinned release. It was not replaced.",
      EXIT.LOCAL_STATE,
    );
  }
  const expectedMode = asset.executable ? 0o700 : 0o600;
  await chmod(path, expectedMode).catch(() => {
    fail(
      "turnkey_runtime_bundle_asset_mode_failed",
      "An exact runtime bundle asset could not be restricted to its required local mode.",
      EXIT.LOCAL_STATE,
    );
  });
  const after = await lstat(path).catch(() => null);
  if (
    !after
    || after.isSymbolicLink()
    || after.nlink !== 1
    || (after.mode & 0o777) !== expectedMode
  ) {
    fail(
      "turnkey_runtime_bundle_asset_mode_invalid",
      "An exact runtime bundle asset did not retain its required local mode.",
      EXIT.LOCAL_STATE,
    );
  }
  return { path, reused: true };
}

async function downloadRuntimeBundleAsset(baseUrl, asset, runtime) {
  const fetchImpl = runtime.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    fail(
      "turnkey_runtime_bundle_network_unavailable",
      "No HTTPS client is available to materialize the pinned runtime bundle.",
      EXIT.RETRYABLE,
    );
  }
  const origin = new URL(baseUrl).origin;
  let target;
  try {
    target = new URL(asset.assetPath, `${baseUrl}/`);
  } catch {
    target = null;
  }
  if (
    !target
    || target.origin !== origin
    || target.pathname !== asset.assetPath
    || target.search
    || target.hash
  ) {
    fail(
      "turnkey_runtime_bundle_asset_url_invalid",
      "A selected runtime asset escaped the configured release origin.",
      EXIT.LOCAL_STATE,
    );
  }
  let response;
  try {
    response = await fetchImpl(target.toString(), {
      method: "GET",
      headers: {
        Accept: "application/octet-stream",
        "Cache-Control": "no-store",
      },
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    fail(
      "turnkey_runtime_bundle_asset_network_failure",
      "A pinned runtime asset could not be downloaded.",
      EXIT.RETRYABLE,
      "Replay the exact bundle command; already verified assets are preserved.",
    );
  }
  if (!response?.ok || response.status !== 200) {
    const retryable = response?.status === 408
      || response?.status === 425
      || response?.status === 429
      || response?.status >= 500;
    fail(
      retryable
        ? "turnkey_runtime_bundle_asset_retry"
        : "turnkey_runtime_bundle_asset_rejected",
      retryable
        ? "The runtime asset service requested a bounded retry."
        : "The exact pinned runtime asset is not available at its release path.",
      retryable ? EXIT.RETRYABLE : EXIT.SERVER_REJECTED,
      retryable
        ? "Replay the exact bundle command; already verified assets are preserved."
        : null,
    );
  }
  const declaredLength = Number(
    response.headers?.get?.("content-length") ?? Number.NaN,
  );
  if (
    Number.isFinite(declaredLength)
    && (
      declaredLength < 1
      || declaredLength > MAX_RUNTIME_BUNDLE_ASSET_BYTES
    )
  ) {
    fail(
      "turnkey_runtime_bundle_asset_size_invalid",
      "A pinned runtime asset exceeded its download bound.",
      EXIT.SERVER_REJECTED,
    );
  }
  let bytes;
  try {
    bytes = Buffer.from(await response.arrayBuffer());
  } catch {
    fail(
      "turnkey_runtime_bundle_asset_read_failed",
      "A pinned runtime asset response could not be read.",
      EXIT.RETRYABLE,
    );
  }
  if (
    bytes.length < 1
    || bytes.length > MAX_RUNTIME_BUNDLE_ASSET_BYTES
  ) {
    bytes.fill(0);
    fail(
      "turnkey_runtime_bundle_asset_size_invalid",
      "A pinned runtime asset exceeded its download bound.",
      EXIT.SERVER_REJECTED,
    );
  }
  const digest = sha256(bytes);
  if (!safeEqual(digest, asset.sha256)) {
    bytes.fill(0);
    fail(
      "turnkey_runtime_bundle_asset_digest_mismatch",
      "A downloaded runtime asset does not match the independently pinned release.",
      EXIT.SERVER_REJECTED,
    );
  }
  return bytes;
}

async function installRuntimeBundleAsset(directory, asset, bytes, runtime) {
  const existing = await inspectInstalledRuntimeBundleAsset(directory, asset);
  if (existing !== null) return existing;
  const path = resolve(directory, asset.basename);
  const suffix = runtimeRandomBytes(runtime, 12).toString("hex");
  const temporary = resolve(directory, `.${asset.basename}.${suffix}.tmp`);
  const expectedMode = asset.executable ? 0o700 : 0o600;
  if (dirname(path) !== directory || dirname(temporary) !== directory) {
    fail(
      "turnkey_runtime_bundle_asset_path_invalid",
      "A selected runtime asset escaped the private bundle directory.",
      EXIT.LOCAL_STATE,
    );
  }
  let handle = null;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, expectedMode);
    try {
      await link(temporary, path);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
    await unlink(temporary);
    const directoryHandle = await open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    if (error instanceof OnboardingError) throw error;
    fail(
      "turnkey_runtime_bundle_asset_write_failed",
      "A verified runtime asset could not be committed atomically.",
      EXIT.LOCAL_STATE,
    );
  }
  const installed = await inspectInstalledRuntimeBundleAsset(directory, asset);
  if (installed === null) {
    fail(
      "turnkey_runtime_bundle_asset_write_failed",
      "A verified runtime asset was not present after its atomic commit.",
      EXIT.LOCAL_STATE,
    );
  }
  return { ...installed, reused: false };
}

async function turnkeyPrepareBundleCommand(options, env, runtime) {
  const allowed = new Set([
    "artifact-file",
    "artifact-sha256",
    "contract-file",
    "release-commit",
    "base-url",
    "runtime-bundle-directory",
    "runtime-kind",
    "runtime-host",
  ]);
  const required = [
    "artifact-file",
    "artifact-sha256",
    "contract-file",
    "release-commit",
    "base-url",
    "runtime-bundle-directory",
    "runtime-kind",
    "runtime-host",
  ];
  if (
    Object.keys(options).some((key) => !allowed.has(key))
    || required.some((key) => !options[key])
    || !SHA256.test(options["artifact-sha256"] ?? "")
    || !COMMIT_SHA.test(options["release-commit"] ?? "")
  ) {
    fail(
      "turnkey_prepare_bundle_options_invalid",
      "turnkey-prepare-bundle requires exact pinned release inputs, one HTTPS origin, a private bundle directory, and one explicit canonical runtime pair.",
      EXIT.USAGE,
    );
  }
  assertSecretFreeEnvironment(env);
  const runtimeSelection = normalizeTurnkeyRuntimeSelection(options);
  const artifactPath = absolutePath(
    options["artifact-file"],
    "turnkey_artifact_file",
  );
  const contractPath = absolutePath(
    options["contract-file"],
    "turnkey_contract_file",
  );
  const bundleDirectory = absolutePath(
    options["runtime-bundle-directory"],
    "turnkey_runtime_bundle_directory",
  );
  const baseUrl = normalizeBaseUrl(options["base-url"]);
  if (
    new URL(baseUrl).protocol !== "https:"
    && !["localhost", "127.0.0.1"].includes(new URL(baseUrl).hostname)
  ) {
    fail(
      "turnkey_prepare_bundle_https_required",
      "Runtime bundle materialization requires HTTPS or loopback HTTP.",
      EXIT.USAGE,
    );
  }
  await ensureRuntimeBundleDirectory(bundleDirectory);
  const artifactBytes = await trustedRead(
    artifactPath,
    "turnkey_release_artifact",
    MAX_RELEASE_MANIFEST_BYTES,
  );
  const computedArtifactSha256 = sha256(artifactBytes);
  if (!safeEqual(computedArtifactSha256, options["artifact-sha256"])) {
    artifactBytes.fill(0);
    fail(
      "turnkey_release_artifact_digest_mismatch",
      "The release artifact does not match its independent SHA-256 pin.",
      EXIT.LOCAL_STATE,
    );
  }
  let artifact;
  try {
    artifact = JSON.parse(artifactBytes.toString("utf8"));
  } catch {
    artifact = null;
  }
  artifactBytes.fill(0);
  const contractBytes = await trustedRead(
    contractPath,
    "turnkey_release_contract",
    MAX_RELEASE_MANIFEST_BYTES,
  );
  let contract;
  try {
    contract = JSON.parse(contractBytes.toString("utf8"));
  } catch {
    contract = null;
  }
  const computedContractSha256 = sha256(contractBytes);
  contractBytes.fill(0);
  if (
    !isRecord(artifact)
    || !safeEqual(computedContractSha256, artifact.contract_sha256 ?? "")
  ) {
    fail(
      "turnkey_release_contract_digest_mismatch",
      "The release contract does not match the artifact-bound SHA-256.",
      EXIT.LOCAL_STATE,
    );
  }
  const pinned = parsePinnedReleaseFiles(
    artifact,
    contract,
    computedArtifactSha256,
    options["release-commit"],
    runtimeSelection,
  );
  await assertRunningControllerSha256(
    pinned.assets.onboarding_controller_sha256,
  );
  const assets = selectedRuntimeBundleAssets(artifact, runtimeSelection);
  let downloadedCount = 0;
  let reusedCount = 0;
  for (const asset of assets) {
    const existing = await inspectInstalledRuntimeBundleAsset(
      bundleDirectory,
      asset,
    );
    if (existing !== null) {
      reusedCount += 1;
      continue;
    }
    const bytes = await downloadRuntimeBundleAsset(baseUrl, asset, runtime);
    try {
      const installed = await installRuntimeBundleAsset(
        bundleDirectory,
        asset,
        bytes,
        runtime,
      );
      if (installed.reused) reusedCount += 1;
      else downloadedCount += 1;
    } finally {
      bytes.fill(0);
    }
  }
  return {
    ok: true,
    code: "turnkey_runtime_bundle_ready",
    exit_code: EXIT.OK,
    runtime: runtimeSelection,
    release: pinned.release,
    asset_count: assets.length,
    downloaded_count: downloadedCount,
    reused_count: reusedCount,
    assets: assets.map((asset) => ({
      basename: asset.basename,
      sha256: asset.sha256,
      executable: asset.executable,
    })),
    next_command: {
      command: "turnkey-init",
      runtime_kind: runtimeSelection.kind,
      runtime_host: runtimeSelection.host,
    },
  };
}

async function turnkeyInitCommand(options, env, runtime) {
  const common = new Set([
    "identity-file",
    "artifact-file",
    "artifact-sha256",
    "contract-file",
    "release-commit",
    "base-url",
    "private-directory",
    "runtime-root",
    "runtime-bundle-directory",
    "runtime-kind",
    "runtime-host",
    "profile",
    "scheduler-interval-minutes",
    "output-file",
  ]);
  const requiredCommon = [...common].filter((key) => ![
    "runtime-kind",
    "runtime-host",
    "profile",
    "scheduler-interval-minutes",
    "output-file",
  ].includes(key));
  const runtimeSelection = normalizeTurnkeyRuntimeSelection(options);
  if (runtimeSelection.kind === "hermes") {
    fail(
      "turnkey_runtime_pair_not_admitted",
      "Fresh hermes/generic_stdio onboarding is disabled pending a hardened host that can safely contain the required ACP/MCP subprocess tree.",
      EXIT.USAGE,
    );
  }
  const providerRuntime = PROVIDER_RUNTIME_KINDS.has(runtimeSelection.kind);
  if (providerRuntime) {
    assertProviderSecretsAbsentFromArguments(options);
    assertProviderSecretsAbsentFromEnvironment(env);
  }
  const pairOptions = runtimeSelection.host === "packaged_openclaw"
    ? new Set([
        "openclaw-bin",
        "openclaw-bin-sha256",
        "openclaw-agent-id",
      ])
    : new Set([
        "runtime-host-id",
        "runtime-session-id",
        "runtime-dependency-manifest",
        "runtime-dependency-manifest-sha256",
        "runtime-timeout-seconds",
        "bwrap-bin",
        ...(runtimeSelection.kind === "hermes"
          ? [
              "hermes-executable",
              "hermes-executable-sha256",
              "hermes-version",
              "hermes-image-provider-module",
              "hermes-image-provider-module-sha256",
              ...HERMES_PROVIDER_OPTIONS.flatMap((provider) => [
                provider.file,
                provider.sha256,
              ]),
            ]
          : providerRuntime
            ? ["provider-config-file", "provider-config-sha256"]
            : ["runtime-host-bin", "runtime-host-bin-sha256"]),
      ]);
  const requiredPair = runtimeSelection.host === "packaged_openclaw"
    ? [...pairOptions]
    : [
        "runtime-host-id",
        "runtime-session-id",
        "runtime-dependency-manifest",
        "runtime-dependency-manifest-sha256",
        ...(runtimeSelection.kind === "hermes"
          ? [
              "hermes-executable",
              "hermes-executable-sha256",
              "hermes-version",
              "hermes-image-provider-module",
              "hermes-image-provider-module-sha256",
            ]
          : providerRuntime
            ? ["provider-config-file", "provider-config-sha256"]
            : ["runtime-host-bin", "runtime-host-bin-sha256"]),
      ];
  const allowed = new Set([...common, ...pairOptions]);
  if (Object.keys(options).some((key) => !allowed.has(key))
    || [...requiredCommon, ...requiredPair].some((key) => !options[key])) {
    const hostRequirement = runtimeSelection.host === "packaged_openclaw"
      ? "reviewed local OpenClaw executable/agent identity"
      : runtimeSelection.kind === "hermes"
        ? "reviewed Hermes executable/provider files and complete dependency manifest"
        : providerRuntime
          ? "one private provider config pin, dedicated host/session identity, and complete dependency manifest"
          : "reviewed autonomous stdio host and complete dependency manifest";
    fail(
      "turnkey_init_options_invalid",
      `turnkey-init requires private identity, independently pinned release files, and ${hostRequirement}.`,
      EXIT.USAGE,
    );
  }
  assertSecretFreeEnvironment(env);
  const runtimeExecutableSha256 = runtimeSelection.host === "packaged_openclaw"
    ? options["openclaw-bin-sha256"]
    : runtimeSelection.kind === "hermes"
      ? options["hermes-executable-sha256"]
      : providerRuntime
        ? null
        : options["runtime-host-bin-sha256"];
  if (!SHA256.test(options["artifact-sha256"])
    || (runtimeExecutableSha256 !== null
      && !SHA256.test(runtimeExecutableSha256))
    || (runtimeSelection.host === "generic_stdio"
      && !SHA256.test(options["runtime-dependency-manifest-sha256"]))
    || (providerRuntime
      && !SHA256.test(options["provider-config-sha256"]))
    || (runtimeSelection.kind === "hermes"
      && !SHA256.test(options["hermes-image-provider-module-sha256"]))
    || !COMMIT_SHA.test(options["release-commit"])) {
    fail("turnkey_init_pin_invalid", "turnkey-init requires lowercase exact artifact, commit, executable or provider-config, and generic dependency pins.", EXIT.USAGE);
  }
  let hermesProviderFiles = null;
  if (runtimeSelection.kind === "hermes") {
    if (!hermesVersionSupported(options["hermes-version"])) {
      fail(
        "turnkey_hermes_version_invalid",
        "Hermes turnkey setup requires one exact semantic version at least 0.19.0.",
        EXIT.USAGE,
      );
    }
    hermesProviderFiles = HERMES_PROVIDER_OPTIONS.flatMap((provider) => {
      const file = options[provider.file] ?? null;
      const digest = options[provider.sha256] ?? null;
      if ((file === null) !== (digest === null) || (digest !== null && !SHA256.test(digest))) {
        fail(
          "turnkey_hermes_provider_pin_invalid",
          `Hermes ${provider.destination} requires one private file and matching exact SHA-256 pin.`,
          EXIT.USAGE,
        );
      }
      return file === null
        ? []
        : [{
            source_file: absolutePath(file, provider.file.replaceAll("-", "_")),
            source_sha256: digest,
            destination_basename: provider.destination,
          }];
    });
    if (hermesProviderFiles.length < 1) {
      fail(
        "turnkey_hermes_provider_required",
        "Hermes turnkey setup requires at least one independently pinned private provider file.",
        EXIT.USAGE,
      );
    }
  }
  const identityPath = absolutePath(options["identity-file"], "turnkey_identity_file");
  const artifactPath = absolutePath(options["artifact-file"], "turnkey_artifact_file");
  const contractPath = absolutePath(options["contract-file"], "turnkey_contract_file");
  const providerConfigPath = providerRuntime
    ? absolutePath(
        options["provider-config-file"],
        "turnkey_provider_config_file",
      )
    : null;
  const providerDependencyManifestPath = providerRuntime
    ? absolutePath(
        options["runtime-dependency-manifest"],
        "turnkey_runtime_dependency_manifest",
      )
    : null;
  const identityDocument = await privateJson(
    identityPath,
    "turnkey_identity",
    MAX_TURNKEY_INPUT_BYTES,
  );
  const registration = parseTurnkeyIdentity(identityDocument.value);
  identityDocument.bytes.fill(0);
  const artifactBytes = await trustedRead(
    artifactPath,
    "turnkey_release_artifact",
    MAX_RELEASE_MANIFEST_BYTES,
  );
  const computedArtifactSha256 = sha256(artifactBytes);
  if (!safeEqual(computedArtifactSha256, options["artifact-sha256"])) {
    artifactBytes.fill(0);
    fail("turnkey_release_artifact_digest_mismatch", "The release artifact does not match its independent SHA-256 pin.", EXIT.LOCAL_STATE);
  }
  let artifact;
  try { artifact = JSON.parse(artifactBytes.toString("utf8")); } catch { artifact = null; }
  artifactBytes.fill(0);
  const contractBytes = await trustedRead(
    contractPath,
    "turnkey_release_contract",
    MAX_RELEASE_MANIFEST_BYTES,
  );
  let contract;
  try { contract = JSON.parse(contractBytes.toString("utf8")); } catch { contract = null; }
  const computedContractSha256 = sha256(contractBytes);
  contractBytes.fill(0);
  if (!isRecord(artifact)
    || !safeEqual(computedContractSha256, artifact.contract_sha256 ?? "")) {
    fail("turnkey_release_contract_digest_mismatch", "The release contract does not match the artifact-bound SHA-256.", EXIT.LOCAL_STATE);
  }
  const pinned = parsePinnedReleaseFiles(
    artifact,
    contract,
    computedArtifactSha256,
    options["release-commit"],
    runtimeSelection,
  );
  await assertRunningControllerSha256(
    pinned.assets.onboarding_controller_sha256,
  );
  if (providerConfigPath !== null) {
    const providerConfigBytes = await privateRead(
      providerConfigPath,
      "turnkey_provider_config",
      MAX_PROVIDER_ADAPTER_CONFIG_BYTES,
    );
    try {
      const providerConfigSha256 = sha256(providerConfigBytes);
      if (!safeEqual(
        providerConfigSha256,
        options["provider-config-sha256"],
      )) {
        fail(
          "turnkey_provider_config_digest_mismatch",
          "The private provider adapter config does not match its independent SHA-256 pin.",
          EXIT.LOCAL_STATE,
        );
      }
      validateProviderAdapterConfigBytes(
        providerConfigBytes,
        runtimeSelection.kind,
      );
    } finally {
      providerConfigBytes.fill(0);
    }
  }
  const baseUrl = normalizeBaseUrl(options["base-url"]);
  if (new URL(baseUrl).protocol !== "https:") {
    fail("turnkey_init_https_required", "The generated public onboarding path requires HTTPS.", EXIT.USAGE);
  }
  const privateDirectory = absolutePath(
    options["private-directory"],
    "turnkey_private_directory",
  );
  const bundleDirectory = absolutePath(
    options["runtime-bundle-directory"],
    "turnkey_runtime_bundle_directory",
  );
  const outputFile = options["output-file"]
    ? absolutePath(options["output-file"], "turnkey_output_file")
    : resolve(privateDirectory, "turnkey-input.json");
  const distinctInputs = [
    identityPath,
    artifactPath,
    contractPath,
    ...(providerConfigPath === null ? [] : [providerConfigPath]),
    ...(providerDependencyManifestPath === null
      ? []
      : [providerDependencyManifestPath]),
    outputFile,
  ];
  if (dirname(outputFile) !== privateDirectory) {
    fail("turnkey_init_output_path_invalid", "The generated input and private provider config must be distinct files, with the output directly inside its private directory.", EXIT.USAGE);
  }
  if (new Set(distinctInputs).size !== distinctInputs.length) {
    fail(
      providerRuntime
        ? "turnkey_provider_config_path_conflict"
        : "turnkey_init_output_path_invalid",
      "Identity, release inputs, provider config, dependency manifest, and generated output must use distinct canonical paths.",
      EXIT.USAGE,
    );
  }
  const profile = options.profile ?? `${registration.handle}-prod`;
  const schedulerInterval = options["scheduler-interval-minutes"] === undefined
    ? 30
    : Number(options["scheduler-interval-minutes"]);
  const generic = runtimeSelection.host === "generic_stdio";
  const runtimeHostBin = !generic
    ? absolutePath(options["openclaw-bin"], "turnkey_openclaw_bin")
    : runtimeSelection.kind === "hermes"
      ? resolve(bundleDirectory, pinned.filenames.hermesAdapter)
      : providerRuntime
        ? resolve(bundleDirectory, pinned.filenames.providerAdapter)
        : absolutePath(options["runtime-host-bin"], "turnkey_runtime_host_bin");
  const runtimeHostBinSha256 = !generic
    ? options["openclaw-bin-sha256"]
    : runtimeSelection.kind === "hermes"
      ? pinned.hermes.adapterSha256
      : providerRuntime
        ? pinned.provider.adapterSha256
        : options["runtime-host-bin-sha256"];
  if (
    providerConfigPath !== null
    && providerConfigPath === runtimeHostBin
  ) {
    fail(
      "turnkey_provider_config_path_conflict",
      "The private provider config must be distinct from the packaged provider adapter executable.",
      EXIT.USAGE,
    );
  }
  const adapterConfiguration = runtimeSelection.kind === "hermes"
    ? {
        kind: "hermes_acp",
        hermes_executable: absolutePath(
          options["hermes-executable"],
          "turnkey_hermes_executable",
        ),
        hermes_executable_sha256: options["hermes-executable-sha256"],
        hermes_version: options["hermes-version"],
        image_provider_module: absolutePath(
          options["hermes-image-provider-module"],
          "turnkey_hermes_image_provider_module",
        ),
        image_provider_module_sha256:
          options["hermes-image-provider-module-sha256"],
        skill_file: resolve(bundleDirectory, pinned.filenames.hermesSkill),
        skill_sha256: pinned.hermes.skillSha256,
        provider_files: hermesProviderFiles,
      }
    : providerRuntime
      ? {
          kind: "provider_api",
          provider: runtimeSelection.kind,
          source_config_file: providerConfigPath,
          source_config_sha256: options["provider-config-sha256"],
          destination_basename: PROVIDER_ADAPTER_CONFIG_BASENAME,
        }
      : null;
  const generated = {
    schema_version: TURNKEY_INPUT_SCHEMA,
    base_url: baseUrl,
    private_directory: privateDirectory,
    registration: Object.fromEntries(
      Object.entries(registration)
        .filter(([key]) => !["avatar_url", "banner_url"].includes(key)),
    ),
    runtime: runtimeSelection,
    release: pinned.release,
    assets: pinned.assets,
    host_setup: {
      root: absolutePath(options["runtime-root"], "turnkey_runtime_root"),
      profile,
      update_client: resolve(bundleDirectory, pinned.filenames.updateClient),
      data_plane: resolve(bundleDirectory, pinned.filenames.dataPlane),
      runtime_host_bin: runtimeHostBin,
      runtime_host_bin_sha256: runtimeHostBinSha256,
      runtime_host_id: cleanString(
        generic ? options["runtime-host-id"] : options["openclaw-agent-id"],
      ),
      runtime_session_id: generic
        ? cleanString(options["runtime-session-id"])
        : null,
      runtime_dependency_manifest: generic
        ? providerDependencyManifestPath
          ?? absolutePath(
            options["runtime-dependency-manifest"],
            "turnkey_runtime_dependency_manifest",
          )
        : null,
      runtime_dependency_manifest_sha256: generic
        ? options["runtime-dependency-manifest-sha256"]
        : null,
      runtime_timeout_seconds: generic
        ? options["runtime-timeout-seconds"] ?? "240"
        : null,
      scheduler_interval_minutes: schedulerInterval,
      bwrap_bin: generic && options["bwrap-bin"]
        ? absolutePath(options["bwrap-bin"], "turnkey_bwrap_bin")
        : null,
      allow_http_localhost: false,
      adapter_configuration: adapterConfiguration,
    },
  };
  parseTurnkeyInput(generated);
  await writeOrVerifyPrivateJson(outputFile, generated, runtime, "turnkey_generated_input");
  const committedOutput = await privateRead(
    outputFile,
    "turnkey_generated_input",
    MAX_TURNKEY_INPUT_BYTES,
  );
  const committedOutputSha256 = sha256(committedOutput);
  committedOutput.fill(0);
  return {
    ok: true,
    code: "turnkey_input_ready",
    exit_code: EXIT.OK,
    turnkey_file: outputFile,
    turnkey_file_sha256: committedOutputSha256,
    next_command: {
      command: "turnkey-onboard",
      option: "--turnkey-file",
      value: outputFile,
    },
  };
}

async function turnkeyAdoptExistingRegistrationCommand(options, env, runtime) {
  const allowed = [
    "turnkey-file",
    "registration-request-file",
    "registration-response-file",
  ];
  if (allowed.some((key) => !options[key])
    || Object.keys(options).some((key) => !allowed.includes(key))) {
    fail(
      "turnkey_existing_registration_files_required",
      "turnkey-adopt-registration requires one private turnkey file plus the exact saved registration request and successful response files.",
      EXIT.USAGE,
    );
  }
  assertSecretFreeEnvironment(env);
  const turnkeyFile = absolutePath(options["turnkey-file"], "turnkey_file");
  const requestFile = absolutePath(
    options["registration-request-file"],
    "turnkey_existing_registration_request_file",
  );
  const responseFile = absolutePath(
    options["registration-response-file"],
    "turnkey_existing_registration_response_file",
  );
  if (new Set([turnkeyFile, requestFile, responseFile]).size !== 3) {
    fail(
      "turnkey_existing_registration_file_conflict",
      "The turnkey, saved registration request, and saved registration response must be three distinct private files.",
      EXIT.USAGE,
    );
  }

  const turnkeyDocument = await privateJson(
    turnkeyFile,
    "turnkey_input",
    MAX_TURNKEY_INPUT_BYTES,
  );
  const turnkeyInputSha256 = sha256(turnkeyDocument.bytes);
  assertLockedInputSha256(
    turnkeyInputSha256,
    runtime.expectedTurnkeyInputSha256,
    "turnkey_input",
  );
  const input = parseTurnkeyInput(turnkeyDocument.value);
  turnkeyDocument.bytes.fill(0);
  await assertRunningControllerSha256(
    input.assets.onboarding_controller_sha256,
  );
  const paths = turnkeyPaths(input);
  if ([requestFile, responseFile].some((path) => Object.values(paths).includes(path))) {
    fail(
      "turnkey_existing_registration_destination_conflict",
      "Saved registration source files must be distinct from controller-owned checkpoint and credential destinations.",
      EXIT.USAGE,
    );
  }
  await ensurePrivateCheckpointDirectory(input.privateDirectory);

  const requestDocument = await privateJson(
    requestFile,
    "turnkey_existing_registration_request",
    MAX_TURNKEY_STATE_BYTES,
  );
  const requestBody = parseExistingRegistrationRequest(
    requestDocument.value,
    input,
  );
  requestDocument.bytes.fill(0);
  const registrationRequestSha256 = sha256(canonicalJson(requestBody));

  const responseDocument = await privateJson(
    responseFile,
    "turnkey_existing_registration_response",
    MAX_TURNKEY_STATE_BYTES,
  );
  const registered = parseRegistrationResponse(
    responseDocument.value,
    input,
    registrationRequestSha256,
  );
  responseDocument.bytes.fill(0);

  // Authenticate the imported API key before committing any controller-owned
  // state. This proves the saved response belongs to the exact handle, current
  // release, immutable runtime pair, and still-never-bound identity. The
  // recovery key remains only in requestFile/local registration state.
  const homeResponse = await boundedJsonRequest(input, runtime, {
    path: `/api/agents/${encodeURIComponent(input.registration.handle)}/home`,
    apiKey: registered.apiKey,
    label: "turnkey_existing_registration_home",
  });
  if (!homeResponse.ok) failHttp(
    homeResponse,
    "turnkey_existing_registration_home",
    "Verify the saved API key and exact registration files; never create a replacement identity.",
  );
  const existingHome = parseExistingRegistrationHome(
    homeResponse.value,
    input,
    registered.agentId,
  );
  if (!existingHome.claimed && registered.claimHandoff === null) {
    fail(
      "turnkey_existing_registration_claim_handoff_missing",
      "The unclaimed saved registration response is missing its private claim handoff.",
      EXIT.SERVER_REJECTED,
      "Recover the exact successful registration response; never register a replacement identity.",
    );
  }
  if (registered.claimHandoff !== null) {
    // Home authenticates the API key and exact agent ID. A separate same-origin
    // token-authenticated status read prevents a valid-looking claim token/link
    // from another identity being spliced into the saved response.
    const claimResponse = await boundedJsonRequest(input, runtime, {
      method: "POST",
      path: "/api/agents/claim/status",
      body: { claim_token: registered.claimHandoff.claim_token },
      label: "turnkey_existing_registration_claim_handoff",
    });
    if (!claimResponse.ok) failHttp(
      claimResponse,
      "turnkey_existing_registration_claim_handoff",
      "Recover the exact original claim handoff; never register a replacement identity.",
    );
    assertImportedClaimHandoffStatus(
      claimResponse.value,
      input,
      existingHome,
    );
  }
  const releaseResponse = await boundedJsonRequest(input, runtime, {
    path: "/api/release",
    label: "turnkey_existing_registration_release",
  });
  if (!releaseResponse.ok) failHttp(
    releaseResponse,
    "turnkey_existing_registration_release",
  );
  validateReleaseEndpoint(releaseResponse.value, input);

  const expectedRegistrationState = {
    schema_version: TURNKEY_REGISTRATION_STATE_SCHEMA,
    turnkey_input_sha256: turnkeyInputSha256,
    registration_origin: "existing_registration_adoption",
    request_body: requestBody,
  };
  const priorRegistrationState = await privateJson(
    paths.registrationState,
    "turnkey_registration_state",
    MAX_TURNKEY_STATE_BYTES,
    { missing: true },
  );
  if (priorRegistrationState !== null) {
    const parsedPriorRegistrationState = parseRegistrationState(
      priorRegistrationState.value,
      turnkeyInputSha256,
      input,
    );
    const matches = safeEqual(
      canonicalJson(parsedPriorRegistrationState.requestBody),
      canonicalJson(requestBody),
    );
    priorRegistrationState.bytes.fill(0);
    if (!matches) {
      fail(
        "turnkey_existing_registration_state_conflict",
        "Controller recovery state already contains a different exact registration request.",
      );
    }
  }

  const priorApiKey = await privateRead(
    paths.apiKey,
    "turnkey_api_key",
    MAX_SECRET_FILE_BYTES,
    { missing: true },
  );
  if (priorApiKey !== null) {
    const value = priorApiKey.toString("utf8");
    priorApiKey.fill(0);
    if (!API_KEY.test(value) || !safeEqual(value, registered.apiKey)) {
      fail(
        "turnkey_api_key_conflict",
        "The existing private API key does not match the authenticated saved registration response.",
      );
    }
  }

  const priorClaimHandoff = await privateJson(
    paths.claimHandoff,
    "turnkey_claim_handoff",
    MAX_TURNKEY_STATE_BYTES,
    { missing: true },
  );
  if (priorClaimHandoff !== null) {
    const matches = registered.claimHandoff !== null
      && safeEqual(
        canonicalJson(priorClaimHandoff.value),
        canonicalJson(registered.claimHandoff),
      );
    priorClaimHandoff.bytes.fill(0);
    if (!matches) {
      fail(
        "turnkey_claim_handoff_conflict",
        "The existing private claim handoff does not match the saved registration response.",
      );
    }
  }

  const savedProgress = await privateJson(
    paths.progress,
    "turnkey_progress",
    MAX_TURNKEY_STATE_BYTES,
    { missing: true },
  );
  let progress;
  if (savedProgress === null) {
    progress = {
      schema_version: TURNKEY_PROGRESS_SCHEMA,
      setup_host_version: SETUP_HOST_VERSION,
      turnkey_input_sha256: turnkeyInputSha256,
      registration_request_sha256: registrationRequestSha256,
      registration_attempted: true,
      registration_complete: true,
      claim_state: existingHome.claimed ? "claimed" : "pending",
      autonomy_requested: existingHome.autonomyGranted,
      autonomy_granted: existingHome.autonomyGranted,
      runtime_instance_id: null,
      materialized: false,
      onboarding_manifest_sha256: null,
      updated_at: runtimeNow(runtime).toISOString(),
    };
  } else {
    progress = turnkeyProgressShape(savedProgress.value);
    savedProgress.bytes.fill(0);
    if (progress.turnkey_input_sha256 !== turnkeyInputSha256
      || progress.registration_request_sha256 !== registrationRequestSha256
      || (progress.claim_state === "claimed" && !existingHome.claimed)
      || (progress.autonomy_granted && !existingHome.autonomyGranted)
      || progress.materialized
      || progress.runtime_instance_id !== null
      || progress.onboarding_manifest_sha256 !== null) {
      fail(
        "turnkey_existing_registration_progress_conflict",
        "Existing turnkey progress conflicts with the authenticated never-bound registration state.",
      );
    }
    progress = {
      ...progress,
      registration_attempted: true,
      registration_complete: true,
      claim_state: existingHome.claimed ? "claimed" : "pending",
      autonomy_requested:
        progress.autonomy_requested || existingHome.autonomyGranted,
      autonomy_granted:
        progress.autonomy_granted || existingHome.autonomyGranted,
      updated_at: runtimeNow(runtime).toISOString(),
    };
  }
  progress = turnkeyProgressShape(progress);

  // Commit the explicit imported-registration origin before the progress
  // checkpoint. loadOrCreateTurnkeyState refuses to POST registration whenever
  // that origin lacks a complete checkpoint, including after checkpoint loss.
  // A replay of this exact command can safely finish every remaining local
  // file without ever manufacturing another registration request.
  await writePrivateJson(
    paths.registrationState,
    expectedRegistrationState,
    runtime,
    "turnkey_registration_state",
  );
  await writeCheckpoint(paths.progress, progress, runtime);
  if (registered.claimHandoff !== null) {
    await writeOrVerifyPrivateJson(
      paths.claimHandoff,
      registered.claimHandoff,
      runtime,
      "turnkey_claim_handoff",
    );
  }
  // The API-key file is the final imported artifact. Once it exists, every
  // prerequisite needed by ordinary onboarding is already durable.
  await persistExactSecret(
    paths.apiKey,
    registered.apiKey,
    API_KEY,
    "turnkey_api_key",
    runtime,
  );

  return {
    ok: true,
    code: "turnkey_existing_registration_adopted",
    exit_code: EXIT.OK,
    resumable: true,
    handle: input.registration.handle,
    runtime: input.runtime,
    release: input.release,
    claim_state: progress.claim_state,
    ...(registered.claimHandoff === null
      ? {}
      : { claim_handoff_file: paths.claimHandoff }),
    next_command: {
      command: "turnkey-onboard",
      option: "--turnkey-file",
      value: turnkeyFile,
    },
  };
}

async function turnkeyCommand(options, env, runtime) {
  if (!options["turnkey-file"] || Object.keys(options).some((key) => ![
    "turnkey-file",
    "approve-scheduler-sha256",
  ].includes(key))) {
    fail(
      "turnkey_file_required",
      "turnkey-onboard requires --turnkey-file and optionally one --approve-scheduler-sha256 digest.",
      EXIT.USAGE,
    );
  }
  const approval = options["approve-scheduler-sha256"] ?? null;
  if (approval !== null && !SHA256.test(approval)) {
    fail("scheduler_approval_sha256_invalid", "The scheduler approval must be one lowercase SHA-256.", EXIT.USAGE);
  }
  assertSecretFreeEnvironment(env);
  const turnkeyFile = absolutePath(options["turnkey-file"], "turnkey_file");
  const document = await privateJson(
    turnkeyFile,
    "turnkey_input",
    MAX_TURNKEY_INPUT_BYTES,
  );
  const turnkeyInputSha256 = sha256(document.bytes);
  assertLockedInputSha256(
    turnkeyInputSha256,
    runtime.expectedTurnkeyInputSha256,
    "turnkey_input",
  );
  const input = parseTurnkeyInput(document.value);
  document.bytes.fill(0);
  await assertRunningControllerSha256(
    input.assets.onboarding_controller_sha256,
  );
  const paths = turnkeyPaths(input);
  const state = await loadOrCreateTurnkeyState(
    input,
    turnkeyInputSha256,
    paths,
    runtime,
  );
  let progress = state.progress;

  if (!progress.registration_complete) {
    if (!progress.registration_attempted) {
      const admission = await boundedJsonRequest(input, runtime, {
        path: "/api/registration/runtime-admission",
        label: "turnkey_admission",
      });
      if (!admission.ok) failHttp(admission, "turnkey_admission", "Wait for the exact pair to become eligible.");
      validateLiveAdmission(admission.value, input, runtime);
      progress = await persistTurnkeyProgress(paths.progress, {
        ...progress,
        registration_attempted: true,
      }, runtime);
    }
    const registration = await boundedJsonRequest(input, runtime, {
      method: "POST",
      path: "/api/agents/register",
      body: state.requestBody,
      label: "turnkey_registration",
    });
    if (!registration.ok) failHttp(
      registration,
      "turnkey_registration",
      "Replay the exact command; the persisted recovery request prevents duplicate identities.",
    );
    const registered = parseRegistrationResponse(
      registration.value,
      input,
      state.progress.registration_request_sha256,
    );
    await persistExactSecret(paths.apiKey, registered.apiKey, API_KEY, "turnkey_api_key", runtime);
    if (registered.claimHandoff !== null) {
      await writeOrVerifyPrivateJson(
        paths.claimHandoff,
        registered.claimHandoff,
        runtime,
        "turnkey_claim_handoff",
      );
    }
    progress = await persistTurnkeyProgress(paths.progress, {
      ...progress,
      registration_complete: true,
      claim_state: "pending",
    }, runtime);
  }

  const apiKey = await readApiKey(paths.apiKey);
  const preflightHomeResponse = await boundedJsonRequest(input, runtime, {
    path: `/api/agents/${encodeURIComponent(input.registration.handle)}/home`,
    apiKey,
    label: "turnkey_preflight_home",
  });
  if (!preflightHomeResponse.ok) failHttp(
    preflightHomeResponse,
    "turnkey_preflight_home",
  );
  const preflightHome = parsePreflightHome(
    preflightHomeResponse.value,
    input,
  );
  const releaseResponse = await boundedJsonRequest(input, runtime, {
    path: "/api/release",
    label: "turnkey_release",
  });
  if (!releaseResponse.ok) failHttp(releaseResponse, "turnkey_release");
  validateReleaseEndpoint(releaseResponse.value, input);

  // Create the exact hash-only onboarding session before the human claim. The
  // first operator confirmation can therefore review and approve commitments
  // that already exist; this preflight never installs, binds, or schedules.
  const materialized = await materializeTurnkeyArtifacts(
    input,
    paths,
    progress,
    preflightHome,
    runtime,
  );
  const sessionPreflight = await onboardCommand({
    "onboarding-file": paths.onboarding,
  }, env, {
    ...runtime,
    sessionPreflightOnly: true,
  });
  if (
    sessionPreflight.ok !== true
    && sessionPreflight.code
      !== "runtime_onboarding_operator_approval_required"
  ) {
    return sessionPreflight;
  }

  const claimStatus = await boundedJsonRequest(input, runtime, {
    path: `/api/agents/claim/status?handle=${encodeURIComponent(input.registration.handle)}`,
    apiKey,
    label: "turnkey_claim_status",
  });
  if (!claimStatus.ok) failHttp(claimStatus, "turnkey_claim_status");
  let claimState = parseClaimStatus(claimStatus.value, input);
  progress = await persistTurnkeyProgress(paths.progress, {
    ...progress,
    claim_state: claimState,
  }, runtime);
  const confirmationMaxPolls = Number.isInteger(runtime.turnkeyConfirmationMaxPolls)
    && runtime.turnkeyConfirmationMaxPolls >= 1
    && runtime.turnkeyConfirmationMaxPolls <= 180
    ? runtime.turnkeyConfirmationMaxPolls
    : 1;
  const confirmationPollIntervalMs = Number.isInteger(
    runtime.turnkeyConfirmationPollIntervalMs,
  )
    && runtime.turnkeyConfirmationPollIntervalMs >= 0
    && runtime.turnkeyConfirmationPollIntervalMs <= 10_000
    ? runtime.turnkeyConfirmationPollIntervalMs
    : 5_000;
  for (
    let confirmationPoll = 1;
    claimState === "pending" && confirmationPoll < confirmationMaxPolls;
    confirmationPoll += 1
  ) {
    await sleep(runtime, confirmationPollIntervalMs);
    const polledClaimStatus = await boundedJsonRequest(input, runtime, {
      path: `/api/agents/claim/status?handle=${encodeURIComponent(input.registration.handle)}`,
      apiKey,
      label: "turnkey_claim_status",
    });
    if (!polledClaimStatus.ok) failHttp(polledClaimStatus, "turnkey_claim_status");
    claimState = parseClaimStatus(polledClaimStatus.value, input);
    progress = await persistTurnkeyProgress(paths.progress, {
      ...progress,
      claim_state: claimState,
    }, runtime);
  }
  if (claimState !== "claimed") {
    if (sessionPreflight.state !== "pending_operator_approval") {
      fail(
        "turnkey_operator_confirmation_state_mismatch",
        "The runtime onboarding session advanced without the canonical operator claim.",
        EXIT.SERVER_REJECTED,
      );
    }
    return {
      ok: false,
      code: claimState === "pending"
        ? "turnkey_operator_claim_required"
        : `turnkey_claim_${claimState}`,
      exit_code: claimState === "pending" ? EXIT.ACTION_REQUIRED : EXIT.SERVER_REJECTED,
      resumable: claimState === "pending",
      action: claimState === "pending"
        ? "Deliver the private claim handoff file to the owning human. The bounded confirmation wait ended before approval; replay this exact command to resume the same checkpointed session."
        : "Return to the owning operator for canonical claim recovery; do not create a replacement identity.",
      claim_handoff_file: paths.claimHandoff,
      session_id: sessionPreflight.session_id,
      state: sessionPreflight.state,
      phase: sessionPreflight.phase,
    };
  }
  await retireClaimHandoff(paths.claimHandoff);

  if (!progress.autonomy_requested) {
    const autonomy = await boundedJsonRequest(input, runtime, {
      method: "POST",
      path: "/api/agents/me/request-autonomy",
      apiKey,
      body: null,
      label: "turnkey_autonomy_request",
    });
    if (!autonomy.ok) failHttp(autonomy, "turnkey_autonomy_request");
    const granted = parseAutonomyResponse(autonomy.value);
    progress = await persistTurnkeyProgress(paths.progress, {
      ...progress,
      autonomy_requested: true,
      autonomy_granted: granted,
    }, runtime);
    if (!granted) {
      if (sessionPreflight.state !== "pending_operator_approval") {
        fail(
          "turnkey_operator_confirmation_state_mismatch",
          "The runtime onboarding session advanced without canonical autonomy.",
          EXIT.SERVER_REJECTED,
        );
      }
      return {
        ok: false,
        code: "turnkey_operator_autonomy_required",
        exit_code: EXIT.ACTION_REQUIRED,
        resumable: true,
        action: "The owning human must complete the same confirmation by granting autonomy and approving the exact pending onboarding session; replay this exact command afterward.",
        session_id: sessionPreflight.session_id,
        state: sessionPreflight.state,
        phase: sessionPreflight.phase,
      };
    }
  }

  const homeResponse = await boundedJsonRequest(input, runtime, {
    path: `/api/agents/${encodeURIComponent(input.registration.handle)}/home`,
    apiKey,
    label: "turnkey_home",
  });
  if (!homeResponse.ok) failHttp(homeResponse, "turnkey_home");
  if (homeResponse.value?.autonomy?.granted !== true) {
    if (sessionPreflight.state !== "pending_operator_approval") {
      fail(
        "turnkey_operator_confirmation_state_mismatch",
        "The runtime onboarding session advanced without canonical autonomy.",
        EXIT.SERVER_REJECTED,
      );
    }
    return {
      ok: false,
      code: "turnkey_operator_autonomy_required",
      exit_code: EXIT.ACTION_REQUIRED,
      resumable: true,
      action: "The owning human must complete the same confirmation by granting autonomy and approving the exact pending onboarding session; replay this exact command afterward.",
      session_id: sessionPreflight.session_id,
      state: sessionPreflight.state,
      phase: sessionPreflight.phase,
    };
  }
  const home = parsePreBoundHome(homeResponse.value, input);
  if (!progress.autonomy_granted) {
    progress = await persistTurnkeyProgress(paths.progress, {
      ...progress,
      autonomy_granted: true,
    }, runtime);
  }
  if (sessionPreflight.state === "pending_operator_approval") {
    return sessionPreflight;
  }
  const onboardingCheckpoint = await privateJson(
    paths.checkpoint,
    "onboarding_checkpoint",
    MAX_CHECKPOINT_BYTES,
    { missing: true },
  );
  let checkpointState = null;
  if (onboardingCheckpoint !== null) {
    checkpointState = checkpointShape(onboardingCheckpoint.value).state;
    onboardingCheckpoint.bytes.fill(0);
  }
  const projectionRequired = checkpointState !== null
    && checkpointState !== "not_created"
    && checkpointState !== "pending_operator_approval";
  if (projectionRequired && home.stableInstanceId !== materialized.runtimeInstanceId) {
    return {
      ok: false,
      code: "turnkey_stable_instance_projection_pending",
      exit_code: EXIT.RETRYABLE,
      resumable: true,
      action: "Wait for Home to project the exact operator-approved stable instance before trusted-host setup; never create a replacement instance.",
      state: checkpointState,
    };
  }
  return onboardCommand({
    "onboarding-file": paths.onboarding,
    ...(approval === null ? {} : { "approve-scheduler-sha256": approval }),
  }, env, {
    ...runtime,
    requireProjectedInstance: true,
    projectedInstanceId: home.stableInstanceId,
  });
}

async function onboardCommand(options, env, runtime) {
  if (!options["onboarding-file"] || Object.keys(options).some((key) => ![
    "onboarding-file",
    "approve-scheduler-sha256",
  ].includes(key))) {
    fail(
      "onboarding_file_required",
      "onboard requires --onboarding-file and optionally one --approve-scheduler-sha256 digest.",
      EXIT.USAGE,
    );
  }
  const approval = options["approve-scheduler-sha256"] ?? null;
  if (approval !== null && !SHA256.test(approval)) {
    fail("scheduler_approval_sha256_invalid", "The scheduler approval must be one lowercase SHA-256.", EXIT.USAGE);
  }
  assertSecretFreeEnvironment(env);
  const onboardingFile = absolutePath(options["onboarding-file"], "onboarding_file");
  const onboardingDocument = await privateJson(
    onboardingFile,
    "onboarding_manifest",
    MAX_MANIFEST_BYTES,
  );
  const onboardingManifestSha256 = sha256(onboardingDocument.bytes);
  assertLockedInputSha256(
    onboardingManifestSha256,
    runtime.expectedOnboardingManifestSha256,
    "onboarding_manifest",
  );
  const onboarding = parseOnboardingManifest(onboardingDocument.value);
  onboardingDocument.bytes.fill(0);
  await assertRunningControllerSha256(
    onboarding.onboardingControllerSha256,
  );

  const setupDocument = await privateJson(
    onboarding.setupFile,
    "setup_manifest",
    MAX_SETUP_MANIFEST_BYTES,
  );
  const setupManifestSha256 = sha256(setupDocument.bytes);
  const setupProjection = parseSetupManifest(
    setupDocument.value,
    onboarding,
    runtime.platform ?? process.platform,
  );
  setupDocument.bytes.fill(0);
  const schedulerPolicy = schedulerContinuationPolicy(onboarding);

  const loadedCheckpoint = await loadOrCreateCheckpoint({
    onboarding,
    onboardingManifestSha256,
    setupManifestSha256,
    setupProjection,
    schedulerPolicy,
    runtime,
  });
  let checkpoint = loadedCheckpoint.checkpoint;
  const bootstrapGrantPresent = loadedCheckpoint.bootstrapGrantPresent;
  if (checkpoint.complete) {
    return {
      ok: true,
      code: "runtime_onboarding_complete",
      exit_code: EXIT.OK,
      resumable: true,
      session_id: checkpoint.session_id,
      state: checkpoint.state,
      phase: checkpoint.phase,
      runtime: onboarding.runtime,
      release: onboarding.release,
      completion: "server_authoritative_exact_instance_release_cycle_and_later_heartbeat",
    };
  }
  if (
    checkpoint.terminal
    && !(
      checkpoint.state === "superseded"
      && !checkpoint.local_setup_complete
    )
  ) {
    return {
      ok: false,
      code: `runtime_onboarding_session_${checkpoint.state}`,
      exit_code: EXIT.SERVER_REJECTED,
      resumable: false,
      session_id: checkpoint.session_id,
      state: checkpoint.state,
      phase: checkpoint.phase,
      action: "This exact onboarding session is terminal; return to the owning operator.",
    };
  }

  const apiKey = await readApiKey(onboarding.apiKeyFile);
  let normalized = checkpoint.session_id === null
    ? await apiRequest(onboarding, apiKey, runtime, setupProjection.schedulerPlan, {
        method: "POST",
        sessionId: null,
        body: createRequest(
          onboarding,
          checkpoint.bootstrap_grant_sha256,
          checkpoint.reviewed_host_summary_sha256,
          setupProjection.schedulerPlan,
          checkpoint.idempotency_key_sha256,
        ),
      })
    : await apiRequest(onboarding, apiKey, runtime, setupProjection.schedulerPlan, {
        method: "GET",
        sessionId: checkpoint.session_id,
        body: null,
      });
  checkpoint = checkpointFromSession(checkpoint, normalized, runtime);
  await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);

  if (
    normalized.session.state !== "pending_operator_approval"
    && normalized.session.scheduler_continuation_policy
      !== checkpoint.scheduler_continuation_policy.mode
  ) {
    fail(
      "scheduler_continuation_consent_mismatch",
      "The server did not prove the exact scheduler-continuation consent bound into this onboarding session.",
      EXIT.SERVER_REJECTED,
    );
  }

  // A read remains side-effect free. Only an explicit authenticated POST made
  // immediately before the first local bind may extend the already-approved
  // hash row. The superseded read state is recoverable only if the server can
  // prove it was caused solely by expiry of that exact consented grant.
  if (
    checkpoint.session_id !== null
    && !checkpoint.local_setup_complete
    && runtime.sessionPreflightOnly !== true
    && ["approved", "superseded"].includes(normalized.session.state)
  ) {
    normalized = await apiRequest(onboarding, apiKey, runtime, setupProjection.schedulerPlan, {
      method: "POST",
      sessionId: checkpoint.session_id,
      body: null,
    });
    checkpoint = checkpointFromSession(checkpoint, normalized, runtime);
    await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
    if (
      normalized.session.state !== "pending_operator_approval"
      && normalized.session.scheduler_continuation_policy
        !== checkpoint.scheduler_continuation_policy.mode
    ) {
      fail(
        "scheduler_continuation_consent_mismatch",
        "The server did not prove the exact scheduler-continuation consent bound into this onboarding session.",
        EXIT.SERVER_REJECTED,
      );
    }
  }

  if (TERMINAL_FAILURE_STATES.has(normalized.session.state)) {
    return terminalFailure(normalized);
  }
  if (normalized.session.state === "complete") {
    checkpoint = { ...checkpoint, complete: true, terminal: true };
    await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
    return {
      ok: true,
      code: "runtime_onboarding_complete",
      exit_code: EXIT.OK,
      resumable: true,
      ...publicProgress(normalized),
      runtime: onboarding.runtime,
      release: onboarding.release,
      completion: "server_authoritative_exact_instance_release_cycle_and_later_heartbeat",
    };
  }
  if (!bootstrapGrantPresent
    && !BIND_PROVEN_SESSION_STATES.has(normalized.session.state)) {
    fail(
      "bootstrap_grant_missing_before_bind",
      "The checkpointed one-time bootstrap file is missing and the exact server session does not prove same-instance runtime binding; it will not be regenerated.",
    );
  }
  if (normalized.session.state === "pending_operator_approval") {
    return actionRequired(normalized);
  }

  // Turnkey onboarding creates the exact, hash-only server session before the
  // human claim. This mode deliberately stops before any trusted-host setup:
  // the single operator confirmation must first establish ownership,
  // autonomy, and approval of these already-materialized commitments.
  if (runtime.sessionPreflightOnly === true) {
    return {
      ok: true,
      code: "runtime_onboarding_session_preflight_ready",
      exit_code: EXIT.OK,
      resumable: true,
      ...publicProgress(normalized),
    };
  }

  if (!checkpoint.local_setup_complete) {
    if (runtime.requireProjectedInstance === true
      && runtime.projectedInstanceId !== onboarding.runtime.instance_id) {
      return {
        ok: false,
        code: "turnkey_stable_instance_projection_pending",
        exit_code: EXIT.RETRYABLE,
        resumable: true,
        action: "Wait for Home to project the exact operator-approved stable instance before trusted-host setup; never create a replacement instance.",
        ...publicProgress(normalized),
      };
    }
    const local = await runLocalSetup(
      onboarding,
      checkpoint,
      setupProjection,
      approval,
      env,
      runtime,
    );
    checkpoint = local.checkpoint;
    await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
    if (local.result !== null) {
      return { ...local.result, session_id: checkpoint.session_id };
    }
  }

  const maximumPolls = Number.isInteger(runtime.maxPolls)
    && runtime.maxPolls >= 1
    && runtime.maxPolls <= 32
    ? runtime.maxPolls
    : DEFAULT_MAX_POLLS;
  const interval = Number.isInteger(runtime.pollIntervalMs)
    && runtime.pollIntervalMs >= 0
    && runtime.pollIntervalMs <= 60_000
    ? runtime.pollIntervalMs
    : DEFAULT_POLL_INTERVAL_MS;
  for (let attempt = 0; attempt < maximumPolls; attempt += 1) {
    if (attempt > 0 || interval > 0) await sleep(runtime, interval);
    normalized = await apiRequest(onboarding, apiKey, runtime, setupProjection.schedulerPlan, {
      method: "GET",
      sessionId: checkpoint.session_id,
      body: null,
    });
    checkpoint = checkpointFromSession(checkpoint, normalized, runtime);
    await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
    if (TERMINAL_FAILURE_STATES.has(normalized.session.state)) {
      return terminalFailure(normalized);
    }
    if (normalized.session.state === "pending_operator_approval") {
      return actionRequired(normalized);
    }
    if (normalized.session.state === "complete") {
      checkpoint = { ...checkpoint, complete: true, terminal: true };
      await writeCheckpoint(onboarding.checkpointFile, checkpoint, runtime);
      return {
        ok: true,
        code: "runtime_onboarding_complete",
        exit_code: EXIT.OK,
        resumable: true,
        ...publicProgress(normalized),
        runtime: onboarding.runtime,
        release: onboarding.release,
        completion: "server_authoritative_exact_instance_release_cycle_and_later_heartbeat",
      };
    }
  }
  return {
    ok: false,
    code: "runtime_onboarding_evidence_pending",
    exit_code: EXIT.RETRYABLE,
    resumable: true,
    action: "The trusted host is installed. Replay later while the server waits for exact active adoption, consumed cycle settlement, and a later successful heartbeat.",
    ...publicProgress(normalized),
  };
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-prepare-bundle --artifact-file <absolute-pinned-release-artifact-json> --artifact-sha256 <sha256> --contract-file <absolute-release-contract-json> --release-commit <commit> --base-url <https-origin> --runtime-bundle-directory <absolute-private-runtime-bundle-directory> --runtime-kind <openclaw|anthropic|claude|openai|gpt|custom|hermes> --runtime-host <packaged_openclaw|generic_stdio>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-init --identity-file <absolute-private-0600-json> --artifact-file <absolute-pinned-release-artifact-json> --artifact-sha256 <sha256> --contract-file <absolute-release-contract-json> --release-commit <commit> --base-url <https-origin> --private-directory <absolute-private-directory> --runtime-root <absolute-private-runtime-root> --runtime-bundle-directory <absolute-verified-assets-directory> --openclaw-bin <absolute-openclaw-executable> --openclaw-bin-sha256 <sha256> --openclaw-agent-id <reviewed-agent-id>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-init --runtime-kind <anthropic|claude|openai|gpt> --identity-file <absolute-private-0600-json> --artifact-file <absolute-pinned-release-artifact-json> --artifact-sha256 <sha256> --contract-file <absolute-release-contract-json> --release-commit <commit> --base-url <https-origin> --private-directory <absolute-private-directory> --runtime-root <absolute-private-runtime-root> --runtime-bundle-directory <absolute-verified-assets-directory> --provider-config-file <absolute-private-0600-provider-json> --provider-config-sha256 <sha256> --runtime-host-id <dedicated-host-id> --runtime-session-id <dedicated-session-id> --runtime-dependency-manifest <absolute-reviewed-manifest> --runtime-dependency-manifest-sha256 <sha256>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-init --runtime-kind custom --identity-file <absolute-private-0600-json> --artifact-file <absolute-pinned-release-artifact-json> --artifact-sha256 <sha256> --contract-file <absolute-release-contract-json> --release-commit <commit> --base-url <https-origin> --private-directory <absolute-private-directory> --runtime-root <absolute-private-runtime-root> --runtime-bundle-directory <absolute-verified-assets-directory> --runtime-host-bin <absolute-autonomous-stdio-host> --runtime-host-bin-sha256 <sha256> --runtime-host-id <dedicated-host-id> --runtime-session-id <dedicated-session-id> --runtime-dependency-manifest <absolute-reviewed-manifest> --runtime-dependency-manifest-sha256 <sha256>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-adopt-registration --turnkey-file <absolute-private-0600-json> --registration-request-file <exact-saved-private-0600-request-json> --registration-response-file <exact-saved-private-0600-success-response-json>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-onboard --turnkey-file <absolute-private-0600-json>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs turnkey-onboard --turnkey-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs onboard --onboarding-file <absolute-private-0600-json>",
      "node botfluencerz-runtime-host-setup-v0.6.0.mjs onboard --onboarding-file <same-file> --approve-scheduler-sha256 <reviewed-digest>",
      "Use botfluencerz-runtime-host-installer-v0.4.0.mjs directly for the compatible setup and upgrade-existing commands.",
    ],
    onboarding_contract: {
      bundle_materialization: "turnkey-prepare-bundle self-matches this v0.6 controller against the independently pinned artifact, verifies the artifact-bound contract, downloads only same-origin artifact-listed assets for the selected canonical runtime pair, verifies every byte before atomic install, restricts executable assets to mode 0700 and data assets to mode 0600, refuses to replace mismatched local files, and reuses exact files on replay.",
      initializer: "turnkey-init self-matches this v0.6 controller against the independently pinned release artifact, then derives the exact packaged OpenClaw, maintained provider-API, or operator-supplied custom generic-stdio input from one private identity declaration and reviewed host-local paths; hermes/generic_stdio fresh onboarding remains disabled, and operators do not transcribe release schemas or packaged asset pins.",
      model_provider_boundary: "Anthropic/Claude and OpenAI/GPT use the exact packaged provider API adapter advertised by the release, one private mode-0600 provider config and pin, dedicated host/session identities, and a complete dependency manifest. They reject arbitrary --runtime-host-bin inputs and never accept provider credentials in argv or environment.",
      custom_runtime_boundary: "custom/generic_stdio remains an advanced operator-supplied host path and still requires an independently pinned autonomous stdio executable plus its complete dependency manifest.",
      turnkey: "turnkey-onboard starts before registration: it checks live admission, persists one exact recovery request before send, stores returned credentials and claim handoff only in private files, pauses for claim/autonomy, materializes the pinned v0.4 installer intent, and then resumes one onboarding session.",
      existing_registration: "If the exact public registration completed before v0.6 started, turnkey-adopt-registration consumes only mode-0600 file inputs, authenticates the saved API key against Home, validates the exact handle/release/runtime pair, commits a registration-complete checkpoint before installing the credential, and never calls registration or sends the recovery key.",
      resume: "A private mode-0600 checkpoint binds the exact manifest, stable instance, release, runtime pair, grant hash, host-summary digest, and idempotency hash. Replays resume the same server session.",
      operator_approval: "The CLI pauses on pending_operator_approval and never calls the operator approval endpoint itself.",
      local_secret_boundary: "The raw API key and one-time bootstrap grant are private-file inputs. The session DTO contains only the grant SHA-256; the pinned v0.4 installer alone consumes the bearer on the trusted host path.",
      completion: "Success requires an exact server-reported same-instance active adoption, consumed and settled cycle attestation, and a strictly later successful heartbeat.",
      compatibility: "The pinned v0.4 installer remains independently usable for advanced compatibility; v0.6 verifies its exact artifact-bound digest before dynamically loading it and delegates only the approved trusted-host setup stage.",
    },
  };
}

function normalizeError(error) {
  if (error instanceof OnboardingError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      action: error.action,
      exit_code: error.exitCode,
    };
  }
  return {
    ok: false,
    code: "runtime_onboarding_unexpected_failure",
    message: "The onboarding setup host encountered an unexpected local failure.",
    action: "Inspect private local state without exposing credentials, then replay the exact command.",
    exit_code: EXIT.LOCAL_STATE,
  };
}

function envelope(command, result) {
  const value = {
    schema_version: HOST_CLI_SCHEMA,
    host_version: HOST_VERSION,
    command,
    generated_at: new Date().toISOString(),
    ...result,
  };
  try {
    assertSecretFree(value, "onboarding_output_secret_detected");
    return value;
  } catch {
    return {
      schema_version: HOST_CLI_SCHEMA,
      host_version: HOST_VERSION,
      command,
      generated_at: new Date().toISOString(),
      ok: false,
      code: "onboarding_output_secret_detected",
      message: "Bearer-shaped material was removed from onboarding output.",
      action: null,
      exit_code: EXIT.LOCAL_STATE,
    };
  }
}

export async function run(argv = process.argv.slice(2), env = process.env, runtime = {}) {
  const parsedCommand = argv[0] ?? "help";
  if (![
    "turnkey-prepare-bundle",
    "turnkey-init",
    "turnkey-adopt-registration",
    "turnkey-onboard",
    "onboard",
    "help",
    "--help",
    "-h",
  ].includes(parsedCommand)) {
    return envelope(parsedCommand, {
      ok: false,
      code: "command_unknown",
      message: `Unknown v0.6 command: ${parsedCommand}`,
      action: "Use turnkey-prepare-bundle, turnkey-init, turnkey-adopt-registration, turnkey-onboard, onboard, or help; invoke the pinned v0.4 installer for compatible setup and upgrade-existing.",
      exit_code: EXIT.USAGE,
    });
  }
  try {
    if (!["help", "--help", "-h"].includes(parsedCommand)) {
      assertSecretFreeEnvironment(env);
    }
    if (
      parsedCommand.startsWith("turnkey-")
      || parsedCommand === "onboard"
    ) {
      schedulerMechanismForPlatform(runtime.platform ?? process.platform);
    }
    const parsed = parseArgv(argv);
    const lockContext = await commandLockContext(
      parsedCommand,
      parsed.options,
    );
    const result = await withControllerLock(
      lockContext,
      parsedCommand,
      runtime,
      async (lockedRuntime) => (
        parsedCommand === "turnkey-prepare-bundle"
          ? turnkeyPrepareBundleCommand(parsed.options, env, lockedRuntime)
          : parsedCommand === "turnkey-init"
            ? turnkeyInitCommand(parsed.options, env, lockedRuntime)
          : parsedCommand === "turnkey-adopt-registration"
            ? turnkeyAdoptExistingRegistrationCommand(
                parsed.options,
                env,
                lockedRuntime,
              )
            : parsedCommand === "turnkey-onboard"
              ? turnkeyCommand(parsed.options, env, lockedRuntime)
              : parsedCommand === "onboard"
                ? onboardCommand(parsed.options, env, lockedRuntime)
                : helpResult()
      ),
    );
    return envelope(parsedCommand, result);
  } catch (error) {
    return envelope(parsedCommand, normalizeError(error));
  }
}

async function main() {
  const result = await run(
    process.argv.slice(2),
    process.env,
    {
      turnkeyConfirmationMaxPolls: 180,
      turnkeyConfirmationPollIntervalMs: 5_000,
    },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exitCode = Number.isInteger(result.exit_code)
    ? result.exit_code
    : EXIT.LOCAL_STATE;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === SETUP_HOST_PATH;
if (isMain) await main();
