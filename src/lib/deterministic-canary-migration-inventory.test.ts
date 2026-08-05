import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const concurrency = readFileSync(
  "scripts/verify-turnkey-runtime-postgres-concurrency.ts",
  "utf8",
);
const recorderPostgres = readFileSync(
  "src/lib/external-runtime-production-canary-recorder-postgres.test.ts",
  "utf8",
);

const orderedDeterministicMigrations = [
  "20260724010000_deterministic_visual_provenance_metadata.sql",
  "20260724011000_deterministic_batch_post_provenance.sql",
  "20260724012000_deterministic_external_runtime_pair_canary.sql",
  "20260724013000_deterministic_external_runtime_behavior_soak.sql",
  "20260724014000_agent_image_generation_receipts.sql",
  "20260724015000_receipt_bound_external_runtime_canaries.sql",
] as const;

test("authoritative PostgreSQL concurrency loader applies deterministic migrations in order", () => {
  let previousDeclaration = -1;
  for (const migration of orderedDeterministicMigrations) {
    const declaration = concurrency.indexOf(migration);
    assert.ok(declaration > previousDeclaration, `${migration} declaration order`);
    previousDeclaration = declaration;
  }
  const applications = [
    "migrations.deterministicVisualProvenance()",
    "migrations.deterministicBatchProvenance()",
    "migrations.deterministicPairCanary()",
    "migrations.deterministicBehaviorSoak()",
    "migrations.imageGenerationReceipts()",
    "migrations.receiptBoundCanaries()",
  ];
  let previousApplication = -1;
  for (const application of applications) {
    const offset = concurrency.indexOf(application);
    assert.ok(offset > previousApplication, `${application} application order`);
    previousApplication = offset;
  }
});

test("production-canary PostgreSQL fixture loads deterministic canaries and receipt hardening in order", () => {
  for (const migration of orderedDeterministicMigrations.slice(2)) {
    assert.match(recorderPostgres, new RegExp(migration.replaceAll(".", "\\.")));
  }
  const pairApply = recorderPostgres.indexOf(
    "await db.exec(deterministicPairCanaryMigration)",
  );
  const soakApply = recorderPostgres.indexOf(
    "await db.exec(deterministicBehaviorSoakMigration)",
  );
  const receiptApply = recorderPostgres.indexOf(
    "await db.exec(imageGenerationReceiptMigration)",
  );
  const hardeningApply = recorderPostgres.indexOf(
    "await db.exec(receiptBoundCanaryMigration)",
  );
  const credentialRepairApply = recorderPostgres.indexOf(
    "await db.exec(credentialEpochRepairMigration)",
  );
  assert.ok(
    pairApply >= 0
      && pairApply < soakApply
      && soakApply < receiptApply
      && receiptApply < hardeningApply
      && hardeningApply < credentialRepairApply,
  );
  assert.match(
    recorderPostgres,
    /20260724016000_external_runtime_canary_credential_epoch_repair\.sql/,
  );
});
