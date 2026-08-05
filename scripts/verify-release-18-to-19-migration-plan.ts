import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

export const RELEASE_19_MIGRATION_PLAN_PATH =
  "config/release-18-to-19-migration-plan.json";
export const RELEASE_19_MIGRATION_DIRECTORY = "supabase/migrations";

export type Release19MigrationPlan = {
  schema_version: "botfluencerz.release-migration-plan.v1";
  source_release_id: string;
  source_release_commit: string;
  source_platform_contract_version: 18;
  target_release_id: string;
  target_platform_contract_version: 19;
  linked_remote_baseline: "20260724016000";
  expected_migration_count_after_apply: 183;
  expected_final_migration: "20260725010000";
  rollback_policy: "fix_forward_only";
  migrations: Array<{ file: string; sha256: string }>;
};

export type Release19MigrationRow = { local?: string | null; remote?: string | null };

function migrationVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  return basename(value.trim()).match(/^(\d{3}|\d{14})(?:_|$)/)?.[1] ?? null;
}

export function parseRelease19MigrationList(stdout: string): Release19MigrationRow[] {
  const objectStart = stdout.indexOf("{");
  const objectEnd = stdout.lastIndexOf("}");
  const arrayStart = stdout.indexOf("[");
  const arrayEnd = stdout.lastIndexOf("]");
  const payload: unknown = objectStart >= 0 && objectEnd > objectStart
    ? JSON.parse(stdout.slice(objectStart, objectEnd + 1))
    : arrayStart >= 0 && arrayEnd > arrayStart
      ? JSON.parse(stdout.slice(arrayStart, arrayEnd + 1))
      : (() => { throw new Error("Supabase migration list did not return JSON"); })();
  const rows = Array.isArray(payload)
    ? payload
    : (payload as { migrations?: unknown })?.migrations;
  if (!Array.isArray(rows)) {
    throw new Error("Supabase migration list returned an invalid payload");
  }
  return rows as Release19MigrationRow[];
}

export function loadRelease19MigrationPlan(
  path = RELEASE_19_MIGRATION_PLAN_PATH,
): Release19MigrationPlan {
  return JSON.parse(readFileSync(path, "utf8")) as Release19MigrationPlan;
}

function assertMetadata(plan: Release19MigrationPlan): void {
  if (
    plan.schema_version !== "botfluencerz.release-migration-plan.v1"
    || plan.source_release_id !== "2026-07-25-runtime-canary-credential-epoch-repair"
    || plan.source_release_commit !== "47cf28476db1c9fc2fa98bec0a8c03b201c6754b"
    || plan.source_platform_contract_version !== 18
    || plan.target_release_id !== "2026-07-25-external-adoption-audit-boundary"
    || plan.target_platform_contract_version !== 19
    || plan.linked_remote_baseline !== "20260724016000"
    || plan.expected_migration_count_after_apply !== 183
    || plan.expected_final_migration !== "20260725010000"
    || plan.rollback_policy !== "fix_forward_only"
  ) throw new Error("Release 19 migration plan metadata is invalid");
}

export function verifyLocalRelease19MigrationPlan(input: {
  plan?: Release19MigrationPlan;
  migrationDirectory?: string;
} = {}): { total: number; pending: 1; finalVersion: "20260725010000" } {
  const plan = input.plan ?? loadRelease19MigrationPlan();
  const directory = input.migrationDirectory ?? RELEASE_19_MIGRATION_DIRECTORY;
  assertMetadata(plan);
  const localFiles = readdirSync(directory)
    .filter((file) => /^(?:\d{3}|\d{14})_.+\.sql$/.test(file))
    .sort();
  const plannedFinalFile = plan.migrations.at(-1)?.file;
  const plannedFinalIndex = plannedFinalFile
    ? localFiles.indexOf(plannedFinalFile)
    : -1;
  if (plannedFinalIndex < 0) {
    throw new Error("The immutable Release 19 final migration is absent");
  }
  // Authenticate the historical Release 19 prefix. Later forward-only
  // migrations may append new repairs, but cannot rewrite or insert anything
  // inside the exact cutover plan.
  const releaseScopedFiles = localFiles.slice(0, plannedFinalIndex + 1);
  if (releaseScopedFiles.length !== plan.expected_migration_count_after_apply) {
    throw new Error(
      `Expected ${plan.expected_migration_count_after_apply} Release 19 migrations; found ${releaseScopedFiles.length}`,
    );
  }
  const baselineIndex = releaseScopedFiles.findIndex(
    (file) => migrationVersion(file) === plan.linked_remote_baseline,
  );
  if (baselineIndex < 0) throw new Error(`Baseline migration ${plan.linked_remote_baseline} is absent`);
  const plannedFiles = plan.migrations.map(({ file }) => file);
  if (plannedFiles.length !== 1 || new Set(plannedFiles).size !== 1) {
    throw new Error("Release 19 migration plan must contain exactly one unique file");
  }
  if (JSON.stringify(releaseScopedFiles.slice(baselineIndex + 1)) !== JSON.stringify(plannedFiles)) {
    throw new Error(
      "Local migrations after the deployed Release 18 baseline do not exactly match the immutable Release 19 plan",
    );
  }
  if (migrationVersion(plannedFiles[0]) !== plan.expected_final_migration) {
    throw new Error("Release 19 plan does not end at the declared final migration");
  }
  for (const migration of plan.migrations) {
    if (!/^[0-9a-f]{64}$/.test(migration.sha256)) {
      throw new Error(`Invalid SHA-256 for ${migration.file}`);
    }
    const actual = createHash("sha256")
      .update(readFileSync(join(directory, migration.file)))
      .digest("hex");
    if (actual !== migration.sha256) {
      throw new Error(`${migration.file} SHA-256 mismatch: expected ${migration.sha256}; got ${actual}`);
    }
  }
  return {
    total: releaseScopedFiles.length,
    pending: 1,
    finalVersion: "20260725010000",
  };
}

function validateLinkedRows(rows: Release19MigrationRow[]) {
  if (rows.some((row) => {
    const local = migrationVersion(row.local);
    const remote = migrationVersion(row.remote);
    return local && remote && local !== remote;
  })) throw new Error("Linked applied migration rows are not at exact local/remote parity");
  const remoteOnly = rows
    .filter((row) => migrationVersion(row.remote) && !migrationVersion(row.local))
    .map((row) => migrationVersion(row.remote)!);
  if (remoteOnly.length > 0) {
    throw new Error(`Linked history contains remote-only migrations: ${remoteOnly.join(", ")}`);
  }
  return {
    remote: rows.map((row) => migrationVersion(row.remote)).filter(Boolean) as string[],
    pending: rows.filter((row) => migrationVersion(row.local) && !migrationVersion(row.remote))
      .map((row) => migrationVersion(row.local)!),
  };
}

export function verifyRelease19LinkedPreflight(
  rows: Release19MigrationRow[],
  plan = loadRelease19MigrationPlan(),
): { appliedPlanMigrations: 0 | 1; pendingPlanMigrations: 0 | 1 } {
  assertMetadata(plan);
  const { remote, pending } = validateLinkedRows(rows);
  const baselineIndex = remote.indexOf(plan.linked_remote_baseline);
  if (baselineIndex < 0) throw new Error(`Linked remote baseline must contain ${plan.linked_remote_baseline}`);
  const planned = [plan.expected_final_migration];
  const applied = remote.slice(baselineIndex + 1);
  if (applied.length > 1 || JSON.stringify(applied) !== JSON.stringify(planned.slice(0, applied.length))) {
    throw new Error(
      "Linked applied migrations after the Release 18 baseline are not an exact contiguous Release 19 plan prefix",
    );
  }
  const expectedPending = planned.slice(applied.length);
  if (JSON.stringify(pending) !== JSON.stringify(expectedPending)) {
    throw new Error("Linked pending migrations do not exactly match the remaining Release 19 plan suffix");
  }
  return {
    appliedPlanMigrations: applied.length as 0 | 1,
    pendingPlanMigrations: pending.length as 0 | 1,
  };
}

export function verifyRelease19LinkedPostApply(
  rows: Release19MigrationRow[],
  plan = loadRelease19MigrationPlan(),
): void {
  assertMetadata(plan);
  if (rows.some((row) => migrationVersion(row.local) !== migrationVersion(row.remote))) {
    throw new Error("Linked migration history is not at exact local/remote parity");
  }
  if (rows.length !== plan.expected_migration_count_after_apply) {
    throw new Error(`Expected ${plan.expected_migration_count_after_apply} linked migrations after apply; found ${rows.length}`);
  }
  if (migrationVersion(rows.at(-1)?.remote) !== plan.expected_final_migration) {
    throw new Error(`Linked history does not end at planned migration ${plan.expected_final_migration}`);
  }
}

function linkedRows(supabaseBin: string): Release19MigrationRow[] {
  return parseRelease19MigrationList(execFileSync(
    supabaseBin,
    ["migration", "list", "--linked", "--output-format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  ));
}

export function main(argv = process.argv.slice(2)): void {
  const local = verifyLocalRelease19MigrationPlan();
  const supabaseBin = process.env.SUPABASE_BIN?.trim() || "supabase";
  if (argv.includes("--linked-preflight")) {
    const linked = verifyRelease19LinkedPreflight(linkedRows(supabaseBin));
    execFileSync(supabaseBin, ["db", "push", "--linked", "--dry-run"], { stdio: "inherit" });
    console.log(
      `Release 18 → Release 19 linked preflight passed (${linked.appliedPlanMigrations} applied plan migrations; ${linked.pendingPlanMigrations} pending; dry run only)`,
    );
    return;
  }
  if (argv.includes("--linked-post")) {
    verifyRelease19LinkedPostApply(linkedRows(supabaseBin));
    console.log(`Release 18 → Release 19 linked parity passed (${local.total} migrations)`);
    return;
  }
  if (argv.length > 0) throw new Error(`Unknown argument: ${argv[0]}`);
  console.log(
    `Release 18 → Release 19 local migration plan passed (${local.pending} exact file; ${local.total} total; final ${local.finalVersion})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
