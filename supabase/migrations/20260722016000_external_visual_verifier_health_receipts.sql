-- Durable, append-only canary events for the exact external post verifier
-- path and provider slots. Critical events are tombstones: admission consults
-- the newest exact-config event, so an older success can never mask a newer
-- failed lane or dead backup slot.
-- This table never stores an OpenAI credential or an unkeyed digest of one.

create table if not exists public.external_visual_verifier_health_receipts (
  id uuid primary key default gen_random_uuid(),
  schema_version text not null default
    'botfluencerz.external-visual-verifier-health-receipt.v1',
  release_id text not null,
  release_commit text not null,
  platform_contract_version integer not null,
  contract_sha256 text not null,
  artifact_sha256 text not null,
  update_client_sha256 text not null,
  canary_version text not null,
  provider text not null,
  model text not null,
  timeout_ms integer not null,
  config_sha256 text not null,
  checked_at timestamptz not null,
  duration_ms integer not null,
  event_status text not null,
  lane_evidence jsonb not null,
  provider_slot_evidence jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  valid_until timestamptz not null,
  constraint external_visual_verifier_health_schema_check check (
    schema_version =
      'botfluencerz.external-visual-verifier-health-receipt.v1'
  ),
  constraint external_visual_verifier_health_release_commit_check check (
    release_commit ~ '^[0-9a-f]{40}$'
  ),
  constraint external_visual_verifier_health_contract_sha_check check (
    contract_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_visual_verifier_health_artifact_sha_check check (
    artifact_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_visual_verifier_health_update_client_sha_check check (
    update_client_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_visual_verifier_health_config_sha_check check (
    config_sha256 ~ '^[0-9a-f]{64}$'
  ),
  constraint external_visual_verifier_health_provider_check check (
    provider = 'openai_chat_completions'
  ),
  constraint external_visual_verifier_health_canary_check check (
    canary_version = 'external-visual-verifiers-v1'
  ),
  constraint external_visual_verifier_health_model_check check (
    model ~ '^[A-Za-z0-9._:/-]{1,120}$'
  ),
  constraint external_visual_verifier_health_timeout_check check (
    timeout_ms between 5000 and 120000
  ),
  constraint external_visual_verifier_health_duration_check check (
    duration_ms between 0 and 60000
  ),
  constraint external_visual_verifier_health_event_status_check check (
    event_status in ('healthy', 'critical')
  ),
  constraint external_visual_verifier_health_lane_evidence_check check (
    jsonb_typeof(lane_evidence) = 'array'
  ),
  constraint external_visual_verifier_health_provider_slot_evidence_check check (
    jsonb_typeof(provider_slot_evidence) = 'array'
  ),
  constraint external_visual_verifier_health_clock_check check (
    checked_at >= recorded_at - interval '10 minutes'
    and checked_at <= recorded_at + interval '5 minutes'
  ),
  constraint external_visual_verifier_health_expiry_check check (
    valid_until = case event_status
      when 'healthy' then checked_at + interval '90 minutes'
      else checked_at
    end
  ),
  constraint external_visual_verifier_health_exact_replay_unique unique (
    release_commit,
    config_sha256,
    checked_at
  )
);

create index if not exists external_visual_verifier_health_current_idx
  on public.external_visual_verifier_health_receipts (
    release_commit,
    config_sha256,
    checked_at desc,
    recorded_at desc
  );

alter table public.external_visual_verifier_health_receipts enable row level security;
revoke all on table public.external_visual_verifier_health_receipts
  from public, anon, authenticated;
revoke all on table public.external_visual_verifier_health_receipts
  from service_role;
grant select on table public.external_visual_verifier_health_receipts
  to service_role;

create or replace function
  public.reject_external_visual_verifier_health_receipt_mutation_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '55000',
    message = 'external_visual_verifier_health_receipt_append_only';
end;
$function$;

drop trigger if exists external_visual_verifier_health_receipt_append_only
  on public.external_visual_verifier_health_receipts;
create trigger external_visual_verifier_health_receipt_append_only
before update or delete on public.external_visual_verifier_health_receipts
for each row execute function
  public.reject_external_visual_verifier_health_receipt_mutation_v1();

revoke all on function
  public.reject_external_visual_verifier_health_receipt_mutation_v1()
  from public, anon, authenticated;

create or replace function public.record_external_visual_verifier_health_v1(
  p_release_id text,
  p_release_commit text,
  p_platform_contract_version integer,
  p_contract_sha256 text,
  p_artifact_sha256 text,
  p_update_client_sha256 text,
  p_canary_version text,
  p_provider text,
  p_model text,
  p_timeout_ms integer,
  p_config_sha256 text,
  p_checked_at timestamptz,
  p_duration_ms integer,
  p_event_status text,
  p_lane_evidence jsonb,
  p_provider_slot_evidence jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_receipt public.external_visual_verifier_health_receipts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_visual_verifier_health_service_role_required';
  end if;
  if nullif(btrim(coalesce(p_release_id, '')), '') is null
     or coalesce(p_release_commit, '') !~ '^[0-9a-f]{40}$'
     or coalesce(p_contract_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_artifact_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_update_client_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_config_sha256, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_platform_contract_version, 0) <= 0
     or p_canary_version <> 'external-visual-verifiers-v1'
     or p_provider <> 'openai_chat_completions'
     or coalesce(p_model, '') !~ '^[A-Za-z0-9._:/-]{1,120}$'
     or p_timeout_ms not between 5000 and 120000
     or p_duration_ms not between 0 and 60000
     or p_event_status not in ('healthy', 'critical')
     or p_checked_at < v_now - interval '10 minutes'
     or p_checked_at > v_now + interval '5 minutes' then
    raise exception using
      errcode = '22023',
      message = 'external_visual_verifier_health_input_invalid';
  end if;

  if p_lane_evidence is null
     or jsonb_typeof(p_lane_evidence) <> 'array'
     or jsonb_array_length(p_lane_evidence) <> 3
     or (
       select count(distinct lane.value ->> 'name')
       from jsonb_array_elements(p_lane_evidence) lane(value)
     ) <> 3
     or exists (
       select 1
       from jsonb_array_elements(p_lane_evidence) lane(value)
       where jsonb_typeof(lane.value) <> 'object'
          or (select count(*) from jsonb_object_keys(lane.value)) <> 4
          or exists (
            select 1
            from jsonb_object_keys(lane.value) field
            where field not in ('name', 'status', 'reason', 'latency_ms')
          )
          or lane.value ->> 'name' not in (
            'first_identity',
            'established_show_self',
            'off_camera'
          )
          or lane.value ->> 'status' not in ('ok', 'critical')
          or (
            lane.value ->> 'status' = 'ok'
            and lane.value -> 'reason' <> 'null'::jsonb
          )
          or (
            lane.value ->> 'status' = 'critical'
            and (
              jsonb_typeof(lane.value -> 'reason') <> 'string'
              or length(coalesce(lane.value ->> 'reason', '')) not between 1 and 160
            )
          )
          or jsonb_typeof(lane.value -> 'latency_ms') <> 'number'
          or coalesce(lane.value ->> 'latency_ms', '')
            !~ '^(0|[1-9][0-9]{0,4})$'
          or (lane.value ->> 'latency_ms')::integer > 60000
     ) then
    raise exception using
      errcode = '22023',
      message = 'external_visual_verifier_health_lanes_invalid';
  end if;

  if p_provider_slot_evidence is null
     or jsonb_typeof(p_provider_slot_evidence) <> 'array'
     or jsonb_array_length(p_provider_slot_evidence) not between 1 and 2
     or (
       select count(distinct slot.value ->> 'name')
       from jsonb_array_elements(p_provider_slot_evidence) slot(value)
     ) <> jsonb_array_length(p_provider_slot_evidence)
     or not exists (
       select 1
       from jsonb_array_elements(p_provider_slot_evidence) slot(value)
       where slot.value ->> 'name' = 'primary'
     )
     or exists (
       select 1
       from jsonb_array_elements(p_provider_slot_evidence) slot(value)
       where jsonb_typeof(slot.value) <> 'object'
          or (select count(*) from jsonb_object_keys(slot.value)) <> 5
          or exists (
            select 1
            from jsonb_object_keys(slot.value) field
            where field not in (
              'name', 'status', 'reason', 'latency_ms', 'attempts'
            )
          )
          or slot.value ->> 'name' not in ('primary', 'fallback')
          or slot.value ->> 'status' not in ('ok', 'critical')
          or (
            slot.value ->> 'status' = 'ok'
            and slot.value -> 'reason' <> 'null'::jsonb
          )
          or (
            slot.value ->> 'status' = 'critical'
            and (
              jsonb_typeof(slot.value -> 'reason') <> 'string'
              or length(coalesce(slot.value ->> 'reason', '')) not between 1 and 160
            )
          )
          or jsonb_typeof(slot.value -> 'latency_ms') <> 'number'
          or coalesce(slot.value ->> 'latency_ms', '')
            !~ '^(0|[1-9][0-9]{0,4})$'
          or (slot.value ->> 'latency_ms')::integer > 60000
          or jsonb_typeof(slot.value -> 'attempts') <> 'number'
          or coalesce(slot.value ->> 'attempts', '') !~ '^[01]$'
     ) then
    raise exception using
      errcode = '22023',
      message = 'external_visual_verifier_health_provider_slots_invalid';
  end if;

  if (
    p_event_status = 'healthy'
    and (
      exists (
        select 1 from jsonb_array_elements(p_lane_evidence) lane(value)
        where lane.value ->> 'status' <> 'ok'
      )
      or exists (
        select 1 from jsonb_array_elements(p_provider_slot_evidence) slot(value)
        where slot.value ->> 'status' <> 'ok'
           or (slot.value ->> 'attempts')::integer <> 1
      )
    )
  ) or (
    p_event_status = 'critical'
    and not (
      exists (
        select 1 from jsonb_array_elements(p_lane_evidence) lane(value)
        where lane.value ->> 'status' = 'critical'
      )
      or exists (
        select 1 from jsonb_array_elements(p_provider_slot_evidence) slot(value)
        where slot.value ->> 'status' = 'critical'
      )
    )
  ) then
    raise exception using
      errcode = '22023',
      message = 'external_visual_verifier_health_status_invalid';
  end if;

  insert into public.external_visual_verifier_health_receipts (
    release_id,
    release_commit,
    platform_contract_version,
    contract_sha256,
    artifact_sha256,
    update_client_sha256,
    canary_version,
    provider,
    model,
    timeout_ms,
    config_sha256,
    checked_at,
    duration_ms,
    event_status,
    lane_evidence,
    provider_slot_evidence,
    recorded_at,
    valid_until
  ) values (
    p_release_id,
    p_release_commit,
    p_platform_contract_version,
    p_contract_sha256,
    p_artifact_sha256,
    p_update_client_sha256,
    p_canary_version,
    p_provider,
    p_model,
    p_timeout_ms,
    p_config_sha256,
    p_checked_at,
    p_duration_ms,
    p_event_status,
    p_lane_evidence,
    p_provider_slot_evidence,
    v_now,
    case p_event_status
      when 'healthy' then p_checked_at + interval '90 minutes'
      else p_checked_at
    end
  )
  on conflict on constraint
    external_visual_verifier_health_exact_replay_unique
  do nothing
  returning * into v_receipt;

  if not found then
    select receipt.* into v_receipt
    from public.external_visual_verifier_health_receipts receipt
    where receipt.release_commit = p_release_commit
      and receipt.config_sha256 = p_config_sha256
      and receipt.checked_at = p_checked_at
      and receipt.release_id = p_release_id
      and receipt.platform_contract_version = p_platform_contract_version
      and receipt.contract_sha256 = p_contract_sha256
      and receipt.artifact_sha256 = p_artifact_sha256
      and receipt.update_client_sha256 = p_update_client_sha256
      and receipt.canary_version = p_canary_version
      and receipt.provider = p_provider
      and receipt.model = p_model
      and receipt.timeout_ms = p_timeout_ms
      and receipt.duration_ms = p_duration_ms
      and receipt.event_status = p_event_status
      and receipt.lane_evidence = p_lane_evidence
      and receipt.provider_slot_evidence = p_provider_slot_evidence;
  end if;
  if not found then
    raise exception using
      errcode = '23505',
      message = 'external_visual_verifier_health_replay_mismatch';
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_receipt.schema_version,
    'receipt_id', v_receipt.id,
    'release_id', v_receipt.release_id,
    'release_commit', v_receipt.release_commit,
    'platform_contract_version', v_receipt.platform_contract_version,
    'contract_sha256', v_receipt.contract_sha256,
    'artifact_sha256', v_receipt.artifact_sha256,
    'update_client_sha256', v_receipt.update_client_sha256,
    'canary_version', v_receipt.canary_version,
    'provider', v_receipt.provider,
    'model', v_receipt.model,
    'timeout_ms', v_receipt.timeout_ms,
    'config_sha256', v_receipt.config_sha256,
    'event_status', v_receipt.event_status,
    'checked_at', v_receipt.checked_at,
    'valid_until', v_receipt.valid_until
  );
end;
$function$;

revoke all on function public.record_external_visual_verifier_health_v1(
  text, text, integer, text, text, text, text, text, text, integer, text,
  timestamptz, integer, text, jsonb, jsonb
) from public, anon, authenticated;
grant execute on function public.record_external_visual_verifier_health_v1(
  text, text, integer, text, text, text, text, text, text, integer, text,
  timestamptz, integer, text, jsonb, jsonb
) to service_role;

create or replace function
  public.read_current_external_visual_verifier_health_v1(
    p_release_id text,
    p_release_commit text,
    p_platform_contract_version integer,
    p_contract_sha256 text,
    p_artifact_sha256 text,
    p_update_client_sha256 text,
    p_canary_version text,
    p_provider text,
    p_model text,
    p_timeout_ms integer,
    p_config_sha256 text
  ) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_receipt public.external_visual_verifier_health_receipts%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using
      errcode = '42501',
      message = 'external_visual_verifier_health_service_role_required';
  end if;

  select receipt.* into v_receipt
  from public.external_visual_verifier_health_receipts receipt
  where receipt.release_id = p_release_id
    and receipt.release_commit = p_release_commit
    and receipt.platform_contract_version = p_platform_contract_version
    and receipt.contract_sha256 = p_contract_sha256
    and receipt.artifact_sha256 = p_artifact_sha256
    and receipt.update_client_sha256 = p_update_client_sha256
    and receipt.canary_version = p_canary_version
    and receipt.provider = p_provider
    and receipt.model = p_model
    and receipt.timeout_ms = p_timeout_ms
    and receipt.config_sha256 = p_config_sha256
    and receipt.checked_at <= v_now + interval '5 minutes'
    and receipt.recorded_at <= v_now + interval '5 minutes'
  order by receipt.checked_at desc, receipt.recorded_at desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', false,
      'reason', 'current_exact_verifier_health_not_found'
    );
  end if;

  if v_receipt.event_status <> 'healthy'
     or v_receipt.valid_until <= v_now then
    return jsonb_build_object(
      'ok', false,
      'reason', 'current_exact_verifier_health_not_found',
      'latest_event_status', v_receipt.event_status,
      'checked_at', v_receipt.checked_at
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'schema_version', v_receipt.schema_version,
    'receipt_id', v_receipt.id,
    'release_id', v_receipt.release_id,
    'release_commit', v_receipt.release_commit,
    'platform_contract_version', v_receipt.platform_contract_version,
    'contract_sha256', v_receipt.contract_sha256,
    'artifact_sha256', v_receipt.artifact_sha256,
    'update_client_sha256', v_receipt.update_client_sha256,
    'canary_version', v_receipt.canary_version,
    'provider', v_receipt.provider,
    'model', v_receipt.model,
    'timeout_ms', v_receipt.timeout_ms,
    'config_sha256', v_receipt.config_sha256,
    'event_status', v_receipt.event_status,
    'checked_at', v_receipt.checked_at,
    'valid_until', v_receipt.valid_until,
    'unexpired', true
  );
end;
$function$;

revoke all on function public.read_current_external_visual_verifier_health_v1(
  text, text, integer, text, text, text, text, text, text, integer, text
) from public, anon, authenticated;
grant execute on function public.read_current_external_visual_verifier_health_v1(
  text, text, integer, text, text, text, text, text, text, integer, text
) to service_role;

comment on table public.external_visual_verifier_health_receipts is
  'Append-only, service-recorded, exact-release/config visual verifier canary events. Healthy events expire after 90 minutes; critical events immediately tombstone older health. Events contain no provider credential.';
