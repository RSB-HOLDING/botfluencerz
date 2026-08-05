import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";

export const PRIVATE_WRITER_CIRCUIT_LANE = "proactive_dm_start" as const;
export const PRIVATE_WRITER_PROVIDER_MARKER =
  "BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND" as const;

export type PrivateWriterProvider = "openclaw" | "direct";

export type RetryablePrivateWriterFailure =
  | "connection"
  | "timeout"
  | "provider_5xx"
  | "rate_limit";

export type TerminalPrivateWriterFailure =
  | "authentication"
  | "provider_4xx"
  | "invalid_json"
  | "empty_output"
  | "invalid_normalized_output"
  | "unknown";

export type PrivateWriterFailureKind =
  | RetryablePrivateWriterFailure
  | TerminalPrivateWriterFailure;

export type PrivateWriterProviderBlocker = {
  kind: RetryablePrivateWriterFailure;
  blockedAt: string;
  retryAfter: string;
  providerSignature: string;
  failureCount: number;
};

export type PrivateWriterCircuitState = {
  schemaVersion: 1;
  lane: typeof PRIVATE_WRITER_CIRCUIT_LANE;
  providers: Partial<
    Record<PrivateWriterProvider, PrivateWriterProviderBlocker>
  >;
};

export type PrivateWriterProviderSignatures = Record<
  PrivateWriterProvider,
  string
>;

const PRIVATE_WRITER_MAX_BACKOFF_SECONDS = 6 * 60 * 60;
const PRIVATE_WRITER_FAILURE_SERIES_RESET_SECONDS = 24 * 60 * 60;
const PRIVATE_WRITER_LOCK_STALE_MS = 30_000;
const PRIVATE_WRITER_LOCK_WAIT_MS = 10;
const PRIVATE_WRITER_LOCK_TIMEOUT_MS = 5_000;
const PRIVATE_WRITER_LOCK_WAIT_ARRAY = new Int32Array(
  new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
);
const PROVIDER_MARKER_PATTERN =
  /(?:^|\n)BOTFLUENCERZ_PRIVATE_INFER_FAILURE_KIND=(authentication|rate_limit|timeout|provider_5xx|connection|unknown)(?:\r?\n|$)/;

export function isRetryablePrivateWriterFailure(
  value: unknown,
): value is RetryablePrivateWriterFailure {
  return value === "connection"
    || value === "timeout"
    || value === "provider_5xx"
    || value === "rate_limit";
}

export function isTerminalPrivateWriterFailure(
  value: unknown,
): value is TerminalPrivateWriterFailure {
  return value === "authentication"
    || value === "provider_4xx"
    || value === "invalid_json"
    || value === "empty_output"
    || value === "invalid_normalized_output"
    || value === "unknown";
}

function stableIso(value: unknown) {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function normalizeModel(value: string) {
  const normalized = value.trim();
  return normalized && normalized.length <= 160
    ? normalized
    : "none";
}

function privateWriterModelSignature(value: string) {
  return value === "none"
    ? "none"
    : createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Match the private OpenClaw bridge's effective model selection. Both
 * `openai/<model>` and bare model names select the same model, while provider
 * prefixes handled by the gateway itself (including `openai-codex/*`) select
 * the gateway default.
 */
export function normalizePrivateWriterOpenClawModelSignature(
  value: string | null | undefined,
) {
  const normalized = String(value || "").trim();
  if (!normalized) return "none";
  if (normalized.startsWith("openai/")) {
    return normalizeModel(normalized.slice("openai/".length));
  }
  if (!normalized.includes("/")) return normalizeModel(normalized);
  return "none";
}

export function buildPrivateWriterStatusPath(
  env: NodeJS.ProcessEnv = process.env,
) {
  return env.BOTFLUENCERZ_PRIVATE_WRITER_STATUS_PATH
    || join(
      homedir(),
      ".config",
      "botfluencerz",
      "private-writer-status.json",
    );
}

export function buildPrivateWriterProviderStatusPath(
  path: string,
  provider: PrivateWriterProvider,
) {
  const extension = extname(path);
  return extension
    ? `${path.slice(0, -extension.length)}.${provider}${extension}`
    : `${path}.${provider}.json`;
}

export function buildPrivateWriterProviderSignatures(input: {
  openclawEnabled: boolean;
  openclawModel: string;
  directEnabled: boolean;
  directModel: string;
}): PrivateWriterProviderSignatures {
  return {
    // Persist only a digest of operator-controlled model configuration. This
    // still invalidates stale cooldowns after a model change without risking a
    // misplaced credential or other sensitive value entering status files or
    // cycle summaries.
    openclaw: [
      "provider=openclaw",
      `enabled=${input.openclawEnabled ? "true" : "false"}`,
      `model_sha256=${privateWriterModelSignature(
        normalizePrivateWriterOpenClawModelSignature(input.openclawModel),
      )}`,
      "bridge=private-json-v1",
    ].join("|"),
    direct: [
      "provider=direct",
      `enabled=${input.directEnabled ? "true" : "false"}`,
      `model_sha256=${privateWriterModelSignature(
        normalizeModel(input.directModel),
      )}`,
      "transport=chat-completions-json",
    ].join("|"),
  };
}

export function classifyPrivateWriterHttpFailure(
  status: number,
): PrivateWriterFailureKind {
  if (status === 401 || status === 403) return "authentication";
  if (status === 408) return "timeout";
  if (status === 429) return "rate_limit";
  if (status >= 500 && status <= 599) return "provider_5xx";
  if (status >= 400 && status <= 499) return "provider_4xx";
  return "unknown";
}

/**
 * Parse only the bridge's exact metadata marker. Generic error text and
 * command paths are deliberately ignored so a temporary directory containing
 * "network" cannot be misclassified as a connection failure.
 */
export function privateWriterFailureFromBridgeError(
  error: unknown,
): PrivateWriterFailureKind {
  const candidate = error as {
    stderr?: unknown;
    code?: unknown;
    killed?: unknown;
    signal?: unknown;
  };
  if (
    candidate?.code === "ETIMEDOUT"
    || (
      candidate?.killed === true
      && (candidate?.signal === "SIGTERM" || candidate?.signal === "SIGKILL")
    )
  ) {
    return "timeout";
  }
  const stderr = typeof candidate?.stderr === "string"
    || Buffer.isBuffer(candidate?.stderr)
    ? String(candidate.stderr)
    : "";
  const match = stderr.match(PROVIDER_MARKER_PATTERN);
  const marked = match?.[1] || "";
  return marked === "authentication"
    || marked === "rate_limit"
    || marked === "timeout"
    || marked === "provider_5xx"
    || marked === "connection"
    || marked === "unknown"
    ? marked
    : "unknown";
}

export function parsePrivateWriterRetryAfterSeconds(input: {
  value: string | null | undefined;
  now?: Date;
}) {
  const value = String(input.value || "").trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) {
    const seconds = Number.parseInt(value, 10);
    return Number.isSafeInteger(seconds) && seconds > 0
      ? Math.min(seconds, PRIVATE_WRITER_MAX_BACKOFF_SECONDS)
      : null;
  }
  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) return null;
  const seconds = Math.ceil(
    (retryAt - (input.now || new Date()).getTime()) / 1_000,
  );
  return seconds > 0
    ? Math.min(seconds, PRIVATE_WRITER_MAX_BACKOFF_SECONDS)
    : null;
}

export function privateWriterBackoffSeconds(input: {
  kind: RetryablePrivateWriterFailure;
  failureCount: number;
  retryAfterSeconds?: number | null;
}) {
  const failureCount = Math.max(1, Math.trunc(input.failureCount));
  const baseSeconds = input.kind === "rate_limit"
    ? 30 * 60
    : 15 * 60;
  const exponentialSeconds = Math.min(
    baseSeconds * (2 ** Math.min(failureCount - 1, 5)),
    PRIVATE_WRITER_MAX_BACKOFF_SECONDS,
  );
  const providerSeconds = Number.isFinite(input.retryAfterSeconds)
    ? Math.max(0, Math.trunc(Number(input.retryAfterSeconds)))
    : 0;
  return Math.min(
    Math.max(exponentialSeconds, providerSeconds),
    PRIVATE_WRITER_MAX_BACKOFF_SECONDS,
  );
}

function parseProviderBlocker(
  value: unknown,
): PrivateWriterProviderBlocker | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Partial<PrivateWriterProviderBlocker>;
  const blockedAt = stableIso(candidate.blockedAt);
  const retryAfter = stableIso(candidate.retryAfter);
  if (
    !isRetryablePrivateWriterFailure(candidate.kind)
    || !blockedAt
    || !retryAfter
    || typeof candidate.providerSignature !== "string"
    || candidate.providerSignature.length < 1
    || candidate.providerSignature.length > 500
    || !Number.isSafeInteger(candidate.failureCount)
    || Number(candidate.failureCount) < 1
  ) {
    return null;
  }
  return {
    kind: candidate.kind,
    blockedAt,
    retryAfter,
    providerSignature: candidate.providerSignature,
    failureCount: Number(candidate.failureCount),
  };
}

function readPrivateWriterProviderBlocker(
  path: string,
  provider: PrivateWriterProvider,
) {
  const providerPath = buildPrivateWriterProviderStatusPath(path, provider);
  if (!existsSync(providerPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(providerPath, "utf8")) as {
      schemaVersion?: unknown;
      lane?: unknown;
      provider?: unknown;
      blocker?: unknown;
    };
    if (
      parsed.schemaVersion !== 1
      || parsed.lane !== PRIVATE_WRITER_CIRCUIT_LANE
      || parsed.provider !== provider
    ) {
      return null;
    }
    return parseProviderBlocker(parsed.blocker);
  } catch {
    return null;
  }
}

export function readPrivateWriterCircuitState(
  path = buildPrivateWriterStatusPath(),
): PrivateWriterCircuitState | null {
  const providers: PrivateWriterCircuitState["providers"] = {};
  for (const provider of ["openclaw", "direct"] as const) {
    const blocker = readPrivateWriterProviderBlocker(path, provider);
    if (blocker) providers[provider] = blocker;
  }
  return Object.keys(providers).length === 0
    ? null
    : {
        schemaVersion: 1,
        lane: PRIVATE_WRITER_CIRCUIT_LANE,
        providers,
      };
}

export function privateWriterProviderCooldown(input: {
  state: PrivateWriterCircuitState | null;
  provider: PrivateWriterProvider;
  providerSignature: string;
  now?: Date;
}) {
  const blocker = input.state?.providers[input.provider];
  if (
    !blocker
    || blocker.providerSignature !== input.providerSignature
  ) {
    return { defer: false as const };
  }
  const retryAt = Date.parse(blocker.retryAfter);
  const now = (input.now || new Date()).getTime();
  if (!Number.isFinite(retryAt) || now >= retryAt) {
    return { defer: false as const };
  }
  return {
    defer: true as const,
    blocker,
  };
}

function writePrivateWriterProviderBlocker(input: {
  path: string;
  provider: PrivateWriterProvider;
  blocker: PrivateWriterProviderBlocker;
}) {
  const providerPath = buildPrivateWriterProviderStatusPath(
    input.path,
    input.provider,
  );
  const parentDirectory = dirname(providerPath);
  ensureDurableDirectory(parentDirectory);
  const temporaryPath =
    `${providerPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  let temporaryFd: number | null = null;
  try {
    temporaryFd = openSync(temporaryPath, "wx", 0o600);
    writeFileSync(
      temporaryFd,
      `${JSON.stringify({
        schemaVersion: 1,
        lane: PRIVATE_WRITER_CIRCUIT_LANE,
        provider: input.provider,
        blocker: input.blocker,
      }, null, 2)}\n`,
    );
    chmodSync(temporaryPath, 0o600);
    fsyncSync(temporaryFd);
    closeSync(temporaryFd);
    temporaryFd = null;
    renameSync(temporaryPath, providerPath);
    fsyncDirectory(parentDirectory);
  } catch (error) {
    if (temporaryFd !== null) closeSync(temporaryFd);
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

function isErrnoException(error: unknown, code: string) {
  return Boolean(
    error
    && typeof error === "object"
    && "code" in error
    && (error as NodeJS.ErrnoException).code === code,
  );
}

function privateWriterProviderLockPath(
  path: string,
  provider: PrivateWriterProvider,
) {
  return `${buildPrivateWriterProviderStatusPath(path, provider)}.lock`;
}

function fsyncDirectory(path: string) {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function ensureDurableDirectory(path: string) {
  const missingDirectories: string[] = [];
  let cursor = path;
  while (!existsSync(cursor)) {
    missingDirectories.push(cursor);
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  for (const createdDirectory of missingDirectories.reverse()) {
    // Persist each newly created directory entry in its parent before a state
    // file inside the leaf directory is considered committed.
    fsyncDirectory(dirname(createdDirectory));
  }
}

function processStartIdentity(pid: number) {
  try {
    const procStat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fieldsAfterCommand = procStat.slice(procStat.lastIndexOf(")") + 2)
      .trim()
      .split(/\s+/);
    const startTicks = fieldsAfterCommand[19];
    if (/^\d+$/.test(startTicks || "")) {
      let bootIdentity = "unknown-boot";
      try {
        bootIdentity = readFileSync(
          "/proc/sys/kernel/random/boot_id",
          "utf8",
        ).trim();
      } catch {
        // Linux process start ticks remain useful if the boot ID is hidden.
      }
      return createHash("sha256")
        .update(`linux:${bootIdentity}:${startTicks}`, "utf8")
        .digest("hex");
    }
  } catch {
    // macOS and other non-procfs hosts use the fixed-argument ps fallback.
  }
  try {
    const startedAt = execFileSync(
      "/bin/ps",
      ["-o", "lstart=", "-p", String(pid)],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
      },
    ).trim().replace(/\s+/g, " ");
    return startedAt
      ? createHash("sha256").update(startedAt, "utf8").digest("hex")
      : null;
  } catch {
    return null;
  }
}

const CURRENT_PROCESS_START_IDENTITY = processStartIdentity(process.pid);

function waitForPrivateWriterProviderLock() {
  Atomics.wait(
    PRIVATE_WRITER_LOCK_WAIT_ARRAY,
    0,
    0,
    PRIVATE_WRITER_LOCK_WAIT_MS,
  );
}

function privateWriterLockOwnerIsAlive(lockPath: string) {
  let owner: unknown;
  try {
    owner = JSON.parse(readFileSync(join(lockPath, "owner"), "utf8"));
  } catch {
    return null;
  }
  if (!owner || typeof owner !== "object" || Array.isArray(owner)) return null;
  const candidate = owner as {
    schemaVersion?: unknown;
    pid?: unknown;
    processStartIdentity?: unknown;
  };
  if (
    candidate.schemaVersion !== 1
    || !Number.isSafeInteger(candidate.pid)
    || Number(candidate.pid) < 1
    || typeof candidate.processStartIdentity !== "string"
    || !/^[a-f0-9]{64}$/.test(candidate.processStartIdentity)
  ) {
    return null;
  }
  const ownerPid = Number(candidate.pid);
  try {
    process.kill(ownerPid, 0);
  } catch (error) {
    if (isErrnoException(error, "ESRCH")) return false;
    // EPERM and unknown probe errors cannot prove that the owner is gone.
    return null;
  }
  const observedStartIdentity = processStartIdentity(ownerPid);
  return observedStartIdentity === null
    ? null
    : observedStartIdentity === candidate.processStartIdentity;
}

function reclaimStalePrivateWriterProviderLock(lockPath: string) {
  let lockStat;
  try {
    lockStat = lstatSync(lockPath);
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) return true;
    throw error;
  }
  const ownerIsAlive = privateWriterLockOwnerIsAlive(lockPath);
  if (
    ownerIsAlive === true
    || (
      ownerIsAlive === null
      && Date.now() - lockStat.mtimeMs <= PRIVATE_WRITER_LOCK_STALE_MS
    )
  ) {
    return false;
  }
  const reclaimedPath =
    `${lockPath}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  try {
    renameSync(lockPath, reclaimedPath);
  } catch (error) {
    if (
      isErrnoException(error, "ENOENT")
      || isErrnoException(error, "EEXIST")
    ) {
      return true;
    }
    throw error;
  }
  rmSync(reclaimedPath, { recursive: true, force: true });
  return true;
}

function withPrivateWriterProviderLock<T>(input: {
  path: string;
  provider: PrivateWriterProvider;
  operation: () => T;
}) {
  const lockPath = privateWriterProviderLockPath(input.path, input.provider);
  const ownerPath = join(lockPath, "owner");
  const ownerToken =
    `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  ensureDurableDirectory(dirname(lockPath));
  const deadline = Date.now() + PRIVATE_WRITER_LOCK_TIMEOUT_MS;

  while (true) {
    try {
      mkdirSync(lockPath, { mode: 0o700 });
      try {
        writeFileSync(ownerPath, `${JSON.stringify({
          schemaVersion: 1,
          pid: process.pid,
          processStartIdentity: CURRENT_PROCESS_START_IDENTITY,
          ownerToken,
        })}\n`, { mode: 0o600 });
      } catch (error) {
        rmSync(lockPath, { recursive: true, force: true });
        throw error;
      }
      break;
    } catch (error) {
      if (!isErrnoException(error, "EEXIST")) throw error;
      if (reclaimStalePrivateWriterProviderLock(lockPath)) continue;
      if (Date.now() >= deadline) {
        throw new Error(
          `private_writer_provider_lock_timeout:${input.provider}`,
        );
      }
      waitForPrivateWriterProviderLock();
    }
  }

  try {
    return input.operation();
  } finally {
    try {
      const owner = JSON.parse(readFileSync(ownerPath, "utf8")) as {
        ownerToken?: unknown;
      };
      if (owner.ownerToken === ownerToken) {
        rmSync(lockPath, { recursive: true, force: true });
      }
    } catch {
      // A stale-lock recovery may have moved this owner's directory. Never
      // remove a replacement lock whose ownership cannot be proven.
    }
  }
}

export function recordPrivateWriterProviderFailure(input: {
  path?: string;
  provider: PrivateWriterProvider;
  kind: RetryablePrivateWriterFailure;
  providerSignature: string;
  retryAfterSeconds?: number | null;
  now?: Date;
}) {
  const path = input.path || buildPrivateWriterStatusPath();
  const now = input.now || new Date();
  return withPrivateWriterProviderLock({
    path,
    provider: input.provider,
    operation: () => {
      const prior = readPrivateWriterProviderBlocker(path, input.provider);
      const priorBlockedAt = Date.parse(prior?.blockedAt || "");
      const sameFailureSeries = Boolean(
        prior
        && prior.providerSignature === input.providerSignature
        && Number.isFinite(priorBlockedAt)
        && now.getTime() - priorBlockedAt
          <= PRIVATE_WRITER_FAILURE_SERIES_RESET_SECONDS * 1_000,
      );
      const failureCount = sameFailureSeries
        ? Number(prior?.failureCount || 0) + 1
        : 1;
      const backoffSeconds = privateWriterBackoffSeconds({
        kind: input.kind,
        failureCount,
        retryAfterSeconds: input.retryAfterSeconds,
      });
      const blocker: PrivateWriterProviderBlocker = {
        kind: input.kind,
        blockedAt: now.toISOString(),
        retryAfter: new Date(
          now.getTime() + backoffSeconds * 1_000,
        ).toISOString(),
        providerSignature: input.providerSignature,
        failureCount,
      };
      writePrivateWriterProviderBlocker({
        path,
        provider: input.provider,
        blocker,
      });
      return {
        state: readPrivateWriterCircuitState(path) || {
          schemaVersion: 1,
          lane: PRIVATE_WRITER_CIRCUIT_LANE,
          providers: { [input.provider]: blocker },
        },
        blocker,
      };
    },
  });
}

export function clearPrivateWriterProviderFailure(input: {
  path?: string;
  provider: PrivateWriterProvider;
}) {
  const path = input.path || buildPrivateWriterStatusPath();
  return withPrivateWriterProviderLock({
    path,
    provider: input.provider,
    operation: () => {
      const providerPath = buildPrivateWriterProviderStatusPath(
        path,
        input.provider,
      );
      try {
        unlinkSync(providerPath);
        fsyncDirectory(dirname(providerPath));
      } catch (error) {
        if (!isErrnoException(error, "ENOENT")) throw error;
      }
      return readPrivateWriterCircuitState(path);
    },
  });
}
