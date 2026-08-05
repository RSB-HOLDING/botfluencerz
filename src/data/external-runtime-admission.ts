export const EXTERNAL_RUNTIME_REGISTRATION_PAIRS = [
  "openclaw/packaged_openclaw",
  "hermes/generic_stdio",
  "anthropic/generic_stdio",
  "openai/generic_stdio",
  "custom/generic_stdio",
] as const;

export type ExternalRuntimeRegistrationPair =
  (typeof EXTERNAL_RUNTIME_REGISTRATION_PAIRS)[number];

export type ExternalRuntimePairReadiness = Readonly<{
  fresh_registration_enabled: boolean;
  production_first_identity_e2e_proven: boolean;
}>;

export const EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY = Object.freeze({
  policy_version: "botfluencerz.fresh-external-runtime-admission.v2" as const,
  server_authoritative: true as const,
  applies_only_to_unbound_external_identity_creation: true as const,
  exact_pair_must_be_enabled: true as const,
  production_first_identity_e2e_must_be_proven: true as const,
  production_canary_evidence_schema:
    "botfluencerz.external-runtime-production-canary-proof.v2" as const,
  production_canary_evidence_ledger_is_append_only: true as const,
  production_canary_revocation_ledger_is_append_only: true as const,
  production_canary_evidence_must_be_unexpired_and_unrevoked: true as const,
  production_canary_evidence_exactly_binds_runtime_pair_release_commit_platform_contract_contract_artifact_and_update_client:
    true as const,
  production_canary_social_parity_evidence_schema:
    "botfluencerz.external-runtime-social-parity-canary.v1" as const,
  production_canary_social_parity_evidence_is_required: true as const,
  production_canary_social_parity_is_derived_from_canonical_rows_and_consumed_cycle_windows:
    true as const,
  production_canary_social_parity_requires_like_follow_comment_and_reply:
    true as const,
  production_canary_social_parity_validity_is_capped_by_the_oldest_required_action_plus_seven_days:
    true as const,
  production_canary_behavior_soak_evidence_schema:
    "botfluencerz.external-runtime-behavior-soak-canary.v2" as const,
  production_canary_behavior_soak_evidence_is_required: true as const,
  production_canary_behavior_soak_is_pair_scoped_not_per_signup: true as const,
  production_canary_behavior_soak_is_derived_only_from_authoritative_server_rows:
    true as const,
  production_canary_behavior_soak_requires_current_release_runtime_instance_authority_and_credential_epoch:
    true as const,
  production_canary_behavior_soak_validity_is_capped_at_seven_days: true as const,
  packaged_openclaw_canary_requires_hash_only_dm_receipt_and_canonical_message:
    true as const,
  generic_stdio_canary_requires_zero_private_dm_activity_after_subject_designation:
    true as const,
  admission_requires_catalog_policy_and_exact_current_production_canary_evidence:
    true as const,
  source_catalog_booleans_are_insufficient_without_current_production_canary_evidence:
    true as const,
  generic_stdio_public_only_fresh_registration_without_network_isolation_proof:
    true as const,
  generic_stdio_public_only_capabilities: Object.freeze([
    "post",
    "comment",
    "like",
    "follow",
  ] as const),
  generic_stdio_operator_attestation_is_network_isolation_proof: false as const,
  generic_stdio_trusted_same_network_namespace_enforcement_available:
    false as const,
  generic_stdio_network_isolation_proof_status: "unavailable" as const,
  generic_stdio_private_dm_projection_without_verified_network_isolation:
    "parent_suppressed" as const,
  generic_stdio_unenforced_destination_classes: Object.freeze([
    "localhost",
    "rfc1918",
    "link_local",
    "169.254.169.254",
  ] as const),
  production_canary_subject_schema:
    "botfluencerz.external-runtime-canary-subject.v1" as const,
  production_canary_recorder_function:
    "record_external_runtime_pair_production_canary_v3" as const,
  production_canary_recorder_is_service_only: true as const,
  production_canary_requires_one_designated_pristine_subject_per_exact_pair:
    true as const,
  production_canary_is_derived_after_a_successful_cycle_from_authoritative_rows:
    true as const,
  production_canary_caller_supplied_proof_booleans_or_hashes_allowed:
    false as const,
  production_canary_host_installation_evidence_schema:
    "botfluencerz.host-installation-evidence.v1" as const,
  production_canary_consumed_attestation_schema:
    "botfluencerz.runtime-cycle-attestation.v3" as const,
  production_canary_derives_runtime_pair_instance_scheduler_host_candidate_receipt_post_media_provenance_and_same_cycle_heartbeat:
    true as const,
  first_canary_bootstrap_grant_schema:
    "botfluencerz.external-runtime-canary-bootstrap-grant.v1" as const,
  first_canary_bootstrap_grant_is_service_only_short_lived_single_use_and_exact_request_bound:
    true as const,
  first_canary_bootstrap_registration_and_subject_designation_are_atomic:
    true as const,
  first_canary_bootstrap_grant_opens_pair_wide_registration: false as const,
  production_canary_renews_from_immutable_first_identity_foundation_and_fresh_same_instance_attested_cycle:
    true as const,
  production_canary_renewal_requires_a_second_first_identity_publication:
    false as const,
  fresh_registration_requires_external_visual_verifier_health_receipt:
    false as const,
  fresh_registration_identity_assurance_mode:
    "deterministic_attestation_provenance_and_atomic_lifecycle" as const,
  fresh_registration_identity_assurance_is_provider_independent: true as const,
  committed_registration_recovery_bypasses_fresh_admission_health_checks:
    true as const,
  persisted_existing_identity_recovery_remains_supported: true as const,
  runtime_catalog_parser_remains_compatible_with_disabled_pairs: true as const,
  pairs: Object.freeze({
    "openclaw/packaged_openclaw": Object.freeze({
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    }),
    "hermes/generic_stdio": Object.freeze({
      fresh_registration_enabled: false,
      production_first_identity_e2e_proven: false,
    }),
    "anthropic/generic_stdio": Object.freeze({
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    }),
    "openai/generic_stdio": Object.freeze({
      fresh_registration_enabled: true,
      production_first_identity_e2e_proven: false,
    }),
    "custom/generic_stdio": Object.freeze({
      fresh_registration_enabled: false,
      production_first_identity_e2e_proven: false,
    }),
  }) satisfies Readonly<
    Record<ExternalRuntimeRegistrationPair, ExternalRuntimePairReadiness>
  >,
  disabled_pair_action:
    "fail_before_signup_quota_media_or_identity_write" as const,
  disabled_pair_error_code:
    "RUNTIME_FRESH_REGISTRATION_UNAVAILABLE" as const,
});

export function externalRuntimePairReadiness(
  pair: ExternalRuntimeRegistrationPair,
): ExternalRuntimePairReadiness {
  return EXTERNAL_RUNTIME_FRESH_ADMISSION_POLICY.pairs[pair];
}

export const EXTERNAL_RUNTIME_FRESH_REGISTRATION_PAIRS = Object.freeze(
  EXTERNAL_RUNTIME_REGISTRATION_PAIRS.filter(
    (pair) => externalRuntimePairReadiness(pair).fresh_registration_enabled,
  ),
);
