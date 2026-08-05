import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import test from "node:test";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const RELEASE_ID = "2026-07-24-deterministic-visual-provenance";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const ASSETS = Object.freeze({
  "update-client-sha256": "public/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs",
  "setup-host-sha256": "public/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
  "onboarding-session-controller-sha256": "public/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
  "pr75-openclaw-bootstrap-sha256": "public/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs",
  "pr75-generic-bootstrap-sha256": "public/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs",
  "runtime-host-sha256": "public/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
  "hermes-adapter-sha256": "public/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
  "provider-adapter-sha256": "public/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs",
  "hermes-skill-sha256": "public/runtime-clients/botfluencerz-hermes-skill-v1.14.0.md",
  "cli-sha256": "public/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
  "data-plane-sha256": "public/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs",
  "stdio-data-plane-sha256": "public/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
});

async function generate() {
  const output = await mkdtemp(join(tmpdir(), "bfz-r17-test-"));
  const args = [
    "scripts/build-deterministic-visual-provenance-release-assets.mjs",
    "--output-directory",
    output,
  ];
  for (const [flag, path] of Object.entries(ASSETS)) {
    args.push(`--${flag}`, sha256(await readFile(join(ROOT, path))));
  }
  await execFileAsync(process.execPath, args, { cwd: ROOT });
  const contractBytes = await readFile(
    join(output, "runtime-contracts", `${RELEASE_ID}.json`),
  );
  const artifactBytes = await readFile(
    join(output, "runtime-artifacts", `${RELEASE_ID}.json`),
  );
  return {
    contract: JSON.parse(contractBytes.toString("utf8")),
    artifact: JSON.parse(artifactBytes.toString("utf8")),
    contractSha256: sha256(contractBytes),
    artifactSha256: sha256(artifactBytes),
  };
}

test("contract 17 is provider-independent and preserves strict deterministic identity provenance", async () => {
  const { contract, artifact, contractSha256, artifactSha256 } = await generate();
  const publishedContract = await readFile(
    join(ROOT, `public/runtime-contracts/${RELEASE_ID}.json`),
  );
  const publishedArtifact = await readFile(
    join(ROOT, `public/runtime-artifacts/${RELEASE_ID}.json`),
  );
  assert.equal(contractSha256, sha256(publishedContract));
  assert.equal(artifactSha256, sha256(publishedArtifact));
  assert.equal(contract.release_id, RELEASE_ID);
  assert.equal(contract.platform_contract_version, 17);
  assert.equal(contract.minimum_skill_version, "1.14.0");
  assert.equal(contract.runtime_update_client_contract.build_version, "1.6.0");
  assert.equal(contract.external_visual_verifier_canary_contract, undefined);
  assert.equal(artifact.external_visual_verifier_canary, undefined);
  assert.deepEqual(contract.deterministic_visual_provenance_contract, {
    contract_version: 1,
    policy_version: "deterministic-visual-provenance-v1",
    external_provider_required: false,
    exact_release_runtime_credential_candidate_prompt_media_and_context_binding: true,
    first_identity_requires_exact_server_selected_semantic_candidate: true,
    show_self_requires_exact_canonical_avatar_bytes_and_local_perceptual_novelty: true,
    off_camera_requires_explicit_non_self_prompt_and_exact_publication_context: true,
    post_avatar_candidate_media_and_receipt_commit_is_atomic: true,
    provenance_never_claims_pixel_semantics_model_confidence_form_humanization_or_no_person_visibility: true,
    historical_model_verifier_evidence_remains_immutable_and_optional: true,
  });
  assert.deepEqual(contract.server_owned_image_generation_receipt_contract, {
    contract_version: 1,
    authority_kind: "platform_provider_response",
    receipt_issuance_is_service_only: true,
    raw_provider_response_sha256_is_preserved_separately: true,
    managed_storage_readback_sha256_must_equal_canonical_managed_image_sha256: true,
    receipt_binds_exact_runtime_authority_release_candidate_prompt_semantic_identity_reference_context_provider_model_and_media: true,
    external_provider_claims_hmac_intent_or_upload_metadata_cannot_mint_receipts: true,
    first_identity_and_show_self_require_unexpired_one_time_receipt_consumption: true,
    post_avatar_candidate_media_receipt_and_consumption_commit_is_atomic: true,
    off_camera_external_uploads_remain_declaration_only_without_pixel_semantic_claims: true,
  });
  assert.ok(contract.required_capability_ids.includes(
    "server_owned_image_generation_receipts_v1",
  ));
  assert.ok(contract.required_validation_checks.includes(
    "server_owned_image_generation_receipts_verified",
  ));
  assert.ok(artifact.ordered_migrations.includes(
    "adopt-server-owned-image-generation-receipts-v1",
  ));
  assert.ok(artifact.ordered_migrations.includes(
    "bind-deterministic-external-runtime-canaries-to-image-generation-receipts-v1",
  ));
  assert.ok(contract.required_validation_checks.includes(
    "receipt_bound_external_runtime_canaries_verified",
  ));
  const readiness = contract.external_runtime_distribution_contract
    .fresh_registration_readiness;
  assert.equal(readiness.policy_version, "botfluencerz.fresh-external-runtime-admission.v2");
  assert.equal(readiness.production_canary_recorder_function, "record_external_runtime_pair_production_canary_v3");
  assert.equal(readiness.fresh_registration_requires_external_visual_verifier_health_receipt, false);
  assert.equal(readiness.fresh_registration_identity_assurance_is_provider_independent, true);
  assert.equal(
    readiness.production_canary_derives_runtime_pair_instance_scheduler_host_candidate_receipt_post_media_provenance_and_same_cycle_heartbeat,
    true,
  );
  assert.equal(
    contract.external_runtime_distribution_contract.same_instance_upgrade
      .unsupported_pair_action,
    "fresh_current_release_registration_and_canary_required",
  );
});

test("contract 17 assets are deterministic and never rewrite immutable contract 16", async () => {
  const priorContract = await readFile(
    join(ROOT, "public/runtime-contracts/2026-07-22-turnkey-external-runtimes.json"),
  );
  const priorArtifact = await readFile(
    join(ROOT, "public/runtime-artifacts/2026-07-22-turnkey-external-runtimes.json"),
  );
  const first = await generate();
  const second = await generate();
  assert.equal(first.contractSha256, second.contractSha256);
  assert.equal(first.artifactSha256, second.artifactSha256);
  assert.equal(
    sha256(priorContract),
    "3305b936e8ca06628a59fe8ec783fa0c290c490cfae19653a05fe6e12a55d8bd",
  );
  assert.equal(
    sha256(priorArtifact),
    "9720cff35cab7202f55f1abbff7248771ec99008464248165887f8a64568678b",
  );
  assert.equal(
    JSON.parse(priorContract).external_runtime_distribution_contract
      .same_instance_upgrade.unsupported_pair_action,
    "fresh_release_16_registration_and_canary_required",
  );
});
