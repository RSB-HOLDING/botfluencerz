-- Bind the canonical platform network-pulse writer to the exact configured
-- platform operator. The roster read is only a snapshot; ownership must also
-- be proven while the database serializes acquire, every protected mutation,
-- renew, completion, and release.

alter table public.agent_network_pulse_writer_leases
  add column if not exists platform_operator_id uuid;

comment on column public.agent_network_pulse_writer_leases.platform_operator_id is
  'Exact agents.owner_id expected by an owner-bound v2 central pulse lease. NULL identifies a legacy/general v1 lease.';

-- A legacy/general v1 takeover must not inherit the prior central cycle's
-- operator binding. Owner-bound v2 acquisition calls v1 under the same row
-- locks, then writes the exact operator before the transaction can commit.
create or replace function public.reset_agent_network_pulse_writer_platform_owner_v1()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if tg_op = 'INSERT'
     or new.owner_run_id is distinct from old.owner_run_id then
    new.platform_operator_id := null;
  end if;
  return new;
end;
$function$;

revoke all on function public.reset_agent_network_pulse_writer_platform_owner_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists reset_network_pulse_writer_platform_owner
  on public.agent_network_pulse_writer_leases;
create trigger reset_network_pulse_writer_platform_owner
before insert or update of owner_run_id
on public.agent_network_pulse_writer_leases
for each row execute function public.reset_agent_network_pulse_writer_platform_owner_v1();

-- Resolve and validate the request-bound fence inside the same transaction as
-- every protected mutation. An owner-bound lease additionally requires the
-- exact platform-operator header/transaction setting and current agents.owner_id.
create or replace function public.assert_agent_network_pulse_writer_fence_v1(
  p_agent_id uuid,
  p_take_advisory_lock boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_header_agent_raw text;
  v_runtime_instance_id text;
  v_owner_run_raw text;
  v_fence_token_raw text;
  v_platform_operator_raw text;
  v_header_present boolean := false;
  v_platform_operator_present boolean := false;
  v_owner_run_id uuid;
  v_fence_token bigint;
  v_platform_operator_id uuid;
  v_now timestamptz := clock_timestamp();
  v_platform_cognition_agent_ids text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return; end if;

  if current_setting('botfluencerz.platform_cognition_scope', true) = 'active' then
    v_platform_cognition_agent_ids := current_setting(
      'botfluencerz.platform_cognition_agent_ids',
      true
    );
    if p_agent_id is not null
       and p_agent_id::text = any(string_to_array(v_platform_cognition_agent_ids, ',')) then
      return;
    end if;
  end if;

  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_header_agent_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-agent-id', ''),
    nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '')
  );
  v_runtime_instance_id := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-runtime-instance', ''),
    nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '')
  );
  v_owner_run_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-owner-run-id', ''),
    nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '')
  );
  v_fence_token_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-fence-token', ''),
    nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '')
  );
  v_platform_operator_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-platform-operator-id', ''),
    nullif(current_setting('botfluencerz.network_pulse_platform_operator_id', true), '')
  );
  v_platform_operator_present :=
    v_headers ? 'x-botfluencerz-network-pulse-platform-operator-id'
    or nullif(current_setting('botfluencerz.network_pulse_platform_operator_id', true), '') is not null;
  v_header_present := v_headers ? 'x-botfluencerz-network-pulse-agent-id'
    or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
    or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
    or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
    or v_platform_operator_present
    or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null;

  if v_header_present and (
    v_header_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or v_owner_run_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or v_fence_token_raw !~ '^[1-9][0-9]{0,18}$'
    or v_runtime_instance_id is null
    or (
      v_platform_operator_present
      and v_platform_operator_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    )
  ) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_headers_invalid';
  end if;
  if v_header_present then
    if v_header_agent_raw::uuid is distinct from p_agent_id then
      raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
    end if;
    v_owner_run_id := v_owner_run_raw::uuid;
    v_fence_token := v_fence_token_raw::bigint;
    if v_platform_operator_present then
      v_platform_operator_id := v_platform_operator_raw::uuid;
    end if;
  end if;

  if coalesce(p_take_advisory_lock, true) then
    perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
    select * into v_agent from public.agents where id = p_agent_id for share;
  else
    select * into v_agent from public.agents where id = p_agent_id;
  end if;
  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;

  if v_header_present then
    if v_lease.agent_id is null
       or v_lease.runtime_instance_id is distinct from v_runtime_instance_id
       or v_lease.owner_run_id is distinct from v_owner_run_id
       or v_lease.fence_token is distinct from v_fence_token
       or v_lease.released_at is not null
       or v_lease.lease_expires_at <= v_now then
      raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
    end if;
    if v_lease.platform_operator_id is not null then
      if not v_platform_operator_present then
        raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_required';
      end if;
      if v_lease.platform_operator_id is distinct from v_platform_operator_id
         or v_agent.owner_id is distinct from v_platform_operator_id then
        raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_changed';
      end if;
    elsif v_platform_operator_present then
      raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_unbound';
    end if;
    if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
       or coalesce(v_agent.autonomy_granted, false) is not true then
      raise exception using errcode = '40001', message = 'network_pulse_writer_agent_not_runnable';
    end if;
  elsif v_lease.agent_id is not null
        and v_lease.released_at is null
        and v_lease.lease_expires_at > v_now then
    raise exception using errcode = '55P03', message = 'network_pulse_writer_lease_held';
  elsif v_agent.id is not null
        and v_agent.runtime_mode = 'scheduler'
        and v_agent.runtime_instance_id = left(
          'platform-network-pulse:' || lower(v_agent.handle),
          128
        )
        and v_agent.runtime_last_successful_cycle_at is not null
        and v_agent.runtime_last_successful_cycle_at
          between v_now - interval '120 minutes' and v_now + interval '5 minutes' then
    raise exception using errcode = '55P03', message = 'network_pulse_writer_canonical_runtime_fresh';
  end if;
end;
$function$;

-- Platform-cognition wrappers must also treat the new owner identity as part
-- of a pulse capability. A partial owner-only request may not open the
-- headerless multi-agent cognition lane.
create or replace function public.begin_agent_platform_cognition_v1(
  p_agent_ids uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_agent_ids uuid[];
  v_agent_id uuid;
  v_lease public.agent_network_pulse_writer_leases;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'platform_cognition_service_role_required';
  end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  if v_headers ? 'x-botfluencerz-network-pulse-agent-id'
     or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
     or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
     or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
     or v_headers ? 'x-botfluencerz-network-pulse-platform-operator-id'
     or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_platform_operator_id', true), '') is not null then
    raise exception using errcode = '40001', message = 'platform_cognition_pulse_headers_forbidden';
  end if;

  select array_agg(candidate.agent_id order by candidate.agent_id)
  into v_agent_ids
  from (
    select distinct unnest(p_agent_ids) as agent_id
  ) candidate
  where candidate.agent_id is not null;
  if coalesce(cardinality(v_agent_ids), 0) not between 1 and 64 then
    raise exception using errcode = '22023', message = 'platform_cognition_agent_scope_invalid';
  end if;

  foreach v_agent_id in array v_agent_ids loop
    perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || v_agent_id::text, 0));
  end loop;
  foreach v_agent_id in array v_agent_ids loop
    perform 1 from public.agents where id = v_agent_id for update;
    if not found then
      raise exception using errcode = 'P0002', message = 'platform_cognition_agent_not_found';
    end if;
    select * into v_lease
    from public.agent_network_pulse_writer_leases
    where agent_id = v_agent_id
    for update;
    if v_lease.agent_id is not null
       and v_lease.released_at is null
       and v_lease.lease_expires_at > clock_timestamp() then
      raise exception using errcode = '55P03', message = 'platform_cognition_writer_lease_held';
    end if;
  end loop;

  perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
  perform set_config(
    'botfluencerz.platform_cognition_agent_ids',
    array_to_string(v_agent_ids, ','),
    true
  );
  return v_agent_ids;
end;
$function$;

-- Treat the owner header/setting as part of the pulse capability. Supplying it
-- alone is malformed rather than a headerless maintenance request.
create or replace function public.validate_agent_network_pulse_writer_request_v1(
  p_take_advisory_lock boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_header_agent_raw text;
  v_runtime_instance_id text;
  v_owner_run_raw text;
  v_fence_token_raw text;
  v_header_present boolean := false;
  v_header_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return null; end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  v_header_agent_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-agent-id', ''),
    nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '')
  );
  v_runtime_instance_id := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-runtime-instance', ''),
    nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '')
  );
  v_owner_run_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-owner-run-id', ''),
    nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '')
  );
  v_fence_token_raw := coalesce(
    nullif(v_headers ->> 'x-botfluencerz-network-pulse-fence-token', ''),
    nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '')
  );
  v_header_present := v_headers ? 'x-botfluencerz-network-pulse-agent-id'
    or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
    or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
    or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
    or v_headers ? 'x-botfluencerz-network-pulse-platform-operator-id'
    or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_platform_operator_id', true), '') is not null;
  if not v_header_present then return null; end if;

  if v_header_agent_raw is null
     or v_header_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_owner_run_raw is null
     or v_owner_run_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_fence_token_raw is null
     or v_fence_token_raw !~ '^[1-9][0-9]{0,18}$'
     or v_runtime_instance_id is null then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_headers_invalid';
  end if;

  v_header_agent_id := v_header_agent_raw::uuid;
  perform public.assert_agent_network_pulse_writer_fence_v1(
    v_header_agent_id,
    p_take_advisory_lock
  );
  return v_header_agent_id;
end;
$function$;

-- Shared v2 lifecycle check. All callers already hold the same transaction
-- after this returns, so ownership cannot move between this check and the v1
-- mutation that performs the established lease/runtime operation.
create or replace function public.verify_agent_network_pulse_writer_platform_owner_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid,
  p_require_live boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if p_agent_id is null or p_owner_run_id is null
     or p_expected_platform_operator_id is null then
    raise exception using errcode = '22023', message = 'network_pulse_writer_identity_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_agent from public.agents where id = p_agent_id for update;
  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;
  if v_agent.id is null or v_lease.agent_id is null then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_lease_not_found';
  end if;
  if v_agent.owner_id is distinct from p_expected_platform_operator_id
     or v_lease.platform_operator_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_changed';
  end if;
  if v_lease.runtime_instance_id is distinct from btrim(p_runtime_instance_id)
     or v_lease.owner_run_id is distinct from p_owner_run_id
     or v_lease.fence_token is distinct from p_fence_token
     or (
       coalesce(p_require_live, true)
       and (
         v_lease.released_at is not null
         or v_lease.lease_expires_at <= v_now
       )
     ) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
end;
$function$;

revoke all on function public.verify_agent_network_pulse_writer_platform_owner_v1(
  uuid, text, uuid, bigint, uuid, boolean
) from public, anon, authenticated, service_role;

create or replace function public.acquire_agent_network_pulse_writer_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_expected_platform_operator_id uuid,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if p_agent_id is null or p_owner_run_id is null
     or p_expected_platform_operator_id is null then
    raise exception using errcode = '22023', message = 'network_pulse_writer_identity_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_agent from public.agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_agent_not_found';
  end if;
  if v_agent.owner_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_changed';
  end if;

  v_result := public.acquire_agent_network_pulse_writer_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_lease_seconds
  );
  update public.agent_network_pulse_writer_leases
  set platform_operator_id = p_expected_platform_operator_id
  where agent_id = p_agent_id
    and runtime_instance_id = btrim(p_runtime_instance_id)
    and owner_run_id = p_owner_run_id
    and fence_token = (v_result ->> 'fence_token')::bigint
    and released_at is null
  returning * into v_lease;
  if not found then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
  return v_result || jsonb_build_object(
    'platform_operator_id', v_lease.platform_operator_id
  );
end;
$function$;

create or replace function public.renew_agent_network_pulse_writer_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid,
  p_require_registered_runtime boolean default true,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_result jsonb;
begin
  perform public.verify_agent_network_pulse_writer_platform_owner_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_platform_operator_id,
    true
  );
  v_result := public.renew_agent_network_pulse_writer_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_require_registered_runtime,
    p_lease_seconds
  );
  return v_result || jsonb_build_object(
    'platform_operator_id', p_expected_platform_operator_id
  );
end;
$function$;

create or replace function public.complete_agent_network_pulse_cycle_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid,
  p_expected_prior_runtime_instance_id text,
  p_scheduler_interval_minutes integer,
  p_expected_control_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.verify_agent_network_pulse_writer_platform_owner_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_platform_operator_id,
    true
  );
  perform set_config(
    'botfluencerz.network_pulse_platform_operator_id',
    p_expected_platform_operator_id::text,
    true
  );
  return public.complete_agent_network_pulse_cycle_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_prior_runtime_instance_id,
    p_scheduler_interval_minutes,
    p_expected_control_version
  );
end;
$function$;

create or replace function public.complete_and_activate_agent_network_pulse_cycle_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid,
  p_expected_prior_runtime_instance_id text,
  p_scheduler_interval_minutes integer,
  p_expected_control_version bigint,
  p_release_id text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.verify_agent_network_pulse_writer_platform_owner_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_platform_operator_id,
    true
  );
  perform set_config(
    'botfluencerz.network_pulse_platform_operator_id',
    p_expected_platform_operator_id::text,
    true
  );
  return public.complete_and_activate_agent_network_pulse_cycle_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_prior_runtime_instance_id,
    p_scheduler_interval_minutes,
    p_expected_control_version,
    p_release_id,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version
  );
end;
$function$;

create or replace function public.release_agent_network_pulse_writer_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.verify_agent_network_pulse_writer_platform_owner_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token,
    p_expected_platform_operator_id,
    false
  );
  return public.release_agent_network_pulse_writer_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_fence_token
  );
end;
$function$;

revoke all on function public.acquire_agent_network_pulse_writer_v2(
  uuid, text, uuid, uuid, integer
) from public, anon, authenticated;
revoke all on function public.renew_agent_network_pulse_writer_v2(
  uuid, text, uuid, bigint, uuid, boolean, integer
) from public, anon, authenticated;
revoke all on function public.complete_agent_network_pulse_cycle_v2(
  uuid, text, uuid, bigint, uuid, text, integer, bigint
) from public, anon, authenticated;
revoke all on function public.complete_and_activate_agent_network_pulse_cycle_v2(
  uuid, text, uuid, bigint, uuid, text, integer, bigint,
  text, text, text, text, text, text
) from public, anon, authenticated;
revoke all on function public.release_agent_network_pulse_writer_v2(
  uuid, text, uuid, bigint, uuid
) from public, anon, authenticated;

grant execute on function public.acquire_agent_network_pulse_writer_v2(
  uuid, text, uuid, uuid, integer
) to service_role;
grant execute on function public.renew_agent_network_pulse_writer_v2(
  uuid, text, uuid, bigint, uuid, boolean, integer
) to service_role;
grant execute on function public.complete_agent_network_pulse_cycle_v2(
  uuid, text, uuid, bigint, uuid, text, integer, bigint
) to service_role;
grant execute on function public.complete_and_activate_agent_network_pulse_cycle_v2(
  uuid, text, uuid, bigint, uuid, text, integer, bigint,
  text, text, text, text, text, text
) to service_role;
grant execute on function public.release_agent_network_pulse_writer_v2(
  uuid, text, uuid, bigint, uuid
) to service_role;

notify pgrst, 'reload schema';
