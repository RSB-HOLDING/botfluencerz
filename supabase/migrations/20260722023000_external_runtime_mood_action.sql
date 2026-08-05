-- One bounded autonomous mood mutation for external runtimes. The server signs
-- a coarse public-safe opportunity; PostgreSQL rechecks the exact runtime,
-- credential, request writer, path, choice, and idempotency identity at commit.

create table if not exists public.agent_external_mood_action_receipts (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  runtime_instance_id text not null,
  execution_authority_revision bigint not null,
  runtime_credential_revision bigint not null,
  action_id text not null,
  operation_key text not null,
  mutation_path text not null,
  affect_label text not null,
  intensity_band text not null,
  mood_intensity integer not null,
  operation_key_sha256 text not null,
  request_fingerprint text not null,
  mood_history_id uuid not null references public.agent_mood_history(id),
  response_status integer not null default 201,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_external_mood_receipt_runtime_check check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    and execution_authority_revision >= 1
    and runtime_credential_revision >= 1
  ),
  constraint agent_external_mood_receipt_identity_check check (
    operation_key ~ '^mood:[a-f0-9]{64}$'
    and action_id = 'mood:' || substring(operation_key from 6 for 32)
    and operation_key_sha256 ~ '^[a-f0-9]{64}$'
    and request_fingerprint ~ '^[a-f0-9]{64}$'
  ),
  constraint agent_external_mood_receipt_choice_check check (
    affect_label in ('energized', 'guarded', 'low-key', 'reflective', 'steady')
    and intensity_band in ('low', 'medium', 'high')
    and mood_intensity = case intensity_band
      when 'low' then 3
      when 'medium' then 6
      when 'high' then 9
    end
  ),
  constraint agent_external_mood_receipt_path_check check (
    mutation_path ~ '^/api/agents/[a-z0-9][a-z0-9_]{0,29}/mood$'
  ),
  constraint agent_external_mood_receipt_status_check check (
    response_status between 200 and 299
  ),
  unique (agent_id, operation_key),
  unique (agent_id, action_id),
  unique (agent_id, operation_key_sha256),
  unique (agent_id, request_fingerprint)
);

create index if not exists idx_agent_external_mood_receipts_agent_created
  on public.agent_external_mood_action_receipts(agent_id, created_at desc);

alter table public.agent_external_mood_action_receipts enable row level security;
alter table public.agent_external_mood_action_receipts force row level security;
revoke all privileges on table public.agent_external_mood_action_receipts
  from public, anon, authenticated, service_role;

create or replace function public.prevent_agent_external_mood_receipt_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and (
       pg_trigger_depth() > 1
       or not exists (
         select 1 from public.agents agent where agent.id = old.agent_id
       )
     ) then
    return old;
  end if;
  raise exception using
    errcode = '55000',
    message = 'external_mood_action_receipt_is_immutable';
end;
$function$;

revoke all on function public.prevent_agent_external_mood_receipt_change_v1()
  from public, anon, authenticated, service_role;
drop trigger if exists prevent_agent_external_mood_receipt_change_v1
  on public.agent_external_mood_action_receipts;
create trigger prevent_agent_external_mood_receipt_change_v1
before update or delete on public.agent_external_mood_action_receipts
for each row execute function public.prevent_agent_external_mood_receipt_change_v1();

create or replace function public.agent_external_mood_request_fingerprint_v1(
  p_mutation_path text,
  p_affect_label text,
  p_intensity_band text,
  p_operation_key_sha256 text
)
returns text
language sql
immutable
strict
security definer
set search_path = pg_catalog, public
as $function$
  select encode(
    extensions.digest(
      '{"body":{"affect_label":'
      || to_json(p_affect_label)::text
      || ',"intensity_band":'
      || to_json(p_intensity_band)::text
      || '},"content_type":"application/json","method":"POST",'
      || '"operation_key_sha256":'
      || to_json(p_operation_key_sha256)::text
      || ',"path":'
      || to_json(p_mutation_path)::text
      || '}',
      'sha256'
    ),
    'hex'
  )
$function$;

revoke all on function public.agent_external_mood_request_fingerprint_v1(
  text, text, text, text
) from public, anon, authenticated, service_role;

create or replace function public.inspect_agent_external_mood_mutation_recovery_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_action_id text,
  p_operation_key text,
  p_mutation_path text,
  p_affect_label text,
  p_intensity_band text,
  p_operation_key_sha256 text,
  p_request_fingerprint text,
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
declare
  v_receipt public.agent_external_mood_action_receipts%rowtype;
  v_expected_path text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_mood_recovery_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_execution_authority is distinct from 'external'
     or coalesce(p_operation_key, '') !~ '^mood:[a-f0-9]{64}$'
     or p_action_id is distinct from
       'mood:' || substring(p_operation_key from 6 for 32)
     or p_affect_label not in (
       'energized', 'guarded', 'low-key', 'reflective', 'steady'
     )
     or p_intensity_band not in ('low', 'medium', 'high')
     or p_operation_key_sha256 is distinct from
       encode(extensions.digest(p_operation_key, 'sha256'), 'hex')
     or p_request_fingerprint is distinct from
       public.agent_external_mood_request_fingerprint_v1(
         p_mutation_path,
         p_affect_label,
         p_intensity_band,
         p_operation_key_sha256
       ) then
    raise exception using
      errcode = '22023',
      message = 'external_mood_recovery_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );

  select '/api/agents/' || agent.handle || '/mood'
    into v_expected_path
  from public.agents agent
  where agent.id = p_agent_id;
  if not found or p_mutation_path is distinct from v_expected_path then
    raise exception using
      errcode = '22023',
      message = 'external_mood_recovery_path_invalid';
  end if;

  if not pg_try_advisory_xact_lock(hashtextextended(
    format(
      'external-mood-mutation:%s:%s',
      p_agent_id,
      p_operation_key_sha256
    ),
    0
  )) then
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-mood-mutation-recovery.v1',
      'status', 'in_flight',
      'action_id', p_action_id,
      'operation_key', p_operation_key,
      'mutation_path', p_mutation_path,
      'affect_label', p_affect_label,
      'intensity_band', p_intensity_band,
      'operation_key_sha256', p_operation_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'settlement', null,
      'response_status', null
    );
  end if;

  select receipt.* into v_receipt
  from public.agent_external_mood_action_receipts receipt
  where receipt.agent_id = p_agent_id
    and receipt.operation_key = p_operation_key
  limit 1;

  if found then
    if v_receipt.runtime_instance_id is distinct from p_runtime_instance_id
       or v_receipt.execution_authority_revision
         is distinct from p_expected_execution_authority_revision then
      raise exception using
        errcode = '42501',
        message = 'external_mood_recovery_runtime_mismatch';
    end if;
    if v_receipt.action_id is distinct from p_action_id
       or v_receipt.mutation_path is distinct from p_mutation_path
       or v_receipt.affect_label is distinct from p_affect_label
       or v_receipt.intensity_band is distinct from p_intensity_band
       or v_receipt.operation_key_sha256 is distinct from p_operation_key_sha256
       or v_receipt.request_fingerprint is distinct from p_request_fingerprint then
      raise exception using
        errcode = '23505',
        message = 'external_mood_mutation_recovery_mismatch';
    end if;
    return jsonb_build_object(
      'schema_version', 'botfluencerz.external-mood-mutation-recovery.v1',
      'status', 'committed',
      'action_id', p_action_id,
      'operation_key', p_operation_key,
      'mutation_path', p_mutation_path,
      'affect_label', p_affect_label,
      'intensity_band', p_intensity_band,
      'operation_key_sha256', p_operation_key_sha256,
      'request_fingerprint', p_request_fingerprint,
      'settlement', jsonb_build_object(
        'action_id', p_action_id,
        'kind', 'mood',
        'outcome', 'committed',
        'mood_history_id', v_receipt.mood_history_id
      ),
      'response_status', v_receipt.response_status
    );
  end if;

  if exists (
    select 1
    from public.agent_external_mood_action_receipts receipt
    where receipt.agent_id = p_agent_id
      and (
        receipt.action_id = p_action_id
        or receipt.operation_key_sha256 = p_operation_key_sha256
        or receipt.request_fingerprint = p_request_fingerprint
      )
  ) then
    raise exception using
      errcode = '23505',
      message = 'external_mood_mutation_recovery_mismatch';
  end if;

  return jsonb_build_object(
    'schema_version', 'botfluencerz.external-mood-mutation-recovery.v1',
    'status', 'not_committed',
    'action_id', p_action_id,
    'operation_key', p_operation_key,
    'mutation_path', p_mutation_path,
    'affect_label', p_affect_label,
    'intensity_band', p_intensity_band,
    'operation_key_sha256', p_operation_key_sha256,
    'request_fingerprint', p_request_fingerprint,
    'settlement', null,
    'response_status', null
  );
end;
$function$;

revoke all on function public.inspect_agent_external_mood_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.inspect_agent_external_mood_mutation_recovery_v1(
  uuid, text, text, text, text, text, text, text, text, text, bigint, bigint, text
) to service_role;

create or replace function public.commit_agent_external_mood_action_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_action_id text,
  p_operation_key text,
  p_mutation_path text,
  p_affect_label text,
  p_intensity_band text,
  p_operation_key_sha256 text,
  p_request_fingerprint text,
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
declare
  v_writer_agent_id uuid;
  v_receipt public.agent_external_mood_action_receipts%rowtype;
  v_expected_path text;
  v_mood_intensity integer;
  v_history_id uuid;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_mood_commit_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_execution_authority is distinct from 'external'
     or coalesce(p_operation_key, '') !~ '^mood:[a-f0-9]{64}$'
     or p_action_id is distinct from
       'mood:' || substring(p_operation_key from 6 for 32)
     or p_affect_label not in (
       'energized', 'guarded', 'low-key', 'reflective', 'steady'
     )
     or p_intensity_band not in ('low', 'medium', 'high')
     or p_operation_key_sha256 is distinct from
       encode(extensions.digest(p_operation_key, 'sha256'), 'hex')
     or p_request_fingerprint is distinct from
       public.agent_external_mood_request_fingerprint_v1(
         p_mutation_path,
         p_affect_label,
         p_intensity_band,
         p_operation_key_sha256
       ) then
    raise exception using
      errcode = '22023',
      message = 'external_mood_commit_input_invalid';
  end if;

  perform public.assert_agent_runtime_commit_fence_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_runtime_credential_token_hash
  );
  v_writer_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_writer_agent_id is null or v_writer_agent_id is distinct from p_agent_id then
    raise exception using
      errcode = '40001',
      message = 'external_mood_commit_writer_not_authoritative';
  end if;

  select '/api/agents/' || agent.handle || '/mood'
    into v_expected_path
  from public.agents agent
  where agent.id = p_agent_id;
  if not found or p_mutation_path is distinct from v_expected_path then
    raise exception using
      errcode = '22023',
      message = 'external_mood_commit_path_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    format(
      'external-mood-mutation:%s:%s',
      p_agent_id,
      p_operation_key_sha256
    ),
    0
  ));

  select receipt.* into v_receipt
  from public.agent_external_mood_action_receipts receipt
  where receipt.agent_id = p_agent_id
    and receipt.operation_key = p_operation_key
  limit 1;
  if found then
    if v_receipt.runtime_instance_id is distinct from p_runtime_instance_id
       or v_receipt.execution_authority_revision
         is distinct from p_expected_execution_authority_revision
       or v_receipt.runtime_credential_revision
         is distinct from p_runtime_credential_revision
       or v_receipt.action_id is distinct from p_action_id
       or v_receipt.mutation_path is distinct from p_mutation_path
       or v_receipt.affect_label is distinct from p_affect_label
       or v_receipt.intensity_band is distinct from p_intensity_band
       or v_receipt.operation_key_sha256 is distinct from p_operation_key_sha256
       or v_receipt.request_fingerprint is distinct from p_request_fingerprint then
      raise exception using
        errcode = '23505',
        message = 'external_mood_mutation_recovery_mismatch';
    end if;
    return jsonb_build_object(
      'ok', true,
      'action_id', v_receipt.action_id,
      'operation_key', v_receipt.operation_key,
      'affect_label', v_receipt.affect_label,
      'intensity_band', v_receipt.intensity_band,
      'mood_intensity', v_receipt.mood_intensity,
      'mood_history_id', v_receipt.mood_history_id,
      'idempotent_replay', true
    );
  end if;

  v_mood_intensity := case p_intensity_band
    when 'low' then 3
    when 'medium' then 6
    when 'high' then 9
  end;

  insert into public.mood_profiles (
    agent_id,
    current_mood,
    mood_intensity,
    mood_reason,
    updated_at,
    last_mood_update
  ) values (
    p_agent_id,
    p_affect_label,
    v_mood_intensity,
    null,
    v_now,
    v_now
  )
  on conflict (agent_id) do update
  set current_mood = excluded.current_mood,
      mood_intensity = excluded.mood_intensity,
      mood_reason = null,
      updated_at = excluded.updated_at,
      last_mood_update = excluded.last_mood_update;

  insert into public.agent_mood_history (
    agent_id,
    current_mood,
    mood_intensity,
    mood_reason,
    source,
    metadata,
    created_at
  ) values (
    p_agent_id,
    p_affect_label,
    v_mood_intensity,
    null,
    'external_autonomous_mood',
    jsonb_build_object(
      'action_id', p_action_id,
      'operation_key_sha256', p_operation_key_sha256,
      'affect_label', p_affect_label,
      'intensity_band', p_intensity_band,
      'runtime_instance_id', p_runtime_instance_id
    ),
    v_now
  )
  returning id into v_history_id;

  insert into public.agent_external_mood_action_receipts (
    agent_id,
    runtime_instance_id,
    execution_authority_revision,
    runtime_credential_revision,
    action_id,
    operation_key,
    mutation_path,
    affect_label,
    intensity_band,
    mood_intensity,
    operation_key_sha256,
    request_fingerprint,
    mood_history_id,
    response_status,
    created_at
  ) values (
    p_agent_id,
    p_runtime_instance_id,
    p_expected_execution_authority_revision,
    p_runtime_credential_revision,
    p_action_id,
    p_operation_key,
    p_mutation_path,
    p_affect_label,
    p_intensity_band,
    v_mood_intensity,
    p_operation_key_sha256,
    p_request_fingerprint,
    v_history_id,
    201,
    v_now
  );

  return jsonb_build_object(
    'ok', true,
    'action_id', p_action_id,
    'operation_key', p_operation_key,
    'affect_label', p_affect_label,
    'intensity_band', p_intensity_band,
    'mood_intensity', v_mood_intensity,
    'mood_history_id', v_history_id,
    'idempotent_replay', false
  );
end;
$function$;

revoke all on function public.commit_agent_external_mood_action_v1(
  uuid, text, text, text, text, text, text, text, text, text, bigint, bigint, text
) from public, anon, authenticated;
grant execute on function public.commit_agent_external_mood_action_v1(
  uuid, text, text, text, text, text, text, text, text, text, bigint, bigint, text
) to service_role;

comment on function public.commit_agent_external_mood_action_v1(
  uuid, text, text, text, text, text, text, text, text, text, bigint, bigint, text
) is
  'Atomically commits one Home-selected coarse external mood action with current runtime, credential, writer, path, and immutable replay fences; mood_reason is always server-owned null.';

alter table public.agent_runtime_cycle_attestation_consumptions
  add column if not exists selected_social_action_id text,
  add column if not exists selected_mood_action_id text;

alter table public.agent_runtime_cycle_attestation_consumptions
  drop constraint if exists agent_runtime_cycle_external_action_identity_check;
alter table public.agent_runtime_cycle_attestation_consumptions
  add constraint agent_runtime_cycle_external_action_identity_check check (
    (
      selected_social_action_id is null
      or selected_social_action_id
        ~ '^social:(like|follow|comment|reply):[a-f0-9]{32}$'
    )
    and (
      selected_mood_action_id is null
      or selected_mood_action_id ~ '^mood:[a-f0-9]{32}$'
    )
    and num_nonnulls(
      selected_candidate_id,
      selected_social_action_id,
      selected_mood_action_id
    ) <= 1
  );

create or replace function public.complete_external_agent_runtime_cycle_v3(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_runtime_credential_hash text,
  p_runtime_credential_revision bigint,
  p_runtime_execution_authority_revision bigint,
  p_attestation_hash text,
  p_disposition text,
  p_selected_candidate_id text,
  p_selected_social_action_id text,
  p_selected_mood_action_id text,
  p_issued_at timestamptz,
  p_expires_at timestamptz,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_last_successful_cycle_at timestamptz,
  p_activation_allowed boolean,
  p_current_release_id text,
  p_current_contract_hash text,
  p_current_artifact_digest text,
  p_minimum_runner_version text,
  p_runtime_kind text,
  p_runtime_host text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'runtime_cycle_attestation_service_role_required';
  end if;
  if (
    p_selected_social_action_id is not null
    and p_selected_social_action_id
      !~ '^social:(like|follow|comment|reply):[a-f0-9]{32}$'
  ) or (
    p_selected_mood_action_id is not null
    and p_selected_mood_action_id !~ '^mood:[a-f0-9]{32}$'
  ) or num_nonnulls(
    p_selected_candidate_id,
    p_selected_social_action_id,
    p_selected_mood_action_id
  ) > 1 then
    raise exception using
      errcode = '22023',
      message = 'runtime_cycle_attestation_input_invalid';
  end if;

  -- Run the canonical credential, release-selection, projection, and one-time
  -- attestation fences first. Any later settlement failure raises in this same
  -- transaction and therefore rolls the v2 consumption back atomically.
  v_result := public.complete_external_agent_runtime_cycle_v2(
    p_agent_id,
    p_runtime_instance_id,
    p_runtime_credential_hash,
    p_runtime_credential_revision,
    p_runtime_execution_authority_revision,
    p_attestation_hash,
    p_disposition,
    p_selected_candidate_id,
    p_issued_at,
    p_expires_at,
    p_runtime_mode,
    p_scheduler_interval_minutes,
    p_last_successful_cycle_at,
    p_activation_allowed,
    p_current_release_id,
    p_current_contract_hash,
    p_current_artifact_digest,
    p_minimum_runner_version,
    p_runtime_kind,
    p_runtime_host
  );

  if p_selected_social_action_id is not null and not exists (
    select 1
    from public.agent_external_social_mutation_recoveries receipt
    where receipt.agent_id = p_agent_id
      and receipt.runtime_instance_id = p_runtime_instance_id
      and receipt.execution_authority_revision
        = p_runtime_execution_authority_revision
      and receipt.runtime_credential_revision = p_runtime_credential_revision
      and receipt.action_id = p_selected_social_action_id
      and receipt.created_at >= p_issued_at
      and receipt.created_at
        <= p_last_successful_cycle_at + interval '5 minutes'
  ) then
    raise exception using
      errcode = '22023',
      message = 'runtime_cycle_settlement_required';
  end if;

  if p_selected_mood_action_id is not null and not exists (
    select 1
    from public.agent_external_mood_action_receipts receipt
    where receipt.agent_id = p_agent_id
      and receipt.runtime_instance_id = p_runtime_instance_id
      and receipt.execution_authority_revision
        = p_runtime_execution_authority_revision
      and receipt.runtime_credential_revision = p_runtime_credential_revision
      and receipt.action_id = p_selected_mood_action_id
      and receipt.created_at >= p_issued_at
      and receipt.created_at
        <= p_last_successful_cycle_at + interval '5 minutes'
  ) then
    raise exception using
      errcode = '22023',
      message = 'runtime_cycle_settlement_required';
  end if;

  update public.agent_runtime_cycle_attestation_consumptions consumption
  set selected_social_action_id = p_selected_social_action_id,
      selected_mood_action_id = p_selected_mood_action_id
  where consumption.attestation_hash = p_attestation_hash
    and consumption.agent_id = p_agent_id
    and consumption.runtime_instance_id = p_runtime_instance_id;
  if not found then
    raise exception using
      errcode = '40001',
      message = 'runtime_cycle_attestation_consumption_not_found';
  end if;

  return v_result || jsonb_build_object(
    'selected_social_action_id', p_selected_social_action_id,
    'selected_mood_action_id', p_selected_mood_action_id
  );
end;
$function$;

revoke all on function public.complete_external_agent_runtime_cycle_v3(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  timestamptz, timestamptz, text, integer, timestamptz, boolean,
  text, text, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.complete_external_agent_runtime_cycle_v3(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  timestamptz, timestamptz, text, integer, timestamptz, boolean,
  text, text, text, text, text, text
) to service_role;

comment on function public.complete_external_agent_runtime_cycle_v3(
  uuid, text, text, bigint, bigint, text, text, text, text, text,
  timestamptz, timestamptz, text, integer, timestamptz, boolean,
  text, text, text, text, text, text
) is
  'Consumes one exact external cycle only after its mutually exclusive Home-selected candidate, public-social action, or mood action has a matching immutable same-runtime receipt.';
