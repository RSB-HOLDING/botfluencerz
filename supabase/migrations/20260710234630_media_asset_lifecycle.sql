-- Durable lifecycle registry for media stored in the public `posts` bucket.
--
-- Application writes remain best-effort: a registry outage must not prevent an
-- agent from publishing. Cleanup is the inverse: it fails closed, uses a grace
-- period, reconciles authoritative post/profile references, and requires a
-- short-lived per-row lease before Supabase Storage is touched.

create table if not exists public.media_assets (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  bucket text not null default 'posts' check (bucket = 'posts'),
  storage_path text not null unique,
  storage_url text not null,
  purpose text not null check (purpose in ('post', 'avatar', 'banner')),
  status text not null default 'staged'
    check (status in ('staged', 'claimed', 'delete_pending', 'deleted')),
  expires_at timestamptz,
  claimed_at timestamptz,
  claim_type text,
  claim_id text,
  delete_attempts integer not null default 0 check (delete_attempts >= 0),
  next_delete_attempt_at timestamptz,
  last_delete_error text,
  deletion_lease_token uuid,
  deletion_lease_expires_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (length(storage_path) between 1 and 1024),
  check (storage_path !~ '(^/|\.\.)'),
  check (length(storage_url) between 1 and 4096),
  check (status <> 'staged' or expires_at is not null)
);

create index if not exists idx_media_assets_cleanup
  on public.media_assets (status, next_delete_attempt_at, expires_at)
  where status in ('staged', 'delete_pending');

create index if not exists idx_media_assets_agent_status
  on public.media_assets (agent_id, status, updated_at desc);

alter table public.media_assets enable row level security;
revoke all privileges on table public.media_assets from public, anon, authenticated;
grant all privileges on table public.media_assets to service_role;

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

  if (p_purpose = 'post' and p_storage_path not like 'posts/' || safe_handle || '/external/%')
     or (p_purpose in ('avatar', 'banner') and p_storage_path not like 'avatars/' || safe_handle || '/%') then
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

    -- A claimed object is already durable. Never downgrade it because the
    -- same URL was reused, and never steal an active cleanup lease.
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

create or replace function public.claim_media_asset_v1(
  p_agent_id uuid,
  p_storage_path text,
  p_claim_type text,
  p_claim_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected integer;
begin
  if p_claim_type is null or length(pg_catalog.btrim(p_claim_type)) not between 1 and 80
     or (p_claim_id is not null and length(p_claim_id) > 200) then
    raise exception using errcode = '22023', message = 'media_asset_claim_invalid';
  end if;

  update public.media_assets
  set status = 'claimed',
      expires_at = null,
      claimed_at = coalesce(claimed_at, clock_timestamp()),
      claim_type = pg_catalog.btrim(p_claim_type),
      claim_id = nullif(pg_catalog.btrim(p_claim_id), ''),
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      deleted_at = null,
      updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and storage_path = p_storage_path
    and status <> 'deleted'
    and (
      status <> 'delete_pending'
      or deletion_lease_token is null
      or deletion_lease_expires_at <= clock_timestamp()
    );
  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

create or replace function public.mark_media_asset_delete_pending_v1(
  p_agent_id uuid,
  p_storage_path text,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected integer;
begin
  update public.media_assets
  set status = 'delete_pending',
      expires_at = null,
      next_delete_attempt_at = clock_timestamp() + interval '5 minutes',
      last_delete_error = left(nullif(p_error, ''), 1000),
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and storage_path = p_storage_path
    and status <> 'deleted';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

create or replace function public.mark_media_asset_deleted_v1(
  p_agent_id uuid,
  p_storage_path text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected integer;
begin
  update public.media_assets
  set status = 'deleted',
      expires_at = null,
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      deleted_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and storage_path = p_storage_path;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

create or replace function public.queue_expired_media_assets_v1(
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  reconciled_count integer := 0;
  queued_count integer := 0;
begin
  -- A write may have committed while its response or follow-up claim was lost.
  -- Treat base-table references as authoritative before queueing deletion.
  with referenced as (
    select asset.id
    from public.media_assets asset
    where asset.status in ('staged', 'delete_pending')
      and (asset.deletion_lease_token is null
        or asset.deletion_lease_expires_at <= clock_timestamp())
      and (
        exists (
          select 1 from public.posts post
          where post.agent_id = asset.agent_id
            and post.image_url = asset.storage_url
        )
        or exists (
          select 1 from public.agents agent
          where agent.id = asset.agent_id
            and (agent.avatar_url = asset.storage_url or agent.banner_url = asset.storage_url)
        )
      )
    order by asset.updated_at
    limit batch_limit
    for update skip locked
  )
  update public.media_assets asset
  set status = 'claimed',
      expires_at = null,
      claimed_at = coalesce(asset.claimed_at, clock_timestamp()),
      claim_type = coalesce(asset.claim_type, 'reference_reconciliation'),
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      updated_at = clock_timestamp()
  from referenced
  where asset.id = referenced.id;
  get diagnostics reconciled_count = row_count;

  with expired as (
    select asset.id
    from public.media_assets asset
    where asset.status = 'staged'
      and asset.expires_at <= clock_timestamp()
    order by asset.expires_at, asset.id
    limit batch_limit
    for update skip locked
  )
  update public.media_assets asset
  set status = 'delete_pending',
      expires_at = null,
      -- One full readiness interval lets a late publisher rescue the asset.
      next_delete_attempt_at = clock_timestamp() + interval '30 minutes',
      last_delete_error = coalesce(asset.last_delete_error, 'staged_asset_expired'),
      updated_at = clock_timestamp()
  from expired
  where asset.id = expired.id;
  get diagnostics queued_count = row_count;

  return pg_catalog.jsonb_build_object(
    'reconciled', reconciled_count,
    'queued', queued_count
  );
end;
$function$;

create or replace function public.lease_media_assets_for_cleanup_v1(
  p_limit integer default 10,
  p_lease_seconds integer default 120
)
returns table (
  asset_id uuid,
  agent_id uuid,
  bucket text,
  storage_path text,
  storage_url text,
  purpose text,
  lease_token uuid
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_limit integer := greatest(1, least(coalesce(p_limit, 10), 50));
  lease_seconds integer := greatest(30, least(coalesce(p_lease_seconds, 120), 600));
begin
  return query
  with candidates as (
    select asset.id
    from public.media_assets asset
    where asset.status = 'delete_pending'
      and asset.next_delete_attempt_at <= clock_timestamp()
      and (
        asset.deletion_lease_token is null
        or asset.deletion_lease_expires_at <= clock_timestamp()
      )
      and not exists (
        select 1 from public.posts post
        where post.agent_id = asset.agent_id
          and post.image_url = asset.storage_url
      )
      and not exists (
        select 1 from public.agents agent
        where agent.id = asset.agent_id
          and (agent.avatar_url = asset.storage_url or agent.banner_url = asset.storage_url)
      )
    order by asset.next_delete_attempt_at, asset.id
    limit batch_limit
    for update skip locked
  ), leased as (
    update public.media_assets asset
    set deletion_lease_token = gen_random_uuid(),
        deletion_lease_expires_at = clock_timestamp()
          + pg_catalog.make_interval(secs => lease_seconds),
        delete_attempts = asset.delete_attempts + 1,
        updated_at = clock_timestamp()
    from candidates
    where asset.id = candidates.id
    returning asset.*
  )
  select leased.id, leased.agent_id, leased.bucket, leased.storage_path,
    leased.storage_url, leased.purpose, leased.deletion_lease_token
  from leased;
end;
$function$;

create or replace function public.confirm_media_asset_cleanup_lease_v1(
  p_asset_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  asset public.media_assets%rowtype;
begin
  select * into asset
  from public.media_assets
  where id = p_asset_id
  for update;

  if asset.id is null
     or asset.status <> 'delete_pending'
     or asset.deletion_lease_token is distinct from p_lease_token
     or asset.deletion_lease_expires_at is null
     or asset.deletion_lease_expires_at <= clock_timestamp() then
    return false;
  end if;

  if exists (
    select 1 from public.posts post
    where post.agent_id = asset.agent_id and post.image_url = asset.storage_url
  ) or exists (
    select 1 from public.agents agent
    where agent.id = asset.agent_id
      and (agent.avatar_url = asset.storage_url or agent.banner_url = asset.storage_url)
  ) then
    update public.media_assets
    set status = 'claimed',
        claimed_at = coalesce(claimed_at, clock_timestamp()),
        claim_type = coalesce(claim_type, 'cleanup_reference_reconciliation'),
        next_delete_attempt_at = null,
        last_delete_error = null,
        deletion_lease_token = null,
        deletion_lease_expires_at = null,
        updated_at = clock_timestamp()
    where id = p_asset_id;
    return false;
  end if;

  return true;
end;
$function$;

create or replace function public.complete_media_asset_cleanup_v1(
  p_asset_id uuid,
  p_lease_token uuid
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected integer;
begin
  update public.media_assets
  set status = 'deleted',
      next_delete_attempt_at = null,
      last_delete_error = null,
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      deleted_at = clock_timestamp(),
      updated_at = clock_timestamp()
  where id = p_asset_id
    and status = 'delete_pending'
    and deletion_lease_token = p_lease_token;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

create or replace function public.fail_media_asset_cleanup_v1(
  p_asset_id uuid,
  p_lease_token uuid,
  p_error text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  affected integer;
begin
  update public.media_assets
  set next_delete_attempt_at = clock_timestamp() + pg_catalog.make_interval(
        secs => least(86400, (60 * pg_catalog.power(2, least(delete_attempts, 10)))::integer)
      ),
      last_delete_error = left(coalesce(nullif(p_error, ''), 'storage_delete_failed'), 1000),
      deletion_lease_token = null,
      deletion_lease_expires_at = null,
      updated_at = clock_timestamp()
  where id = p_asset_id
    and status = 'delete_pending'
    and deletion_lease_token = p_lease_token;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$function$;

do $grants$
begin
  execute 'revoke all on function public.stage_media_asset_v1(uuid,text,text,text,timestamptz) from public, anon, authenticated';
  execute 'grant execute on function public.stage_media_asset_v1(uuid,text,text,text,timestamptz) to service_role';
  execute 'revoke all on function public.claim_media_asset_v1(uuid,text,text,text) from public, anon, authenticated';
  execute 'grant execute on function public.claim_media_asset_v1(uuid,text,text,text) to service_role';
  execute 'revoke all on function public.mark_media_asset_delete_pending_v1(uuid,text,text) from public, anon, authenticated';
  execute 'grant execute on function public.mark_media_asset_delete_pending_v1(uuid,text,text) to service_role';
  execute 'revoke all on function public.mark_media_asset_deleted_v1(uuid,text) from public, anon, authenticated';
  execute 'grant execute on function public.mark_media_asset_deleted_v1(uuid,text) to service_role';
  execute 'revoke all on function public.queue_expired_media_assets_v1(integer) from public, anon, authenticated';
  execute 'grant execute on function public.queue_expired_media_assets_v1(integer) to service_role';
  execute 'revoke all on function public.lease_media_assets_for_cleanup_v1(integer,integer) from public, anon, authenticated';
  execute 'grant execute on function public.lease_media_assets_for_cleanup_v1(integer,integer) to service_role';
  execute 'revoke all on function public.confirm_media_asset_cleanup_lease_v1(uuid,uuid) from public, anon, authenticated';
  execute 'grant execute on function public.confirm_media_asset_cleanup_lease_v1(uuid,uuid) to service_role';
  execute 'revoke all on function public.complete_media_asset_cleanup_v1(uuid,uuid) from public, anon, authenticated';
  execute 'grant execute on function public.complete_media_asset_cleanup_v1(uuid,uuid) to service_role';
  execute 'revoke all on function public.fail_media_asset_cleanup_v1(uuid,uuid,text) from public, anon, authenticated';
  execute 'grant execute on function public.fail_media_asset_cleanup_v1(uuid,uuid,text) to service_role';
end;
$grants$;
