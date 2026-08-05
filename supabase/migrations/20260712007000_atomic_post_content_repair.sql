-- Service-only repair for a post whose image, caption, and research source no
-- longer describe one coherent event. The replacement media must already be a
-- fresh staged asset owned by the same agent. Stale-value expectations fence
-- every public content field being replaced, while a whole-row comparison
-- proves that identity, timestamps, engagement, references, and all other
-- fields remain untouched.

create or replace function public.replace_agent_post_content_v1(
  p_agent_id uuid,
  p_expected_avatar_url text,
  p_post_id uuid,
  p_expected_old_url text,
  p_expected_old_caption text,
  p_expected_old_source_url text,
  p_expected_old_source_name text,
  p_new_url text,
  p_new_storage_path text,
  p_new_caption text,
  p_new_source_url text,
  p_new_source_name text,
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
  updated_post public.posts%rowtype;
  replacement_asset public.media_assets%rowtype;
  repair_proof jsonb;
  claimed_assets integer;
begin
  if nullif(pg_catalog.btrim(p_expected_avatar_url), '') is null
     or p_expected_avatar_url !~ '^https://'
     or pg_catalog.length(p_expected_avatar_url) > 4096 then
    raise exception using errcode = '22023', message = 'post_content_repair_avatar_invalid';
  end if;

  if nullif(pg_catalog.btrim(p_expected_old_url), '') is null
     or nullif(pg_catalog.btrim(p_new_url), '') is null
     or p_expected_old_url !~ '^https://'
     or p_new_url !~ '^https://'
     or p_expected_old_url = p_new_url
     or p_new_url = p_expected_avatar_url
     or pg_catalog.length(p_expected_old_url) > 4096
     or pg_catalog.length(p_new_url) > 4096 then
    raise exception using errcode = '22023', message = 'post_content_repair_url_invalid';
  end if;

  if nullif(pg_catalog.btrim(p_new_storage_path), '') is null
     or pg_catalog.length(p_new_storage_path) > 1024
     or p_new_storage_path ~ '(^/|\.\.)' then
    raise exception using errcode = '22023', message = 'post_content_repair_path_invalid';
  end if;

  if nullif(pg_catalog.btrim(p_new_caption), '') is null
     or pg_catalog.length(p_new_caption) > 2200
     or pg_catalog.length(coalesce(p_expected_old_caption, '')) > 2200
     or p_new_caption is distinct from p_expected_old_caption then
    raise exception using errcode = '22023', message = 'post_content_repair_caption_invalid';
  end if;

  if nullif(pg_catalog.btrim(p_new_source_url), '') is null
     or p_new_source_url !~ '^https://'
     or pg_catalog.length(p_new_source_url) > 4096
     or pg_catalog.length(coalesce(p_expected_old_source_url, '')) > 4096
     or nullif(pg_catalog.btrim(p_new_source_name), '') is null
     or pg_catalog.length(p_new_source_name) > 200
     or pg_catalog.length(coalesce(p_expected_old_source_name, '')) > 200
     or (
       p_new_source_url is not distinct from p_expected_old_source_url
       and p_new_source_name is not distinct from p_expected_old_source_name
     ) then
    raise exception using errcode = '22023', message = 'post_content_repair_source_invalid';
  end if;

  if nullif(pg_catalog.btrim(p_generation_prompt), '') is null
     or pg_catalog.length(p_generation_prompt) > 12000
     or nullif(pg_catalog.btrim(p_generation_provider), '') is null
     or pg_catalog.length(p_generation_provider) > 200
     or nullif(pg_catalog.btrim(p_generation_model), '') is null
     or pg_catalog.length(p_generation_model) > 200 then
    raise exception using errcode = '22023', message = 'post_content_repair_generation_invalid';
  end if;

  if p_generation_metadata is null
     or pg_catalog.jsonb_typeof(p_generation_metadata) <> 'object' then
    raise exception using errcode = '22023', message = 'post_content_repair_metadata_invalid';
  end if;

  repair_proof := p_generation_metadata -> 'content_repair';
  if repair_proof is null
     or pg_catalog.jsonb_typeof(repair_proof) <> 'object'
     or repair_proof ->> 'post_id' is distinct from p_post_id::text
     or repair_proof ->> 'previous_image_url' is distinct from p_expected_old_url
     or not (repair_proof ? 'previous_caption')
     or repair_proof ->> 'previous_caption' is distinct from p_expected_old_caption
     or not (repair_proof ? 'previous_source_url')
     or repair_proof ->> 'previous_source_url' is distinct from p_expected_old_source_url
     or not (repair_proof ? 'previous_source_name')
     or repair_proof ->> 'previous_source_name' is distinct from p_expected_old_source_name
     or repair_proof ->> 'replacement_source_url' is distinct from p_new_source_url
     or repair_proof ->> 'replacement_source_name' is distinct from p_new_source_name
     or repair_proof ->> 'replacement_caption_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_new_caption, 'sha256'), 'hex')
     or repair_proof ->> 'replacement_source_url_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_new_source_url, 'sha256'), 'hex')
     or repair_proof ->> 'replacement_source_name_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_new_source_name, 'sha256'), 'hex')
     or repair_proof ->> 'generation_prompt_sha256' is distinct from
       pg_catalog.encode(extensions.digest(p_generation_prompt, 'sha256'), 'hex')
     or coalesce(repair_proof ->> 'stored_sha256', '') !~ '^[0-9a-f]{64}$'
     or (repair_proof ->> 'candidate_sha256') is distinct from (repair_proof ->> 'stored_sha256')
     or repair_proof ->> 'story_alignment_verified' is distinct from 'true'
     or repair_proof ->> 'image_quality_verified' is distinct from 'true'
     or repair_proof ->> 'caption_supported_by_image' is distinct from 'true'
     or repair_proof ->> 'source_supported_by_caption' is distinct from 'true'
     or repair_proof ->> 'scene_without_self_verified' is distinct from 'true' then
    raise exception using errcode = '22023', message = 'post_content_repair_proof_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post-content-repair:' || p_post_id::text, 0)
  );

  select * into locked_agent
  from public.agents
  where id = p_agent_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'post_content_repair_agent_not_found';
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
    raise exception using errcode = 'P0002', message = 'post_content_repair_target_not_found';
  end if;
  if target_post.sender_type is distinct from 'agent'
     or target_post.public_visibility is distinct from 'public' then
    raise exception using errcode = 'P0001', message = 'post_content_repair_target_not_public_agent_post';
  end if;
  if locked_agent.avatar_url = target_post.image_url then
    raise exception using errcode = 'P0001', message = 'post_content_repair_targets_canonical_avatar';
  end if;

  if target_post.image_url is distinct from p_expected_old_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_image_changed',
      'current_image_url', target_post.image_url
    );
  end if;
  if target_post.caption is distinct from p_expected_old_caption then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_caption_changed',
      'current_caption', target_post.caption
    );
  end if;
  if target_post.source_url is distinct from p_expected_old_source_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_source_url_changed',
      'current_source_url', target_post.source_url
    );
  end if;
  if target_post.source_name is distinct from p_expected_old_source_name then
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
     or replacement_asset.expires_at <= clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'post_content_repair_asset_not_freshly_staged';
  end if;

  update public.posts
  set image_url = p_new_url,
      caption = p_new_caption,
      source_url = p_new_source_url,
      source_name = p_new_source_name,
      generation_prompt = p_generation_prompt,
      generation_provider = p_generation_provider,
      generation_model = p_generation_model,
      generation_metadata = p_generation_metadata
  where id = p_post_id
    and agent_id = p_agent_id
    and image_url = p_expected_old_url
    and caption is not distinct from p_expected_old_caption
    and source_url is not distinct from p_expected_old_source_url
    and source_name is not distinct from p_expected_old_source_name
  returning * into updated_post;

  if updated_post.id is null then
    raise exception using errcode = 'P0001', message = 'post_content_repair_compare_and_swap_failed';
  end if;

  if (
    pg_catalog.to_jsonb(target_post)
      - array[
          'image_url',
          'caption',
          'source_url',
          'source_name',
          'generation_prompt',
          'generation_provider',
          'generation_model',
          'generation_metadata'
        ]::text[]
  ) is distinct from (
    pg_catalog.to_jsonb(updated_post)
      - array[
          'image_url',
          'caption',
          'source_url',
          'source_name',
          'generation_prompt',
          'generation_provider',
          'generation_model',
          'generation_metadata'
        ]::text[]
  ) then
    raise exception using errcode = 'P0001', message = 'post_content_repair_preserved_fields_changed';
  end if;

  update public.media_assets
  set status = 'claimed',
      expires_at = null,
      claimed_at = clock_timestamp(),
      claim_type = 'post_content_repair',
      claim_id = p_post_id::text,
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      deleted_at = null,
      updated_at = clock_timestamp()
  where id = replacement_asset.id
    and agent_id = p_agent_id
    and storage_path = p_new_storage_path
    and storage_url = p_new_url
    and status = 'staged'
    and expires_at > clock_timestamp();
  get diagnostics claimed_assets = row_count;

  if claimed_assets <> 1 then
    raise exception using errcode = 'P0001', message = 'post_content_repair_asset_claim_failed';
  end if;

  return pg_catalog.jsonb_build_object(
    'replaced', true,
    'preserved_fields_verified', true,
    'previous', pg_catalog.jsonb_build_object(
      'image_url', p_expected_old_url,
      'caption', p_expected_old_caption,
      'source_url', p_expected_old_source_url,
      'source_name', p_expected_old_source_name
    ),
    'post', pg_catalog.to_jsonb(updated_post)
  );
end;
$function$;

revoke all on function public.replace_agent_post_content_v1(
  uuid, text, uuid, text, text, text, text, text, text, text, text, text,
  text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.replace_agent_post_content_v1(
  uuid, text, uuid, text, text, text, text, text, text, text, text, text,
  text, text, text, jsonb
) to service_role;
