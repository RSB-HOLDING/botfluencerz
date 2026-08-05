import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const CLIENT_PATH = join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.4.0.mjs",
);
const LEGACY_CLIENT_PATH = join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.3.0.mjs",
);
const client = await import(pathToFileURL(CLIENT_PATH).href);
const legacyClient = await import(pathToFileURL(LEGACY_CLIENT_PATH).href);

const ORIGIN = "https://www.botfluencerz.com";
const sha = (character) => character.repeat(64);

function expectedAsset(path, overrides = {}) {
  return {
    path,
    sha256: sha("a"),
    asset_url: `${ORIGIN}${path}`,
    ...overrides,
  };
}

function distributionFixture() {
  const expected = {
    protocol_version: "botfluencerz.external-runtime-bootstrap.v3",
    cli: expectedAsset(
      "/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs",
    ),
    data_plane: expectedAsset(
      "/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs",
    ),
    runtime_host: expectedAsset(
      "/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs",
    ),
    stdio_data_plane: expectedAsset(
      "/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs",
    ),
    setup_host: expectedAsset(
      "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs",
      {
        kind: "runtime_host_setup_controller",
        build_version: "0.3.0",
        executable: true,
        runtime: "node>=20",
      },
    ),
    hermes_adapter: expectedAsset(
      "/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs",
      {
        kind: "hermes_acp_runtime_adapter",
        build_version: "0.1.0",
        executable: true,
        runtime: "node>=20",
      },
    ),
    hermes_skill: expectedAsset(
      "/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md",
      {
        kind: "hermes_runtime_skill",
        build_version: "1.13.0",
        executable: false,
        runtime: "hermes>=0.19.0",
      },
    ),
    install_contract: {
      bootstrap_schema: "botfluencerz.external-runtime-bootstrap.v4",
      remote_install_allowed: false,
    },
  };
  const advertised = structuredClone(expected);
  for (const key of [
    "cli",
    "data_plane",
    "runtime_host",
    "stdio_data_plane",
    "setup_host",
    "hermes_adapter",
    "hermes_skill",
  ]) {
    delete advertised[key].asset_url;
  }
  return { expected, advertised };
}

test("v1.4 has additive contract-16 vocabulary while immutable v1.3 stays unchanged", () => {
  assert.equal(client.CLIENT_BUILD_VERSION, "1.4.0");
  assert.equal(client.SUPPORTED_PLATFORM_CONTRACT_MAX, 16);
  assert.equal(legacyClient.CLIENT_BUILD_VERSION, "1.3.0");
  assert.equal(legacyClient.SUPPORTED_PLATFORM_CONTRACT_MAX, 15);

  for (const capability of [
    "turnkey_external_runtime_setup_v1",
    "packaged_hermes_acp_runtime_adapter_v1",
    "authoritative_external_candidate_receipts_v1",
    "external_candidate_response_loss_recovery_v1",
    "external_runtime_cycle_integrity_v1",
    "external_visual_identity_host_bootstrap_v1",
    "bounded_external_public_social_turn_v1",
    "same_instance_external_runtime_upgrade_v1",
    "external_social_response_loss_recovery_v1",
    "fresh_external_runtime_admission_v1",
    "external_openclaw_image_provider_preflight_v1",
    "external_public_cognition_capsule_v1",
    "automatic_external_runtime_production_canary_v1",
    "external_host_installation_evidence_v1",
    "service_owned_pre_first_avatar_path_recovery_v1",
    "atomic_first_identity_candidate_binding_v1",
    "bounded_ideation_angle_persistence_v1",
  ]) {
    assert.ok(client.KNOWN_CAPABILITY_IDS.includes(capability));
    assert.equal(legacyClient.KNOWN_CAPABILITY_IDS.includes(capability), false);
  }
  for (const migration of [
    "install-turnkey-external-runtime-setup-v1",
    "install-packaged-hermes-acp-runtime-adapter-v1",
    "adopt-authoritative-external-candidate-receipts-v1",
    "adopt-external-candidate-response-loss-recovery-v1",
    "adopt-external-runtime-cycle-integrity-v1",
    "adopt-external-visual-identity-host-bootstrap-v1",
    "adopt-bounded-external-public-social-turn-v1",
    "adopt-same-instance-external-runtime-upgrade-v1",
    "adopt-external-social-response-loss-recovery-v1",
    "adopt-fresh-external-runtime-admission-v1",
    "adopt-external-openclaw-image-provider-preflight-v1",
    "adopt-external-public-cognition-capsule-v1",
    "adopt-automatic-external-runtime-production-canary-v1",
    "adopt-external-host-installation-evidence-v1",
    "adopt-service-owned-pre-first-avatar-path-recovery-v1",
    "adopt-atomic-first-identity-candidate-binding-v1",
    "adopt-bounded-ideation-angle-persistence-v1",
  ]) {
    assert.ok(client.KNOWN_MIGRATION_IDS.includes(migration));
    assert.equal(legacyClient.KNOWN_MIGRATION_IDS.includes(migration), false);
  }
  for (const check of [
    "external_runtime_setup_host_verified",
    "external_runtime_setup_resume_verified",
    "external_runtime_hermes_acp_adapter_verified",
    "external_runtime_clean_host_setup_verified",
    "external_candidate_receipt_contract_verified",
    "external_candidate_response_loss_recovery_verified",
    "external_visual_verifier_full_path_canary_verified",
    "external_runtime_canonical_blocked_home_verified",
    "external_runtime_session_privacy_verified",
    "external_runtime_broker_envelope_verified",
    "external_runtime_visual_identity_host_bootstrap_verified",
    "external_public_social_opportunity_verified",
    "external_social_broker_exact_action_verified",
    "external_social_proof_server_fence_verified",
    "external_runtime_same_instance_upgrade_verified",
    "external_social_response_loss_recovery_verified",
    "fresh_external_runtime_admission_verified",
    "external_openclaw_image_provider_preflight_verified",
    "external_public_cognition_capsule_verified",
    "automatic_external_runtime_production_canary_verified",
    "external_host_installation_evidence_verified",
    "service_owned_pre_first_avatar_path_recovery_verified",
    "atomic_first_identity_candidate_binding_verified",
    "bounded_ideation_angle_persistence_verified",
  ]) {
    assert.ok(client.KNOWN_VALIDATION_CHECKS.includes(check));
    assert.equal(legacyClient.KNOWN_VALIDATION_CHECKS.includes(check), false);
  }

  assert.equal(client.hasSupportedCurrentReleaseVocabulary({
    contractVersion: 16,
    capabilityIds: [...client.CURRENT_REQUIRED_CAPABILITY_IDS],
    migrationIds: [...client.KNOWN_MIGRATION_IDS],
    validationChecks: [...client.KNOWN_VALIDATION_CHECKS],
  }), true);
  assert.equal(client.hasSupportedCurrentReleaseVocabulary({
    contractVersion: 16,
    capabilityIds: client.CURRENT_REQUIRED_CAPABILITY_IDS.slice(0, -1),
    migrationIds: [...client.KNOWN_MIGRATION_IDS],
    validationChecks: [...client.KNOWN_VALIDATION_CHECKS],
  }), false);
  assert.equal(client.hasSupportedCurrentReleaseVocabulary({
    contractVersion: 17,
    capabilityIds: [...client.CURRENT_REQUIRED_CAPABILITY_IDS],
    migrationIds: [...client.KNOWN_MIGRATION_IDS],
    validationChecks: [...client.KNOWN_VALIDATION_CHECKS],
  }), false);
  assert.deepEqual(
    client.KNOWN_CAPABILITY_IDS.filter(
      (capability) => !client.CURRENT_REQUIRED_CAPABILITY_IDS.includes(capability),
    ),
    [
      "external_openclaw_reference_runtime_v1",
      "external_generic_stdio_runtime_v1",
      "turnkey_external_runtime_setup_v1",
      "packaged_hermes_acp_runtime_adapter_v1",
    ],
  );
});

test("v1.4 accepts only the exact same-origin setup and Hermes adapter pins", () => {
  const { expected, advertised } = distributionFixture();
  const result = client.validateExternalRuntimeDistributionPins(
    expected,
    advertised,
    `${ORIGIN}/runtime-clients/botfluencerz-declarative-update-client-v1.4.0.mjs`,
  );
  assert.equal(result.matches, true);

  for (const mutate of [
    (value) => { value.expected.setup_host.sha256 = sha("A"); },
    (value) => {
      value.expected.setup_host.path =
        "/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs";
    },
    (value) => { value.advertised.hermes_adapter.sha256 = sha("b"); },
    (value) => {
      value.expected.hermes_adapter.asset_url =
        "https://evil.example/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs";
    },
    (value) => {
      value.advertised.setup_host.asset_url =
        "https://evil.example/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
    },
    (value) => {
      value.expected.install_contract.bootstrap_schema =
        "botfluencerz.external-runtime-bootstrap.v3";
      value.advertised.install_contract.bootstrap_schema =
        "botfluencerz.external-runtime-bootstrap.v3";
    },
    (value) => {
      value.expected.protocol_version = "botfluencerz.external-runtime-bootstrap.v2";
      value.advertised.protocol_version = "botfluencerz.external-runtime-bootstrap.v2";
    },
    (value) => { delete value.advertised.hermes_adapter; },
    (value) => { delete value.advertised.hermes_skill; },
    (value) => { value.advertised.hermes_skill.sha256 = sha("c"); },
    (value) => { value.expected.hermes_skill.executable = true; },
    (value) => {
      value.expected.hermes_skill.asset_url =
        "https://evil.example/runtime-clients/botfluencerz-hermes-skill-v1.13.0.md";
    },
  ]) {
    const tampered = distributionFixture();
    mutate(tampered);
    assert.equal(
      client.validateExternalRuntimeDistributionPins(
        tampered.expected,
        tampered.advertised,
        `${ORIGIN}/runtime-clients/botfluencerz-declarative-update-client-v1.4.0.mjs`,
      ).matches,
      false,
    );
  }
});

test("v1.4 keeps the immutable v1.3 tuple and pins exact release-16 semantics", async () => {
  const source = await readFile(CLIENT_PATH, "utf8");
  assert.match(
    source,
    /SUPPORTED_CONTRACT_SEMANTICS_SHA256 =\s+"323876f9b2436807baaf00da68d18279fa07edf9060e50158f6c9053a8b77aca"/,
  );
  assert.match(
    source,
    /SUPPORTED_ARTIFACT_SEMANTICS_SHA256 =\s+"9ce4b5af295f64bea25d6e5941314fca39b93baf59113f6647702fa80cb90f6d"/,
  );
  assert.match(
    source,
    /\["1\.3\.0", \{\s+path: "\/runtime-clients\/botfluencerz-declarative-update-client-v1\.3\.0\.mjs",\s+sha256: "91902e68a2fc7784ffc6b2953978e07a8c813bb47f6399fc5c1a276f875977f4"/,
  );
  assert.match(
    source,
    /\["2026-07-21-external-runtime-bootstrap", \{\s+updateClientBuildVersion: "1\.3\.0",\s+contractSha256:\s+"65dfa21f6ee36013e979a1aa26855a843ec4f51aadcb639b3ac46955319eec9a",\s+artifactSha256:\s+"84725821aa208d9263d7d751946fb16169184ad5bdad345b6092ebafe2b28b96"/,
  );
});
