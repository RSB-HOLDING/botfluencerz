import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

export const RELEASE_MIGRATION_PLAN_PATH =
  "config/release-15-to-16-migration-plan.json";
export const MIGRATION_DIRECTORY = "supabase/migrations";

export type ReleaseMigrationPlan = {
  schema_version: "botfluencerz.release-migration-plan.v1";
  source_release_id: string;
  source_release_commit: string;
  source_platform_contract_version: 13;
  intermediate_release_15_deployment_required: false;
  target_release_id: string;
  target_platform_contract_version: number;
  linked_remote_baseline: string;
  expected_migration_count_after_apply: number;
  rollback_policy: "fix_forward_only";
  migrations: Array<{ file: string; sha256: string }>;
};

export type MigrationRow = {
  local?: string | null;
  remote?: string | null;
};

function migrationVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = basename(value.trim()).match(/^(\d{3}|\d{14})(?:_|$)/);
  return match?.[1] ?? null;
}

export function parseMigrationList(stdout: string): MigrationRow[] {
  const objectStart = stdout.indexOf("{");
  const objectEnd = stdout.lastIndexOf("}");
  const arrayStart = stdout.indexOf("[");
  const arrayEnd = stdout.lastIndexOf("]");
  let payload: unknown;
  if (objectStart >= 0 && objectEnd > objectStart) {
    payload = JSON.parse(stdout.slice(objectStart, objectEnd + 1));
  } else if (arrayStart >= 0 && arrayEnd > arrayStart) {
    payload = JSON.parse(stdout.slice(arrayStart, arrayEnd + 1));
  } else {
    throw new Error("Supabase migration list did not return JSON");
  }
  const rows = Array.isArray(payload)
    ? payload
    : (payload as { migrations?: unknown })?.migrations;
  if (!Array.isArray(rows)) {
    throw new Error("Supabase migration list returned an invalid payload");
  }
  return rows as MigrationRow[];
}

export function loadReleaseMigrationPlan(
  path = RELEASE_MIGRATION_PLAN_PATH,
): ReleaseMigrationPlan {
  return JSON.parse(readFileSync(path, "utf8")) as ReleaseMigrationPlan;
}

export function verifyLocalReleaseMigrationPlan(input: {
  plan?: ReleaseMigrationPlan;
  migrationDirectory?: string;
} = {}): { total: number; pending: number; finalVersion: string } {
  const plan = input.plan ?? loadReleaseMigrationPlan();
  const directory = input.migrationDirectory ?? MIGRATION_DIRECTORY;
  if (
    plan.schema_version !== "botfluencerz.release-migration-plan.v1"
    || plan.source_release_id !== "2026-07-20-semantic-visual-identity"
    || plan.source_release_commit !== "d71b26d2e0c95fe6d440ea88c22b7f923f10203b"
    || plan.source_platform_contract_version !== 13
    || plan.intermediate_release_15_deployment_required !== false
    || plan.target_platform_contract_version !== 16
    || plan.rollback_policy !== "fix_forward_only"
  ) {
    throw new Error("Release migration plan metadata is invalid");
  }
  if (!/^\d{14}$/.test(plan.linked_remote_baseline)) {
    throw new Error("Release migration baseline is invalid");
  }

  const localFiles = readdirSync(directory)
    .filter((file) => /^(?:\d{3}|\d{14})_.+\.sql$/.test(file))
    .sort();
  const plannedFinalFile = plan.migrations.at(-1)?.file;
  const plannedFinalIndex = plannedFinalFile
    ? localFiles.indexOf(plannedFinalFile)
    : -1;
  if (plannedFinalIndex < 0) {
    throw new Error("The immutable Release 16 final migration is absent");
  }
  // This verifier authenticates the historical Release 16 prefix. Later
  // forward-only releases may append migrations, but cannot rewrite or insert
  // anything inside this exact prefix.
  const releaseScopedFiles = localFiles.slice(0, plannedFinalIndex + 1);
  if (releaseScopedFiles.length !== plan.expected_migration_count_after_apply) {
    throw new Error(
      `Expected ${plan.expected_migration_count_after_apply} Release 16 migrations; found ${releaseScopedFiles.length}`,
    );
  }
  const baselineIndex = releaseScopedFiles.findIndex(
    (file) => migrationVersion(file) === plan.linked_remote_baseline,
  );
  if (baselineIndex < 0) {
    throw new Error(`Baseline migration ${plan.linked_remote_baseline} is absent`);
  }
  const plannedFiles = plan.migrations.map((migration) => migration.file);
  const actualPending = releaseScopedFiles.slice(baselineIndex + 1);
  if (JSON.stringify(actualPending) !== JSON.stringify(plannedFiles)) {
    throw new Error(
      "Local migrations after the deployed PR75 baseline do not exactly match the immutable plan",
    );
  }
  if (new Set(plannedFiles).size !== plannedFiles.length) {
    throw new Error("Release migration plan contains duplicate files");
  }

  for (const migration of plan.migrations) {
    if (!/^[0-9a-f]{64}$/.test(migration.sha256)) {
      throw new Error(`Invalid SHA-256 for ${migration.file}`);
    }
    const content = readFileSync(join(directory, migration.file));
    const actual = createHash("sha256").update(content).digest("hex");
    if (actual !== migration.sha256) {
      throw new Error(
        `${migration.file} SHA-256 mismatch: expected ${migration.sha256}; got ${actual}`,
      );
    }
  }

  const finalVersion = migrationVersion(plannedFiles.at(-1))!;
  return {
    total: releaseScopedFiles.length,
    pending: plannedFiles.length,
    finalVersion,
  };
}

export function verifyLinkedPreflight(
  rows: MigrationRow[],
  plan = loadReleaseMigrationPlan(),
): { appliedPlanMigrations: number; pendingPlanMigrations: number } {
  const divergentApplied = rows.filter((row) => {
    const local = migrationVersion(row.local);
    const remote = migrationVersion(row.remote);
    return local && remote && local !== remote;
  });
  if (divergentApplied.length > 0) {
    throw new Error("Linked applied migration rows are not at exact local/remote parity");
  }
  const remoteOnly = rows
    .filter((row) => migrationVersion(row.remote) && !migrationVersion(row.local))
    .map((row) => migrationVersion(row.remote)!);
  if (remoteOnly.length > 0) {
    throw new Error(`Linked history contains remote-only migrations: ${remoteOnly.join(", ")}`);
  }
  const remote = rows.map((row) => migrationVersion(row.remote)).filter(Boolean) as string[];
  const baselineIndex = remote.indexOf(plan.linked_remote_baseline);
  if (baselineIndex < 0) {
    throw new Error(
      `Linked remote baseline must contain ${plan.linked_remote_baseline}`,
    );
  }
  const pending = rows
    .filter((row) => migrationVersion(row.local) && !migrationVersion(row.remote))
    .map((row) => migrationVersion(row.local)!);
  const planned = plan.migrations.map((migration) => migrationVersion(migration.file)!);
  const appliedPlan = remote.slice(baselineIndex + 1);
  if (
    appliedPlan.length > planned.length
    || JSON.stringify(appliedPlan) !== JSON.stringify(planned.slice(0, appliedPlan.length))
  ) {
    throw new Error(
      "Linked applied migrations after the PR75 baseline are not an exact contiguous Release 16 plan prefix",
    );
  }
  const expectedPending = planned.slice(appliedPlan.length);
  if (JSON.stringify(pending) !== JSON.stringify(expectedPending)) {
    throw new Error("Linked pending migrations do not exactly match the remaining Release 16 plan suffix");
  }
  return {
    appliedPlanMigrations: appliedPlan.length,
    pendingPlanMigrations: pending.length,
  };
}

export function verifyLinkedPostApply(
  rows: MigrationRow[],
  plan = loadReleaseMigrationPlan(),
): void {
  const divergent = rows.filter(
    (row) => migrationVersion(row.local) !== migrationVersion(row.remote),
  );
  if (divergent.length > 0) {
    throw new Error("Linked migration history is not at exact local/remote parity");
  }
  if (rows.length !== plan.expected_migration_count_after_apply) {
    throw new Error(
      `Expected ${plan.expected_migration_count_after_apply} linked migrations after apply; found ${rows.length}`,
    );
  }
  const finalVersion = migrationVersion(plan.migrations.at(-1)?.file);
  if (migrationVersion(rows.at(-1)?.remote) !== finalVersion) {
    throw new Error(`Linked history does not end at planned migration ${finalVersion}`);
  }
}

function linkedRows(supabaseBin: string): MigrationRow[] {
  const stdout = execFileSync(
    supabaseBin,
    ["migration", "list", "--linked", "--output-format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return parseMigrationList(stdout);
}

export function main(argv = process.argv.slice(2)): void {
  const local = verifyLocalReleaseMigrationPlan();
  const supabaseBin = process.env.SUPABASE_BIN?.trim() || "supabase";
  if (argv.includes("--linked-preflight")) {
    const linked = verifyLinkedPreflight(linkedRows(supabaseBin));
    execFileSync(supabaseBin, ["db", "push", "--linked", "--dry-run"], {
      stdio: "inherit",
    });
    console.log(
      `Deployed PR75 → Release 16 linked preflight passed (${linked.appliedPlanMigrations} applied plan migrations; ${linked.pendingPlanMigrations} pending; dry run only)`,
    );
    return;
  }
  if (argv.includes("--linked-post")) {
    verifyLinkedPostApply(linkedRows(supabaseBin));
    console.log(`Deployed PR75 → Release 16 linked parity passed (${local.total} migrations)`);
    return;
  }
  if (argv.length > 0) {
    throw new Error(`Unknown argument: ${argv[0]}`);
  }
  console.log(
    `Deployed PR75 → Release 16 local migration plan passed (${local.pending} exact files; ${local.total} total)`,
  );
}

if (
  process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
