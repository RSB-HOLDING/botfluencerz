import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  loadRelease17MigrationPlan,
  parseRelease17MigrationList,
  verifyLocalRelease17MigrationPlan,
  verifyRelease17LinkedPostApply,
  verifyRelease17LinkedPreflight,
} from "../../scripts/verify-release-16-to-17-migration-plan";

test("Release 16 → Release 17 plan pins the exact six post-baseline migrations", () => {
  const plan = loadRelease17MigrationPlan();
  assert.equal(plan.source_release_id, "2026-07-22-turnkey-external-runtimes");
  assert.equal(plan.source_release_commit, "d9030f753fa572aa19b9fcf28372b49466bf50f6");
  assert.equal(plan.source_platform_contract_version, 16);
  assert.equal(plan.target_release_id, "2026-07-24-deterministic-visual-provenance");
  assert.equal(plan.target_platform_contract_version, 17);
  assert.deepEqual(verifyLocalRelease17MigrationPlan(), {
    total: 181,
    pending: 6,
    finalVersion: "20260724015000",
  });
});

test("package scripts expose the reviewed Release 17 migration gates", () => {
  const packageJson = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  assert.equal(
    packageJson.scripts["release:r17:migrations:verify"],
    "tsx scripts/verify-release-16-to-17-migration-plan.ts",
  );
  assert.equal(
    packageJson.scripts["release:r17:migrations:preflight"],
    "tsx scripts/verify-release-16-to-17-migration-plan.ts --linked-preflight",
  );
  assert.equal(
    packageJson.scripts["release:r17:migrations:post"],
    "tsx scripts/verify-release-16-to-17-migration-plan.ts --linked-post",
  );
});

test("Release 17 linked preflight accepts only the exact ordered suffix", () => {
  const plan = loadRelease17MigrationPlan();
  const rows = [
    {
      local: `${plan.linked_remote_baseline}_baseline.sql`,
      remote: plan.linked_remote_baseline,
    },
    ...plan.migrations.map((migration) => ({
      local: migration.file,
      remote: null,
    })),
  ];
  assert.deepEqual(verifyRelease17LinkedPreflight(rows, plan), {
    appliedPlanMigrations: 0,
    pendingPlanMigrations: 6,
  });
  assert.throws(
    () => verifyRelease17LinkedPreflight(rows.slice(0, -1), plan),
    /remaining Release 17 plan suffix/,
  );
  assert.throws(
    () => verifyRelease17LinkedPreflight([
      { local: "20260722023000_old.sql", remote: "20260722023000" },
      ...rows.slice(1),
    ], plan),
    /baseline must contain/,
  );
});

test("Release 17 linked preflight resumes only an exact contiguous prefix", () => {
  const plan = loadRelease17MigrationPlan();
  const appliedCount = 3;
  const rows = [
    {
      local: `${plan.linked_remote_baseline}_baseline.sql`,
      remote: plan.linked_remote_baseline,
    },
    ...plan.migrations.map((migration, index) => ({
      local: migration.file,
      remote: index < appliedCount ? migration.file.slice(0, 14) : null,
    })),
  ];
  assert.deepEqual(verifyRelease17LinkedPreflight(rows, plan), {
    appliedPlanMigrations: appliedCount,
    pendingPlanMigrations: 3,
  });

  const gap = structuredClone(rows);
  gap[2]!.remote = null;
  assert.throws(
    () => verifyRelease17LinkedPreflight(gap, plan),
    /exact contiguous Release 17 plan prefix/,
  );

  const reordered = structuredClone(rows);
  [reordered[1]!.remote, reordered[2]!.remote] = [
    reordered[2]!.remote,
    reordered[1]!.remote,
  ];
  assert.throws(
    () => verifyRelease17LinkedPreflight(reordered, plan),
    /applied migration rows are not at exact local\/remote parity/,
  );

  const unknown = structuredClone(rows);
  unknown.splice(2, 0, {
    local: "20260724010500_unknown.sql",
    remote: "20260724010500",
  });
  assert.throws(
    () => verifyRelease17LinkedPreflight(unknown, plan),
    /exact contiguous Release 17 plan prefix/,
  );
});

test("Release 17 post-apply proof requires exact 181 parity and final version", () => {
  const plan = loadRelease17MigrationPlan();
  const finalVersion = plan.migrations.at(-1)!.file.slice(0, 14);
  const rows = Array.from(
    { length: plan.expected_migration_count_after_apply },
    (_, index) => {
      const version = index === plan.expected_migration_count_after_apply - 1
        ? finalVersion
        : String(20260101000000 + index).padStart(14, "0");
      return { local: version, remote: version };
    },
  );
  assert.doesNotThrow(() => verifyRelease17LinkedPostApply(rows, plan));
  assert.throws(
    () => verifyRelease17LinkedPostApply(rows.slice(1), plan),
    /Expected 181 linked migrations/,
  );
  assert.throws(
    () => verifyRelease17LinkedPostApply([
      ...rows.slice(0, -1),
      { local: finalVersion, remote: null },
    ], plan),
    /not at exact local\/remote parity/,
  );
});

test("Release 17 Supabase list parser accepts wrapped JSON only", () => {
  assert.deepEqual(
    parseRelease17MigrationList(
      `notice\n{"migrations":[{"local":"1","remote":null}]}\n`,
    ),
    [{ local: "1", remote: null }],
  );
  assert.throws(
    () => parseRelease17MigrationList("no json"),
    /did not return JSON/,
  );
});
