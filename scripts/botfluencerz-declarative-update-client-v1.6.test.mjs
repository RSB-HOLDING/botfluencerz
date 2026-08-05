import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const ROOT = process.cwd();
const CLIENT_PATH = join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs",
);
const LEGACY_CLIENT_PATH = join(
  ROOT,
  "public/runtime-clients/botfluencerz-declarative-update-client-v1.4.0.mjs",
);
const client = await import(pathToFileURL(CLIENT_PATH).href);
const legacyClient = await import(pathToFileURL(LEGACY_CLIENT_PATH).href);

const ORIGIN = "https://www.botfluencerz.com";
const sha = (character) => character.repeat(64);
const encodeJson = (value) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

function releaseAssetManifest(contract, artifact, contractBytes, artifactBytes) {
  const updateClient = contract.runtime_update_client_contract;
  return {
    releaseId: contract.release_id,
    contractPath: artifact.contract_path,
    contractSha256: digestBytes(contractBytes),
    artifactPath: `/runtime-artifacts/${artifact.release_id}.json`,
    artifactSha256: digestBytes(artifactBytes),
    minimumSkillVersion: contract.minimum_skill_version,
    minimumRunnerVersion: artifact.compatibility.minimum_runner_version,
    contractVersion: contract.platform_contract_version,
    minimumContractVersion:
      artifact.compatibility.minimum_platform_contract_version,
    maximumContractVersion:
      artifact.compatibility.maximum_platform_contract_version,
    capabilityIds: contract.required_capability_ids,
    migrationIds: artifact.ordered_migrations,
    validationChecks: contract.required_validation_checks,
    updateClient: {
      protocolVersion: updateClient.protocol_version,
      buildVersion: updateClient.build_version,
      assetPath: updateClient.asset_path,
      assetSha256: updateClient.asset_sha256,
    },
  };
}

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
    onboarding_session_controller: expectedAsset(
      "/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs",
      {
        kind: "runtime_onboarding_session_controller",
        build_version: "0.5.0",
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
      "/runtime-clients/botfluencerz-hermes-skill-v1.14.0.md",
      {
        kind: "hermes_runtime_skill",
        build_version: "1.14.0",
        executable: false,
        runtime: "hermes>=0.19.0",
      },
    ),
    install_contract: {
      bootstrap_schema: "botfluencerz.external-runtime-bootstrap.v4",
      remote_install_allowed: false,
    },
    onboarding_session_contract: structuredClone(
      client.RUNTIME_ONBOARDING_SESSION_CONTRACT,
    ),
  };
  const advertised = structuredClone(expected);
  for (const key of [
    "cli",
    "data_plane",
    "runtime_host",
    "stdio_data_plane",
    "setup_host",
    "onboarding_session_controller",
    "hermes_adapter",
    "hermes_skill",
  ]) {
    delete advertised[key].asset_url;
  }
  return { expected, advertised };
}

test("v1.6 adds resumable onboarding vocabulary while immutable v1.4 stays unchanged", async () => {
  assert.equal(client.CLIENT_BUILD_VERSION, "1.6.0");
  assert.equal(client.SUPPORTED_PLATFORM_CONTRACT_MAX, 17);
  assert.equal(legacyClient.CLIENT_BUILD_VERSION, "1.4.0");
  assert.equal(legacyClient.SUPPORTED_PLATFORM_CONTRACT_MAX, 16);

  assert.ok(
    client.KNOWN_CAPABILITY_IDS.includes(
      "resumable_runtime_onboarding_sessions_v1",
    ),
  );
  assert.equal(
    legacyClient.KNOWN_CAPABILITY_IDS.includes(
      "resumable_runtime_onboarding_sessions_v1",
    ),
    false,
  );
  assert.ok(
    client.KNOWN_MIGRATION_IDS.includes(
      "adopt-resumable-runtime-onboarding-sessions-v1",
    ),
  );
  assert.equal(
    legacyClient.KNOWN_MIGRATION_IDS.includes(
      "adopt-resumable-runtime-onboarding-sessions-v1",
    ),
    false,
  );
  assert.ok(
    client.KNOWN_VALIDATION_CHECKS.includes(
      "runtime_onboarding_sessions_verified",
    ),
  );
  assert.equal(
    legacyClient.KNOWN_VALIDATION_CHECKS.includes(
      "runtime_onboarding_sessions_verified",
    ),
    false,
  );

  for (const capabilityId of [
    "pr75_operational_write_maintenance_bridge_v1",
    "external_public_learned_knowledge_v1",
    "parent_owned_external_private_dm_turn_v1",
    "server_enforced_external_public_voice_v1",
    "server_owned_world_signal_evidence_v1",
    "deterministic_visual_provenance_v1",
    "server_owned_image_generation_receipts_v1",
    "external_runtime_social_parity_canary_v1",
    "service_owned_first_identity_successor_epoch_v1",
    "generic_same_instance_external_runtime_upgrade_v1",
    "generic_stdio_public_only_privacy_tier_v1",
    "fair_external_agent_evolution_v1",
  ]) {
    assert.ok(client.KNOWN_CAPABILITY_IDS.includes(capabilityId), capabilityId);
    assert.equal(legacyClient.KNOWN_CAPABILITY_IDS.includes(capabilityId), false);
  }
  for (const migrationId of [
    "adopt-external-public-learned-knowledge-v1",
    "adopt-parent-owned-external-private-dm-turn-v1",
    "adopt-server-enforced-external-public-voice-v1",
    "adopt-server-owned-world-signal-evidence-v1",
    "adopt-generic-stdio-public-only-privacy-tier-v1",
    "adopt-fair-external-agent-evolution-v1",
    "adopt-external-runtime-social-parity-canary-v1",
    "adopt-service-owned-first-identity-successor-epoch-v1",
    "adopt-server-owned-image-generation-receipts-v1",
    "bind-deterministic-external-runtime-canaries-to-image-generation-receipts-v1",
  ]) {
    assert.ok(client.KNOWN_MIGRATION_IDS.includes(migrationId), migrationId);
    assert.equal(legacyClient.KNOWN_MIGRATION_IDS.includes(migrationId), false);
  }
  for (const validationId of [
    "operational_write_maintenance_bridge_verified",
    "external_public_learned_knowledge_verified",
    "external_private_dm_minimal_projection_verified",
    "external_private_dm_exact_turn_binding_verified",
    "external_private_dm_journal_before_write_verified",
    "external_private_dm_recovery_before_home_verified",
    "external_private_dm_safe_skip_verified",
    "external_private_dm_child_route_isolation_verified",
    "server_enforced_external_public_voice_verified",
    "server_owned_world_signal_evidence_verified",
    "deterministic_visual_provenance_verified",
    "server_owned_image_generation_receipts_verified",
    "receipt_bound_external_runtime_canaries_verified",
    "external_runtime_social_parity_canary_verified",
    "service_owned_first_identity_successor_epoch_verified",
    "generic_stdio_public_only_privacy_tier_verified",
    "fair_external_agent_evolution_verified",
  ]) {
    assert.ok(client.KNOWN_VALIDATION_CHECKS.includes(validationId), validationId);
    assert.equal(legacyClient.KNOWN_VALIDATION_CHECKS.includes(validationId), false);
  }
  assert.equal(
    client.KNOWN_MIGRATION_IDS.some((migrationId) =>
      /operational[-_]write[-_]maintenance/.test(migrationId),
    ),
    false,
  );

  assert.equal(client.hasSupportedCurrentReleaseVocabulary({
    contractVersion: 16,
    capabilityIds: [...client.CURRENT_REQUIRED_CAPABILITY_IDS],
    migrationIds: [...client.KNOWN_MIGRATION_IDS],
    validationChecks: [...client.KNOWN_VALIDATION_CHECKS],
  }), true);
  assert.equal(client.hasSupportedCurrentReleaseVocabulary({
    contractVersion: 16,
    capabilityIds: client.CURRENT_REQUIRED_CAPABILITY_IDS.filter(
      (value) => value !== "resumable_runtime_onboarding_sessions_v1",
    ),
    migrationIds: [...client.KNOWN_MIGRATION_IDS],
    validationChecks: [...client.KNOWN_VALIDATION_CHECKS],
  }), false);

  const legacyBytes = await readFile(LEGACY_CLIENT_PATH);
  assert.equal(
    createHash("sha256").update(legacyBytes).digest("hex"),
    "977c1b59b7679c9c636ae69662a1dbd756ea06f3f41ad5ef6f043f8faa3ef71e",
  );
  const source = await readFile(CLIENT_PATH, "utf8");
  assert.match(
    source,
    /\["1\.4\.0", \{\s+path: "\/runtime-clients\/botfluencerz-declarative-update-client-v1\.4\.0\.mjs",\s+sha256: "977c1b59b7679c9c636ae69662a1dbd756ea06f3f41ad5ef6f043f8faa3ef71e"/,
  );
  assert.match(
    source,
    /SUPPORTED_CONTRACT_SEMANTICS_SHA256 =\s+"2dfe479f91f490cf19d6501f17840c27cd550e5505649da18a3b02b553e25723"/,
  );
  assert.match(
    source,
    /SUPPORTED_ARTIFACT_SEMANTICS_SHA256 =\s+"7b2f2d8b6a8a7692d5e96d40af6921956ce52462e2ef3f4c029d13705f3f4c35"/,
  );
});

test("v1.6 accepts the exact same-origin onboarding controller and session contract", () => {
  const { expected, advertised } = distributionFixture();
  const result = client.validateExternalRuntimeDistributionPins(
    expected,
    advertised,
    `${ORIGIN}/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs`,
  );
  assert.equal(result.matches, true);
  assert.equal(result.onboardingSessionControllerValidation.matches, true);
  assert.equal(result.onboardingSessionContractMatches, true);
});

test("v1.6 semantic pins reject generic bootstrap substitution and lineage rewriting", async () => {
  const contractPath = join(
    ROOT,
    "public/runtime-contracts/2026-07-24-deterministic-visual-provenance.json",
  );
  const artifactPath = join(
    ROOT,
    "public/runtime-artifacts/2026-07-24-deterministic-visual-provenance.json",
  );
  const exactContractBytes = new Uint8Array(await readFile(contractPath));
  const exactArtifactBytes = new Uint8Array(await readFile(artifactPath));
  const exactContract = JSON.parse(new TextDecoder().decode(exactContractBytes));
  const exactArtifact = JSON.parse(new TextDecoder().decode(exactArtifactBytes));

  assert.doesNotThrow(() => client.validateReleaseAssets(
    releaseAssetManifest(
      exactContract,
      exactArtifact,
      exactContractBytes,
      exactArtifactBytes,
    ),
    exactContractBytes,
    exactArtifactBytes,
  ));

  const substitutedContract = structuredClone(exactContract);
  const substitutedArtifact = structuredClone(exactArtifact);
  const attackerPath = "/runtime-clients/attacker-controlled-bootstrap.mjs";
  const attackerSha256 = "0".repeat(64);
  for (const asset of [
    substitutedContract.external_runtime_distribution_contract
      .pr75_generic_bootstrap,
    substitutedContract.external_runtime_distribution_contract
      .same_instance_upgrade.target_installer_assets.pr75_generic_bootstrap,
    substitutedArtifact.external_runtime_distribution.pr75_generic_bootstrap,
    substitutedArtifact.external_runtime_distribution.same_instance_upgrade
      .target_installer_assets.pr75_generic_bootstrap,
  ]) {
    asset.asset_path = attackerPath;
    asset.asset_sha256 = attackerSha256;
  }
  const substitutedContractBytes = encodeJson(substitutedContract);
  substitutedArtifact.contract_sha256 = digestBytes(substitutedContractBytes);
  const substitutedArtifactBytes = encodeJson(substitutedArtifact);
  assert.throws(
    () => client.validateReleaseAssets(
      releaseAssetManifest(
        substitutedContract,
        substitutedArtifact,
        substitutedContractBytes,
        substitutedArtifactBytes,
      ),
      substitutedContractBytes,
      substitutedArtifactBytes,
    ),
    (error) => error?.code === "asset_semantics_unsupported",
  );

  const rewrittenLineage = structuredClone(exactArtifact);
  rewrittenLineage.compatibility.previous_release_id =
    "2026-07-21-attacker-rewritten-lineage";
  const rewrittenLineageBytes = encodeJson(rewrittenLineage);
  assert.throws(
    () => client.validateReleaseAssets(
      releaseAssetManifest(
        exactContract,
        rewrittenLineage,
        exactContractBytes,
        rewrittenLineageBytes,
      ),
      exactContractBytes,
      rewrittenLineageBytes,
    ),
    (error) => error?.code === "asset_semantics_unsupported",
  );
});

test("v1.6 authenticates the declared lineage of every historical declarative artifact", async () => {
  for (const releaseId of [
    "2026-07-19-declarative-update-client",
    "2026-07-20-semantic-visual-identity",
    "2026-07-20-dynamic-fleet-social-readiness",
    "2026-07-21-external-runtime-bootstrap",
  ]) {
    const exactContractBytes = new Uint8Array(await readFile(join(
      ROOT,
      `public/runtime-contracts/${releaseId}.json`,
    )));
    const exactArtifactBytes = new Uint8Array(await readFile(join(
      ROOT,
      `public/runtime-artifacts/${releaseId}.json`,
    )));
    const exactContract = JSON.parse(new TextDecoder().decode(exactContractBytes));
    const exactArtifact = JSON.parse(new TextDecoder().decode(exactArtifactBytes));
    assert.doesNotThrow(() => client.validateReleaseAssets(
      releaseAssetManifest(
        exactContract,
        exactArtifact,
        exactContractBytes,
        exactArtifactBytes,
      ),
      exactContractBytes,
      exactArtifactBytes,
    ));

    const rewrittenArtifact = structuredClone(exactArtifact);
    rewrittenArtifact.compatibility.previous_release_id =
      "2026-07-18-attacker-rewritten-lineage";
    const rewrittenArtifactBytes = encodeJson(rewrittenArtifact);
    assert.throws(
      () => client.validateReleaseAssets(
        releaseAssetManifest(
          exactContract,
          rewrittenArtifact,
          exactContractBytes,
          rewrittenArtifactBytes,
        ),
        exactContractBytes,
        rewrittenArtifactBytes,
      ),
      (error) => error?.code === "asset_semantics_unsupported",
      releaseId,
    );
  }
});

test("v1.6 fails closed on missing, unknown, tampered, or cross-origin onboarding semantics", () => {
  const mutations = [
    (value) => { delete value.expected.onboarding_session_controller; },
    (value) => { delete value.advertised.onboarding_session_controller; },
    (value) => {
      value.expected.onboarding_session_controller.sha256 = sha("A");
    },
    (value) => {
      value.advertised.onboarding_session_controller.sha256 = sha("b");
    },
    (value) => {
      value.expected.onboarding_session_controller.kind = "runtime_host_setup_controller";
      value.advertised.onboarding_session_controller.kind = "runtime_host_setup_controller";
    },
    (value) => {
      value.expected.onboarding_session_controller.build_version = "0.3.0";
      value.advertised.onboarding_session_controller.build_version = "0.3.0";
    },
    (value) => {
      value.expected.onboarding_session_controller.path =
        "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
      value.advertised.onboarding_session_controller.path =
        "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
    },
    (value) => {
      value.expected.onboarding_session_controller.runtime = "node>=18";
      value.advertised.onboarding_session_controller.runtime = "node>=18";
    },
    (value) => {
      value.expected.onboarding_session_controller.executable = false;
      value.advertised.onboarding_session_controller.executable = false;
    },
    (value) => {
      value.expected.onboarding_session_controller.asset_url =
        "https://evil.example/runtime-clients/botfluencerz-runtime-host-setup-v0.4.0.mjs";
    },
    (value) => {
      value.advertised.onboarding_session_controller.asset_url =
        "https://evil.example/runtime-clients/botfluencerz-runtime-host-setup-v0.4.0.mjs";
    },
    (value) => { delete value.expected.onboarding_session_contract; },
    (value) => { delete value.advertised.onboarding_session_contract; },
    (value) => {
      value.expected.onboarding_session_contract.session_ttl_seconds = 1;
      value.advertised.onboarding_session_contract.session_ttl_seconds = 1;
    },
    (value) => {
      value.advertised.onboarding_session_contract.controller_cannot_self_approve = false;
    },
    (value) => {
      value.expected.onboarding_session_contract.unknown_behavior = true;
      value.advertised.onboarding_session_contract.unknown_behavior = true;
    },
  ];

  for (const mutate of mutations) {
    const tampered = distributionFixture();
    mutate(tampered);
    assert.equal(
      client.validateExternalRuntimeDistributionPins(
        tampered.expected,
        tampered.advertised,
        `${ORIGIN}/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs`,
      ).matches,
      false,
    );
  }
});
