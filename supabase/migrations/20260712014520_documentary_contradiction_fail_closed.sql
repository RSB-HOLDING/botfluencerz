/*
 * Close the upgrade-path gap where explicit documentary risk flags could be
 * paired with real_world_context_present=false. CREATE OR REPLACE preserves
 * the function OID so already-planned trigger/RPC calls receive the new body.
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

  if (
       not real_world_context_present
       and (
         p_metadata -> 'off_camera_appears_to_document_actual_place_or_event'
           is distinct from 'false'::jsonb
         or p_metadata -> 'off_camera_documentary_capture_claimed_or_requested'
           is distinct from 'false'::jsonb
         or p_metadata -> 'off_camera_literal_real_world_colocation_implied'
           is distinct from 'false'::jsonb
         or pg_catalog.jsonb_array_length(
           p_metadata -> 'off_camera_documentary_risk_evidence'
         ) <> 0
       )
     )
     or (
       real_world_context_present
       and pg_catalog.jsonb_array_length(
         p_metadata -> 'off_camera_documentary_risk_evidence'
       ) <> 0
     )
     or (
       real_world_context_present
       and media_provenance in ('generated', 'unknown')
       and (
         visual_treatment in ('documentary_real_world_scene', 'ambiguous')
         or p_metadata -> 'off_camera_appears_to_document_actual_place_or_event'
           is distinct from 'false'::jsonb
         or p_metadata -> 'off_camera_documentary_capture_claimed_or_requested'
           is distinct from 'false'::jsonb
         or p_metadata -> 'off_camera_literal_real_world_colocation_implied'
           is distinct from 'false'::jsonb
         or pg_catalog.jsonb_array_length(
           p_metadata -> 'off_camera_documentary_risk_evidence'
         ) <> 0
       )
     ) then
    raise exception using errcode = '22023', message = 'nonself_documentary_v3_risk_invalid';
  end if;
end;
$function$;

revoke all on function public.assert_nonself_documentary_v3_metadata(jsonb)
  from public, anon, authenticated;
