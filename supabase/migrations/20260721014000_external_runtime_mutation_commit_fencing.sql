-- Final-commit fencing for external-runtime writes that already flow through
-- the canonical agent mutation triggers. The application forwards only the
-- verified credential digest/revision snapshot, never the bearer. This helper
-- rechecks that snapshot under the same advisory/credential/agent lock order
-- as credential rotation before the table mutation can commit.

create or replace function public.validate_agent_network_pulse_writer_request_v1(
  p_take_advisory_lock boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_header_agent_raw text;
  v_runtime_instance_id text;
  v_owner_run_raw text;
  v_fence_token_raw text;
  v_network_header_present boolean := false;
  v_header_agent_id uuid;
  v_external_marker text;
  v_external_agent_raw text;
  v_external_runtime_instance_id text;
  v_external_authority text;
  v_external_authority_revision_raw text;
  v_external_credential_revision_raw text;
  v_external_token_hash text;
  v_external_header_present boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return null; end if;
  begin
    v_headers := coalesce(
      nullif(current_setting('request.headers', true), '')::jsonb,
      '{}'::jsonb
    );
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_external_marker := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-commit-fence',
    ''
  );
  v_external_agent_raw := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-agent-id',
    ''
  );
  v_external_runtime_instance_id := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-instance',
    ''
  );
  v_external_authority := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-authority',
    ''
  );
  v_external_authority_revision_raw := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-authority-revision',
    ''
  );
  v_external_credential_revision_raw := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-credential-revision',
    ''
  );
  v_external_token_hash := nullif(
    v_headers ->> 'x-botfluencerz-external-runtime-credential-token-hash',
    ''
  );
  v_external_header_present :=
    v_headers ? 'x-botfluencerz-external-runtime-commit-fence'
    or v_headers ? 'x-botfluencerz-external-runtime-agent-id'
    or v_headers ? 'x-botfluencerz-external-runtime-instance'
    or v_headers ? 'x-botfluencerz-external-runtime-authority'
    or v_headers ? 'x-botfluencerz-external-runtime-authority-revision'
    or v_headers ? 'x-botfluencerz-external-runtime-credential-revision'
    or v_headers ? 'x-botfluencerz-external-runtime-credential-token-hash';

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
  v_network_header_present :=
    v_headers ? 'x-botfluencerz-network-pulse-agent-id'
    or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
    or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
    or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
    or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null;

  if v_external_header_present and v_network_header_present then
    raise exception using
      errcode = '40001',
      message = 'network_pulse_writer_external_runtime_fence_conflict';
  end if;

  if v_external_header_present then
    if v_external_marker is distinct from 'v1'
       or v_external_agent_raw is null
       or v_external_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or v_external_runtime_instance_id is null
       or v_external_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
       or v_external_authority is distinct from 'external'
       or v_external_authority_revision_raw is null
       or v_external_authority_revision_raw !~ '^[1-9][0-9]{0,18}$'
       or v_external_credential_revision_raw is null
       or v_external_credential_revision_raw !~ '^[1-9][0-9]{0,18}$'
       or v_external_token_hash is null
       or v_external_token_hash !~ '^[0-9a-f]{64}$' then
      raise exception using
        errcode = '40001',
        message = 'network_pulse_writer_external_runtime_fence_headers_invalid';
    end if;

    v_header_agent_id := v_external_agent_raw::uuid;
    begin
      perform public.assert_agent_runtime_commit_fence_v1(
        v_header_agent_id,
        v_external_runtime_instance_id,
        'external',
        v_external_authority_revision_raw::bigint,
        v_external_credential_revision_raw::bigint,
        v_external_token_hash
      );
    exception
      when sqlstate '42501' or sqlstate 'P0002' or sqlstate '22023' then
        raise exception using
          errcode = '40001',
          message = 'network_pulse_writer_external_runtime_fence_lost';
    end;
    return v_header_agent_id;
  end if;

  if not v_network_header_present then return null; end if;
  if v_header_agent_raw is null
     or v_header_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_owner_run_raw is null
     or v_owner_run_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_fence_token_raw is null
     or v_fence_token_raw !~ '^[1-9][0-9]{0,18}$'
     or v_runtime_instance_id is null then
    raise exception using
      errcode = '40001',
      message = 'network_pulse_writer_fence_headers_invalid';
  end if;

  v_header_agent_id := v_header_agent_raw::uuid;
  perform public.assert_agent_network_pulse_writer_fence_v1(
    v_header_agent_id,
    p_take_advisory_lock
  );
  return v_header_agent_id;
end;
$function$;

revoke all on function public.validate_agent_network_pulse_writer_request_v1(boolean)
  from public, anon, authenticated;

comment on function public.validate_agent_network_pulse_writer_request_v1(boolean) is
  'Validates either the canonical platform writer lease or a value-free external runtime credential snapshot under database locks before a triggered agent mutation commits.';
