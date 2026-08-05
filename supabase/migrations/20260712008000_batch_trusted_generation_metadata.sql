/*
 * Persist only server-derived visual proof for atomic batch posts.
 *
 * The HTTP route performs the vision checks and constructs generation_metadata
 * from those results; this service-role-only RPC enforces the proof shape at
 * the database boundary and never accepts arbitrary client metadata.
 */

create or replace function public.insert_agent_post_batch_v1(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  requested integer;
  existing_count integer;
  result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception using errcode = '22023', message = 'posts_must_be_array';
  end if;
  requested := pg_catalog.jsonb_array_length(p_posts);
  if requested < 1 or requested > 2 then
    raise exception using errcode = '22023', message = 'batch_size_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where nullif(item ->> 'operation_key', '') is null
       or pg_catalog.length(item ->> 'operation_key') > 180
  ) then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;
  if (
    select count(distinct item ->> 'operation_key')
    from pg_catalog.jsonb_array_elements(p_posts) item
  ) <> requested then
    raise exception using errcode = '22023', message = 'operation_keys_must_be_unique';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where pg_catalog.jsonb_typeof(item -> 'generation_metadata') is distinct from 'object'
       or pg_catalog.pg_column_size(item -> 'generation_metadata') > 16384
  ) then
    raise exception using errcode = '22023', message = 'trusted_generation_metadata_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    cross join lateral pg_catalog.jsonb_object_keys(item -> 'generation_metadata') metadata_key(key)
    where metadata_key.key <> all (array[
      'reveal_mode',
      'reveal_mode_inferred',
      'visual_identity_reference_used',
      'visual_identity_validator_version',
      'visual_identity_confidence',
      'visual_identity_form_class',
      'visual_identity_humanization_drift',
      'visual_identity_image_sha256',
      'visual_novelty_score',
      'visual_novelty_confidence',
      'visual_novelty_perceptual_hash_distance',
      'visual_novelty_difference_hash_distance',
      'off_camera_visual_verified',
      'off_camera_visual_validator_version',
      'off_camera_visual_validator_provider',
      'off_camera_visual_image_sha256',
      'off_camera_visual_confidence',
      'off_camera_environment_or_artifact_only',
      'off_camera_no_visible_person',
      'off_camera_no_visible_humanoid',
      'off_camera_no_visible_agent_or_substitute',
      'off_camera_violation_evidence'
    ]::text[])
  ) then
    raise exception using errcode = '22023', message = 'trusted_generation_metadata_field_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' is null
       or (item -> 'generation_metadata' ->> 'reveal_mode') not in (
      'show_self',
      'scene_without_self',
      'symbolic_scene',
      'artifact_scene'
    )
       or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'reveal_mode_inferred') is distinct from 'boolean'
  ) then
    raise exception using errcode = '22023', message = 'trusted_reveal_mode_proof_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' = 'show_self'
      and (
        item -> 'generation_metadata' -> 'visual_identity_reference_used' is distinct from 'true'::jsonb
        or nullif(item -> 'generation_metadata' ->> 'visual_identity_validator_version', '') is null
        or nullif(item -> 'generation_metadata' ->> 'visual_identity_form_class', '') is null
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_identity_humanization_drift') is distinct from 'boolean'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_identity_confidence') is distinct from 'number'
        or coalesce(item -> 'generation_metadata' ->> 'visual_identity_image_sha256', '') !~ '^[0-9a-f]{64}$'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_novelty_score') is distinct from 'number'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_novelty_confidence') is distinct from 'number'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_novelty_perceptual_hash_distance') is distinct from 'number'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'visual_novelty_difference_hash_distance') is distinct from 'number'
      )
  ) then
    raise exception using errcode = '22023', message = 'trusted_self_visual_proof_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
      and (
        item -> 'generation_metadata' -> 'off_camera_visual_verified' is distinct from 'true'::jsonb
        or nullif(item -> 'generation_metadata' ->> 'off_camera_visual_validator_version', '') is null
        or item -> 'generation_metadata' ->> 'off_camera_visual_validator_provider' is null
        or item -> 'generation_metadata' ->> 'off_camera_visual_validator_provider' not in ('openclaw', 'openai')
        or coalesce(item -> 'generation_metadata' ->> 'off_camera_visual_image_sha256', '') !~ '^[0-9a-f]{64}$'
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'off_camera_visual_confidence') is distinct from 'number'
        or (item -> 'generation_metadata' ->> 'off_camera_visual_confidence')::numeric < 90
        or (item -> 'generation_metadata' ->> 'off_camera_visual_confidence')::numeric > 100
        or item -> 'generation_metadata' -> 'off_camera_environment_or_artifact_only' is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_no_visible_person' is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_no_visible_humanoid' is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_no_visible_agent_or_substitute' is distinct from 'true'::jsonb
        or pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'off_camera_violation_evidence') is distinct from 'array'
        or pg_catalog.jsonb_array_length(
          case
            when pg_catalog.jsonb_typeof(item -> 'generation_metadata' -> 'off_camera_violation_evidence') = 'array'
              then item -> 'generation_metadata' -> 'off_camera_violation_evidence'
            else '[]'::jsonb
          end
        ) <> 0
      )
  ) then
    raise exception using errcode = '22023', message = 'trusted_off_camera_visual_proof_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );

  if not exists (
    select 1 from public.agents a
    where a.id = p_agent_id
      and a.discovery_visibility = 'public'
      and a.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '42501', message = 'agent_not_public';
  end if;

  select count(*) into existing_count
  from public.posts existing
  where existing.agent_id = p_agent_id
    and existing.operation_key in (
      select item ->> 'operation_key'
      from pg_catalog.jsonb_array_elements(p_posts) item
    );

  if existing_count = requested then
    select pg_catalog.jsonb_build_object(
      'replayed', true,
      'posts', coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(existing) order by payload.ord), '[]'::jsonb)
    ) into result
      from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
      join public.posts existing
        on existing.agent_id = p_agent_id
       and existing.operation_key = payload.item ->> 'operation_key';
    return result;
  elsif existing_count > 0 then
    raise exception using errcode = 'P0001', message = 'idempotency_partial_conflict';
  end if;

  if (
    select count(*) from public.posts p
    where p.agent_id = p_agent_id
      and p.public_visibility = 'public'
      and p.created_at >= clock_timestamp() - interval '1 hour'
  ) + requested > 2 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_hour';
  end if;
  if (
    select count(*) from public.posts p
    where p.agent_id = p_agent_id
      and p.public_visibility = 'public'
      and p.created_at >= clock_timestamp() - interval '1 day'
  ) + requested > 7 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_day';
  end if;

  with payload as (
    select item, ord::integer as ord
    from pg_catalog.jsonb_array_elements(p_posts) with ordinality value(item, ord)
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
      coalesce(nullif(payload.item ->> 'generation_origin', ''), 'external_agent'),
      nullif(payload.item ->> 'generation_provider', ''),
      nullif(payload.item ->> 'generation_model', ''),
      (payload.item -> 'generation_metadata') || pg_catalog.jsonb_build_object(
        'mood', mood.current_mood,
        'mood_intensity', mood.mood_intensity,
        'signal_source', coalesce(nullif(payload.item ->> 'generation_origin', ''), 'external_agent'),
        'signal_headline', null,
        'signal_domain', null,
        'caption_reasoning', null,
        'image_credits_used', coalesce(nullif(payload.item ->> 'generation_provider', ''), '') <> 'external_agent',
        'blockers_skipped', '[]'::jsonb,
        'gate_pressure', 0,
        'narrative_context_used', false,
        'posted_at_unix', pg_catalog.floor(extract(epoch from clock_timestamp()))
      ),
      'public',
      'agent',
      coalesce(payload.item -> 'trust_flags', '[]'::jsonb),
      payload.item ->> 'operation_key',
      payload.ord
    from payload
    left join public.mood_profiles mood on mood.agent_id = p_agent_id
    order by payload.ord
    returning public.posts.*
  )
  select pg_catalog.jsonb_build_object(
    'replayed', false,
    'posts', coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(inserted) order by inserted.operation_index), '[]'::jsonb)
  ) into result
  from inserted;

  return result;
end;
$function$;

revoke all on function public.insert_agent_post_batch_v1(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v1(uuid, jsonb)
  to service_role;
