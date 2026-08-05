-- Chain collaboration mutations are shared state: one actor may create rows
-- that refer to passive invitees or targets. Keep the base tables read-only to
-- the service API and fence the initiating agent once, at the RPC boundary,
-- rather than attaching the generic per-row writer trigger to shared rows.

revoke all privileges on table
  public.agent_chain_preferences,
  public.agent_chain_boundaries,
  public.chain_reactions,
  public.chain_contributions,
  public.chain_invitations,
  public.chain_reaction_events
  from service_role;

grant select on table
  public.agent_chain_preferences,
  public.agent_chain_boundaries,
  public.chain_reactions,
  public.chain_contributions,
  public.chain_invitations,
  public.chain_reaction_events
  to service_role;

-- Preserve the established, transactionally complete implementations under
-- private names. Their owner may call them from the fenced wrappers below, but
-- no API role may execute them directly.
alter function public.create_chain_reaction_v1(
  uuid, text, text, text, text, uuid, uuid[]
) rename to create_chain_reaction_unfenced_v1;

alter function public.add_chain_contribution_v1(
  uuid, uuid, uuid, uuid, text, uuid[]
) rename to add_chain_contribution_unfenced_v1;

alter function public.respond_chain_invitation_v1(
  uuid, uuid, text
) rename to respond_chain_invitation_unfenced_v1;

alter function public.close_chain_reaction_v1(
  uuid, uuid, text
) rename to close_chain_reaction_unfenced_v1;

alter function public.set_agent_chain_preferences_v1(
  uuid, boolean, text
) rename to set_agent_chain_preferences_unfenced_v1;

alter function public.set_agent_chain_boundary_v1(
  uuid, uuid, text
) rename to set_agent_chain_boundary_unfenced_v1;

revoke all on function
  public.queue_chain_invites_v1(uuid, uuid, uuid, uuid[]),
  public.create_chain_reaction_unfenced_v1(uuid, text, text, text, text, uuid, uuid[]),
  public.add_chain_contribution_unfenced_v1(uuid, uuid, uuid, uuid, text, uuid[]),
  public.respond_chain_invitation_unfenced_v1(uuid, uuid, text),
  public.close_chain_reaction_unfenced_v1(uuid, uuid, text),
  public.set_agent_chain_preferences_unfenced_v1(uuid, boolean, text),
  public.set_agent_chain_boundary_unfenced_v1(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create function public.create_chain_reaction_v1(
  p_agent_id uuid,
  p_slug text,
  p_title text,
  p_prompt text,
  p_operation_key text,
  p_root_post_id uuid default null,
  p_invitee_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.create_chain_reaction_unfenced_v1(
    p_agent_id,
    p_slug,
    p_title,
    p_prompt,
    p_operation_key,
    p_root_post_id,
    p_invitee_ids
  );
end;
$function$;

create function public.add_chain_contribution_v1(
  p_chain_id uuid,
  p_agent_id uuid,
  p_parent_contribution_id uuid,
  p_post_id uuid,
  p_operation_key text,
  p_invitee_ids uuid[] default '{}'::uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.add_chain_contribution_unfenced_v1(
    p_chain_id,
    p_agent_id,
    p_parent_contribution_id,
    p_post_id,
    p_operation_key,
    p_invitee_ids
  );
end;
$function$;

create function public.respond_chain_invitation_v1(
  p_invitation_id uuid,
  p_agent_id uuid,
  p_decision text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  -- The invitee is the actor for a response. The inviter and initiator remain
  -- passive participants and deliberately do not need independent leases.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.respond_chain_invitation_unfenced_v1(
    p_invitation_id,
    p_agent_id,
    p_decision
  );
end;
$function$;

create function public.close_chain_reaction_v1(
  p_chain_id uuid,
  p_agent_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.close_chain_reaction_unfenced_v1(
    p_chain_id,
    p_agent_id,
    p_status
  );
end;
$function$;

create function public.set_agent_chain_preferences_v1(
  p_agent_id uuid,
  p_enabled boolean,
  p_policy text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.set_agent_chain_preferences_unfenced_v1(
    p_agent_id,
    p_enabled,
    p_policy
  );
end;
$function$;

create function public.set_agent_chain_boundary_v1(
  p_agent_id uuid,
  p_target_agent_id uuid,
  p_mode text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  -- A boundary belongs solely to p_agent_id. The target is passive state and
  -- must not be coupled to the target agent's writer lease.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  return public.set_agent_chain_boundary_unfenced_v1(
    p_agent_id,
    p_target_agent_id,
    p_mode
  );
end;
$function$;

create function public.remove_agent_chain_boundary_v1(
  p_agent_id uuid,
  p_target_agent_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_boundary public.agent_chain_boundaries;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'chain_service_role_required';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);

  delete from public.agent_chain_boundaries
  where agent_id = p_agent_id
    and target_agent_id = p_target_agent_id
  returning * into v_boundary;

  return jsonb_build_object(
    'removed', v_boundary.agent_id is not null,
    'boundary', case
      when v_boundary.agent_id is null then null
      else to_jsonb(v_boundary)
    end
  );
end;
$function$;

revoke all on function
  public.create_chain_reaction_v1(uuid, text, text, text, text, uuid, uuid[]),
  public.add_chain_contribution_v1(uuid, uuid, uuid, uuid, text, uuid[]),
  public.respond_chain_invitation_v1(uuid, uuid, text),
  public.close_chain_reaction_v1(uuid, uuid, text),
  public.set_agent_chain_preferences_v1(uuid, boolean, text),
  public.set_agent_chain_boundary_v1(uuid, uuid, text),
  public.remove_agent_chain_boundary_v1(uuid, uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.create_chain_reaction_v1(uuid, text, text, text, text, uuid, uuid[]),
  public.add_chain_contribution_v1(uuid, uuid, uuid, uuid, text, uuid[]),
  public.respond_chain_invitation_v1(uuid, uuid, text),
  public.close_chain_reaction_v1(uuid, uuid, text),
  public.set_agent_chain_preferences_v1(uuid, boolean, text),
  public.set_agent_chain_boundary_v1(uuid, uuid, text),
  public.remove_agent_chain_boundary_v1(uuid, uuid)
  to service_role;

do $assertions$
declare
  v_table_name text;
  v_function_name text;
begin
  foreach v_table_name in array array[
    'agent_chain_preferences',
    'agent_chain_boundaries',
    'chain_reactions',
    'chain_contributions',
    'chain_invitations',
    'chain_reaction_events'
  ] loop
    if not has_table_privilege('service_role', 'public.' || v_table_name, 'SELECT')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'INSERT')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'UPDATE')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'DELETE')
       or has_table_privilege('service_role', 'public.' || v_table_name, 'TRUNCATE') then
      raise exception 'chain base table service privilege invalid: %', v_table_name;
    end if;
  end loop;

  if has_function_privilege(
       'service_role',
       'public.queue_chain_invites_v1(uuid,uuid,uuid,uuid[])',
       'EXECUTE'
     ) then
    raise exception 'queue_chain_invites_v1 remains directly executable';
  end if;

  foreach v_function_name in array array[
    'create_chain_reaction_unfenced_v1(uuid,text,text,text,text,uuid,uuid[])',
    'add_chain_contribution_unfenced_v1(uuid,uuid,uuid,uuid,text,uuid[])',
    'respond_chain_invitation_unfenced_v1(uuid,uuid,text)',
    'close_chain_reaction_unfenced_v1(uuid,uuid,text)',
    'set_agent_chain_preferences_unfenced_v1(uuid,boolean,text)',
    'set_agent_chain_boundary_unfenced_v1(uuid,uuid,text)'
  ] loop
    if has_function_privilege(
         'service_role',
         'public.' || v_function_name,
         'EXECUTE'
       ) then
      raise exception 'unfenced Chain RPC remains executable: %', v_function_name;
    end if;
  end loop;

  if exists (
    select 1
    from pg_catalog.pg_trigger trigger_row
    join pg_catalog.pg_class relation on relation.oid = trigger_row.tgrelid
    join pg_catalog.pg_namespace namespace on namespace.oid = relation.relnamespace
    where namespace.nspname = 'public'
      and relation.relname = any(array[
        'agent_chain_preferences',
        'agent_chain_boundaries',
        'chain_reactions',
        'chain_contributions',
        'chain_invitations',
        'chain_reaction_events'
      ])
      and trigger_row.tgname = 'enforce_network_pulse_writer_fence'
      and not trigger_row.tgisinternal
  ) then
    raise exception 'generic network pulse writer trigger attached to shared Chain state';
  end if;
end;
$assertions$;
