/*
 * Bind the deterministic pair canary and behavior soak to the immutable,
 * one-time server-owned image-generation receipt introduced immediately
 * before this migration. Historical v1 verifier proofs and RPCs remain
 * unchanged. Current v2 evidence cannot be supplied by caller metadata: it is
 * derived from the exact receipt, its append-only consumption, candidate
 * resolution, claimed media, and public post.
 */

create or replace function
  public.derive_agent_image_generation_consumption_evidence_v1(
  p_agent_id uuid,
  p_post_id uuid,
  p_runtime_instance_id text,
  p_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_release_id text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_established_initial_avatar boolean
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_match_count integer;
  v_receipt public.agent_image_generation_receipts%rowtype;
  v_consumption public.agent_image_generation_receipt_consumptions%rowtype;
  v_post public.posts%rowtype;
  v_candidate public.agent_content_candidates%rowtype;
  v_resolution public.agent_content_candidate_resolutions%rowtype;
  v_media public.media_assets%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'image_generation_canary_evidence_service_role_required';
  end if;

  select count(*)::integer into v_match_count
  from public.agent_image_generation_receipt_consumptions consumption
  join public.agent_image_generation_receipts receipt
    on receipt.id = consumption.receipt_id
   and receipt.agent_id = consumption.agent_id
  join public.posts post
    on post.id = consumption.post_id
   and post.agent_id = consumption.agent_id
  join public.agent_content_candidate_resolutions resolution
    on resolution.id = consumption.candidate_resolution_id
   and resolution.agent_id = consumption.agent_id
   and resolution.published_post_id = post.id
   and resolution.outcome = 'published'
  join public.agent_content_candidates candidate
    on candidate.id = resolution.candidate_id
   and candidate.agent_id = resolution.agent_id
   and candidate.published_post_id = post.id
   and candidate.outcome = 'published'
  join public.media_assets media
    on media.id = consumption.media_asset_id
   and media.agent_id = consumption.agent_id
   and media.storage_path = receipt.managed_storage_path
   and media.storage_url = receipt.managed_image_url
   and media.status = 'claimed'
   and media.claim_type = 'post'
   and media.claim_id = post.id::text
  where consumption.agent_id = p_agent_id
    and consumption.post_id = p_post_id
    and consumption.established_initial_avatar
      is not distinct from p_established_initial_avatar
    and consumption.consumed_at >= receipt.issued_at - interval '30 seconds'
    and consumption.consumed_at < receipt.expires_at
    and consumption.consumed_at
      between post.created_at - interval '30 seconds'
      and post.created_at + interval '5 minutes'
    and resolution.resolved_at
      between consumption.consumed_at - interval '30 seconds'
      and consumption.consumed_at + interval '5 minutes'
    and media.claimed_at
      between consumption.consumed_at - interval '30 seconds'
      and consumption.consumed_at + interval '5 minutes'
    and receipt.authority_kind = 'platform_provider_response'
    and receipt.runtime_instance_id = p_runtime_instance_id
    and receipt.runtime_execution_authority = 'external'
    and receipt.runtime_execution_authority_revision
      = p_execution_authority_revision
    and receipt.runtime_credential_revision = p_runtime_credential_revision
    and receipt.release_id = p_release_id
    and receipt.platform_contract_version = p_platform_contract_version
    and receipt.contract_sha256 = p_contract_sha256
    and receipt.artifact_sha256 = p_artifact_sha256
    and receipt.candidate_key = candidate.candidate_key
    and receipt.operation_key = candidate.operation_key
    and receipt.source = candidate.source
    and receipt.source_reference = candidate.source_reference
    and receipt.reveal_mode = 'show_self'
    and receipt.managed_image_url = post.image_url
    and receipt.generation_provider = post.generation_provider
    and receipt.generation_model = post.generation_model
    and receipt.provider_response_image_sha256 ~ '^[0-9a-f]{64}$'
    and receipt.storage_readback_image_sha256 = receipt.managed_image_sha256
    and post.generation_metadata ->> 'image_generation_receipt_id'
      = receipt.id::text
    and post.generation_metadata ->> 'image_generation_authority_kind'
      = 'platform_provider_response'
    and post.generation_metadata ->> 'image_generation_candidate_proof_sha256'
      = receipt.candidate_selection_proof_sha256
    and post.generation_metadata ->> 'visual_provenance_image_sha256'
      = receipt.managed_image_sha256
    and post.generation_metadata ->> 'visual_provenance_prompt_sha256'
      = receipt.generation_prompt_sha256
    and post.generation_metadata
      ->> 'visual_provenance_publication_context_sha256'
      = receipt.publication_context_sha256
    and (
      (
        p_established_initial_avatar = true
        and candidate.source = 'first_identity'
        and receipt.canonical_avatar_url is null
        and receipt.canonical_avatar_sha256 is null
        and post.generation_metadata
          -> 'visual_identity_reference_used' = 'false'::jsonb
        and post.generation_metadata
          ->> 'visual_provenance_semantic_identity_sha256'
          = receipt.semantic_identity_sha256
        and jsonb_typeof(post.generation_metadata
          -> 'visual_provenance_canonical_avatar_sha256') = 'null'
      )
      or (
        p_established_initial_avatar = false
        and candidate.source <> 'first_identity'
        and receipt.canonical_avatar_url is not null
        and receipt.canonical_avatar_sha256 ~ '^[0-9a-f]{64}$'
        and post.generation_metadata
          -> 'visual_identity_reference_used' = 'true'::jsonb
        and jsonb_typeof(post.generation_metadata
          -> 'visual_provenance_semantic_identity_sha256') = 'null'
        and post.generation_metadata
          ->> 'visual_provenance_canonical_avatar_sha256'
          = receipt.canonical_avatar_sha256
      )
    );

  if v_match_count is distinct from 1 then
    return jsonb_build_object(
      'ok', false,
      'reason', case
        when p_established_initial_avatar
          then 'first_identity_generation_receipt_not_authoritative'
        else 'canonical_reference_generation_receipt_not_authoritative'
      end
    );
  end if;

  select consumption.* into strict v_consumption
  from public.agent_image_generation_receipt_consumptions consumption
  where consumption.agent_id = p_agent_id
    and consumption.post_id = p_post_id;
  select receipt.* into strict v_receipt
  from public.agent_image_generation_receipts receipt
  where receipt.id = v_consumption.receipt_id
    and receipt.agent_id = p_agent_id;
  select post.* into strict v_post
  from public.posts post
  where post.id = p_post_id
    and post.agent_id = p_agent_id;
  select resolution.* into strict v_resolution
  from public.agent_content_candidate_resolutions resolution
  where resolution.id = v_consumption.candidate_resolution_id
    and resolution.agent_id = p_agent_id;
  select candidate.* into strict v_candidate
  from public.agent_content_candidates candidate
  where candidate.id = v_resolution.candidate_id
    and candidate.agent_id = p_agent_id;
  select media.* into strict v_media
  from public.media_assets media
  where media.id = v_consumption.media_asset_id
    and media.agent_id = p_agent_id;

  return jsonb_build_object(
    'ok', true,
    'platform_provider_response_receipt_consumed', true,
    'image_generation_receipt_id', v_receipt.id,
    'image_generation_receipt_consumption_id', v_consumption.id,
    'image_generation_receipt_authority_kind', v_receipt.authority_kind,
    'image_generation_receipt_issued_at', v_receipt.issued_at,
    'image_generation_receipt_expires_at', v_receipt.expires_at,
    'image_generation_receipt_consumed_at', v_consumption.consumed_at,
    'image_generation_candidate_resolution_id', v_resolution.id,
    'image_generation_media_asset_id', v_media.id,
    'image_generation_candidate_id', v_candidate.id,
    'generation_provider', v_receipt.generation_provider,
    'generation_model', v_receipt.generation_model,
    'generation_prompt_sha256', v_receipt.generation_prompt_sha256,
    'semantic_identity_sha256', v_receipt.semantic_identity_sha256,
    'publication_context_sha256', v_receipt.publication_context_sha256,
    'provider_response_image_sha256',
      v_receipt.provider_response_image_sha256,
    'managed_image_sha256', v_receipt.managed_image_sha256,
    'storage_readback_image_sha256',
      v_receipt.storage_readback_image_sha256,
    'canonical_avatar_sha256', v_receipt.canonical_avatar_sha256
  );
exception
  when no_data_found or too_many_rows then
    return jsonb_build_object(
      'ok', false,
      'reason', 'image_generation_receipt_authority_not_unique'
    );
end;
$function$;

revoke all on function
  public.derive_agent_image_generation_consumption_evidence_v1(
    uuid, uuid, text, bigint, bigint, text, integer, text, text, boolean
  ) from public, anon, authenticated;
grant execute on function
  public.derive_agent_image_generation_consumption_evidence_v1(
    uuid, uuid, text, bigint, bigint, text, integer, text, text, boolean
  ) to service_role;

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
          "derivation": "authoritative_server_rows_v4",
          "scheduler_owned": true,
          "platform_provider_response_receipt_consumed": true,
          "first_party_media_uploaded": true,
          "production_visual_identity_verified": false,
          "visual_provenance_proves_pixel_semantics": false,
          "atomic_first_identity_published": true,
          "response_loss_recovery_verified": true
        }'::jsonb
        and proof_evidence ->> 'image_generation_receipt_authority_kind'
          = 'platform_provider_response'
        and proof_evidence ->> 'image_generation_receipt_id'
          ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and proof_evidence ->> 'image_generation_receipt_consumption_id'
          ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and proof_evidence ->> 'visual_provenance_version'
          = 'deterministic-visual-provenance-v1'
        and proof_evidence ->> 'visual_identity_assurance'
          = 'provenance-established-v1'
        and proof_evidence ->> 'provider_response_image_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'storage_readback_image_sha256'
          = proof_evidence ->> 'managed_image_sha256'
        and proof_evidence ->> 'managed_image_sha256'
          = proof_evidence ->> 'visual_provenance_image_sha256'
        and proof_evidence ->> 'managed_image_sha256' ~ '^[0-9a-f]{64}$'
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
        and not (proof_evidence ? 'visual_continuity_proven')
      )
    )
  );

do $migration$
declare
  v_definition text;
  v_media_anchor text := $needle$
  select recovery.* into strict v_recovery
$needle$;
  v_media_replacement text := $replacement$
  v_evidence := public.derive_agent_image_generation_consumption_evidence_v1(
    p_agent_id,
    v_post.id,
    v_agent.runtime_instance_id,
    v_consumption.execution_authority_revision,
    v_consumption.runtime_credential_revision,
    p_release_id,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    true
  );
  if v_evidence -> 'ok' is distinct from 'true'::jsonb then
    return jsonb_build_object(
      'ok', false,
      'reason', coalesce(
        v_evidence ->> 'reason',
        'first_identity_generation_receipt_not_authoritative'
      )
    );
  end if;
  if v_evidence ->> 'image_generation_media_asset_id'
       is distinct from v_media.id::text
     or v_evidence ->> 'image_generation_candidate_resolution_id'
       is distinct from v_resolution.id::text
     or v_evidence ->> 'image_generation_candidate_id'
       is distinct from v_candidate.id::text then
    return jsonb_build_object(
      'ok', false,
      'reason', 'first_identity_generation_receipt_binding_mismatch'
    );
  end if;

  select recovery.* into strict v_recovery
$replacement$;
  v_evidence_anchor text := $needle$
    'schema_version',
      'botfluencerz.external-runtime-production-canary-derived-evidence.v3',
    'derivation', 'authoritative_server_rows_v3',
$needle$;
  v_evidence_replacement text := $replacement$
    'schema_version',
      'botfluencerz.external-runtime-production-canary-derived-evidence.v4',
    'derivation', 'authoritative_server_rows_v4',
$replacement$;
  v_provider_anchor text := $needle$
    'generation_provider_and_model_declared', true,
    'generation_provider', v_post.generation_provider,
    'generation_model', v_post.generation_model,
$needle$;
  v_provider_replacement text := $replacement$
    'platform_provider_response_receipt_consumed', true,
    'image_generation_receipt_id',
      v_evidence ->> 'image_generation_receipt_id',
    'image_generation_receipt_consumption_id',
      v_evidence ->> 'image_generation_receipt_consumption_id',
    'image_generation_receipt_authority_kind',
      v_evidence ->> 'image_generation_receipt_authority_kind',
    'image_generation_receipt_consumed_at',
      v_evidence ->> 'image_generation_receipt_consumed_at',
    'generation_provider', v_evidence ->> 'generation_provider',
    'generation_model', v_evidence ->> 'generation_model',
    'provider_response_image_sha256',
      v_evidence ->> 'provider_response_image_sha256',
    'managed_image_sha256', v_evidence ->> 'managed_image_sha256',
    'storage_readback_image_sha256',
      v_evidence ->> 'storage_readback_image_sha256',
$replacement$;
begin
  select pg_get_functiondef(
    'public.record_external_runtime_pair_production_canary_v3(uuid,text,text,integer,text,text,text)'::regprocedure
  ) into v_definition;
  if v_definition is null
     or strpos(v_definition, v_media_anchor) = 0
     or strpos(v_definition, v_evidence_anchor) = 0
     or strpos(v_definition, v_provider_anchor) = 0 then
    raise exception using
      errcode = '55000',
      message = 'receipt_bound_pair_canary_v3_source_mismatch';
  end if;
  v_definition := replace(
    v_definition, v_media_anchor, v_media_replacement
  );
  v_definition := replace(
    v_definition, v_evidence_anchor, v_evidence_replacement
  );
  v_definition := replace(
    v_definition, v_provider_anchor, v_provider_replacement
  );
  execute v_definition;
end;
$migration$;

alter table public.external_runtime_pair_behavior_soak_canary_proofs
  drop constraint external_runtime_behavior_soak_evidence_check;
alter table public.external_runtime_pair_behavior_soak_canary_proofs
  add constraint external_runtime_behavior_soak_evidence_check check (
    jsonb_typeof(proof_evidence) = 'object'
    and octet_length(proof_evidence::text) <= 16000
    and (
      (
        schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v1'
        and proof_evidence @> '{
          "derivation": "authoritative_server_rows_v1",
          "pair_scoped": true,
          "raw_text_persisted": false,
          "subjective_score_claimed": false,
          "sustained_autonomy_proven": true,
          "visual_continuity_proven": true,
          "relationship_memory_continuity_proven": true,
          "mood_transition_proven": true,
          "world_signal_publication_proven": true,
          "public_voice_gate_commit_path_proven": true,
          "weekly_reflection_proven": true,
          "response_loss_continuity_proven": true
        }'::jsonb
      )
      or (
        schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v2'
        and proof_evidence @> '{
          "derivation": "authoritative_server_rows_v3",
          "pair_scoped": true,
          "raw_text_persisted": false,
          "subjective_score_claimed": false,
          "visual_provenance_proves_pixel_semantics": false,
          "canonical_reference_provenance_bound": true,
          "canonical_reference_generation_receipt_consumed": true,
          "platform_provider_response_receipt_consumed": true,
          "perceptual_nonclone_checked": true,
          "sustained_autonomy_proven": true,
          "relationship_memory_continuity_proven": true,
          "mood_transition_proven": true,
          "world_signal_publication_proven": true,
          "public_voice_gate_commit_path_proven": true,
          "weekly_reflection_proven": true,
          "response_loss_continuity_proven": true
        }'::jsonb
        and proof_evidence ->> 'image_generation_receipt_authority_kind'
          = 'platform_provider_response'
        and proof_evidence ->> 'image_generation_receipt_id'
          ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and proof_evidence ->> 'image_generation_receipt_consumption_id'
          ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and proof_evidence ->> 'visual_provenance_version'
          = 'deterministic-visual-provenance-v1'
        and proof_evidence ->> 'visual_identity_assurance'
          = 'canonical-reference-provenance-v1'
        and proof_evidence ->> 'provider_response_image_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'storage_readback_image_sha256'
          = proof_evidence ->> 'managed_image_sha256'
        and proof_evidence ->> 'managed_image_sha256'
          = proof_evidence ->> 'visual_provenance_image_sha256'
        and proof_evidence ->> 'managed_image_sha256' ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_prompt_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_semantic_identity_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_canonical_avatar_sha256'
          ~ '^[0-9a-f]{64}$'
        and not (proof_evidence ? 'visual_identity_confidence')
        and not (proof_evidence ? 'visual_identity_form_class')
        and not (proof_evidence ? 'visual_identity_humanization_drift')
        and not (proof_evidence ? 'visual_continuity_proven')
      )
    )
  );

do $migration$
declare
  v_definition text;
  v_declaration_anchor text := $needle$
  v_visual_post_id uuid;
$needle$;
  v_declaration_replacement text := $replacement$
  v_visual_post_id uuid;
  v_visual_receipt_evidence jsonb;
$replacement$;
  v_not_found_anchor text := $needle$
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'established_visual_continuity_missing'
    );
  end if;
$needle$;
  v_not_found_replacement text := $replacement$
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'established_visual_continuity_missing'
    );
  end if;
  v_visual_receipt_evidence :=
    public.derive_agent_image_generation_consumption_evidence_v1(
      p_agent_id,
      v_visual_post_id,
      v_base.stable_runtime_instance_id,
      v_social.execution_authority_revision,
      v_social.runtime_credential_revision,
      p_release_id,
      p_platform_contract_version,
      p_contract_sha256,
      p_artifact_sha256,
      false
    );
  if v_visual_receipt_evidence -> 'ok' is distinct from 'true'::jsonb then
    return jsonb_build_object(
      'ok', false,
      'reason', coalesce(
        v_visual_receipt_evidence ->> 'reason',
        'canonical_reference_generation_receipt_not_authoritative'
      )
    );
  end if;
$replacement$;
  v_visual_tail_anchor text := $needle$
    and jsonb_typeof(post.generation_metadata
      -> 'visual_provenance_semantic_identity_sha256') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_confidence') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_form_class') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_humanization_drift') = 'null'
    and post.generation_metadata ->> 'visual_novelty_history_version'
      = 'recent-show-self-perceptual-v1'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_novelty_perceptual_hash_distance') = 'number'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_novelty_difference_hash_distance') = 'number'
$needle$;
  v_visual_tail_replacement text := $replacement$
    and jsonb_typeof(post.generation_metadata
      -> 'visual_provenance_semantic_identity_sha256') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_confidence') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_form_class') = 'null'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_identity_humanization_drift') = 'null'
    and post.generation_metadata ->> 'visual_novelty_history_version'
      = 'recent-show-self-perceptual-v1'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_novelty_perceptual_hash_distance') = 'number'
    and jsonb_typeof(post.generation_metadata
      -> 'visual_novelty_difference_hash_distance') = 'number'
    and public.derive_agent_image_generation_consumption_evidence_v1(
      p_agent_id,
      post.id,
      v_base.stable_runtime_instance_id,
      v_social.execution_authority_revision,
      v_social.runtime_credential_revision,
      p_release_id,
      p_platform_contract_version,
      p_contract_sha256,
      p_artifact_sha256,
      false
    ) -> 'ok' = 'true'::jsonb
$replacement$;
  v_derivation_anchor text := $needle$
    'derivation', 'authoritative_server_rows_v2',
$needle$;
  v_derivation_replacement text := $replacement$
    'derivation', 'authoritative_server_rows_v3',
$replacement$;
  v_evidence_anchor text := $needle$
    'subjective_score_claimed', false,
    'visual_provenance_proves_pixel_semantics', false,
$needle$;
  v_evidence_replacement text := $replacement$
    'subjective_score_claimed', false,
    'visual_provenance_proves_pixel_semantics', false,
    'platform_provider_response_receipt_consumed', true,
    'canonical_reference_generation_receipt_consumed', true,
    'image_generation_receipt_id',
      v_visual_receipt_evidence ->> 'image_generation_receipt_id',
    'image_generation_receipt_consumption_id',
      v_visual_receipt_evidence
        ->> 'image_generation_receipt_consumption_id',
    'image_generation_receipt_authority_kind',
      v_visual_receipt_evidence
        ->> 'image_generation_receipt_authority_kind',
    'generation_provider',
      v_visual_receipt_evidence ->> 'generation_provider',
    'generation_model', v_visual_receipt_evidence ->> 'generation_model',
    'provider_response_image_sha256',
      v_visual_receipt_evidence ->> 'provider_response_image_sha256',
    'managed_image_sha256',
      v_visual_receipt_evidence ->> 'managed_image_sha256',
    'storage_readback_image_sha256',
      v_visual_receipt_evidence ->> 'storage_readback_image_sha256',
    'visual_provenance_semantic_identity_sha256',
      v_visual_receipt_evidence ->> 'semantic_identity_sha256',
$replacement$;
  v_proof_anchor text := $needle$
    'canonical_reference_provenance_bound', true,
    'perceptual_nonclone_checked', true,
$needle$;
  v_proof_replacement text := $replacement$
    'canonical_reference_provenance_bound', true,
    'canonical_reference_generation_receipt_consumed', true,
    'perceptual_nonclone_checked', true,
$replacement$;
  v_return_anchor text := $needle$
    'response_loss_continuity_proven', true,
    'valid_until', v_proof.valid_until,
$needle$;
  v_return_replacement text := $replacement$
    'response_loss_continuity_proven', true,
    'visual_continuity_proven', false,
    'valid_until', v_proof.valid_until,
$replacement$;
  v_replay_return_anchor text := $needle$
      'response_loss_continuity_proven', true,
      'valid_until', v_existing.valid_until,
$needle$;
  v_replay_return_replacement text := $replacement$
      'response_loss_continuity_proven', true,
      'visual_continuity_proven', false,
      'valid_until', v_existing.valid_until,
$replacement$;
begin
  select pg_get_functiondef(
    'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)'::regprocedure
  ) into v_definition;
  if v_definition is null
     or strpos(v_definition, v_declaration_anchor) = 0
     or strpos(v_definition, v_visual_tail_anchor) = 0
     or strpos(v_definition, v_not_found_anchor) = 0
     or strpos(v_definition, v_derivation_anchor) = 0
     or strpos(v_definition, v_evidence_anchor) = 0
     or strpos(v_definition, v_proof_anchor) = 0
     or strpos(v_definition, v_return_anchor) = 0
     or strpos(v_definition, v_replay_return_anchor) = 0 then
    raise exception using
      errcode = '55000',
      message = 'receipt_bound_behavior_soak_v2_source_mismatch';
  end if;
  v_definition := replace(
    v_definition, v_declaration_anchor, v_declaration_replacement
  );
  v_definition := replace(
    v_definition, v_visual_tail_anchor, v_visual_tail_replacement
  );
  v_definition := replace(
    v_definition, v_not_found_anchor, v_not_found_replacement
  );
  v_definition := replace(
    v_definition, v_derivation_anchor, v_derivation_replacement
  );
  v_definition := replace(
    v_definition, v_evidence_anchor, v_evidence_replacement
  );
  v_definition := replace(
    v_definition, v_proof_anchor, v_proof_replacement
  );
  v_definition := replace(
    v_definition, v_return_anchor, v_return_replacement
  );
  v_definition := replace(
    v_definition, v_replay_return_anchor, v_replay_return_replacement
  );
  execute v_definition;
end;
$migration$;

do $migration$
declare
  v_definition text;
  v_visual_anchor text := $needle$
    and soak.visual_continuity_proven = true
$needle$;
  v_visual_replacement text := $replacement$
    and (
      (
        soak.schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v1'
        and soak.visual_continuity_proven = true
      )
      or (
        soak.schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v2'
        and soak.visual_continuity_proven = false
        and soak.proof_evidence
          -> 'platform_provider_response_receipt_consumed' = 'true'::jsonb
        and soak.proof_evidence
          -> 'canonical_reference_generation_receipt_consumed' = 'true'::jsonb
        and soak.proof_evidence
          -> 'canonical_reference_provenance_bound' = 'true'::jsonb
        and soak.proof_evidence
          -> 'perceptual_nonclone_checked' = 'true'::jsonb
      )
    )
$replacement$;
  v_return_anchor text := $needle$
    'visual_continuity_proven', true,
$needle$;
  v_return_replacement text := $replacement$
    'visual_continuity_proven', v_soak.visual_continuity_proven,
$replacement$;
begin
  select pg_get_functiondef(
    'public.read_current_external_runtime_pair_canary_v1(text,text,text,text,integer,text,text,text)'::regprocedure
  ) into v_definition;
  if v_definition is null
     or strpos(v_definition, v_visual_anchor) = 0
     or strpos(v_definition, v_return_anchor) = 0 then
    raise exception using
      errcode = '55000',
      message = 'receipt_bound_current_pair_canary_reader_source_mismatch';
  end if;
  v_definition := replace(
    v_definition, v_visual_anchor, v_visual_replacement
  );
  v_definition := replace(
    v_definition, v_return_anchor, v_return_replacement
  );
  execute v_definition;
end;
$migration$;

comment on function
  public.record_external_runtime_pair_production_canary_v3(
    uuid, text, text, integer, text, text, text
  ) is
  'Records a historical verifier-backed v1 proof or a current v2 first-identity proof bound to one immutable platform-provider-response generation receipt and its exact atomic consumption.';

comment on function
  public.record_external_runtime_pair_behavior_soak_canary_v2(
    uuid, text, text, integer, text, text, text
  ) is
  'Preserves every v1 natural-time and behavioral fence while requiring the established show-self post to consume one exact canonical-reference platform-provider-response receipt plus local perceptual nonclone evidence.';

notify pgrst, 'reload schema';
