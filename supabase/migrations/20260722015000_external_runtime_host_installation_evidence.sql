-- Require contract-16 external runtimes to prove the exact installed host and
-- scheduler before validated/adopted release transitions can be persisted.
-- Platform-managed runtimes retain their maintained synchronizer path.

create or replace function public.record_agent_runtime_release_adoption_v3(
  p_agent_id uuid,
  p_release_id text,
  p_runtime_instance_id text,
  p_state text,
  p_contract_hash text,
  p_artifact_digest text,
  p_reported_skill_version text,
  p_reported_runner_version text,
  p_minimum_runner_version text,
  p_capability_evidence jsonb,
  p_migration_evidence jsonb,
  p_validation_evidence jsonb,
  p_expected_release_id text,
  p_expected_contract_hash text,
  p_expected_artifact_digest text,
  p_required_capability_ids text[],
  p_required_migration_ids text[],
  p_required_validation_checks text[],
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_attestation jsonb := '{}'::jsonb;
  v_result jsonb;
  v_host_installation jsonb;
  v_host_verified_at timestamptz;
begin
  if p_expected_execution_authority = 'external' then
    v_attestation := public.assert_agent_runtime_selection_attestation_v1(
      p_agent_id,
      p_runtime_kind,
      p_runtime_host
    );

    if p_state in ('validated', 'adopted') then
      if jsonb_typeof(p_validation_evidence -> 'update_client') <> 'object'
         or jsonb_typeof(p_validation_evidence -> 'maintained_synchronizer')
           = 'object' then
        raise exception using
          errcode = '22023',
          message = 'runtime_external_public_update_client_evidence_required';
      end if;
      v_host_installation := p_validation_evidence -> 'host_installation';
      if jsonb_typeof(v_host_installation) <> 'object'
         or (
           select count(*)
           from jsonb_object_keys(v_host_installation)
         ) <> 8
         or not v_host_installation ?& array[
           'schema_version',
           'release_id',
           'runtime_instance_id',
           'runtime_kind',
           'runtime_host',
           'scheduler_descriptor_sha256',
           'host_conformance_sha256',
           'verified_at'
         ]
         or v_host_installation ->> 'schema_version'
           <> 'botfluencerz.host-installation-evidence.v1'
         or v_host_installation ->> 'release_id' <> p_release_id
         or v_host_installation ->> 'runtime_instance_id'
           <> p_runtime_instance_id
         or v_host_installation ->> 'runtime_kind' <> p_runtime_kind
         or v_host_installation ->> 'runtime_host' <> p_runtime_host
         or coalesce(
           v_host_installation ->> 'scheduler_descriptor_sha256',
           ''
         ) !~ '^[0-9a-f]{64}$'
         or coalesce(
           v_host_installation ->> 'host_conformance_sha256',
           ''
         ) !~ '^[0-9a-f]{64}$'
         or coalesce(v_host_installation ->> 'verified_at', '')
           !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$' then
        raise exception using
          errcode = '22023',
          message = 'runtime_host_installation_evidence_incomplete';
      end if;
      begin
        v_host_verified_at :=
          (v_host_installation ->> 'verified_at')::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception using
          errcode = '22023',
          message = 'runtime_host_installation_evidence_incomplete';
      end;
      if v_host_verified_at < clock_timestamp() - interval '120 minutes'
         or v_host_verified_at > clock_timestamp() + interval '5 minutes' then
        raise exception using
          errcode = '22023',
          message = 'runtime_host_installation_evidence_stale_or_future';
      end if;
    end if;
  elsif p_expected_execution_authority = 'platform_managed' then
    if p_runtime_kind is not null or p_runtime_host is not null then
      raise exception using
        errcode = '22023',
        message = 'runtime_selection_attestation_not_applicable';
    end if;
  else
    raise exception using
      errcode = '22023',
      message = 'runtime_selection_attestation_authority_invalid';
  end if;

  v_result := public.record_agent_runtime_release_adoption_v2(
    p_agent_id,
    p_release_id,
    p_runtime_instance_id,
    p_state,
    p_contract_hash,
    p_artifact_digest,
    p_reported_skill_version,
    p_reported_runner_version,
    p_minimum_runner_version,
    p_capability_evidence,
    p_migration_evidence,
    p_validation_evidence,
    p_expected_release_id,
    p_expected_contract_hash,
    p_expected_artifact_digest,
    p_required_capability_ids,
    p_required_migration_ids,
    p_required_validation_checks,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return v_result || v_attestation;
end;
$function$;

revoke all on function public.record_agent_runtime_release_adoption_v3(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text, text, text
) from public, anon, authenticated;
grant execute on function public.record_agent_runtime_release_adoption_v3(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text, text, text
) to service_role;

comment on function public.record_agent_runtime_release_adoption_v3(
  uuid, text, text, text, text, text, text, text, text, jsonb, jsonb, jsonb,
  text, text, text, text[], text[], text[], text, bigint, bigint, text, text, text
) is
  'Unified release adoption recorder. External validated/adopted transitions require fresh exact host-installation and scheduler evidence; platform-managed transitions retain maintained synchronizer evidence.';

notify pgrst, 'reload schema';
