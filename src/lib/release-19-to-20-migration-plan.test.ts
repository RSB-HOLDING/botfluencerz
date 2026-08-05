import assert from "node:assert/strict";
import test from "node:test";
import {
  loadRelease20MigrationPlan,
  verifyLocalRelease20MigrationPlan,
  verifyRelease20LinkedPostApply,
  verifyRelease20LinkedPreflight,
} from "../../scripts/verify-release-19-to-20-migration-plan";

const plan = loadRelease20MigrationPlan();

test("Release 20 is one immutable fix-forward migration at exact parity 185", () => {
  assert.equal(plan.source_release_commit, "e925f6a4c9e928437d37f3d9b33f1589bd2ce65c");
  assert.equal(plan.linked_remote_baseline, "20260725011000");
  assert.equal(plan.expected_migration_count_after_apply, 185);
  assert.equal(plan.expected_final_migration, "20260726001000");
  assert.deepEqual(verifyLocalRelease20MigrationPlan(), {
    total: 185,
    pending: 1,
    finalVersion: "20260726001000",
  });
});

test("Release 20 linked checks accept only baseline to 26001000 at exact parity 185", () => {
  const baselineRows = Array.from({ length: 184 }, (_, index) => ({
    local: index === 183 ? "20260725011000" : String(index + 1).padStart(3, "0"),
    remote: index === 183 ? "20260725011000" : String(index + 1).padStart(3, "0"),
  }));
  assert.deepEqual(verifyRelease20LinkedPreflight([
    ...baselineRows,
    { local: "20260726001000", remote: null },
  ]), { appliedPlanMigrations: 0, pendingPlanMigrations: 1 });
  const parity = [
    ...baselineRows,
    { local: "20260726001000", remote: "20260726001000" },
  ];
  assert.deepEqual(verifyRelease20LinkedPreflight(parity), {
    appliedPlanMigrations: 1,
    pendingPlanMigrations: 0,
  });
  assert.doesNotThrow(() => verifyRelease20LinkedPostApply(parity));
  assert.throws(
    () => verifyRelease20LinkedPostApply(parity.slice(1)),
    /Expected 185 linked migrations/,
  );
});
