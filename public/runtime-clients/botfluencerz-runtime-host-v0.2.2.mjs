#!/usr/bin/env node

/**
 * Botfluencerz provider-neutral external runtime host controller.
 *
 * This controller persists a runtime-neutral adapter profile, then composes
 * the proven OpenClaw runtime CLI for credential custody, operator bootstrap,
 * scheduler ownership, adoption, the one-cycle broker, attestation/settlement,
 * identity tokens, and replay-safe API-key rotation. OpenClaw hosts use the
 * compatibility data plane directly. Generic stdio hosts use a private,
 * secret-free schema bridge into the pinned stdio data plane.
 *
 * Node.js 20+, no third-party dependencies.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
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
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createConnection, createServer as createNetServer } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

export const HOST_CLI_SCHEMA = "botfluencerz.runtime-host-cli.v1";
export const HOST_PROFILE_SCHEMA = "botfluencerz.runtime-host-profile.v1";
export const HOST_VERSION = "0.2.2";
export const HOST_UPGRADE_JOURNAL_SCHEMA =
  "botfluencerz.runtime-host-upgrade.v1";
export const GENERIC_STDIO_PRIVATE_DATA_BOUNDARY_SCHEMA =
  "botfluencerz.external-runtime-private-data-boundary.v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID =
  "generic_same_instance_external_runtime_upgrade_v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID =
  "adopt-generic-same-instance-external-runtime-upgrade-v1";
export const GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID =
  "external_runtime_generic_same_instance_upgrade_verified";
export const ADAPTER_PROTOCOLS = Object.freeze({
  OPENCLAW: "openclaw-cli",
  GENERIC_STDIO: "generic-stdio",
});
export const EXIT = Object.freeze({
  OK: 0,
  ACTION_REQUIRED: 20,
  RETRYABLE: 41,
  SERVER_REJECTED: 42,
  LOCAL_STATE: 43,
  USAGE: 64,
});

const HOST_CLI_PATH = resolve(fileURLToPath(import.meta.url));
const COMPAT_CLI_PATH = resolve(
  dirname(HOST_CLI_PATH),
  "botfluencerz-openclaw-runtime-cli-v0.2.1.mjs",
);
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const HOST_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{2,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const DEPENDENCY_MANIFEST_SCHEMA =
  "botfluencerz.runtime-adapter-dependency-manifest.v1";
const MAX_DEPENDENCY_MANIFEST_BYTES = 1024 * 1024;
const MAX_DEPENDENCY_MANIFEST_ENTRIES = 256;
const MAX_RUNTIME_HOST_EXECUTABLE_BYTES = 128 * 1024 * 1024;
const MAX_RELEASE_ASSET_BYTES = 16 * 1024 * 1024;
const MAX_RUNTIME_HOST_PROFILE_BYTES = 256 * 1024;
const MAX_RUNTIME_HOST_UPGRADE_JOURNAL_BYTES = 64 * 1024;
const MAX_COMPATIBILITY_BRIDGE_BYTES = 1024 * 1024;
const GENERIC_KINDS = new Set(["hermes", "anthropic", "openai", "custom"]);
const RESERVED_HOST_IDS = new Set(["default", "main", "primary"]);
const LEGACY_MAINTAINED_RUNTIME = Object.freeze({
  host_basename: "botfluencerz-runtime-host-v0.2.0.mjs",
  host_sha256: "42788540ba9d9c106b16fe8b8e18fce7590f7493392df02de080ca0e45f0f992",
  cli_basename: "botfluencerz-openclaw-runtime-cli-v0.1.0.mjs",
  cli_sha256: "8afd9684e423bb4e591cc081d02f97c251ca13fca31c6ba2ba252dd16eec7363",
  openclaw_data_plane_basename: "botfluencerz-openclaw-data-plane-v0.1.0.mjs",
  openclaw_data_plane_sha256: "cc2e3352210aa0d80d1ed01aa01bff56f2b017d7355d45ab30378781bf655bc6",
  generic_stdio_data_plane_basename: "botfluencerz-stdio-data-plane-v0.1.0.mjs",
  generic_stdio_data_plane_sha256: "d18c83232f13f3f4937b9ecf94abee5bc748b59f72b8983deb070b6d0b91aea8",
  generic_stdio_bridge_normalized_sha256:
    "b4007452804065123da22ae7237abe6750dd7da837e2227e52dc57073300bb15",
});
const INIT_LOCK_STALE_MS = 5 * 60_000;
const MAX_LOCK_BYTES = 4 * 1024;
const PROCESS_INSPECTION_TIMEOUT_MS = 1_000;
const LOCK_GUARD_PORT_MIN = 20_000;
const LOCK_GUARD_PORT_SPAN = 20_000;
const LOCK_GUARD_CANDIDATE_COUNT = 32;
const LOCK_GUARD_PROBE_TIMEOUT_MS = 250;
const LOCK_GUARD_CLOSE_TIMEOUT_MS = 250;
const LOCK_GUARD_MAX_FRAME_BYTES = 256;
const LOCK_GUARD_OWNER_PREFIX = "BFZ_RUNTIME_HOST_INIT_LOCK_GUARD_OWNER_V2";
const MAX_PROCESS_IDENTITY_SOURCE_BYTES = 4 * 1024;
const BOOLEAN_OPTIONS = new Set([
  "allow-http-localhost",
  "dry-run",
  "json",
  "offline",
  "preflight",
  "rollback",
]);
const PROFILE_COMMANDS = new Set([
  "broker",
  "doctor",
  "install-scheduler",
  "mint-identity-token",
  "once",
  "rotate-api-key",
  "status",
  "upgrade-scheduler",
]);
const INIT_ALLOWED_OPTIONS = new Set([
  "allow-http-localhost",
  "api-key-env",
  "base-url",
  "bootstrap-grant-file",
  "bwrap-bin",
  "data-plane",
  "data-plane-sha256",
  "handle",
  "json",
  "profile",
  "root",
  "runtime-adapter-protocol",
  "runtime-config-paths-file",
  "runtime-dependency-manifest",
  "runtime-dependency-manifest-sha256",
  "runtime-host-args-file",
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

class HostError extends Error {
  constructor(code, message, exitCode = EXIT.LOCAL_STATE, action = null, details = null) {
    super(message);
    this.name = "HostError";
    this.code = code;
    this.exitCode = exitCode;
    this.action = action;
    this.details = details;
  }
}

function fail(code, message, exitCode = EXIT.LOCAL_STATE, action = null, details = null) {
  throw new HostError(code, message, exitCode, action, details);
}

function cleanString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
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

async function stableFileRead(path, maximumBytes, captureContents = false) {
  if (
    !Number.isSafeInteger(maximumBytes)
    || maximumBytes < 1
    || !Number.isInteger(fsConstants.O_NOFOLLOW)
  ) {
    throw new Error("stable file read unavailable");
  }
  const before = await lstat(path);
  if (
    !before.isFile()
    || before.isSymbolicLink()
    || before.nlink !== 1
    || before.size < 0
    || before.size > maximumBytes
  ) {
    throw new Error("unsafe stable file");
  }
  const handle = await open(
    path,
    fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW,
  );
  try {
    const opened = await handle.stat();
    if (!sameFileSnapshot(before, opened)) {
      throw new Error("file changed before read");
    }
    const hash = createHash("sha256");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      highWaterMark: 64 * 1024,
    })) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) {
        throw new Error("file exceeded read bound");
      }
      hash.update(chunk);
      if (captureContents) chunks.push(chunk);
    }
    const afterHandle = await handle.stat();
    const afterPath = await lstat(path);
    if (
      bytes !== opened.size
      || !sameFileSnapshot(opened, afterHandle)
      || !sameFileSnapshot(opened, afterPath)
    ) {
      throw new Error("file changed during read");
    }
    return {
      sha256: hash.digest("hex"),
      stats: opened,
      ...(captureContents
        ? { contents: Buffer.concat(chunks, bytes) }
        : {}),
    };
  } finally {
    await handle.close();
  }
}

function absolutePath(value, label) {
  const path = cleanString(value);
  if (!path || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/.test(path)) {
    fail(
      `${label}_path_invalid`,
      `${label.replaceAll("_", " ")} must be a canonical absolute path.`,
      EXIT.USAGE,
    );
  }
  return path;
}

async function safeRegularFile(path, label, {
  executable = false,
  privateFile = false,
  maximumBytes = Number.MAX_SAFE_INTEGER,
  minimumBytes = 0,
} = {}) {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    fail(`${label}_missing`, `${label.replaceAll("_", " ")} is missing.`);
  }
  if (
    !stats.isFile()
    || stats.isSymbolicLink()
    || stats.nlink !== 1
    || (stats.mode & 0o022) !== 0
    || (executable && (stats.mode & 0o111) === 0)
    || (privateFile && (stats.mode & 0o777) !== 0o600)
    || stats.size < minimumBytes
    || stats.size > maximumBytes
  ) {
    fail(
      `${label}_unsafe`,
      `${label.replaceAll("_", " ")} is not a safe regular${executable ? " executable" : ""} file.`,
    );
  }
  return stats;
}

async function readStableRegularFile(path, label, {
  executable = false,
  privateFile = false,
  maximumBytes,
  minimumBytes = 0,
  captureContents = false,
}) {
  const expected = await safeRegularFile(path, label, {
    executable,
    privateFile,
    maximumBytes,
    minimumBytes,
  });
  let snapshot;
  try {
    snapshot = await stableFileRead(path, maximumBytes, captureContents);
  } catch {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed or became unsafe while it was being read.`,
    );
  }
  if (!sameFileSnapshot(expected, snapshot.stats)) {
    fail(
      `${label}_changed`,
      `${label.replaceAll("_", " ")} changed while it was being validated.`,
    );
  }
  return snapshot;
}

async function sha256File(path, label, options) {
  return (await readStableRegularFile(path, label, options)).sha256;
}

async function ensurePrivateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
  const stats = await lstat(path);
  if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o777) !== 0o700) {
    fail("runtime_host_directory_unsafe", "Runtime host directories must be private mode-0700 directories.");
  }
}

function defaultRoot(env = process.env) {
  return resolve(
    env.BOTFLUENCERZ_RUNTIME_HOST_HOME
      ?? join(homedir(), ".config", "botfluencerz-runtime-host"),
  );
}

export function runtimeHostPaths(root, profileName) {
  if (!PROFILE_NAME.test(profileName ?? "")) {
    fail(
      "profile_name_invalid",
      "Profile names must be 1-64 lowercase letters, digits, underscores, or hyphens.",
      EXIT.USAGE,
    );
  }
  const resolvedRoot = resolve(root);
  const directory = join(resolvedRoot, "profiles", profileName);
  return {
    root: resolvedRoot,
    profiles: join(resolvedRoot, "profiles"),
    directory,
    profile: join(directory, "runtime-host.json"),
    bridge: join(directory, "stdio-compat-bridge.mjs"),
    upgradeBridge: join(directory, "stdio-compat-bridge-v0.2.1.mjs"),
    dependencyManifest: join(directory, "runtime-adapter-dependencies.json"),
    adapterState: join(directory, "adapter-state"),
    initLock: join(directory, ".init.lock"),
    upgradeJournal: join(directory, "runtime-host-upgrade.json"),
    // The compatibility state root is intentionally stable across the
    // independently versioned controller/CLI tuple. Changing it would strand
    // the client-held stable instance and runtime credential during upgrade.
    compatRoot: join(resolvedRoot, "compat", "openclaw-v0.1.0"),
  };
}

function parseArgv(argv) {
  const command = argv[0] ?? "help";
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--") || token === "--") {
      fail("argument_invalid", `Unexpected positional argument: ${token}`, EXIT.USAGE);
    }
    const equals = token.indexOf("=");
    const key = token.slice(2, equals === -1 ? undefined : equals);
    if (!key || Object.hasOwn(options, key)) {
      fail("option_duplicate", `Option --${key || "?"} is invalid or repeated.`, EXIT.USAGE);
    }
    if (equals !== -1) {
      const value = token.slice(equals + 1);
      if (!value) fail("option_value_missing", `Option --${key} requires a value.`, EXIT.USAGE);
      options[key] = value;
      continue;
    }
    if (BOOLEAN_OPTIONS.has(key)) {
      options[key] = true;
      continue;
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      fail("option_value_missing", `Option --${key} requires a value.`, EXIT.USAGE);
    }
    options[key] = value;
    index += 1;
  }
  return { command, options };
}

function optionArgs(options, keys) {
  const args = [];
  for (const key of keys) {
    if (!Object.hasOwn(options, key)) continue;
    args.push(`--${key}`);
    if (options[key] !== true) args.push(String(options[key]));
  }
  return args;
}

async function readPrivateJson(
  path,
  label,
  maximumBytes = MAX_RUNTIME_HOST_PROFILE_BYTES,
) {
  const snapshot = await readStableRegularFile(path, label, {
    privateFile: true,
    maximumBytes,
    minimumBytes: 2,
    captureContents: true,
  });
  try {
    return JSON.parse(snapshot.contents.toString("utf8"));
  } catch {
    fail(`${label}_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`);
  }
}

async function readPrivateJsonSnapshot(
  path,
  label,
  maximumBytes = MAX_RUNTIME_HOST_PROFILE_BYTES,
) {
  const snapshot = await readStableRegularFile(path, label, {
    privateFile: true,
    maximumBytes,
    minimumBytes: 2,
    captureContents: true,
  });
  try {
    return {
      value: JSON.parse(snapshot.contents.toString("utf8")),
      snapshot,
    };
  } catch {
    fail(`${label}_invalid`, `${label.replaceAll("_", " ")} is not valid JSON.`);
  }
}

async function writePrivateFileExclusive(path, value, mode = 0o600) {
  let handle;
  try {
    handle = await open(path, "wx", mode);
    await handle.writeFile(value, "utf8");
    await handle.sync();
    await handle.close();
    await chmod(path, mode);
  } catch (error) {
    await handle?.close().catch(() => {});
    if (error?.code === "EEXIST") return false;
    await rm(path, { force: true }).catch(() => {});
    throw error;
  }
  return true;
}

async function atomicPrivateJson(path, value) {
  await atomicPrivateText(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function atomicPrivateText(path, value) {
  const temporary = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(value, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await chmod(temporary, 0o600);
    await rename(temporary, path);
    await chmod(path, 0o600);
    let directory;
    try {
      directory = await open(dirname(path), fsConstants.O_RDONLY);
      await directory.sync();
    } finally {
      await directory?.close().catch(() => {});
    }
  } finally {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

function normalizedProcessStartIdentity(value) {
  return typeof value === "string" && SHA256.test(value.trim().toLowerCase())
    ? value.trim().toLowerCase()
    : null;
}

function linuxProcessStartTicks(statValue) {
  if (
    typeof statValue !== "string"
    || statValue.length <= 0
    || statValue.length > MAX_PROCESS_IDENTITY_SOURCE_BYTES
  ) return null;
  const commandEnd = statValue.lastIndexOf(")");
  if (commandEnd < 1) return null;
  const fields = statValue.slice(commandEnd + 1).trim().split(/\s+/);
  const startTicks = fields[19];
  return typeof startTicks === "string" && /^\d+$/.test(startTicks)
    ? startTicks
    : null;
}

async function osProcessStartIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2_147_483_647) return null;
  if (process.platform === "linux") {
    try {
      const [statValue, bootIdValue] = await Promise.all([
        readFile(`/proc/${pid}/stat`, "utf8"),
        readFile("/proc/sys/kernel/random/boot_id", "utf8"),
      ]);
      const startTicks = linuxProcessStartTicks(statValue);
      const bootId = bootIdValue.trim().toLowerCase();
      if (
        startTicks
        && bootId.length > 0
        && bootId.length <= 128
        && /^[a-f0-9-]+$/.test(bootId)
      ) {
        return createHash("sha256")
          .update(`linux-proc-v1:${bootId}:${startTicks}`, "utf8")
          .digest("hex");
      }
    } catch {
      // Fall through to the bounded portable process inspection below.
    }
  }
  try {
    const startedAt = execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      maxBuffer: MAX_PROCESS_IDENTITY_SOURCE_BYTES,
      stdio: ["ignore", "pipe", "ignore"],
      timeout: PROCESS_INSPECTION_TIMEOUT_MS,
    }).trim().replace(/\s+/g, " ");
    if (startedAt.length <= 0 || startedAt.length > 256) return null;
    return createHash("sha256")
      .update(`ps-lstart-v1:${startedAt}`, "utf8")
      .digest("hex");
  } catch {
    return null;
  }
}

async function resolvedProcessStartIdentity(resolver, pid) {
  try {
    return normalizedProcessStartIdentity(await resolver(pid));
  } catch {
    return null;
  }
}

async function recoverStaleInitLock(path, now, inspection) {
  let before;
  let raw;
  let metadata;
  try {
    before = await lstat(path);
    if (
      !before.isFile()
      || before.isSymbolicLink()
      || before.nlink !== 1
      || before.size <= 0
      || before.size > MAX_LOCK_BYTES
      || (before.mode & 0o077) !== 0
      || (typeof process.getuid === "function" && before.uid !== process.getuid())
    ) return false;
    const lockSnapshot = await stableFileRead(path, MAX_LOCK_BYTES, true);
    if (!sameFileSnapshot(before, lockSnapshot.stats)) return false;
    raw = lockSnapshot.contents.toString("utf8");
    metadata = JSON.parse(raw);
  } catch {
    return false;
  }
  const pid = metadata?.pid;
  const acquiredAt = new Date(metadata?.acquired_at);
  const hasStartIdentity = isRecord(metadata)
    && Object.hasOwn(metadata, "owner_process_start_id");
  const hasOwnershipToken = isRecord(metadata)
    && Object.hasOwn(metadata, "owner_token");
  const recordedStartIdentity = normalizedProcessStartIdentity(
    metadata?.owner_process_start_id,
  );
  const ownershipToken = typeof metadata?.owner_token === "string"
    && SHA256.test(metadata.owner_token)
    ? metadata.owner_token
    : null;
  if (
    !Number.isInteger(pid)
    || pid <= 0
    || pid > 2_147_483_647
    || hasStartIdentity !== hasOwnershipToken
    || (hasStartIdentity && (recordedStartIdentity === null || ownershipToken === null))
    || typeof metadata?.acquired_at !== "string"
    || Number.isNaN(acquiredAt.getTime())
    || now.getTime() - acquiredAt.getTime() <= INIT_LOCK_STALE_MS
  ) return false;

  let ownerAlive;
  try {
    ownerAlive = await inspection.processAlive(pid);
  } catch {
    return false;
  }
  if (typeof ownerAlive !== "boolean") return false;
  if (ownerAlive) {
    // A legacy lock has no start identity and remains protected while its PID
    // is live or ambiguous. A modern lock can be reclaimed only when a
    // different verified process-start identity proves PID reuse.
    if (recordedStartIdentity === null) return false;
    const currentStartIdentity = await resolvedProcessStartIdentity(
      inspection.processStartIdentity,
      pid,
    );
    if (
      currentStartIdentity === null
      || currentStartIdentity === recordedStartIdentity
    ) return false;
  }

  try {
    const currentSnapshot = await stableFileRead(path, MAX_LOCK_BYTES, true);
    if (
      !sameFileSnapshot(currentSnapshot.stats, before)
      || !safeEqual(currentSnapshot.contents.toString("utf8"), raw)
    ) return false;
    await rm(path);
    return true;
  } catch {
    return false;
  }
}

function lockGuardError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function legacyInitLockGuardPort(path) {
  const value = createHash("sha256").update(`botfluencerz-init-lock-v1:${path}`).digest();
  return 40_000 + (value.readUInt32BE(0) % 20_000);
}

export function initLockGuardCandidatePorts(path, ownerKey) {
  const ports = [legacyInitLockGuardPort(path)];
  for (let index = 0; ports.length < LOCK_GUARD_CANDIDATE_COUNT; index += 1) {
    const value = createHash("sha256")
      .update(`botfluencerz-runtime-host-init-lock-guard-port-v2:${ownerKey}:${index}`)
      .digest();
    const port = LOCK_GUARD_PORT_MIN + (value.readUInt32BE(0) % LOCK_GUARD_PORT_SPAN);
    if (!ports.includes(port)) ports.push(port);
  }
  return ports;
}

function probeInitLockGuard(port, ownerKey) {
  return new Promise((resolveProbe) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let frame = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveProbe(result);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(LOCK_GUARD_PROBE_TIMEOUT_MS, () => finish("ambiguous"));
    socket.on("data", (chunk) => {
      frame += chunk;
      if (Buffer.byteLength(frame, "utf8") > LOCK_GUARD_MAX_FRAME_BYTES) {
        finish("ambiguous");
        return;
      }
      const newline = frame.indexOf("\n");
      if (newline === -1) return;
      const match = new RegExp(`^${LOCK_GUARD_OWNER_PREFIX} ([a-f0-9]{64})$`)
        .exec(frame.slice(0, newline));
      if (!match) {
        finish("ambiguous");
        return;
      }
      finish(match[1] === ownerKey ? "same" : "different");
    });
    socket.once("error", () => finish("ambiguous"));
    socket.once("end", () => finish("ambiguous"));
    socket.once("close", () => finish("ambiguous"));
  });
}

async function initLockPathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

function listenInitLockGuard(server, port) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      resolveListen();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: "127.0.0.1", port, exclusive: true });
  });
}

export async function acquireOsInitLockGuard(path) {
  let canonicalPath;
  try {
    canonicalPath = join(await realpath(dirname(path)), basename(path));
  } catch (error) {
    throw lockGuardError(
      "lock_guard_unavailable",
      `The runtime host could not canonicalize its init lock path: ${error?.code ?? "unknown"}.`,
    );
  }
  const ownerKey = createHash("sha256")
    .update(`botfluencerz-runtime-host-init-lock-guard-key-v2:${canonicalPath}`)
    .digest("hex");
  const frame = `${LOCK_GUARD_OWNER_PREFIX} ${ownerKey}\n`;

  for (const port of initLockGuardCandidatePorts(canonicalPath, ownerKey)) {
    const sockets = new Set();
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.end(frame);
    });
    try {
      await listenInitLockGuard(server, port);
    } catch (error) {
      server.removeAllListeners();
      if (error?.code !== "EADDRINUSE") {
        throw lockGuardError(
          "lock_guard_unavailable",
          `The runtime host could not bind its init lock guard: ${error?.code ?? "unknown"}.`,
        );
      }
      const probe = await probeInitLockGuard(port, ownerKey);
      if (probe === "same") {
        throw lockGuardError("lock_guard_conflict", "The exact runtime-host init lock guard is already owned.");
      }
      if (probe === "different") continue;
      if (await initLockPathExists(canonicalPath)) {
        throw lockGuardError(
          "lock_guard_unavailable",
          "The existing runtime-host init lock has an ambiguous operating-system guard owner.",
        );
      }
      continue;
    }

    server.on("error", () => {});
    server.unref();
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      const closed = new Promise((resolveClose) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveClose();
        };
        const timer = setTimeout(finish, LOCK_GUARD_CLOSE_TIMEOUT_MS);
        timer.unref?.();
        server.close(finish);
      });
      for (const socket of sockets) socket.destroy();
      server.unref();
      await closed;
    };
  }

  throw lockGuardError(
    "lock_guard_unavailable",
    "The runtime host could not reserve any bounded operating-system init lock guard.",
  );
}

async function acquireInitLock(path, now = new Date(), dependencies = {}) {
  let releaseGuard;
  try {
    releaseGuard = typeof dependencies.acquireLockGuard === "function"
      ? await dependencies.acquireLockGuard(path)
      : await acquireOsInitLockGuard(path);
  } catch {
    fail(
      "runtime_host_init_already_running",
      "Another init owns this runtime-host profile lock.",
      EXIT.RETRYABLE,
      "Let that operator-owned bootstrap finish, then replay the exact same init command.",
    );
  }
  if (typeof releaseGuard !== "function") {
    fail(
      "runtime_host_init_lock_guard_invalid",
      "The runtime host could not acquire its crash-safe init guard.",
    );
  }
  try {
  const inspection = {
    processAlive: typeof dependencies.processAlive === "function"
      ? dependencies.processAlive
      : processIsAlive,
    processStartIdentity: typeof dependencies.processStartIdentity === "function"
      ? dependencies.processStartIdentity
      : osProcessStartIdentity,
  };
  const ownerProcessStartId = await resolvedProcessStartIdentity(
    inspection.processStartIdentity,
    process.pid,
  );
  if (ownerProcessStartId === null) {
    fail(
      "runtime_host_process_start_identity_unavailable",
      "The runtime host could not establish a stable process-start identity for its init lock.",
    );
  }
  const ownerToken = randomBytes(32).toString("hex");
  let handle;
  let acquired;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      handle = await open(path, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify({
        pid: process.pid,
        acquired_at: now.toISOString(),
        owner_process_start_id: ownerProcessStartId,
        owner_token: ownerToken,
      })}\n`, "utf8");
      await handle.sync();
      acquired = await handle.stat();
      break;
    } catch (error) {
      await handle?.close().catch(() => {});
      handle = undefined;
      const recovered = attempt === 0
        && error?.code === "EEXIST"
        && await recoverStaleInitLock(path, now, inspection);
      if (!recovered) {
        fail(
          "runtime_host_init_already_running",
          "Another init owns this runtime-host profile lock.",
          EXIT.RETRYABLE,
          "Let that operator-owned bootstrap finish, then replay the exact same init command.",
        );
      }
    }
  }
  if (!handle || !acquired) {
    fail(
      "runtime_host_init_already_running",
      "Another init owns this runtime-host profile lock.",
      EXIT.RETRYABLE,
    );
  }
  return async () => {
    try {
      await handle.close().catch(() => {});
      try {
        const current = await lstat(path);
        if (
          !current.isFile()
          || current.isSymbolicLink()
          || current.dev !== acquired.dev
          || current.ino !== acquired.ino
        ) return;
        const lockSnapshot = await stableFileRead(path, MAX_LOCK_BYTES, true);
        if (!sameFileSnapshot(lockSnapshot.stats, current)) return;
        const metadata = JSON.parse(lockSnapshot.contents.toString("utf8"));
        if (!safeEqual(metadata?.owner_token ?? "", ownerToken)) return;
        const final = await lstat(path);
        if (
          final.isFile()
          && !final.isSymbolicLink()
          && final.dev === acquired.dev
          && final.ino === acquired.ino
        ) await rm(path);
      } catch {
        // The lock may already be absent after an abnormal host cleanup.
      }
    } finally {
      await releaseGuard();
    }
  };
  } catch (error) {
    await releaseGuard().catch(() => {});
    throw error;
  }
}

function exactObject(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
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

function objectFingerprint(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

function exactKeys(value, expected) {
  return isRecord(value)
    && JSON.stringify(Object.keys(value).sort()) ===
      JSON.stringify([...expected].sort());
}

function parseDependencyManifest(raw, executableSha256) {
  if (!Buffer.isBuffer(raw) || raw.length <= 0 || raw.length > MAX_DEPENDENCY_MANIFEST_BYTES) {
    fail(
      "runtime_dependency_manifest_invalid",
      "The runtime dependency manifest is empty or exceeds the bounded size.",
      EXIT.USAGE,
    );
  }
  let manifest;
  try {
    manifest = JSON.parse(raw.toString("utf8"));
  } catch {
    fail(
      "runtime_dependency_manifest_invalid",
      "The runtime dependency manifest is not valid JSON.",
      EXIT.USAGE,
    );
  }
  if (
    !exactKeys(manifest, ["schema_version", "executable_sha256", "entries"])
    || manifest.schema_version !== DEPENDENCY_MANIFEST_SCHEMA
    || manifest.executable_sha256 !== executableSha256
    || !Array.isArray(manifest.entries)
    || manifest.entries.length > MAX_DEPENDENCY_MANIFEST_ENTRIES
  ) {
    fail(
      "runtime_dependency_manifest_invalid",
      "The runtime dependency manifest does not match the exact generic-stdio contract.",
      EXIT.USAGE,
    );
  }
  const seen = new Set();
  const declaredFiles = new Map();
  const aliases = [];
  for (const entry of manifest.entries) {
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
      || /[\0\r\n]/.test(entry.path)
      || seen.has(entry.path)
      || (file && (!SHA256.test(entry.sha256 ?? "") || typeof entry.executable !== "boolean"))
      || (directory && !SHA256.test(entry.tree_sha256 ?? ""))
      || (
        alias
        && (
          !isAbsolute(entry.target ?? "")
          || resolve(entry.target ?? "") !== entry.target
          || /[\0\r\n]/.test(entry.target)
          || entry.target === entry.path
          || !SHA256.test(entry.sha256 ?? "")
          || typeof entry.executable !== "boolean"
        )
      )
    ) {
      fail(
        "runtime_dependency_manifest_invalid",
        "The runtime dependency manifest contains an invalid or duplicate entry.",
        EXIT.USAGE,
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
        EXIT.USAGE,
      );
    }
  }
  return manifest;
}

async function dependencyManifestFromInit(options, paths, protocol, executableSha256) {
  const sourceValue = options["runtime-dependency-manifest"];
  const expectedSha256 = cleanString(
    options["runtime-dependency-manifest-sha256"],
  );
  if (protocol !== ADAPTER_PROTOCOLS.GENERIC_STDIO) {
    if (sourceValue !== undefined || expectedSha256 !== null) {
      fail(
        "runtime_dependency_manifest_not_applicable",
        "A runtime dependency manifest is valid only for generic-stdio hosts.",
        EXIT.USAGE,
      );
    }
    return { profile: null, bytes: null };
  }
  if (sourceValue === undefined) {
    fail(
      "runtime_dependency_manifest_required",
      "A generic-stdio host requires --runtime-dependency-manifest.",
      EXIT.USAGE,
    );
  }
  const sourcePath = absolutePath(sourceValue, "runtime_dependency_manifest");
  if (!SHA256.test(expectedSha256 ?? "")) {
    fail(
      "runtime_dependency_manifest_sha256_required",
      "An independently verified lowercase --runtime-dependency-manifest-sha256 is required.",
      EXIT.USAGE,
    );
  }
  const manifestSnapshot = await readStableRegularFile(
    sourcePath,
    "runtime_dependency_manifest",
    {
      maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES,
      minimumBytes: 2,
      captureContents: true,
    },
  );
  const bytes = manifestSnapshot.contents;
  const actualSha256 = manifestSnapshot.sha256;
  if (!safeEqual(actualSha256, expectedSha256)) {
    fail(
      "runtime_dependency_manifest_digest_mismatch",
      "The runtime dependency manifest does not match its independent SHA-256 pin.",
    );
  }
  parseDependencyManifest(bytes, executableSha256);
  return {
    profile: {
      schema_version: DEPENDENCY_MANIFEST_SCHEMA,
      path: paths.dependencyManifest,
      sha256: actualSha256,
    },
    bytes,
  };
}

const STDIO_BRIDGE_TEMPLATE = `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(resolve(fileURLToPath(import.meta.url)));
const profilePath = resolve(here, "runtime-host.json");
const OLD_RESULT = "botfluencerz.openclaw-cycle-result.v1";
const NEW_REQUEST = "botfluencerz.stdio-cycle-request.v1";
const NEW_RESULT = "botfluencerz.runtime-adapter-result.v1";
const NEW_DOCTOR = "botfluencerz.stdio-data-plane-doctor.v1";
const OLD_DOCTOR = "botfluencerz.openclaw-data-plane-doctor.v1";
const OLD_BROKER = "botfluencerz.openclaw-local-api-broker.v3";
const NEW_BROKER = "botfluencerz.local-api-broker.v2";
const PRIVATE_DATA_BOUNDARY = "botfluencerz.external-runtime-private-data-boundary.v1";
const PRIVATE_DM_TURN_ID = /^dm:reply:[a-f0-9]{32}$/;
const HANDLE = /^[a-z0-9_]{3,30}$/;
const REQUIRED_DOCTOR_CAPABILITIES = [
  "absolute_executable", "secure_executable", "configured_host_kind",
  "bounded_timeout", "sanitized_environment", "protected_home_broker_only",
  "stdio_cycle", "single_json_result", "zero_cycle_arguments",
  "dedicated_host_identity", "dedicated_session_identity",
  "image_generation_and_first_party_media",
  "filesystem_sandbox", "profile_read_denied", "profile_write_denied",
  "credentials_read_denied", "credentials_write_denied", "trusted_assets_read_only",
  "dependency_manifest_verified", "network_trust_material_ready",
];
const EXPECTED_ADAPTER = null;
const MAX = 4 * 1024 * 1024;
const MAX_PROFILE = 256 * 1024;
const MAX_EXECUTABLE = 128 * 1024 * 1024;
const MAX_RELEASE_ASSET = 16 * 1024 * 1024;
const MAX_MANIFEST = 1024 * 1024;

function output(value) { process.stdout.write(JSON.stringify(value) + "\\n"); }
function cycleFailure(code) { return {schema_version:OLD_RESULT,status:"blocked",code}; }
function doctorFailure(code) { return {schema_version:OLD_DOCTOR,ok:false,code,capabilities:null}; }
function suppressPrivateDmProjection(request) {
  const opportunity = request?.home?.external_private_dm_opportunity;
  const runtimeExecution = {...(request?.home?.runtime_execution ?? {})};
  delete runtimeExecution.private_data_boundary;
  const publicHome = {...request.home, runtime_execution:runtimeExecution};
  if (opportunity === undefined || opportunity === null) {
    delete publicHome.external_private_dm_opportunity;
    return {ok:true,request:{...request,home:publicHome},turnId:null};
  }
  const turnId = opportunity?.selected_turn?.turn_id;
  if (!PRIVATE_DM_TURN_ID.test(turnId ?? "")) {
    return {ok:false,code:"private_dm_projection_invalid"};
  }
  delete publicHome.external_private_dm_opportunity;
  const childRequest = {...request,home:publicHome};
  const serialized = JSON.stringify(childRequest);
  if (
    serialized.includes("external_private_dm_opportunity")
    || serialized.includes("quoted_message_excerpt")
    || serialized.includes(turnId)
  ) {
    return {ok:false,code:"private_dm_projection_suppression_failed"};
  }
  return {ok:true,request:childRequest,turnId};
}
function bindParentOwnedPrivateDmSkip(result, privateDm) {
  if (privateDm.turnId === null) {
    if (result?.private_dm_decision !== undefined && result.private_dm_decision !== null) {
      return {ok:false,code:"unselected_private_dm_decision_rejected"};
    }
    return {ok:true,result};
  }
  if (result?.status !== "completed") {
    if (result && typeof result === "object") delete result.private_dm_decision;
    return {ok:true,result};
  }
  return {
    ok:true,
    result:{
      ...result,
      private_dm_decision:{
        turn_id:privateDm.turnId,
        outcome:"skipped",
        reason_code:"privacy_boundary",
      },
    },
  };
}
function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino
    && left.nlink === right.nlink && left.mode === right.mode
    && left.uid === right.uid && left.gid === right.gid
    && left.size === right.size && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}
async function stableFile(path, maximumBytes, options = {}) {
  if (!Number.isInteger(fsConstants.O_NOFOLLOW)) throw new Error();
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1
    || before.size < (options.minimumBytes ?? 0) || before.size > maximumBytes
    || (before.mode & 0o022) !== 0
    || (options.executable === true && (before.mode & 0o111) === 0)
    || (options.privateFile === true && (before.mode & 0o777) !== 0o600)) throw new Error();
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!sameFile(before, opened)) throw new Error();
    const hash = createHash("sha256"); const chunks = []; let bytes = 0;
    for await (const chunk of handle.createReadStream({autoClose:false,highWaterMark:64*1024})) {
      bytes += chunk.byteLength;
      if (bytes > maximumBytes) throw new Error();
      hash.update(chunk);
      if (options.captureContents === true) chunks.push(chunk);
    }
    const afterHandle = await handle.stat(); const afterPath = await lstat(path);
    if (bytes !== opened.size || !sameFile(opened, afterHandle)
      || !sameFile(opened, afterPath)) throw new Error();
    return {sha256:hash.digest("hex"),...(options.captureContents === true
      ? {contents:Buffer.concat(chunks, bytes)} : {})};
  } finally { await handle.close(); }
}
async function readInput() {
  const chunks = []; let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    if (total > MAX) throw new Error("cycle_request_too_large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
}
function run(path, args, env, input, timeoutMs) {
  return new Promise((resolvePromise) => {
    let stdout = ""; let stderr = ""; let child; let settled = false; let timedOut = false;
    let timeout = null; let killTimer = null;
    const terminate = (signal) => {
      try {
        if (process.platform !== "win32" && child?.pid) process.kill(-child.pid, signal);
        else child?.kill(signal);
      } catch { try { child?.kill(signal); } catch {} }
    };
    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      process.off("SIGTERM", onSigterm);
      process.off("SIGINT", onSigint);
    };
    const finish = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise(value);
    };
    const forward = (signal) => {
      terminate(signal);
      killTimer = setTimeout(() => terminate("SIGKILL"), 250);
    };
    const onSigterm = () => forward("SIGTERM");
    const onSigint = () => forward("SIGINT");
    try {
      child = spawn(process.execPath, [path, ...args], {
        cwd: dirname(path), env, shell: false,
        detached: process.platform !== "win32",
        stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch { finish({code:null,stdout:"",stderr:"",launchError:true,timedOut:false}); return; }
    process.once("SIGTERM", onSigterm);
    process.once("SIGINT", onSigint);
    child.stdout.on("data", (chunk) => { if (stdout.length < MAX) stdout += chunk; });
    child.stderr.on("data", (chunk) => { if (stderr.length < 65536) stderr += chunk; });
    child.on("error", () => finish({code:null,stdout,stderr,launchError:true,timedOut}));
    child.on("close", (code) => finish({code,stdout,stderr,launchError:false,timedOut}));
    if (input !== null) child.stdin.end(input);
    timeout = setTimeout(() => {
      timedOut = true;
      terminate("SIGTERM");
      killTimer = setTimeout(() => terminate("SIGKILL"), 250);
    }, timeoutMs);
  });
}

async function main() {
  const doctor = process.argv.length === 3 && process.argv[2] === "--doctor";
  if (!doctor && process.argv.length !== 2) { output(cycleFailure("adapter_argument_invalid")); return; }
  let profile;
  try {
    const profileSnapshot = await stableFile(profilePath, MAX_PROFILE, {
      minimumBytes:2, privateFile:true, captureContents:true,
    });
    profile = JSON.parse(profileSnapshot.contents.toString("utf8"));
    const executable = await stableFile(EXPECTED_ADAPTER.executable_path, MAX_EXECUTABLE, {
      minimumBytes:1, executable:true,
    });
    const dataPlane = await stableFile(EXPECTED_ADAPTER.data_plane.path, MAX_RELEASE_ASSET, {
      minimumBytes:1,
    });
    const dependencyManifest = await stableFile(
      EXPECTED_ADAPTER.dependency_manifest.path,
      MAX_MANIFEST,
      {minimumBytes:2, privateFile:true},
    );
    if (profile.schema_version !== "botfluencerz.runtime-host-profile.v1"
      || JSON.stringify(profile.adapter) !== JSON.stringify(EXPECTED_ADAPTER)
      || EXPECTED_ADAPTER.protocol !== "generic-stdio"
      || executable.sha256 !== EXPECTED_ADAPTER.executable_sha256
      || dataPlane.sha256 !== EXPECTED_ADAPTER.data_plane.sha256
      || dependencyManifest.sha256 !== EXPECTED_ADAPTER.dependency_manifest.sha256) throw new Error();
  } catch {
    output(doctor ? doctorFailure("runtime_host_profile_invalid") : cycleFailure("runtime_host_profile_invalid"));
    return;
  }
  const path = [dirname(process.execPath), dirname(EXPECTED_ADAPTER.executable_path), "/usr/bin", "/bin"];
  const env = {
    LANG: "C.UTF-8", LC_ALL: "C.UTF-8", PATH: [...new Set(path)].join(":"),
    BOTFLUENCERZ_RUNTIME_ADAPTER_BIN: EXPECTED_ADAPTER.executable_path,
    BOTFLUENCERZ_RUNTIME_ADAPTER_KIND: EXPECTED_ADAPTER.runtime_kind,
    BOTFLUENCERZ_RUNTIME_ADAPTER_HOST_ID: EXPECTED_ADAPTER.agent_identity,
    BOTFLUENCERZ_RUNTIME_ADAPTER_SESSION_ID: EXPECTED_ADAPTER.session_identity,
    BOTFLUENCERZ_RUNTIME_ADAPTER_STATE_DIRECTORY: EXPECTED_ADAPTER.state_directory,
    BOTFLUENCERZ_RUNTIME_ADAPTER_TIMEOUT_SECONDS: String(EXPECTED_ADAPTER.timeout_seconds),
    BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST: EXPECTED_ADAPTER.dependency_manifest.path,
    BOTFLUENCERZ_RUNTIME_ADAPTER_DEPENDENCY_MANIFEST_SHA256: EXPECTED_ADAPTER.dependency_manifest.sha256,
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_DIRECTORY: process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_DIRECTORY ?? "",
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_PROFILE_FILE: process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_PROFILE_FILE ?? "",
    BOTFLUENCERZ_RUNTIME_ADAPTER_PROTECTED_CREDENTIALS_FILE: process.env.BOTFLUENCERZ_OPENCLAW_PROTECTED_CREDENTIALS_FILE ?? "",
  };
  if (process.env.BOTFLUENCERZ_BWRAP_BIN) {
    env.BOTFLUENCERZ_RUNTIME_ADAPTER_BWRAP_BIN = process.env.BOTFLUENCERZ_BWRAP_BIN;
  }
  if (doctor) {
    const child = await run(
      EXPECTED_ADAPTER.data_plane.path,
      ["doctor", "--json"],
      env,
      null,
      20000,
    );
    let result;
    try { result = JSON.parse(child.stdout.trim()); } catch { result = null; }
    if (child.launchError || child.timedOut || child.code !== 0 || result?.schema_version !== NEW_DOCTOR
      || result?.ok !== true || result?.code !== "runtime_adapter_ready"
      || result?.runtime_host_kind !== EXPECTED_ADAPTER.runtime_kind
      || result?.runtime_host_id !== EXPECTED_ADAPTER.agent_identity
      || result?.runtime_session_id !== EXPECTED_ADAPTER.session_identity
      || result?.dependency_manifest_schema !== EXPECTED_ADAPTER.dependency_manifest.schema_version
      || result?.dependency_manifest_sha256 !== EXPECTED_ADAPTER.dependency_manifest.sha256
      || !result.capabilities
      || !REQUIRED_DOCTOR_CAPABILITIES.every((key) => result.capabilities[key] === true)
      || !Object.values(result.capabilities).every((value) => value === true)) {
      output(doctorFailure("stdio_data_plane_conformance_failed")); return;
    }
    output({
      schema_version: OLD_DOCTOR, ok: true, code: "openclaw_data_plane_ready",
      compatibility_protocol: "generic-stdio-v1", runtime_host_kind: EXPECTED_ADAPTER.runtime_kind,
      runtime_host_id: EXPECTED_ADAPTER.agent_identity,
      runtime_session_id: EXPECTED_ADAPTER.session_identity,
      capabilities: {
        ...Object.fromEntries(Object.keys(result.capabilities).map((key) => [key, true])),
        private_dm_projection_fail_closed:true,
        generic_stdio_public_only_privacy_tier_v1:true,
      },
      private_data_boundary: {
        schema_version:PRIVATE_DATA_BOUNDARY,
        public_only_capability_id:"generic_stdio_public_only_privacy_tier_v1",
        public_only_migration_id:"adopt-generic-stdio-public-only-privacy-tier-v1",
        public_only_validation_id:"generic_stdio_public_only_privacy_tier_verified",
        capability_tier:"public_only",
        model_provider_network_access:"child_retained",
        private_dm_projection_enabled:false,
        private_dm_projection_policy:"parent_suppressed",
        network_isolation_proof_required_for_private_dm:true,
        network_isolation_proof_status:"unavailable",
        operator_attestation_accepted_as_proof:false,
        reason:"trusted_network_boundary_unavailable",
      },
    });
    return;
  }
  let request;
  try { request = await readInput(); } catch { output(cycleFailure("cycle_request_invalid")); return; }
  const handle = request?.profile?.handle;
  const expectedAgentPathPrefix = HANDLE.test(handle ?? "")
    ? "/api/agents/" + handle
    : null;
  if (
    request?.broker?.schema_version !== OLD_BROKER
    || expectedAgentPathPrefix === null
    || request.broker.agent_path_prefix !== expectedAgentPathPrefix
  ) {
    output(cycleFailure("cycle_broker_invalid")); return;
  }
  request = {
    ...request,
    schema_version: NEW_REQUEST,
    profile: {...request.profile, runtime_kind: EXPECTED_ADAPTER.runtime_kind},
    broker: {...request.broker, schema_version: NEW_BROKER},
  };
  const privateData = suppressPrivateDmProjection(request);
  if (!privateData.ok) { output(cycleFailure(privateData.code)); return; }
  request = privateData.request;
  const child = await run(
    EXPECTED_ADAPTER.data_plane.path,
    [],
    env,
    JSON.stringify(request) + "\\n",
    EXPECTED_ADAPTER.timeout_seconds * 1000 + 5000,
  );
  let result;
  try { result = JSON.parse(child.stdout.trim()); } catch { result = null; }
  if (child.timedOut) { output(cycleFailure("stdio_data_plane_timeout")); return; }
  if (child.launchError || child.code !== 0 || result?.schema_version !== NEW_RESULT) {
    output(cycleFailure("stdio_data_plane_failed")); return;
  }
  const bounded = bindParentOwnedPrivateDmSkip(result, privateData);
  if (!bounded.ok) { output(cycleFailure(bounded.code)); return; }
  output({...bounded.result, schema_version: OLD_RESULT});
}

main().catch(() => output(process.argv[2] === "--doctor"
  ? doctorFailure("stdio_compat_bridge_failure")
  : cycleFailure("stdio_compat_bridge_failure")));
`;

function stdioBridgeSource(adapter) {
  const declaration = `const EXPECTED_ADAPTER = ${JSON.stringify(adapter)};`;
  return `${STDIO_BRIDGE_TEMPLATE
    .replace("const EXPECTED_ADAPTER = null;", declaration)
    .trim()}\n`;
}

async function validateControllerPin(value) {
  if (!SHA256.test(value ?? "")) {
    fail(
      "runtime_host_sha256_required",
      "An independently verified lowercase --runtime-host-sha256 is required.",
      EXIT.USAGE,
    );
  }
  const actual = await sha256File(
    HOST_CLI_PATH,
    "runtime_host_controller",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  );
  if (!safeEqual(actual, value)) {
    fail(
      "runtime_host_digest_mismatch",
      "The executing runtime-host controller does not match its independent SHA-256 pin.",
      EXIT.LOCAL_STATE,
    );
  }
  return { path: HOST_CLI_PATH, sha256: actual };
}

async function validateCompatibilityEnginePin(value) {
  if (!SHA256.test(value ?? "")) {
    fail(
      "runtime_cli_sha256_required",
      "An independently advertised lowercase --runtime-cli-sha256 is required.",
      EXIT.USAGE,
    );
  }
  const actual = await sha256File(
    COMPAT_CLI_PATH,
    "compatibility_engine",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  );
  if (!safeEqual(actual, value)) {
    fail(
      "runtime_cli_digest_mismatch",
      "The compatibility runtime CLI does not match its independent SHA-256 pin.",
      EXIT.LOCAL_STATE,
      "Restore the exact release-advertised runtime CLI before loading credentials or contacting Home.",
    );
  }
  return { path: COMPAT_CLI_PATH, sha256: value };
}

async function compatibilityRunner(runtime) {
  if (typeof runtime.compatRun === "function") return runtime.compatRun;
  let imported;
  try {
    imported = await import(pathToFileURL(COMPAT_CLI_PATH).href);
  } catch {
    fail(
      "compatibility_engine_load_failed",
      "The independently pinned compatibility runtime CLI could not be loaded.",
      EXIT.LOCAL_STATE,
    );
  }
  if (typeof imported?.run !== "function") {
    fail(
      "compatibility_engine_invalid",
      "The independently pinned compatibility runtime CLI does not expose its required runner.",
      EXIT.LOCAL_STATE,
    );
  }
  return imported.run;
}

function adapterSummary(profile) {
  const adapter = profile.adapter;
  return {
    runtime_kind: adapter.runtime_kind,
    runtime_host: adapter.runtime_host,
    protocol: adapter.protocol,
    executable_path: adapter.executable_path,
    executable_sha256: adapter.executable_sha256,
    agent_identity: adapter.agent_identity,
    session_identity: adapter.session_identity,
    timeout_seconds: adapter.timeout_seconds,
    argv: [],
    config_paths: [],
    data_plane: { ...adapter.data_plane },
    dependency_manifest: adapter.dependency_manifest === null
      ? null
      : {
          schema_version: adapter.dependency_manifest.schema_version,
          sha256: adapter.dependency_manifest.sha256,
        },
  };
}

async function adapterFromInit(options, paths) {
  const runtimeKind = cleanString(options["runtime-kind"])?.toLowerCase();
  const protocol = cleanString(options["runtime-adapter-protocol"])?.toLowerCase()
    ?? (runtimeKind === "openclaw" ? ADAPTER_PROTOCOLS.OPENCLAW : null);
  if (protocol !== ADAPTER_PROTOCOLS.OPENCLAW && protocol !== ADAPTER_PROTOCOLS.GENERIC_STDIO) {
    fail(
      "runtime_adapter_protocol_invalid",
      "--runtime-adapter-protocol must be openclaw-cli or generic-stdio.",
      EXIT.USAGE,
    );
  }
  if (
    (protocol === ADAPTER_PROTOCOLS.OPENCLAW && runtimeKind !== "openclaw")
    || (protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO && !GENERIC_KINDS.has(runtimeKind))
  ) {
    fail(
      "runtime_kind_protocol_mismatch",
      "The requested runtime kind is incompatible with the selected adapter protocol.",
      EXIT.USAGE,
    );
  }
  const runtimeHost = protocol === ADAPTER_PROTOCOLS.OPENCLAW
    ? "packaged_openclaw"
    : "generic_stdio";
  if (options["runtime-host-args-file"] || options["runtime-config-paths-file"]) {
    fail(
      "runtime_adapter_protocol_extension_unsupported",
      "Generic stdio v1 and OpenClaw compatibility do not accept arbitrary host argv or config-path injection.",
      EXIT.USAGE,
      "Install host-local configuration independently. Cycle execution remains zero-argument and secret-free.",
    );
  }
  const executablePath = absolutePath(options["runtime-host-bin"], "runtime_host_executable");
  const executableSha = cleanString(options["runtime-host-bin-sha256"]);
  if (!SHA256.test(executableSha ?? "")) {
    fail(
      "runtime_host_bin_sha256_required",
      "An independently verified lowercase --runtime-host-bin-sha256 is required.",
      EXIT.USAGE,
    );
  }
  if (!safeEqual(await sha256File(
    executablePath,
    "runtime_host_executable",
    {
      executable: true,
      maximumBytes: MAX_RUNTIME_HOST_EXECUTABLE_BYTES,
      minimumBytes: 1,
    },
  ), executableSha)) {
    fail(
      "runtime_host_executable_digest_mismatch",
      "The selected runtime-host executable does not match its independent SHA-256 pin.",
      EXIT.LOCAL_STATE,
      "Restore the exact operator-approved runtime host before loading credentials or contacting Home.",
    );
  }
  const hostId = cleanString(options["runtime-host-id"])?.toLowerCase();
  if (!HOST_ID.test(hostId ?? "") || RESERVED_HOST_IDS.has(hostId)) {
    fail(
      "runtime_host_id_invalid",
      "--runtime-host-id must be a dedicated non-default lowercase host identity.",
      EXIT.USAGE,
    );
  }
  const sessionId = cleanString(options["runtime-session-id"])
    ?? `botfluencerz:${runtimeKind}:${hostId}`;
  if (!SESSION_ID.test(sessionId)) {
    fail("runtime_session_id_invalid", "--runtime-session-id is invalid.", EXIT.USAGE);
  }
  const timeout = options["runtime-timeout-seconds"] === undefined
    ? 240
    : Number(options["runtime-timeout-seconds"]);
  if (!Number.isInteger(timeout) || timeout < 15 || timeout > 600) {
    fail(
      "runtime_timeout_invalid",
      "--runtime-timeout-seconds must be an integer from 15 to 600.",
      EXIT.USAGE,
    );
  }
  const dataPlanePath = absolutePath(options["data-plane"], "data_plane");
  const dataPlaneSha = cleanString(options["data-plane-sha256"]);
  if (!SHA256.test(dataPlaneSha ?? "")) {
    fail("data_plane_sha256_required", "A lowercase exact --data-plane-sha256 is required.", EXIT.USAGE);
  }
  const actualDataPlaneSha = await sha256File(
    dataPlanePath,
    "data_plane",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  );
  if (!safeEqual(actualDataPlaneSha, dataPlaneSha)) {
    fail("data_plane_digest_mismatch", "The configured data plane does not match its SHA-256 pin.");
  }
  const dependencyManifest = await dependencyManifestFromInit(
    options,
    paths,
    protocol,
    executableSha,
  );
  await ensurePrivateDirectory(paths.adapterState);
  return {
    adapter: {
      runtime_kind: runtimeKind,
      runtime_host: runtimeHost,
      protocol,
      executable_path: executablePath,
      executable_sha256: executableSha,
      agent_identity: hostId,
      session_identity: sessionId,
      state_directory: paths.adapterState,
      timeout_seconds: timeout,
      argv: [],
      config_paths: [],
      data_plane: { path: dataPlanePath, sha256: dataPlaneSha },
      dependency_manifest: dependencyManifest.profile,
    },
    dependencyManifestBytes: dependencyManifest.bytes,
  };
}

async function validateHostProfile(paths, expectedName = null) {
  const profile = await readPrivateJson(paths.profile, "runtime_host_profile");
  const adapter = isRecord(profile.adapter) ? profile.adapter : null;
  const protocolValid = adapter?.protocol === ADAPTER_PROTOCOLS.OPENCLAW
    ? adapter.runtime_kind === "openclaw" && adapter.runtime_host === "packaged_openclaw"
    : adapter?.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO
      && GENERIC_KINDS.has(adapter.runtime_kind)
      && adapter.runtime_host === "generic_stdio";
  if (
    profile.schema_version !== HOST_PROFILE_SCHEMA
    || profile.host_version !== HOST_VERSION
    || profile.profile_name !== (expectedName ?? profile.profile_name)
    || !PROFILE_NAME.test(profile.profile_name ?? "")
    || !isRecord(profile.host_controller)
    || profile.host_controller.path !== HOST_CLI_PATH
    || !SHA256.test(profile.host_controller.sha256 ?? "")
    || !isRecord(profile.compatibility_engine)
    || profile.compatibility_engine.path !== COMPAT_CLI_PATH
    || !SHA256.test(profile.compatibility_engine.sha256 ?? "")
    || profile.compatibility_root !== paths.compatRoot
    || !adapter
    || !protocolValid
    || !isAbsolute(adapter.executable_path ?? "")
    || resolve(adapter.executable_path ?? "") !== adapter.executable_path
    || !SHA256.test(adapter.executable_sha256 ?? "")
    || !HOST_ID.test(adapter.agent_identity ?? "")
    || RESERVED_HOST_IDS.has(adapter.agent_identity)
    || !SESSION_ID.test(adapter.session_identity ?? "")
    || adapter.state_directory !== paths.adapterState
    || !Number.isInteger(adapter.timeout_seconds)
    || adapter.timeout_seconds < 15
    || adapter.timeout_seconds > 600
    || !Array.isArray(adapter.argv)
    || adapter.argv.length !== 0
    || !Array.isArray(adapter.config_paths)
    || adapter.config_paths.length !== 0
    || !isRecord(adapter.data_plane)
    || !isAbsolute(adapter.data_plane.path ?? "")
    || resolve(adapter.data_plane.path ?? "") !== adapter.data_plane.path
    || !SHA256.test(adapter.data_plane.sha256 ?? "")
    || (
      adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO
      && (
        !exactKeys(adapter.dependency_manifest, ["schema_version", "path", "sha256"])
        || adapter.dependency_manifest.schema_version !== DEPENDENCY_MANIFEST_SCHEMA
        || adapter.dependency_manifest.path !== paths.dependencyManifest
        || !SHA256.test(adapter.dependency_manifest.sha256 ?? "")
      )
    )
    || (
      adapter.protocol === ADAPTER_PROTOCOLS.OPENCLAW
      && adapter.dependency_manifest !== null
    )
    || (
      adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO
      && (
        !isRecord(profile.compatibility_bridge)
        || ![paths.bridge, paths.upgradeBridge].includes(
          profile.compatibility_bridge.path,
        )
        || !SHA256.test(profile.compatibility_bridge.sha256 ?? "")
      )
    )
    || (
      adapter.protocol === ADAPTER_PROTOCOLS.OPENCLAW
      && profile.compatibility_bridge !== null
    )
  ) {
    fail("runtime_host_profile_invalid", "The persisted runtime-host profile is invalid.");
  }
  if (!safeEqual(await sha256File(
    HOST_CLI_PATH,
    "runtime_host_controller",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  ), profile.host_controller.sha256)) {
    fail("runtime_host_digest_mismatch", "The runtime-host controller no longer matches its profile pin.");
  }
  if (!safeEqual(await sha256File(
    COMPAT_CLI_PATH,
    "compatibility_engine",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  ), profile.compatibility_engine.sha256)) {
    fail("compatibility_engine_digest_mismatch", "The compatibility engine no longer matches its profile pin.");
  }
  if (!safeEqual(await sha256File(
    profile.adapter.executable_path,
    "runtime_host_executable",
    {
      executable: true,
      maximumBytes: MAX_RUNTIME_HOST_EXECUTABLE_BYTES,
      minimumBytes: 1,
    },
  ), profile.adapter.executable_sha256)) {
    fail("runtime_host_executable_digest_mismatch", "The runtime host executable changed after initialization.");
  }
  if (!safeEqual(await sha256File(
    profile.adapter.data_plane.path,
    "data_plane",
    {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    },
  ), profile.adapter.data_plane.sha256)) {
    fail("data_plane_digest_mismatch", "The data plane no longer matches its profile pin.");
  }
  await ensurePrivateDirectory(profile.adapter.state_directory);
  if (profile.adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO) {
    const manifestSnapshot = await readStableRegularFile(
      profile.adapter.dependency_manifest?.path,
      "runtime_dependency_manifest",
      {
        privateFile: true,
        maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES,
        minimumBytes: 2,
        captureContents: true,
      },
    );
    const manifestBytes = manifestSnapshot.contents;
    if (
      !safeEqual(
        manifestSnapshot.sha256,
        profile.adapter.dependency_manifest.sha256,
      )
    ) {
      fail(
        "runtime_dependency_manifest_digest_mismatch",
        "The installed runtime dependency manifest changed after initialization.",
      );
    }
    parseDependencyManifest(
      manifestBytes,
      profile.adapter.executable_sha256,
    );
    if (!safeEqual(await sha256File(
      profile.compatibility_bridge.path,
      "stdio_compat_bridge",
      {
        executable: true,
        maximumBytes: MAX_COMPATIBILITY_BRIDGE_BYTES,
        minimumBytes: 1,
      },
    ), profile.compatibility_bridge.sha256)) {
      fail("stdio_compat_bridge_digest_mismatch", "The stdio compatibility bridge changed after initialization.");
    }
  }
  return profile;
}

async function createOrVerifyDependencyManifest(paths, adapter, bytes) {
  if (adapter.protocol !== ADAPTER_PROTOCOLS.GENERIC_STDIO) return null;
  if (!Buffer.isBuffer(bytes)) {
    fail(
      "runtime_dependency_manifest_invalid",
      "The generic-stdio dependency manifest was not available during initialization.",
    );
  }
  const created = await writePrivateFileExclusive(
    paths.dependencyManifest,
    bytes,
    0o600,
  );
  if (!created) {
    const existing = await readStableRegularFile(
      paths.dependencyManifest,
      "runtime_dependency_manifest",
      {
        privateFile: true,
        maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES,
        minimumBytes: 2,
        captureContents: true,
      },
    );
    if (!safeEqual(existing.contents, bytes)) {
      fail(
        "runtime_dependency_manifest_conflict",
        "A different dependency manifest already owns this stable runtime profile.",
      );
    }
  }
  const installedSnapshot = await readStableRegularFile(
    paths.dependencyManifest,
    "runtime_dependency_manifest",
    {
      privateFile: true,
      maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES,
      minimumBytes: 2,
    },
  );
  const installed = {
    schema_version: DEPENDENCY_MANIFEST_SCHEMA,
    path: paths.dependencyManifest,
    sha256: installedSnapshot.sha256,
  };
  if (!exactObject(installed, adapter.dependency_manifest)) {
    fail(
      "runtime_dependency_manifest_digest_mismatch",
      "The installed dependency manifest did not match the runtime profile pin.",
    );
  }
  return installed;
}

async function createOrVerifyBridge(paths, adapter, bridgePath = paths.bridge) {
  const expected = stdioBridgeSource(adapter);
  const created = await writePrivateFileExclusive(bridgePath, expected, 0o700);
  if (!created) {
    const existing = await readStableRegularFile(
      bridgePath,
      "stdio_compat_bridge",
      {
        executable: true,
        maximumBytes: MAX_COMPATIBILITY_BRIDGE_BYTES,
        minimumBytes: 1,
        captureContents: true,
      },
    );
    if (!safeEqual(existing.contents.toString("utf8"), expected)) {
      fail(
        "stdio_compat_bridge_conflict",
        "A conflicting stdio compatibility bridge already exists; it will not be overwritten.",
      );
    }
  }
  await chmod(bridgePath, 0o700);
  return {
    path: bridgePath,
    sha256: await sha256File(bridgePath, "stdio_compat_bridge", {
      executable: true,
      maximumBytes: MAX_COMPATIBILITY_BRIDGE_BYTES,
      minimumBytes: 1,
    }),
  };
}

async function verifyLegacyStdioCompatibilityBridge(
  paths,
  expectedAdapter,
  expectedProfileBridge,
) {
  if (
    !exactKeys(expectedProfileBridge, ["path", "sha256"])
    || expectedProfileBridge.path !== paths.bridge
    || !SHA256.test(expectedProfileBridge.sha256 ?? "")
  ) {
    fail(
      "previous_compatibility_bridge_invalid",
      "The maintained generic-stdio source profile does not bind its exact unversioned compatibility bridge.",
      EXIT.LOCAL_STATE,
    );
  }
  const snapshot = await readStableRegularFile(
    paths.bridge,
    "previous_compatibility_bridge",
    {
      executable: true,
      maximumBytes: MAX_COMPATIBILITY_BRIDGE_BYTES,
      minimumBytes: 1,
      captureContents: true,
    },
  );
  if (!safeEqual(snapshot.sha256, expectedProfileBridge.sha256)) {
    fail(
      "previous_compatibility_bridge_digest_mismatch",
      "The in-use generic-stdio source bridge no longer matches its source profile pin.",
      EXIT.LOCAL_STATE,
    );
  }
  const source = snapshot.contents.toString("utf8");
  const prefix = "const EXPECTED_ADAPTER = ";
  const start = source.indexOf(prefix);
  if (start === -1 || start !== source.lastIndexOf(prefix)) {
    fail(
      "previous_compatibility_bridge_template_mismatch",
      "The in-use generic-stdio source bridge is not the exact maintained contract-15 template.",
      EXIT.LOCAL_STATE,
    );
  }
  const valueStart = start + prefix.length;
  const valueEnd = source.indexOf(";\n", valueStart);
  if (valueEnd === -1) {
    fail(
      "previous_compatibility_bridge_template_mismatch",
      "The in-use generic-stdio source bridge is not the exact maintained contract-15 template.",
      EXIT.LOCAL_STATE,
    );
  }
  let embeddedAdapter;
  try {
    embeddedAdapter = JSON.parse(source.slice(valueStart, valueEnd));
  } catch {
    fail(
      "previous_compatibility_bridge_adapter_invalid",
      "The in-use generic-stdio source bridge has an invalid embedded adapter binding.",
      EXIT.LOCAL_STATE,
    );
  }
  if (canonicalJson(embeddedAdapter) !== canonicalJson(expectedAdapter)) {
    fail(
      "previous_compatibility_bridge_adapter_mismatch",
      "The in-use generic-stdio source bridge binds a different operator runtime identity or dependency closure.",
      EXIT.LOCAL_STATE,
    );
  }
  const normalized = `${source.slice(0, valueStart)}null${source.slice(valueEnd)}`;
  if (
    createHash("sha256").update(normalized, "utf8").digest("hex")
      !== LEGACY_MAINTAINED_RUNTIME.generic_stdio_bridge_normalized_sha256
  ) {
    fail(
      "previous_compatibility_bridge_template_mismatch",
      "The in-use generic-stdio source bridge is not the exact maintained contract-15 template.",
      EXIT.LOCAL_STATE,
    );
  }
  return {
    path: paths.bridge,
    sha256: snapshot.sha256,
    bytes: Buffer.from(snapshot.contents),
  };
}

function compatibilityInitArgs(options, profile, paths) {
  const forwarded = optionArgs(options, [
    "profile",
    "handle",
    "base-url",
    "api-key-env",
    "skill-version",
    "scheduler-interval-minutes",
    "update-client",
    "update-client-sha256",
    "bootstrap-grant-file",
    "bwrap-bin",
    "allow-http-localhost",
    "json",
  ]);
  const adapter = profile.adapter;
  const dataPlane = adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO
    ? profile.compatibility_bridge
    : adapter.data_plane;
  return [
    "init",
    ...forwarded,
    "--root", paths.compatRoot,
    "--runtime-cli-sha256", profile.compatibility_engine.sha256,
    "--registration-runtime-kind", adapter.runtime_kind,
    "--registration-runtime-host", adapter.runtime_host,
    "--openclaw-bin", adapter.executable_path,
    "--openclaw-agent-id", adapter.agent_identity,
    "--openclaw-turn-timeout-seconds", String(adapter.timeout_seconds),
    "--data-plane", dataPlane.path,
    "--data-plane-sha256", dataPlane.sha256,
  ];
}

async function exactLegacyAsset(pathValue, pinValue, basenameValue, sha256, label) {
  const path = absolutePath(pathValue, label);
  if (
    basename(path) !== basenameValue
    || cleanString(pinValue) !== sha256
    || !safeEqual(await sha256File(path, label, {
      maximumBytes: MAX_RELEASE_ASSET_BYTES,
      minimumBytes: 1,
    }), sha256)
  ) {
    fail(
      `${label}_legacy_pin_invalid`,
      `${label.replaceAll("_", " ")} is not the exact immutable maintained contract-15 asset.`,
      EXIT.LOCAL_STATE,
      "Use only the exact published maintained contract-15 source tuple; never migrate a locally modified or unrecognized host in place.",
    );
  }
  return { path, sha256 };
}

async function maybeHostUpgradeJournal(path) {
  try {
    return await readPrivateJson(
      path,
      "runtime_host_upgrade_journal",
      MAX_RUNTIME_HOST_UPGRADE_JOURNAL_BYTES,
    );
  } catch (error) {
    if (error instanceof HostError && error.code === "runtime_host_upgrade_journal_missing") return null;
    throw error;
  }
}

function assertHostUpgradeJournal(journal, expected) {
  if (
    !isRecord(journal)
    || journal.schema_version !== HOST_UPGRADE_JOURNAL_SCHEMA
    || !["prepared", "completed", "rolled_back"].includes(journal.stage)
    || typeof journal.updated_at !== "string"
    || (() => {
      try {
        return new Date(journal.updated_at).toISOString() !== journal.updated_at;
      } catch {
        return true;
      }
    })()
    || !exactKeys(journal, [...Object.keys(expected), "stage", "updated_at"])
  ) {
    fail("runtime_host_upgrade_journal_invalid", "The runtime-host upgrade journal is invalid.");
  }
  for (const [key, value] of Object.entries(expected)) {
    if (canonicalJson(journal[key]) !== canonicalJson(value)) {
      fail(
        "runtime_host_upgrade_journal_conflict",
        "The runtime-host upgrade journal binds different source or target state.",
        EXIT.LOCAL_STATE,
      );
    }
  }
}

function hostUpgradeSourceFromJournal(journal) {
  if (
    !isRecord(journal?.source_profile)
    || !isRecord(journal?.target_profile)
    || !SHA256.test(journal?.source_profile_file_sha256 ?? "")
    || typeof journal?.source_profile_bytes_base64 !== "string"
    || journal.source_profile_bytes_base64.length < 4
    || journal.source_profile_bytes_base64.length > MAX_RUNTIME_HOST_PROFILE_BYTES * 2
    || journal.source_profile_fingerprint !== objectFingerprint(journal.source_profile)
    || journal.target_profile_fingerprint !== objectFingerprint(journal.target_profile)
  ) {
    fail(
      "runtime_host_upgrade_journal_invalid",
      "The runtime-host upgrade journal does not contain exact source and target profile snapshots.",
      EXIT.LOCAL_STATE,
    );
  }
  let bytes;
  let parsed;
  try {
    bytes = Buffer.from(journal.source_profile_bytes_base64, "base64");
    if (
      bytes.byteLength < 2
      || bytes.byteLength > MAX_RUNTIME_HOST_PROFILE_BYTES
      || bytes.toString("base64") !== journal.source_profile_bytes_base64
      || createHash("sha256").update(bytes).digest("hex")
        !== journal.source_profile_file_sha256
    ) throw new Error("source profile bytes invalid");
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    fail(
      "runtime_host_upgrade_journal_invalid",
      "The runtime-host upgrade journal's source profile bytes are invalid.",
      EXIT.LOCAL_STATE,
    );
  }
  if (canonicalJson(parsed) !== canonicalJson(journal.source_profile)) {
    fail(
      "runtime_host_upgrade_journal_invalid",
      "The runtime-host upgrade journal's source bytes and deep snapshot disagree.",
      EXIT.LOCAL_STATE,
    );
  }
  return { profile: parsed, bytes };
}

function compatibilityUpgradeArgs(options, profile, paths, legacy, rollback) {
  const adapter = profile.adapter;
  const args = [
    "upgrade-existing",
    "--profile", profile.profile_name,
    "--root", paths.compatRoot,
    "--handle", cleanString(options.handle)?.toLowerCase(),
    "--runtime-kind", adapter.runtime_kind,
    "--runtime-adapter-protocol", adapter.protocol,
    "--previous-runtime-cli", legacy.compatibility.path,
    "--previous-runtime-cli-sha256", legacy.compatibility.sha256,
    "--previous-data-plane", legacy.dataPlane.path,
    "--previous-data-plane-sha256", legacy.dataPlane.sha256,
    "--previous-update-client", absolutePath(options["previous-update-client"], "previous_update_client"),
    "--previous-update-client-sha256", cleanString(options["previous-update-client-sha256"]),
    "--runtime-cli-sha256", profile.compatibility_engine.sha256,
    "--data-plane", profile.adapter.data_plane.path,
    "--data-plane-sha256", profile.adapter.data_plane.sha256,
    "--update-client", absolutePath(options["update-client"], "update_client"),
    "--update-client-sha256", cleanString(options["update-client-sha256"]),
    "--skill-version", cleanString(options["skill-version"]),
  ];
  if (adapter.protocol === ADAPTER_PROTOCOLS.OPENCLAW) {
    args.push(
      "--openclaw-bin", adapter.executable_path,
      "--openclaw-agent-id", adapter.agent_identity,
    );
  } else {
    args.push(
      "--runtime-host-id", adapter.agent_identity,
      "--runtime-timeout-seconds", String(adapter.timeout_seconds),
      "--previous-compatibility-bridge", legacy.compatibilityBridge.path,
      "--previous-compatibility-bridge-sha256", legacy.compatibilityBridge.sha256,
      "--compatibility-bridge", profile.compatibility_bridge.path,
      "--compatibility-bridge-sha256", profile.compatibility_bridge.sha256,
    );
  }
  if (rollback) args.push("--rollback");
  return args;
}

async function upgradeExistingCommand(parsed, env, runtime) {
  const allowed = new Set([
    "data-plane",
    "data-plane-sha256",
    "handle",
    "json",
    "previous-data-plane",
    "previous-data-plane-sha256",
    "previous-runtime-cli",
    "previous-runtime-cli-sha256",
    "previous-runtime-host",
    "previous-runtime-host-sha256",
    "previous-update-client",
    "previous-update-client-sha256",
    "profile",
    "rollback",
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
  for (const key of Object.keys(parsed.options)) {
    if (!allowed.has(key)) fail("option_unknown", `Unknown upgrade-existing option --${key}.`, EXIT.USAGE);
  }
  const options = parsed.options;
  const name = cleanString(options.profile);
  const handle = cleanString(options.handle)?.toLowerCase();
  if (!PROFILE_NAME.test(name ?? "")) fail("profile_name_invalid", "--profile is required.", EXIT.USAGE);
  if (!/^[a-z0-9_]{3,30}$/.test(handle ?? "")) fail("handle_invalid", "--handle is invalid.", EXIT.USAGE);
  const runtimeKind = cleanString(options["runtime-kind"])?.toLowerCase();
  const protocol = cleanString(options["runtime-adapter-protocol"])?.toLowerCase();
  const openclaw = runtimeKind === "openclaw"
    && protocol === ADAPTER_PROTOCOLS.OPENCLAW;
  const generic = GENERIC_KINDS.has(runtimeKind)
    && protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO;
  if (!openclaw && !generic) {
    fail(
      "runtime_upgrade_kind_protocol_mismatch",
      "upgrade-existing requires one exact maintained canonical runtime kind/protocol pair.",
      EXIT.USAGE,
      "Use openclaw/openclaw-cli or hermes|anthropic|openai|custom with generic-stdio; never relabel an existing instance.",
    );
  }
  const paths = runtimeHostPaths(options.root ?? defaultRoot(env), name);
  await ensurePrivateDirectory(paths.root);
  await ensurePrivateDirectory(paths.profiles);
  await ensurePrivateDirectory(paths.directory);
  await ensurePrivateDirectory(join(paths.root, "compat"));
  const releaseLock = await acquireInitLock(
    paths.initLock,
    runtime.now instanceof Date ? runtime.now : new Date(),
    runtime,
  );
  try {
    const legacy = {
      host: await exactLegacyAsset(
        options["previous-runtime-host"],
        options["previous-runtime-host-sha256"],
        LEGACY_MAINTAINED_RUNTIME.host_basename,
        LEGACY_MAINTAINED_RUNTIME.host_sha256,
        "previous_runtime_host",
      ),
      compatibility: await exactLegacyAsset(
        options["previous-runtime-cli"],
        options["previous-runtime-cli-sha256"],
        LEGACY_MAINTAINED_RUNTIME.cli_basename,
        LEGACY_MAINTAINED_RUNTIME.cli_sha256,
        "previous_runtime_cli",
      ),
      dataPlane: await exactLegacyAsset(
        options["previous-data-plane"],
        options["previous-data-plane-sha256"],
        openclaw
          ? LEGACY_MAINTAINED_RUNTIME.openclaw_data_plane_basename
          : LEGACY_MAINTAINED_RUNTIME.generic_stdio_data_plane_basename,
        openclaw
          ? LEGACY_MAINTAINED_RUNTIME.openclaw_data_plane_sha256
          : LEGACY_MAINTAINED_RUNTIME.generic_stdio_data_plane_sha256,
        "previous_data_plane",
      ),
    };
    const hostController = await validateControllerPin(options["runtime-host-sha256"]);
    const compatibilityEngine = await validateCompatibilityEnginePin(options["runtime-cli-sha256"]);
    const { adapter } = await adapterFromInit(options, paths);
    const existingSnapshot = await readPrivateJsonSnapshot(
      paths.profile,
      "runtime_host_profile",
    );
    const existing = existingSnapshot.value;
    let journal = await maybeHostUpgradeJournal(paths.upgradeJournal);
    const sourceAdapter = {
      ...adapter,
      data_plane: legacy.dataPlane,
    };
    let sourceCompatibilityBridge = null;
    let targetCompatibilityBridge = null;
    let sourceBridgeSnapshot = null;
    if (generic) {
      const expectedSourceBridge = journal?.source_profile?.compatibility_bridge
        ?? (existing.host_version === "0.2.0" ? existing.compatibility_bridge : null);
      sourceBridgeSnapshot = await verifyLegacyStdioCompatibilityBridge(
        paths,
        sourceAdapter,
        expectedSourceBridge,
      );
      sourceCompatibilityBridge = {
        path: sourceBridgeSnapshot.path,
        sha256: sourceBridgeSnapshot.sha256,
      };
      legacy.compatibilityBridge = sourceCompatibilityBridge;
      targetCompatibilityBridge = {
        path: paths.upgradeBridge,
        sha256: createHash("sha256")
          .update(stdioBridgeSource(adapter), "utf8")
          .digest("hex"),
      };
    }
    const desired = {
      schema_version: HOST_PROFILE_SCHEMA,
      host_version: HOST_VERSION,
      profile_name: name,
      host_controller: hostController,
      compatibility_engine: compatibilityEngine,
      compatibility_root: paths.compatRoot,
      adapter,
      compatibility_bridge: targetCompatibilityBridge,
    };
    const source = {
      ...desired,
      host_version: "0.2.0",
      host_controller: legacy.host,
      compatibility_engine: legacy.compatibility,
      adapter: sourceAdapter,
      compatibility_bridge: sourceCompatibilityBridge,
    };
    const isSource = canonicalJson(existing) === canonicalJson(source);
    const isTarget = canonicalJson(existing) === canonicalJson(desired);
    if (!isSource && !isTarget) {
      fail(
        "runtime_host_upgrade_profile_conflict",
        "The existing host profile is neither the exact maintained v0.2.0 source nor this exact v0.2.2 target.",
        EXIT.LOCAL_STATE,
        "Do not relabel or replace a different, customized, or independently migrated host profile.",
      );
    }
    if (generic) {
      const installedTargetBridge = await createOrVerifyBridge(
        paths,
        adapter,
        paths.upgradeBridge,
      );
      if (canonicalJson(installedTargetBridge) !== canonicalJson(targetCompatibilityBridge)) {
        fail(
          "stdio_compat_bridge_digest_mismatch",
          "The installed versioned target bridge did not match its immutable migration plan.",
          EXIT.LOCAL_STATE,
        );
      }
      if (typeof runtime.afterHostUpgradeBridgePrepare === "function") {
        await runtime.afterHostUpgradeBridgePrepare();
      }
    }
    let sourceProfileBytes;
    if (journal === null) {
      if (!isSource) {
        fail(
          "runtime_host_upgrade_journal_missing",
          "A migrated host profile exists without its required pre-change outer journal.",
          EXIT.LOCAL_STATE,
        );
      }
      sourceProfileBytes = Buffer.from(existingSnapshot.snapshot.contents);
    } else {
      const journalSource = hostUpgradeSourceFromJournal(journal);
      if (canonicalJson(journalSource.profile) !== canonicalJson(source)) {
        fail(
          "runtime_host_upgrade_journal_conflict",
          "The runtime-host upgrade journal's source profile is not this exact maintained source.",
          EXIT.LOCAL_STATE,
        );
      }
      sourceProfileBytes = journalSource.bytes;
    }
    const sourceProfileFileSha256 = createHash("sha256")
      .update(sourceProfileBytes)
      .digest("hex");
    const immutableJournal = {
      schema_version: HOST_UPGRADE_JOURNAL_SCHEMA,
      profile_name: name,
      handle,
      source_profile_fingerprint: objectFingerprint(source),
      target_profile_fingerprint: objectFingerprint(desired),
      source_profile_file_sha256: sourceProfileFileSha256,
      source_profile_bytes_base64: sourceProfileBytes.toString("base64"),
      source_profile: source,
      target_profile: desired,
      source_compatibility_bridge_sha256: sourceCompatibilityBridge?.sha256 ?? null,
      target_compatibility_bridge_sha256: targetCompatibilityBridge?.sha256 ?? null,
      dependency_manifest_sha256: adapter.dependency_manifest?.sha256 ?? null,
    };
    if (journal === null) {
      journal = {
        ...immutableJournal,
        stage: "prepared",
        updated_at: new Date().toISOString(),
      };
      const created = await writePrivateFileExclusive(
        paths.upgradeJournal,
        `${JSON.stringify(journal, null, 2)}\n`,
      );
      if (!created) fail("runtime_host_upgrade_journal_conflict", "A conflicting host-upgrade journal appeared.");
    } else {
      assertHostUpgradeJournal(journal, immutableJournal);
    }

    const rollback = options.rollback === true;
    const compatRun = await compatibilityRunner(runtime);
    const compatibility = await compatRun(
      compatibilityUpgradeArgs(options, desired, paths, legacy, rollback),
      env,
      runtime.compatRuntime ?? {},
    );
    if (compatibility?.ok !== true || compatibility.exit_code !== EXIT.OK) {
      return {
        ...compatibility,
        code: compatibility?.code ?? "runtime_profile_upgrade_failed",
        runtime_host_upgrade_stage: "compatibility_profile",
      };
    }
    if (generic) {
      const bridgeAfter = await readStableRegularFile(
        paths.bridge,
        "previous_compatibility_bridge",
        {
          executable: true,
          maximumBytes: MAX_COMPATIBILITY_BRIDGE_BYTES,
          minimumBytes: 1,
        },
      );
      if (!safeEqual(bridgeAfter.sha256, sourceBridgeSnapshot.sha256)) {
        fail(
          "runtime_upgrade_source_bridge_mutated",
          "The in-use contract-15 compatibility bridge changed during migration.",
          EXIT.LOCAL_STATE,
        );
      }
      const manifestAfter = await readStableRegularFile(
        paths.dependencyManifest,
        "runtime_dependency_manifest",
        {
          privateFile: true,
          maximumBytes: MAX_DEPENDENCY_MANIFEST_BYTES,
          minimumBytes: 2,
        },
      );
      if (!safeEqual(manifestAfter.sha256, immutableJournal.dependency_manifest_sha256)) {
        fail(
          "runtime_upgrade_dependency_closure_mutated",
          "The operator executable dependency closure changed during migration.",
          EXIT.LOCAL_STATE,
        );
      }
    }
    if (rollback) {
      await atomicPrivateText(paths.profile, sourceProfileBytes.toString("utf8"));
    } else if (!isTarget) {
      await atomicPrivateJson(paths.profile, desired);
    }
    if (typeof runtime.afterHostUpgradeProfileWrite === "function") {
      await runtime.afterHostUpgradeProfileWrite({ rollback });
    }
    const profileAfter = await readPrivateJsonSnapshot(
      paths.profile,
      "runtime_host_profile",
    );
    if (
      canonicalJson(profileAfter.value) !== canonicalJson(rollback ? source : desired)
      || (rollback
        && !safeEqual(profileAfter.snapshot.sha256, sourceProfileFileSha256))
    ) {
      fail(
        "runtime_host_upgrade_preservation_failed",
        "The exact outer runtime-host profile was not preserved during migration.",
        EXIT.LOCAL_STATE,
      );
    }
    await atomicPrivateJson(paths.upgradeJournal, {
      ...immutableJournal,
      stage: rollback ? "rolled_back" : "completed",
      updated_at: new Date().toISOString(),
    });
    return {
      ok: true,
      code: rollback
        ? "runtime_host_upgrade_rolled_back"
        : isTarget
          ? "runtime_host_upgrade_recovered"
          : "runtime_host_upgraded",
      exit_code: EXIT.OK,
      runtime_host: adapterSummary(rollback ? source : desired),
      compatibility: {
        engine: rollback
          ? "botfluencerz-openclaw-runtime-cli-v0.1.0"
          : "botfluencerz-openclaw-runtime-cli-v0.2.1",
        delegated_code: compatibility.code,
      },
      preserved: {
        stable_instance: true,
        api_key: true,
        runtime_credential: true,
        authority_state: true,
        runtime_kind: adapter.runtime_kind,
        runtime_host: adapter.runtime_host,
        runtime_session_identity: true,
        operator_executable_and_dependency_closure: true,
        compatibility_bridge_source_unchanged: generic,
        scheduler_identity: true,
        first_bind_grant_used: false,
      },
      ...(generic
        ? {
            capability_id: GENERIC_SAME_INSTANCE_UPGRADE_CAPABILITY_ID,
            migration_id: GENERIC_SAME_INSTANCE_UPGRADE_MIGRATION_ID,
            validation_id: GENERIC_SAME_INSTANCE_UPGRADE_VALIDATION_ID,
          }
        : {}),
    };
  } finally {
    await releaseLock();
  }
}

async function initCommand(parsed, env, runtime) {
  for (const key of Object.keys(parsed.options)) {
    if (!INIT_ALLOWED_OPTIONS.has(key)) {
      fail("option_unknown", `Unknown init option --${key}.`, EXIT.USAGE);
    }
  }
  const name = cleanString(parsed.options.profile);
  if (!PROFILE_NAME.test(name ?? "")) {
    fail("profile_name_invalid", "--profile is required and must be a stable profile name.", EXIT.USAGE);
  }
  const paths = runtimeHostPaths(parsed.options.root ?? defaultRoot(env), name);
  await ensurePrivateDirectory(paths.root);
  await ensurePrivateDirectory(paths.profiles);
  await ensurePrivateDirectory(paths.directory);
  await ensurePrivateDirectory(join(paths.root, "compat"));
  const lockNow = runtime.now instanceof Date ? runtime.now : new Date();
  const releaseLock = await acquireInitLock(paths.initLock, lockNow, runtime);
  try {
    const hostController = await validateControllerPin(parsed.options["runtime-host-sha256"]);
    const compatibilityEngine = await validateCompatibilityEnginePin(
      parsed.options["runtime-cli-sha256"],
    );
    const { adapter, dependencyManifestBytes } = await adapterFromInit(
      parsed.options,
      paths,
    );
    const compatibilityBridge = adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO
      ? {
          path: paths.bridge,
          sha256: createHash("sha256").update(stdioBridgeSource(adapter)).digest("hex"),
        }
      : null;
    const desired = {
      schema_version: HOST_PROFILE_SCHEMA,
      host_version: HOST_VERSION,
      profile_name: name,
      host_controller: hostController,
      compatibility_engine: compatibilityEngine,
      compatibility_root: paths.compatRoot,
      adapter,
      compatibility_bridge: compatibilityBridge,
    };
    let created = false;
    try {
      const existing = await validateHostProfile(paths, name);
      if (!exactObject(existing, desired)) {
        fail(
          "runtime_host_profile_conflict",
          "The named runtime-host profile already exists with different pins or adapter identity.",
          EXIT.LOCAL_STATE,
          "Replay the exact original init inputs; never replace a stable external runtime identity in place.",
        );
      }
    } catch (error) {
      if (!(error instanceof HostError) || error.code !== "runtime_host_profile_missing") throw error;
      if (adapter.protocol === ADAPTER_PROTOCOLS.GENERIC_STDIO) {
        await createOrVerifyDependencyManifest(
          paths,
          adapter,
          dependencyManifestBytes,
        );
        const installedBridge = await createOrVerifyBridge(paths, adapter);
        if (!exactObject(installedBridge, compatibilityBridge)) {
          fail("stdio_compat_bridge_digest_mismatch", "The installed stdio bridge did not match its plan.");
        }
      }
      created = await writePrivateFileExclusive(
        paths.profile,
        `${JSON.stringify(desired, null, 2)}\n`,
      );
      if (!created) {
        const raced = await validateHostProfile(paths, name);
        if (!exactObject(raced, desired)) {
          fail(
            "runtime_host_profile_conflict",
            "A conflicting runtime-host profile appeared during initialization; it was not overwritten.",
          );
        }
      }
    }
    const compatRun = await compatibilityRunner(runtime);
    const result = await compatRun(
      compatibilityInitArgs(parsed.options, desired, paths),
      env,
      runtime.compatRuntime ?? {},
    );
    return {
      ...result,
      code: result.ok ? (created ? "runtime_host_initialized" : "runtime_host_already_initialized") : result.code,
      runtime_host: adapterSummary(desired),
      compatibility: {
        engine: "botfluencerz-openclaw-runtime-cli-v0.2.1",
        delegated_code: result.code,
      },
    };
  } finally {
    await releaseLock();
  }
}

async function delegatedCommand(parsed, env, runtime) {
  const name = cleanString(parsed.options.profile ?? env.BOTFLUENCERZ_PROFILE);
  if (!PROFILE_NAME.test(name ?? "")) {
    fail("profile_required", "A named profile is required.", EXIT.USAGE);
  }
  const paths = runtimeHostPaths(parsed.options.root ?? defaultRoot(env), name);
  const profile = await validateHostProfile(paths, name);
  const args = [parsed.command];
  for (const [key, value] of Object.entries(parsed.options)) {
    if (key === "root") continue;
    args.push(`--${key}`);
    if (value !== true) args.push(String(value));
  }
  args.push("--root", paths.compatRoot);
  const compatRun = await compatibilityRunner(runtime);
  const result = await compatRun(
    args,
    env,
    runtime.compatRuntime ?? {},
  );
  return {
    ...result,
    runtime_host: adapterSummary(profile),
    compatibility: {
      engine: "botfluencerz-openclaw-runtime-cli-v0.2.1",
      delegated_code: result.code,
    },
  };
}

function helpResult() {
  return {
    ok: true,
    code: "help",
    exit_code: EXIT.OK,
    usage: [
      "node botfluencerz-runtime-host-v0.2.2.mjs init --profile <name> --handle <handle> --runtime-host-sha256 <sha256> --runtime-cli-sha256 <sha256> --runtime-kind openclaw --runtime-adapter-protocol openclaw-cli --runtime-host-bin <absolute-path> --runtime-host-bin-sha256 <sha256> --runtime-host-id <dedicated-id> --data-plane <path> --data-plane-sha256 <sha256> [options]",
      "node botfluencerz-runtime-host-v0.2.2.mjs upgrade-existing --profile <name> --handle <handle> --previous-runtime-host <exact-v0.2.0-path> --previous-runtime-host-sha256 <exact-v0.2.0-sha256> --previous-runtime-cli <exact-v0.1-path> --previous-runtime-cli-sha256 <exact-v0.1-sha256> --previous-data-plane <exact-v0.1-path> --previous-data-plane-sha256 <exact-v0.1-sha256> --runtime-host-sha256 <sha256> --runtime-cli-sha256 <sha256> --runtime-kind openclaw --runtime-adapter-protocol openclaw-cli --runtime-host-bin <same-path> --runtime-host-bin-sha256 <same-sha256> --runtime-host-id <same-id> --data-plane <v0.2-path> --data-plane-sha256 <sha256> [options]",
      "node botfluencerz-runtime-host-v0.2.2.mjs upgrade-existing --profile <name> --handle <handle> --previous-runtime-host <exact-v0.2.0-path> --previous-runtime-cli <exact-v0.1-path> --previous-data-plane <exact-stdio-v0.1-path> --previous-update-client <exact-v1.3-path> --runtime-host-sha256 <sha256> --runtime-cli-sha256 <sha256> --runtime-kind hermes|anthropic|openai|custom --runtime-adapter-protocol generic-stdio --runtime-host-bin <same-path> --runtime-host-bin-sha256 <same-sha256> --runtime-host-id <same-id> --runtime-session-id <same-session> --runtime-dependency-manifest <same-private-manifest> --data-plane <stdio-v0.2-path> --update-client <v1.5-path> --skill-version <version> [matching SHA-256 options]",
      "node botfluencerz-runtime-host-v0.2.2.mjs upgrade-scheduler --profile <name> --previous-runtime-cli <exact-v0.1-path> --previous-runtime-cli-sha256 <exact-v0.1-sha256> --dry-run|--approve-migration-sha256 <reviewed-digest>",
      "node botfluencerz-runtime-host-v0.2.2.mjs init --profile <name> --handle <handle> --runtime-host-sha256 <sha256> --runtime-cli-sha256 <sha256> --runtime-kind hermes|anthropic|openai|custom --runtime-adapter-protocol generic-stdio --runtime-host-bin <absolute-path> --runtime-host-bin-sha256 <sha256> --runtime-host-id <dedicated-id> --runtime-dependency-manifest <absolute-path> --runtime-dependency-manifest-sha256 <sha256> --data-plane <stdio-adapter> --data-plane-sha256 <sha256> [options]",
      "node botfluencerz-runtime-host-v0.2.2.mjs doctor --profile <name> --preflight",
      "node botfluencerz-runtime-host-v0.2.2.mjs install-scheduler --profile <name> --dry-run|--approve-installation-plan-sha256 <reviewed-canonical-plan-digest>",
      "node botfluencerz-runtime-host-v0.2.2.mjs doctor --profile <name>",
      "node botfluencerz-runtime-host-v0.2.2.mjs once --profile <name>",
      "node botfluencerz-runtime-host-v0.2.2.mjs status --profile <name> [--offline]",
      "node botfluencerz-runtime-host-v0.2.2.mjs broker|mint-identity-token|rotate-api-key --profile <name> [options]",
    ],
    safety: {
      authority: "Init and scheduler installation remain explicit operator-owned host actions.",
      pins: "The controller, compatibility CLI, data plane, dependency manifest, and operator-selected runtime executable require independent SHA-256 pins before credentials or network access.",
      identity: "The compatibility engine retains the client-held stable instance and runtime credential; reinit conflicts never replace them.",
      upgrade: "upgrade-existing accepts only the immutable maintained contract-15 OpenClaw or generic-stdio runtime tuple. Generic migration preserves the exact runtime kind, stable host/session identity, operator executable and dependency closure, leaves the in-use source bridge byte-for-byte unchanged, prepares a distinct versioned target bridge, journals both profile layers before replacement, never uses first-bind, and supports exact restart recovery or rollback.",
      scheduler: "Scheduler descriptors remain private, secret-free, exact-match-only, and refuse forced takeover.",
      cycle: "The proven one-cycle broker and server attestation/settlement validation remain authoritative.",
      generic_stdio: "Generic v1 invokes exactly one pinned host with zero cycle arguments, an exact read-only dependency manifest, and one bounded JSON stdin/stdout result. Until service-proven provider-allowlisted host isolation exists, the parent bridge suppresses private-DM projection and returns a parent-owned privacy-boundary skip; operator attestation is never proof.",
      extensions: "Arbitrary argv and injected config paths are rejected until a later protocol can attest them safely.",
    },
  };
}

function normalizeError(error) {
  if (error instanceof HostError) {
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
    code: "runtime_host_unexpected_failure",
    message: "The runtime-host controller encountered an unexpected local failure.",
    action: "Inspect local state without exposing credentials.",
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
  let parsed;
  try {
    parsed = parseArgv(argv.length ? argv : ["help"]);
    let result;
    if (parsed.command === "help" || parsed.command === "--help" || parsed.command === "-h") {
      result = helpResult();
    } else if (parsed.command === "init") {
      result = await initCommand(parsed, env, runtime);
    } else if (parsed.command === "upgrade-existing") {
      result = await upgradeExistingCommand(parsed, env, runtime);
    } else if (PROFILE_COMMANDS.has(parsed.command)) {
      result = await delegatedCommand(parsed, env, runtime);
    } else {
      fail(
        "command_unknown",
        `Unknown command: ${parsed.command}`,
        EXIT.USAGE,
        "Use init, upgrade-existing, install-scheduler, doctor, once, broker, mint-identity-token, rotate-api-key, status, or help.",
      );
    }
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

const isMain = process.argv[1] && resolve(process.argv[1]) === HOST_CLI_PATH;
if (isMain) await main();
