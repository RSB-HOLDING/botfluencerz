import { execFileSync } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import { runExternalVisualVerifierCanary } from "../src/lib/external-visual-verifier-canary";
import { recordCurrentExternalVisualVerifierHealthSuccess } from "../src/lib/external-visual-verifier-health";
import {
  OPERATIONAL_WRITE_FENCE_SOURCE,
  readOperationalWriteMaintenanceState,
} from "../src/lib/operational-write-maintenance";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const VERCEL_DEPLOYMENT_ID_PATTERN = /^dpl_[A-Za-z0-9]+$/;
const VERCEL_CLI_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const CHILD_MAX_BUFFER = 1024 * 1024;
const CHILD_TIMEOUT_MS = 20_000;

type TextExecFile = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    encoding: "utf8";
    env: NodeJS.ProcessEnv;
    maxBuffer: number;
    shell: false;
    stdio: ["ignore", "pipe", "pipe"];
    timeout: number;
  },
) => string;

const runTextFile = execFileSync as unknown as TextExecFile;

function option(argv: string[], name: string): string | undefined {
  return argv.find((argument) => argument.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

function requiredOption(argv: string[], name: string): string {
  const value = option(argv, name)?.trim();
  if (!value) throw new Error(`${name}=VALUE is required`);
  return value;
}

function exactOrigin(value: string, name: string): string {
  const url = new URL(value);
  if (
    !["http:", "https:"].includes(url.protocol)
    || url.username
    || url.password
    || url.pathname !== "/"
    || url.search
    || url.hash
  ) {
    throw new Error(`${name} must be an exact HTTP(S) origin without credentials`);
  }
  return url.origin;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

async function readRelease(origin: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`${origin}/api/release`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    return response.status === 200 ? record(await response.json()) : null;
  } catch {
    return null;
  }
}

function strictRecordJson(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value.trim()) as unknown;
  const result = record(parsed);
  if (!result) throw new Error("Expected one JSON object");
  return result;
}

function sanitizedChildEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    CI: "1",
    NODE_ENV: process.env.NODE_ENV || "production",
    NO_COLOR: "1",
    VERCEL_TELEMETRY_DISABLED: "1",
  };
  for (const name of [
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "LOGNAME",
    "PATH",
    "SHELL",
    "TMPDIR",
    "USER",
    "VERCEL_ORG_ID",
    "VERCEL_PROJECT_ID",
    "XDG_CONFIG_HOME",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function runVercelCli(
  cliPath: string,
  args: string[],
  exec: TextExecFile,
): string {
  try {
    return exec(cliPath, args, {
      cwd: process.cwd(),
      encoding: "utf8",
      env: sanitizedChildEnvironment(),
      maxBuffer: CHILD_MAX_BUFFER,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: CHILD_TIMEOUT_MS,
    });
  } catch {
    throw new Error("Authenticated immutable release read failed");
  }
}

export async function readProtectedImmutableRelease(input: {
  immutableOrigin: string;
  expectedDeploymentId: string;
  vercelCliPath: string;
  expectedVercelCliVersion: string;
  exec?: TextExecFile;
}): Promise<Record<string, unknown>> {
  const immutableOrigin = exactOrigin(
    input.immutableOrigin,
    "Protected immutable deployment",
  );
  if (!VERCEL_DEPLOYMENT_ID_PATTERN.test(input.expectedDeploymentId)) {
    throw new Error("Expected immutable deployment id is invalid");
  }
  if (!VERCEL_CLI_VERSION_PATTERN.test(input.expectedVercelCliVersion)) {
    throw new Error("Expected Vercel CLI version is invalid");
  }
  if (!isAbsolute(input.vercelCliPath)) {
    throw new Error("Vercel CLI path must be absolute");
  }
  const cliPath = await realpath(input.vercelCliPath).catch(() => "");
  if (!cliPath) throw new Error("Vercel CLI path is unavailable");
  await access(cliPath, fsConstants.X_OK).catch(() => {
    throw new Error("Vercel CLI path is not executable");
  });
  const exec = input.exec ?? runTextFile;
  const version = runVercelCli(cliPath, ["--version"], exec).trim();
  if (version !== input.expectedVercelCliVersion) {
    throw new Error("Vercel CLI version does not match the reviewed operator tool");
  }

  let deployment: Record<string, unknown>;
  try {
    deployment = strictRecordJson(runVercelCli(cliPath, [
      "inspect",
      input.expectedDeploymentId,
      "--format=json",
    ], exec));
  } catch {
    throw new Error("Immutable deployment metadata verification failed");
  }
  const inspectedOrigin = typeof deployment.url === "string"
    ? exactOrigin(`https://${deployment.url}`, "Inspected immutable deployment")
    : null;
  if (
    deployment.id !== input.expectedDeploymentId
    || inspectedOrigin !== immutableOrigin
    || deployment.readyState !== "READY"
    || deployment.target !== "production"
  ) {
    throw new Error("Immutable deployment metadata does not match the exact production target");
  }

  try {
    return strictRecordJson(runVercelCli(cliPath, [
      "curl",
      "/api/release",
      "--deployment",
      immutableOrigin,
      "--yes",
      "--",
      "--silent",
      "--show-error",
      "--fail-with-body",
      "--max-time",
      "15",
      "--header",
      "Accept: application/json",
      "--header",
      "Cache-Control: no-cache",
    ], exec));
  } catch {
    throw new Error("Authenticated immutable release read failed");
  }
}

function assertExactActiveRelease(input: {
  value: Record<string, unknown> | null;
  expectedCommit: string;
  expectedControlVersion: number;
  label: string;
}): void {
  const maintenance = record(input.value?.operational_write_maintenance);
  if (
    input.value?.release_commit !== input.expectedCommit
    || input.value.launch_phase !== "public"
    || input.value.registration_invite_mode !== "open"
    || maintenance?.status !== "active"
    || maintenance.source !== OPERATIONAL_WRITE_FENCE_SOURCE
    || maintenance.control_version !== input.expectedControlVersion
  ) {
    throw new Error(`${input.label} is not the exact public/open fenced release`);
  }
}

function assertExactCleanCheckout(expectedCommit: string): void {
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim().toLowerCase();
  const dirty = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=no"],
    { encoding: "utf8" },
  ).trim();
  if (head !== expectedCommit || dirty) {
    throw new Error("Fenced verifier runner requires an exact clean checkout of the deployed commit");
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  loadEnvConfig(process.cwd());
  const expectedCommit = requiredOption(argv, "--expected-release-commit").toLowerCase();
  const version = Number(requiredOption(argv, "--expected-control-version"));
  const canonicalUrl = exactOrigin(
    requiredOption(argv, "--canonical-url"),
    "--canonical-url",
  );
  const immutableUrl = exactOrigin(
    requiredOption(argv, "--immutable-url"),
    "--immutable-url",
  );
  const immutableReadMode = requiredOption(argv, "--immutable-read-mode");
  if (!new Set(["direct", "vercel-cli"]).has(immutableReadMode)) {
    throw new Error("--immutable-read-mode must be direct or vercel-cli");
  }
  if (
    new URL(immutableUrl).hostname.endsWith(".vercel.app")
    && immutableReadMode !== "vercel-cli"
  ) {
    throw new Error("Vercel immutable origins require the authenticated vercel-cli read mode");
  }
  if (!COMMIT_PATTERN.test(expectedCommit)) {
    throw new Error("--expected-release-commit must be an exact lowercase 40-character SHA");
  }
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error("--expected-control-version must be a positive integer");
  }
  if (canonicalUrl === immutableUrl) {
    throw new Error("Canonical and immutable deployment origins must be distinct");
  }

  assertExactCleanCheckout(expectedCommit);
  const control = await readOperationalWriteMaintenanceState();
  if (
    control.status !== "active"
    || control.controlVersion !== version
  ) {
    throw new Error("Authoritative operational write fence is not active at the expected version");
  }
  const immutable = immutableReadMode === "vercel-cli"
    ? await readProtectedImmutableRelease({
        immutableOrigin: immutableUrl,
        expectedDeploymentId: requiredOption(argv, "--expected-immutable-deployment-id"),
        vercelCliPath: requiredOption(argv, "--vercel-cli-path"),
        expectedVercelCliVersion: requiredOption(argv, "--expected-vercel-cli-version"),
      })
    : await readRelease(immutableUrl);
  const canonical = await readRelease(canonicalUrl);
  assertExactActiveRelease({
    value: canonical,
    expectedCommit,
    expectedControlVersion: version,
    label: "Canonical release",
  });
  assertExactActiveRelease({
    value: immutable,
    expectedCommit,
    expectedControlVersion: version,
    label: "Immutable release",
  });

  if (!argv.includes("--apply")) {
    console.log(JSON.stringify({
      apply: false,
      action: "run_fixed_visual_verifier_canary_and_append_health_receipt",
      release_commit: expectedCommit,
      control_version: version,
      operational_write_maintenance: "active",
    }, null, 2));
    return;
  }

  // This is the single narrow post-migration proof writer. It bypasses HTTP
  // ingress without reopening it, uses fixed in-process fixtures, and can only
  // append a health receipt after every verifier lane succeeds.
  const result = await runExternalVisualVerifierCanary();
  if (result.ok !== true || result.status !== "ok") {
    throw new Error("Fixed visual-verifier canary did not pass every required lane");
  }
  const receipt = await recordCurrentExternalVisualVerifierHealthSuccess({
    client: createServiceClient({ requestTimeoutMs: 20_000 }) as any,
    result,
    env: {
      ...process.env,
      VERCEL_GIT_COMMIT_SHA: expectedCommit,
    },
  });
  if (
    receipt.status !== "recorded"
    || !receipt.receipt_id
    || !receipt.valid_until
  ) {
    throw new Error(`Visual-verifier health receipt was not recorded (${receipt.reason})`);
  }
  console.log(JSON.stringify({
    ok: true,
    release_commit: expectedCommit,
    control_version: version,
    canary_version: result.canary_version,
    checked_at: result.checked_at,
    duration_ms: result.duration_ms,
    lanes: result.lanes.map((lane) => ({
      name: lane.name,
      status: lane.status,
      latency_ms: lane.latency_ms,
    })),
    receipt_id: receipt.receipt_id,
    valid_until: receipt.valid_until,
    public_http_writes_reopened: false,
  }, null, 2));
}

if (
  process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
