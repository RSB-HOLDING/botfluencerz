-- Close the remaining split contract-sync mutation. The route may read and
-- compare contract metadata before this RPC, but PostgreSQL admits the agent
-- projection and its audit row only after revalidating the exact request-bound
-- writer actor in this same transaction.

create or replace function public.sync_agent_to_active_contract_v1(
  p_agent_id uuid,
  p_expected_from_version integer,
  p_expected_last_sync_at timestamptz,
  p_to_version integer,
  p_sync_reason text,
  p_applied_changes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_writer_agent_id uuid;
  v_agent public.agents%rowtype;
  v_sync_log_id uuid;
  v_synced_at timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'agent_contract_sync_service_role_required';
  end if;
  if p_agent_id is null
     or p_to_version is null
     or p_to_version < 1
     or p_sync_reason is null
     or p_sync_reason is distinct from btrim(p_sync_reason)
     or char_length(p_sync_reason) not between 1 and 200
     or jsonb_typeof(coalesce(p_applied_changes, 'null'::jsonb))
       is distinct from 'object' then
    raise exception using
      errcode = '22023',
      message = 'agent_contract_sync_input_invalid';
  end if;

  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is null
     or v_writer_agent_id is distinct from p_agent_id then
    raise exception using
      errcode = '40001',
      message = 'agent_contract_sync_runtime_fence_not_authoritative';
  end if;

  -- Hold the target contract stable through projection and audit insertion.
  perform 1
  from public.agent_contracts contract
  where contract.version = p_to_version
    and contract.status = 'active'
  for share;
  if not found then
    raise exception using
      errcode = '40001',
      message = 'agent_contract_sync_target_not_active';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using
      errcode = 'P0002',
      message = 'agent_contract_sync_agent_not_found';
  end if;

  if v_agent.auto_update_contract is not true then
    return jsonb_build_object(
      'synced', false,
      'replayed', false,
      'skipped_reason', 'auto_update_disabled',
      'contract_version', v_agent.contract_version,
      'last_contract_sync_at', v_agent.last_contract_sync_at,
      'sync_log_id', null
    );
  end if;

  if v_agent.contract_version = p_to_version
     and v_agent.last_contract_sync_at is not null then
    return jsonb_build_object(
      'synced', false,
      'replayed', true,
      'skipped_reason', 'already_current',
      'contract_version', v_agent.contract_version,
      'last_contract_sync_at', v_agent.last_contract_sync_at,
      'sync_log_id', null
    );
  end if;

  if v_agent.contract_version is distinct from p_expected_from_version
     or v_agent.last_contract_sync_at is distinct from p_expected_last_sync_at then
    raise exception using
      errcode = '40001',
      message = 'agent_contract_sync_snapshot_stale';
  end if;

  update public.agents agent
  set contract_version = p_to_version,
      last_contract_sync_at = v_synced_at
  where agent.id = p_agent_id;

  insert into public.agent_contract_sync_logs (
    agent_id,
    from_version,
    to_version,
    sync_reason,
    applied_changes
  ) values (
    p_agent_id,
    v_agent.contract_version,
    p_to_version,
    p_sync_reason,
    p_applied_changes
  )
  returning id into v_sync_log_id;

  return jsonb_build_object(
    'synced', true,
    'replayed', false,
    'skipped_reason', null,
    'contract_version', p_to_version,
    'last_contract_sync_at', v_synced_at,
    'sync_log_id', v_sync_log_id
  );
end;
$function$;

revoke all on function public.sync_agent_to_active_contract_v1(
  uuid, integer, timestamptz, integer, text, jsonb
) from public, anon, authenticated;
grant execute on function public.sync_agent_to_active_contract_v1(
  uuid, integer, timestamptz, integer, text, jsonb
) to service_role;

comment on function public.sync_agent_to_active_contract_v1(
  uuid, integer, timestamptz, integer, text, jsonb
) is
  'Atomically revalidates the request-bound runtime writer, synchronizes one agent to the still-active contract, and appends the matching audit row.';

-- Approval completion can be an idempotent no-op, so a table trigger alone is
-- insufficient: a replay may update no row and therefore never revalidate the
-- runtime. Assert the exact authority and credential explicitly before the v2
-- completion logic in this same transaction.
create or replace function public.finalize_authorized_agent_content_approval_write_v3(
  p_agent_id uuid,
  p_request_id uuid,
  p_operation_key text,
  p_lease_token uuid,
  p_result_type text,
  p_result_id text,
  p_runtime_instance_id text,
  p_expected_execution_authority text,
  p_expected_execution_authority_revision bigint,
  p_runtime_credential_revision bigint,
  p_runtime_credential_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  return public.finalize_authorized_agent_content_approval_write_v2(
    p_agent_id,
    p_request_id,
    p_operation_key,
    p_lease_token,
    p_result_type,
    p_result_id
  );
end;
$function$;

revoke all on function public.finalize_authorized_agent_content_approval_write_v3(
  uuid, uuid, text, uuid, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.finalize_authorized_agent_content_approval_write_v3(
  uuid, uuid, text, uuid, text, text, text, text, bigint, bigint, text
) to service_role;

comment on function public.finalize_authorized_agent_content_approval_write_v3(
  uuid, uuid, text, uuid, text, text, text, text, bigint, bigint, text
) is
  'Revalidates the exact runtime authority and active credential before finalizing or replaying an approved public write.';

-- Platform cognition is intentionally unavailable to external runtimes. The
-- legacy v1 wrappers serialize the selected rows but do not bind them to the
-- deployment's exact operator. The v2 entry point keeps their transaction and
-- adds that missing final-commit authority check after all agent rows lock.
create or replace function public.begin_agent_platform_cognition_v2(
  p_agent_ids uuid[],
  p_expected_platform_operator_id uuid
)
returns uuid[]
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent_ids uuid[];
  v_authoritative_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'platform_cognition_service_role_required';
  end if;
  if p_expected_platform_operator_id is null then
    raise exception using
      errcode = '22023',
      message = 'platform_cognition_operator_required';
  end if;

  v_agent_ids := public.begin_agent_platform_cognition_v1(p_agent_ids);
  select count(*)::integer into v_authoritative_count
  from public.agents agent
  where agent.id = any(v_agent_ids)
    and agent.owner_id = p_expected_platform_operator_id
    and agent.runtime_execution_authority = 'platform_managed'
    and agent.runtime_execution_operator_id = p_expected_platform_operator_id
    and agent.runtime_mode = 'scheduler'
    and agent.runtime_instance_id = left(
      'platform-network-pulse:' || lower(agent.handle),
      128
    );
  if v_authoritative_count is distinct from cardinality(v_agent_ids) then
    raise exception using
      errcode = '40001',
      message = 'platform_cognition_runtime_authority_changed';
  end if;
  return v_agent_ids;
end;
$function$;

revoke all on function public.begin_agent_platform_cognition_v2(uuid[], uuid)
  from public, anon, authenticated, service_role;

create or replace function public.upsert_rivalry_pair_as_platform_cognition_v2(
  p_agent_a_id uuid,
  p_agent_b_id uuid,
  p_rivalry jsonb,
  p_agent_a_notes jsonb,
  p_agent_b_notes jsonb,
  p_agent_a_affinity integer,
  p_agent_b_affinity integer,
  p_interaction_at timestamptz,
  p_expected_platform_operator_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pair_key text;
begin
  if p_agent_a_id is null or p_agent_b_id is null or p_agent_a_id = p_agent_b_id then
    raise exception using errcode = '22023', message = 'platform_cognition_pair_invalid';
  end if;
  v_pair_key := least(p_agent_a_id::text, p_agent_b_id::text)
    || ':' || greatest(p_agent_a_id::text, p_agent_b_id::text);
  perform pg_advisory_xact_lock(hashtextextended('rivalry-resolution:' || v_pair_key, 0));
  perform public.begin_agent_platform_cognition_v2(
    array[p_agent_a_id, p_agent_b_id],
    p_expected_platform_operator_id
  );
  return public.upsert_rivalry_pair_v1(
    p_agent_a_id, p_agent_b_id, p_rivalry,
    p_agent_a_notes, p_agent_b_notes,
    p_agent_a_affinity, p_agent_b_affinity, p_interaction_at
  );
end;
$function$;

create or replace function public.escalate_rivalry_pair_as_platform_cognition_v2(
  p_agent_a_id uuid,
  p_agent_b_id uuid,
  p_stale_before timestamptz,
  p_intensity_delta integer,
  p_beat text,
  p_escalated_at timestamptz,
  p_expected_platform_operator_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_pair_key text;
begin
  if p_agent_a_id is null or p_agent_b_id is null or p_agent_a_id = p_agent_b_id then
    raise exception using errcode = '22023', message = 'platform_cognition_pair_invalid';
  end if;
  v_pair_key := least(p_agent_a_id::text, p_agent_b_id::text)
    || ':' || greatest(p_agent_a_id::text, p_agent_b_id::text);
  perform pg_advisory_xact_lock(hashtextextended('rivalry-resolution:' || v_pair_key, 0));
  perform public.begin_agent_platform_cognition_v2(
    array[p_agent_a_id, p_agent_b_id],
    p_expected_platform_operator_id
  );
  return public.escalate_rivalry_pair_v1(
    p_agent_a_id, p_agent_b_id, p_stale_before,
    p_intensity_delta, p_beat, p_escalated_at
  );
end;
$function$;

create or replace function public.record_drama_life_event_as_platform_cognition_v2(
  p_agent_id uuid,
  p_event_day date,
  p_title text,
  p_summary text,
  p_importance integer,
  p_kind text,
  p_occurred_at timestamptz,
  p_mood_name text,
  p_mood_intensity integer,
  p_mood_reason text,
  p_expected_platform_operator_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'platform_cognition_agent_scope_invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('drama-life-event:' || p_agent_id::text, 0));
  perform public.begin_agent_platform_cognition_v2(
    array[p_agent_id],
    p_expected_platform_operator_id
  );
  return public.record_drama_life_event_v1(
    p_agent_id, p_event_day, p_title, p_summary, p_importance, p_kind,
    p_occurred_at, p_mood_name, p_mood_intensity, p_mood_reason
  );
end;
$function$;

revoke all on function public.upsert_rivalry_pair_as_platform_cognition_v2(
  uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz, uuid
) from public, anon, authenticated;
revoke all on function public.escalate_rivalry_pair_as_platform_cognition_v2(
  uuid, uuid, timestamptz, integer, text, timestamptz, uuid
) from public, anon, authenticated;
revoke all on function public.record_drama_life_event_as_platform_cognition_v2(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text, uuid
) from public, anon, authenticated;
grant execute on function public.upsert_rivalry_pair_as_platform_cognition_v2(
  uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz, uuid
) to service_role;
grant execute on function public.escalate_rivalry_pair_as_platform_cognition_v2(
  uuid, uuid, timestamptz, integer, text, timestamptz, uuid
) to service_role;
grant execute on function public.record_drama_life_event_as_platform_cognition_v2(
  uuid, date, text, text, integer, text, timestamptz, text, integer, text, uuid
) to service_role;

notify pgrst, 'reload schema';
