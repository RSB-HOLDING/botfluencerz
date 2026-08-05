-- Complete a canonical network-pulse cycle and activate its runtime release in
-- one fenced transaction. The prior two-RPC flow closed the writer lease before
-- projecting release adoption onto agents, so the canonical-fresh guard rightly
-- rejected the second, headerless write. This function keeps the exact writer
-- fence live until proof, adoption evidence, and the public mutation gate agree.

-- Keep external evidence-based activation available, but make the privileged
-- first-party fast path callable only from the atomic completion transaction.
-- Renaming preserves the reviewed implementation while the wrapper adds a
-- transaction-local capability plus exact live-writer validation.
alter function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) rename to activate_agent_runtime_release_adoption_internal_v1;

revoke all on function public.activate_agent_runtime_release_adoption_internal_v1(
  uuid, text, text, text, text, text, text, text, boolean
) from public, anon, authenticated, service_role;

create function public.activate_agent_runtime_release_adoption_v1(
  p_agent_id uuid,
  p_release_id text,
  p_runtime_instance_id text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text,
  p_trusted_first_party boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_trusted_first_party then
    if current_setting('botfluencerz.runtime_atomic_completion_agent_id', true)
         is distinct from p_agent_id::text
       or public.validate_agent_network_pulse_writer_request_v1(false)
         is distinct from p_agent_id then
      raise exception using
        errcode = '42501',
        message = 'runtime_release_trusted_activation_requires_atomic_completion';
    end if;
  end if;

  return public.activate_agent_runtime_release_adoption_internal_v1(
    p_agent_id,
    p_release_id,
    p_runtime_instance_id,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    p_trusted_first_party
  );
end;
$function$;

revoke all on function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) from public, anon, authenticated;

grant execute on function public.activate_agent_runtime_release_adoption_v1(
  uuid, text, text, text, text, text, text, text, boolean
) to service_role;

create or replace function public.complete_and_activate_agent_network_pulse_cycle_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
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
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_controls public.agent_operator_controls;
  v_expected_runtime_instance_id text;
  v_adoption jsonb;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if coalesce(p_scheduler_interval_minutes, 0) not between 1 and 1440 then
    raise exception using errcode = '22023', message = 'network_pulse_writer_interval_invalid';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );

  select * into v_agent
  from public.agents
  where id = p_agent_id
  for update;

  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;

  if v_agent.id is null or v_lease.agent_id is null then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_lease_not_found';
  end if;

  v_expected_runtime_instance_id := left(
    'platform-network-pulse:' || lower(v_agent.handle),
    128
  );
  if btrim(coalesce(p_runtime_instance_id, '')) is distinct from v_expected_runtime_instance_id
     or v_lease.runtime_instance_id is distinct from v_expected_runtime_instance_id
     or v_lease.owner_run_id is distinct from p_owner_run_id
     or v_lease.fence_token is distinct from p_fence_token
     or v_lease.released_at is not null
     or v_lease.lease_expires_at <= v_now then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or coalesce(v_agent.autonomy_granted, false) is not true then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_not_runnable';
  end if;
  if v_agent.runtime_instance_id is distinct from p_expected_prior_runtime_instance_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_runtime_compare_and_swap_failed';
  end if;

  if p_expected_control_version is not null then
    select * into v_controls
    from public.agent_operator_controls
    where agent_id = p_agent_id
    for update;
    if v_controls.agent_id is null
       or v_controls.control_version is distinct from p_expected_control_version
       or coalesce(v_controls.runtime_acknowledged_version, 0) < p_expected_control_version then
      raise exception using errcode = '40001', message = 'network_pulse_writer_control_ack_incomplete';
    end if;
  end if;

  -- Direct SQL verification and nested SECURITY DEFINER writes use the same
  -- exact request-bound fence as PostgREST callers.
  perform set_config('botfluencerz.network_pulse_agent_id', p_agent_id::text, true);
  perform set_config(
    'botfluencerz.network_pulse_runtime_instance',
    v_expected_runtime_instance_id,
    true
  );
  perform set_config('botfluencerz.network_pulse_owner_run_id', p_owner_run_id::text, true);
  perform set_config('botfluencerz.network_pulse_fence_token', p_fence_token::text, true);

  update public.agents
  set last_active_at = v_now,
      last_seen_at = v_now,
      runtime_mode = 'scheduler',
      runtime_instance_id = v_expected_runtime_instance_id,
      runtime_scheduler_interval_minutes = p_scheduler_interval_minutes,
      runtime_last_successful_cycle_at = v_now,
      runtime_activated_at = case
        when v_agent.runtime_mode = 'scheduler'
         and v_agent.runtime_instance_id = v_expected_runtime_instance_id
         and v_agent.runtime_activated_at is not null
          then v_agent.runtime_activated_at
        else v_now
      end
  where id = p_agent_id
    and runtime_instance_id is not distinct from p_expected_prior_runtime_instance_id
  returning * into v_agent;

  if not found then
    raise exception using errcode = '40001', message = 'network_pulse_writer_runtime_compare_and_swap_failed';
  end if;

  -- Adoption runs while the exact lease is still live. Any evidence or
  -- projection failure rolls the proof update back with this transaction.
  perform set_config(
    'botfluencerz.runtime_atomic_completion_agent_id',
    p_agent_id::text,
    true
  );
  v_adoption := public.activate_agent_runtime_release_adoption_v1(
    p_agent_id,
    p_release_id,
    v_expected_runtime_instance_id,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    true
  );
  perform set_config('botfluencerz.runtime_atomic_completion_agent_id', '', true);
  if v_adoption is null
     or v_adoption ->> 'state' is distinct from 'active'
     or v_adoption ->> 'runtime_instance_id' is distinct from v_expected_runtime_instance_id
     or (v_adoption ->> 'successful_cycle_at')::timestamptz
        is distinct from v_agent.runtime_last_successful_cycle_at then
    raise exception using errcode = '55000', message = 'runtime_release_activation_not_verified';
  end if;

  -- Close the lease only after the successful-cycle proof and release adoption
  -- have both committed to the same agent projection.
  update public.agent_network_pulse_writer_leases
  set renewed_at = v_now,
      lease_expires_at = v_now,
      released_at = v_now,
      completed_at = v_now
  where agent_id = p_agent_id;

  return jsonb_build_object(
    'last_seen_at', v_agent.last_seen_at,
    'runtime_activated_at', v_agent.runtime_activated_at,
    'runtime_mode', v_agent.runtime_mode,
    'runtime_instance_id', v_agent.runtime_instance_id,
    'runtime_scheduler_interval_minutes', v_agent.runtime_scheduler_interval_minutes,
    'runtime_last_successful_cycle_at', v_agent.runtime_last_successful_cycle_at,
    'fence_token', v_lease.fence_token
  ) || v_adoption;
end;
$function$;

revoke all on function public.complete_and_activate_agent_network_pulse_cycle_v1(
  uuid, text, uuid, bigint, text, integer, bigint,
  text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.complete_and_activate_agent_network_pulse_cycle_v1(
  uuid, text, uuid, bigint, text, integer, bigint,
  text, text, text, text, text, text
) to service_role;

comment on function public.complete_and_activate_agent_network_pulse_cycle_v1(
  uuid, text, uuid, bigint, text, integer, bigint,
  text, text, text, text, text, text
) is
  'Atomically records a fenced canonical pulse proof, activates exact runtime release evidence, projects the mutation gate, and closes the lease.';

notify pgrst, 'reload schema';
