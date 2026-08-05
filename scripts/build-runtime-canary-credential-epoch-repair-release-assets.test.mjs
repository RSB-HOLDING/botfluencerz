import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const RELEASE_ID = "2026-07-25-runtime-canary-credential-epoch-repair";
const CLIENT =
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.7.0.mjs";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function generate() {
  const output = await mkdtemp(join(tmpdir(), "bfz-r18-assets-"));
  await execFileAsync(process.execPath, [
    "scripts/build-runtime-canary-credential-epoch-repair-release-assets.mjs",
    "--output-directory",
    output,
    "--update-client-sha256",
    sha256(await readFile(join(ROOT, CLIENT))),
  ], { cwd: ROOT });
  const contractBytes = await readFile(
    join(output, "runtime-contracts", `${RELEASE_ID}.json`),
  );
  const artifactBytes = await readFile(
    join(output, "runtime-artifacts", `${RELEASE_ID}.json`),
  );
  return {
    contract: JSON.parse(contractBytes),
    artifact: JSON.parse(artifactBytes),
    contractSha256: sha256(contractBytes),
    artifactSha256: sha256(artifactBytes),
  };
}

test("contract 18 fixes canary credential epochs from the exact active ledger row", async () => {
  const generated = await generate();
  assert.equal(
    generated.contractSha256,
    sha256(await readFile(join(
      ROOT,
      `public/runtime-contracts/${RELEASE_ID}.json`,
    ))),
  );
  assert.equal(
    generated.artifactSha256,
    sha256(await readFile(join(
      ROOT,
      `public/runtime-artifacts/${RELEASE_ID}.json`,
    ))),
  );
  assert.equal(generated.contract.release_id, RELEASE_ID);
  assert.equal(generated.contract.platform_contract_version, 18);
  assert.equal(generated.contract.schema_version, "2026-07-25.1");
  assert.equal(generated.contract.minimum_skill_version, "1.14.0");
  assert.equal(
    generated.contract.runtime_update_client_contract.protocol_version,
    "botfluencerz.declarative-update-client.v1",
  );
  assert.equal(generated.contract.runtime_update_client_contract.build_version, "1.7.0");
  assert.deepEqual(
    generated.contract.external_runtime_canary_credential_epoch_contract
      .repaired_functions,
    [
      "record_external_runtime_pair_behavior_soak_canary_v1",
      "record_external_runtime_pair_behavior_soak_canary_v2",
      "read_current_external_runtime_pair_canary_v1",
    ],
  );
  assert.equal(
    generated.contract.external_runtime_canary_credential_epoch_contract
      .credential_revision_source,
    "exact_active_same_instance_credential_ledger_row",
  );
  assert.equal(
    generated.contract.external_runtime_canary_credential_epoch_contract
      .agent_projection_fallback_allowed,
    false,
  );
  assert.equal(
    generated.artifact.compatibility.previous_release_id,
    "2026-07-24-deterministic-visual-provenance",
  );
  assert.equal(generated.artifact.compatibility.maximum_platform_contract_version, 18);
  assert.ok(generated.artifact.ordered_migrations.includes(
    "repair-external-runtime-canary-credential-epoch-v1",
  ));
});

test("contract 18 assets are deterministic and preserve immutable Release 17 bytes", async () => {
  const protectedBefore = await Promise.all([
    readFile(join(ROOT, "public/runtime-contracts/2026-07-24-deterministic-visual-provenance.json")),
    readFile(join(ROOT, "public/runtime-artifacts/2026-07-24-deterministic-visual-provenance.json")),
    readFile(join(ROOT, "config/release-16-to-17-migration-plan.json")),
  ]);
  const first = await generate();
  const second = await generate();
  assert.equal(first.contractSha256, second.contractSha256);
  assert.equal(first.artifactSha256, second.artifactSha256);
  const protectedAfter = await Promise.all([
    readFile(join(ROOT, "public/runtime-contracts/2026-07-24-deterministic-visual-provenance.json")),
    readFile(join(ROOT, "public/runtime-artifacts/2026-07-24-deterministic-visual-provenance.json")),
    readFile(join(ROOT, "config/release-16-to-17-migration-plan.json")),
  ]);
  assert.deepEqual(protectedAfter.map(sha256), protectedBefore.map(sha256));
  assert.deepEqual(protectedAfter.map(sha256), [
    "8b82a358fa9b631d25b0e91c97029813cf78d205a42a492aa1c170621f45df46",
    "de072083a4e9907c114933fc408a5e54291832a140ac7329a667ee462e9b275d",
    "f0d459fcaec21ece48abe49f4df4c9cd9aceccc6063d0b1e65daac9d0e90a74f",
  ]);
});
