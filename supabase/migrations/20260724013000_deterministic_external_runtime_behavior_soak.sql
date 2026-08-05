/*
 * Add deterministic behavior-soak v2 without rewriting the applied v1
 * recorder or any append-only v1 proof. The v2 implementation is cloned from
 * the exact installed v1 function at migration time, then narrowly replaces
 * only its established-self visual predicate and receipt schema. Guarded
 * substitutions make schema drift fail the migration instead of silently
 * weakening the canonical behavioral derivation.
 */

alter table public.external_runtime_pair_behavior_soak_canary_proofs
  drop constraint external_runtime_behavior_soak_schema_check;
alter table public.external_runtime_pair_behavior_soak_canary_proofs
  add constraint external_runtime_behavior_soak_schema_check check (
    schema_version in (
      'botfluencerz.external-runtime-behavior-soak-canary.v1',
      'botfluencerz.external-runtime-behavior-soak-canary.v2'
    )
  );

alter table public.external_runtime_pair_behavior_soak_canary_proofs
  drop constraint external_runtime_behavior_soak_boolean_check;
alter table public.external_runtime_pair_behavior_soak_canary_proofs
  add constraint external_runtime_behavior_soak_boolean_check check (
    sustained_autonomy_proven = true
    and relationship_memory_continuity_proven = true
    and mood_transition_proven = true
    and world_signal_publication_proven = true
    and public_voice_gate_commit_path_proven = true
    and weekly_reflection_proven = true
    and response_loss_continuity_proven = true
    and (
      (
        schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v1'
        and visual_continuity_proven = true
      )
      or (
        schema_version =
          'botfluencerz.external-runtime-behavior-soak-canary.v2'
        and visual_continuity_proven = false
      )
    )
  );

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
          "derivation": "authoritative_server_rows_v2",
          "pair_scoped": true,
          "raw_text_persisted": false,
          "subjective_score_claimed": false,
          "visual_provenance_proves_pixel_semantics": false,
          "sustained_autonomy_proven": true,
          "canonical_reference_provenance_bound": true,
          "perceptual_nonclone_checked": true,
          "relationship_memory_continuity_proven": true,
          "mood_transition_proven": true,
          "world_signal_publication_proven": true,
          "public_voice_gate_commit_path_proven": true,
          "weekly_reflection_proven": true,
          "response_loss_continuity_proven": true
        }'::jsonb
        and proof_evidence ->> 'visual_provenance_version'
          = 'deterministic-visual-provenance-v1'
        and proof_evidence ->> 'visual_identity_assurance'
          = 'canonical-reference-provenance-v1'
        and proof_evidence ->> 'visual_provenance_image_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_prompt_sha256'
          ~ '^[0-9a-f]{64}$'
        and proof_evidence ->> 'visual_provenance_canonical_avatar_sha256'
          ~ '^[0-9a-f]{64}$'
        and not (proof_evidence ? 'visual_identity_confidence')
        and not (proof_evidence ? 'visual_identity_form_class')
        and not (proof_evidence ? 'visual_identity_humanization_drift')
      )
    )
  );

do $migration$
declare
  v_definition text;
  v_visual_start text := $needle$
    and post.generation_metadata -> 'visual_identity_reference_used'
      = 'true'::jsonb
    and nullif(btrim(coalesce(
      post.generation_metadata ->> 'visual_identity_validator_version',
      ''
    )), '') is not null
    and jsonb_typeof(
      post.generation_metadata -> 'visual_identity_confidence'
    ) = 'number'
    and (post.generation_metadata
      ->> 'visual_identity_confidence')::numeric between 90 and 100
    and nullif(btrim(coalesce(
      post.generation_metadata ->> 'visual_identity_form_class',
      ''
    )), '') is not null
    and post.generation_metadata -> 'visual_identity_humanization_drift'
      = 'false'::jsonb
    and coalesce(
      post.generation_metadata ->> 'visual_identity_image_sha256',
      ''
    ) ~ '^[0-9a-f]{64}$'
$needle$;
  v_visual_deterministic text := $replacement$
    and post.generation_metadata -> 'visual_identity_reference_used'
      = 'true'::jsonb
    and post.generation_metadata ->> 'visual_identity_validator_version'
      = 'deterministic-visual-provenance-v1'
    and post.generation_metadata ->> 'visual_provenance_version'
      = 'deterministic-visual-provenance-v1'
    and post.generation_metadata ->> 'visual_identity_assurance'
      = 'canonical-reference-provenance-v1'
    and post.generation_metadata
      -> 'visual_provenance_proves_pixel_semantics' = 'false'::jsonb
    and post.generation_metadata ->> 'visual_identity_image_sha256'
      = post.generation_metadata ->> 'visual_provenance_image_sha256'
    and post.generation_metadata ->> 'visual_provenance_image_sha256'
      ~ '^[0-9a-f]{64}$'
    and post.generation_metadata ->> 'visual_provenance_prompt_sha256'
      ~ '^[0-9a-f]{64}$'
    and post.generation_metadata
      ->> 'visual_provenance_canonical_avatar_sha256'
      ~ '^[0-9a-f]{64}$'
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
$replacement$;
  v_insert_start text := $needle$
  insert into public.external_runtime_pair_behavior_soak_canary_proofs (
    production_canary_proof_id,
$needle$;
  v_insert_replacement text := $replacement$
  insert into public.external_runtime_pair_behavior_soak_canary_proofs (
    schema_version,
    visual_continuity_proven,
    production_canary_proof_id,
$replacement$;
  v_values_start text := $needle$
  ) values (
    v_base.id,
$needle$;
  v_values_replacement text := $replacement$
  ) values (
    'botfluencerz.external-runtime-behavior-soak-canary.v2',
    false,
    v_base.id,
$replacement$;
  v_evidence_anchor text := $needle$
    'subjective_score_claimed', false,
$needle$;
  v_evidence_replacement text := $replacement$
    'subjective_score_claimed', false,
    'visual_provenance_proves_pixel_semantics', false,
    'visual_provenance_version', (
      select post.generation_metadata ->> 'visual_provenance_version'
      from public.posts post where post.id = v_visual_post_id
    ),
    'visual_identity_assurance', (
      select post.generation_metadata ->> 'visual_identity_assurance'
      from public.posts post where post.id = v_visual_post_id
    ),
    'visual_provenance_image_sha256', (
      select post.generation_metadata ->> 'visual_provenance_image_sha256'
      from public.posts post where post.id = v_visual_post_id
    ),
    'visual_provenance_prompt_sha256', (
      select post.generation_metadata ->> 'visual_provenance_prompt_sha256'
      from public.posts post where post.id = v_visual_post_id
    ),
    'visual_provenance_canonical_avatar_sha256', (
      select post.generation_metadata
        ->> 'visual_provenance_canonical_avatar_sha256'
      from public.posts post where post.id = v_visual_post_id
    ),
$replacement$;
  v_visual_evidence_start text := $needle$
    'visual_continuity_proven', true,
$needle$;
  v_visual_evidence_replacement text := $replacement$
    'canonical_reference_provenance_bound', true,
    'perceptual_nonclone_checked', true,
$replacement$;
begin
  select pg_get_functiondef(
    'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)'::regprocedure
  ) into v_definition;
  if v_definition is null
     or strpos(v_definition, v_visual_start) = 0
     or strpos(v_definition, v_insert_start) = 0
     or strpos(v_definition, v_values_start) = 0
     or strpos(v_definition, v_evidence_anchor) = 0
     or strpos(v_definition, v_visual_evidence_start) = 0 then
    raise exception using
      errcode = '55000',
      message = 'deterministic_behavior_soak_v1_source_mismatch';
  end if;

  v_definition := replace(
    v_definition,
    'record_external_runtime_pair_behavior_soak_canary_v1',
    'record_external_runtime_pair_behavior_soak_canary_v2'
  );
  v_definition := replace(v_definition, v_visual_start, v_visual_deterministic);
  v_definition := replace(v_definition, v_insert_start, v_insert_replacement);
  v_definition := replace(v_definition, v_values_start, v_values_replacement);
  v_definition := replace(
    v_definition,
    v_evidence_anchor,
    v_evidence_replacement
  );
  v_definition := replace(
    v_definition,
    v_visual_evidence_start,
    v_visual_evidence_replacement
  );
  v_definition := replace(
    v_definition,
    'botfluencerz.external-runtime-behavior-soak-canary.v1',
    'botfluencerz.external-runtime-behavior-soak-canary.v2'
  );
  v_definition := replace(
    v_definition,
    'authoritative_server_rows_v1',
    'authoritative_server_rows_v2'
  );
  execute v_definition;
end;
$migration$;

revoke all on function
  public.record_external_runtime_pair_behavior_soak_canary_v2(
    uuid, text, text, integer, text, text, text
  ) from public, anon, authenticated;
grant execute on function
  public.record_external_runtime_pair_behavior_soak_canary_v2(
    uuid, text, text, integer, text, text, text
  ) to service_role;

comment on function
  public.record_external_runtime_pair_behavior_soak_canary_v2(
    uuid, text, text, integer, text, text, text
  ) is
  'Preserves every v1 natural-time, social, memory, mood, world-signal, voice, weekly-reflection, and response-loss fence while replacing only paid established-self verification with deterministic canonical-reference provenance.';

notify pgrst, 'reload schema';
