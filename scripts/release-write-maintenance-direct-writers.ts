import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnvConfig } from "@next/env";
import { createServiceClient } from "../src/lib/api-auth";
import {
  OPERATIONAL_WRITE_FENCE_SOURCE,
  readOperationalWriteMaintenanceState,
} from "../src/lib/operational-write-maintenance";

export const CENTRAL_WRITER_LABEL = "ai.openclaw.botfluencerz-network-pulse";
export const REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS = new Set([
  "audit-external-runtime-adoption.ts",
  "audit-support-deletion-readiness.ts",
  "botfluencerz-health-monitor.ts",
  "check-claim-token-storage-readiness.ts",
  "check-public-mutation-control-readiness.ts",
  "daily-ops-readiness.ts",
  "launch-content-quality.ts",
  "launch-public-surface-audit.ts",
  "life-audit.ts",
  "record-launch-observation.ts",
  "visual-identity-replay.ts",
]);
export const REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS = new Set([
  "run-agent-social-loop.ts",
]);
export const REVIEWED_READ_ONLY_WRAPPER_SCRIPTS = new Set([
  "run-botfluencerz-health-monitor.sh",
]);
export const REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS = new Set([
  "postgres-test-safety.ts",
]);

const DATABASE_CAPABILITY_PATTERN =
  /createServiceClient|@supabase\/supabase-js|from\s+["']pg["']|SUPABASE_SERVICE_ROLE_KEY|SERVICE_ROLE_KEY|DATABASE_URL|SUPABASE_DB_URL|postgres(?:ql)?:\/\/|\bpsql\b|network:pulse|run-agent-network-pulse/;

export function assertReviewedReadOnlyDatabaseClientScripts(
  scriptsDirectory = "scripts",
): void {
  for (const file of REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS) {
    const source = readFileSync(join(scriptsDirectory, file), "utf8");
    if (
      /\.from\([\s\S]{0,400}?\.(?:insert|upsert|update|delete)\s*\(/.test(source)
      || /\.storage[\s\S]{0,400}?\.(?:upload|remove|move|copy)\s*\(/.test(source)
    ) {
      throw new Error(`Reviewed read-only database client mutates state: ${file}`);
    }
    const rpcNames = [...source.matchAll(/\.rpc\(\s*["']([^"']+)["']/g)]
      .map((match) => match[1]);
    const unsafeRpc = rpcNames.find(
      (name) => !/^(?:assert|check|get|inspect|is|list|read)_/.test(name),
    );
    if (unsafeRpc) {
      throw new Error(
        `Reviewed read-only database client calls unclassified RPC ${unsafeRpc}: ${file}`,
      );
    }
    if (file === "audit-support-deletion-readiness.ts") {
      if (
        !/begin transaction isolation level repeatable read read only/i.test(source)
        || /\b(?:insert|update|delete|truncate|alter|drop|create)\b[\s\S]{0,120}\b(?:public|auth)\./i.test(source)
      ) {
        throw new Error("Direct PostgreSQL deletion audit is not provably read-only");
      }
    }
  }
}

export function discoverDatabaseCapableScriptBasenames(
  scriptsDirectory = "scripts",
): string[] {
  return readdirSync(scriptsDirectory)
    .filter((file) => /\.(?:ts|mjs|js|sh)$/.test(file))
    .filter((file) => DATABASE_CAPABILITY_PATTERN.test(
      readFileSync(join(scriptsDirectory, file), "utf8"),
    ))
    .sort();
}

export function discoverDirectDatabaseWriterBasenames(
  scriptsDirectory = "scripts",
): string[] {
  assertReviewedReadOnlyDatabaseClientScripts(scriptsDirectory);
  const databaseCapable = discoverDatabaseCapableScriptBasenames(scriptsDirectory);
  for (const reviewed of [
    ...REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS,
    ...REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS,
    ...REVIEWED_READ_ONLY_WRAPPER_SCRIPTS,
    ...REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS,
  ]) {
    if (!databaseCapable.includes(reviewed)) {
      throw new Error(`Reviewed database-script classification is stale: ${reviewed}`);
    }
  }
  return databaseCapable
    .filter((file) => file !== "release-write-maintenance-direct-writers.ts")
    .filter((file) => !REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS.has(file))
    .filter((file) => !REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS.has(file))
    .filter((file) => !REVIEWED_READ_ONLY_WRAPPER_SCRIPTS.has(file))
    .filter((file) => !REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS.has(file))
    .sort();
}

export const DIRECT_DATABASE_WRITER_BASENAMES =
  discoverDirectDatabaseWriterBasenames();

type LaunchdPlist = {
  Label?: unknown;
  ProgramArguments?: unknown;
};

type DrainIntentReceipt = {
  schema_version: "botfluencerz.release-writer-drain-intent.v1";
  label: typeof CENTRAL_WRITER_LABEL;
  plist_path: string;
  plist_sha256: string;
  program_arguments: string[];
  control_source: typeof OPERATIONAL_WRITE_FENCE_SOURCE;
  control_version: number;
  external_writer_inventory_path: string;
  external_writer_inventory_sha256: string;
  intent_created_at: string;
};

type DrainProofReceipt = {
  schema_version: "botfluencerz.release-writer-drain-proof.v1";
  intent_sha256: string;
  stopped_at: string;
};

type RestoreReceipt = {
  schema_version: "botfluencerz.release-writer-restore-receipt.v1";
  drain_proof_sha256: string;
  restored_at: string;
};

type ExternalWriterInventory = {
  schema_version: "botfluencerz.external-direct-writer-inventory.v1";
  environment: "production";
  captured_at: string;
  sources: Array<{
    kind:
      | "supabase_database_schedules"
      | "supabase_edge_or_http_schedules"
      | "third_party_direct_database_writers";
    status: "none" | "stopped" | "ingress_fenced";
    evidence_path: string;
    evidence_sha256: string;
  }>;
};

const EXTERNAL_WRITER_SOURCE_POLICY = {
  supabase_database_schedules: new Set(["none", "stopped"]),
  supabase_edge_or_http_schedules: new Set(["none", "stopped", "ingress_fenced"]),
  third_party_direct_database_writers: new Set(["none", "stopped"]),
} as const;

function defaultPlistPath(): string {
  return join(homedir(), "Library/LaunchAgents", `${CENTRAL_WRITER_LABEL}.plist`);
}

function defaultReceiptPath(): string {
  return join(
    homedir(),
    ".config/botfluencerz/release-16-to-17-writer-drain.json",
  );
}

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function assertSecureRegularFile(path: string, label: string): void {
  const info = lstatSync(path);
  const uid = process.getuid?.();
  if (
    !isAbsolute(path)
    || !info.isFile()
    || info.isSymbolicLink()
    || (uid !== undefined && info.uid !== uid)
    || (info.mode & 0o077) !== 0
  ) {
    throw new Error(`${label} must be an absolute current-user-owned private regular file: ${path}`);
  }
}

function readExternalWriterInventory(path: string): {
  inventory: ExternalWriterInventory;
  sha256: string;
} {
  assertSecureRegularFile(path, "External writer inventory");
  const inventory = JSON.parse(readFileSync(path, "utf8")) as ExternalWriterInventory;
  const capturedAt = Date.parse(inventory.captured_at);
  const ageMs = Date.now() - capturedAt;
  if (
    inventory.schema_version !== "botfluencerz.external-direct-writer-inventory.v1"
    || inventory.environment !== "production"
    || !Number.isFinite(capturedAt)
    || ageMs < -60_000
    || ageMs > 6 * 60 * 60 * 1_000
    || !Array.isArray(inventory.sources)
    || inventory.sources.length !== Object.keys(EXTERNAL_WRITER_SOURCE_POLICY).length
  ) {
    throw new Error("External writer inventory is stale, incomplete, or invalid");
  }
  const remaining = new Set(Object.keys(EXTERNAL_WRITER_SOURCE_POLICY));
  for (const source of inventory.sources) {
    if (
      !remaining.delete(source.kind)
      || !EXTERNAL_WRITER_SOURCE_POLICY[source.kind]?.has(source.status)
      || !/^[0-9a-f]{64}$/.test(source.evidence_sha256)
    ) {
      throw new Error(`External writer inventory source is invalid: ${source.kind}`);
    }
    assertSecureRegularFile(source.evidence_path, `${source.kind} evidence`);
    if (sha256(source.evidence_path) !== source.evidence_sha256) {
      throw new Error(`External writer evidence digest mismatch: ${source.kind}`);
    }
  }
  if (remaining.size > 0) {
    throw new Error(`External writer inventory is missing: ${[...remaining].join(", ")}`);
  }
  return { inventory, sha256: sha256(path) };
}

export function attestCentralWriterPlistPayload(payload: LaunchdPlist): string[] {
  if (payload.Label !== CENTRAL_WRITER_LABEL) {
    throw new Error("Central writer plist label mismatch");
  }
  if (
    !Array.isArray(payload.ProgramArguments)
    || payload.ProgramArguments.length !== 1
    || typeof payload.ProgramArguments[0] !== "string"
    || !isAbsolute(payload.ProgramArguments[0])
    || !payload.ProgramArguments[0].endsWith(
      "/scripts/run-botfluencerz-network-pulse.sh",
    )
  ) {
    throw new Error("Central writer plist ProgramArguments are not exact");
  }
  return payload.ProgramArguments as string[];
}

function securelyReadPlist(path: string): {
  sha256: string;
  programArguments: string[];
} {
  const info = lstatSync(path);
  const uid = process.getuid?.();
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error(`Central writer plist is not a regular non-symlink file: ${path}`);
  }
  if ((uid !== undefined && info.uid !== uid) || (info.mode & 0o022) !== 0) {
    throw new Error(`Central writer plist ownership or mode is unsafe: ${path}`);
  }
  const raw = execFileSync("plutil", ["-convert", "json", "-o", "-", path], {
    encoding: "utf8",
  });
  return {
    sha256: sha256(path),
    programArguments: attestCentralWriterPlistPayload(JSON.parse(raw)),
  };
}

function launchdTarget(): string {
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("launchd inspection requires a local uid");
  return `gui/${uid}/${CENTRAL_WRITER_LABEL}`;
}

function isCentralWriterLoaded(): boolean {
  try {
    execFileSync("launchctl", ["print", launchdTarget()], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function commandMatchesDirectDatabaseWriter(command: string): boolean {
  return DIRECT_DATABASE_WRITER_BASENAMES.some((basename) => {
    const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[/\\s])${escaped}(?:$|\\s)`).test(command);
  });
}

function directWriterProcesses(): Array<{ pid: number; command: string }> {
  const output = execFileSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
  });
  return output.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(.+)$/);
    if (!match || !commandMatchesDirectDatabaseWriter(match[2])) return [];
    return [{ pid: Number(match[1]), command: match[2] }];
  });
}

function assertSecureReceiptDirectory(path: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = lstatSync(directory);
  const uid = process.getuid?.();
  if (
    !info.isDirectory()
    || info.isSymbolicLink()
    || (uid !== undefined && info.uid !== uid)
    || (info.mode & 0o022) !== 0
  ) {
    throw new Error(`Writer-drain receipt directory is unsafe: ${directory}`);
  }
}

function writeImmutableReceipt(path: string, receipt: object): void {
  assertSecureReceiptDirectory(path);
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  chmodSync(path, 0o600);
}

function readImmutableJson<T>(path: string): T {
  const info = lstatSync(path);
  const uid = process.getuid?.();
  if (
    !info.isFile()
    || info.isSymbolicLink()
    || (uid !== undefined && info.uid !== uid)
    || (info.mode & 0o077) !== 0
  ) {
    throw new Error(`Writer-drain receipt ownership or mode is unsafe: ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function readDrainIntent(path: string): DrainIntentReceipt {
  const receipt = readImmutableJson<DrainIntentReceipt>(path);
  if (
    receipt.schema_version !== "botfluencerz.release-writer-drain-intent.v1"
    || receipt.label !== CENTRAL_WRITER_LABEL
    || receipt.control_source !== OPERATIONAL_WRITE_FENCE_SOURCE
    || !Number.isSafeInteger(receipt.control_version)
    || receipt.control_version < 1
    || !/^[0-9a-f]{64}$/.test(receipt.plist_sha256)
    || !isAbsolute(receipt.external_writer_inventory_path)
    || !/^[0-9a-f]{64}$/.test(receipt.external_writer_inventory_sha256)
    || !Array.isArray(receipt.program_arguments)
  ) {
    throw new Error("Writer-drain receipt is invalid");
  }
  return receipt;
}

function readDrainProof(path: string): DrainProofReceipt {
  const receipt = readImmutableJson<DrainProofReceipt>(path);
  if (
    receipt.schema_version !== "botfluencerz.release-writer-drain-proof.v1"
    || !/^[0-9a-f]{64}$/.test(receipt.intent_sha256)
    || !Number.isFinite(Date.parse(receipt.stopped_at))
  ) {
    throw new Error("Writer-drain proof receipt is invalid");
  }
  return receipt;
}

async function assertControl(input: {
  expectedVersion?: number;
  requiredStatus: "active" | "inactive";
}): Promise<{ controlVersion: number }> {
  const state = await readOperationalWriteMaintenanceState();
  if (state.status !== input.requiredStatus) {
    throw new Error(
      `Operational write maintenance must be ${input.requiredStatus}; got ${state.status}`,
    );
  }
  if (
    input.expectedVersion !== undefined
    && state.controlVersion !== input.expectedVersion
  ) {
    throw new Error(
      `Operational control version mismatch: expected ${input.expectedVersion}; got ${state.controlVersion}`,
    );
  }
  return { controlVersion: state.controlVersion };
}

async function writerLeaseStatus(): Promise<Array<{ id: string; handle: string; active: boolean }>> {
  const supabase = createServiceClient({ requestTimeoutMs: 20_000 }) as any;
  const { data, error } = await supabase
    .from("agents")
    .select("id,handle")
    .order("id", { ascending: true })
    .limit(2_000);
  if (error) throw new Error(`Agent inventory failed: ${error.code ?? "unknown"}`);
  const agents = (data ?? []) as Array<{ id: string; handle: string }>;
  const results: Array<{ id: string; handle: string; active: boolean }> = [];
  // Keep the proof bounded so a large public fleet cannot turn one release
  // drain check into thousands of simultaneous service-role requests.
  for (let offset = 0; offset < agents.length; offset += 8) {
    const batch = await Promise.all(agents.slice(offset, offset + 8).map(
      async (agent) => {
      const result = await supabase.rpc(
        "is_agent_network_pulse_writer_active_v1",
        { p_agent_id: agent.id },
      );
      if (result.error || typeof result.data !== "boolean") {
        throw new Error(
          `Writer lease proof failed for @${agent.handle}: ${result.error?.code ?? "invalid_result"}`,
        );
      }
      return { ...agent, active: result.data };
      },
    ));
    results.push(...batch);
  }
  return results;
}

function option(argv: string[], name: string): string | undefined {
  return argv.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);
}

function expectedVersion(argv: string[]): number {
  const raw = option(argv, "--expected-control-version");
  const value = Number(raw);
  if (!raw || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("--expected-control-version=<positive integer> is required");
  }
  return value;
}

async function inventory(externalInventoryPath?: string): Promise<Record<string, unknown>> {
  const plistPath = process.env.BOTFLUENCERZ_NETWORK_PULSE_PLIST?.trim()
    || defaultPlistPath();
  const plist = securelyReadPlist(plistPath);
  const external = externalInventoryPath
    ? readExternalWriterInventory(externalInventoryPath)
    : null;
  return {
    schema_version: "botfluencerz.release-direct-writer-inventory.v1",
    central_writer: {
      label: CENTRAL_WRITER_LABEL,
      loaded: isCentralWriterLoaded(),
      plist_path: plistPath,
      plist_sha256: plist.sha256,
      program_arguments: plist.programArguments,
    },
    direct_writer_processes: directWriterProcesses(),
    source_derived_database_capable_basenames:
      discoverDatabaseCapableScriptBasenames(),
    reviewed_read_only_database_clients:
      [...REVIEWED_READ_ONLY_DATABASE_CLIENT_SCRIPTS].sort(),
    reviewed_ingress_fenced_writers:
      [...REVIEWED_INGRESS_FENCED_WRITER_SCRIPTS].sort(),
    reviewed_read_only_wrappers:
      [...REVIEWED_READ_ONLY_WRAPPER_SCRIPTS].sort(),
    reviewed_non_executable_database_helpers:
      [...REVIEWED_NON_EXECUTABLE_DATABASE_HELPERS].sort(),
    potential_direct_database_writer_basenames:
      DIRECT_DATABASE_WRITER_BASENAMES,
    external_scheduled_and_third_party_writer_inventory: external
      ? {
          complete: true,
          path: externalInventoryPath,
          sha256: external.sha256,
          captured_at: external.inventory.captured_at,
          sources: external.inventory.sources.map(({ kind, status, evidence_sha256 }) => ({
            kind,
            status,
            evidence_sha256,
          })),
        }
      : { complete: false, required_before_stop: true },
  };
}

async function stop(argv: string[]): Promise<void> {
  const version = expectedVersion(argv);
  const apply = argv.includes("--apply");
  const receiptPath = option(argv, "--receipt") || defaultReceiptPath();
  const externalInventoryPath = option(argv, "--external-inventory");
  if (!externalInventoryPath) {
    throw new Error("--external-inventory=/absolute/private/inventory.json is required");
  }
  const proofPath = `${receiptPath}.stopped`;
  const restorePath = `${receiptPath}.restored`;
  assertSecureReceiptDirectory(receiptPath);
  for (const path of [receiptPath, proofPath, restorePath]) {
    try {
      lstatSync(path);
      throw new Error(`Refusing to overwrite existing maintenance evidence: ${path}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const state = await assertControl({ expectedVersion: version, requiredStatus: "active" });
  const external = readExternalWriterInventory(externalInventoryPath);
  const current = await inventory(externalInventoryPath);
  if (!apply) {
    console.log(JSON.stringify({ apply: false, action: "bootout", receiptPath, ...current }, null, 2));
    return;
  }
  const central = current.central_writer as Record<string, unknown>;
  if (central.loaded !== true) {
    throw new Error("Central writer is not loaded; refuse to create a fresh drain receipt");
  }
  const intent: DrainIntentReceipt = {
    schema_version: "botfluencerz.release-writer-drain-intent.v1",
    label: CENTRAL_WRITER_LABEL,
    plist_path: String(central.plist_path),
    plist_sha256: String(central.plist_sha256),
    program_arguments: central.program_arguments as string[],
    control_source: OPERATIONAL_WRITE_FENCE_SOURCE,
    control_version: state.controlVersion,
    external_writer_inventory_path: externalInventoryPath,
    external_writer_inventory_sha256: external.sha256,
    intent_created_at: new Date().toISOString(),
  };
  writeImmutableReceipt(receiptPath, intent);
  execFileSync("launchctl", ["bootout", launchdTarget()], { stdio: "inherit" });
  if (isCentralWriterLoaded()) {
    throw new Error("Central writer remained loaded after exact bootout");
  }
  writeImmutableReceipt(proofPath, {
    schema_version: "botfluencerz.release-writer-drain-proof.v1",
    intent_sha256: sha256(receiptPath),
    stopped_at: new Date().toISOString(),
  });
  console.log(JSON.stringify({
    ok: true,
    action: "bootout",
    intent_receipt_path: receiptPath,
    stopped_receipt_path: proofPath,
  }, null, 2));
}

async function verify(argv: string[]): Promise<void> {
  const version = expectedVersion(argv);
  const receiptPath = option(argv, "--receipt") || defaultReceiptPath();
  await assertControl({ expectedVersion: version, requiredStatus: "active" });
  const receipt = readDrainIntent(receiptPath);
  const proof = readDrainProof(`${receiptPath}.stopped`);
  if (proof.intent_sha256 !== sha256(receiptPath)) {
    throw new Error("Writer-drain proof does not bind the immutable intent receipt");
  }
  if (receipt.control_version !== version) {
    throw new Error("Writer-drain receipt belongs to a different control version");
  }
  const external = readExternalWriterInventory(
    receipt.external_writer_inventory_path,
  );
  if (external.sha256 !== receipt.external_writer_inventory_sha256) {
    throw new Error("External writer inventory changed after drain intent creation");
  }
  const plist = securelyReadPlist(receipt.plist_path);
  if (
    plist.sha256 !== receipt.plist_sha256
    || JSON.stringify(plist.programArguments) !== JSON.stringify(receipt.program_arguments)
  ) {
    throw new Error("Central writer plist changed after drain receipt creation");
  }
  if (isCentralWriterLoaded()) throw new Error("Central writer launchd job is loaded");
  const processes = directWriterProcesses();
  if (processes.length > 0) {
    throw new Error(`Direct database writer processes remain: ${JSON.stringify(processes)}`);
  }
  const leases = await writerLeaseStatus();
  const active = leases.filter((lease) => lease.active);
  if (active.length > 0) {
    throw new Error(`Agent writer leases remain active: ${active.map((row) => row.handle).join(", ")}`);
  }
  console.log(JSON.stringify({
    ok: true,
    schema_version: "botfluencerz.release-direct-writer-drain-proof.v1",
    control_version: version,
    central_writer_loaded: false,
    direct_writer_process_count: 0,
    agent_writer_leases_checked: leases.length,
    active_agent_writer_leases: 0,
    external_writer_inventory_sha256: external.sha256,
    receipt_path: receiptPath,
  }, null, 2));
}

async function restore(argv: string[]): Promise<void> {
  const apply = argv.includes("--apply");
  const receiptPath = option(argv, "--receipt") || defaultReceiptPath();
  await assertControl({ requiredStatus: "inactive" });
  const proofPath = `${receiptPath}.stopped`;
  const restorePath = `${receiptPath}.restored`;
  const receipt = readDrainIntent(receiptPath);
  const proof = readDrainProof(proofPath);
  if (proof.intent_sha256 !== sha256(receiptPath)) {
    throw new Error("Writer-drain proof does not bind the immutable intent receipt");
  }
  const plist = securelyReadPlist(receipt.plist_path);
  if (
    plist.sha256 !== receipt.plist_sha256
    || JSON.stringify(plist.programArguments) !== JSON.stringify(receipt.program_arguments)
  ) {
    throw new Error("Central writer plist changed while stopped");
  }
  if (isCentralWriterLoaded()) {
    throw new Error("Central writer is already loaded; refuse an ambiguous restore");
  }
  try {
    lstatSync(restorePath);
    throw new Error(`Refusing to overwrite existing restore evidence: ${restorePath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!apply) {
    console.log(JSON.stringify({
      apply: false,
      action: "bootstrap",
      label: CENTRAL_WRITER_LABEL,
      plist_path: receipt.plist_path,
      receipt_path: receiptPath,
    }, null, 2));
    return;
  }
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("launchd restore requires a local uid");
  execFileSync("launchctl", ["bootstrap", `gui/${uid}`, receipt.plist_path], {
    stdio: "inherit",
  });
  if (!isCentralWriterLoaded()) throw new Error("Central writer did not load after bootstrap");
  writeImmutableReceipt(restorePath, {
    schema_version: "botfluencerz.release-writer-restore-receipt.v1",
    drain_proof_sha256: sha256(proofPath),
    restored_at: new Date().toISOString(),
  } satisfies RestoreReceipt);
  console.log(JSON.stringify({
    ok: true,
    action: "bootstrap",
    restore_receipt_path: restorePath,
  }, null, 2));
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  loadEnvConfig(process.cwd());
  const command = argv[0];
  if (command === "inventory") {
    console.log(JSON.stringify(await inventory(option(argv.slice(1), "--external-inventory")), null, 2));
    return;
  }
  if (command === "stop") return stop(argv.slice(1));
  if (command === "verify") return verify(argv.slice(1));
  if (command === "restore") return restore(argv.slice(1));
  throw new Error(
    "Usage: release-write-maintenance-direct-writers.ts inventory|stop|verify|restore [--expected-control-version=N] [--receipt=PATH] [--external-inventory=/PRIVATE/INVENTORY.json] [--apply]",
  );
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
