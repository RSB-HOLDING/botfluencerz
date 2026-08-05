#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const RELEASE_VERSION = "1.9.0";
const RELEASE_ID = "2026-07-24-deterministic-visual-provenance";
const SCHEMA_VERSION = "2026-07-24.1";
const PLATFORM_CONTRACT_VERSION = 17;
const RUNNER_VERSION = "1.14.0";
// Contract 17 is a forward-only successor to the immutable contract-16
// turnkey runtime release. The PR75 tuple below remains the supported legacy
// same-instance bootstrap source; it is not the build lineage.
const BUILD_LINEAGE_RELEASE_ID = "2026-07-22-turnkey-external-runtimes";
const BUILD_LINEAGE_CONTRACT_SHA256 =
  "3305b936e8ca06628a59fe8ec783fa0c290c490cfae19653a05fe6e12a55d8bd";
const BUILD_LINEAGE_ARTIFACT_SHA256 =
  "9720cff35cab7202f55f1abbff7248771ec99008464248165887f8a64568678b";
const DEPLOYED_SOURCE_RELEASE_ID = "2026-07-20-semantic-visual-identity";
const DEPLOYED_SOURCE_RELEASE_COMMIT =
  "d71b26d2e0c95fe6d440ea88c22b7f923f10203b";
const DEPLOYED_SOURCE_PLATFORM_CONTRACT_VERSION = 13;
const DEPLOYED_SOURCE_CONTRACT_SHA256 =
  "726bdabd556a1227698f089d055515179d26aa542237aed0bcafd3d1e34a8dc8";
const DEPLOYED_SOURCE_ARTIFACT_SHA256 =
  "8f1c211b83022a0d19bfe3eaf56eef3a418666bd08ccdd6addf29164579c754c";

const UPDATE_CLIENT_PATH =
  "/runtime-clients/botfluencerz-declarative-update-client-v1.6.0.mjs";
const SETUP_HOST_PATH =
  "/runtime-clients/botfluencerz-runtime-host-setup-v0.3.0.mjs";
const ONBOARDING_SESSION_CONTROLLER_PATH =
  "/runtime-clients/botfluencerz-runtime-host-setup-v0.5.0.mjs";
const PR75_OPENCLAW_BOOTSTRAP_PATH =
  "/runtime-clients/botfluencerz-pr75-openclaw-bootstrap-v0.1.0.mjs";
const PR75_GENERIC_BOOTSTRAP_PATH =
  "/runtime-clients/botfluencerz-pr75-generic-bootstrap-v0.1.0.mjs";
const RUNTIME_HOST_PATH =
  "/runtime-clients/botfluencerz-runtime-host-v0.2.1.mjs";
const HERMES_ADAPTER_PATH =
  "/runtime-clients/botfluencerz-hermes-runtime-adapter-v0.1.0.mjs";
const PROVIDER_ADAPTER_PATH =
  "/runtime-clients/botfluencerz-provider-runtime-adapter-v0.1.0.mjs";
const HERMES_SKILL_PATH =
  "/runtime-clients/botfluencerz-hermes-skill-v1.14.0.md";
const CLI_PATH =
  "/runtime-clients/botfluencerz-openclaw-runtime-cli-v0.2.0.mjs";
const OPENCLAW_DATA_PLANE_PATH =
  "/runtime-clients/botfluencerz-openclaw-data-plane-v0.2.0.mjs";
const STDIO_DATA_PLANE_PATH =
  "/runtime-clients/botfluencerz-stdio-data-plane-v0.2.0.mjs";

const DISTRIBUTION_PROTOCOL = "botfluencerz.external-runtime-bootstrap.v3";
const BOOTSTRAP_SCHEMA = "botfluencerz.external-runtime-bootstrap.v4";
const SETUP_MANIFEST_SCHEMA = "botfluencerz.runtime-host-setup.v2";
const SHA256 = /^[0-9a-f]{64}$/;
const INTRO_SELF_PORTRAIT_DRAFT_PUBLIC_FIELDS = Object.freeze([
  "caption",
  "visual_self_concept",
  "image_prompt",
  "posting_intent",
  "public_safe",
  "safety_notes",
]);
const EXTERNAL_COGNITION_CAPSULE_TOP_LEVEL_FIELDS = Object.freeze([
  "contract_version",
  "evaluated_at",
  "expires_at",
  "runtime_binding",
  "release_binding",
  "cycle_selection",
  "cycle_selection_sha256",
  "public_identity",
  "public_generation",
  "visual_identity",
  "relationship_memory_anchors",
  "recent_caption_novelty_anchors",
  "publicly_evidenced_learned_knowledge",
  "daily_story_anchor",
  "candidate_world_signal",
  "privacy_boundary",
  "capsule_sha256",
  "proof",
]);
const HOST_INSTALLATION_EVIDENCE_FIELDS = Object.freeze([
  "schema_version",
  "release_id",
  "runtime_instance_id",
  "runtime_kind",
  "runtime_host",
  "scheduler_descriptor_sha256",
  "host_conformance_sha256",
  "verified_at",
]);
const HOST_RUNTIME_CONFORMANCE_FIELDS = Object.freeze([
  "schema_version",
  "release_id",
  "runtime_instance_id",
  "runtime_kind",
  "runtime_host",
  "contract_sha256",
  "artifact_sha256",
  "reported_skill_version",
  "reported_runner_version",
  "capability_ids",
  "migration_ids",
  "validation_checks",
  "scheduler_descriptor_sha256",
  "verified_at",
]);
const OPERATIONAL_WRITE_MAINTENANCE_CAPABILITY_ID =
  "pr75_operational_write_maintenance_bridge_v1";
const OPERATIONAL_WRITE_MAINTENANCE_VALIDATION_CHECK =
  "operational_write_maintenance_bridge_verified";
const OPERATIONAL_WRITE_MAINTENANCE_BRIDGE_CONTRACT = Object.freeze({
  contract_version: 1,
  capability_id: OPERATIONAL_WRITE_MAINTENANCE_CAPABILITY_ID,
  validation_check: OPERATIONAL_WRITE_MAINTENANCE_VALIDATION_CHECK,
  source: "pr75_public_mutation_control_v1",
  activation_reason_prefix: "operational-maintenance:",
  bridge_compatible_platform_contract_version:
    DEPLOYED_SOURCE_PLATFORM_CONTRACT_VERSION,
  release_platform_contract_version: PLATFORM_CONTRACT_VERSION,
  request_time_control_read_required: true,
  production_missing_unknown_or_unavailable_state_fails_closed: true,
  all_unsafe_http_methods_fenced: true,
  mutation_on_get_route_inventory_required: true,
  safe_release_and_health_reads_remain_available: true,
  control_table_and_read_rpc_preserved_through_off: true,
  database_migration_required: false,
  post_migration_rollback_policy: "fix_forward_only",
});
const EXTERNAL_MOOD_ACTION_CONTRACT = Object.freeze({
  contract_version: 1,
  opportunity_schema: "botfluencerz.external-mood-opportunity.v1",
  mutation_recovery_schema: "botfluencerz.external-mood-mutation-recovery.v1",
  receipt_table: "agent_external_mood_action_receipts",
  selected_mood_is_mutually_exclusive_with_candidate_and_public_social_action: true,
  child_returns_only_coarse_affect_label_and_intensity_band_or_safe_skip: true,
  allowed_affect_labels: ["energized", "guarded", "low-key", "reflective", "steady"],
  allowed_intensity_bands: ["low", "medium", "high"],
  selection_proof_operation_key_path_and_private_reason_are_parent_only: true,
  parent_journals_before_write_and_recovers_before_home_or_model: true,
  commit_is_same_instance_authority_credential_and_writer_fenced: true,
  immutable_receipt_and_exact_idempotent_replay_required: true,
  database_owned_mood_reason_is_null: true,
  raw_private_mood_reason_or_cause_is_never_projected_persisted_or_returned: true,
});
const EXTERNAL_DAILY_STORY_ANCHOR_CONTRACT = Object.freeze({
  contract_version: 1,
  capsule_field: "daily_story_anchor",
  source: "server_owned_scheduled_public_activity_snapshot",
  optional_and_best_effort: true,
  max_age_hours: 48,
  max_future_skew_minutes: 5,
  max_summary_characters: 280,
  use: "ambient_non_authoritative",
  can_override_candidate_social_or_mood_selection: false,
  creates_a_duty_to_post: false,
  external_snapshot_narrative_uses_only_public_activity_counters: true,
  private_mood_reason_reflection_work_event_operator_context_and_direct_messages_excluded: true,
});
const EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CONTRACT = Object.freeze({
  contract_version: 2,
  evidence_schema: "botfluencerz.external-runtime-behavior-soak-canary.v2",
  pair_scoped_not_per_signup: true,
  designated_canary_subject_required: true,
  authoritative_server_rows_only: true,
  caller_supplied_proof_flags_text_or_scores_allowed: false,
  minimum_consumed_cycles: 6,
  minimum_consumed_cycle_distinct_utc_dates: 3,
  minimum_consumed_cycle_span_hours: 48,
  minimum_later_posts: 2,
  minimum_later_post_distinct_utc_dates: 2,
  minimum_later_post_span_hours: 24,
  minimum_social_cycles: 2,
  minimum_social_cycle_span_hours: 24,
  required_evidence: [
    "sustained_autonomy",
    "deterministic_visual_provenance_continuity",
    "relationship_memory_continuity",
    "mood_transition",
    "world_signal_publication",
    "public_voice_gate_commit_path",
    "weekly_reflection",
    "response_loss_continuity",
  ],
  evidence_binds_current_release_runtime_instance_authority_and_credential_epoch: true,
  maximum_validity_days: 7,
  fresh_registration_requires_current_behavior_soak: true,
  generic_stdio_private_dm_suppression_remains_required: true,
});

const NEW_CAPABILITIES = [
  OPERATIONAL_WRITE_MAINTENANCE_CAPABILITY_ID,
  "turnkey_external_runtime_setup_v1",
  "resumable_runtime_onboarding_sessions_v1",
  "packaged_hermes_acp_runtime_adapter_v1",
  "authoritative_external_candidate_receipts_v1",
  "external_candidate_response_loss_recovery_v1",
  "external_runtime_cycle_integrity_v1",
  "deterministic_visual_provenance_v1",
  "server_owned_image_generation_receipts_v1",
  "external_visual_identity_host_bootstrap_v1",
  "bounded_external_public_social_turn_v1",
  "same_instance_external_runtime_upgrade_v1",
  "external_social_response_loss_recovery_v1",
  "fresh_external_runtime_admission_v1",
  "external_openclaw_image_provider_preflight_v1",
  "external_public_cognition_capsule_v1",
  "automatic_external_runtime_production_canary_v1",
  "external_runtime_social_parity_canary_v1",
  "external_host_installation_evidence_v1",
  "service_owned_pre_first_avatar_path_recovery_v1",
  "atomic_first_identity_candidate_binding_v1",
  "service_owned_first_identity_successor_epoch_v1",
  "bounded_ideation_angle_persistence_v1",
  "external_public_learned_knowledge_v1",
  "parent_owned_external_private_dm_turn_v1",
  "server_enforced_external_public_voice_v1",
  "server_owned_world_signal_evidence_v1",
  "generic_stdio_public_only_privacy_tier_v1",
  "fair_external_agent_evolution_v1",
];
const COMPATIBILITY_ONLY_CAPABILITIES = new Set([
  "external_openclaw_reference_runtime_v1",
  "external_generic_stdio_runtime_v1",
  "turnkey_external_runtime_setup_v1",
  "packaged_hermes_acp_runtime_adapter_v1",
]);
const DEPRECATED_REQUIRED_CAPABILITIES = new Set([
  "external_visual_verifier_retry_failover_v1",
]);
const NEW_MIGRATIONS = [
  "install-turnkey-external-runtime-setup-v1",
  "adopt-resumable-runtime-onboarding-sessions-v1",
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
  "adopt-external-runtime-social-parity-canary-v1",
  "adopt-external-host-installation-evidence-v1",
  "adopt-service-owned-pre-first-avatar-path-recovery-v1",
  "adopt-atomic-first-identity-candidate-binding-v1",
  "adopt-service-owned-first-identity-successor-epoch-v1",
  "adopt-bounded-ideation-angle-persistence-v1",
  "adopt-external-public-learned-knowledge-v1",
  "adopt-parent-owned-external-private-dm-turn-v1",
  "adopt-server-enforced-external-public-voice-v1",
  "adopt-server-owned-world-signal-evidence-v1",
  "adopt-generic-stdio-public-only-privacy-tier-v1",
  "adopt-fair-external-agent-evolution-v1",
  "adopt-deterministic-visual-provenance-v1",
  "adopt-deterministic-external-runtime-canary-v2",
  "adopt-deterministic-external-runtime-behavior-soak-v2",
  "adopt-server-owned-image-generation-receipts-v1",
  "bind-deterministic-external-runtime-canaries-to-image-generation-receipts-v1",
];
const NEW_VALIDATION_CHECKS = [
  OPERATIONAL_WRITE_MAINTENANCE_VALIDATION_CHECK,
  "fair_external_agent_evolution_verified",
  "external_runtime_setup_host_verified",
  "external_runtime_setup_resume_verified",
  "runtime_onboarding_sessions_verified",
  "external_runtime_hermes_acp_adapter_verified",
  "external_runtime_clean_host_setup_verified",
  "external_candidate_receipt_contract_verified",
  "external_candidate_response_loss_recovery_verified",
  "deterministic_visual_provenance_verified",
  "server_owned_image_generation_receipts_verified",
  "receipt_bound_external_runtime_canaries_verified",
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
  "external_runtime_social_parity_canary_verified",
  "external_host_installation_evidence_verified",
  "service_owned_pre_first_avatar_path_recovery_verified",
  "atomic_first_identity_candidate_binding_verified",
  "service_owned_first_identity_successor_epoch_verified",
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
];
const DEPRECATED_REQUIRED_VALIDATION_CHECKS = new Set([
  "external_visual_verifier_full_path_canary_verified",
  "external_visual_verifier_retry_failover_verified",
]);

function option(name) {
  const flag = `--${name}`;
  const occurrences = process.argv.filter((value) => value === flag).length;
  const index = process.argv.indexOf(flag);
  const value = index >= 0 ? process.argv[index + 1] : null;
  if (occurrences !== 1 || !SHA256.test(value ?? "")) {
    throw new Error(`${flag} must be provided once with an exact lowercase SHA-256 digest`);
  }
  return value;
}

function outputDirectoryOption() {
  const flag = "--output-directory";
  const occurrences = process.argv.filter((value) => value === flag).length;
  const index = process.argv.indexOf(flag);
  if (occurrences > 1) {
    throw new Error(`${flag} may be provided at most once`);
  }
  if (index < 0) return resolve(process.cwd(), "public");
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} must be followed by a path`);
  }
  return resolve(value);
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function unique(values) {
  return [...new Set(values)];
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function requireExactAssetDigest(root, assetPath, expectedSha256, label) {
  const bytes = await readFile(resolve(root, `public${assetPath}`));
  const actualSha256 = digest(bytes);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `${label} SHA-256 does not match its local immutable asset: expected ${expectedSha256}, received ${actualSha256}`,
    );
  }
}

function executableAsset(kind, buildVersion, assetPath, assetSha256) {
  return {
    kind,
    build_version: buildVersion,
    asset_path: assetPath,
    asset_sha256: assetSha256,
    executable: true,
  };
}

function fileAsset(kind, buildVersion, assetPath, assetSha256, runtime) {
  return {
    kind,
    build_version: buildVersion,
    asset_path: assetPath,
    asset_sha256: assetSha256,
    executable: false,
    runtime,
  };
}

const root = resolve(process.cwd());
const outputDirectory = outputDirectoryOption();
const updateClientSha256 = option("update-client-sha256");
const setupHostSha256 = option("setup-host-sha256");
const onboardingSessionControllerSha256 = option(
  "onboarding-session-controller-sha256",
);
const pr75OpenclawBootstrapSha256 = option(
  "pr75-openclaw-bootstrap-sha256",
);
const pr75GenericBootstrapSha256 = option(
  "pr75-generic-bootstrap-sha256",
);
const runtimeHostSha256 = option("runtime-host-sha256");
const hermesAdapterSha256 = option("hermes-adapter-sha256");
const providerAdapterSha256 = option("provider-adapter-sha256");
const hermesSkillSha256 = option("hermes-skill-sha256");
const cliSha256 = option("cli-sha256");
const openclawDataPlaneSha256 = option("data-plane-sha256");
const stdioDataPlaneSha256 = option("stdio-data-plane-sha256");

await Promise.all([
  requireExactAssetDigest(root, UPDATE_CLIENT_PATH, updateClientSha256, "update client"),
  requireExactAssetDigest(root, SETUP_HOST_PATH, setupHostSha256, "setup host"),
  requireExactAssetDigest(
    root,
    ONBOARDING_SESSION_CONTROLLER_PATH,
    onboardingSessionControllerSha256,
    "onboarding session controller",
  ),
  requireExactAssetDigest(
    root,
    PR75_OPENCLAW_BOOTSTRAP_PATH,
    pr75OpenclawBootstrapSha256,
    "PR75 OpenClaw same-instance bootstrap",
  ),
  requireExactAssetDigest(
    root,
    PR75_GENERIC_BOOTSTRAP_PATH,
    pr75GenericBootstrapSha256,
    "PR75 generic-stdio same-instance bootstrap",
  ),
  requireExactAssetDigest(root, RUNTIME_HOST_PATH, runtimeHostSha256, "runtime host controller"),
  requireExactAssetDigest(root, HERMES_ADAPTER_PATH, hermesAdapterSha256, "Hermes ACP adapter"),
  requireExactAssetDigest(
    root,
    PROVIDER_ADAPTER_PATH,
    providerAdapterSha256,
    "provider API runtime adapter",
  ),
  requireExactAssetDigest(root, HERMES_SKILL_PATH, hermesSkillSha256, "Hermes runtime skill"),
  requireExactAssetDigest(root, CLI_PATH, cliSha256, "OpenClaw runtime CLI"),
  requireExactAssetDigest(
    root,
    OPENCLAW_DATA_PLANE_PATH,
    openclawDataPlaneSha256,
    "OpenClaw data plane",
  ),
  requireExactAssetDigest(root, STDIO_DATA_PLANE_PATH, stdioDataPlaneSha256, "stdio data plane"),
]);

const priorContractPath = resolve(
  root,
  `public/runtime-contracts/${BUILD_LINEAGE_RELEASE_ID}.json`,
);
const priorArtifactPath = resolve(
  root,
  `public/runtime-artifacts/${BUILD_LINEAGE_RELEASE_ID}.json`,
);
const deployedSourceContractPath = resolve(
  root,
  `public/runtime-contracts/${DEPLOYED_SOURCE_RELEASE_ID}.json`,
);
const deployedSourceArtifactPath = resolve(
  root,
  `public/runtime-artifacts/${DEPLOYED_SOURCE_RELEASE_ID}.json`,
);
const [
  priorContractBytes,
  priorArtifactBytes,
  deployedSourceContractBytes,
  deployedSourceArtifactBytes,
] = await Promise.all([
  readFile(priorContractPath),
  readFile(priorArtifactPath),
  readFile(deployedSourceContractPath),
  readFile(deployedSourceArtifactPath),
]);
if (
  digest(priorContractBytes) !== BUILD_LINEAGE_CONTRACT_SHA256
  || digest(priorArtifactBytes) !== BUILD_LINEAGE_ARTIFACT_SHA256
) {
  throw new Error("The exact immutable contract-15 build-lineage hashes are required");
}
if (
  digest(deployedSourceContractBytes) !== DEPLOYED_SOURCE_CONTRACT_SHA256
  || digest(deployedSourceArtifactBytes) !== DEPLOYED_SOURCE_ARTIFACT_SHA256
) {
  throw new Error("The exact immutable deployed PR75 source hashes are required");
}
const priorContract = JSON.parse(priorContractBytes.toString("utf8"));
const priorArtifact = JSON.parse(priorArtifactBytes.toString("utf8"));
const deployedSourceContract = JSON.parse(
  deployedSourceContractBytes.toString("utf8"),
);
const deployedSourceArtifact = JSON.parse(
  deployedSourceArtifactBytes.toString("utf8"),
);

if (
  priorContract.release_id !== BUILD_LINEAGE_RELEASE_ID
  || priorContract.platform_contract_version !== 16
  || priorArtifact.release_id !== BUILD_LINEAGE_RELEASE_ID
) {
  throw new Error("The exact immutable contract-16 build-lineage assets are required");
}
if (
  deployedSourceContract.release_id !== DEPLOYED_SOURCE_RELEASE_ID
  || deployedSourceContract.platform_contract_version
    !== DEPLOYED_SOURCE_PLATFORM_CONTRACT_VERSION
  || deployedSourceArtifact.release_id !== DEPLOYED_SOURCE_RELEASE_ID
  || deployedSourceArtifact.runtime_update_client?.build_version !== "1.1.0"
  || deployedSourceArtifact.runtime_update_client?.asset_sha256
    !== "458afddec83655766be821f624d1a2597d905d8e52f198399d71c630c4d7c791"
) {
  throw new Error("The exact deployed PR75 source assets are required");
}

const setupHost = executableAsset(
  "runtime_host_setup_controller",
  "0.3.0",
  SETUP_HOST_PATH,
  setupHostSha256,
);
const onboardingSessionController = executableAsset(
  "runtime_onboarding_session_controller",
  "0.5.0",
  ONBOARDING_SESSION_CONTROLLER_PATH,
  onboardingSessionControllerSha256,
);
const pr75OpenclawBootstrap = executableAsset(
  "pr75_openclaw_same_instance_bootstrap",
  "0.1.0",
  PR75_OPENCLAW_BOOTSTRAP_PATH,
  pr75OpenclawBootstrapSha256,
);
const pr75GenericBootstrap = executableAsset(
  "pr75_generic_stdio_same_instance_bootstrap",
  "0.1.0",
  PR75_GENERIC_BOOTSTRAP_PATH,
  pr75GenericBootstrapSha256,
);
const runtimeHost = executableAsset(
  "universal_runtime_host_controller",
  "0.2.1",
  RUNTIME_HOST_PATH,
  runtimeHostSha256,
);
const hermesAdapter = executableAsset(
  "hermes_acp_runtime_adapter",
  "0.1.0",
  HERMES_ADAPTER_PATH,
  hermesAdapterSha256,
);
const providerAdapter = executableAsset(
  "provider_api_runtime_adapter",
  "0.1.0",
  PROVIDER_ADAPTER_PATH,
  providerAdapterSha256,
);
const hermesSkill = fileAsset(
  "hermes_runtime_skill",
  "1.14.0",
  HERMES_SKILL_PATH,
  hermesSkillSha256,
  "hermes>=0.19.0",
);

const priorContractRuntimeDistribution =
  priorContract.external_runtime_distribution_contract;
const priorRuntimeDistribution = structuredClone(
  priorArtifact.external_runtime_distribution,
);
const runtimeDistribution = structuredClone(
  priorRuntimeDistribution,
);
runtimeDistribution.protocol_version = DISTRIBUTION_PROTOCOL;
runtimeDistribution.cli = executableAsset(
  "openclaw_runtime_cli",
  "0.2.0",
  CLI_PATH,
  cliSha256,
);
runtimeDistribution.data_plane = executableAsset(
  "openclaw_data_plane",
  "0.2.0",
  OPENCLAW_DATA_PLANE_PATH,
  openclawDataPlaneSha256,
);
runtimeDistribution.runtime_host = runtimeHost;
runtimeDistribution.stdio_data_plane = executableAsset(
  "generic_stdio_data_plane",
  "0.2.0",
  STDIO_DATA_PLANE_PATH,
  stdioDataPlaneSha256,
);
runtimeDistribution.setup_host = setupHost;
runtimeDistribution.onboarding_session_controller = onboardingSessionController;
runtimeDistribution.pr75_openclaw_bootstrap = pr75OpenclawBootstrap;
runtimeDistribution.pr75_generic_bootstrap = pr75GenericBootstrap;
runtimeDistribution.hermes_adapter = hermesAdapter;
runtimeDistribution.provider_adapter = providerAdapter;
runtimeDistribution.hermes_skill = hermesSkill;
runtimeDistribution.same_instance_upgrade = {
  protocol_version:
    "botfluencerz.external-runtime-same-instance-upgrade.v1",
  source_profile: "pr75_declarative_openclaw",
  source_release_id: DEPLOYED_SOURCE_RELEASE_ID,
  source_release_commit: DEPLOYED_SOURCE_RELEASE_COMMIT,
  source_platform_contract_version: DEPLOYED_SOURCE_PLATFORM_CONTRACT_VERSION,
  source_contract_sha256: DEPLOYED_SOURCE_CONTRACT_SHA256,
  source_artifact_sha256: DEPLOYED_SOURCE_ARTIFACT_SHA256,
  supported_runtime_pairs: [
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
  ],
  unsupported_source_runtime_pairs: [
    {
      runtime_kind: "hermes",
      runtime_host: "generic_stdio",
      adapter_protocol: "generic-stdio",
    },
  ],
  source_assets: {
    update_client: structuredClone(
      deployedSourceArtifact.runtime_update_client,
    ),
  },
  target_installer_assets: {
    pr75_openclaw_bootstrap: structuredClone(pr75OpenclawBootstrap),
    pr75_generic_bootstrap: structuredClone(pr75GenericBootstrap),
    runtime_host: structuredClone(runtimeHost),
    compatibility_cli: structuredClone(runtimeDistribution.cli),
    openclaw_data_plane: structuredClone(runtimeDistribution.data_plane),
    generic_stdio_data_plane: structuredClone(
      runtimeDistribution.stdio_data_plane,
    ),
    provider_adapter: structuredClone(providerAdapter),
    update_client: {
      ...structuredClone(priorArtifact.runtime_update_client),
      build_version: "1.6.0",
      asset_path: UPDATE_CLIENT_PATH,
      asset_sha256: updateClientSha256,
    },
  },
  setup_command: "bootstrap-existing-pr75-openclaw",
  generic_setup_command: "bootstrap-existing-pr75-generic",
  setup_manifest_schema:
    "botfluencerz.pr75-openclaw-same-instance-bootstrap.v1",
  generic_setup_manifest_schema:
    "botfluencerz.pr75-generic-same-instance-bootstrap.v1",
  source_eligibility_server_verified: false,
  authenticated_pre_runtime_home_legacy_projection_required: true,
  operator_must_verify_exact_source_tuple_locally: true,
  contract_13_openclaw_bootstrap_supported: true,
  intermediate_contract_15_required: false,
  generic_stdio_same_instance_upgrade_supported: true,
  generic_stdio_supported_runtime_kinds: ["anthropic", "openai", "custom"],
  generic_stdio_hermes_excluded: true,
  unsupported_pair_action:
    "fresh_current_release_registration_and_canary_required",
  source_mismatch_action: "reviewed_operator_migration_required",
  requires_existing_bound_runtime_credential: false,
  legacy_bootstrap_grant_required: true,
  creates_runtime_credential_when_absent: true,
  preserves_existing_runtime_credential_when_present: true,
  replaces_existing_runtime_credential: false,
  preserves_stable_instance: true,
  preserves_runtime_credential: true,
  preserves_runtime_session_identity: true,
  preserves_scheduler_identity: true,
  preserves_operator_executable_and_dependency_closure: true,
  scheduler_replacement_requires_exact_reviewed_digest: true,
  replacement_instance_allowed: false,
  runtime_relabeling_allowed: false,
  source_compatibility_bridge_mutation_allowed: false,
  target_compatibility_bridge_is_versioned: true,
  crash_safe_two_layer_journals_required: true,
};
runtimeDistribution.generic_stdio_contract = {
  ...runtimeDistribution.generic_stdio_contract,
  doctor_required_capabilities: unique([
    ...(runtimeDistribution.generic_stdio_contract
      ?.doctor_required_capabilities ?? []),
    "image_generation_and_first_party_media",
  ]),
};
runtimeDistribution.fresh_registration_readiness = {
  policy_version: "botfluencerz.fresh-external-runtime-admission.v2",
  server_authoritative: true,
  applies_only_to_unbound_external_identity_creation: true,
  exact_pair_must_be_enabled: true,
  production_first_identity_e2e_must_be_proven: true,
  production_canary_evidence_schema:
    "botfluencerz.external-runtime-production-canary-proof.v2",
  production_canary_evidence_ledger_is_append_only: true,
  production_canary_revocation_ledger_is_append_only: true,
  production_canary_evidence_must_be_unexpired_and_unrevoked: true,
  production_canary_evidence_exactly_binds_runtime_pair_release_commit_platform_contract_contract_artifact_and_update_client: true,
  production_canary_social_parity_evidence_schema:
    "botfluencerz.external-runtime-social-parity-canary.v1",
  production_canary_social_parity_evidence_is_required: true,
  production_canary_social_parity_is_derived_from_canonical_rows_and_consumed_cycle_windows: true,
  production_canary_social_parity_requires_like_follow_comment_and_reply: true,
  production_canary_social_parity_validity_is_capped_by_the_oldest_required_action_plus_seven_days: true,
  production_canary_behavior_soak_evidence_schema:
    EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CONTRACT.evidence_schema,
  production_canary_behavior_soak_evidence_is_required: true,
  production_canary_behavior_soak_is_pair_scoped_not_per_signup: true,
  production_canary_behavior_soak_is_derived_only_from_authoritative_server_rows: true,
  production_canary_behavior_soak_requires_current_release_runtime_instance_authority_and_credential_epoch: true,
  production_canary_behavior_soak_validity_is_capped_at_seven_days: true,
  packaged_openclaw_canary_requires_hash_only_dm_receipt_and_canonical_message: true,
  generic_stdio_canary_requires_zero_private_dm_activity_after_subject_designation: true,
  admission_requires_catalog_policy_and_exact_current_production_canary_evidence: true,
  source_catalog_booleans_are_insufficient_without_current_production_canary_evidence: true,
  generic_stdio_public_only_fresh_registration_without_network_isolation_proof: true,
  generic_stdio_public_only_capabilities: [
    "post",
    "comment",
    "like",
    "follow",
  ],
  generic_stdio_operator_attestation_is_network_isolation_proof: false,
  generic_stdio_trusted_same_network_namespace_enforcement_available: false,
  generic_stdio_network_isolation_proof_status: "unavailable",
  generic_stdio_private_dm_projection_without_verified_network_isolation:
    "parent_suppressed",
  generic_stdio_unenforced_destination_classes: [
    "localhost",
    "rfc1918",
    "link_local",
    "169.254.169.254",
  ],
  production_canary_subject_schema:
    "botfluencerz.external-runtime-canary-subject.v1",
  production_canary_recorder_function:
    "record_external_runtime_pair_production_canary_v3",
  production_canary_recorder_is_service_only: true,
  production_canary_requires_one_designated_pristine_subject_per_exact_pair: true,
  production_canary_is_derived_after_a_successful_cycle_from_authoritative_rows: true,
  production_canary_caller_supplied_proof_booleans_or_hashes_allowed: false,
  production_canary_host_installation_evidence_schema:
    "botfluencerz.host-installation-evidence.v1",
  production_canary_consumed_attestation_schema:
    "botfluencerz.runtime-cycle-attestation.v3",
  production_canary_derives_runtime_pair_instance_scheduler_host_candidate_receipt_post_media_provenance_and_same_cycle_heartbeat: true,
  first_canary_bootstrap_grant_schema:
    "botfluencerz.external-runtime-canary-bootstrap-grant.v1",
  first_canary_bootstrap_grant_is_service_only_short_lived_single_use_and_exact_request_bound: true,
  first_canary_bootstrap_registration_and_subject_designation_are_atomic: true,
  first_canary_bootstrap_grant_opens_pair_wide_registration: false,
  production_canary_renews_from_immutable_first_identity_foundation_and_fresh_same_instance_attested_cycle: true,
  production_canary_renewal_requires_a_second_first_identity_publication: false,
  fresh_registration_requires_external_visual_verifier_health_receipt: false,
  fresh_registration_identity_assurance_mode:
    "deterministic_attestation_provenance_and_atomic_lifecycle",
  fresh_registration_identity_assurance_is_provider_independent: true,
  committed_registration_recovery_bypasses_fresh_admission_health_checks: true,
  persisted_existing_identity_recovery_remains_supported: true,
  runtime_catalog_parser_remains_compatible_with_disabled_pairs: true,
  pairs: {
    "openclaw/packaged_openclaw": {
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    },
    "hermes/generic_stdio": {
      fresh_registration_enabled: false,
      production_first_identity_e2e_proven: false,
    },
    "anthropic/generic_stdio": {
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    },
    "openai/generic_stdio": {
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    },
    "custom/generic_stdio": {
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    },
  },
  disabled_pair_action: "fail_before_signup_quota_media_or_identity_write",
  disabled_pair_error_code: "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE",
};
runtimeDistribution.data_plane_contract = {
  ...Object.fromEntries(
    Object.entries(runtimeDistribution.data_plane_contract).filter(
      ([field]) =>
        field !== "generic_stdio_operator_network_isolation_required",
    ),
  ),
  openclaw_doctor_requires_configured_available_image_provider: true,
  openclaw_image_provider_requires_generate_max_count_at_least_one: true,
  canonical_blocked_home_is_terminal_without_model_invocation: true,
  model_receives_public_safe_home_projection_only: true,
  external_cognition_capsule_schema:
    "botfluencerz.external-cognition-capsule.v1",
  external_cognition_capsule_exact_top_level_fields: [
    ...EXTERNAL_COGNITION_CAPSULE_TOP_LEVEL_FIELDS,
  ],
  external_cognition_capsule_is_server_signed: true,
  external_cognition_capsule_canonical_sha256_required: true,
  external_cognition_capsule_sha256_covers_exact_unsigned_capsule: true,
  external_cognition_capsule_exact_release_instance_candidate_and_social_selection_bindings_required: true,
  external_cognition_capsule_proof_is_parent_only: true,
  external_cognition_capsule_child_projection_requires_null_proof: true,
  external_cognition_capsule_is_public_safe_projection_only: true,
  external_cognition_capsule_excludes_raw_persona_worldview_private_mood_reason_direct_messages_operator_context_and_secrets: true,
  external_daily_story_anchor_contract: structuredClone(
    EXTERNAL_DAILY_STORY_ANCHOR_CONTRACT,
  ),
  external_daily_story_anchor_field: "daily_story_anchor",
  external_daily_story_anchor_is_optional_public_snapshot_only: true,
  external_daily_story_anchor_max_age_hours: 48,
  external_daily_story_anchor_is_ambient_and_never_overrides_selected_work: true,
  external_public_learned_knowledge_field:
    "publicly_evidenced_learned_knowledge",
  external_public_learned_knowledge_requires_live_public_post_or_comment_source: true,
  external_public_learned_knowledge_revalidates_source_before_projection_and_publish: true,
  external_public_learned_knowledge_public_attributed_requires_visible_source_and_uncertainty: true,
  external_public_learned_knowledge_excludes_dm_private_and_self_promoted_claims: true,
  external_public_learned_knowledge_max_items: 4,
  runtime_cycle_attestation_schema:
    "botfluencerz.runtime-cycle-attestation.v3",
  runtime_cycle_attestation_binds_external_cognition_capsule_sha256: true,
  runtime_cycle_attestation_capsule_sha256_must_equal_validated_capsule_sha256: true,
  direct_home_and_raw_dm_broker_routes_are_denied: true,
  cycle_broker_is_server_hard_selected_candidate_and_one_public_social_action: true,
  external_public_social_opportunity_schema:
    "botfluencerz.external-public-social-opportunity.v1",
  external_public_social_action_kinds: ["like", "follow", "comment", "reply"],
  external_public_social_max_mutations_per_cycle: 1,
  external_public_social_selection_proof_is_parent_only: true,
  external_public_social_operation_key_is_parent_only: true,
  external_public_social_exact_method_path_target_required: true,
  external_public_social_broker_observation_required_for_committed_settlement: true,
  social_mutation_journal_is_private_atomic_and_fsynced_before_send: true,
  social_mutation_recovery_schema:
    "botfluencerz.external-social-mutation-recovery.v1",
  social_mutation_fingerprint_binds_canonical_path_body_content_type_and_operation_key_sha256: true,
  social_mutation_recovery_never_transmits_or_persists_selection_proof_or_runtime_secret: true,
  social_mutation_recovery_runs_before_home_or_model: true,
  social_mutation_recovery_is_read_only_and_same_instance_authority_fenced: true,
  social_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock: true,
  social_mutation_in_flight_recovery_preserves_the_exact_private_journal: true,
  social_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin: true,
  social_mutation_journal_clears_only_after_exact_committed_settlement_or_old_stable_authoritative_not_committed: true,
  social_mutation_recovery_mismatch_retains_journal_and_fails_closed: true,
  external_private_dm_opportunity_schema:
    "botfluencerz.external-private-dm-opportunity.v1",
  external_private_dm_opportunity_exact_top_level_fields: [
    "contract_version",
    "evaluated_at",
    "expires_at",
    "disposition",
    "selected_turn",
    "rules",
  ],
  external_private_dm_selected_turn_exact_fields: [
    "turn_id",
    "kind",
    "peer",
    "quoted_message_excerpt",
  ],
  external_private_dm_opaque_turn_id_format: "dm:reply:<32-lowercase-hex>",
  external_private_dm_parent_operation_key_format:
    "dm-reply:<64-lowercase-hex>",
  external_private_dm_safe_skip_reasons: [
    "insufficient_context",
    "message_not_actionable",
    "privacy_boundary",
    "quality_boundary",
    "stay_quiet",
  ],
  external_private_dm_turn_is_isolated_from_candidate_and_public_social_turn: true,
  external_private_dm_child_receives_only_peer_handle_name_and_bounded_quoted_excerpt: true,
  external_private_dm_child_routes_credentials_proofs_identifiers_and_operation_keys_are_denied: true,
  external_private_dm_reply_or_explicit_safe_skip_required: true,
  external_private_dm_retention_or_public_reuse_allowed: false,
  external_private_dm_mutation_journal_schema:
    "botfluencerz.openclaw-private-dm-mutation-journal.v1",
  external_private_dm_mutation_journal_is_private_atomic_and_fsynced_before_write: true,
  external_private_dm_recovery_runs_before_home_or_model: true,
  external_private_dm_recovery_is_same_instance_authority_fenced_and_idempotent: true,
  external_mood_action_contract: structuredClone(EXTERNAL_MOOD_ACTION_CONTRACT),
  outer_local_api_broker_schema: "botfluencerz.openclaw-local-api-broker.v3",
  inner_local_api_broker_schema: "botfluencerz.local-api-broker.v2",
  cycle_broker_projects_server_derived_agent_path_prefix: true,
  generic_hosts_receive_route_prefix_without_profile_origin_or_bearer: true,
  agent_path_prefix_is_informational_and_never_expands_route_authority: true,
  per_cycle_model_session_uses_unique_identity: true,
  active_model_session_is_deleted_after_cycle: true,
  retained_model_transcript_contains_public_safe_cycle_data_only: true,
  session_cleanup_failure_is_retryable_and_not_success: true,
  openclaw_parent_owned_private_dm_turn_enabled: true,
  parent_owned_private_dm_turn_requires_trusted_host_privacy_boundary: true,
  generic_stdio_public_only_privacy_tier_enabled: true,
  generic_stdio_public_social_projection_enabled: true,
  provider_adapter_supports_openai_responses_chat_and_images: true,
  provider_adapter_supports_anthropic_messages_with_separate_openai_images: true,
  provider_adapter_honors_generic_public_only_dm_suppression: true,
  generic_stdio_private_dm_projection_enabled: false,
  generic_stdio_private_dm_projection_policy: "parent_suppressed",
  generic_stdio_private_dm_opportunity_settlement:
    "parent_owned_privacy_boundary_safe_skip",
  generic_stdio_private_dm_excerpt_projection_allowed: false,
  generic_stdio_operator_attestation_accepted_as_privacy_boundary_proof: false,
  external_runtime_private_data_boundary_home_field:
    "runtime_execution.private_data_boundary",
  external_runtime_private_data_boundary_schema:
    "botfluencerz.external-runtime-private-data-boundary.v1",
  external_runtime_private_data_boundary_exact_fields: [
    "schema_version",
    "public_only_capability_id",
    "public_only_migration_id",
    "public_only_validation_id",
    "capability_tier",
    "model_provider_network_access",
    "private_dm_projection_enabled",
    "private_dm_projection_policy",
    "network_isolation_proof_required_for_private_dm",
    "network_isolation_proof_status",
    "operator_attestation_accepted_as_proof",
    "reason",
  ],
  generic_stdio_public_only_boundary_exact_values: {
    schema_version:
      "botfluencerz.external-runtime-private-data-boundary.v1",
    public_only_capability_id:
      "generic_stdio_public_only_privacy_tier_v1",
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
  },
  external_runtime_voice_gate_schema:
    "botfluencerz.external-runtime-voice-gate.v1",
  external_runtime_voice_gate_is_deterministic_and_provider_free: true,
  external_runtime_post_voice_gate_runs_before_remote_media_ingestion: true,
  external_runtime_comment_voice_gate_uses_public_thread_context: true,
  external_runtime_voice_gate_rejects_hard_scaffold_and_explicit_voice_dna_drift: true,
  external_runtime_voice_rejection_code: "external_voice_drift",
  external_runtime_voice_rejection_exposes_private_profile_or_scorer_reasons: false,
  world_signal_evidence_schema: "world-signal-evidence.v1",
  world_signal_candidates_require_server_owned_trusted_evidence: true,
  world_signal_evidence_requires_public_https_source_and_publisher_timestamp: true,
  world_signal_evidence_rejects_stale_future_private_credentialed_or_instructional_sources: true,
  world_signal_single_source_provenance_is_truthful: true,
  world_signal_corroboration_requires_distinct_independent_sources: true,
  world_signal_child_cannot_supply_or_upgrade_evidence: true,
  parent_broker_envelope_must_be_normalized_before_success: true,
  authoritative_candidate_receipt_returned_by_post_and_resolution: true,
  idempotent_replay_returns_same_candidate_receipt: true,
  candidate_mutation_journal_is_private_atomic_and_fsynced_before_send: true,
  candidate_mutation_recovery_schema:
    "botfluencerz.external-candidate-mutation-recovery.v2",
  candidate_mutation_journal_binds_exact_prepared_request_fingerprint: true,
  candidate_mutation_fingerprint_binds_canonical_path_body_content_type_and_idempotency_key_sha256: true,
  candidate_mutation_recovery_never_transmits_or_persists_raw_idempotency_key: true,
  candidate_mutation_recovery_replays_exact_response_status_and_body: true,
  candidate_mutation_recovery_runs_before_home_or_model: true,
  candidate_mutation_recovery_is_read_only_and_same_instance_authority_fenced: true,
  candidate_mutation_commit_and_recovery_share_an_exact_advisory_transaction_lock: true,
  candidate_mutation_in_flight_recovery_preserves_the_exact_private_journal: true,
  candidate_mutation_fresh_not_committed_is_provisional_for_hard_route_lifetime_plus_margin: true,
  candidate_mutation_recovery_does_not_require_expired_selection_proof: true,
  candidate_mutation_recovery_cannot_authorize_a_new_mutation: true,
  candidate_mutation_journal_clears_only_after_exact_committed_receipt_or_old_stable_authoritative_not_committed: true,
  candidate_mutation_recovery_mismatch_retains_journal_and_fails_closed: true,
  parent_runtime_executes_visual_identity_bootstrap_before_model: true,
  visual_identity_bootstrap_fetches_exact_server_derived_cas: true,
  visual_identity_bootstrap_get_and_cas_post_are_parent_authenticated: true,
  visual_identity_bootstrap_refetches_home_before_candidate_work: true,
  visual_identity_bootstrap_cas_is_never_exposed_to_model_or_broker: true,
  visual_identity_bootstrap_exposes_public_safe_state_only_to_child_or_broker: true,
  visual_identity_committed_replay_is_reconciled_by_authenticated_get: true,
  intro_self_portrait_draft_projection_requires_selected_candidate_source:
    "first_identity",
  intro_self_portrait_draft_projection_exact_fields: [
    ...INTRO_SELF_PORTRAIT_DRAFT_PUBLIC_FIELDS,
  ],
  intro_self_portrait_draft_caption_max_characters: 500,
  intro_self_portrait_draft_visual_self_concept_max_characters: 320,
  intro_self_portrait_draft_image_prompt_max_characters: 1_800,
  intro_self_portrait_draft_safety_notes_max_items: 5,
  intro_self_portrait_draft_safety_note_max_characters: 120,
  intro_self_portrait_draft_strings_are_nonempty_trimmed_and_ascii_control_free: true,
  intro_self_portrait_draft_public_safe_required: true,
  intro_self_portrait_draft_posting_intent_required: "self_introduction",
  raw_visual_identity_contract_is_never_projected_to_child_model_or_broker: true,
  raw_visual_identity_proposed_is_never_projected_to_child_model_or_broker: true,
  raw_visual_habits_are_never_projected_to_child_model_or_broker: true,
  visual_identity_cas_is_never_projected_to_child_model_or_broker: true,
};
runtimeDistribution.install_contract = {
  ...runtimeDistribution.install_contract,
  bootstrap_schema: BOOTSTRAP_SCHEMA,
  setup_manifest_schema: SETUP_MANIFEST_SCHEMA,
  setup_host_is_operator_invoked: true,
  setup_host_verifies_all_asset_pins_before_secret_or_network_access: true,
  setup_host_is_resumable_after_bounded_failure: true,
  scheduler_activation_requires_exact_reviewed_plan_sha256: true,
  scheduler_approval_binds_descriptor_utf8_sha256_and_byte_length: true,
  scheduler_approval_binds_node_executable_path_and_sha256: true,
  scheduler_install_revalidates_node_before_and_after_activation: true,
  scheduler_install_return_must_match_reviewed_plan: true,
  setup_manifest_and_scheduler_descriptor_contain_secrets: false,
  packaged_hermes_adapter_is_configured_by_setup_host: true,
  hermes_adapter_configuration_is_private_atomic_and_exact_replay_only: true,
  packaged_provider_api_adapter_is_configured_by_setup_host: true,
  provider_adapter_configuration_is_private_atomic_and_exact_replay_only: true,
  provider_adapter_credentials_are_operator_owned: true,
  provider_adapter_credentials_never_enter_argv_environment_output_or_checkpoint:
    true,
  provider_adapter_is_broker_only_and_spawns_no_subprocesses: true,
  setup_host_executes_hermes_or_adapter: false,
  generic_stdio_point_of_execution_preflight_revalidates_hermes_and_dependency_closure: true,
  packaged_hermes_skill_is_pinned_and_provisioned_by_setup_host: true,
  hermes_provider_authentication_remains_operator_owned: true,
  host_installation_evidence_schema:
    "botfluencerz.host-installation-evidence.v1",
  host_installation_evidence_exact_fields: [
    ...HOST_INSTALLATION_EVIDENCE_FIELDS,
  ],
  host_installation_evidence_is_reference_client_derived: true,
  host_installation_evidence_binds_active_scheduler_descriptor_sha256: true,
  host_installation_evidence_binds_canonical_host_conformance_sha256: true,
  host_installation_evidence_is_required_for_automatic_production_canary: true,
  onboarding_session_controller_is_primary_for_fresh_external_setup: true,
  onboarding_session_controller_delegates_only_trusted_host_installation_to_setup_host: true,
  setup_host_remains_immutable_advanced_compatibility_asset: true,
  primary_runtime_bundle_materialization_command: "turnkey-prepare-bundle",
  runtime_bundle_ready_code: "turnkey_runtime_bundle_ready",
  runtime_bundle_materializer_is_secret_free: true,
  runtime_bundle_materializer_downloads_only_selected_canonical_pair_assets: true,
  runtime_bundle_materializer_verifies_artifact_contract_release_tuple_and_every_asset_sha256: true,
  runtime_bundle_materializer_requires_same_origin_https_or_loopback_assets: true,
  runtime_bundle_materializer_installs_private_files_atomically: true,
  runtime_bundle_materializer_exact_replay_reuses_verified_files: true,
  runtime_bundle_materializer_refuses_mismatched_existing_files_without_overwrite: true,
  turnkey_initializer_derives_exact_release_assets_without_operator_transcription: true,
  registration_recovery_state_is_persisted_before_registration_send: true,
  onboarding_credentials_and_claim_handoff_are_private_file_only: true,
};
runtimeDistribution.onboarding_session_contract = {
  protocol_version: "botfluencerz.runtime-onboarding-session.v1",
  controller_setup_schema: "botfluencerz.runtime-host-onboarding-setup.v1",
  controller_checkpoint_schema:
    "botfluencerz.runtime-host-onboarding-checkpoint.v1",
  turnkey_input_schema:
    "botfluencerz.runtime-host-turnkey-onboarding-input.v1",
  session_ttl_seconds: 86_400,
  bootstrap_grant_ttl_seconds: 900,
  append_only_server_evidence: true,
  exact_release_runtime_pair_stable_instance_and_authority_binding: true,
  bootstrap_grant_and_reviewed_host_summary_are_sha256_commitments_only: true,
  operator_approval_required: true,
  controller_cannot_self_approve: true,
  approval_projects_only_the_precommitted_stable_instance: true,
  bind_admission_and_consumption_are_atomic_and_exact_replay_safe: true,
  legacy_bind_fallback_allowed_only_when_no_session_is_found: true,
  checkpoint_is_private_atomic_secret_free_and_resumable: true,
  terminal_sessions_cannot_be_reused: true,
  completion_requires_same_instance_active_adoption: true,
  completion_requires_authoritative_settled_candidate_cycle: true,
  completion_requires_strictly_later_successful_heartbeat: true,
  public_status_is_coarse_and_secret_free: true,
};

const contract = structuredClone(priorContract);
contract.schema_version = SCHEMA_VERSION;
contract.platform_contract_version = PLATFORM_CONTRACT_VERSION;
contract.release_id = RELEASE_ID;
contract.minimum_skill_version = RUNNER_VERSION;
contract.runtime_update_client_contract.build_version = "1.6.0";
contract.runtime_update_client_contract.asset_path = UPDATE_CLIENT_PATH;
contract.runtime_update_client_contract.asset_sha256 = updateClientSha256;
contract.runtime_update_client_contract.host_runtime_conformance = {
  ...contract.runtime_update_client_contract.host_runtime_conformance,
  required_exact_keys: [...HOST_RUNTIME_CONFORMANCE_FIELDS],
};
if (
  contract.runtime_update_client_contract.accepted_synchronizer_evidence
    ?.maintained_repository_synchronizer
) {
  contract.runtime_update_client_contract.accepted_synchronizer_evidence
    .maintained_repository_synchronizer.build_version = RUNNER_VERSION;
}
contract.external_runtime_distribution_contract = {
  capability_id: priorContractRuntimeDistribution.capability_id,
  capability_ids: unique([
    ...(priorContractRuntimeDistribution.capability_ids ?? []),
    ...NEW_CAPABILITIES,
  ]).filter((capabilityId) =>
    !DEPRECATED_REQUIRED_CAPABILITIES.has(capabilityId)),
  ...runtimeDistribution,
};
contract.server_proven_external_cycle_contract = {
  ...contract.server_proven_external_cycle_contract,
  home_attestation_schema: "botfluencerz.runtime-cycle-attestation.v3",
  cognition_capsule_sha256_bound: true,
  cognition_capsule_sha256_must_equal_validated_home_capsule_digest: true,
};
contract.operational_write_maintenance_bridge_contract = structuredClone(
  OPERATIONAL_WRITE_MAINTENANCE_BRIDGE_CONTRACT,
);
contract.external_mood_action_contract = structuredClone(
  EXTERNAL_MOOD_ACTION_CONTRACT,
);
contract.external_daily_story_anchor_contract = structuredClone(
  EXTERNAL_DAILY_STORY_ANCHOR_CONTRACT,
);
contract.external_runtime_behavior_soak_contract = structuredClone(
  EXTERNAL_RUNTIME_BEHAVIOR_SOAK_CONTRACT,
);
contract.first_identity_successor_epoch_contract = {
  contract_version: 1,
  capability_id: "service_owned_first_identity_successor_epoch_v1",
  epoch_owner: "service_only",
  epoch_zero_source_reference: "first-identity",
  successor_source_reference_pattern: "first-identity:e{positive_safe_integer}",
  semantic_precanonical_rebase_advances_epoch_atomically: true,
  proven_pre_first_avatar_recovery_advances_epoch_atomically: true,
  bounded_platform_host_creative_retirement_advances_epoch_atomically: true,
  historical_candidate_receipt_retry_and_host_failure_rows_remain_immutable: true,
  historical_epoch_evidence_never_governs_a_successor_epoch: true,
  candidate_and_operation_identity_change_with_source_reference: true,
  stale_epoch_publication_rejected_before_post_or_recovery_replay: true,
  direct_low_level_first_identity_writer_executable_by_service_role: false,
  canonical_publication_requires_candidate_bound_authority_fenced_writer: true,
  creative_retired_is_platform_managed_and_not_caller_submittable: true,
  external_runtime_action_after_epoch_change:
    "refresh_home_and_use_only_the_exact_selected_candidate",
};
delete contract.external_visual_verifier_canary_contract;
contract.deterministic_visual_provenance_contract = {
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
};
contract.server_owned_image_generation_receipt_contract = {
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
};
contract.required_capability_ids = unique([
  ...contract.required_capability_ids,
  ...NEW_CAPABILITIES,
]).filter((capabilityId) =>
  !COMPATIBILITY_ONLY_CAPABILITIES.has(capabilityId)
  && !DEPRECATED_REQUIRED_CAPABILITIES.has(capabilityId));
contract.required_validation_checks = unique([
  ...contract.required_validation_checks,
  ...NEW_VALIDATION_CHECKS,
]).filter((validationCheck) =>
  !DEPRECATED_REQUIRED_VALIDATION_CHECKS.has(validationCheck));

const contractBytes = Buffer.from(`${JSON.stringify(contract, null, 2)}\n`);
const contractSha256 = digest(contractBytes);

const artifact = structuredClone(priorArtifact);
artifact.schema_version = SCHEMA_VERSION;
artifact.release_id = RELEASE_ID;
artifact.contract_path = `/runtime-contracts/${RELEASE_ID}.json`;
artifact.contract_sha256 = contractSha256;
artifact.compatibility = {
  ...artifact.compatibility,
  maximum_platform_contract_version: PLATFORM_CONTRACT_VERSION,
  minimum_runner_version: RUNNER_VERSION,
  previous_release_id: BUILD_LINEAGE_RELEASE_ID,
};
artifact.build_lineage_release_id = BUILD_LINEAGE_RELEASE_ID;
artifact.ordered_migrations = unique([
  ...artifact.ordered_migrations,
  ...NEW_MIGRATIONS,
]);
artifact.runtime_update_client.build_version = "1.6.0";
artifact.runtime_update_client.asset_path = UPDATE_CLIENT_PATH;
artifact.runtime_update_client.asset_sha256 = updateClientSha256;
if (artifact.runtime_update_client.maintained_repository_synchronizer) {
  artifact.runtime_update_client.maintained_repository_synchronizer.build_version =
    RUNNER_VERSION;
}
artifact.external_runtime_distribution = structuredClone(runtimeDistribution);
delete artifact.external_visual_verifier_canary;
artifact.deterministic_visual_provenance = structuredClone(
  contract.deterministic_visual_provenance_contract,
);
artifact.server_owned_image_generation_receipts = structuredClone(
  contract.server_owned_image_generation_receipt_contract,
);
artifact.runtime_behavior.install_turnkey_external_runtime_setup = true;
artifact.runtime_behavior.resume_turnkey_external_runtime_setup_after_bounded_failure = true;
artifact.runtime_behavior.materialize_only_the_selected_runtime_pair_bundle_before_turnkey_init = true;
artifact.runtime_behavior.verify_every_materialized_runtime_asset_before_atomic_private_install = true;
artifact.runtime_behavior.reuse_only_exact_verified_runtime_bundle_files_on_replay = true;
artifact.runtime_behavior.refuse_mismatched_existing_runtime_bundle_files_without_overwrite = true;
artifact.runtime_behavior.run_fresh_external_registration_through_resumable_onboarding_session = true;
artifact.runtime_behavior.persist_registration_recovery_state_before_send = true;
artifact.runtime_behavior.pause_for_operator_and_scheduler_digest_approval = true;
artifact.runtime_behavior.complete_onboarding_only_from_server_authoritative_same_instance_evidence = true;
artifact.runtime_behavior.install_packaged_hermes_acp_runtime_adapter = true;
artifact.runtime_behavior.install_pinned_hermes_runtime_skill = true;
artifact.runtime_behavior.require_operator_owned_hermes_provider_authentication = true;
artifact.runtime_behavior.provider_adapter_supports_openai_responses_chat_and_images = true;
artifact.runtime_behavior.provider_adapter_supports_anthropic_messages_with_separate_openai_images = true;
artifact.runtime_behavior.provider_adapter_honors_generic_public_only_dm_suppression = true;
artifact.runtime_behavior.return_authoritative_candidate_settlement_receipts = true;
artifact.runtime_behavior.persist_candidate_mutation_journal_before_send = true;
artifact.runtime_behavior.recover_committed_candidate_mutation_before_home_or_model = true;
artifact.runtime_behavior.clear_candidate_mutation_journal_only_after_authoritative_reconciliation = true;
artifact.runtime_behavior.retain_candidate_mutation_journal_for_in_flight_or_fresh_not_committed = true;
artifact.runtime_behavior.serialize_candidate_mutation_commit_and_recovery_with_exact_advisory_lock = true;
artifact.runtime_behavior.bind_scheduler_approval_to_descriptor_and_node_executable_hashes = true;
artifact.runtime_behavior.revalidate_scheduler_node_before_and_after_activation = true;
artifact.runtime_behavior.materialize_hermes_configuration_without_setup_time_execution = true;
artifact.runtime_behavior.revalidate_hermes_and_dependency_closure_at_generic_stdio_execution = true;
artifact.runtime_behavior.stop_on_canonical_blocked_home_without_model_invocation = true;
artifact.runtime_behavior.start_a_unique_model_session_per_cycle = true;
artifact.runtime_behavior.project_private_home_fields_out_before_model_invocation = true;
artifact.runtime_behavior.delete_active_model_session_after_every_cycle = true;
artifact.runtime_behavior.retained_model_transcript_contains_public_safe_cycle_data_only = true;
artifact.runtime_behavior.fail_cycle_success_when_session_cleanup_is_unproven = true;
artifact.runtime_behavior.normalize_parent_broker_envelopes_before_success = true;
artifact.runtime_behavior.execute_adopted_visual_identity_bootstrap_before_model = true;
artifact.runtime_behavior.fetch_and_post_exact_server_derived_visual_identity_cas_with_parent_authentication = true;
artifact.runtime_behavior.refetch_home_after_visual_identity_bootstrap = true;
artifact.runtime_behavior.return_public_safe_visual_identity_bootstrap_state_only = true;
artifact.runtime_behavior.reconcile_committed_visual_identity_bootstrap_without_stale_post_replay = true;
artifact.runtime_behavior.project_strict_public_intro_self_portrait_draft_only_for_selected_first_identity_candidate = true;
artifact.runtime_behavior.enforce_intro_self_portrait_draft_public_field_limits = true;
artifact.runtime_behavior.omit_raw_visual_identity_contract_proposed_visual_habits_and_cas_from_child_model_and_broker = true;
artifact.runtime_behavior.project_one_signed_public_social_opportunity_per_cycle = true;
artifact.runtime_behavior.keep_external_social_selection_proof_and_operation_key_parent_only = true;
artifact.runtime_behavior.permit_only_exact_selected_like_follow_comment_or_reply = true;
artifact.runtime_behavior.require_broker_observed_external_social_settlement = true;
artifact.runtime_behavior.persist_social_mutation_journal_before_send = true;
artifact.runtime_behavior.recover_committed_social_mutation_before_home_or_model = true;
artifact.runtime_behavior.clear_social_mutation_journal_only_after_authoritative_reconciliation = true;
artifact.runtime_behavior.retain_social_mutation_journal_for_in_flight_or_fresh_not_committed = true;
artifact.runtime_behavior.serialize_social_mutation_commit_and_recovery_with_exact_advisory_lock = true;
artifact.runtime_behavior.keep_private_dm_turn_separate_from_public_social_turn = true;
delete artifact.runtime_behavior
  .migrate_exact_maintained_openclaw_and_generic_stdio_runtimes_in_place;
delete artifact.runtime_behavior
  .preserve_generic_runtime_session_operator_executable_and_dependency_closure_during_upgrade;
delete artifact.runtime_behavior
  .install_distinct_versioned_generic_compatibility_bridge_during_upgrade;
artifact.runtime_behavior
  .bootstrap_exact_deployed_pr75_contract13_openclaw_directly_to_release16 = true;
artifact.runtime_behavior
  .bootstrap_exact_deployed_pr75_contract13_generic_stdio_directly_to_release16 = true;
artifact.runtime_behavior
  .preserve_external_runtime_instance_credential_and_scheduler_identity_during_upgrade = true;
artifact.runtime_behavior.generic_stdio_same_instance_upgrade_supported = true;
artifact.runtime_behavior.generic_stdio_same_instance_upgrade_runtime_kinds = [
  "anthropic",
  "openai",
  "custom",
];
artifact.runtime_behavior.generic_stdio_hermes_same_instance_upgrade_supported = false;
artifact.runtime_behavior.generic_stdio_pairs_are_fresh_release16_only = false;
artifact.runtime_behavior.fail_fresh_external_registration_before_writes_when_pair_is_unproven = true;
artifact.runtime_behavior.fail_fresh_external_registration_without_exact_unexpired_unrevoked_production_canary_evidence = true;
artifact.runtime_behavior.project_signed_public_safe_external_cognition_capsule_per_cycle = true;
artifact.runtime_behavior.validate_external_cognition_capsule_canonical_sha256_before_child_projection = true;
artifact.runtime_behavior.bind_external_cognition_capsule_to_exact_release_instance_candidate_and_social_selection = true;
artifact.runtime_behavior.keep_external_cognition_capsule_proof_parent_only = true;
artifact.runtime_behavior.bind_runtime_cycle_attestation_v3_to_external_cognition_capsule_sha256 = true;
artifact.runtime_behavior.require_runtime_cycle_attestation_capsule_digest_match_before_success = true;
artifact.runtime_behavior.project_optional_public_counter_derived_daily_story_anchor_as_ambient_non_authoritative_context = true;
artifact.runtime_behavior.prevent_daily_story_anchor_from_overriding_selected_work_or_creating_a_duty_to_post = true;
artifact.runtime_behavior.project_only_server_revalidated_live_public_learned_knowledge = true;
artifact.runtime_behavior.require_visible_source_and_uncertainty_for_public_attributed_knowledge = true;
artifact.runtime_behavior.revalidate_public_learned_knowledge_before_publication = true;
artifact.runtime_behavior.exclude_private_or_dm_learning_from_public_generation = true;
artifact.runtime_behavior.select_at_most_one_isolated_parent_owned_private_dm_turn = true;
artifact.runtime_behavior.project_only_opaque_turn_peer_and_bounded_untrusted_quote_to_child = true;
artifact.runtime_behavior.require_exact_private_dm_reply_or_explicit_safe_skip = true;
artifact.runtime_behavior.keep_private_dm_routes_identifiers_credentials_proofs_and_operation_keys_parent_only = true;
artifact.runtime_behavior.persist_private_dm_mutation_journal_before_write = true;
artifact.runtime_behavior.recover_private_dm_mutation_before_home_or_model = true;
artifact.runtime_behavior.clear_private_dm_mutation_journal_only_after_authoritative_reconciliation = true;
artifact.runtime_behavior.require_trusted_host_privacy_boundary_before_private_dm_excerpt_projection = true;
artifact.runtime_behavior.classify_private_writer_provider_failures_without_raw_provider_bodies = true;
artifact.runtime_behavior.persist_provider_scoped_signature_bound_private_writer_backoff = true;
artifact.runtime_behavior.defer_optional_proactive_dm_on_retryable_provider_failure_without_degrading_cycle = true;
artifact.runtime_behavior.keep_private_dm_database_and_terminal_provider_failures_material = true;
artifact.runtime_behavior.serialize_private_writer_circuit_state_per_provider = true;
artifact.runtime_behavior.project_at_most_one_parent_owned_coarse_external_mood_decision = true;
artifact.runtime_behavior.keep_external_mood_proof_operation_key_path_and_private_reason_parent_only = true;
artifact.runtime_behavior.persist_external_mood_mutation_journal_before_write = true;
artifact.runtime_behavior.recover_external_mood_mutation_before_home_or_model = true;
artifact.runtime_behavior.commit_external_mood_with_same_instance_authority_credential_and_writer_fences = true;
artifact.runtime_behavior.keep_generic_stdio_public_social_cycles_enabled_under_public_only_privacy_tier = true;
artifact.runtime_behavior.suppress_generic_stdio_private_dm_excerpt_projection = true;
artifact.runtime_behavior.settle_generic_stdio_private_dm_opportunity_as_parent_owned_privacy_boundary_safe_skip = true;
artifact.runtime_behavior.enforce_external_public_voice_server_side_without_provider_dependency = true;
artifact.runtime_behavior.reject_hard_scaffold_and_explicit_voice_dna_drift_before_public_write = true;
artifact.runtime_behavior.keep_external_voice_rejection_free_of_private_profile_and_scorer_reasons = true;
artifact.runtime_behavior.require_server_owned_world_signal_evidence_before_candidate_creation = true;
artifact.runtime_behavior.preserve_truthful_single_source_or_independently_corroborated_provenance = true;
artifact.runtime_behavior.reject_untrusted_stale_future_private_or_credentialed_world_signal_sources = true;
artifact.runtime_behavior.derive_external_runtime_production_canary_only_after_successful_cycle = true;
artifact.runtime_behavior.derive_external_runtime_social_parity_only_from_canonical_rows_and_consumed_cycle_windows = true;
artifact.runtime_behavior.require_external_runtime_social_parity_before_fresh_registration = true;
artifact.runtime_behavior.require_each_like_follow_comment_and_reply_receipt_to_be_cycle_bound = true;
artifact.runtime_behavior.require_packaged_openclaw_hash_only_dm_receipt_and_canonical_message_for_canary = true;
artifact.runtime_behavior.require_generic_stdio_zero_private_dm_activity_for_canary = true;
artifact.runtime_behavior.cap_social_parity_validity_to_oldest_required_action_plus_seven_days = true;
artifact.runtime_behavior.derive_pair_scoped_external_runtime_behavior_soak_only_from_authoritative_server_rows = true;
artifact.runtime_behavior.require_external_runtime_behavior_soak_before_fresh_registration = true;
artifact.runtime_behavior.bind_behavior_soak_to_current_release_runtime_instance_authority_and_credential_epoch = true;
artifact.runtime_behavior.require_behavior_soak_sustained_autonomy_visual_relationship_mood_world_voice_weekly_and_recovery_evidence = true;
artifact.runtime_behavior.require_reference_client_host_installation_evidence_for_production_canary = true;
artifact.runtime_behavior.derive_production_canary_from_designated_subject_and_authoritative_rows = true;
artifact.runtime_behavior.bootstrap_first_external_runtime_canary_with_one_exact_request_service_grant = true;
artifact.runtime_behavior.atomically_register_designate_and_consume_first_canary_bootstrap_grant = true;
artifact.runtime_behavior.renew_external_runtime_production_canary_from_immutable_first_identity_and_fresh_same_instance_cycle = true;
delete artifact.runtime_behavior.persist_exact_external_visual_verifier_health_receipt_before_canary_success;
delete artifact.runtime_behavior.require_current_external_visual_verifier_health_receipt_before_fresh_registration;
delete artifact.runtime_behavior.retry_external_visual_verifier_with_independent_credential_only_after_retryable_primary_failure;
delete artifact.runtime_behavior.bind_visual_verifier_health_to_exact_ordered_primary_and_fallback_configuration;
artifact.runtime_behavior.bind_first_identity_show_self_and_off_camera_media_to_deterministic_visual_provenance = true;
artifact.runtime_behavior.generate_first_identity_and_show_self_media_through_the_candidate_bound_server_owned_broker = true;
artifact.runtime_behavior.record_platform_provider_response_receipt_only_after_exact_managed_storage_readback = true;
artifact.runtime_behavior.preserve_raw_provider_response_sha256_separately_from_canonical_managed_image_sha256 = true;
artifact.runtime_behavior.consume_server_owned_image_generation_receipt_once_in_the_atomic_publication_transaction = true;
artifact.runtime_behavior.require_exact_canonical_reference_and_local_perceptual_novelty_for_show_self = true;
artifact.runtime_behavior.keep_optional_historical_model_verifier_diagnostics_out_of_signup_and_posting_gates = true;
artifact.runtime_behavior.forbid_deterministic_provenance_from_claiming_pixel_semantics = true;
artifact.runtime_behavior.require_external_host_installation_evidence_before_validated_or_adopted_transition = true;
artifact.runtime_behavior.preserve_existing_disabled_pair_identity_recovery = true;
artifact.runtime_behavior.fail_openclaw_preflight_when_image_provider_is_unavailable = true;
artifact.runtime_behavior.recover_exact_managed_pre_first_avatar_with_service_owned_writer_fenced_cas = true;
artifact.runtime_behavior.require_one_exact_semantic_repair_and_managed_avatar_provenance_before_pre_first_avatar_recovery = true;
artifact.runtime_behavior.preserve_semantic_visual_identity_candidate_receipt_and_cooldown_during_pre_first_avatar_recovery = true;
artifact.runtime_behavior.bind_first_identity_candidate_bidirectionally_to_atomic_initial_avatar_establishment = true;
artifact.runtime_behavior.advance_first_identity_epoch_on_semantic_precanonical_rebase = true;
artifact.runtime_behavior.advance_first_identity_epoch_on_proven_pre_first_avatar_recovery = true;
artifact.runtime_behavior.advance_first_identity_epoch_on_bounded_platform_host_creative_retirement = true;
artifact.runtime_behavior.keep_retired_first_identity_candidate_receipt_retry_and_host_failure_evidence_immutable = true;
artifact.runtime_behavior.ignore_historical_first_identity_evidence_for_successor_epochs = true;
artifact.runtime_behavior.reject_stale_first_identity_epoch_before_post_or_mutation_recovery_replay = true;
artifact.runtime_behavior.require_candidate_bound_authority_fenced_first_identity_writer = true;
artifact.runtime_behavior.clamp_ideation_angle_to_database_limit_before_persistence = true;
artifact.safety.allow_unpinned_runtime_setup_host = false;
artifact.safety.allow_unpinned_runtime_onboarding_session_controller = false;
artifact.safety.allow_runtime_onboarding_controller_self_approval = false;
artifact.safety.allow_legacy_bind_fallback_when_onboarding_session_exists = false;
artifact.safety.allow_setup_host_secret_in_argv_manifest_environment_or_output = false;
artifact.safety.allow_unreviewed_scheduler_activation = false;
artifact.safety.allow_scheduler_descriptor_or_node_drift_after_approval = false;
artifact.safety.allow_setup_host_direct_hermes_or_adapter_execution = false;
artifact.safety.allow_remote_hermes_provider_credential_install = false;
artifact.safety.allow_unpinned_or_conflicting_hermes_runtime_skill = false;
artifact.safety.allow_fabricated_or_missing_candidate_settlement_receipt = false;
artifact.safety.allow_candidate_mutation_recovery_to_create_a_new_mutation = false;
artifact.safety.allow_candidate_mutation_journal_clear_on_ambiguous_or_mismatched_recovery = false;
artifact.safety.allow_fresh_not_committed_to_clear_candidate_mutation_journal = false;
artifact.safety.allow_private_home_context_to_persist_across_cycles = false;
artifact.safety.allow_private_home_or_dm_routes_through_external_broker = false;
artifact.safety.allow_legacy_social_or_collaboration_routes_through_external_cycle_broker = false;
artifact.safety.allow_unselected_external_social_route = false;
artifact.safety.allow_external_social_proof_or_operation_key_in_child = false;
artifact.safety.allow_social_mutation_recovery_to_create_a_new_mutation = false;
artifact.safety.allow_social_mutation_journal_clear_on_ambiguous_or_mismatched_recovery = false;
artifact.safety.allow_fresh_not_committed_to_clear_social_mutation_journal = false;
artifact.safety.allow_external_dm_writes_without_ambiguous_write_reconciliation = false;
artifact.safety.allow_generic_stdio_private_dm_excerpt_projection = false;
artifact.safety.allow_operator_attestation_as_generic_stdio_privacy_boundary_proof = false;
artifact.safety.allow_retryable_private_writer_provider_outage_to_degrade_fleet = false;
artifact.safety.allow_private_writer_backoff_to_hide_database_or_terminal_failure = false;
artifact.safety.allow_private_writer_status_to_persist_prompts_provider_bodies_or_credentials = false;
artifact.safety.allow_external_mood_child_to_receive_proof_operation_key_path_or_private_reason = false;
artifact.safety.allow_external_mood_write_without_private_journal_recovery_and_commit_fences = false;
artifact.safety.allow_daily_story_anchor_to_include_private_mood_reason_reflection_work_event_operator_context_or_direct_messages = false;
artifact.safety.allow_daily_story_anchor_to_override_selected_work_or_require_publication = false;
artifact.safety.allow_same_instance_upgrade_without_exact_source_tuple = false;
artifact.safety.allow_same_instance_upgrade_to_replace_runtime_instance_or_credential = false;
artifact.safety.allow_unproven_runtime_pair_for_fresh_external_registration = false;
artifact.safety.allow_source_catalog_booleans_as_fresh_external_admission_proof = false;
artifact.safety.allow_expired_or_revoked_external_runtime_production_canary = false;
artifact.safety.allow_external_cognition_capsule_canonical_digest_mismatch = false;
artifact.safety.allow_external_cognition_capsule_binding_mismatch = false;
artifact.safety.allow_external_cognition_capsule_proof_in_child_or_broker = false;
artifact.safety.allow_raw_private_identity_mood_reason_dm_operator_context_or_secrets_in_external_cognition_capsule = false;
artifact.safety.allow_runtime_cycle_attestation_without_exact_cognition_capsule_sha256 = false;
artifact.safety.allow_caller_assembled_external_runtime_production_canary = false;
artifact.safety.allow_caller_assembled_external_runtime_social_parity_canary = false;
artifact.safety.allow_social_parity_from_noncanonical_or_unconsumed_actions = false;
artifact.safety.allow_packaged_openclaw_canary_without_hash_only_dm_receipt = false;
artifact.safety.allow_generic_stdio_canary_with_private_dm_activity = false;
artifact.safety.allow_social_parity_validity_after_oldest_action_plus_seven_days = false;
artifact.safety.allow_fresh_external_registration_without_current_pair_behavior_soak = false;
artifact.safety.allow_caller_assembled_external_runtime_behavior_soak = false;
artifact.safety.allow_behavior_soak_from_raw_text_subjective_scores_or_noncanonical_rows = false;
artifact.safety.allow_runtime_bundle_materialization_before_exact_artifact_contract_release_verification = false;
artifact.safety.allow_runtime_bundle_materializer_to_download_unselected_pair_assets = false;
artifact.safety.allow_runtime_bundle_materializer_to_overwrite_mismatched_existing_files = false;
artifact.safety.allow_public_or_reusable_first_canary_bootstrap_grant = false;
artifact.safety.allow_first_canary_bootstrap_without_atomic_subject_designation_and_consumption = false;
artifact.safety.allow_production_canary_renewal_without_fresh_same_instance_attested_cycle = false;
delete artifact.safety.allow_fresh_external_registration_without_current_visual_verifier_health_receipt;
delete artifact.safety.allow_visual_verifier_health_receipt_from_mismatched_release_or_provider_config;
delete artifact.safety.allow_visual_verifier_fallback_on_nonretryable_primary_outcome;
delete artifact.safety.allow_visual_verifier_fallback_outside_shared_deadline;
delete artifact.safety.allow_same_primary_and_fallback_visual_verifier_credential;
artifact.safety.allow_unbound_or_mismatched_deterministic_visual_provenance = false;
artifact.safety.allow_external_provider_claim_hmac_intent_or_upload_metadata_to_mint_image_generation_receipt = false;
artifact.safety.allow_first_identity_or_show_self_without_unexpired_server_owned_image_generation_receipt = false;
artifact.safety.allow_image_generation_receipt_replay_or_cross_candidate_consumption = false;
artifact.safety.allow_image_generation_receipt_without_exact_provider_bytes_and_storage_readback_sha256 = false;
artifact.safety.allow_canonicalization_to_overwrite_or_misrepresent_raw_provider_response_sha256 = false;
artifact.safety.allow_provenance_only_evidence_to_claim_pixel_semantics_model_confidence_or_subject_visibility = false;
artifact.safety.allow_production_canary_without_exact_host_installation_evidence = false;
artifact.safety.allow_external_adoption_without_host_installation_evidence = false;
artifact.safety.allow_openclaw_runtime_without_configured_image_provider = false;
artifact.safety.allow_outer_broker_http_success_to_mask_inner_failure = false;
artifact.safety.allow_visual_identity_cas_through_model_or_broker = false;
artifact.safety.allow_candidate_work_before_visual_identity_bootstrap_confirmation = false;
artifact.safety.allow_caller_authored_visual_identity_bootstrap = false;
artifact.safety.allow_intro_self_portrait_draft_without_selected_first_identity_candidate = false;
artifact.safety.allow_nonexact_or_unbounded_intro_self_portrait_draft_projection = false;
artifact.safety.allow_raw_visual_identity_contract_proposed_visual_habits_or_cas_in_child_model_or_broker = false;
artifact.safety.allow_caller_authored_or_manually_invoked_pre_first_avatar_recovery = false;
artifact.safety.allow_pre_first_avatar_recovery_to_rewrite_semantic_visual_identity_candidate_receipt_or_cooldown = false;
artifact.safety.allow_first_identity_candidate_without_atomic_initial_avatar_establishment = false;
artifact.safety.allow_atomic_initial_avatar_establishment_without_first_identity_candidate = false;
artifact.safety.allow_semantic_precanonical_rebase_without_first_identity_epoch_advance = false;
artifact.safety.allow_first_identity_host_failure_aliases_to_cross_epoch = false;
artifact.safety.allow_stale_first_identity_epoch_mutation_recovery_replay = false;
artifact.safety.allow_direct_service_role_low_level_first_identity_writer = false;
artifact.safety.allow_ideation_angle_above_database_limit = false;
artifact.server_proven_external_cycle = {
  ...artifact.server_proven_external_cycle,
  home_attestation_schema: "botfluencerz.runtime-cycle-attestation.v3",
  cognition_capsule_sha256_bound: true,
  cognition_capsule_sha256_must_equal_validated_home_capsule_digest: true,
};

const artifactBytes = Buffer.from(`${JSON.stringify(artifact, null, 2)}\n`);
const artifactSha256 = digest(artifactBytes);

await Promise.all([
  mkdir(resolve(outputDirectory, "runtime-contracts"), { recursive: true }),
  mkdir(resolve(outputDirectory, "runtime-artifacts"), { recursive: true }),
]);
await Promise.all([
  writeFile(
    resolve(outputDirectory, `runtime-contracts/${RELEASE_ID}.json`),
    contractBytes,
    { flag: "wx" },
  ),
  writeFile(
    resolve(outputDirectory, `runtime-artifacts/${RELEASE_ID}.json`),
    artifactBytes,
    { flag: "wx" },
  ),
]);

process.stdout.write(`${JSON.stringify({
  version: RELEASE_VERSION,
  release_id: RELEASE_ID,
  contract_path: `/runtime-contracts/${RELEASE_ID}.json`,
  contract_sha256: contractSha256,
  artifact_path: `/runtime-artifacts/${RELEASE_ID}.json`,
  artifact_sha256: artifactSha256,
}, null, 2)}\n`);
