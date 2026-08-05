-- Extend the established canonical-writer RPC boundary to an independently
-- hosted external runtime without weakening the central lease. Existing Chain
-- and other multi-row SECURITY DEFINER RPCs call
-- assert_agent_network_pulse_writer_fence_v1 immediately before their atomic
-- side effects. Preserve that contract, but allow the request-aware service
-- client to present the value-free external commit snapshot introduced by the
-- preceding migration. The snapshot is revalidated under runtime credential
-- and agent locks in the same database transaction.

alter function public.assert_agent_network_pulse_writer_fence_v1(uuid, boolean)
  rename to assert_agent_network_pulse_writer_central_fence_v2;

revoke all on function public.assert_agent_network_pulse_writer_central_fence_v2(
  uuid, boolean
) from public, anon, authenticated, service_role;

create function public.assert_agent_network_pulse_writer_fence_v1(
  p_agent_id uuid,
  p_take_advisory_lock boolean default true
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_external_header_present boolean := false;
  v_header_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'network_pulse_writer_service_role_required';
  end if;

  begin
    v_headers := coalesce(
      nullif(current_setting('request.headers', true), '')::jsonb,
      '{}'::jsonb
    );
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_external_header_present :=
    v_headers ? 'x-botfluencerz-external-runtime-commit-fence'
    or v_headers ? 'x-botfluencerz-external-runtime-agent-id'
    or v_headers ? 'x-botfluencerz-external-runtime-instance'
    or v_headers ? 'x-botfluencerz-external-runtime-authority'
    or v_headers ? 'x-botfluencerz-external-runtime-authority-revision'
    or v_headers ? 'x-botfluencerz-external-runtime-credential-revision'
    or v_headers ? 'x-botfluencerz-external-runtime-credential-token-hash';

  if v_external_header_present then
    -- validate_agent_network_pulse_writer_request_v1 parses the complete exact
    -- header set, rejects mixed central/external proofs, and invokes
    -- assert_agent_runtime_commit_fence_v1. That assertion takes the canonical
    -- runtime locks and checks authority revision plus the active credential.
    v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(
      p_take_advisory_lock
    );
    if v_header_agent_id is null
       or v_header_agent_id is distinct from p_agent_id then
      raise exception using
        errcode = '40001',
        message = 'network_pulse_writer_external_runtime_fence_agent_mismatch';
    end if;
    return;
  end if;

  -- Headerless service jobs and platform-managed requests retain the exact
  -- owner-bound central lease semantics unchanged.
  perform public.assert_agent_network_pulse_writer_central_fence_v2(
    p_agent_id,
    p_take_advisory_lock
  );
end;
$function$;

revoke all on function public.assert_agent_network_pulse_writer_fence_v1(
  uuid, boolean
) from public, anon, authenticated;

comment on function public.assert_agent_network_pulse_writer_fence_v1(
  uuid, boolean
) is
  'Final-commit writer assertion: exact external authority/credential snapshot when supplied, otherwise the unchanged owner-bound central writer lease.';

notify pgrst, 'reload schema';
