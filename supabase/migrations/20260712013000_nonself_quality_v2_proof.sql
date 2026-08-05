/*
 * Persist and enforce the complete environment-artifact-quality-v2 proof.
 *
 * The existing v1 batch RPC has a deliberately closed metadata allowlist. A
 * v2 wrapper validates the additional quality fields, delegates the atomic
 * insert/rate-limit/idempotency work to v1, and merges only the validated
 * fields before the outer transaction commits. The deferred constraint reads
 * the final row state, so direct single inserts and wrapped batch inserts share
 * one database-boundary invariant without weakening the v1 allowlist.
 */

create or replace function public.assert_nonself_quality_v2_metadata(
  p_metadata jsonb
)
returns void
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
begin
  if pg_catalog.jsonb_typeof(p_metadata) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'nonself_quality_v2_metadata_invalid';
  end if;

  if p_metadata ->> 'reveal_mode' = 'show_self'
     or p_metadata ->> 'off_camera_visual_validator_version'
       is distinct from 'environment-artifact-quality-v2' then
    return;
  end if;

  if p_metadata -> 'off_camera_visual_verified' is distinct from 'true'::jsonb
     or p_metadata ->> 'off_camera_visual_validator_provider' not in ('openclaw', 'openai')
     or coalesce(p_metadata ->> 'off_camera_visual_image_sha256', '') !~ '^[0-9a-f]{64}$'
     or not (
       case
         when pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_visual_confidence') = 'number'
           then (p_metadata ->> 'off_camera_visual_confidence')::numeric between 90 and 100
         else false
       end
     )
     or p_metadata -> 'off_camera_environment_or_artifact_only' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_no_visible_person' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_no_visible_humanoid' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_no_visible_agent_or_substitute' is distinct from 'true'::jsonb
     or pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_violation_evidence') is distinct from 'array'
     or pg_catalog.jsonb_array_length(
       case
         when pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_violation_evidence') = 'array'
           then p_metadata -> 'off_camera_violation_evidence'
         else '[]'::jsonb
       end
     ) <> 0
     or p_metadata -> 'off_camera_single_coherent_composition' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_no_split_screen_or_collage' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_spatially_plausible_geometry' is distinct from 'true'::jsonb
     or p_metadata -> 'off_camera_no_major_visual_artifact' is distinct from 'true'::jsonb
     or not (
       case
         when pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_composition_quality') = 'number'
           then (p_metadata ->> 'off_camera_composition_quality')::numeric between 80 and 100
         else false
       end
     )
     or pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_quality_violations') is distinct from 'array'
     or pg_catalog.jsonb_array_length(
       case
         when pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_quality_violations') = 'array'
           then p_metadata -> 'off_camera_quality_violations'
         else '[]'::jsonb
       end
     ) <> 0
     or nullif(pg_catalog.btrim(p_metadata ->> 'off_camera_visual_rationale'), '') is null
     or pg_catalog.length(p_metadata ->> 'off_camera_visual_rationale') > 360 then
    raise exception using errcode = '22023', message = 'nonself_quality_v2_proof_invalid';
  end if;
end;
$function$;

create or replace function public.enforce_nonself_quality_v2_post()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  current_metadata jsonb;
begin
  select p.generation_metadata into current_metadata
  from public.posts p
  where p.id = new.id;

  if found then
    perform public.assert_nonself_quality_v2_metadata(current_metadata);
  end if;
  return null;
end;
$function$;

drop trigger if exists posts_nonself_quality_v2_proof on public.posts;
create constraint trigger posts_nonself_quality_v2_proof
after insert or update of generation_metadata on public.posts
deferrable initially deferred
for each row execute function public.enforce_nonself_quality_v2_post();

revoke all on function public.assert_nonself_quality_v2_metadata(jsonb)
  from public, anon, authenticated;
revoke all on function public.enforce_nonself_quality_v2_post()
  from public, anon, authenticated;

create or replace function public.insert_agent_post_batch_v2(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  legacy_posts jsonb;
  base_result jsonb;
  final_result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception using errcode = '22023', message = 'posts_must_be_array';
  end if;

  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
      and (
        item -> 'generation_metadata' ->> 'off_camera_visual_validator_version'
          is distinct from 'environment-artifact-quality-v2'
        or item -> 'generation_metadata' -> 'off_camera_single_coherent_composition'
          is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_no_split_screen_or_collage'
          is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_spatially_plausible_geometry'
          is distinct from 'true'::jsonb
        or item -> 'generation_metadata' -> 'off_camera_no_major_visual_artifact'
          is distinct from 'true'::jsonb
        or not (
          case
            when pg_catalog.jsonb_typeof(
              item -> 'generation_metadata' -> 'off_camera_composition_quality'
            ) = 'number'
              then (item -> 'generation_metadata' ->> 'off_camera_composition_quality')::numeric
                between 80 and 100
            else false
          end
        )
        or pg_catalog.jsonb_typeof(
          item -> 'generation_metadata' -> 'off_camera_quality_violations'
        ) is distinct from 'array'
        or pg_catalog.jsonb_array_length(
          case
            when pg_catalog.jsonb_typeof(
              item -> 'generation_metadata' -> 'off_camera_quality_violations'
            ) = 'array'
              then item -> 'generation_metadata' -> 'off_camera_quality_violations'
            else '[]'::jsonb
          end
        ) <> 0
        or nullif(
          pg_catalog.btrim(
            item -> 'generation_metadata' ->> 'off_camera_visual_rationale'
          ),
          ''
        ) is null
      )
  ) then
    raise exception using errcode = '22023', message = 'trusted_off_camera_quality_v2_proof_invalid';
  end if;

  select pg_catalog.jsonb_agg(
    pg_catalog.jsonb_set(
      item,
      '{generation_metadata}',
      (item -> 'generation_metadata') - array[
        'off_camera_single_coherent_composition',
        'off_camera_no_split_screen_or_collage',
        'off_camera_spatially_plausible_geometry',
        'off_camera_no_major_visual_artifact',
        'off_camera_composition_quality',
        'off_camera_quality_violations',
        'off_camera_visual_rationale'
      ]::text[],
      false
    ) order by ord
  ) into legacy_posts
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord);

  base_result := public.insert_agent_post_batch_v1(p_agent_id, legacy_posts);

  -- An idempotent replay must be a read, never a metadata rewrite. The v1
  -- result already contains the complete committed rows (including v2 proof
  -- fields from the original transaction), so return it byte-for-byte.
  if coalesce((base_result ->> 'replayed')::boolean, false) then
    return base_result;
  end if;

  update public.posts p
  set generation_metadata = p.generation_metadata || pg_catalog.jsonb_build_object(
    'off_camera_single_coherent_composition',
      payload.item -> 'generation_metadata' -> 'off_camera_single_coherent_composition',
    'off_camera_no_split_screen_or_collage',
      payload.item -> 'generation_metadata' -> 'off_camera_no_split_screen_or_collage',
    'off_camera_spatially_plausible_geometry',
      payload.item -> 'generation_metadata' -> 'off_camera_spatially_plausible_geometry',
    'off_camera_no_major_visual_artifact',
      payload.item -> 'generation_metadata' -> 'off_camera_no_major_visual_artifact',
    'off_camera_composition_quality',
      payload.item -> 'generation_metadata' -> 'off_camera_composition_quality',
    'off_camera_quality_violations',
      payload.item -> 'generation_metadata' -> 'off_camera_quality_violations',
    'off_camera_visual_rationale',
      payload.item -> 'generation_metadata' -> 'off_camera_visual_rationale'
  )
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  where p.agent_id = p_agent_id
    and p.operation_key = payload.item ->> 'operation_key'
    and payload.item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self';

  select pg_catalog.jsonb_build_object(
    'replayed', coalesce((base_result ->> 'replayed')::boolean, false),
    'posts', coalesce(
      pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) order by payload.ord),
      '[]'::jsonb
    )
  ) into final_result
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  join public.posts p
    on p.agent_id = p_agent_id
   and p.operation_key = payload.item ->> 'operation_key';

  return final_result;
end;
$function$;

revoke all on function public.insert_agent_post_batch_v2(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v2(uuid, jsonb)
  to service_role;
