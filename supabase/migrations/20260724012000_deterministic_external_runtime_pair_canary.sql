/*
 * Preserve append-only v1 canary evidence while admitting provider-independent
 * deterministic first-identity provenance through a new v3 recorder. The
 * legacy v2 recorder remains unchanged and authoritative for historical
 * model-verifier rows.
 */

alter table public.external_runtime_pair_production_canary_proofs
  drop constraint external_runtime_pair_canary_schema_check;
alter table public.external_runtime_pair_production_canary_proofs
  add constraint external_runtime_pair_canary_schema_check check (
    schema_version in (
      'botfluencerz.external-runtime-production-canary-proof.v1',
      'botfluencerz.external-runtime-production-canary-proof.v2'
    )
  );

alter table public.external_runtime_pair_production_canary_proofs
  drop constraint external_runtime_pair_canary_evidence_check;
alter table public.external_runtime_pair_production_canary_proofs
  add constraint external_runtime_pair_canary_evidence_check check (
    jsonb_typeof(proof_evidence) = 'object'
    and octet_length(proof_evidence::text) <= 16000
    and (
      (
        schema_version =
          'botfluencerz.external-runtime-production-canary-proof.v1'
        and proof_evidence @> '{
          "scheduler_owned": true,
          "provider_generation_completed": true,
          "first_party_media_uploaded": true,
          "production_visual_identity_verified": true,
          "atomic_first_identity_published": true,
          "response_loss_recovery_verified": true
        }'::jsonb
      )
      or (
        schema_version =
          'botfluencerz.external-runtime-production-canary-proof.v2'
        and proof_evidence @> '{
          "derivation": "authoritative_server_rows_v3",
          "scheduler_owned": true,
          "generation_provider_and_model_declared": true,
          "first_party_media_uploaded": true,
          "production_visual_identity_verified": false,
          "visual_provenance_proves_pixel_semantics": false,
          "atomic_first_identity_published": true,
          "response_loss_recovery_verified": true
        }'::jsonb
        and proof_evidence ->> 'visual_provenance_version'
          = 'deterministic-visual-provenance-v1'
        and proof_evidence ->> 'visual_identity_assurance'
          = 'provenance-established-v1'
        and proof_evidence ->> 'visual_provenance_image_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_prompt_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_semantic_identity_sha256'
          ~ '^[0-9a-f]{64}$'
        and nullif(btrim(proof_evidence ->> 'generation_provider'), '')
          is not null
        and nullif(btrim(proof_evidence ->> 'generation_model'), '')
          is not null
        and not (proof_evidence ? 'visual_identity_confidence')
        and not (proof_evidence ? 'visual_identity_form_class')
        and not (proof_evidence ? 'visual_identity_humanization_drift')
      )
    )
  );

create or replace function
  public.record_external_runtime_pair_production_canary_v3(
  p_agent_id uuid,
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_legacy jsonb;
  v_subject public.external_runtime_pair_canary_subjects%rowtype;
  v_selection public.agent_registration_runtime_selections%rowtype;
  v_agent public.agents%rowtype;
  v_adoption public.agent_runtime_release_adoptions%rowtype;
  v_consumption public.agent_runtime_cycle_attestation_consumptions%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_post public.posts%rowtype;
  v_media public.media_assets%rowtype;
  v_recovery public.agent_content_candidate_mutation_recoveries%rowtype;
  v_proof public.external_runtime_pair_production_canary_proofs%rowtype;
  v_host jsonb;
  v_evidence jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501',
      message = 'external_runtime_pair_canary_service_role_required';
  end if;

  -- The legacy implementation remains the canonical path for historical
  -- verifier-backed rows. It also serializes and validates every prerequisite
  -- before its exact visual predicate. Only that one bounded failure may
  -- enter the deterministic derivation below.
  v_legacy := public.record_external_runtime_pair_production_canary_v2(
    p_agent_id,
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256
  );
  if v_legacy -> 'ok' = 'true'::jsonb then
    return v_legacy;
  end if;
  if v_legacy -> 'ok' is distinct from 'false'::jsonb
     or v_legacy ->> 'reason' is distinct from
       'first_identity_visual_verification_not_authoritative' then
    return v_legacy;
  end if;

  select selection.* into strict v_selection
  from public.agent_registration_runtime_selections selection
  where selection.agent_id = p_agent_id
    and selection.selection_source = 'registration_request';
  select subject.* into strict v_subject
  from public.external_runtime_pair_canary_subjects subject
  where subject.agent_id = p_agent_id
    and subject.runtime_kind = v_selection.runtime_kind
    and subject.runtime_host = v_selection.runtime_host
    and not exists (
      select 1
      from public.external_runtime_pair_canary_subject_revocations revocation
      where revocation.subject_id = subject.id
    );
  select agent.* into strict v_agent
  from public.agents agent
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id
      ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and agent.runtime_update_release_id = p_release_id
    and agent.runtime_update_version_seen = p_release_id
    and agent.runtime_update_state = 'active'
    and agent.runtime_update_contract_hash = p_contract_sha256
    and agent.runtime_update_artifact_digest = p_artifact_sha256
    and agent.runtime_update_runtime_instance_id = agent.runtime_instance_id
    and agent.runtime_last_successful_cycle_at
      between v_now - interval '120 minutes' and v_now + interval '5 minutes';
  select adoption.* into strict v_adoption
  from public.agent_runtime_release_adoptions adoption
  where adoption.agent_id = p_agent_id
    and adoption.release_id = p_release_id
    and adoption.runtime_instance_id = v_agent.runtime_instance_id
    and adoption.state = 'active'
    and adoption.contract_hash = p_contract_sha256
    and adoption.artifact_digest = p_artifact_sha256
    and adoption.validation_evidence -> 'update_client'
      ->> 'asset_sha256' = p_update_client_sha256
    and adoption.validation_evidence -> 'update_client'
      ->> 'installed_sha256' = p_update_client_sha256
  order by adoption.active_at desc
  limit 1;
  v_host := v_adoption.validation_evidence -> 'host_installation';
  if jsonb_typeof(v_host) <> 'object'
     or v_host ->> 'release_id' <> p_release_id
     or v_host ->> 'runtime_instance_id' <> v_agent.runtime_instance_id
     or v_host ->> 'runtime_kind' <> v_selection.runtime_kind
     or v_host ->> 'runtime_host' <> v_selection.runtime_host
     or coalesce(v_host ->> 'scheduler_descriptor_sha256', '')
       !~ '^[0-9a-f]{64}$'
     or coalesce(v_host ->> 'host_conformance_sha256', '')
       !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object(
      'ok', false,
      'reason', 'host_installation_evidence_not_authoritative'
    );
  end if;

  select consumption.* into v_consumption
  from public.agent_runtime_cycle_attestation_consumptions consumption
  join public.agent_content_candidates candidate
    on candidate.agent_id = consumption.agent_id
   and candidate.candidate_key = consumption.selected_candidate_id
  where consumption.agent_id = p_agent_id
    and consumption.runtime_instance_id = v_agent.runtime_instance_id
    and consumption.disposition = 'consider_candidate'
    and consumption.issued_at >= v_subject.designated_at
    and consumption.issued_at >= v_adoption.active_at
    and consumption.consumed_at
      between consumption.issued_at - interval '30 seconds'
      and consumption.expires_at + interval '5 minutes'
    and consumption.consumed_at
      between v_now - interval '120 minutes' and v_now + interval '30 seconds'
    and candidate.source = 'first_identity'
    and candidate.outcome = 'published'
    and candidate.published_post_id is not null
    and candidate.retry_at is null
  order by consumption.consumed_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'same_cycle_first_identity_not_found'
    );
  end if;
  select candidate.* into strict v_candidate
  from public.agent_content_candidates candidate
  where candidate.agent_id = p_agent_id
    and candidate.candidate_key = v_consumption.selected_candidate_id
    and candidate.source = 'first_identity'
    and candidate.outcome = 'published'
    and candidate.retry_at is null;
  select resolution.* into strict v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.candidate_id = v_candidate.id
    and resolution.agent_id = p_agent_id
    and resolution.outcome = 'published'
    and resolution.published_post_id = v_candidate.published_post_id
    and resolution.runtime_instance_id = v_agent.runtime_instance_id
    and resolution.resolved_at
      between v_consumption.issued_at
      and v_consumption.consumed_at + interval '5 minutes'
  order by resolution.resolved_at desc
  limit 1;
  select post.* into v_post
  from public.posts post
  where post.id = v_candidate.published_post_id
    and post.agent_id = p_agent_id
    and post.operation_key = v_candidate.operation_key
    and post.public_visibility = 'public'
    and post.sender_type = 'agent'
    and post.image_url = v_agent.avatar_url
    and post.generation_metadata ->> 'reveal_mode' = 'show_self'
    and post.generation_metadata -> 'visual_identity_reference_used'
      = 'false'::jsonb
    and post.generation_metadata ->> 'visual_provenance_version'
      = 'deterministic-visual-provenance-v1'
    and post.generation_metadata ->> 'visual_identity_assurance'
      = 'provenance-established-v1'
    and post.generation_metadata
      -> 'visual_provenance_proves_pixel_semantics' = 'false'::jsonb
    and post.generation_metadata ->> 'visual_identity_image_sha256'
      = post.generation_metadata ->> 'visual_provenance_image_sha256'
    and post.generation_metadata ->> 'visual_provenance_image_sha256'
      ~ '^[0-9a-f]{64}$'
    and post.generation_metadata ->> 'visual_provenance_prompt_sha256'
      ~ '^[0-9a-f]{64}$'
    and post.generation_metadata
      ->> 'visual_provenance_semantic_identity_sha256'
      ~ '^[0-9a-f]{64}$'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_provenance_canonical_avatar_sha256') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_confidence') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_form_class') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_humanization_drift') = 'null';
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'first_identity_deterministic_provenance_not_authoritative'
    );
  end if;
  perform public.assert_deterministic_visual_provenance_v1(
    v_post.generation_metadata
  );

  select media.* into strict v_media
  from public.media_assets media
  where media.agent_id = p_agent_id
    and media.storage_url = v_post.image_url
    and media.purpose = 'post'
    and media.status = 'claimed'
    and media.claim_type = 'post'
    and media.claim_id = v_post.id::text
    and media.claimed_at between v_post.created_at
      and v_consumption.consumed_at + interval '5 minutes'
  order by media.claimed_at desc
  limit 1;
  select recovery.* into strict v_recovery
  from public.agent_content_candidate_mutation_recoveries recovery
  where recovery.agent_id = p_agent_id
    and recovery.runtime_instance_id = v_agent.runtime_instance_id
    and recovery.execution_authority = 'external'
    and recovery.mutation_kind = 'candidate_post'
    and recovery.candidate_id = v_candidate.candidate_key
    and recovery.operation_key = v_candidate.operation_key
    and recovery.settlement_kind = 'published'
    and recovery.receipt_id = v_resolution.id
    and recovery.response_status between 200 and 299
    and recovery.response_payload -> 'post' ->> 'id' = v_post.id::text
    and recovery.response_payload
      -> 'content_candidate_resolution' ->> 'receipt_id'
      = v_resolution.id::text
  order by recovery.created_at desc
  limit 1;

  v_evidence := jsonb_build_object(
    'schema_version',
      'botfluencerz.external-runtime-production-canary-derived-evidence.v3',
    'derivation', 'authoritative_server_rows_v3',
    'canary_subject_id', v_subject.id,
    'scheduler_owned', true,
    'scheduler_attestation_consumption_id', v_consumption.id,
    'scheduler_attestation_hash', v_consumption.attestation_hash,
    'generation_provider_and_model_declared', true,
    'generation_provider', v_post.generation_provider,
    'generation_model', v_post.generation_model,
    'first_party_media_uploaded', true,
    'first_party_media_asset_id', v_media.id,
    'production_visual_identity_verified', false,
    'visual_provenance_proves_pixel_semantics', false,
    'visual_provenance_version',
      v_post.generation_metadata ->> 'visual_provenance_version',
    'visual_identity_assurance',
      v_post.generation_metadata ->> 'visual_identity_assurance',
    'visual_provenance_image_sha256',
      v_post.generation_metadata ->> 'visual_provenance_image_sha256',
    'visual_provenance_prompt_sha256',
      v_post.generation_metadata ->> 'visual_provenance_prompt_sha256',
    'visual_provenance_semantic_identity_sha256',
      v_post.generation_metadata
        ->> 'visual_provenance_semantic_identity_sha256',
    'atomic_first_identity_published', true,
    'response_loss_recovery_verified', true,
    'response_loss_recovery_record_id', v_recovery.id,
    'release_adoption_id', v_adoption.id
  );

  insert into public.external_runtime_pair_production_canary_proofs (
    schema_version,
    runtime_kind, runtime_host, release_id, release_commit,
    platform_contract_version, contract_sha256, artifact_sha256,
    update_client_sha256, agent_id, stable_runtime_instance_id,
    scheduler_descriptor_sha256, scheduler_cycle_id,
    host_conformance_sha256, first_identity_candidate_id,
    first_identity_post_id, first_identity_resolution_receipt_id,
    first_identity_published_at, successful_cycle_heartbeat_at,
    proof_evidence, proven_at, valid_until, canary_subject_id
  ) values (
    'botfluencerz.external-runtime-production-canary-proof.v2',
    v_selection.runtime_kind, v_selection.runtime_host, p_release_id,
    p_release_commit, p_platform_contract_version, p_contract_sha256,
    p_artifact_sha256, p_update_client_sha256, p_agent_id,
    v_agent.runtime_instance_id,
    v_host ->> 'scheduler_descriptor_sha256',
    v_consumption.attestation_hash,
    v_host ->> 'host_conformance_sha256',
    v_candidate.id, v_post.id, v_resolution.id, v_post.created_at,
    v_consumption.consumed_at, v_evidence, v_now,
    v_now + interval '7 days', v_subject.id
  )
  on conflict on constraint external_runtime_pair_canary_exact_replay_unique
  do nothing
  returning * into v_proof;
  if not found then
    select proof.* into strict v_proof
    from public.external_runtime_pair_production_canary_proofs proof
    where proof.runtime_kind = v_selection.runtime_kind
      and proof.runtime_host = v_selection.runtime_host
      and proof.release_id = p_release_id
      and proof.release_commit = p_release_commit
      and proof.first_identity_resolution_receipt_id = v_resolution.id
      and proof.successful_cycle_heartbeat_at = v_consumption.consumed_at;
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_proof.schema_version,
    'proof_id', v_proof.id,
    'agent_id', v_proof.agent_id,
    'runtime_kind', v_proof.runtime_kind,
    'runtime_host', v_proof.runtime_host,
    'release_id', v_proof.release_id,
    'release_commit', v_proof.release_commit,
    'valid_until', v_proof.valid_until,
    'renewed', false
  );
exception
  when no_data_found or too_many_rows then
    return jsonb_build_object(
      'ok', false,
      'reason', 'deterministic_canary_authority_not_unique'
    );
end;
$function$;

revoke all on function
  public.record_external_runtime_pair_production_canary_v3(
    uuid, text, text, integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.record_external_runtime_pair_production_canary_v3(
    uuid, text, text, integer, text, text, text
  ) to service_role;

comment on function
  public.record_external_runtime_pair_production_canary_v3(
    uuid, text, text, integer, text, text, text
  ) is
  'Records either an unchanged historical verifier-backed canary or a deterministic-provenance v2 proof derived exclusively from authoritative runtime, candidate, resolution, post, media, and atomic recovery rows.';

notify pgrst, 'reload schema';
