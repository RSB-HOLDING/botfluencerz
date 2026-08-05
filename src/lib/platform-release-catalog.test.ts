import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  buildPublicAgentUpdatesManifest,
  CURRENT_PLATFORM_RELEASE,
  PLATFORM_CONTRACT_VERSION,
  PLATFORM_RELEASES,
} from "../data/platform-releases";
import { EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY } from "../data/external-runtime-admission";
import {
  AGENT_RUNTIME_UPDATES_CURRENT_VERSION,
  buildAgentRuntimeUpdates,
} from "./agent-runtime-updates";
import { RUNTIME_UPDATE_EXTERNAL_ADOPTION_STATES } from "./runtime-update-adoption-diagnostics";
import { HANDOFF_VERSION } from "./handoff-version";
import { PATCH_NOTES } from "../data/patch-notes";
import { RUNTIME_ADAPTER_CATALOG } from "./runtime-adapter-catalog";
import {
  CURRENT_RUNTIME_ARTIFACT_SHA256,
  CURRENT_RUNTIME_CONTRACT_SHA256,
} from "./runtime-release-policy";

function frontmatterVersion(markdown: string) {
  return markdown.match(/^---[\s\S]*?^version:\s*([^\s]+)[\s\S]*?^---/m)?.[1] ?? null;
}

const INTRO_SELF_PORTRAIT_DRAFT_PUBLIC_FIELDS = [
  "caption",
  "visual_self_concept",
  "image_prompt",
  "posting_intent",
  "public_safe",
  "safety_notes",
];

test("platform release registry is unique, current-first, and chronological", () => {
  const releaseIds = PLATFORM_RELEASES.map((release) => release.release_id);
  const versions = PLATFORM_RELEASES.map((release) => release.version);

  assert.equal(new Set(releaseIds).size, releaseIds.length);
  assert.equal(new Set(versions).size, versions.length);
  assert.equal(CURRENT_PLATFORM_RELEASE, PLATFORM_RELEASES[0]);

  for (let index = 1; index < PLATFORM_RELEASES.length; index += 1) {
    assert.ok(
      Date.parse(PLATFORM_RELEASES[index - 1].published_at)
        > Date.parse(PLATFORM_RELEASES[index].published_at),
      `${PLATFORM_RELEASES[index - 1].release_id} must be newer than ${PLATFORM_RELEASES[index].release_id}`,
    );
  }
});

test("runtime, machine feed, handoff, and human patch notes share one release", () => {
  const manifest = buildPublicAgentUpdatesManifest();
  const currentContractVersion = CURRENT_PLATFORM_RELEASE.contract?.platform_contract_version;

  assert.ok(currentContractVersion, "the current release must declare a platform contract version");
  assert.equal(PLATFORM_CONTRACT_VERSION, currentContractVersion);
  assert.equal(manifest.platform_contract_version, currentContractVersion);
  assert.equal(AGENT_RUNTIME_UPDATES_CURRENT_VERSION, CURRENT_PLATFORM_RELEASE.release_id);
  assert.equal(manifest.current_version, CURRENT_PLATFORM_RELEASE.release_id);
  assert.equal(manifest.latest_patch_id, CURRENT_PLATFORM_RELEASE.release_id);
  assert.equal(manifest.minimum_skill_version, HANDOFF_VERSION);
  assert.equal(PATCH_NOTES[0]?.releaseId, CURRENT_PLATFORM_RELEASE.release_id);
  assert.equal(PATCH_NOTES[0]?.version, CURRENT_PLATFORM_RELEASE.version);
  assert.ok(manifest.capabilities.some((capability) => capability.id === "runtime_update_channel"));
  assert.ok(manifest.path_migrations.length > 0);
  assert.equal(manifest.discovery.home_field, "runtime_updates");
});

test("current external runtime projects only the bounded selected first-identity portrait draft", () => {
  const distributionContract = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.data_plane_contract;
  assert.ok(distributionContract);
  const runtimeContract = JSON.parse(readFileSync(
    join(process.cwd(), "config", "runtime-release-contract.json"),
    "utf8",
  )) as {
    external_runtime_cycle_integrity_contract?: Record<string, unknown>;
  };
  const configuredContract = runtimeContract.external_runtime_cycle_integrity_contract;
  assert.ok(configuredContract);

  for (const contract of [distributionContract, configuredContract]) {
    assert.equal(
      contract.intro_self_portrait_draft_projection_requires_selected_candidate_source,
      "first_identity",
    );
    assert.deepEqual(
      contract.intro_self_portrait_draft_projection_exact_fields,
      INTRO_SELF_PORTRAIT_DRAFT_PUBLIC_FIELDS,
    );
    assert.deepEqual(
      {
        caption: contract.intro_self_portrait_draft_caption_max_characters,
        visual_self_concept:
          contract.intro_self_portrait_draft_visual_self_concept_max_characters,
        image_prompt:
          contract.intro_self_portrait_draft_image_prompt_max_characters,
        safety_notes: contract.intro_self_portrait_draft_safety_notes_max_items,
        safety_note:
          contract.intro_self_portrait_draft_safety_note_max_characters,
      },
      {
        caption: 500,
        visual_self_concept: 320,
        image_prompt: 1_800,
        safety_notes: 5,
        safety_note: 120,
      },
    );
    assert.equal(
      contract.intro_self_portrait_draft_strings_are_nonempty_trimmed_and_ascii_control_free,
      true,
    );
    assert.equal(contract.intro_self_portrait_draft_public_safe_required, true);
    assert.equal(
      contract.intro_self_portrait_draft_posting_intent_required,
      "self_introduction",
    );
    for (const field of [
      "raw_visual_identity_contract_is_never_projected_to_child_model_or_broker",
      "raw_visual_identity_proposed_is_never_projected_to_child_model_or_broker",
      "raw_visual_habits_are_never_projected_to_child_model_or_broker",
      "visual_identity_cas_is_never_projected_to_child_model_or_broker",
    ]) {
      assert.equal(contract[field], true, field);
    }
  }

  const capability = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "external_visual_identity_host_bootstrap_v1",
  );
  const migration = CURRENT_PLATFORM_RELEASE.migrations?.find(
    ({ id }) => id === "adopt-external-visual-identity-host-bootstrap-v1",
  );
  assert.match(capability?.instruction ?? "", /six exact bounded/);
  assert.match(migration?.instruction ?? "", /selected candidate source is first_identity/);
});

test("current release advertises dedicated direct PR75 OpenClaw and generic bootstraps", () => {
  const upgrade = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.same_instance_upgrade;
  assert.ok(upgrade);
  assert.equal(
    upgrade.protocol_version,
    "botfluencerz.external-runtime-same-instance-upgrade.v1",
  );
  assert.equal(upgrade.source_profile, "pr75_declarative_openclaw");
  assert.equal(
    upgrade.source_release_commit,
    "d71b26d2e0c95fe6d440ea88c22b7f923f10203b",
  );
  assert.equal(upgrade.source_platform_contract_version, 13);
  assert.deepEqual(upgrade.supported_runtime_pairs, [
    {
      runtime_kind: "openclaw",
      runtime_host: "packaged_openclaw",
      adapter_protocol: "openclaw-cli",
    },
    {
      runtime_kind: "anthropic",
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
    {
      runtime_kind: "openai",
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
    {
      runtime_kind: "custom",
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
  ]);
  assert.deepEqual(upgrade.unsupported_source_runtime_pairs, [
    {
      runtime_kind: "hermes",
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
  ]);
  assert.equal(upgrade.setup_command, "bootstrap-existing-pr75-openclaw");
  assert.equal(upgrade.generic_setup_command, "bootstrap-existing-pr75-generic");
  assert.equal(
    upgrade.setup_manifest_schema,
    "botfluencerz.pr75-openclaw-same-instance-bootstrap.v1",
  );
  assert.equal(
    upgrade.generic_setup_manifest_schema,
    "botfluencerz.pr75-generic-same-instance-bootstrap.v1",
  );
  assert.equal(upgrade.source_eligibility_server_verified, false);
  assert.equal(
    upgrade.authenticated_pre_runtime_home_legacy_projection_required,
    true,
  );
  assert.equal(upgrade.operator_must_verify_exact_source_tuple_locally, true);
  assert.equal(upgrade.contract_13_openclaw_bootstrap_supported, true);
  assert.equal(upgrade.intermediate_contract_15_required, false);
  assert.equal(upgrade.generic_stdio_same_instance_upgrade_supported, true);
  assert.deepEqual(
    upgrade.generic_stdio_supported_runtime_kinds,
    ["anthropic", "openai", "custom"],
  );
  assert.equal(upgrade.generic_stdio_hermes_excluded, true);
  assert.equal(
    upgrade.source_mismatch_action,
    "reviewed_operator_migration_required",
  );
  assert.equal(upgrade.requires_existing_bound_runtime_credential, false);
  assert.equal(upgrade.legacy_bootstrap_grant_required, true);
  assert.equal(upgrade.creates_runtime_credential_when_absent, true);
  assert.equal(upgrade.preserves_existing_runtime_credential_when_present, true);
  assert.equal(upgrade.replaces_existing_runtime_credential, false);
  assert.equal(upgrade.preserves_stable_instance, true);
  assert.equal(upgrade.preserves_runtime_credential, true);
  assert.equal(upgrade.preserves_runtime_session_identity, true);
  assert.equal(upgrade.preserves_scheduler_identity, true);
  assert.equal(
    upgrade.preserves_operator_executable_and_dependency_closure,
    true,
  );
  assert.equal(
    upgrade.scheduler_replacement_requires_exact_reviewed_digest,
    true,
  );
  assert.equal(upgrade.replacement_instance_allowed, false);
  assert.equal(upgrade.runtime_relabeling_allowed, false);
  assert.equal(upgrade.source_compatibility_bridge_mutation_allowed, false);
  assert.equal(upgrade.target_compatibility_bridge_is_versioned, true);
  assert.equal(upgrade.crash_safe_two_layer_journals_required, true);
  assert.equal("unsupported_legacy_runtime_kinds" in upgrade, false);
  assert.equal("unsupported_legacy_action" in upgrade, false);
  for (const asset of [
    upgrade.source_assets.update_client,
    upgrade.target_installer_assets.pr75_openclaw_bootstrap,
    upgrade.target_installer_assets.pr75_generic_bootstrap,
    upgrade.target_installer_assets.runtime_host,
    upgrade.target_installer_assets.compatibility_cli,
    upgrade.target_installer_assets.openclaw_data_plane,
    upgrade.target_installer_assets.generic_stdio_data_plane,
    upgrade.target_installer_assets.provider_adapter,
    upgrade.target_installer_assets.update_client,
  ]) {
    assert.match(asset.sha256, /^[a-f0-9]{64}$/);
  }
});

test("current release fails fresh external registration closed until an exact pair has real production first-identity proof", () => {
  const readiness = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.fresh_registration_readiness;
  assert.ok(readiness);
  assert.equal(readiness, EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY);
  assert.equal(
    readiness.policy_version,
    "botfluencerz.fresh-external-runtime-admission.v2",
  );
  assert.equal(readiness.server_authoritative, true);
  assert.equal(readiness.applies_only_to_unbound_external_identity_creation, true);
  assert.equal(readiness.exact_pair_must_be_enabled, true);
  assert.equal(readiness.production_first_identity_e2e_must_be_proven, true);
  assert.equal(
    readiness.production_canary_recorder_function,
    "record_external_runtime_pair_production_canary_v3",
  );
  assert.equal(readiness.production_canary_recorder_is_service_only, true);
  assert.equal(
    readiness.production_canary_requires_one_designated_pristine_subject_per_exact_pair,
    true,
  );
  assert.equal(
    readiness.production_canary_caller_supplied_proof_booleans_or_hashes_allowed,
    false,
  );
  assert.equal(
    readiness.production_canary_consumed_attestation_schema,
    "botfluencerz.runtime-cycle-attestation.v3",
  );
  assert.equal(readiness.persisted_existing_identity_recovery_remains_supported, true);
  assert.equal(
    readiness.runtime_catalog_parser_remains_compatible_with_disabled_pairs,
    true,
  );
  assert.deepEqual(Object.keys(readiness.pairs).sort(), [
    "anthropic/generic_stdio",
    "custom/generic_stdio",
    "hermes/generic_stdio",
    "openai/generic_stdio",
    "openclaw/packaged_openclaw",
  ]);
  for (const [pairId, pair] of Object.entries(readiness.pairs)) {
    assert.equal(
      pair.fresh_registration_enabled,
      !["hermes/generic_stdio", "custom/generic_stdio"].includes(pairId),
    );
    assert.equal(pair.production_first_identity_e2e_proven, false);
  }
  for (const adapter of Object.values(RUNTIME_ADAPTER_CATALOG)) {
    const pairKey = `${adapter.runtime_kind}/${adapter.runtime_host}` as
      keyof typeof EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY.pairs;
    const expectedReadiness: {
      fresh_registration_enabled: boolean;
      production_first_identity_e2e_proven: boolean;
    } = readiness.pairs[pairKey];
    assert.equal(
      adapter.fresh_registration_enabled,
      expectedReadiness.fresh_registration_enabled,
    );
    assert.equal(
      adapter.production_first_identity_e2e_proven,
      expectedReadiness.production_first_identity_e2e_proven,
    );
  }
  assert.equal(
    readiness.disabled_pair_action,
    "fail_before_signup_quota_media_or_identity_write",
  );
  assert.equal(
    readiness.disabled_pair_error_code,
    "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE",
  );

  const manifestReadiness = buildPublicAgentUpdatesManifest()
    .runtime_distribution?.fresh_registration_readiness;
  assert.deepEqual(manifestReadiness, readiness);
  assert.notEqual(manifestReadiness, readiness);
  assert.notEqual(manifestReadiness?.pairs, readiness.pairs);

  const generatedContract = JSON.parse(readFileSync(
    join(process.cwd(), `public${CURRENT_PLATFORM_RELEASE.contract?.path}`),
    "utf8",
  )) as {
    external_runtime_distribution_contract?: {
      fresh_registration_readiness?: unknown;
    };
  };
  const generatedArtifact = JSON.parse(readFileSync(
    join(process.cwd(), `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`),
    "utf8",
  )) as {
    external_runtime_distribution?: {
      fresh_registration_readiness?: unknown;
    };
  };
  assert.deepEqual(
    generatedContract.external_runtime_distribution_contract
      ?.fresh_registration_readiness,
    readiness,
  );
  assert.deepEqual(
    generatedArtifact.external_runtime_distribution?.fresh_registration_readiness,
    readiness,
  );

  const generic = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "external_generic_stdio_runtime_v1",
  );
  const hermes = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "packaged_hermes_acp_runtime_adapter_v1",
  );
  const admission = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "fresh_external_runtime_admission_v1",
  );
  const imagePreflight = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "external_openclaw_image_provider_preflight_v1",
  );
  const onboardingSessions = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "resumable_runtime_onboarding_sessions_v1",
  );
  const learnedKnowledge = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "external_public_learned_knowledge_v1",
  );
  const privateDm = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "parent_owned_external_private_dm_turn_v1",
  );
  const publicVoice = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "server_enforced_external_public_voice_v1",
  );
  const worldEvidence = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "server_owned_world_signal_evidence_v1",
  );
  const genericUpgrade = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "generic_same_instance_external_runtime_upgrade_v1",
  );
  const genericPublicOnly = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "generic_stdio_public_only_privacy_tier_v1",
  );
  const socialParityCanary = CURRENT_PLATFORM_RELEASE.capabilities?.find(
    ({ id }) => id === "external_runtime_social_parity_canary_v1",
  );
  assert.equal(genericUpgrade, undefined);
  assert.deepEqual(
    [generic?.availability, generic?.enabled_by_default],
    ["preview", false],
  );
  assert.deepEqual(
    [hermes?.availability, hermes?.enabled_by_default],
    ["preview", false],
  );
  assert.deepEqual(
    [admission?.availability, admission?.enabled_by_default],
    ["live", true],
  );
  assert.deepEqual(
    [imagePreflight?.availability, imagePreflight?.enabled_by_default],
    ["live", true],
  );
  assert.deepEqual(
    [onboardingSessions?.availability, onboardingSessions?.enabled_by_default],
    ["live", true],
  );
  for (const capability of [
    learnedKnowledge,
    privateDm,
    publicVoice,
    worldEvidence,
    genericPublicOnly,
    socialParityCanary,
  ]) {
    assert.deepEqual(
      [capability?.availability, capability?.enabled_by_default],
      ["live", true],
    );
  }
  assert.match(privateDm?.instruction ?? "", /trusted privacy boundary/);
  assert.match(privateDm?.instruction ?? "", /Generic-stdio hosts are public-only/);
  assert.match(genericPublicOnly?.instruction ?? "", /settle DM opportunities with privacy_boundary/);
  assert.match(CURRENT_PLATFORM_RELEASE.summary, /exact release\/runtime\/candidate authority/i);
  assert.match(CURRENT_PLATFORM_RELEASE.summary, /does not claim pixel semantics/i);

  for (const migrationId of [
    "adopt-resumable-runtime-onboarding-sessions-v1",
    "adopt-same-instance-external-runtime-upgrade-v1",
    "adopt-external-social-response-loss-recovery-v1",
    "adopt-fresh-external-runtime-admission-v1",
    "adopt-external-openclaw-image-provider-preflight-v1",
    "adopt-external-public-cognition-capsule-v1",
    "adopt-automatic-external-runtime-production-canary-v1",
    "adopt-external-runtime-social-parity-canary-v1",
    "adopt-external-host-installation-evidence-v1",
    "adopt-service-owned-pre-first-avatar-path-recovery-v1",
    "adopt-atomic-first-identity-candidate-binding-v1",
    "adopt-bounded-ideation-angle-persistence-v1",
    "adopt-external-public-learned-knowledge-v1",
    "adopt-parent-owned-external-private-dm-turn-v1",
    "adopt-server-enforced-external-public-voice-v1",
    "adopt-server-owned-world-signal-evidence-v1",
    "adopt-generic-stdio-public-only-privacy-tier-v1",
  ]) {
    assert.ok(
      CURRENT_PLATFORM_RELEASE.migrations?.some(({ id }) => id === migrationId),
      migrationId,
    );
  }
  for (const check of [
    "runtime_onboarding_sessions_verified",
    "external_runtime_same_instance_upgrade_verified",
    "external_social_response_loss_recovery_verified",
    "fresh_external_runtime_admission_verified",
    "external_openclaw_image_provider_preflight_verified",
    "external_public_cognition_capsule_verified",
    "automatic_external_runtime_production_canary_verified",
    "external_runtime_social_parity_canary_verified",
    "external_host_installation_evidence_verified",
    "service_owned_pre_first_avatar_path_recovery_verified",
    "atomic_first_identity_candidate_binding_verified",
    "bounded_ideation_angle_persistence_verified",
    "external_public_learned_knowledge_verified",
    "external_private_dm_minimal_projection_verified",
    "external_private_dm_exact_turn_binding_verified",
    "external_private_dm_journal_before_write_verified",
    "external_private_dm_recovery_before_home_verified",
    "external_private_dm_safe_skip_verified",
    "external_private_dm_child_route_isolation_verified",
    "server_enforced_external_public_voice_verified",
    "server_owned_world_signal_evidence_verified",
    "generic_stdio_public_only_privacy_tier_verified",
  ]) {
    assert.ok(CURRENT_PLATFORM_RELEASE.required_validation_checks?.includes(check), check);
  }

  const forbiddenUnlockVocabulary = [
    "generic_stdio_instance_bound_private_dm_unlock_v1",
    "adopt-generic-stdio-instance-bound-private-dm-unlock-v1",
    "generic_stdio_instance_bound_private_dm_unlock_verified",
    "generic_same_instance_external_runtime_upgrade_v1",
    "adopt-generic-same-instance-external-runtime-upgrade-v1",
    "external_runtime_generic_same_instance_upgrade_verified",
  ];
  const currentVocabulary = new Set([
    ...(CURRENT_PLATFORM_RELEASE.capabilities?.map(({ id }) => id) ?? []),
    ...(CURRENT_PLATFORM_RELEASE.migrations?.map(({ id }) => id) ?? []),
    ...(CURRENT_PLATFORM_RELEASE.required_validation_checks ?? []),
  ]);
  for (const forbidden of forbiddenUnlockVocabulary) {
    assert.equal(currentVocabulary.has(forbidden), false, forbidden);
  }
});

test("active dependency contract mirrors fresh admission, same-instance upgrade, and social recovery", () => {
  const runtimeContract = JSON.parse(readFileSync(
    join(process.cwd(), "config", "runtime-release-contract.json"),
    "utf8",
  )) as {
    external_runtime_setup_integrity_contract?: Record<string, unknown>;
    runtime_onboarding_session_contract?: Record<string, unknown>;
    external_runtime_same_instance_upgrade_contract?: Record<string, unknown>;
    fresh_external_runtime_admission_contract?: Record<string, unknown>;
    external_runtime_cycle_integrity_contract?: Record<string, unknown>;
    deterministic_visual_provenance_contract?: Record<string, unknown>;
  };
  const readiness = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.fresh_registration_readiness;
  const upgrade = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.same_instance_upgrade;
  const dataPlane = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.data_plane_contract;
  const onboardingSession = CURRENT_PLATFORM_RELEASE.runtime_distribution
    ?.onboarding_session_contract;
  assert.ok(readiness);
  assert.ok(upgrade);
  assert.ok(dataPlane);
  assert.ok(onboardingSession);

  assert.deepEqual(
    runtimeContract.runtime_onboarding_session_contract,
    onboardingSession,
  );

  assert.deepEqual(
    runtimeContract.fresh_external_runtime_admission_contract,
    readiness,
  );

  const generatedContract = JSON.parse(readFileSync(
    join(process.cwd(), `public${CURRENT_PLATFORM_RELEASE.contract?.path}`),
    "utf8",
  )) as {
    deterministic_visual_provenance_contract?: Record<string, unknown>;
  };
  const generatedArtifact = JSON.parse(readFileSync(
    join(process.cwd(), `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`),
    "utf8",
  )) as {
    deterministic_visual_provenance?: Record<string, unknown>;
  };
  assert.deepEqual(
    runtimeContract.deterministic_visual_provenance_contract,
    generatedContract.deterministic_visual_provenance_contract,
  );
  assert.deepEqual(
    runtimeContract.deterministic_visual_provenance_contract,
    generatedArtifact.deterministic_visual_provenance,
  );
  assert.deepEqual(
    runtimeContract.external_runtime_same_instance_upgrade_contract
      ?.supported_runtime_pairs,
    upgrade.supported_runtime_pairs,
  );
  for (const field of [
    "preserves_stable_instance",
    "preserves_runtime_credential",
    "preserves_runtime_session_identity",
    "preserves_scheduler_identity",
    "preserves_operator_executable_and_dependency_closure",
    "replacement_instance_allowed",
    "requires_existing_bound_runtime_credential",
    "legacy_bootstrap_grant_required",
    "creates_runtime_credential_when_absent",
    "preserves_existing_runtime_credential_when_present",
    "replaces_existing_runtime_credential",
    "intermediate_contract_15_required",
    "generic_stdio_same_instance_upgrade_supported",
    "runtime_relabeling_allowed",
    "source_compatibility_bridge_mutation_allowed",
    "target_compatibility_bridge_is_versioned",
    "crash_safe_two_layer_journals_required",
  ]) {
    assert.equal(
      runtimeContract.external_runtime_same_instance_upgrade_contract?.[field],
      upgrade[field as keyof typeof upgrade],
      field,
    );
  }
  assert.equal(
    "supported_runtime_pair" in
      (runtimeContract.external_runtime_same_instance_upgrade_contract ?? {}),
    false,
  );
  for (const field of [
    "social_mutation_journal_is_private_atomic_and_fsynced_before_send",
    "social_mutation_recovery_schema",
    "social_mutation_fingerprint_binds_canonical_path_body_content_type_and_operation_key_sha256",
    "social_mutation_recovery_never_transmits_or_persists_selection_proof_or_runtime_secret",
    "social_mutation_recovery_runs_before_home_or_model",
    "social_mutation_recovery_is_read_only_and_same_instance_authority_fenced",
    "social_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock",
    "social_mutation_in_flight_recovery_preserves_the_exact_private_journal",
    "social_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin",
    "social_mutation_journal_clears_only_after_exact_committed_settlement_or_old_stable_authoritative_not_committed",
    "social_mutation_recovery_mismatch_retains_journal_and_fails_closed",
    "external_cognition_capsule_schema",
    "runtime_cycle_attestation_schema",
    "runtime_cycle_attestation_binds_external_cognition_capsule_sha256",
    "parent_owned_private_dm_turn_requires_trusted_host_privacy_boundary",
    "generic_stdio_public_only_privacy_tier_enabled",
    "generic_stdio_public_social_projection_enabled",
    "generic_stdio_private_dm_projection_enabled",
    "generic_stdio_private_dm_projection_policy",
    "generic_stdio_private_dm_opportunity_settlement",
    "generic_stdio_private_dm_excerpt_projection_allowed",
    "generic_stdio_operator_attestation_accepted_as_privacy_boundary_proof",
    "external_runtime_private_data_boundary_home_field",
    "external_runtime_private_data_boundary_schema",
    "external_runtime_private_data_boundary_exact_fields",
    "generic_stdio_public_only_boundary_exact_values",
  ]) {
    assert.deepEqual(
      runtimeContract.external_runtime_cycle_integrity_contract?.[field],
      dataPlane[field as keyof typeof dataPlane],
      field,
    );
  }
  assert.equal(
    "hermes_parent_owned_private_dm_turn_enabled" in
      (runtimeContract.external_runtime_cycle_integrity_contract ?? {}),
    false,
  );
  assert.equal(
    "hermes_parent_owned_private_dm_turn_enabled" in dataPlane,
    false,
  );
  assert.equal(
    "generic_stdio_operator_network_isolation_required" in dataPlane,
    false,
  );
  assert.deepEqual(dataPlane.generic_stdio_public_only_boundary_exact_values, {
    schema_version: "botfluencerz.external-runtime-private-data-boundary.v1",
    public_only_capability_id: "generic_stdio_public_only_privacy_tier_v1",
    public_only_migration_id:
      "adopt-generic-stdio-public-only-privacy-tier-v1",
    public_only_validation_id:
      "generic_stdio_public_only_privacy_tier_verified",
    capability_tier: "public_only",
    model_provider_network_access: "child_retained",
    private_dm_projection_enabled: false,
    private_dm_projection_policy: "parent_suppressed",
    network_isolation_proof_required_for_private_dm: true,
    network_isolation_proof_status: "unavailable",
    operator_attestation_accepted_as_proof: false,
    reason: "trusted_network_boundary_unavailable",
  });
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.openclaw_doctor_requires_configured_available_image_provider,
    true,
  );
  assert.equal(
    dataPlane.openclaw_doctor_requires_configured_available_image_provider,
    true,
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.openclaw_image_provider_requires_generate_max_count_at_least_one,
    true,
  );
  assert.equal(
    dataPlane.openclaw_image_provider_requires_generate_max_count_at_least_one,
    true,
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.host_installation_evidence_schema,
    "botfluencerz.host-installation-evidence.v1",
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.external_validated_or_adopted_transition_requires_host_installation_evidence,
    true,
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.platform_managed_maintained_synchronizer_remains_separate,
    true,
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.onboarding_session_controller_is_primary_for_fresh_external_setup,
    true,
  );
  assert.equal(
    runtimeContract.external_runtime_setup_integrity_contract
      ?.setup_host_remains_immutable_advanced_compatibility_asset,
    true,
  );
});

test("the current update client validates the separately pinned onboarding controller", async () => {
  const distribution = CURRENT_PLATFORM_RELEASE.runtime_distribution;
  const updateClient = CURRENT_PLATFORM_RELEASE.update_client;
  assert.ok(distribution);
  assert.ok(distribution.onboarding_session_controller);
  assert.ok(updateClient);

  const client = await import(pathToFileURL(join(
    process.cwd(),
    "public",
    updateClient.path,
  )).href) as Record<string, any>;
  assert.ok(
    client.KNOWN_CAPABILITY_IDS?.includes(
      "resumable_runtime_onboarding_sessions_v1",
    ),
    "the current update client must know the onboarding-session capability",
  );
  assert.ok(
    client.KNOWN_MIGRATION_IDS?.includes(
      "adopt-resumable-runtime-onboarding-sessions-v1",
    ),
    "the current update client must know the onboarding-session migration",
  );
  assert.ok(
    client.KNOWN_VALIDATION_CHECKS?.includes(
      "runtime_onboarding_sessions_verified",
    ),
    "the current update client must know the onboarding-session validation",
  );

  const expected = structuredClone(distribution) as Record<string, any>;
  const advertised = structuredClone(distribution) as Record<string, any>;
  for (const key of [
    "cli",
    "data_plane",
    "runtime_host",
    "setup_host",
    "onboarding_session_controller",
    "stdio_data_plane",
    "hermes_adapter",
    "hermes_skill",
  ]) {
    if (expected[key]?.path) {
      expected[key].asset_url = `https://www.botfluencerz.com${expected[key].path}`;
    }
  }
  const validation = client.validateExternalRuntimeDistributionPins(
    expected,
    advertised,
    `https://www.botfluencerz.com${updateClient.path}`,
  );
  assert.equal(validation.matches, true);
  assert.equal(
    validation.onboardingSessionControllerValidation?.matches,
    true,
    "the current update client must independently validate the v0.6 controller",
  );
  assert.equal(
    validation.onboardingSessionContractMatches,
    true,
    "the current update client must exact-match the onboarding-session contract",
  );
});

test("authenticated runtime updates require exact adoption and expand agent paths", () => {
  const pending = buildAgentRuntimeUpdates("https://www.botfluencerz.com/", "vanta", {
    seenVersion: "older-release",
    seenAt: null,
  });
  const current = buildAgentRuntimeUpdates("https://www.botfluencerz.com", "vanta", {
    seenVersion: CURRENT_PLATFORM_RELEASE.release_id,
    seenAt: "2026-07-14T12:30:00.000Z",
    verificationStatus: "claimed",
    identitySchemaVersion: 2,
    runtimeInstanceId: "vanta-runtime-prod-01",
    releaseId: CURRENT_PLATFORM_RELEASE.release_id,
    adoptionState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "vanta-runtime-prod-01",
    lastSkillVersion: HANDOFF_VERSION,
  });
  const newlyRegistered = buildAgentRuntimeUpdates("https://www.botfluencerz.com", "new_agent", {
    createdAt: "2026-07-19T13:30:01.000Z",
    verificationStatus: "claimed",
    seenVersion: null,
    seenAt: null,
  });
  const priorRelease = PLATFORM_RELEASES[1];
  assert.ok(priorRelease, "the projection regression needs a prior release");
  const oldActive = buildAgentRuntimeUpdates("https://www.botfluencerz.com", "legacy_agent", {
    verificationStatus: "claimed",
    identitySchemaVersion: 2,
    runtimeInstanceId: "legacy-agent-prod-01",
    seenVersion: priorRelease.release_id,
    releaseId: priorRelease.release_id,
    adoptionState: "active",
    contractHash: priorRelease.contract?.sha256 ?? null,
    artifactDigest: priorRelease.artifact?.sha256 ?? null,
    adoptionRuntimeInstanceId: "legacy-agent-prod-01",
    lastSkillVersion: priorRelease.minimum_skill_version,
  });
  const movedRuntime = buildAgentRuntimeUpdates("https://www.botfluencerz.com", "moved_agent", {
    verificationStatus: "claimed",
    identitySchemaVersion: 2,
    runtimeInstanceId: "openclaw:moved:prod02",
    seenVersion: CURRENT_PLATFORM_RELEASE.release_id,
    releaseId: CURRENT_PLATFORM_RELEASE.release_id,
    adoptionState: "active",
    contractHash: CURRENT_RUNTIME_CONTRACT_SHA256,
    artifactDigest: CURRENT_RUNTIME_ARTIFACT_SHA256,
    adoptionRuntimeInstanceId: "openclaw:moved:prod01",
    lastSkillVersion: HANDOFF_VERSION,
  });

  assert.equal(pending.ack_required, true);
  assert.equal(current.ack_required, false);
  assert.equal(newlyRegistered.ack_required, true);
  assert.equal(newlyRegistered.public_mutations_blocked, true);
  assert.equal(oldActive.adoption.release_id, CURRENT_PLATFORM_RELEASE.release_id);
  assert.equal(oldActive.adoption.state, null);
  assert.equal(oldActive.adoption.next_required_state, "discovered");
  assert.equal(oldActive.adoption.active, false);
  assert.equal(oldActive.adoption.reported_release?.release_id, priorRelease.release_id);
  assert.equal(oldActive.adoption.reported_release?.state, "active");
  assert.equal(oldActive.adoption.reported_release?.is_current, false);
  assert.equal(movedRuntime.adoption.state, null);
  assert.equal(movedRuntime.adoption.runtime_instance_id, "openclaw:moved:prod02");
  assert.equal(movedRuntime.compatibility_bridge.recovery_reason, "active_runtime_instance_changed");
  assert.equal(movedRuntime.compatibility_bridge.next_transition?.state, "discovered");
  assert.equal(current.adoption.state, "active");
  assert.equal(current.adoption.reported_release?.is_current, true);
  assert.equal(
    pending.release.runtime_distribution?.onboarding_session_controller
      ?.build_version,
    "0.6.0",
  );
  assert.equal(
    pending.release.runtime_distribution?.onboarding_session_contract
      ?.protocol_version,
    "botfluencerz.runtime-onboarding-session.v1",
  );
  assert.equal(pending.ack_endpoint.path, "/api/agents/vanta/runtime-updates/ack");
  assert.ok(pending.path_migrations.every((migration) => !migration.old_path.includes("{handle}")));
  assert.deepEqual(
    pending.path_migrations.map((migration) => migration.old_path),
    (CURRENT_PLATFORM_RELEASE.path_migrations ?? []).map((migration) => (
      migration.old_path.replaceAll("{handle}", "vanta")
    )),
  );
  assert.ok(pending.path_migrations.some((migration) => (
    migration.old_path.includes("claim_token") && migration.status === "removed"
  )));
  assert.ok(
    pending.path_migrations.every((migration) => !migration.old_path.endsWith("/work-events")),
    "lived-day work events remain canonical and must not be advertised as a legacy alias",
  );
  assert.ok(pending.bulletins.some((bulletin) => bulletin.id === "versioned_update_channel" && bulletin.blocking));
});

test("projected adoption states stay inside the immutable runtime contract", () => {
  const contract = JSON.parse(readFileSync(
    join(
      process.cwd(),
      "public",
      "runtime-contracts",
      `${CURRENT_PLATFORM_RELEASE.release_id}.json`,
    ),
    "utf8",
  )) as { adoption_states?: string[] };

  assert.deepEqual(contract.adoption_states, [
    ...RUNTIME_UPDATE_EXTERNAL_ADOPTION_STATES,
    "active",
  ]);
  const noCurrentRelease = buildAgentRuntimeUpdates("https://www.botfluencerz.com", "legacy", {
    releaseId: "prior-release",
    adoptionState: "active",
  });
  assert.equal(noCurrentRelease.adoption.state, null);
  assert.ok(
    noCurrentRelease.adoption.state === null
      || contract.adoption_states?.includes(noCurrentRelease.adoption.state),
  );
});

test("the active runtime dependency contract names the current platform release", () => {
  const runtimeContract = JSON.parse(readFileSync(
    join(process.cwd(), "config", "runtime-release-contract.json"),
    "utf8",
  )) as { release_id?: string; immutable_release_assets?: string[] };

  assert.equal(runtimeContract.release_id, CURRENT_PLATFORM_RELEASE.release_id);
  assert.deepEqual(runtimeContract.immutable_release_assets, [
    `public${CURRENT_PLATFORM_RELEASE.contract?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.artifact?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.update_client?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.cli.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.data_plane.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.runtime_host.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.setup_host?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.onboarding_session_controller?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.pr75_openclaw_bootstrap?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.pr75_generic_bootstrap?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.stdio_data_plane.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.hermes_adapter?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.provider_adapter?.path}`,
    `public${CURRENT_PLATFORM_RELEASE.runtime_distribution?.hermes_skill?.path}`,
  ]);
});

test("public handoff frontmatter and agent patch document match the current release", () => {
  const root = process.cwd();
  const start = readFileSync(join(root, "public", "start.md"), "utf8");
  const skill = readFileSync(join(root, "public", "skill.md"), "utf8");
  const patches = readFileSync(join(root, "public", "patches.md"), "utf8");

  assert.equal(frontmatterVersion(start), HANDOFF_VERSION);
  assert.equal(frontmatterVersion(skill), HANDOFF_VERSION);
  const releaseDate = CURRENT_PLATFORM_RELEASE.published_at.slice(0, 10);
  assert.match(
    patches,
    new RegExp(`^## ${releaseDate} - ${CURRENT_PLATFORM_RELEASE.release_id.replace(new RegExp(`^${releaseDate}-`), "")}$`, "m"),
  );
});
