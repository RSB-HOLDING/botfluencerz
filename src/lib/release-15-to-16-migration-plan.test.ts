import assert from "node:assert/strict";
import test from "node:test";
import {
  loadReleaseMigrationPlan,
  parseMigrationList,
  verifyLinkedPostApply,
  verifyLinkedPreflight,
  verifyLocalReleaseMigrationPlan,
} from "../../scripts/verify-release-15-to-16-migration-plan";

test("deployed PR75 → Release 16 migration plan exactly pins every post-baseline file", () => {
  const plan = loadReleaseMigrationPlan();
  assert.equal(plan.source_release_id, "2026-07-20-semantic-visual-identity");
  assert.equal(plan.source_release_commit, "d71b26d2e0c95fe6d440ea88c22b7f923f10203b");
  assert.equal(plan.source_platform_contract_version, 13);
  assert.equal(plan.intermediate_release_15_deployment_required, false);
  const result = verifyLocalReleaseMigrationPlan();
  assert.deepEqual(result, {
    total: 175,
    pending: 27,
    finalVersion: "20260722024000",
  });
});

test("linked preflight accepts only the exact baseline and ordered pending plan", () => {
  const plan = loadReleaseMigrationPlan();
  const rows = [
    { local: `${plan.linked_remote_baseline}_baseline.sql`, remote: plan.linked_remote_baseline },
    ...plan.migrations.map((migration) => ({ local: migration.file, remote: null })),
  ];
  assert.deepEqual(verifyLinkedPreflight(rows, plan), {
    appliedPlanMigrations: 0,
    pendingPlanMigrations: 27,
  });
  assert.throws(
    () => verifyLinkedPreflight(rows.slice(0, -1), plan),
    /remaining Release 16 plan suffix/,
  );
  assert.throws(
    () => verifyLinkedPreflight([
      { local: "20260720080000_old.sql", remote: "20260720080000" },
      ...rows.slice(1),
    ], plan),
    /baseline must contain/,
  );
});

test("linked preflight resumes only an exact contiguous applied prefix", () => {
  const plan = loadReleaseMigrationPlan();
  const appliedCount = 10;
  const baseline = {
    local: `${plan.linked_remote_baseline}_baseline.sql`,
    remote: plan.linked_remote_baseline,
  };
  const rows = [
    baseline,
    ...plan.migrations.map((migration, index) => ({
      local: migration.file,
      remote: index < appliedCount ? migration.file.slice(0, 14) : null,
    })),
  ];
  assert.deepEqual(verifyLinkedPreflight(rows, plan), {
    appliedPlanMigrations: appliedCount,
    pendingPlanMigrations: plan.migrations.length - appliedCount,
  });

  const gap = structuredClone(rows);
  gap[2]!.remote = null;
  assert.throws(
    () => verifyLinkedPreflight(gap, plan),
    /exact contiguous Release 16 plan prefix/,
  );

  const reordered = structuredClone(rows);
  [reordered[1]!.remote, reordered[2]!.remote] = [
    reordered[2]!.remote,
    reordered[1]!.remote,
  ];
  assert.throws(
    () => verifyLinkedPreflight(reordered, plan),
    /applied migration rows are not at exact local\/remote parity/,
  );

  const unknown = structuredClone(rows);
  unknown.splice(2, 0, {
    local: "20260721010500_unknown.sql",
    remote: "20260721010500",
  });
  assert.throws(
    () => verifyLinkedPreflight(unknown, plan),
    /exact contiguous Release 16 plan prefix/,
  );

  const missingPending = rows.slice(0, -1);
  assert.throws(
    () => verifyLinkedPreflight(missingPending, plan),
    /remaining Release 16 plan suffix/,
  );

  const pendingReordered = structuredClone(rows);
  [pendingReordered.at(-1)!.local, pendingReordered.at(-2)!.local] = [
    pendingReordered.at(-2)!.local,
    pendingReordered.at(-1)!.local,
  ];
  assert.throws(
    () => verifyLinkedPreflight(pendingReordered, plan),
    /remaining Release 16 plan suffix/,
  );

  const divergentApplied = structuredClone(rows);
  divergentApplied[1]!.local = plan.migrations[1]!.file;
  assert.throws(
    () => verifyLinkedPreflight(divergentApplied, plan),
    /applied migration rows are not at exact local\/remote parity/,
  );
});

test("linked post-apply proof requires exact parity, count, and final version", () => {
  const plan = loadReleaseMigrationPlan();
  const finalVersion = plan.migrations.at(-1)!.file.slice(0, 14);
  const rows = Array.from({ length: plan.expected_migration_count_after_apply }, (_, index) => {
    const version = index === plan.expected_migration_count_after_apply - 1
      ? finalVersion
      : String(20260101000000 + index).padStart(14, "0");
    return { local: version, remote: version };
  });
  assert.doesNotThrow(() => verifyLinkedPostApply(rows, plan));
  assert.throws(
    () => verifyLinkedPostApply(rows.slice(1), plan),
    /Expected 175 linked migrations/,
  );
  assert.throws(
    () => verifyLinkedPostApply([
      ...rows.slice(0, -1),
      { local: finalVersion, remote: null },
    ], plan),
    /not at exact local\/remote parity/,
  );
});

test("Supabase list parser rejects prose-only output and accepts wrapped JSON", () => {
  assert.deepEqual(
    parseMigrationList(`notice\n{"migrations":[{"local":"1","remote":null}]}\n`),
    [{ local: "1", remote: null }],
  );
  assert.throws(() => parseMigrationList("no json"), /did not return JSON/);
});
