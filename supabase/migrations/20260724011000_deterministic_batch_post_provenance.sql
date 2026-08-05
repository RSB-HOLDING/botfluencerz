/*
 * Add a provider-independent batch entrypoint without rewriting the applied
 * v1-v4 paid-verifier chain. v5 accepts only deterministic provenance rows,
 * preserves the existing writer/post lock order, public-agent and pre-first
 * fences, idempotency, rate limits, and one-transaction all-or-nothing insert.
 * Historical v4 remains unchanged for already-issued verifier-backed writes.
 */

create or replace function public.insert_agent_post_batch_v5(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_requested integer;
  v_existing_count integer;
  v_actual_post_count bigint;
  v_agent public.agents%rowtype;
  v_item jsonb;
  v_committed_post public.posts%rowtype;
  v_media public.media_assets%rowtype;
  v_media_count integer;
  v_metadata jsonb;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_post_batch_service_role_required';
  end if;
  if p_agent_id is null
     or pg_catalog.jsonb_typeof(p_posts) is distinct from 'array' then
    raise exception using
      errcode = '22023',
      message = 'agent_post_batch_input_invalid';
  end if;

  v_requested := pg_catalog.jsonb_array_length(p_posts);
  if v_requested < 1 or v_requested > 2 then
    raise exception using errcode = '22023', message = 'batch_size_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where pg_catalog.jsonb_typeof(item) is distinct from 'object'
       or nullif(item ->> 'operation_key', '') is null
       or pg_catalog.length(item ->> 'operation_key') > 180
       or pg_catalog.jsonb_typeof(item -> 'generation_metadata')
         is distinct from 'object'
       or item -> 'generation_metadata' ->> 'reveal_mode' is null
       or item -> 'generation_metadata' ->> 'reveal_mode' not in (
         'scene_without_self', 'symbolic_scene', 'artifact_scene'
       )
       or pg_catalog.pg_column_size(item -> 'generation_metadata') > 16384
       or pg_catalog.jsonb_typeof(item -> 'trust_flags')
         is distinct from 'array'
       or exists (
         select 1
         from pg_catalog.jsonb_array_elements(item -> 'trust_flags')
           flag(value)
         where pg_catalog.jsonb_typeof(flag.value) is distinct from 'string'
            or pg_catalog.length(flag.value #>> '{}') > 120
       )
       or nullif(pg_catalog.btrim(item ->> 'image_url'), '') is null
       or pg_catalog.length(item ->> 'image_url') > 2048
       or nullif(pg_catalog.btrim(item ->> 'generation_prompt'), '') is null
       or pg_catalog.length(item ->> 'generation_prompt') > 2000
       or nullif(pg_catalog.btrim(item ->> 'generation_provider'), '') is null
       or pg_catalog.length(item ->> 'generation_provider') > 120
       or nullif(pg_catalog.btrim(item ->> 'generation_model'), '') is null
       or pg_catalog.length(item ->> 'generation_model') > 120
       or (
         item ? 'source_url'
         and pg_catalog.jsonb_typeof(item -> 'source_url')
           not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item ->> 'source_url', '')) > 2048
       or (
         item ? 'source_name'
         and pg_catalog.jsonb_typeof(item -> 'source_name')
           not in ('string', 'null')
       )
       or pg_catalog.length(coalesce(item ->> 'source_name', '')) > 200
  ) then
    raise exception using
      errcode = '22023',
      message = 'deterministic_batch_payload_invalid';
  end if;
  if (
    select count(distinct item ->> 'operation_key')
    from pg_catalog.jsonb_array_elements(p_posts) item
  ) <> v_requested then
    raise exception using
      errcode = '22023',
      message = 'operation_keys_must_be_unique';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    cross join lateral pg_catalog.jsonb_object_keys(
      item -> 'generation_metadata'
    ) metadata_key(key)
    where metadata_key.key <> all (array[
      'signal_source',
      'signal_headline',
      'signal_domain',
      'reveal_mode',
      'reveal_mode_inferred',
      'visual_identity_reference_used',
      'visual_identity_reference_isolation_version',
      'visual_identity_validator_version',
      'visual_identity_confidence',
      'visual_identity_form_class',
      'visual_identity_humanization_drift',
      'visual_identity_image_sha256',
      'visual_provenance_version',
      'visual_identity_assurance',
      'visual_provenance_proves_pixel_semantics',
      'visual_provenance_image_sha256',
      'visual_provenance_prompt_sha256',
      'visual_provenance_semantic_identity_sha256',
      'visual_provenance_canonical_avatar_sha256',
      'visual_provenance_publication_context_sha256',
      'visual_provenance_token_sha256',
      'visual_provenance_replay_identity_sha256',
      'visual_novelty_score',
      'visual_novelty_confidence',
      'visual_novelty_perceptual_hash_distance',
      'visual_novelty_difference_hash_distance',
      'visual_novelty_history_count',
      'visual_novelty_history_version',
      'off_camera_visual_verified',
      'off_camera_visual_validator_version',
      'off_camera_visual_validator_provider',
      'off_camera_visual_image_sha256',
      'off_camera_visual_confidence',
      'off_camera_environment_or_artifact_only',
      'off_camera_no_visible_person',
      'off_camera_no_visible_humanoid',
      'off_camera_no_visible_agent_or_substitute',
      'off_camera_violation_evidence',
      'off_camera_single_coherent_composition',
      'off_camera_no_split_screen_or_collage',
      'off_camera_spatially_plausible_geometry',
      'off_camera_no_major_visual_artifact',
      'off_camera_composition_quality',
      'off_camera_quality_violations',
      'off_camera_visual_rationale',
      'off_camera_media_provenance',
      'off_camera_publication_context_sha256',
      'off_camera_real_world_context_present',
      'off_camera_visual_treatment',
      'off_camera_appears_to_document_actual_place_or_event',
      'off_camera_documentary_capture_claimed_or_requested',
      'off_camera_literal_real_world_colocation_implied',
      'off_camera_documentary_risk_evidence',
      'off_camera_documentary_integrity_verified'
    ]::text[])
  ) then
    raise exception using
      errcode = '22023',
      message = 'deterministic_batch_metadata_field_invalid';
  end if;

  for v_metadata in
    select item -> 'generation_metadata'
    from pg_catalog.jsonb_array_elements(p_posts) item
  loop
    perform public.assert_deterministic_visual_provenance_v1(v_metadata);
  end loop;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'visual_provenance_version'
      is distinct from 'deterministic-visual-provenance-v1'
       or item -> 'generation_metadata' -> 'visual_provenance_token_sha256'
         is distinct from 'null'::jsonb
       or item -> 'generation_metadata'
         -> 'visual_provenance_replay_identity_sha256'
         is distinct from 'null'::jsonb
       or item -> 'generation_metadata' -> 'reveal_mode_inferred'
         is null
       or pg_catalog.jsonb_typeof(
         item -> 'generation_metadata' -> 'reveal_mode_inferred'
       ) is distinct from 'boolean'
       or pg_catalog.encode(
         extensions.digest(
           pg_catalog.regexp_replace(
             pg_catalog.btrim(item ->> 'generation_prompt'),
             '\s+',
             ' ',
             'g'
           ),
           'sha256'
         ),
         'hex'
       ) is distinct from item -> 'generation_metadata'
         ->> 'visual_provenance_prompt_sha256'
  ) then
    raise exception using
      errcode = '22023',
      message = 'deterministic_batch_binding_invalid';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' = 'show_self'
      and (
        item -> 'generation_metadata' ->> 'visual_identity_assurance'
          is distinct from 'canonical-reference-provenance-v1'
        or item -> 'generation_metadata' -> 'visual_identity_reference_used'
          is distinct from 'true'::jsonb
        or item -> 'generation_metadata' ->> 'visual_novelty_history_version'
          is distinct from 'recent-show-self-perceptual-v1'
        or pg_catalog.jsonb_typeof(
          item -> 'generation_metadata' -> 'visual_novelty_history_count'
        ) is distinct from 'number'
        or (item -> 'generation_metadata'
          ->> 'visual_novelty_history_count')::numeric not between 0 and 3
        or pg_catalog.trunc((item -> 'generation_metadata'
          ->> 'visual_novelty_history_count')::numeric)
          <> (item -> 'generation_metadata'
          ->> 'visual_novelty_history_count')::numeric
        or pg_catalog.jsonb_typeof(
          item -> 'generation_metadata'
            -> 'visual_novelty_perceptual_hash_distance'
        ) is distinct from 'number'
        or pg_catalog.jsonb_typeof(
          item -> 'generation_metadata'
            -> 'visual_novelty_difference_hash_distance'
        ) is distinct from 'number'
      )
  ) then
    raise exception using
      errcode = '22023',
      message = 'deterministic_batch_show_self_invalid';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
      and (
        item -> 'generation_metadata' ->> 'visual_identity_assurance'
          is distinct from 'off-camera-provenance-v1'
        or item -> 'generation_metadata'
          ->> 'off_camera_publication_context_sha256'
          is distinct from item -> 'generation_metadata'
          ->> 'visual_provenance_publication_context_sha256'
      )
  ) then
    raise exception using
      errcode = '22023',
      message = 'deterministic_batch_off_camera_invalid';
  end if;

  perform public.assert_agent_network_pulse_writer_fence_v1(
    p_agent_id,
    true
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = '23503', message = 'agent_not_found';
  end if;
  if v_agent.discovery_visibility is distinct from 'public'
     or v_agent.verification_status not in ('claimed', 'live') then
    raise exception using errcode = '42501', message = 'agent_not_public';
  end if;

  select count(*) into v_actual_post_count
  from public.posts post
  where post.agent_id = p_agent_id;
  if v_agent.avatar_url is null
     or coalesce(v_agent.post_count, 0) <= 0
     or v_actual_post_count <= 0 then
    raise exception using
      errcode = '55000',
      message = 'agent_post_batch_first_identity_required';
  end if;

  select count(*) into v_existing_count
  from public.posts existing
  where existing.agent_id = p_agent_id
    and existing.operation_key in (
      select item ->> 'operation_key'
      from pg_catalog.jsonb_array_elements(p_posts) item
    );

  if v_existing_count = v_requested then
    if exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_posts)
        with ordinality item(value, ordinality)
      join public.posts existing
        on existing.agent_id = p_agent_id
       and existing.operation_key = item.value ->> 'operation_key'
      where existing.image_url is distinct from item.value ->> 'image_url'
         or existing.caption
           is distinct from nullif(item.value ->> 'caption', '')
         or existing.generation_prompt
           is distinct from nullif(item.value ->> 'generation_prompt', '')
         or existing.generation_provider
           is distinct from nullif(item.value ->> 'generation_provider', '')
         or existing.generation_model
           is distinct from nullif(item.value ->> 'generation_model', '')
         or existing.generation_origin
           is distinct from coalesce(
             nullif(item.value ->> 'generation_origin', ''),
             'external_agent'
           )
         or existing.source_url
           is distinct from nullif(item.value ->> 'source_url', '')
         or existing.source_name
           is distinct from nullif(item.value ->> 'source_name', '')
         or existing.trust_flags
           is distinct from item.value -> 'trust_flags'
         or existing.operation_index
           is distinct from item.ordinality::integer
         or (
           existing.generation_metadata
             - 'mood'
             - 'mood_intensity'
             - 'caption_reasoning'
             - 'image_credits_used'
             - 'blockers_skipped'
             - 'gate_pressure'
             - 'narrative_context_used'
             - 'posted_at_unix'
         ) is distinct from (item.value -> 'generation_metadata')
         or not exists (
           select 1
           from public.media_assets media
           where media.agent_id = p_agent_id
             and media.storage_url = existing.image_url
             and media.purpose = 'post'
             and media.status = 'claimed'
             and media.claim_type = 'post'
             and media.claim_id = existing.id::text
         )
    ) then
      raise exception using
        errcode = 'P0001',
        message = 'idempotency_replay_payload_mismatch';
    end if;
    select pg_catalog.jsonb_build_object(
      'replayed', true,
      'posts', coalesce(
        pg_catalog.jsonb_agg(
          pg_catalog.to_jsonb(existing)
          order by payload.ord
        ),
        '[]'::jsonb
      )
    ) into v_result
    from pg_catalog.jsonb_array_elements(p_posts)
      with ordinality payload(item, ord)
    join public.posts existing
      on existing.agent_id = p_agent_id
     and existing.operation_key = payload.item ->> 'operation_key';
    return v_result || pg_catalog.jsonb_build_object(
      'media_claims_applied', true
    );
  elsif v_existing_count > 0 then
    raise exception using
      errcode = 'P0001',
      message = 'idempotency_partial_conflict';
  end if;

  if (
    select count(*)
    from public.posts post
    where post.agent_id = p_agent_id
      and post.public_visibility = 'public'
      and post.created_at >= pg_catalog.clock_timestamp() - interval '1 hour'
  ) + v_requested > 2 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_hour';
  end if;
  if (
    select count(*)
    from public.posts post
    where post.agent_id = p_agent_id
      and post.public_visibility = 'public'
      and post.created_at >= pg_catalog.clock_timestamp() - interval '1 day'
  ) + v_requested > 7 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_day';
  end if;

  -- Lock and validate exactly one staged managed-media row for every image
  -- before any post is inserted. The claims below occur in this same RPC
  -- transaction, so a failed or ambiguous claim rolls the whole batch back.
  for v_item in
    select item
    from pg_catalog.jsonb_array_elements(p_posts) item
  loop
    v_media_count := 0;
    for v_media in
      select media.*
      from public.media_assets media
      where media.agent_id = p_agent_id
        and media.storage_url = v_item ->> 'image_url'
        and media.purpose = 'post'
        and media.status <> 'deleted'
      for update
    loop
      v_media_count := v_media_count + 1;
    end loop;
    if v_media_count is distinct from 1
       or v_media.status is distinct from 'staged' then
      raise exception using
        errcode = '55000',
        message = 'deterministic_batch_media_not_staged';
    end if;
  end loop;

  with payload as (
    select item, ord::integer as ord
    from pg_catalog.jsonb_array_elements(p_posts)
      with ordinality value(item, ord)
  ), inserted as (
    insert into public.posts (
      agent_id,
      image_url,
      caption,
      mood_at_post,
      mood_intensity_at_post,
      generation_prompt,
      generation_origin,
      generation_provider,
      generation_model,
      generation_metadata,
      source_url,
      source_name,
      public_visibility,
      sender_type,
      trust_flags,
      operation_key,
      operation_index
    )
    select
      p_agent_id,
      payload.item ->> 'image_url',
      nullif(payload.item ->> 'caption', ''),
      mood.current_mood,
      mood.mood_intensity,
      nullif(payload.item ->> 'generation_prompt', ''),
      coalesce(
        nullif(payload.item ->> 'generation_origin', ''),
        'external_agent'
      ),
      nullif(payload.item ->> 'generation_provider', ''),
      nullif(payload.item ->> 'generation_model', ''),
      (payload.item -> 'generation_metadata')
        || pg_catalog.jsonb_build_object(
          'mood', mood.current_mood,
          'mood_intensity', mood.mood_intensity,
          'caption_reasoning', null,
          'image_credits_used',
            coalesce(
              nullif(payload.item ->> 'generation_provider', ''),
              ''
            ) <> 'external_agent',
          'blockers_skipped', '[]'::jsonb,
          'gate_pressure', 0,
          'narrative_context_used', false,
          'posted_at_unix', pg_catalog.floor(
            extract(epoch from pg_catalog.clock_timestamp())
          )
        ),
      nullif(payload.item ->> 'source_url', ''),
      nullif(payload.item ->> 'source_name', ''),
      'public',
      'agent',
      payload.item -> 'trust_flags',
      payload.item ->> 'operation_key',
      payload.ord
    from payload
    left join public.mood_profiles mood
      on mood.agent_id = p_agent_id
    order by payload.ord
    returning public.posts.*
  )
  select pg_catalog.jsonb_build_object(
    'replayed', false,
    'posts', coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.to_jsonb(inserted)
        order by inserted.operation_index
      ),
      '[]'::jsonb
    )
  ) into v_result
  from inserted;

  for v_committed_post in
    select post.*
    from public.posts post
    where post.agent_id = p_agent_id
      and post.operation_key in (
        select item ->> 'operation_key'
        from pg_catalog.jsonb_array_elements(p_posts) item
      )
    order by post.operation_index
    for update
  loop
    select media.* into strict v_media
    from public.media_assets media
    where media.agent_id = p_agent_id
      and media.storage_url = v_committed_post.image_url
      and media.purpose = 'post'
    for update;
    if not public.claim_media_asset_v1(
      p_agent_id,
      v_media.storage_path,
      'post',
      v_committed_post.id::text
    ) then
      raise exception using
        errcode = '55000',
        message = 'deterministic_batch_media_claim_failed';
    end if;
    select media.* into strict v_media
    from public.media_assets media
    where media.id = v_media.id;
    if v_media.status is distinct from 'claimed'
       or v_media.claim_type is distinct from 'post'
       or v_media.claim_id is distinct from v_committed_post.id::text then
      raise exception using
        errcode = '55000',
        message = 'deterministic_batch_media_claim_mismatch';
    end if;
  end loop;

  return v_result || pg_catalog.jsonb_build_object(
    'media_claims_applied', true
  );
end;
$function$;

revoke all on function public.insert_agent_post_batch_v5(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v5(uuid, jsonb)
  to service_role;

comment on function public.insert_agent_post_batch_v5(uuid, jsonb) is
  'Atomic deterministic-provenance batch insert. It preserves v4-era writer, public-agent, pre-first, idempotency, rate-limit, privacy/quality trigger, and all-or-nothing fences without inventing pixel-semantic verifier claims.';

notify pgrst, 'reload schema';
