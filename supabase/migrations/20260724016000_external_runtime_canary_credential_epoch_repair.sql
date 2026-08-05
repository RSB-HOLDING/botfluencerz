-- Repair the Release 17 canary credential epoch source without rewriting any
-- applied migration. Runtime credential revisions are ledger state; they have
-- never been part of the agents projection in the deployed schema.

create or replace function
  public.stamp_external_runtime_cycle_consumption_epoch_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  select
    agent.runtime_execution_authority_revision,
    credential.credential_revision
  into
    new.execution_authority_revision,
    new.runtime_credential_revision
  from public.agents agent
  join public.agent_runtime_instance_credentials credential
    on credential.agent_id = agent.id
   and credential.runtime_instance_id = new.runtime_instance_id
   and credential.credential_state = 'active'
  where agent.id = new.agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = new.runtime_instance_id
    and agent.runtime_execution_authority_revision >= 1
    and credential.credential_revision >= 1;
  if not found then
    raise exception using
      errcode = '42501',
      message = 'runtime_cycle_consumption_epoch_not_authoritative';
  end if;
  return new;
end;
$function$;

revoke all on function
  public.stamp_external_runtime_cycle_consumption_epoch_v1()
  from public, anon, authenticated, service_role;

-- Preserve the reviewed recorder and reader bodies byte-for-byte except for
-- the invalid projection reference. The correlated scalar is exact because
-- the credential ledger permits at most one active row per agent, and it also
-- requires that row to bind the stable instance already checked by each
-- canary function.
do $migration$
declare
  v_function regprocedure;
  v_definition text;
  v_repaired_definition text;
  v_invalid_reference_count integer;
  v_credential_expression text := $replacement$(
          select active_credential.credential_revision
          from public.agent_runtime_instance_credentials active_credential
          where active_credential.agent_id = agent.id
            and active_credential.runtime_instance_id =
              agent.runtime_instance_id
            and active_credential.credential_state = 'active'
        )$replacement$;
begin
  foreach v_function in array array[
    'public.record_external_runtime_pair_behavior_soak_canary_v1(uuid,text,text,integer,text,text,text)'::regprocedure,
    'public.record_external_runtime_pair_behavior_soak_canary_v2(uuid,text,text,integer,text,text,text)'::regprocedure,
    'public.read_current_external_runtime_pair_canary_v1(text,text,text,text,integer,text,text,text)'::regprocedure
  ] loop
    select pg_get_functiondef(v_function) into v_definition;
    v_invalid_reference_count := (
      length(v_definition)
      - length(replace(v_definition, 'agent.runtime_credential_revision', ''))
    ) / length('agent.runtime_credential_revision');
    if v_definition is null
       or v_invalid_reference_count <> 1 then
      raise exception using
        errcode = '55000',
        message = format(
          'external_runtime_canary_credential_epoch_source_mismatch:%s',
          v_function::text
        );
    end if;
    v_repaired_definition := replace(
      v_definition,
      'agent.runtime_credential_revision',
      v_credential_expression
    );
    if strpos(v_repaired_definition, 'agent.runtime_credential_revision') > 0 then
      raise exception using
        errcode = '55000',
        message = format(
          'external_runtime_canary_credential_epoch_repair_incomplete:%s',
          v_function::text
        );
    end if;
    execute v_repaired_definition;
  end loop;
end;
$migration$;

comment on function
  public.stamp_external_runtime_cycle_consumption_epoch_v1()
  is 'Stamps the external authority revision and exact active same-instance runtime credential ledger revision on every new cycle consumption.';

notify pgrst, 'reload schema';
