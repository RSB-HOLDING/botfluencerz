import assert from "node:assert/strict";
import test from "node:test";
import {
  loadRelease19MigrationPlan,
  verifyLocalRelease19MigrationPlan,
  verifyRelease19LinkedPostApply,
  verifyRelease19LinkedPreflight,
} from "../../scripts/verify-release-18-to-19-migration-plan";

const plan = loadRelease19MigrationPlan();

test("Release 19 is one immutable fix-forward migration at exact parity 183", () => {
  assert.equal(plan.source_release_commit, "47cf28476db1c9fc2fa98bec0a8c03b201c6754b");
  assert.equal(plan.linked_remote_baseline, "20260724016000");
  assert.equal(plan.expected_migration_count_after_apply, 183);
  assert.equal(plan.expected_final_migration, "20260725010000");
  assert.deepEqual(verifyLocalRelease19MigrationPlan(), {
    total: 183,
    pending: 1,
    finalVersion: "20260725010000",
  });
});

test("Release 19 linked checks accept only baseline→25010000 and exact parity 183", () => {
  const baselineRows = Array.from({ length: 182 }, (_, index) => ({
    local: index === 181 ? "20260724016000" : String(index + 1).padStart(3, "0"),
    remote: index === 181 ? "20260724016000" : String(index + 1).padStart(3, "0"),
  }));
  assert.deepEqual(verifyRelease19LinkedPreflight([
    ...baselineRows,
    { local: "20260725010000", remote: null },
  ]), { appliedPlanMigrations: 0, pendingPlanMigrations: 1 });
  const parity = [
    ...baselineRows,
    { local: "20260725010000", remote: "20260725010000" },
  ];
  assert.deepEqual(verifyRelease19LinkedPreflight(parity), {
    appliedPlanMigrations: 1,
    pendingPlanMigrations: 0,
  });
  assert.doesNotThrow(() => verifyRelease19LinkedPostApply(parity));
  assert.throws(
    () => verifyRelease19LinkedPostApply(parity.slice(1)),
    /Expected 183 linked migrations/,
  );
});
