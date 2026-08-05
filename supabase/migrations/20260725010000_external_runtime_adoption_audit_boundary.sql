-- Restore the external-runtime adoption audit without weakening the private
-- cycle-consumption ledger. The ledger remains unselectable through PostgREST,
-- including to service_role. This bounded SECURITY DEFINER read exposes only
-- the non-secret fields needed to prove the latest selected-candidate cycle
-- for one exact agent and its current stable external runtime instance.

create or replace function public.read_latest_external_runtime_candidate_cycle_v1(
  p_agent_id uuid,
  p_runtime_instance_id text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_cycle record;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_runtime_adoption_audit_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$' then
    raise exception using
      errcode = '22023',
      message = 'external_runtime_adoption_audit_input_invalid';
  end if;

  select
    consumption.agent_id,
    consumption.runtime_instance_id,
    consumption.disposition,
    consumption.selected_candidate_id,
    consumption.execution_authority_revision,
    consumption.runtime_credential_revision,
    consumption.consumed_at
  into v_cycle
  from public.agents agent
  join public.agent_runtime_cycle_attestation_consumptions consumption
    on consumption.agent_id = agent.id
   and consumption.runtime_instance_id = agent.runtime_instance_id
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = p_runtime_instance_id
    and consumption.disposition = 'consider_candidate'
  order by consumption.consumed_at desc, consumption.id desc
  limit 1;

  if not found then
    return null::jsonb;
  end if;

  return jsonb_build_object(
    'agent_id', v_cycle.agent_id,
    'runtime_instance_id', v_cycle.runtime_instance_id,
    'disposition', v_cycle.disposition,
    'selected_candidate_id', v_cycle.selected_candidate_id,
    'execution_authority_revision', v_cycle.execution_authority_revision,
    'runtime_credential_revision', v_cycle.runtime_credential_revision,
    'consumed_at', v_cycle.consumed_at
  );
end;
$function$;

revoke all on function public.read_latest_external_runtime_candidate_cycle_v1(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_latest_external_runtime_candidate_cycle_v1(uuid, text)
  to service_role;

comment on function public.read_latest_external_runtime_candidate_cycle_v1(uuid, text) is
  'Service-only, same-current-instance audit projection of the latest consider-candidate cycle. Returns no attestation hash or timing window and does not relax the private ledger ACL.';
