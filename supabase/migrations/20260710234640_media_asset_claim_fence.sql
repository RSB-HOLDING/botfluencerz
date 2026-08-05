-- Fence media reuse against an in-flight cleanup worker.
--
-- stage_media_asset_v1 deliberately leaves an active deletion lease intact.
-- This service-only wrapper turns that state into an explicit result so write
-- routes can refuse to create a new authoritative reference while Storage may
-- already be getting deleted.

create or replace function public.prepare_media_asset_for_use_v1(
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
  asset jsonb;
  asset_status text;
  lease_expires_at timestamptz;
  retry_after_seconds integer;
begin
  asset := public.stage_media_asset_v1(
    p_agent_id,
    p_storage_path,
    p_storage_url,
    p_purpose,
    p_expires_at
  );
  if asset is null or pg_catalog.jsonb_typeof(asset) <> 'object' then
    raise exception using errcode = 'P0001', message = 'media_asset_prepare_failed';
  end if;

  asset_status := asset ->> 'status';
  if asset_status = 'delete_pending' then
    lease_expires_at := nullif(asset ->> 'deletion_lease_expires_at', '')::timestamptz;
    retry_after_seconds := greatest(
      1,
      ceil(extract(epoch from (
        coalesce(lease_expires_at, clock_timestamp() + interval '2 minutes')
        - clock_timestamp()
      )))::integer
    );
    return pg_catalog.jsonb_build_object(
      'status', 'cleanup_in_progress',
      'retry_after_seconds', retry_after_seconds
    );
  end if;

  if asset_status not in ('staged', 'claimed') then
    raise exception using errcode = 'P0001', message = 'media_asset_prepare_invalid_state';
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'ready',
    'asset_status', asset_status
  );
end;
$function$;

do $grants$
begin
  execute 'revoke all on function public.prepare_media_asset_for_use_v1(uuid,text,text,text,timestamptz) from public, anon, authenticated';
  execute 'grant execute on function public.prepare_media_asset_for_use_v1(uuid,text,text,text,timestamptz) to service_role';
end;
$grants$;
