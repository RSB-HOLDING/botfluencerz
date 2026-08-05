import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const RELEASE_ID = "2026-07-26-one-confirmation-runtime-onboarding";
const CLIENT = "public/runtime-clients/botfluencerz-declarative-update-client-v1.9.0.mjs";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function generate() {
  const output = await mkdtemp(join(tmpdir(), "bfz-r20-assets-"));
  await execFileAsync(process.execPath, [
    "scripts/build-one-confirmation-runtime-onboarding-release-assets.mjs",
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

test("contract 20 exposes one-confirmation onboarding and three maintained signup pairs", async () => {
  const generated = await generate();
  assert.equal(generated.contract.release_id, RELEASE_ID);
  assert.equal(generated.contract.platform_contract_version, 20);
  assert.equal(generated.contract.schema_version, "2026-07-26.1");
  assert.equal(
    generated.contract.one_confirmation_runtime_onboarding_contract
      .one_human_confirmation_atomically_claims_grants_autonomy_and_approves_exact_session,
    true,
  );
  assert.deepEqual(
    generated.contract.one_confirmation_runtime_onboarding_contract
      .maintained_fresh_registration_pairs,
    [
      "openclaw/packaged_openclaw",
      "anthropic/generic_stdio",
      "openai/generic_stdio",
    ],
  );
  assert.equal(
    generated.contract.external_runtime_distribution_contract
      .fresh_registration_readiness.pairs["custom/generic_stdio"]
      .fresh_registration_enabled,
    false,
  );
  assert.equal(generated.artifact.compatibility.maximum_platform_contract_version, 20);
  assert.equal(
    generated.artifact.safety.allow_custom_generic_stdio_fresh_registration,
    false,
  );
  assert.equal(
    generated.contract.external_runtime_distribution_contract
      .onboarding_session_controller.build_version,
    "0.6.0",
  );
  assert.deepEqual(
    generated.artifact.runtime_update_client.host_runtime_conformance
      .required_exact_keys,
    generated.contract.runtime_update_client_contract.host_runtime_conformance
      .required_exact_keys,
  );
});

test("contract 20 assets are deterministic and preserve immutable Release 19 bytes", async () => {
  const protectedPaths = [
    "public/runtime-contracts/2026-07-25-external-adoption-audit-boundary.json",
    "public/runtime-artifacts/2026-07-25-external-adoption-audit-boundary.json",
    "public/runtime-clients/botfluencerz-declarative-update-client-v1.8.0.mjs",
  ];
  const before = await Promise.all(protectedPaths.map((path) => readFile(join(ROOT, path))));
  const first = await generate();
  const second = await generate();
  assert.equal(first.contractSha256, second.contractSha256);
  assert.equal(first.artifactSha256, second.artifactSha256);
  const after = await Promise.all(protectedPaths.map((path) => readFile(join(ROOT, path))));
  assert.deepEqual(after.map(sha256), before.map(sha256));
  assert.deepEqual(after.map(sha256), [
    "3faac24c5afb987553ccfb452c960848b44ea14f40beb020e2bc022caa9f08b8",
    "6ca54a044b0dddf235fca95653d5480726cc782108c7e0824770a154b5996277",
    "9607ad7a956223b11202816796247e3f03407761ab6d7bea5c5a36ed12195f01",
  ]);
});

test("checked-in contract 20 assets match the deterministic builder", async () => {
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

test("contract 20 active closure regeneration is idempotent", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "bfz-r20-active-"));
  const activeContract = join(temporary, "active.json");
  await copyFile(join(ROOT, "config/runtime-release-contract.json"), activeContract);
  const updaterSha256 = sha256(await readFile(join(ROOT, CLIENT)));
  for (const suffix of ["first", "second"]) {
    await execFileAsync(process.execPath, [
      "scripts/build-one-confirmation-runtime-onboarding-release-assets.mjs",
      "--output-directory",
      join(temporary, suffix),
      "--active-contract-path",
      activeContract,
      "--update-client-sha256",
      updaterSha256,
    ], { cwd: ROOT });
  }
  const active = JSON.parse(await readFile(activeContract, "utf8"));
  assert.equal(
    active.immutable_release_assets.length,
    new Set(active.immutable_release_assets).size,
  );
  assert.equal(
    active.immutable_release_assets.filter((path) =>
      path === "public/runtime-clients/botfluencerz-runtime-host-installer-v0.4.0.mjs"
    ).length,
    1,
  );
  assert.equal(
    active.immutable_release_assets.filter((path) =>
      path === "public/runtime-clients/botfluencerz-runtime-host-setup-v0.6.0.mjs"
    ).length,
    1,
  );
});
