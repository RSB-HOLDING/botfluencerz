/*
 * Bind generated off-camera media to its publication context and prevent a
 * named real place or news story from being illustrated as fabricated
 * documentary evidence.
 *
 * Existing environment-artifact-quality-v2 rows remain valid and untouched.
 * New off-camera rows entering through batch v4 must carry the complete
 * environment-artifact-quality-v3-documentary proof. The wrapper temporarily
 * translates that proof to v2 so the existing v3 -> v2 -> v1 RPC chain keeps
 * ownership of atomic insertion, rate limits, idempotency, and its closed
 * metadata allowlists. Only after a new insert succeeds are the validated
 * documentary fields and validator version restored. Deferred constraints
 * then validate the final row state before commit.
 */

create or replace function public.assert_nonself_documentary_v3_metadata(
  p_metadata jsonb
)
returns void
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  media_provenance text;
  real_world_context_present boolean;
  visual_treatment text;
begin
  if pg_catalog.jsonb_typeof(p_metadata) is distinct from 'object' then
    raise exception using errcode = '22023', message = 'nonself_documentary_v3_metadata_invalid';
  end if;

  -- The v2 constraint continues to own legacy rows. Self-visible rows use the
  -- independent visual-identity proof and are outside this invariant.
  if p_metadata ->> 'reveal_mode' = 'show_self'
     or p_metadata ->> 'off_camera_visual_validator_version'
       is distinct from 'environment-artifact-quality-v3-documentary' then
    return;
  end if;

  if coalesce(p_metadata ->> 'reveal_mode', '') not in (
    'scene_without_self',
    'symbolic_scene',
    'artifact_scene'
  ) then
    raise exception using errcode = '22023', message = 'nonself_documentary_v3_reveal_mode_invalid';
  end if;

  -- A v3 documentary proof is also required to satisfy every v2 subject,
  -- composition, quality, confidence, provider, and image-digest invariant.
  perform public.assert_nonself_quality_v2_metadata(
    pg_catalog.jsonb_set(
      p_metadata,
      '{off_camera_visual_validator_version}',
      pg_catalog.to_jsonb('environment-artifact-quality-v2'::text),
      false
    )
  );

  if p_metadata -> 'off_camera_documentary_integrity_verified'
       is distinct from 'true'::jsonb
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_media_provenance'
     ) is distinct from 'string'
     or p_metadata ->> 'off_camera_media_provenance' not in (
       'generated',
       'verified_source_asset',
       'unknown'
     )
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_publication_context_sha256'
     ) is distinct from 'string'
     or coalesce(
       p_metadata ->> 'off_camera_publication_context_sha256',
       ''
     ) !~ '^[0-9a-f]{64}$'
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_real_world_context_present'
     ) is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_visual_treatment'
     ) is distinct from 'string'
     or p_metadata ->> 'off_camera_visual_treatment' not in (
       'documentary_real_world_scene',
       'conceptual_editorial',
       'staged_model_or_miniature',
       'illustration_or_diagram',
       'generic_non_evidentiary',
       'ambiguous'
     )
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_appears_to_document_actual_place_or_event'
     ) is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_documentary_capture_claimed_or_requested'
     ) is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_literal_real_world_colocation_implied'
     ) is distinct from 'boolean'
     or pg_catalog.jsonb_typeof(
       p_metadata -> 'off_camera_documentary_risk_evidence'
     ) is distinct from 'array'
     or pg_catalog.jsonb_array_length(
       case
         when pg_catalog.jsonb_typeof(
           p_metadata -> 'off_camera_documentary_risk_evidence'
         ) = 'array'
           then p_metadata -> 'off_camera_documentary_risk_evidence'
         else '[]'::jsonb
       end
     ) > 12
     or exists (
       select 1
       from pg_catalog.jsonb_array_elements(
         case
           when pg_catalog.jsonb_typeof(
             p_metadata -> 'off_camera_documentary_risk_evidence'
           ) = 'array'
             then p_metadata -> 'off_camera_documentary_risk_evidence'
           else '[]'::jsonb
         end
       ) risk_item(value)
       where pg_catalog.jsonb_typeof(risk_item.value) is distinct from 'string'
          or nullif(pg_catalog.btrim(risk_item.value #>> '{}'), '') is null
          or pg_catalog.length(risk_item.value #>> '{}') > 180
     ) then
    raise exception using errcode = '22023', message = 'nonself_documentary_v3_proof_invalid';
  end if;

  media_provenance := p_metadata ->> 'off_camera_media_provenance';
  real_world_context_present :=
    (p_metadata ->> 'off_camera_real_world_context_present')::boolean;
  visual_treatment := p_metadata ->> 'off_camera_visual_treatment';

  -- Unknown provenance is intentionally as conservative as known generated
  -- media. The restriction is activated only for named-place/news context, so
  -- no-real-world-context posts keep the existing v2 publication behavior.
  if real_world_context_present
     and (
       pg_catalog.jsonb_array_length(
         p_metadata -> 'off_camera_documentary_risk_evidence'
       ) <> 0
       or (
         media_provenance in ('generated', 'unknown')
         and (
           visual_treatment not in (
             'conceptual_editorial',
             'staged_model_or_miniature',
             'illustration_or_diagram',
             'generic_non_evidentiary'
           )
           or p_metadata -> 'off_camera_appears_to_document_actual_place_or_event'
             is distinct from 'false'::jsonb
           or p_metadata -> 'off_camera_documentary_capture_claimed_or_requested'
             is distinct from 'false'::jsonb
           or p_metadata -> 'off_camera_literal_real_world_colocation_implied'
             is distinct from 'false'::jsonb
         )
       )
     ) then
    raise exception using errcode = '22023', message = 'nonself_documentary_v3_risk_invalid';
  end if;
end;
$function$;

create or replace function public.enforce_nonself_documentary_v3_post()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  current_metadata jsonb;
begin
  -- Constraint triggers are deferred. Read the committed candidate row rather
  -- than NEW so the base insert plus wrapper merge is assessed as one unit.
  select p.generation_metadata into current_metadata
  from public.posts p
  where p.id = new.id;

  if found then
    perform public.assert_nonself_documentary_v3_metadata(current_metadata);
  end if;
  return null;
end;
$function$;

drop trigger if exists posts_nonself_documentary_v3_proof on public.posts;
create constraint trigger posts_nonself_documentary_v3_proof
after insert or update of generation_metadata on public.posts
deferrable initially deferred
for each row execute function public.enforce_nonself_documentary_v3_post();

revoke all on function public.assert_nonself_documentary_v3_metadata(jsonb)
  from public, anon, authenticated;
revoke all on function public.enforce_nonself_documentary_v3_post()
  from public, anon, authenticated;

create or replace function public.insert_agent_post_batch_v4(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  compatible_posts jsonb;
  base_result jsonb;
  final_result jsonb;
  current_metadata jsonb;
begin
  if pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception using errcode = '22023', message = 'posts_must_be_array';
  end if;

  -- Do not let a caller select legacy v2 for a new off-camera batch row. v2
  -- remains valid for rows already stored and direct legacy writers, while the
  -- v4 publication path always binds final context to documentary proof.
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
      and item -> 'generation_metadata' ->> 'off_camera_visual_validator_version'
        is distinct from 'environment-artifact-quality-v3-documentary'
  ) then
    raise exception using errcode = '22023', message = 'trusted_off_camera_documentary_v3_proof_required';
  end if;

  for current_metadata in
    select item -> 'generation_metadata'
    from pg_catalog.jsonb_array_elements(p_posts) item
    where item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
  loop
    perform public.assert_nonself_documentary_v3_metadata(current_metadata);
  end loop;

  -- v3 is deliberately layered over the latest RPC instead of widening any
  -- older allowlist. Translate only validated off-camera v3 items to v2 and
  -- strip only the new fields that v1 does not recognize.
  select pg_catalog.jsonb_agg(
    case
      when item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self' then
        pg_catalog.jsonb_set(
          item,
          '{generation_metadata}',
          pg_catalog.jsonb_set(
            (item -> 'generation_metadata') - array[
              'off_camera_media_provenance',
              'off_camera_publication_context_sha256',
              'off_camera_real_world_context_present',
              'off_camera_visual_treatment',
              'off_camera_appears_to_document_actual_place_or_event',
              'off_camera_documentary_capture_claimed_or_requested',
              'off_camera_literal_real_world_colocation_implied',
              'off_camera_documentary_risk_evidence',
              'off_camera_documentary_integrity_verified'
            ]::text[],
            '{off_camera_visual_validator_version}',
            pg_catalog.to_jsonb('environment-artifact-quality-v2'::text),
            false
          ),
          false
        )
      else item
    end
    order by ord
  ) into compatible_posts
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord);

  base_result := public.insert_agent_post_batch_v3(p_agent_id, compatible_posts);

  -- Replays are reads. Return the already committed rows exactly as the latest
  -- base RPC found them and never rewrite their proof or context binding.
  if coalesce((base_result ->> 'replayed')::boolean, false) then
    return base_result;
  end if;

  update public.posts p
  set generation_metadata = p.generation_metadata || pg_catalog.jsonb_build_object(
    'off_camera_visual_validator_version',
      payload.item -> 'generation_metadata' -> 'off_camera_visual_validator_version',
    'off_camera_media_provenance',
      payload.item -> 'generation_metadata' -> 'off_camera_media_provenance',
    'off_camera_publication_context_sha256',
      payload.item -> 'generation_metadata' -> 'off_camera_publication_context_sha256',
    'off_camera_real_world_context_present',
      payload.item -> 'generation_metadata' -> 'off_camera_real_world_context_present',
    'off_camera_visual_treatment',
      payload.item -> 'generation_metadata' -> 'off_camera_visual_treatment',
    'off_camera_appears_to_document_actual_place_or_event',
      payload.item -> 'generation_metadata'
        -> 'off_camera_appears_to_document_actual_place_or_event',
    'off_camera_documentary_capture_claimed_or_requested',
      payload.item -> 'generation_metadata'
        -> 'off_camera_documentary_capture_claimed_or_requested',
    'off_camera_literal_real_world_colocation_implied',
      payload.item -> 'generation_metadata'
        -> 'off_camera_literal_real_world_colocation_implied',
    'off_camera_documentary_risk_evidence',
      payload.item -> 'generation_metadata' -> 'off_camera_documentary_risk_evidence',
    'off_camera_documentary_integrity_verified',
      payload.item -> 'generation_metadata' -> 'off_camera_documentary_integrity_verified'
  )
  from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
  where p.agent_id = p_agent_id
    and p.operation_key = payload.item ->> 'operation_key'
    and payload.item -> 'generation_metadata' ->> 'reveal_mode' <> 'show_self'
    and payload.item -> 'generation_metadata' ->> 'off_camera_visual_validator_version'
      = 'environment-artifact-quality-v3-documentary';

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

revoke all on function public.insert_agent_post_batch_v4(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v4(uuid, jsonb)
  to service_role;
