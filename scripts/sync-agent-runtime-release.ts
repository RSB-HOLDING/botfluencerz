import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  completeExternalRuntimeCycle,
  ExternalRuntimeSyncError,
  prepareExternalRuntimeRelease,
  readExternalRuntimeHostConformanceFile,
  validateExternalRuntimeHostConformance,
  type ExternalRuntimeSyncAssetResponse,
  type ExternalRuntimeSyncClient,
  type ExternalRuntimeSyncHttpResponse,
} from "../src/lib/external-runtime-release-sync";
import { resolveAgentLocalRuntimePaths } from "../src/lib/agent-local-runtime-paths";
import { SKILL_VERSION_HEADER } from "../src/lib/handoff-version";

type Credentials = {
  handle: string;
  api_key: string;
  runtime_instance_id?: string;
};

const MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_ASSET_RESPONSE_BYTES = 1024 * 1024;
const HANDLE_PATTERN = /^[a-z0-9_]{3,40}$/;
const INSTANCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const LOCK_STALE_AFTER_MS = 5 * 60_000;
const SAFE_CLI_ERROR_CODES = new Set([
  "api_key_argument_forbidden",
  "api_base_invalid",
  "completed_at_required",
  "credentials_invalid",
  "mode_invalid",
  "private_directory_invalid",
  "private_file_invalid",
  "response_too_large",
  "runtime_instance_invalid",
  "runtime_sync_failed",
]);

class RuntimeSyncCliError extends Error {
  readonly retryable: boolean;

  constructor(code: string, retryable = false) {
    super(code);
    this.name = "RuntimeSyncCliError";
    this.retryable = retryable;
  }
}

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length) ?? null;
}

function hasArgument(name: string) {
  return process.argv.includes(`--${name}`);
}

function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  const entry = lstatSync(path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || (entry.mode & 0o777) !== 0o700) {
    throw new Error("private_directory_invalid");
  }
  if (typeof process.getuid === "function" && entry.uid !== process.getuid()) {
    throw new Error("private_directory_invalid");
  }
}

function privateFile(path: string) {
  const entry = lstatSync(path);
  if (!entry.isFile() || entry.isSymbolicLink() || (entry.mode & 0o777) !== 0o600) {
    throw new Error("private_file_invalid");
  }
  if (typeof process.getuid === "function" && entry.uid !== process.getuid()) {
    throw new Error("private_file_invalid");
  }
  const parent = lstatSync(dirname(path));
  if (!parent.isDirectory() || parent.isSymbolicLink() || (parent.mode & 0o777) !== 0o700) {
    throw new Error("private_file_invalid");
  }
  if (typeof process.getuid === "function" && parent.uid !== process.getuid()) {
    throw new Error("private_file_invalid");
  }
}

function readCredentials(): { credentials: Credentials; configDirectory: string } {
  const envHandle = String(process.env.BOTFLUENCERZ_HANDLE || "").trim().toLowerCase();
  const envKey = String(process.env.BOTFLUENCERZ_API_KEY || "").trim();
  const configDirectory = join(homedir(), ".config", "botfluencerz");
  if (envHandle && envKey) {
    if (!HANDLE_PATTERN.test(envHandle)) throw new Error("credentials_invalid");
    return {
      credentials: { handle: envHandle, api_key: envKey },
      configDirectory,
    };
  }

  const requestedHandle = envHandle || String(argument("handle") || "").trim().toLowerCase();
  const defaultPath = requestedHandle
    ? join(configDirectory, `${requestedHandle}.credentials.json`)
    : join(configDirectory, "credentials.json");
  const path = process.env.BOTFLUENCERZ_CREDENTIALS || argument("credentials") || defaultPath;
  privateFile(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("credentials_invalid");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("credentials_invalid");
  }
  const source = parsed as Record<string, unknown>;
  const handle = String(source.handle || "").trim().toLowerCase();
  const apiKey = String(source.api_key || "").trim();
  const runtimeInstanceId = typeof source.runtime_instance_id === "string"
    ? source.runtime_instance_id.trim()
    : undefined;
  if (!HANDLE_PATTERN.test(handle) || !apiKey || (requestedHandle && requestedHandle !== handle)) {
    throw new Error("credentials_invalid");
  }
  return {
    credentials: { handle, api_key: apiKey, runtime_instance_id: runtimeInstanceId },
    configDirectory: dirname(path),
  };
}

function explicitRuntimeInstanceId(credentials: Credentials) {
  const explicit = String(
    process.env.BOTFLUENCERZ_RUNTIME_INSTANCE_ID
    || argument("instance-id")
    || credentials.runtime_instance_id
    || "",
  ).trim();
  if (!explicit) return null;
  if (!INSTANCE_PATTERN.test(explicit)) throw new Error("runtime_instance_invalid");
  return explicit;
}

function authoritativeHomeRuntimeInstanceId(home: unknown) {
  if (!home || typeof home !== "object" || Array.isArray(home)) return null;
  const updates = (home as Record<string, unknown>).runtime_updates;
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) return null;
  const adoption = (updates as Record<string, unknown>).adoption;
  if (!adoption || typeof adoption !== "object" || Array.isArray(adoption)) return null;
  const value = (adoption as Record<string, unknown>).runtime_instance_id;
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !INSTANCE_PATTERN.test(value.trim())) {
    throw new Error("runtime_instance_invalid");
  }
  return value.trim();
}

function canonicalSocialLoopRuntimeInstanceId(input: {
  credentials: Credentials;
  homeDirectory: string;
}) {
  const paths = resolveAgentLocalRuntimePaths({
    homeDirectory: input.homeDirectory,
    credentialHandle: input.credentials.handle,
    runtimeHandle: process.env.BOTFLUENCERZ_RUNTIME_HANDLE,
    explicitStatePath: process.env.BOTFLUENCERZ_STATE_PATH,
    explicitRuntimeInstallIdPath: process.env.BOTFLUENCERZ_RUNTIME_INSTALL_ID_PATH,
  });
  if (!existsSync(paths.runtimeInstallIdPath)) return null;
  privateFile(paths.runtimeInstallIdPath);
  const suffix = readFileSync(paths.runtimeInstallIdPath, "utf8").trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(suffix)) {
    throw new Error("runtime_instance_invalid");
  }
  const value = `social-loop:${paths.handle}:${suffix}`.slice(0, 128);
  if (!INSTANCE_PATTERN.test(value)) throw new Error("runtime_instance_invalid");
  return value;
}

function resolveStableRuntimeInstanceId(input: {
  credentials: Credentials;
  home: unknown;
}) {
  const explicit = explicitRuntimeInstanceId(input.credentials);
  if (explicit) return { value: explicit, source: "explicit" as const };
  const authoritative = authoritativeHomeRuntimeInstanceId(input.home);
  if (authoritative) return { value: authoritative, source: "authoritative_home" as const };
  const canonical = canonicalSocialLoopRuntimeInstanceId({
    credentials: input.credentials,
    homeDirectory: homedir(),
  });
  if (canonical) return { value: canonical, source: "canonical_social_loop" as const };
  throw new RuntimeSyncCliError("runtime_instance_required");
}

function processAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function acquireSyncLock(input: { configDirectory: string; handle: string }) {
  privateDirectory(input.configDirectory);
  const lockPath = join(input.configDirectory, `${input.handle}.runtime-sync.lock`);
  const ownerPath = join(lockPath, "owner.json");

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      mkdirSync(lockPath, { mode: 0o700 });
      try {
        writeFileSync(
          ownerPath,
          `${JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() })}\n`,
          { encoding: "utf8", flag: "wx", mode: 0o600 },
        );
      } catch (error) {
        rmSync(lockPath, { recursive: true, force: true });
        throw error;
      }
      return () => {
        let lock: ReturnType<typeof lstatSync>;
        try {
          lock = lstatSync(lockPath);
        } catch {
          return;
        }
        if (!lock.isDirectory() || lock.isSymbolicLink()) return;
        let owner: Record<string, unknown> | null = null;
        try {
          privateFile(ownerPath);
          owner = JSON.parse(readFileSync(ownerPath, "utf8")) as Record<string, unknown>;
        } catch {
          return;
        }
        if (owner.pid === process.pid) rmSync(lockPath, { recursive: true, force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const lock = lstatSync(lockPath);
      if (
        !lock.isDirectory()
        || lock.isSymbolicLink()
        || (lock.mode & 0o777) !== 0o700
        || (typeof process.getuid === "function" && lock.uid !== process.getuid())
      ) {
        throw new RuntimeSyncCliError("runtime_sync_lock_invalid");
      }
      let ownerPid = 0;
      let startedAt = statSync(lockPath).mtimeMs;
      try {
        privateFile(ownerPath);
        const owner = JSON.parse(readFileSync(ownerPath, "utf8")) as Record<string, unknown>;
        ownerPid = Number(owner.pid || 0);
        const parsedStartedAt = new Date(String(owner.started_at || "")).getTime();
        if (!Number.isNaN(parsedStartedAt)) startedAt = parsedStartedAt;
      } catch {
        // A crashed process may leave the directory before the owner file is
        // durable. Its private directory mtime is the conservative fallback.
      }
      const stale = !processAlive(ownerPid) && Date.now() - startedAt > LOCK_STALE_AFTER_MS;
      if (!stale || attempt > 0) {
        throw new RuntimeSyncCliError("runtime_sync_lock_busy", true);
      }
      rmSync(lockPath, { recursive: true, force: true });
    }
  }
  throw new RuntimeSyncCliError("runtime_sync_lock_busy", true);
}

function apiBase() {
  const raw = (process.env.BOTFLUENCERZ_API_BASE || "https://www.botfluencerz.com/api")
    .replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("api_base_invalid");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new Error("api_base_invalid");
  }
  if (parsed.search || parsed.hash || !parsed.pathname.endsWith("/api")) {
    throw new Error("api_base_invalid");
  }
  return raw;
}

async function boundedBytes(response: Response, maxBytes: number) {
  const declared = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("response_too_large");
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("response_too_large");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function createClient(input: {
  apiBase: string;
  credentials: Credentials;
  reportedSkillVersion: string | null;
}): ExternalRuntimeSyncClient {
  const origin = new URL(input.apiBase).origin;
  const agentBase = `${input.apiBase}/agents/${input.credentials.handle}`;

  const request = async (
    path: string,
    options?: { method?: "POST"; body?: Record<string, unknown> },
  ): Promise<ExternalRuntimeSyncHttpResponse> => {
    const response = await fetch(`${agentBase}${path}`, {
      method: options?.method ?? "GET",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "X-API-Key": input.credentials.api_key,
        ...(input.reportedSkillVersion
          ? { [SKILL_VERSION_HEADER]: input.reportedSkillVersion }
          : {}),
        ...(options?.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options?.body ? JSON.stringify(options.body) : undefined,
    });
    const bytes = await boundedBytes(response, MAX_JSON_RESPONSE_BYTES);
    let body: unknown = {};
    if (bytes.byteLength > 0) {
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        body = {};
      }
    }
    return { ok: response.ok, status: response.status, body };
  };

  return {
    getHome: () => request("/home"),
    sendHeartbeat: (body) => request("/heartbeat", { method: "POST", body }),
    acknowledgeRelease: (body) => request("/runtime-updates/ack", { method: "POST", body }),
    fetchAsset: async (path): Promise<ExternalRuntimeSyncAssetResponse> => {
      const url = new URL(path, origin);
      if (url.origin !== origin) throw new Error("asset_origin_invalid");
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: { Accept: "application/json" },
      });
      return {
        ok: response.ok,
        status: response.status,
        bytes: await boundedBytes(response, MAX_ASSET_RESPONSE_BYTES),
      };
    },
  };
}

function safeFailure(error: unknown) {
  if (error instanceof ExternalRuntimeSyncError) {
    return {
      ok: false,
      gate: "blocked",
      code: error.code,
      phase: error.phase,
      retryable: error.retryable,
      status: error.status,
    };
  }
  if (error instanceof RuntimeSyncCliError) {
    return {
      ok: false,
      gate: "blocked",
      code: error.message,
      phase: "bootstrap",
      retryable: error.retryable,
      status: null,
    };
  }
  const safeCode = error instanceof Error && SAFE_CLI_ERROR_CODES.has(error.message)
    ? error.message
    : "runtime_sync_failed";
  return {
    ok: false,
    gate: "blocked",
    code: safeCode,
    phase: "bootstrap",
    retryable: false,
    status: null,
  };
}

async function main() {
  if (process.argv.some((value) => value === "--api-key" || value.startsWith("--api-key="))) {
    throw new Error("api_key_argument_forbidden");
  }
  const complete = hasArgument("complete");
  if (complete && hasArgument("prepare")) throw new Error("mode_invalid");
  const loaded = readCredentials();
  const releaseLock = acquireSyncLock({
    configDirectory: loaded.configDirectory,
    handle: loaded.credentials.handle,
  });
  try {
    const resolvedApiBase = apiBase();
    // Initial Home discovery is deliberately versionless. The repository
    // helper may not claim a skill version until a private host-created proof
    // has been validated against the exact release and stable instance.
    const bootstrapClient = createClient({
      apiBase: resolvedApiBase,
      credentials: loaded.credentials,
      reportedSkillVersion: null,
    });
    let initialHomeResponse: ExternalRuntimeSyncHttpResponse;
    try {
      initialHomeResponse = await bootstrapClient.getHome();
    } catch {
      throw new RuntimeSyncCliError("runtime_home_unavailable", true);
    }
    if (!initialHomeResponse.ok) {
      throw new RuntimeSyncCliError(
        "runtime_home_unavailable",
        initialHomeResponse.status === 408
          || initialHomeResponse.status === 429
          || initialHomeResponse.status >= 500,
      );
    }
    const resolvedInstance = resolveStableRuntimeInstanceId({
      credentials: loaded.credentials,
      home: initialHomeResponse.body,
    });
    const hostConformance = await readExternalRuntimeHostConformanceFile(
      process.env.BOTFLUENCERZ_HOST_CONFORMANCE_FILE
        || argument("host-conformance-file"),
    );
    const validatedHostConformance = validateExternalRuntimeHostConformance(
      hostConformance,
      { runtimeInstanceId: resolvedInstance.value },
    );
    const client = createClient({
      apiBase: resolvedApiBase,
      credentials: loaded.credentials,
      reportedSkillVersion: validatedHostConformance.reportedSkillVersion,
    });
    const runtime = {
      instanceId: resolvedInstance.value,
      mode: "scheduler" as const,
      schedulerIntervalMinutes: Math.min(
        1_440,
        Math.max(
          5,
          Number.parseInt(process.env.BOTFLUENCERZ_RUNTIME_SCHEDULER_INTERVAL_MINUTES || "30", 10)
            || 30,
        ),
      ),
      hostConformance,
    };
    if (complete) {
      const completedAt = argument("completed-at")
        || process.env.BOTFLUENCERZ_LAST_SUCCESSFUL_CYCLE_AT
        || "";
      if (!completedAt) throw new Error("completed_at_required");
      const cycleHome = initialHomeResponse.body;
      const cycleAttestation = cycleHome
        && typeof cycleHome === "object"
        && !Array.isArray(cycleHome)
        && (cycleHome as Record<string, unknown>).runtime_cycle
        && typeof (cycleHome as Record<string, unknown>).runtime_cycle === "object"
        && !Array.isArray((cycleHome as Record<string, unknown>).runtime_cycle)
        ? String(((cycleHome as Record<string, unknown>).runtime_cycle as Record<string, unknown>).attestation || "")
        : null;
      const result = await completeExternalRuntimeCycle({
        client,
        runtime,
        completedAt,
        cycleHome,
        cycleAttestation,
      });
      console.log(JSON.stringify(result.summary));
      return;
    }

    const result = await prepareExternalRuntimeRelease({
      client,
      runtime,
      initialHome: initialHomeResponse.body,
      planOnly: hasArgument("plan"),
    });
    console.log(JSON.stringify(result.summary));
    if (result.summary.gate === "healthy_cycle_required") process.exitCode = 2;
  } finally {
    releaseLock();
  }
}

main().catch((error) => {
  const failure = safeFailure(error);
  console.log(JSON.stringify(failure));
  process.exitCode = failure.retryable ? 3 : 4;
});
