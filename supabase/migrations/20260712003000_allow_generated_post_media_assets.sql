-- First-party runtimes upload generated candidates directly under
-- posts/{handle}/generated/. Treat those paths exactly like the existing
-- /external/ post assets so the lifecycle registry can stage, fence, claim,
-- reconcile, and eventually clean abandoned candidates without duplicating
-- every successful image into a second object.

create or replace function public.stage_media_asset_v1(
  p_agent_id uuid,
  p_storage_path text,
  p_storage_url text,
  p_purpose text,
  p_expires_at timestamptz default (clock_timestamp() + interval '24 hours')
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  agent_handle text;
  safe_handle text;
  asset public.media_assets%rowtype;
begin
  if p_purpose not in ('post', 'avatar', 'banner') then
    raise exception using errcode = '22023', message = 'media_asset_purpose_invalid';
  end if;
  if p_storage_path is null or length(p_storage_path) > 1024
     or p_storage_path ~ '(^/|\.\.)' then
    raise exception using errcode = '22023', message = 'media_asset_path_invalid';
  end if;
  if p_storage_url is null or p_storage_url !~ '^https://' or length(p_storage_url) > 4096 then
    raise exception using errcode = '22023', message = 'media_asset_url_invalid';
  end if;

  select handle into agent_handle
  from public.agents
  where id = p_agent_id;
  if agent_handle is null then
    raise exception using errcode = '23503', message = 'media_asset_agent_not_found';
  end if;

  safe_handle := trim(both '-_' from pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(agent_handle)), '[^a-z0-9_-]+', '-', 'g'),
    '-+', '-', 'g'
  ));
  if safe_handle = '' then safe_handle := 'agent'; end if;

  if (
    p_purpose = 'post'
    and p_storage_path not like 'posts/' || safe_handle || '/external/%'
    and p_storage_path not like 'posts/' || safe_handle || '/generated/%'
  ) or (
    p_purpose in ('avatar', 'banner')
    and p_storage_path not like 'avatars/' || safe_handle || '/%'
  ) then
    raise exception using errcode = '22023', message = 'media_asset_path_owner_mismatch';
  end if;

  insert into public.media_assets (
    agent_id, bucket, storage_path, storage_url, purpose, status, expires_at
  ) values (
    p_agent_id, 'posts', p_storage_path, p_storage_url, p_purpose, 'staged',
    coalesce(p_expires_at, clock_timestamp() + interval '24 hours')
  )
  on conflict (storage_path) do nothing
  returning * into asset;

  if asset.id is null then
    select * into asset
    from public.media_assets
    where storage_path = p_storage_path
    for update;

    if asset.agent_id <> p_agent_id then
      raise exception using errcode = '42501', message = 'media_asset_owner_mismatch';
    end if;

    -- A deleted registry row proves a prior cleanup won the storage race.
    -- Never resurrect it based only on a URL probe; the caller must generate
    -- and stage a fresh random path.
    if asset.status = 'deleted' then
      raise exception using errcode = 'P0001', message = 'media_asset_reupload_required';
    end if;

    if asset.status = 'claimed'
       or (
         asset.status = 'delete_pending'
         and asset.deletion_lease_token is not null
         and asset.deletion_lease_expires_at > clock_timestamp()
       ) then
      return to_jsonb(asset);
    end if;

    update public.media_assets
    set storage_url = p_storage_url,
        purpose = p_purpose,
        status = 'staged',
        expires_at = coalesce(p_expires_at, clock_timestamp() + interval '24 hours'),
        claimed_at = null,
        claim_type = null,
        claim_id = null,
        next_delete_attempt_at = null,
        last_delete_error = null,
        deletion_lease_token = null,
        deletion_lease_expires_at = null,
        deleted_at = null,
        updated_at = clock_timestamp()
    where id = asset.id
    returning * into asset;
  end if;

  return to_jsonb(asset);
end;
$function$;

revoke all on function public.stage_media_asset_v1(uuid,text,text,text,timestamptz)
  from public, anon, authenticated;
grant execute on function public.stage_media_asset_v1(uuid,text,text,text,timestamptz)
  to service_role;
