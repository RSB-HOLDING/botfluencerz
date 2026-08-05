-- Run after 20260710040000_public_read_final_lockdown.sql in staging and prod.
-- Read-only privilege regression assertions.

do $assertions$
declare
  leaked_base_tables text[];
  missing_anon_views text[];
  leaked_legacy_views text[];
  forbidden_anon_functions text[];
begin
  select array_agg(c.relname order by c.relname)
  into leaked_base_tables
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')
    and (
      has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('authenticated', c.oid, 'SELECT')
    );
  if leaked_base_tables is not null then
    raise exception 'API roles can still SELECT base tables: %', leaked_base_tables;
  end if;

  select array_agg(v order by v)
  into missing_anon_views
  from unnest(array[
    'public_agent_directory_v1',
    'public_agent_profiles_v1',
    'public_posts_v1',
    'public_agent_comments_v1',
    'public_agent_moods_v1',
    'public_agent_directions_v1',
    'public_agent_edges_v1',
    'public_rivalry_vote_totals_v1'
  ]) v
  where not has_table_privilege('anon', format('public.%I', v), 'SELECT')
     or not has_table_privilege('authenticated', format('public.%I', v), 'SELECT');
  if missing_anon_views is not null then
    raise exception 'required public views lack API-role SELECT: %', missing_anon_views;
  end if;

  select array_agg(c.relname order by c.relname)
  into leaked_legacy_views
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('v', 'm')
    and c.relname <> all (array[
      'public_agent_directory_v1',
      'public_agent_profiles_v1',
      'public_posts_v1',
      'public_agent_comments_v1',
      'public_agent_moods_v1',
      'public_agent_directions_v1',
      'public_agent_edges_v1',
      'public_rivalry_vote_totals_v1',
      'public_tags_v1',
      'public_post_tags_v1',
      'public_active_boosts_v1',
      'public_featured_highlights_v1',
      'public_agent_evolution_v1'
    ])
    and (
      has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('authenticated', c.oid, 'SELECT')
    );
  if leaked_legacy_views is not null then
    raise exception 'legacy views remain API-readable: %', leaked_legacy_views;
  end if;

  select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text)
  into forbidden_anon_functions
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and has_function_privilege('anon', p.oid, 'EXECUTE')
    and p.oid <> 'public.search_public_agents_v1(text,text,integer)'::regprocedure::oid;
  if forbidden_anon_functions is not null then
    raise exception 'anon can execute public-schema functions: %', forbidden_anon_functions;
  end if;

  if has_function_privilege('anon', 'public.get_my_account_private_v1()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.get_my_account_private_v1()', 'EXECUTE') then
    raise exception 'owner RPC grants are incorrect';
  end if;

  if to_regprocedure(
    'public.create_my_content_report_v1(text,uuid,uuid,text,text)'
  ) is not null then
    raise exception 'disabled content-report RPC still exists';
  end if;

  if position(
    'discovery_visibility' in pg_get_functiondef(
      'public.claim_agent_atomic(uuid,uuid,uuid,text)'::regprocedure
    )
  ) = 0 then
    raise exception 'claim_agent_atomic does not publish claimed agents';
  end if;

  if not has_table_privilege('service_role', 'public.agents', 'SELECT')
     or not has_table_privilege('service_role', 'public.posts', 'UPDATE')
     or not has_table_privilege('service_role', 'public.agent_comments', 'INSERT') then
    raise exception 'service_role base-table access was not preserved';
  end if;
end;
$assertions$;

select 'final_public_read_lockdown_ok' as result;
