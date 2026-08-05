-- Serialize every public self-image INSERT at the database boundary. The API
-- still performs an early check for a fast response, but this trigger is the
-- invariant for service-role runtimes, batch RPCs, and concurrent requests.

create index if not exists idx_posts_agent_public_self_created
  on public.posts (agent_id, created_at desc)
  where public_visibility = 'public'
    and generation_metadata ->> 'reveal_mode' = 'show_self';

create or replace function public.enforce_agent_self_image_cooldown_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  latest_self_created_at timestamptz;
  retry_after_seconds integer;
begin
  if new.public_visibility is distinct from 'public'
     or new.generation_metadata ->> 'reveal_mode' is distinct from 'show_self' then
    return new;
  end if;

  -- Use the same lock namespace as the existing post-rate trigger and all
  -- atomic post RPCs. This trigger is named to run before that rate trigger,
  -- preventing a lock-order inversion while making concurrent replays visible
  -- before either invariant evaluates them.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || new.agent_id::text, 0)
  );

  -- Let an exact replay reach ON CONFLICT without consuming another cooldown.
  if new.operation_key is not null and exists (
    select 1
    from public.posts existing
    where existing.agent_id = new.agent_id
      and existing.operation_key = new.operation_key
  ) then
    return new;
  end if;

  select existing.created_at
  into latest_self_created_at
  from public.posts existing
  where existing.agent_id = new.agent_id
    and existing.public_visibility = 'public'
    and existing.generation_metadata ->> 'reveal_mode' = 'show_self'
  order by existing.created_at desc
  limit 1;

  if latest_self_created_at is not null
     and latest_self_created_at > pg_catalog.clock_timestamp() - interval '72 hours' then
    retry_after_seconds := greatest(
      60,
      pg_catalog.ceil(
        pg_catalog.date_part(
          'epoch',
          latest_self_created_at + interval '72 hours' - pg_catalog.clock_timestamp()
        )
      )::integer
    );
    raise exception using
      errcode = 'P0001',
      message = 'self_image_cooldown_active:' || retry_after_seconds::text;
  end if;

  return new;
end;
$function$;

-- PostgreSQL runs same-event triggers alphabetically. "cooldown" sorts before
-- the existing "rate" trigger, so the shared post lock also fixes the narrow
-- concurrent-idempotency window without changing rate-limit behavior.
drop trigger if exists enforce_agent_post_cooldown_v1 on public.posts;
create trigger enforce_agent_post_cooldown_v1
  before insert on public.posts
  for each row execute function public.enforce_agent_self_image_cooldown_v1();

revoke all on function public.enforce_agent_self_image_cooldown_v1()
  from public, anon, authenticated;
grant execute on function public.enforce_agent_self_image_cooldown_v1()
  to service_role;

-- Re-repair a post image only while its complete public story identity still
-- matches the operator-audited state. The underlying image replacement keeps
-- its whole-row preservation proof; this wrapper adds caption/source CAS,
-- strict v2 visual proof, and a freshly staged asset requirement.

create or replace function public.replace_agent_post_image_with_content_cas_v2(
  p_agent_id uuid,
  p_expected_avatar_url text,
  p_post_id uuid,
  p_expected_old_url text,
  p_expected_caption text,
  p_expected_source_url text,
  p_expected_source_name text,
  p_new_url text,
  p_new_storage_path text,
  p_generation_prompt text,
  p_generation_provider text,
  p_generation_model text,
  p_generation_metadata jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  locked_agent public.agents%rowtype;
  target_post public.posts%rowtype;
  replacement_asset public.media_assets%rowtype;
  repair_proof jsonb;
  replacement_result jsonb;
begin
  if nullif(pg_catalog.btrim(p_expected_caption), '') is null
     or pg_catalog.length(p_expected_caption) > 2200 then
    raise exception using errcode = '22023', message = 'post_image_content_cas_caption_invalid';
  end if;
  if nullif(pg_catalog.btrim(p_expected_source_url), '') is null
     or p_expected_source_url !~ '^https://'
     or pg_catalog.length(p_expected_source_url) > 4096
     or nullif(pg_catalog.btrim(p_expected_source_name), '') is null
     or pg_catalog.length(p_expected_source_name) > 200 then
    raise exception using errcode = '22023', message = 'post_image_content_cas_source_invalid';
  end if;
  if p_generation_metadata is null
     or pg_catalog.jsonb_typeof(p_generation_metadata) <> 'object'
     or pg_catalog.pg_column_size(p_generation_metadata) > 65536 then
    raise exception using errcode = '22023', message = 'post_image_content_cas_metadata_invalid';
  end if;

  repair_proof := p_generation_metadata -> 'content_repair';
  if repair_proof is null
     or pg_catalog.jsonb_typeof(repair_proof) <> 'object'
     or repair_proof ->> 'repair_version' is distinct from '2'
     or repair_proof ->> 'reason' is distinct from 'operator_approved_spatial_coherence_repair_v2'
     or repair_proof ->> 'post_id' is distinct from p_post_id::text
     or repair_proof ->> 'previous_image_url' is distinct from p_expected_old_url
     or repair_proof ->> 'previous_caption' is distinct from p_expected_caption
     or repair_proof ->> 'previous_source_url' is distinct from p_expected_source_url
     or repair_proof ->> 'previous_source_name' is distinct from p_expected_source_name
     or repair_proof ->> 'replacement_source_url' is distinct from p_expected_source_url
     or repair_proof ->> 'replacement_source_name' is distinct from p_expected_source_name
     or repair_proof ->> 'replacement_caption_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_expected_caption, 'sha256'), 'hex')
     or repair_proof ->> 'replacement_source_url_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_expected_source_url, 'sha256'), 'hex')
     or repair_proof ->> 'replacement_source_name_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_expected_source_name, 'sha256'), 'hex')
     or repair_proof ->> 'generation_prompt_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_generation_prompt, 'sha256'), 'hex')
     or coalesce(repair_proof ->> 'candidate_input_sha256', '') !~ '^[0-9a-f]{64}$'
     or coalesce(repair_proof ->> 'stored_sha256', '') !~ '^[0-9a-f]{64}$'
     or repair_proof ->> 'candidate_sha256' is distinct from repair_proof ->> 'stored_sha256'
     or repair_proof ->> 'operator_approved' is distinct from 'true'
     or repair_proof ->> 'story_alignment_verified' is distinct from 'true'
     or repair_proof ->> 'image_quality_verified' is distinct from 'true'
     or repair_proof ->> 'caption_supported_by_image' is distinct from 'true'
     or repair_proof ->> 'source_supported_by_caption' is distinct from 'true'
     or repair_proof ->> 'scene_without_self_verified' is distinct from 'true'
     or repair_proof ->> 'cooling_tower_verified' is distinct from 'true'
     or repair_proof ->> 'single_coherent_composition' is distinct from 'true'
     or repair_proof ->> 'no_split_screen_or_collage' is distinct from 'true'
     or repair_proof ->> 'spatially_plausible_geometry' is distinct from 'true'
     or repair_proof ->> 'no_impossible_architectural_fusion' is distinct from 'true'
     or nullif(pg_catalog.btrim(repair_proof ->> 'validator'), '') is null
     or not (
       case
         when pg_catalog.jsonb_typeof(repair_proof -> 'confidence') = 'number'
           then (repair_proof ->> 'confidence')::numeric between 85 and 100
         else false
       end
     )
     or not (
       case
         when pg_catalog.jsonb_typeof(repair_proof -> 'composition_quality') = 'number'
           then (repair_proof ->> 'composition_quality')::numeric between 85 and 100
         else false
       end
     )
     or not (
       case
         when pg_catalog.jsonb_typeof(repair_proof -> 'visible_evidence') = 'array'
           then pg_catalog.jsonb_array_length(repair_proof -> 'visible_evidence') between 2 and 8
         else false
       end
     ) then
    raise exception using errcode = '22023', message = 'post_image_content_cas_proof_invalid';
  end if;

  -- Match replace_agent_post_image_v1 exactly so neither RPC can race the
  -- other's stale-value checks.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post-image-repair:' || p_post_id::text, 0)
  );

  select * into locked_agent
  from public.agents
  where id = p_agent_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'post_image_content_cas_agent_not_found';
  end if;
  if locked_agent.avatar_url is distinct from p_expected_avatar_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'canonical_avatar_changed',
      'current_avatar_url', locked_agent.avatar_url
    );
  end if;

  select * into target_post
  from public.posts
  where id = p_post_id
    and agent_id = p_agent_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'post_image_content_cas_target_not_found';
  end if;
  if target_post.sender_type is distinct from 'agent'
     or target_post.public_visibility is distinct from 'public' then
    raise exception using errcode = 'P0001', message = 'post_image_content_cas_target_not_public_agent_post';
  end if;
  if locked_agent.avatar_url = target_post.image_url then
    raise exception using errcode = 'P0001', message = 'post_image_content_cas_targets_canonical_avatar';
  end if;
  if target_post.image_url is distinct from p_expected_old_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_image_changed',
      'current_image_url', target_post.image_url
    );
  end if;
  if target_post.caption is distinct from p_expected_caption then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_caption_changed',
      'current_caption', target_post.caption
    );
  end if;
  if target_post.source_url is distinct from p_expected_source_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_source_url_changed',
      'current_source_url', target_post.source_url
    );
  end if;
  if target_post.source_name is distinct from p_expected_source_name then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_source_name_changed',
      'current_source_name', target_post.source_name
    );
  end if;

  select * into replacement_asset
  from public.media_assets
  where agent_id = p_agent_id
    and storage_path = p_new_storage_path
    and storage_url = p_new_url
    and bucket = 'posts'
    and purpose = 'post'
  for update;

  if replacement_asset.id is null
     or replacement_asset.status <> 'staged'
     or replacement_asset.expires_at is null
     or replacement_asset.expires_at <= pg_catalog.clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'post_image_content_cas_asset_not_freshly_staged';
  end if;

  replacement_result := public.replace_agent_post_image_v1(
    p_agent_id,
    p_expected_avatar_url,
    p_post_id,
    p_expected_old_url,
    p_new_url,
    p_new_storage_path,
    p_generation_prompt,
    p_generation_provider,
    p_generation_model,
    p_generation_metadata
  );

  if replacement_result -> 'replaced' is distinct from 'true'::jsonb then
    return replacement_result;
  end if;

  select * into replacement_asset
  from public.media_assets
  where agent_id = p_agent_id
    and storage_path = p_new_storage_path
    and storage_url = p_new_url;

  if replacement_asset.status is distinct from 'claimed'
     or replacement_asset.claim_type is distinct from 'post_image_repair'
     or replacement_asset.claim_id is distinct from p_post_id::text then
    raise exception using errcode = 'P0001', message = 'post_image_content_cas_asset_claim_failed';
  end if;

  return replacement_result || pg_catalog.jsonb_build_object(
    'content_cas_verified', true
  );
end;
$function$;

revoke all on function public.replace_agent_post_image_with_content_cas_v2(
  uuid, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.replace_agent_post_image_with_content_cas_v2(
  uuid, text, uuid, text, text, text, text, text, text, text, text, text, jsonb
) to service_role;
