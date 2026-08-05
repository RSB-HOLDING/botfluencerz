import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

export const RELEASE_17_MIGRATION_PLAN_PATH =
  "config/release-16-to-17-migration-plan.json";
export const RELEASE_17_MIGRATION_DIRECTORY = "supabase/migrations";

export type Release17MigrationPlan = {
  schema_version: "botfluencerz.release-migration-plan.v1";
  source_release_id: string;
  source_release_commit: string;
  source_platform_contract_version: 16;
  target_release_id: string;
  target_platform_contract_version: 17;
  linked_remote_baseline: string;
  expected_migration_count_after_apply: 181;
  rollback_policy: "fix_forward_only";
  migrations: Array<{ file: string; sha256: string }>;
};

export type Release17MigrationRow = {
  local?: string | null;
  remote?: string | null;
};

function migrationVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = basename(value.trim()).match(/^(\d{3}|\d{14})(?:_|$)/);
  return match?.[1] ?? null;
}

export function parseRelease17MigrationList(
  stdout: string,
): Release17MigrationRow[] {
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
  return rows as Release17MigrationRow[];
}

export function loadRelease17MigrationPlan(
  path = RELEASE_17_MIGRATION_PLAN_PATH,
): Release17MigrationPlan {
  return JSON.parse(readFileSync(path, "utf8")) as Release17MigrationPlan;
}

export function verifyLocalRelease17MigrationPlan(input: {
  plan?: Release17MigrationPlan;
  migrationDirectory?: string;
} = {}): { total: number; pending: number; finalVersion: string } {
  const plan = input.plan ?? loadRelease17MigrationPlan();
  const directory = input.migrationDirectory ?? RELEASE_17_MIGRATION_DIRECTORY;
  if (
    plan.schema_version !== "botfluencerz.release-migration-plan.v1"
    || plan.source_release_id !== "2026-07-22-turnkey-external-runtimes"
    || plan.source_release_commit !== "d9030f753fa572aa19b9fcf28372b49466bf50f6"
    || plan.source_platform_contract_version !== 16
    || plan.target_release_id !== "2026-07-24-deterministic-visual-provenance"
    || plan.target_platform_contract_version !== 17
    || plan.linked_remote_baseline !== "20260722024000"
    || plan.expected_migration_count_after_apply !== 181
    || plan.rollback_policy !== "fix_forward_only"
  ) {
    throw new Error("Release 17 migration plan metadata is invalid");
  }

  const localFiles = readdirSync(directory)
    .filter((file) => /^(?:\d{3}|\d{14})_.+\.sql$/.test(file))
    .sort();
  const finalPlannedVersion = migrationVersion(plan.migrations.at(-1)?.file);
  const release17Files = localFiles.filter((file) => {
    const version = migrationVersion(file);
    return version !== null
      && finalPlannedVersion !== null
      && version <= finalPlannedVersion;
  });
  if (release17Files.length !== plan.expected_migration_count_after_apply) {
    throw new Error(
      `Expected ${plan.expected_migration_count_after_apply} Release 17 local migrations; found ${release17Files.length}`,
    );
  }
  const baselineIndex = release17Files.findIndex(
    (file) => migrationVersion(file) === plan.linked_remote_baseline,
  );
  if (baselineIndex < 0) {
    throw new Error(`Baseline migration ${plan.linked_remote_baseline} is absent`);
  }
  const plannedFiles = plan.migrations.map((migration) => migration.file);
  const actualPending = release17Files.slice(baselineIndex + 1);
  if (JSON.stringify(actualPending) !== JSON.stringify(plannedFiles)) {
    throw new Error(
      "Local migrations after the deployed Release 16 baseline do not exactly match the immutable Release 17 plan",
    );
  }
  if (plannedFiles.length !== 6 || new Set(plannedFiles).size !== plannedFiles.length) {
    throw new Error("Release 17 migration plan must contain exactly six unique files");
  }

  for (const migration of plan.migrations) {
    if (!/^[0-9a-f]{64}$/.test(migration.sha256)) {
      throw new Error(`Invalid SHA-256 for ${migration.file}`);
    }
    const actual = createHash("sha256")
      .update(readFileSync(join(directory, migration.file)))
      .digest("hex");
    if (actual !== migration.sha256) {
      throw new Error(
        `${migration.file} SHA-256 mismatch: expected ${migration.sha256}; got ${actual}`,
      );
    }
  }

  return {
    total: release17Files.length,
    pending: plannedFiles.length,
    finalVersion: migrationVersion(plannedFiles.at(-1))!,
  };
}

export function verifyRelease17LinkedPreflight(
  rows: Release17MigrationRow[],
  plan = loadRelease17MigrationPlan(),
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

  const remote = rows
    .map((row) => migrationVersion(row.remote))
    .filter(Boolean) as string[];
  const baselineIndex = remote.indexOf(plan.linked_remote_baseline);
  if (baselineIndex < 0) {
    throw new Error(
      `Linked remote baseline must contain ${plan.linked_remote_baseline}`,
    );
  }
  const pending = rows
    .filter((row) => migrationVersion(row.local) && !migrationVersion(row.remote))
    .map((row) => migrationVersion(row.local)!);
  const planned = plan.migrations.map(
    (migration) => migrationVersion(migration.file)!,
  );
  const appliedPlan = remote.slice(baselineIndex + 1);
  if (
    appliedPlan.length > planned.length
    || JSON.stringify(appliedPlan) !== JSON.stringify(planned.slice(0, appliedPlan.length))
  ) {
    throw new Error(
      "Linked applied migrations after the Release 16 baseline are not an exact contiguous Release 17 plan prefix",
    );
  }
  const expectedPending = planned.slice(appliedPlan.length);
  if (JSON.stringify(pending) !== JSON.stringify(expectedPending)) {
    throw new Error(
      "Linked pending migrations do not exactly match the remaining Release 17 plan suffix",
    );
  }
  return {
    appliedPlanMigrations: appliedPlan.length,
    pendingPlanMigrations: pending.length,
  };
}

export function verifyRelease17LinkedPostApply(
  rows: Release17MigrationRow[],
  plan = loadRelease17MigrationPlan(),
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

function linkedRows(supabaseBin: string): Release17MigrationRow[] {
  const stdout = execFileSync(
    supabaseBin,
    ["migration", "list", "--linked", "--output-format", "json"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  return parseRelease17MigrationList(stdout);
}

export function main(argv = process.argv.slice(2)): void {
  const local = verifyLocalRelease17MigrationPlan();
  const supabaseBin = process.env.SUPABASE_BIN?.trim() || "supabase";
  if (argv.includes("--linked-preflight")) {
    const linked = verifyRelease17LinkedPreflight(linkedRows(supabaseBin));
    execFileSync(supabaseBin, ["db", "push", "--linked", "--dry-run"], {
      stdio: "inherit",
    });
    console.log(
      `Release 16 → Release 17 linked preflight passed (${linked.appliedPlanMigrations} applied plan migrations; ${linked.pendingPlanMigrations} pending; dry run only)`,
    );
    return;
  }
  if (argv.includes("--linked-post")) {
    verifyRelease17LinkedPostApply(linkedRows(supabaseBin));
    console.log(
      `Release 16 → Release 17 linked parity passed (${local.total} migrations)`,
    );
    return;
  }
  if (argv.length > 0) throw new Error(`Unknown argument: ${argv[0]}`);
  console.log(
    `Release 16 → Release 17 local migration plan passed (${local.pending} exact files; ${local.total} total)`,
  );
}

if (
  process.argv[1]
  && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
