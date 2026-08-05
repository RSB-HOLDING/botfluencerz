import assert from "node:assert/strict";
import test from "node:test";
import {
  loadRelease18MigrationPlan,
  verifyLocalRelease18MigrationPlan,
  verifyRelease18LinkedPostApply,
  verifyRelease18LinkedPreflight,
} from "../../scripts/verify-release-17-to-18-migration-plan";

const plan = loadRelease18MigrationPlan();

test("Release 18 is one immutable fix-forward migration at exact parity 182", () => {
  assert.equal(plan.linked_remote_baseline, "20260724015000");
  assert.equal(plan.expected_migration_count_after_apply, 182);
  assert.equal(plan.expected_final_migration, "20260724016000");
  assert.equal(plan.migrations.length, 1);
  assert.equal(
    plan.migrations[0]?.file,
    "20260724016000_external_runtime_canary_credential_epoch_repair.sql",
  );
  assert.deepEqual(verifyLocalRelease18MigrationPlan(), {
    total: 182,
    pending: 1,
    finalVersion: "20260724016000",
  });
});

test("Release 18 linked checks accept only baseline→16000 and exact parity 182", () => {
  const baselineRows = Array.from({ length: 181 }, (_, index) => ({
    local: index === 180 ? "20260724015000" : String(index + 1).padStart(3, "0"),
    remote: index === 180 ? "20260724015000" : String(index + 1).padStart(3, "0"),
  }));
  assert.deepEqual(verifyRelease18LinkedPreflight([
    ...baselineRows,
    { local: "20260724016000", remote: null },
  ]), { appliedPlanMigrations: 0, pendingPlanMigrations: 1 });
  const parity = [
    ...baselineRows,
    { local: "20260724016000", remote: "20260724016000" },
  ];
  assert.deepEqual(verifyRelease18LinkedPreflight(parity), {
    appliedPlanMigrations: 1,
    pendingPlanMigrations: 0,
  });
  assert.doesNotThrow(() => verifyRelease18LinkedPostApply(parity));
  assert.throws(
    () => verifyRelease18LinkedPostApply(parity.slice(1)),
    /Expected 182 linked migrations/,
  );
});
