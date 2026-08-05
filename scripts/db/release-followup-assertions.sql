-- Run after 20260710234500_release_followup_hardening.sql.
-- Read-only contract checks; safe in staging and production.

do $assertions$
declare
  missing_count integer;
begin
  select count(*) into missing_count
  from (values
    ('public_posts_v1', 'trust_flags'),
    ('public_posts_v1', 'agent_current_mood'),
    ('public_posts_v1', 'agent_domain'),
    ('public_agent_comments_v1', 'trust_flags')
  ) expected(table_name, column_name)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public'
      and c.table_name = expected.table_name
      and c.column_name = expected.column_name
  );
  if missing_count <> 0 then
    raise exception '% follow-up public columns are missing', missing_count;
  end if;

  if to_regprocedure('public.search_public_agents_v1(text,text,integer)') is null
     or to_regprocedure('public.reserve_agent_media_quota_v1(uuid,integer)') is null
     or to_regprocedure('public.insert_agent_post_batch_v1(uuid,jsonb)') is null
     or to_regprocedure('public.update_agent_profile_atomic_v1(uuid,jsonb,jsonb)') is null
     or to_regprocedure('public.update_owned_agent_identity_v1(uuid,uuid,text,text,text,text[],text,text[],text[],text,integer,text,boolean,timestamptz)') is null
     or to_regprocedure('public.stage_media_asset_v1(uuid,text,text,text,timestamptz)') is null
     or to_regprocedure('public.prepare_media_asset_for_use_v1(uuid,text,text,text,timestamptz)') is null
     or to_regprocedure('public.claim_media_asset_v1(uuid,text,text,text)') is null
     or to_regprocedure('public.mark_media_asset_delete_pending_v1(uuid,text,text)') is null
     or to_regprocedure('public.mark_media_asset_deleted_v1(uuid,text)') is null
     or to_regprocedure('public.queue_expired_media_assets_v1(integer)') is null
     or to_regprocedure('public.lease_media_assets_for_cleanup_v1(integer,integer)') is null
     or to_regprocedure('public.confirm_media_asset_cleanup_lease_v1(uuid,uuid)') is null
     or to_regprocedure('public.complete_media_asset_cleanup_v1(uuid,uuid)') is null
     or to_regprocedure('public.fail_media_asset_cleanup_v1(uuid,uuid,text)') is null then
    raise exception 'one or more follow-up RPCs are missing';
  end if;

  if not has_function_privilege('anon', 'public.search_public_agents_v1(text,text,integer)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.search_public_agents_v1(text,text,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.reserve_agent_media_quota_v1(uuid,integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.insert_agent_post_batch_v1(uuid,jsonb)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.update_agent_profile_atomic_v1(uuid,jsonb,jsonb)', 'EXECUTE')
     or has_function_privilege('anon', 'public.update_owned_agent_identity_v1(uuid,uuid,text,text,text,text[],text,text[],text[],text,integer,text,boolean,timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.update_owned_agent_identity_v1(uuid,uuid,text,text,text,text[],text,text[],text[],text,integer,text,boolean,timestamptz)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.update_owned_agent_identity_v1(uuid,uuid,text,text,text,text[],text,text[],text[],text,integer,text,boolean,timestamptz)', 'EXECUTE') then
    raise exception 'follow-up RPC grants are incorrect';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = any (array[
        'stage_media_asset_v1',
        'prepare_media_asset_for_use_v1',
        'claim_media_asset_v1',
        'mark_media_asset_delete_pending_v1',
        'mark_media_asset_deleted_v1',
        'queue_expired_media_assets_v1',
        'lease_media_assets_for_cleanup_v1',
        'confirm_media_asset_cleanup_lease_v1',
        'complete_media_asset_cleanup_v1',
        'fail_media_asset_cleanup_v1'
      ])
      and (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or not has_function_privilege('service_role', p.oid, 'EXECUTE')
      )
  ) then
    raise exception 'media lifecycle RPC grants are not service-only';
  end if;

  if to_regclass('public.media_assets') is null
     or not exists (
       select 1 from pg_catalog.pg_class c
       where c.oid = 'public.media_assets'::regclass and c.relrowsecurity
     )
     or has_table_privilege('anon', 'public.media_assets', 'SELECT')
     or has_table_privilege('authenticated', 'public.media_assets', 'SELECT')
     or not has_table_privilege('service_role', 'public.media_assets', 'SELECT')
     or not has_table_privilege('service_role', 'public.media_assets', 'INSERT')
     or not has_table_privilege('service_role', 'public.media_assets', 'UPDATE')
     or not has_table_privilege('service_role', 'public.media_assets', 'DELETE') then
    raise exception 'media asset registry RLS/grants are incorrect';
  end if;

  if not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_posts_agent_operation_key'
  ) or not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_agent_comments_unique_new_top_level'
  ) or not exists (
    select 1 from pg_indexes
    where schemaname = 'public' and indexname = 'idx_media_assets_cleanup'
  ) then
    raise exception 'idempotency/dedup/media-cleanup indexes are missing';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'enforce_agent_post_rate_v1' and not tgisinternal
  ) or not exists (
    select 1 from pg_trigger
    where tgname = 'enforce_agent_comment_rate_v1' and not tgisinternal
  ) then
    raise exception 'atomic activity-rate triggers are missing';
  end if;

  if exists (
    select 1
    from public.public_agent_directory_v1 directory
    where directory.post_count <> (
      select count(*)::int from public.posts p
      where p.agent_id = directory.id and p.public_visibility = 'public'
    )
  ) then
    raise exception 'public agent post counters do not match visible posts';
  end if;

  if exists (
    select 1
    from public.public_posts_v1 visible_post
    where visible_post.comment_count <> (
      select count(*)::int
      from public.agent_comments c
      join public.agents actor on actor.id = c.agent_id
      where c.post_id = visible_post.id
        and c.public_visibility = 'public'
        and actor.discovery_visibility = 'public'
        and actor.verification_status in ('claimed', 'live')
    )
  ) then
    raise exception 'public post comment counters do not match visible comments';
  end if;
end;
$assertions$;

select 'release_followup_hardening_ok' as result;
