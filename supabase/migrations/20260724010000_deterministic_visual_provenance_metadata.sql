/*
 * Provider-independent visual provenance metadata.
 *
 * Historical model-verifier rows and their append-only health evidence remain
 * untouched. New deterministic rows prove exact lineage, hashes, canonical
 * reference intent, and atomic media binding. They must never masquerade as
 * semantic inspection of arbitrary pixels.
 */

create or replace function public.assert_deterministic_visual_provenance_v1(
  p_metadata jsonb
)
returns void
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_assurance text;
  v_reveal_mode text;
  v_reference_used boolean;
begin
  -- This trigger is additive across historical and non-image post writers.
  -- Rows that do not claim the deterministic provenance version remain under
  -- their existing guards. Only a metadata object that opts into this version
  -- is subject to the stricter contract below.
  if p_metadata is null
     or pg_catalog.jsonb_typeof(p_metadata) is distinct from 'object' then
    return;
  end if;

  if p_metadata ->> 'visual_provenance_version'
       is distinct from 'deterministic-visual-provenance-v1' then
    return;
  end if;

  v_assurance := p_metadata ->> 'visual_identity_assurance';
  v_reveal_mode := p_metadata ->> 'reveal_mode';
  v_reference_used := case
    when pg_catalog.jsonb_typeof(
      p_metadata -> 'visual_identity_reference_used'
    ) = 'boolean'
      then (p_metadata ->> 'visual_identity_reference_used')::boolean
    else null
  end;

  if p_metadata -> 'visual_provenance_proves_pixel_semantics'
       is distinct from 'false'::jsonb
     or coalesce(p_metadata ->> 'visual_provenance_image_sha256', '')
       !~ '^[0-9a-f]{64}$'
     or coalesce(p_metadata ->> 'visual_provenance_prompt_sha256', '')
       !~ '^[0-9a-f]{64}$' then
    raise exception using
      errcode = '22023',
      message = 'deterministic_visual_provenance_binding_invalid';
  end if;

  if v_assurance in (
    'provenance-established-v1',
    'canonical-reference-provenance-v1'
  ) then
    if v_reveal_mode is distinct from 'show_self'
       or coalesce(p_metadata ->> 'visual_identity_image_sha256', '')
         is distinct from p_metadata ->> 'visual_provenance_image_sha256'
       or coalesce(
         p_metadata ->> 'visual_identity_validator_version',
         ''
       ) is distinct from 'deterministic-visual-provenance-v1'
       or coalesce(
         pg_catalog.jsonb_typeof(p_metadata -> 'visual_identity_confidence'),
         'null'
       ) is distinct from 'null'
       or coalesce(
         pg_catalog.jsonb_typeof(p_metadata -> 'visual_identity_form_class'),
         'null'
       ) is distinct from 'null'
       or coalesce(
         pg_catalog.jsonb_typeof(
           p_metadata -> 'visual_identity_humanization_drift'
         ),
         'null'
       ) is distinct from 'null' then
      raise exception using
        errcode = '22023',
        message = 'deterministic_visual_identity_claim_invalid';
    end if;

    if v_assurance = 'provenance-established-v1' then
      if v_reference_used is distinct from false
         or coalesce(
           p_metadata ->> 'visual_provenance_semantic_identity_sha256',
           ''
         ) !~ '^[0-9a-f]{64}$'
         or coalesce(
           pg_catalog.jsonb_typeof(
             p_metadata -> 'visual_provenance_canonical_avatar_sha256'
           ),
           'null'
         ) is distinct from 'null' then
        raise exception using
          errcode = '22023',
          message = 'deterministic_first_identity_provenance_invalid';
      end if;
    elsif v_reference_used is distinct from true
       or coalesce(
         p_metadata ->> 'visual_provenance_canonical_avatar_sha256',
         ''
       ) !~ '^[0-9a-f]{64}$'
       or coalesce(
         pg_catalog.jsonb_typeof(
           p_metadata -> 'visual_provenance_semantic_identity_sha256'
         ),
         'null'
       ) is distinct from 'null'
       or coalesce(
         p_metadata ->> 'visual_novelty_history_version',
         ''
       ) is distinct from 'recent-show-self-perceptual-v1' then
      raise exception using
        errcode = '22023',
        message = 'deterministic_show_self_provenance_invalid';
    end if;
    return;
  end if;

  if v_assurance = 'off-camera-provenance-v1' then
    if v_reveal_mode is null
       or v_reveal_mode not in (
      'scene_without_self',
      'symbolic_scene',
      'artifact_scene'
    )
       or coalesce(
         p_metadata ->> 'off_camera_visual_validator_version',
         ''
       ) is distinct from 'deterministic-visual-provenance-v1'
       or coalesce(
         p_metadata ->> 'off_camera_visual_image_sha256',
         ''
       ) is distinct from p_metadata ->> 'visual_provenance_image_sha256'
       or coalesce(
         p_metadata ->> 'visual_provenance_publication_context_sha256',
         ''
       ) !~ '^[0-9a-f]{64}$'
       or p_metadata -> 'off_camera_visual_verified' = 'true'::jsonb
       or coalesce(
         pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_visual_confidence'),
         'null'
       ) is distinct from 'null'
       or coalesce(
         pg_catalog.jsonb_typeof(p_metadata -> 'off_camera_no_visible_person'),
         'null'
       ) is distinct from 'null'
       or coalesce(
         pg_catalog.jsonb_typeof(
           p_metadata -> 'off_camera_no_visible_humanoid'
         ),
         'null'
       ) is distinct from 'null'
       or coalesce(
         pg_catalog.jsonb_typeof(
           p_metadata -> 'off_camera_no_visible_agent_or_substitute'
         ),
         'null'
       ) is distinct from 'null'
       or p_metadata -> 'off_camera_documentary_integrity_verified'
         = 'true'::jsonb then
      raise exception using
        errcode = '22023',
        message = 'deterministic_off_camera_provenance_invalid';
    end if;
    return;
  end if;

  raise exception using
    errcode = '22023',
    message = 'deterministic_visual_provenance_assurance_invalid';
end;
$function$;

create or replace function public.enforce_deterministic_visual_provenance_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_deterministic_visual_provenance_v1(
    new.generation_metadata
  );
  return null;
end;
$function$;

drop trigger if exists posts_deterministic_visual_provenance_v1
  on public.posts;
create constraint trigger posts_deterministic_visual_provenance_v1
after insert or update of generation_metadata on public.posts
deferrable initially deferred
for each row execute function
  public.enforce_deterministic_visual_provenance_v1();

revoke all on function
  public.assert_deterministic_visual_provenance_v1(jsonb)
  from public, anon, authenticated;
revoke all on function
  public.enforce_deterministic_visual_provenance_v1()
  from public, anon, authenticated;

comment on function
  public.assert_deterministic_visual_provenance_v1(jsonb) is
  'Validates provider-independent lineage and exact media/reference hashes while forbidding provenance-only rows from claiming model-derived pixel semantics.';
