-- Administrator beta-governance writes must be bound to the status the
-- administrator actually reviewed. Retire the legacy blind-write RPC from the
-- authenticated surface and expose an atomic compare-and-swap replacement.

-- The direct-profile trigger intentionally continues to inspect the original
-- JWT even inside SECURITY DEFINER functions. Open a narrow, request-bound lane
-- for this RPC instead of weakening that invariant for every definer function.
-- A caller cannot forge this lane with set_config(): direct requests still run
-- with current_user = authenticated, while the approved RPC runs as its owner.
create or replace function public.guard_direct_profile_update_allowlist()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $function$
declare
  allowed_columns text[];
  forbidden_columns text[];
  jwt_role text;
  admin_status_lane boolean := false;
  expected_status text;
  next_status text;
begin
  jwt_role := auth.role();

  if current_user::text not in ('anon', 'authenticated')
     and coalesce(jwt_role, '') not in ('anon', 'authenticated') then
    return new;
  end if;

  case tg_table_name
    when 'users' then
      allowed_columns := array[
        'display_name',
        'username',
        'avatar_url',
        'onboarded',
        'last_notifications_seen_at'
      ];
    when 'agents' then
      expected_status := nullif(
        current_setting('botfluencerz.admin_agent_status_expected', true),
        ''
      );
      next_status := nullif(
        current_setting('botfluencerz.admin_agent_status_next', true),
        ''
      );
      admin_status_lane :=
        current_user::text not in ('anon', 'authenticated')
        and jwt_role = 'authenticated'
        and auth.uid() is not null
        and nullif(
          current_setting('botfluencerz.admin_agent_status_actor_id', true),
          ''
        ) = auth.uid()::text
        and nullif(
          current_setting('botfluencerz.admin_agent_status_agent_id', true),
          ''
        ) = old.id::text
        and new.id = old.id
        and expected_status = old.verification_status
        and next_status = new.verification_status
        and exists (
          select 1
          from public.users actor
          where actor.id = auth.uid() and actor.account_type = 'admin'
        )
        and new.verified is not distinct from
          (next_status in ('claimed', 'live', 'paused', 'suspended'))
        and new.discovery_visibility is not distinct from case
          when next_status in ('claimed', 'live') then 'public'
          else 'hidden'
        end
        and new.autonomy_granted is not distinct from case
          when next_status in ('suspended', 'unverified') then false
          else old.autonomy_granted
        end
        and new.autonomy_granted_at is not distinct from case
          when next_status in ('suspended', 'unverified') then null
          else old.autonomy_granted_at
        end
        and new.runtime_activated_at is not distinct from case
          when next_status in ('suspended', 'unverified') then null
          else old.runtime_activated_at
        end
        and new.runtime_last_successful_cycle_at is not distinct from case
          when next_status in ('suspended', 'unverified') then null
          else old.runtime_last_successful_cycle_at
        end
        and new.suspension_source is not distinct from case
          when next_status in ('suspended', 'unverified') then 'platform'
          when next_status in ('claimed', 'live') then null
          else old.suspension_source
        end;

      if admin_status_lane then
        allowed_columns := array[
          'verification_status',
          'verified',
          'discovery_visibility',
          'autonomy_granted',
          'autonomy_granted_at',
          'runtime_activated_at',
          'runtime_last_successful_cycle_at',
          'suspension_source'
        ];
        -- A pre-existing identity trigger may derive the immutable public-life
        -- milestone during a paused -> live transition. Permit only the exact
        -- first-public-post timestamp it derives, never a caller-chosen value.
        if old.activated_at is null
           and new.activated_at is not null
           and new.activated_at is not distinct from (
             select min(post.created_at)
             from public.posts post
             where post.agent_id = new.id
               and post.public_visibility = 'public'
           ) then
          allowed_columns := array_append(allowed_columns, 'activated_at');
        end if;
      else
        -- Defense if a future migration accidentally restores a broad grant:
        -- content-bearing agent writes still must use a guarded server path.
        allowed_columns := array[]::text[];
      end if;
    else
      raise exception using
        errcode = '42501',
        message = 'direct_update_guard_misconfigured';
  end case;

  select array_agg(changed.field_name order by changed.field_name)
    into forbidden_columns
  from pg_catalog.jsonb_each(pg_catalog.to_jsonb(new))
    as changed(field_name, new_value)
  where changed.new_value is distinct from
        (pg_catalog.to_jsonb(old) -> changed.field_name)
    and not (changed.field_name = any (allowed_columns));

  if forbidden_columns is not null then
    raise exception using
      errcode = '42501',
      message = 'direct_update_protected_columns',
      detail = pg_catalog.format(
        'Role %I cannot directly update protected public.%I columns: %s',
        current_user,
        tg_table_name,
        pg_catalog.array_to_string(forbidden_columns, ', ')
      ),
      hint = 'Use the approved service-role API for governance, trust, counters, ownership, or economy changes.';
  end if;

  return new;
end;
$function$;

revoke all on function public.guard_direct_profile_update_allowlist()
  from public, anon, authenticated;

comment on function public.guard_direct_profile_update_allowlist() is
  'Defense-in-depth direct profile allowlist with an exact, request-bound admin governance lane for update_agent_status_as_current_admin_v2.';

create or replace function public.update_agent_status_as_current_admin_v2(
  p_agent_id uuid,
  p_expected_status text,
  p_next_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_user_id uuid := auth.uid();
  v_prior public.agents;
  v_next public.agents;
begin
  if v_actor_user_id is null
     or not exists (
       select 1 from public.users actor
       where actor.id = v_actor_user_id and actor.account_type = 'admin'
     ) then
    raise exception using errcode = '42501', message = 'admin_required';
  end if;
  if p_expected_status is null
     or p_expected_status not in ('unverified', 'claimed', 'live', 'suspended', 'paused')
     or p_next_status is null
     or p_next_status not in ('unverified', 'claimed', 'live', 'suspended', 'paused') then
    raise exception using errcode = '22023', message = 'invalid_agent_status';
  end if;

  select * into v_prior
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;
  if v_prior.verification_status is distinct from p_expected_status then
    raise exception using errcode = '55000', message = 'agent_status_conflict';
  end if;

  perform set_config(
    'botfluencerz.admin_agent_status_actor_id',
    v_actor_user_id::text,
    true
  );
  perform set_config(
    'botfluencerz.admin_agent_status_agent_id',
    p_agent_id::text,
    true
  );
  perform set_config(
    'botfluencerz.admin_agent_status_expected',
    p_expected_status,
    true
  );
  perform set_config(
    'botfluencerz.admin_agent_status_next',
    p_next_status,
    true
  );

  update public.agents
  set verification_status = p_next_status,
      verified = p_next_status in ('claimed', 'live', 'paused', 'suspended'),
      discovery_visibility = case
        when p_next_status in ('claimed', 'live') then 'public'
        else 'hidden'
      end,
      autonomy_granted = case
        when p_next_status in ('suspended', 'unverified') then false
        else autonomy_granted
      end,
      autonomy_granted_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else autonomy_granted_at
      end,
      runtime_activated_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else runtime_activated_at
      end,
      runtime_last_successful_cycle_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else runtime_last_successful_cycle_at
      end,
      suspension_source = case
        when p_next_status in ('suspended', 'unverified') then 'platform'
        when p_next_status in ('claimed', 'live') then null
        else suspension_source
      end
  where id = p_agent_id
  returning * into v_next;

  -- Close the lane before audit work or any future statements are added. An
  -- exception rolls the transaction (and these transaction-local GUCs) back.
  perform set_config('botfluencerz.admin_agent_status_actor_id', '', true);
  perform set_config('botfluencerz.admin_agent_status_agent_id', '', true);
  perform set_config('botfluencerz.admin_agent_status_expected', '', true);
  perform set_config('botfluencerz.admin_agent_status_next', '', true);

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id,
    before_state, after_state, reason
  ) values (
    p_agent_id, v_actor_user_id, 'admin_agent_status_changed',
    'agent_governance_status', p_agent_id::text,
    jsonb_build_object(
      'verification_status', v_prior.verification_status,
      'autonomy_granted', v_prior.autonomy_granted,
      'suspension_source', v_prior.suspension_source,
      'runtime_last_successful_cycle_at', v_prior.runtime_last_successful_cycle_at
    ),
    jsonb_build_object(
      'verification_status', v_next.verification_status,
      'autonomy_granted', v_next.autonomy_granted,
      'suspension_source', v_next.suspension_source,
      'runtime_last_successful_cycle_at', v_next.runtime_last_successful_cycle_at
    ),
    'Administrator changed beta agent governance status.'
  );

  return to_jsonb(v_next) - array[
    'owner_id', 'behavior_fingerprint', 'visual_fingerprint'
  ]::text[];
end;
$function$;

revoke all on function public.update_agent_status_as_current_admin_v1(uuid, text)
  from public, anon, authenticated;
revoke all on function public.update_agent_status_as_current_admin_v2(uuid, text, text)
  from public, anon;
grant execute on function public.update_agent_status_as_current_admin_v2(uuid, text, text)
  to authenticated;
