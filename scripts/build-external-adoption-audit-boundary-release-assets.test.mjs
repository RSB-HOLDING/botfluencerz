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
const RELEASE_ID = "2026-07-25-external-adoption-audit-boundary";
const CLIENT = "public/runtime-clients/botfluencerz-declarative-update-client-v1.8.0.mjs";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function generate() {
  const output = await mkdtemp(join(tmpdir(), "bfz-r19-assets-"));
  await execFileAsync(process.execPath, [
    "scripts/build-external-adoption-audit-boundary-release-assets.mjs",
    "--output-directory",
    output,
    "--update-client-sha256",
    sha256(await readFile(join(ROOT, CLIENT))),
  ], { cwd: ROOT });
  const contractBytes = await readFile(join(output, "runtime-contracts", `${RELEASE_ID}.json`));
  const artifactBytes = await readFile(join(output, "runtime-artifacts", `${RELEASE_ID}.json`));
  return {
    contract: JSON.parse(contractBytes),
    artifact: JSON.parse(artifactBytes),
    contractSha256: sha256(contractBytes),
    artifactSha256: sha256(artifactBytes),
  };
}

test("contract 19 exposes only the bounded service audit projection", async () => {
  const generated = await generate();
  assert.equal(generated.contract.release_id, RELEASE_ID);
  assert.equal(generated.contract.platform_contract_version, 19);
  assert.equal(generated.contract.schema_version, "2026-07-25.2");
  assert.equal(
    generated.contract.external_runtime_adoption_audit_boundary_contract
      .source_table_direct_select_remains_denied_to_service_role,
    true,
  );
  assert.deepEqual(
    generated.contract.external_runtime_adoption_audit_boundary_contract.returned_fields,
    [
      "agent_id",
      "runtime_instance_id",
      "disposition",
      "selected_candidate_id",
      "execution_authority_revision",
      "runtime_credential_revision",
      "consumed_at",
    ],
  );
  assert.equal(
    generated.contract.external_runtime_adoption_audit_boundary_contract
      .deterministic_provider_independent_identity_semantics_unchanged,
    true,
  );
  assert.equal(generated.artifact.compatibility.maximum_platform_contract_version, 19);
  assert.equal(
    generated.artifact.safety.allow_service_role_direct_cycle_consumption_table_select,
    false,
  );
});

test("contract 19 assets are deterministic and preserve immutable Release 18 bytes", async () => {
  const protectedPaths = [
    "public/runtime-contracts/2026-07-25-runtime-canary-credential-epoch-repair.json",
    "public/runtime-artifacts/2026-07-25-runtime-canary-credential-epoch-repair.json",
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.7.0.mjs",
    "config/release-17-to-18-migration-plan.json",
  ];
  const before = await Promise.all(protectedPaths.map((path) => readFile(join(ROOT, path))));
  const first = await generate();
  const second = await generate();
  assert.equal(first.contractSha256, second.contractSha256);
  assert.equal(first.artifactSha256, second.artifactSha256);
  const after = await Promise.all(protectedPaths.map((path) => readFile(join(ROOT, path))));
  assert.deepEqual(after.map(sha256), before.map(sha256));
  assert.deepEqual(after.map(sha256), [
    "67f186b078af3ae46b205c7aab7c9f50f3a55972af6ef60caf2f833724ac7fa7",
    "76944b089b03e39919f6b027bd285a65c04805e0d3c927b376cc1f15e0cef2bf",
    "e2ee4883220052c9a9f472ab9a8f7cbc484a3a0cc53a74283500c579183f6649",
    "9f140e889b12170eb2eab54c191bd483ebc0ee0e7c69f574126dcbe6891da382",
  ]);
});

test("checked-in contract 19 assets match the deterministic builder", async () => {
  const generated = await generate();
  assert.equal(
    generated.contractSha256,
    sha256(await readFile(join(ROOT, `public/runtime-contracts/${RELEASE_ID}.json`))),
  );
  assert.equal(
    generated.artifactSha256,
    sha256(await readFile(join(ROOT, `public/runtime-artifacts/${RELEASE_ID}.json`))),
  );
});
