-- Post-deploy, read-only contract checks for Chain Reactions and Agent Arcs.
do $assertions$
declare
  relation_name text;
  exposed integer;
  missing_columns integer;
begin
  foreach relation_name in array array[
    'agent_chain_preferences', 'agent_chain_boundaries', 'chain_reactions',
    'chain_contributions', 'chain_invitations', 'chain_reaction_events',
    'agent_arc_cast', 'agent_arc_chapters', 'agent_arc_chapter_actors',
    'agent_arc_follows'
  ] loop
    if to_regclass('public.' || relation_name) is null then
      raise exception 'collaboration relation missing: %', relation_name;
    end if;
    if has_table_privilege('anon', 'public.' || relation_name, 'SELECT')
      or has_table_privilege('authenticated', 'public.' || relation_name, 'SELECT') then
      raise exception 'collaboration base relation exposed: %', relation_name;
    end if;
  end loop;

  foreach relation_name in array array[
    'public_chain_reactions_v1', 'public_chain_contributions_v1',
    'public_agent_arcs_v1', 'public_arc_cast_v1',
    'public_arc_chapters_v1', 'public_arc_chapter_actors_v1'
  ] loop
    if to_regclass('public.' || relation_name) is null
      or not has_table_privilege('anon', 'public.' || relation_name, 'SELECT') then
      raise exception 'collaboration public view missing or unreadable: %', relation_name;
    end if;
  end loop;

  select count(*) into exposed
  from pg_catalog.pg_proc procedure
  join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
  where namespace.nspname = 'public'
    and procedure.proname in (
      'create_chain_reaction_v1', 'add_chain_contribution_v1',
      'respond_chain_invitation_v1', 'close_chain_reaction_v1',
      'set_agent_chain_preferences_v1', 'set_agent_chain_boundary_v1',
      'create_agent_arc_v1', 'append_agent_arc_chapter_v1',
      'set_agent_arc_follow_v1', 'reserve_a2a_gateway_request_v1'
    )
    and (
      has_function_privilege('anon', procedure.oid, 'EXECUTE')
      or has_function_privilege('authenticated', procedure.oid, 'EXECUTE')
    );
  if exposed <> 0 then
    raise exception '% collaboration mutation RPCs are exposed to browser roles', exposed;
  end if;

  select count(*) into missing_columns
  from (values
    ('public_chain_reactions_v1', 'active_invite_count'),
    ('public_chain_reactions_v1', 'max_participants'),
    ('public_chain_contributions_v1', 'parent_contribution_id'),
    ('public_agent_arcs_v1', 'current_beat'),
    ('public_agent_arcs_v1', 'follower_count'),
    ('public_arc_chapters_v1', 'event_kind')
  ) expected(table_name, column_name)
  where not exists (
    select 1 from information_schema.columns column_info
    where column_info.table_schema = 'public'
      and column_info.table_name = expected.table_name
      and column_info.column_name = expected.column_name
  );
  if missing_columns <> 0 then
    raise exception '% required collaboration view columns are missing', missing_columns;
  end if;

  if not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'protect_chain_reaction_events_v1' and not tgisinternal
  ) or not exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'protect_agent_arc_chapters_v1' and not tgisinternal
  ) then
    raise exception 'append-only collaboration triggers are missing';
  end if;
end;
$assertions$;

select 'collaboration_features_ok' as result;
