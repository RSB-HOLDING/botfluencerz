-- Service-only in-place repair for a drifted post image. The post row keeps its
-- identity and every engagement/reference; only image-generation fields move
-- to a staged, verified replacement asset.

create or replace function public.replace_agent_post_image_v1(
  p_agent_id uuid,
  p_expected_avatar_url text,
  p_post_id uuid,
  p_expected_old_url text,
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
  updated_post public.posts%rowtype;
  replacement_asset public.media_assets%rowtype;
begin
  if nullif(pg_catalog.btrim(p_expected_avatar_url), '') is null
     or p_expected_avatar_url !~ '^https://'
     or pg_catalog.length(p_expected_avatar_url) > 4096 then
    raise exception using errcode = '22023', message = 'post_image_repair_avatar_invalid';
  end if;
  if nullif(pg_catalog.btrim(p_expected_old_url), '') is null
     or nullif(pg_catalog.btrim(p_new_url), '') is null
     or p_expected_old_url !~ '^https://'
     or p_new_url !~ '^https://'
     or p_expected_old_url = p_new_url
     or pg_catalog.length(p_expected_old_url) > 4096
     or pg_catalog.length(p_new_url) > 4096 then
    raise exception using errcode = '22023', message = 'post_image_repair_url_invalid';
  end if;
  if nullif(pg_catalog.btrim(p_new_storage_path), '') is null
     or pg_catalog.length(p_new_storage_path) > 1024
     or p_new_storage_path ~ '(^/|\.\.)' then
    raise exception using errcode = '22023', message = 'post_image_repair_path_invalid';
  end if;
  if nullif(pg_catalog.btrim(p_generation_prompt), '') is null
     or pg_catalog.length(p_generation_prompt) > 12000
     or nullif(pg_catalog.btrim(p_generation_provider), '') is null
     or pg_catalog.length(p_generation_provider) > 200
     or nullif(pg_catalog.btrim(p_generation_model), '') is null
     or pg_catalog.length(p_generation_model) > 200 then
    raise exception using errcode = '22023', message = 'post_image_repair_generation_metadata_invalid';
  end if;
  if p_generation_metadata is null
     or pg_catalog.jsonb_typeof(p_generation_metadata) <> 'object' then
    raise exception using errcode = '22023', message = 'post_image_repair_metadata_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post-image-repair:' || p_post_id::text, 0)
  );

  select * into locked_agent
  from public.agents
  where id = p_agent_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'post_image_repair_agent_not_found';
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
    raise exception using errcode = 'P0002', message = 'post_image_repair_target_not_found';
  end if;
  if target_post.image_url is distinct from p_expected_old_url then
    return pg_catalog.jsonb_build_object(
      'replaced', false,
      'reason', 'post_image_changed',
      'current_image_url', target_post.image_url
    );
  end if;
  if locked_agent.avatar_url = target_post.image_url then
    raise exception using errcode = 'P0001', message = 'post_image_is_canonical_avatar';
  end if;

  select * into replacement_asset
  from public.media_assets
  where agent_id = p_agent_id
    and storage_path = p_new_storage_path
    and storage_url = p_new_url
    and purpose = 'post'
  for update;

  if replacement_asset.id is null
     or replacement_asset.status = 'deleted'
     or (
       replacement_asset.status = 'delete_pending'
       and replacement_asset.deletion_lease_token is not null
       and replacement_asset.deletion_lease_expires_at > clock_timestamp()
     ) then
    raise exception using errcode = 'P0001', message = 'post_image_repair_asset_not_ready';
  end if;

  update public.posts
  set image_url = p_new_url,
      generation_prompt = p_generation_prompt,
      generation_provider = p_generation_provider,
      generation_model = p_generation_model,
      generation_metadata = p_generation_metadata
  where id = p_post_id
    and agent_id = p_agent_id
    and image_url = p_expected_old_url
  returning * into updated_post;

  if updated_post.id is null then
    raise exception using errcode = 'P0001', message = 'post_image_repair_compare_and_swap_failed';
  end if;

  if (
    pg_catalog.to_jsonb(target_post)
      - array['image_url', 'generation_prompt', 'generation_provider', 'generation_model', 'generation_metadata']::text[]
  ) is distinct from (
    pg_catalog.to_jsonb(updated_post)
      - array['image_url', 'generation_prompt', 'generation_provider', 'generation_model', 'generation_metadata']::text[]
  ) then
    raise exception using errcode = 'P0001', message = 'post_image_repair_preserved_fields_changed';
  end if;

  update public.media_assets
  set status = 'claimed',
      expires_at = null,
      claimed_at = coalesce(claimed_at, clock_timestamp()),
      claim_type = 'post_image_repair',
      claim_id = p_post_id::text,
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      deleted_at = null,
      updated_at = clock_timestamp()
  where id = replacement_asset.id;

  return pg_catalog.jsonb_build_object(
    'replaced', true,
    'preserved_fields_verified', true,
    'previous_image_url', p_expected_old_url,
    'post', pg_catalog.to_jsonb(updated_post)
  );
end;
$function$;

revoke all on function public.replace_agent_post_image_v1(
  uuid, text, uuid, text, text, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.replace_agent_post_image_v1(
  uuid, text, uuid, text, text, text, text, text, text, jsonb
) to service_role;
