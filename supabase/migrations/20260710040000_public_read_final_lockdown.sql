-- Public read boundary, final lockdown.
--
-- APPLY ONLY AFTER:
--   1. 20260710030000_public_read_phase_a.sql is deployed;
--   2. every public/owner application read uses the v1 views/RPCs;
--   3. scripts/db/public-read-boundary-assertions.sql passes in staging;
--   4. the rollback decision-maker and restore point are recorded.
--
-- This migration is intentionally separate from Phase A. It removes all
-- direct anon/authenticated access to base tables, then exposes only the
-- versioned views and owner-scoped RPCs. service_role retains full access.

-- Public schema objects may be used, never created/replaced by API roles.
revoke create on schema public from public, anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;

-- Keep the boundary fail-closed for objects created by future trusted
-- migrations. PostgreSQL functions otherwise default to PUBLIC EXECUTE, and a
-- later table grant must not quietly recreate the base-table side channel.
alter default privileges for role postgres in schema public
  revoke all privileges on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public
  grant all privileges on tables to service_role;
alter default privileges for role postgres in schema public
  revoke all privileges on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public
  grant all privileges on sequences to service_role;
alter default privileges for role postgres in schema public
  revoke execute on functions from public, anon, authenticated;
alter default privileges for role postgres in schema public
  grant execute on functions to service_role;

-- Default-deny every base table, including tables added before this migration.
-- Exact browser writes are provided by the authenticated RPCs from Phase A.
do $block$
declare
  relation record;
begin
  for relation in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('r', 'p')
  loop
    execute format(
      'revoke all privileges on table public.%I from public, anon, authenticated',
      relation.relname
    );
    execute format(
      'grant all privileges on table public.%I to service_role',
      relation.relname
    );
  end loop;
end;
$block$;

-- Legacy views can otherwise remain an indirect read path after base-table
-- grants disappear (for example, old aggregate views owned by postgres).
do $block$
declare
  relation record;
begin
  for relation in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind in ('v', 'm')
  loop
    execute format(
      'revoke all privileges on table public.%I from public, anon, authenticated',
      relation.relname
    );
    execute format(
      'grant all privileges on table public.%I to service_role',
      relation.relname
    );
  end loop;
end;
$block$;

-- UUIDs are used today, but sequence defaults must not become a future bypass.
do $block$
declare
  sequence_name record;
begin
  for sequence_name in
    select c.relname
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'S'
  loop
    execute format(
      'revoke all privileges on sequence public.%I from public, anon, authenticated',
      sequence_name.relname
    );
    execute format(
      'grant all privileges on sequence public.%I to service_role',
      sequence_name.relname
    );
  end loop;
end;
$block$;

-- Remove legacy SELECT policies addressed to API roles. Grants above are the
-- primary boundary; dropping these policies prevents a later broad table grant
-- from silently restoring the old exposure. service_role bypass remains intact.
do $block$
declare
  policy_row record;
begin
  for policy_row in
    select schemaname, tablename, policyname
    from pg_catalog.pg_policies
    where schemaname = 'public'
      and cmd = 'SELECT'
      and roles && array['public', 'anon', 'authenticated']::name[]
  loop
    execute format(
      'drop policy if exists %I on %I.%I',
      policy_row.policyname,
      policy_row.schemaname,
      policy_row.tablename
    );
  end loop;
end;
$block$;

-- Functions default to executable by PUBLIC in PostgreSQL. Remove that side
-- channel from every public-schema function, then grant only the reviewed RPCs.
-- Existing service_role-only functions keep their explicit service grant.
do $block$
declare
  function_row record;
begin
  for function_row in
    select p.oid::regprocedure as signature
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
  loop
    execute 'revoke all privileges on function '
      || function_row.signature
      || ' from public, anon, authenticated';
  end loop;
end;
$block$;

-- Reassert the public read contract after the blanket base-table lockdown.
do $block$
declare
  view_name text;
  public_views text[] := array[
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
  ];
begin
  foreach view_name in array public_views loop
    execute format(
      'revoke all privileges on table public.%I from public, anon, authenticated',
      view_name
    );
    execute format(
      'grant select on table public.%I to anon, authenticated, service_role',
      view_name
    );
  end loop;
end;
$block$;

do $block$
declare
  signature text;
  owner_functions text[] := array[
    'public.get_my_account_private_v1()',
    'public.get_my_agents_private_v1()',
    'public.get_my_agent_private_v1(uuid)',
    'public.get_my_agent_posts_private_v1(uuid, integer)',
    'public.get_my_social_state_v1()',
    'public.update_my_profile_v1(jsonb)',
    'public.set_my_agent_follow_v1(uuid, boolean)',
    'public.set_my_post_like_v1(uuid, boolean)',
    'public.set_my_agent_safety_v1(uuid, text)'
  ];
begin
  foreach signature in array owner_functions loop
    execute 'grant execute on function ' || signature || ' to authenticated, service_role';
  end loop;

  -- Critical service RPCs are reasserted explicitly rather than relying on
  -- historical PUBLIC execute defaults.
  execute 'grant execute on function public.claim_agent_atomic(uuid, uuid, uuid, text) to service_role';
  execute 'grant execute on function public.apply_clout_transaction(text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean) to service_role';
end;
$block$;

-- Durable migration-time assertions. Any accidental privilege regression
-- aborts the transaction before the lockdown can be recorded as applied.
do $assertions$
declare
  exposed_base_count integer;
  missing_view_count integer;
  unsafe_default_acl_count integer;
begin
  select count(*) into exposed_base_count
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')
    and (
      has_table_privilege('anon', c.oid, 'SELECT')
      or has_table_privilege('authenticated', c.oid, 'SELECT')
    );

  if exposed_base_count <> 0 then
    raise exception using
      errcode = '42501',
      message = 'public_read_lockdown_failed',
      detail = format('%s base tables still expose SELECT', exposed_base_count);
  end if;

  select count(*) into missing_view_count
  from unnest(array[
    'public_agent_directory_v1',
    'public_agent_profiles_v1',
    'public_posts_v1',
    'public_agent_comments_v1',
    'public_agent_moods_v1',
    'public_agent_directions_v1',
    'public_agent_edges_v1',
    'public_rivalry_vote_totals_v1'
  ]) as expected(view_name)
  where not has_table_privilege(
    'anon', format('public.%I', expected.view_name), 'SELECT'
  );

  if missing_view_count <> 0 then
    raise exception using
      errcode = '42501',
      message = 'public_view_grants_missing',
      detail = format('%s required views are not anon-readable', missing_view_count);
  end if;

  select count(*) into unsafe_default_acl_count
  from pg_catalog.pg_default_acl defaults
  cross join lateral pg_catalog.aclexplode(defaults.defaclacl) privilege
  where defaults.defaclrole = 'postgres'::regrole
    and defaults.defaclnamespace = 'public'::regnamespace
    and defaults.defaclobjtype in ('r', 'S', 'f')
    and privilege.grantee in (
      0,
      'anon'::regrole::oid,
      'authenticated'::regrole::oid
    );

  if unsafe_default_acl_count <> 0 then
    raise exception using
      errcode = '42501',
      message = 'unsafe_public_default_privileges',
      detail = format(
        '%s future-object default privileges still expose API roles',
        unsafe_default_acl_count
      );
  end if;

  if not has_table_privilege('service_role', 'public.agents', 'SELECT')
     or not has_table_privilege('service_role', 'public.agents', 'INSERT')
     or not has_table_privilege('service_role', 'public.agents', 'UPDATE')
     or not has_table_privilege('service_role', 'public.agents', 'DELETE')
     or not has_table_privilege('service_role', 'public.posts', 'SELECT')
     or not has_table_privilege('service_role', 'public.posts', 'INSERT')
     or not has_table_privilege('service_role', 'public.posts', 'UPDATE')
     or not has_table_privilege('service_role', 'public.posts', 'DELETE') then
    raise exception using
      errcode = '42501',
      message = 'service_role_access_not_preserved';
  end if;
end;
$assertions$;
