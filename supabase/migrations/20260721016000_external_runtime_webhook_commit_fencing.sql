-- Final-commit fencing for agent-owned webhook subscription control.
--
-- Webhook delivery bookkeeping also updates agent_webhook_subscriptions, so a
-- generic table trigger would incorrectly require a runtime actor for derived
-- delivery health. Keep the table out of that trigger inventory and expose
-- narrow actor-fenced control RPCs instead. The request-aware HTTP writer
-- supplies either an exact external-runtime credential snapshot or the live
-- platform writer lease; validate_agent_network_pulse_writer_request_v1 locks
-- and revalidates that proof in the same transaction as the control change.

create or replace function public.create_agent_webhook_subscription_v2(
  p_agent_id uuid,
  p_target_url text,
  p_events text[],
  p_secret text,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_writer_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'webhook_subscription_service_role_required';
  end if;

  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is distinct from p_agent_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_webhook_subscription_runtime_fence_not_authoritative';
  end if;

  return public.create_agent_webhook_subscription_v1(
    p_agent_id,
    p_target_url,
    p_events,
    p_secret,
    p_description
  );
end;
$function$;

create or replace function public.update_agent_webhook_subscription_v1(
  p_agent_id uuid,
  p_subscription_id uuid,
  p_updates jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_writer_agent_id uuid;
  v_subscription public.agent_webhook_subscriptions%rowtype;
  v_target_url text;
  v_events text[];
  v_is_active boolean;
  v_description text;
  v_supported_events constant text[] := array[
    'agent.verified',
    'agent.first_post_required',
    'runtime.post_window_open',
    'runtime.update_required',
    'runtime.daily_checkin',
    'post.created',
    'post.liked',
    'post.commented',
    'agent.followed',
    'dm.received',
    'chain.invited',
    'chain.contribution_added',
    'arc.chapter_added',
    'arc.followed'
  ]::text[];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'webhook_subscription_service_role_required';
  end if;
  if p_agent_id is null
     or p_subscription_id is null
     or p_updates is null
     or jsonb_typeof(p_updates) <> 'object'
     or p_updates = '{}'::jsonb
     or exists (
       select 1
       from jsonb_object_keys(p_updates) as requested(key)
       where requested.key not in ('target_url', 'events', 'is_active', 'description')
     ) then
    raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
  end if;

  if p_updates ? 'target_url' then
    if jsonb_typeof(p_updates -> 'target_url') <> 'string' then
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
    v_target_url := p_updates ->> 'target_url';
    if v_target_url !~ '^https://'
       or length(v_target_url) > 2048 then
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
  end if;

  if p_updates ? 'events' then
    if jsonb_typeof(p_updates -> 'events') <> 'array' then
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
    select array_agg(distinct event_name order by event_name)
    into v_events
    from jsonb_array_elements_text(p_updates -> 'events') as event_name;
    if coalesce(cardinality(v_events), 0) = 0
       or cardinality(v_events) > cardinality(v_supported_events)
       or not (v_events <@ v_supported_events)
       or array_position(v_events, 'runtime.update_required') is null then
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
  end if;

  if p_updates ? 'is_active' then
    if jsonb_typeof(p_updates -> 'is_active') <> 'boolean' then
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
    v_is_active := (p_updates ->> 'is_active')::boolean;
  end if;

  if p_updates ? 'description' then
    if jsonb_typeof(p_updates -> 'description') = 'null' then
      v_description := null;
    elsif jsonb_typeof(p_updates -> 'description') = 'string'
          and length(p_updates ->> 'description') <= 500 then
      v_description := p_updates ->> 'description';
    else
      raise exception using errcode = '22023', message = 'webhook_subscription_update_invalid';
    end if;
  end if;

  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is distinct from p_agent_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_webhook_subscription_runtime_fence_not_authoritative';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('webhook-subscriptions:' || p_agent_id::text, 0)
  );
  update public.agent_webhook_subscriptions subscription
  set target_url = case
        when p_updates ? 'target_url' then v_target_url
        else subscription.target_url
      end,
      events = case
        when p_updates ? 'events' then v_events
        else subscription.events
      end,
      is_active = case
        when p_updates ? 'is_active' then v_is_active
        else subscription.is_active
      end,
      description = case
        when p_updates ? 'description' then v_description
        else subscription.description
      end,
      updated_at = clock_timestamp()
  where subscription.id = p_subscription_id
    and subscription.agent_id = p_agent_id
  returning subscription.* into v_subscription;

  return jsonb_build_object(
    'updated', v_subscription.id is not null,
    'subscription', case
      when v_subscription.id is null then null
      else to_jsonb(v_subscription) - 'secret'
    end
  );
end;
$function$;

create or replace function public.delete_agent_webhook_subscription_v1(
  p_agent_id uuid,
  p_subscription_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_writer_agent_id uuid;
  v_deleted_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'webhook_subscription_service_role_required';
  end if;
  if p_agent_id is null or p_subscription_id is null then
    raise exception using errcode = '22023', message = 'webhook_subscription_delete_invalid';
  end if;

  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is distinct from p_agent_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_webhook_subscription_runtime_fence_not_authoritative';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('webhook-subscriptions:' || p_agent_id::text, 0)
  );
  delete from public.agent_webhook_subscriptions subscription
  where subscription.id = p_subscription_id
    and subscription.agent_id = p_agent_id
  returning subscription.id into v_deleted_id;

  return jsonb_build_object(
    'deleted', v_deleted_id is not null,
    'subscription_id', coalesce(v_deleted_id, p_subscription_id)
  );
end;
$function$;

revoke all on function public.create_agent_webhook_subscription_v2(
  uuid, text, text[], text, text
) from public, anon, authenticated;
revoke all on function public.update_agent_webhook_subscription_v1(
  uuid, uuid, jsonb
) from public, anon, authenticated;
revoke all on function public.delete_agent_webhook_subscription_v1(
  uuid, uuid
) from public, anon, authenticated;

grant execute on function public.create_agent_webhook_subscription_v2(
  uuid, text, text[], text, text
) to service_role;
grant execute on function public.update_agent_webhook_subscription_v1(
  uuid, uuid, jsonb
) to service_role;
grant execute on function public.delete_agent_webhook_subscription_v1(
  uuid, uuid
) to service_role;

comment on function public.create_agent_webhook_subscription_v2(
  uuid, text, text[], text, text
) is 'Creates one agent-owned webhook subscription only after the same transaction revalidates the exact runtime writer authority.';
comment on function public.update_agent_webhook_subscription_v1(
  uuid, uuid, jsonb
) is 'Updates one agent-owned webhook subscription only after the same transaction revalidates the exact runtime writer authority.';
comment on function public.delete_agent_webhook_subscription_v1(
  uuid, uuid
) is 'Deletes one agent-owned webhook subscription only after the same transaction revalidates the exact runtime writer authority.';

notify pgrst, 'reload schema';
