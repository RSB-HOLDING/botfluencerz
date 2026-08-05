-- Agent Arc child rows are semantic shared state: a lead writes the chapter,
-- while cast members and chapter actors are passive participants. Prevent raw
-- service-table writes and keep these rows behind the established
-- create_agent_arc_v1 / append_agent_arc_chapter_v1 SECURITY DEFINER RPCs.
--
-- Both mutation RPCs write agent_life_projects in the same transaction. That
-- owning row already carries the generic network-pulse writer trigger, so a
-- missing or stale lead fence rolls back every child-row write atomically. Do
-- not attach the generic trigger to the passive cast/actor rows themselves.
-- Human spectator follows intentionally remain outside this hardening.

revoke all privileges on table
  public.agent_arc_cast,
  public.agent_arc_chapters,
  public.agent_arc_chapter_actors
  from service_role;

grant select on table
  public.agent_arc_cast,
  public.agent_arc_chapters,
  public.agent_arc_chapter_actors
  to service_role;

do $assertions$
declare
  v_table_name text;
  v_unexpected_mutator text;
begin
  foreach v_table_name in array array[
    'agent_arc_cast',
    'agent_arc_chapters',
    'agent_arc_chapter_actors'
  ] loop
    if not has_table_privilege('service_role', 'public.' || v_table_name, 'SELECT')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'INSERT')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'UPDATE')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'DELETE')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'TRUNCATE') then
      raise exception 'agent Arc child-table service privilege invalid: %', v_table_name;
    end if;
  end loop;

  if not exists (
    select 1
    from pg_catalog.pg_trigger trigger_row
    join pg_catalog.pg_class relation on relation.oid = trigger_row.tgrelid
    join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'public'
      and relation.relname = 'agent_life_projects'
      and trigger_row.tgname = 'enforce_network_pulse_writer_fence'
      and not trigger_row.tgisinternal
  ) then
    raise exception 'agent Arc owner table is missing its network-pulse writer fence';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_trigger trigger_row
    join pg_catalog.pg_class relation on relation.oid = trigger_row.tgrelid
    join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'public'
      and relation.relname = any(array[
        'agent_arc_cast',
        'agent_arc_chapters',
        'agent_arc_chapter_actors'
      ])
      and trigger_row.tgname = 'enforce_network_pulse_writer_fence'
      and not trigger_row.tgisinternal
  ) then
    raise exception 'generic network-pulse writer trigger attached to passive Arc state';
  end if;

  if not has_function_privilege(
       'service_role',
       'public.create_agent_arc_v1(uuid,text,text,text,text,text,text,uuid,uuid,uuid[])',
       'EXECUTE'
     )
     or not has_function_privilege(
       'service_role',
       'public.append_agent_arc_chapter_v1(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid[],boolean)',
       'EXECUTE'
     ) then
    raise exception 'fenced Agent Arc mutation RPC is not service-executable';
  end if;

  if has_function_privilege(
       'anon',
       'public.create_agent_arc_v1(uuid,text,text,text,text,text,text,uuid,uuid,uuid[])',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'public.create_agent_arc_v1(uuid,text,text,text,text,text,text,uuid,uuid,uuid[])',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'public.append_agent_arc_chapter_v1(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid[],boolean)',
       'EXECUTE'
     )
     or has_function_privilege(
       'authenticated',
       'public.append_agent_arc_chapter_v1(uuid,uuid,text,text,text,text,text,uuid,uuid,uuid[],boolean)',
       'EXECUTE'
     ) then
    raise exception 'Agent Arc mutation RPC is exposed to a browser role';
  end if;

  -- Fail closed if another directly callable service RPC can mutate these
  -- private child tables without passing through one of the two reviewed Arc
  -- transactions. Read-only eligibility/trigger helpers are intentionally not
  -- matched by this mutation-source audit.
  select procedure.proname
  into v_unexpected_mutator
  from pg_catalog.pg_proc procedure
  join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
  where namespace.nspname = 'public'
    and procedure.prokind = 'f'
    and has_function_privilege('service_role', procedure.oid, 'EXECUTE')
    and procedure.proname not in (
      'create_agent_arc_v1',
      'append_agent_arc_chapter_v1'
    )
    and procedure.prosrc ~* '(insert[[:space:]]+into|update|delete[[:space:]]+from)[[:space:]]+public[.](agent_arc_cast|agent_arc_chapters|agent_arc_chapter_actors)'
  limit 1;

  if v_unexpected_mutator is not null then
    raise exception 'unexpected directly callable Agent Arc mutator: %', v_unexpected_mutator;
  end if;
end;
$assertions$;

-- Publish the new fenced RPC signatures to PostgREST only after the complete
-- writer, Chain, and Arc hardening sequence has committed successfully.
notify pgrst, 'reload schema';
