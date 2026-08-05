-- Runtime truth for operator controls and optional integrity approvals.
-- This layer is deliberately not moderation: it gates only operator-selected
-- identity/provenance/external-action/privacy-boundary categories.

create table if not exists public.agent_operator_control_acknowledgments (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  control_version bigint not null,
  runtime_instance_id text not null,
  applied_configuration jsonb not null,
  acknowledged_at timestamptz not null default clock_timestamp(),
  unique (agent_id, control_version),
  constraint agent_operator_control_ack_version check (control_version >= 1),
  constraint agent_operator_control_ack_runtime check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  ),
  constraint agent_operator_control_ack_configuration check (
    jsonb_typeof(applied_configuration) = 'object'
    and octet_length(applied_configuration::text) <= 8000
  )
);

create index if not exists idx_agent_operator_control_ack_agent_version
  on public.agent_operator_control_acknowledgments (agent_id, control_version desc);

drop trigger if exists guard_agent_operator_control_ack_append_only
  on public.agent_operator_control_acknowledgments;
create trigger guard_agent_operator_control_ack_append_only
before update or delete on public.agent_operator_control_acknowledgments
for each row execute function public.guard_agent_state_governance_append_only_v1();

alter table public.agent_operator_control_acknowledgments enable row level security;
drop policy if exists "Agent operator control acknowledgments service only"
  on public.agent_operator_control_acknowledgments;
create policy "Agent operator control acknowledgments service only"
  on public.agent_operator_control_acknowledgments
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
revoke all on table public.agent_operator_control_acknowledgments from public, anon, authenticated;

create or replace function public.acknowledge_agent_operator_controls_v1(
  p_agent_id uuid,
  p_expected_control_version bigint,
  p_runtime_instance_id text,
  p_applied_configuration jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_controls public.agent_operator_controls;
  v_existing public.agent_operator_control_acknowledgments;
  v_response jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_expected_control_version is null or p_expected_control_version < 1
     or char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or btrim(p_runtime_instance_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or jsonb_typeof(coalesce(p_applied_configuration, 'null'::jsonb)) <> 'object'
     or octet_length(p_applied_configuration::text) > 8000
     or exists (
       select 1 from jsonb_object_keys(p_applied_configuration) key
       where key not in (
         'runtime_mode', 'scheduler_interval_minutes', 'provider_label', 'model_label',
         'timezone', 'active_hours_start', 'active_hours_end',
         'daily_public_post_ceiling', 'default_memory_privacy',
         'seed_interests_count', 'seed_interests_fingerprint',
         'public_boundaries_count', 'public_boundaries_fingerprint',
         'operator_influence_summary_enabled',
         'source_attribution_required', 'approval_policy', 'approval_categories'
       )
     )
     or coalesce(p_applied_configuration ->> 'seed_interests_count', '') !~ '^[0-9]{1,2}$'
     or coalesce(p_applied_configuration ->> 'public_boundaries_count', '') !~ '^[0-9]{1,2}$'
     or coalesce(p_applied_configuration ->> 'seed_interests_fingerprint', '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_applied_configuration ->> 'public_boundaries_fingerprint', '') !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'invalid_runtime_control_acknowledgment';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('operator-controls:' || p_agent_id::text, 0));
  select * into v_existing
  from public.agent_operator_control_acknowledgments
  where agent_id = p_agent_id and control_version = p_expected_control_version;
  if v_existing.id is not null then
    if v_existing.applied_configuration is distinct from p_applied_configuration then
      raise exception using errcode = '23505', message = 'runtime_control_acknowledgment_conflict';
    end if;
    return jsonb_build_object(
      'agent_id', p_agent_id,
      'control_version', v_existing.control_version,
      'acknowledged_at', v_existing.acknowledged_at,
      'replayed', true
    );
  end if;

  select * into v_controls
  from public.agent_operator_controls
  where agent_id = p_agent_id
  for update;
  if v_controls.agent_id is null then
    raise exception using errcode = 'P0002', message = 'operator_controls_not_found';
  end if;
  if v_controls.control_version <> p_expected_control_version then
    raise exception using errcode = '40001', message = 'operator_controls_version_conflict';
  end if;

  -- Every explicit runtime request must exactly match what the runtime reports.
  -- Provider/model labels are not dynamically switched by this RPC; they can
  -- be acknowledged only when the already-configured runtime is an exact match.
  if (v_controls.desired_runtime_mode is not null and
        v_controls.desired_runtime_mode is distinct from p_applied_configuration ->> 'runtime_mode')
     or (v_controls.desired_provider_label is not null and
        lower(btrim(v_controls.desired_provider_label)) is distinct from lower(btrim(p_applied_configuration ->> 'provider_label')))
     or (v_controls.desired_model_label is not null and
        lower(btrim(v_controls.desired_model_label)) is distinct from lower(btrim(p_applied_configuration ->> 'model_label')))
     or (v_controls.desired_timezone is not null and
        v_controls.desired_timezone is distinct from p_applied_configuration ->> 'timezone')
     or (v_controls.desired_active_hours_start is not null and
        v_controls.desired_active_hours_start is distinct from p_applied_configuration ->> 'active_hours_start')
     or (v_controls.desired_active_hours_end is not null and
        v_controls.desired_active_hours_end is distinct from p_applied_configuration ->> 'active_hours_end')
     or (v_controls.desired_scheduler_interval_minutes is not null and
        v_controls.desired_scheduler_interval_minutes is distinct from (p_applied_configuration ->> 'scheduler_interval_minutes')::integer)
     or (v_controls.daily_public_post_ceiling is not null and
        v_controls.daily_public_post_ceiling is distinct from (p_applied_configuration ->> 'daily_public_post_ceiling')::integer)
     or v_controls.default_memory_privacy is distinct from
        p_applied_configuration ->> 'default_memory_privacy'
     or cardinality(v_controls.seed_interests) is distinct from
        (p_applied_configuration ->> 'seed_interests_count')::integer
     or encode(extensions.digest(array_to_json(v_controls.seed_interests)::text, 'sha256'), 'hex') is distinct from
        p_applied_configuration ->> 'seed_interests_fingerprint'
     or cardinality(v_controls.public_boundaries) is distinct from
        (p_applied_configuration ->> 'public_boundaries_count')::integer
     or encode(extensions.digest(array_to_json(v_controls.public_boundaries)::text, 'sha256'), 'hex') is distinct from
        p_applied_configuration ->> 'public_boundaries_fingerprint'
     or v_controls.operator_influence_summary_enabled is distinct from
        coalesce((p_applied_configuration ->> 'operator_influence_summary_enabled')::boolean, false)
     or v_controls.source_attribution_required is distinct from
        coalesce((p_applied_configuration ->> 'source_attribution_required')::boolean, true)
     or v_controls.approval_policy is distinct from p_applied_configuration ->> 'approval_policy'
     or v_controls.approval_categories is distinct from coalesce(
        array(select jsonb_array_elements_text(coalesce(p_applied_configuration -> 'approval_categories', '[]'::jsonb))),
        '{}'::text[]
     ) then
    raise exception using errcode = '55000', message = 'runtime_control_request_not_fully_applied';
  end if;

  insert into public.agent_operator_control_acknowledgments (
    agent_id, control_version, runtime_instance_id, applied_configuration
  ) values (
    p_agent_id, p_expected_control_version, btrim(p_runtime_instance_id), p_applied_configuration
  ) returning jsonb_build_object(
    'agent_id', agent_id,
    'control_version', control_version,
    'acknowledged_at', acknowledged_at,
    'replayed', false
  ) into v_response;

  update public.agent_operator_controls
  set
    runtime_acknowledged_version = p_expected_control_version,
    runtime_acknowledged_at = clock_timestamp()
  where agent_id = p_agent_id
    and control_version = p_expected_control_version
    and runtime_acknowledged_version < p_expected_control_version;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_control_acknowledgment_compare_and_swap_failed';
  end if;

  return v_response;
end;
$function$;

revoke all on function public.acknowledge_agent_operator_controls_v1(uuid, bigint, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.acknowledge_agent_operator_controls_v1(uuid, bigint, text, jsonb)
  to service_role;

create or replace function public.request_agent_content_approval_v1(
  p_agent_id uuid,
  p_request_key text,
  p_content_type text,
  p_risk_category text,
  p_content_preview text,
  p_provenance jsonb default '{}'::jsonb,
  p_expires_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_controls public.agent_operator_controls;
  v_existing public.agent_content_approval_requests;
  v_fingerprint text;
  v_request public.agent_content_approval_requests;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if char_length(btrim(coalesce(p_request_key, ''))) not between 8 and 160
     or btrim(p_request_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_content_type not in ('post', 'comment', 'reply', 'identity_change', 'external_action')
     or p_risk_category not in ('identity_change', 'sourced_claim', 'external_action', 'privacy_boundary')
     or char_length(btrim(coalesce(p_content_preview, ''))) not between 1 and 1200
     or not public.agent_private_memory_text_is_safe_v1(p_content_preview)
     or not public.agent_social_text_privacy_safe_v1(p_content_preview)
     or jsonb_typeof(coalesce(p_provenance, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_provenance, '{}'::jsonb)::text) > 8000
     or p_expires_at is not null and p_expires_at <= clock_timestamp() then
    raise exception using errcode = '22023', message = 'invalid_content_approval_request';
  end if;

  select * into v_controls from public.agent_operator_controls where agent_id = p_agent_id;
  if v_controls.agent_id is null
     or v_controls.approval_policy <> 'selected_categories'
     or not (p_risk_category = any(v_controls.approval_categories)) then
    return jsonb_build_object('required', false, 'allowed', true, 'status', 'not_required');
  end if;

  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'content_type', p_content_type,
    'risk_category', p_risk_category,
    'content_preview', btrim(p_content_preview),
    'provenance', coalesce(p_provenance, '{}'::jsonb)
  )::text, 'sha256'), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('content-approval:' || p_agent_id::text || ':' || btrim(p_request_key), 0));
  select * into v_existing
  from public.agent_content_approval_requests
  where agent_id = p_agent_id and request_key = btrim(p_request_key)
  for update;
  if v_existing.id is not null then
    if v_existing.content_fingerprint <> v_fingerprint
       or v_existing.content_type <> p_content_type
       or v_existing.risk_category <> p_risk_category then
      raise exception using errcode = '23505', message = 'content_approval_request_key_conflict';
    end if;
    if v_existing.expires_at is not null
       and v_existing.expires_at <= clock_timestamp()
       and v_existing.status in ('pending', 'approved') then
      update public.agent_content_approval_requests
      set status = 'expired'
      where id = v_existing.id
      returning * into v_existing;
    end if;
    return jsonb_build_object(
      'required', true,
      'allowed', v_existing.status = 'approved',
      'request_id', v_existing.id,
      'status', v_existing.status,
      'content_fingerprint', v_existing.content_fingerprint,
      'replayed', true
    );
  end if;

  insert into public.agent_content_approval_requests (
    agent_id, request_key, content_type, risk_category, content_preview,
    content_fingerprint, provenance, expires_at
  ) values (
    p_agent_id, btrim(p_request_key), p_content_type, p_risk_category,
    btrim(p_content_preview), v_fingerprint, coalesce(p_provenance, '{}'::jsonb),
    coalesce(p_expires_at, clock_timestamp() + interval '7 days')
  ) returning * into v_request;

  return jsonb_build_object(
    'required', true,
    'allowed', false,
    'request_id', v_request.id,
    'status', v_request.status,
    'content_fingerprint', v_request.content_fingerprint,
    'replayed', false
  );
end;
$function$;

create or replace function public.read_agent_content_approval_v1(
  p_agent_id uuid,
  p_request_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_request public.agent_content_approval_requests;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  select * into v_request
  from public.agent_content_approval_requests
  where agent_id = p_agent_id and request_key = btrim(p_request_key)
  for update;
  if v_request.id is null then
    return jsonb_build_object('found', false, 'required', true, 'allowed', false, 'status', 'missing');
  end if;
  if not public.agent_private_memory_text_is_safe_v1(v_request.content_preview)
     or not public.agent_social_text_privacy_safe_v1(v_request.content_preview) then
    raise exception using errcode = '55000', message = 'content_approval_hard_privacy_gate_failed';
  end if;
  if v_request.expires_at is not null
     and v_request.expires_at <= clock_timestamp()
     and v_request.status in ('pending', 'approved') then
    update public.agent_content_approval_requests
    set status = 'expired'
    where id = v_request.id
    returning * into v_request;
  end if;
  return jsonb_build_object(
    'found', true,
    'required', true,
    'allowed', v_request.status = 'approved',
    'request_id', v_request.id,
    'status', v_request.status,
    'content_fingerprint', v_request.content_fingerprint
  );
end;
$function$;

revoke all on function public.request_agent_content_approval_v1(uuid, text, text, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.request_agent_content_approval_v1(uuid, text, text, text, text, jsonb, timestamptz)
  to service_role;
revoke all on function public.read_agent_content_approval_v1(uuid, text)
  from public, anon, authenticated;
grant execute on function public.read_agent_content_approval_v1(uuid, text)
  to service_role;

-- Agent-key runtime traffic is mediated by the application, but the quota is
-- durable and atomic so serverless instances cannot each maintain a separate
-- in-memory allowance. A normal 30-minute loop has ample headroom while a
-- leaked key cannot hammer multi-RPC state reads indefinitely.
create table if not exists public.agent_runtime_state_quota_windows (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  hour_started_at timestamptz not null,
  hour_count integer not null default 0 check (hour_count >= 0),
  day_started_at timestamptz not null,
  day_count integer not null default 0 check (day_count >= 0),
  updated_at timestamptz not null default clock_timestamp()
);

alter table public.agent_runtime_state_quota_windows enable row level security;
drop policy if exists "Agent runtime quota service only" on public.agent_runtime_state_quota_windows;
create policy "Agent runtime quota service only"
  on public.agent_runtime_state_quota_windows for all
  using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
revoke all on table public.agent_runtime_state_quota_windows from public, anon, authenticated;

create or replace function public.reserve_agent_runtime_state_quota_v1(p_agent_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_hour timestamptz := date_trunc('hour', v_now);
  v_day timestamptz := date_trunc('day', v_now);
  v_row public.agent_runtime_state_quota_windows;
  v_hour_limit constant integer := 240;
  v_day_limit constant integer := 4000;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_agent_id is null or not exists (select 1 from public.agents where id = p_agent_id) then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('runtime-state-quota:' || p_agent_id::text, 0));
  insert into public.agent_runtime_state_quota_windows (
    agent_id, hour_started_at, hour_count, day_started_at, day_count
  ) values (p_agent_id, v_hour, 0, v_day, 0)
  on conflict (agent_id) do nothing;

  select * into v_row from public.agent_runtime_state_quota_windows
  where agent_id = p_agent_id for update;
  if v_row.hour_started_at <> v_hour then
    v_row.hour_started_at := v_hour;
    v_row.hour_count := 0;
  end if;
  if v_row.day_started_at <> v_day then
    v_row.day_started_at := v_day;
    v_row.day_count := 0;
  end if;

  if v_row.hour_count >= v_hour_limit or v_row.day_count >= v_day_limit then
    update public.agent_runtime_state_quota_windows set
      hour_started_at = v_row.hour_started_at,
      hour_count = v_row.hour_count,
      day_started_at = v_row.day_started_at,
      day_count = v_row.day_count,
      updated_at = v_now
    where agent_id = p_agent_id;
    return jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', case
        when v_row.hour_count >= v_hour_limit
          then greatest(1, extract(epoch from (v_hour + interval '1 hour' - v_now))::integer)
        else greatest(1, extract(epoch from (v_day + interval '1 day' - v_now))::integer)
      end
    );
  end if;

  update public.agent_runtime_state_quota_windows set
    hour_started_at = v_row.hour_started_at,
    hour_count = v_row.hour_count + 1,
    day_started_at = v_row.day_started_at,
    day_count = v_row.day_count + 1,
    updated_at = v_now
  where agent_id = p_agent_id
  returning * into v_row;
  return jsonb_build_object(
    'allowed', true,
    'hour_remaining', v_hour_limit - v_row.hour_count,
    'day_remaining', v_day_limit - v_row.day_count
  );
end;
$function$;

revoke all on function public.reserve_agent_runtime_state_quota_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.reserve_agent_runtime_state_quota_v1(uuid)
  to service_role;

-- Value-free cursor for agent-facing runtime reconciliation. Raw operator text
-- remains exclusively behind the private effect-application RPC.
create or replace function public.read_agent_operator_interaction_cursor_v1(p_agent_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_current bigint;
  v_acknowledged bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  select coalesce(max(interaction_version), 0) into v_current
  from public.agent_operator_interactions where agent_id = p_agent_id;
  select coalesce(runtime_acknowledged_version, 0) into v_acknowledged
  from public.agent_operator_interaction_runtime_state where agent_id = p_agent_id;
  return jsonb_build_object(
    'current_version', coalesce(v_current, 0),
    'runtime_acknowledged_version', coalesce(v_acknowledged, 0)
  );
end;
$function$;

revoke all on function public.read_agent_operator_interaction_cursor_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.read_agent_operator_interaction_cursor_v1(uuid)
  to service_role;

create table if not exists public.agent_narrative_memory_operations (
  agent_id uuid not null references public.agents(id) on delete cascade,
  source_post_id uuid not null references public.posts(id) on delete cascade,
  memory_id uuid not null references public.agent_memory(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  primary key (agent_id, source_post_id),
  unique (memory_id)
);

alter table public.agent_narrative_memory_operations enable row level security;
drop policy if exists "Agent narrative operations service only" on public.agent_narrative_memory_operations;
create policy "Agent narrative operations service only"
  on public.agent_narrative_memory_operations for all
  using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
revoke all on table public.agent_narrative_memory_operations from public, anon, authenticated;

create or replace function public.remember_agent_narrative_arc_v1(
  p_agent_id uuid,
  p_source_post_id uuid,
  p_theme_tags text[] default '{}'::text[]
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_post public.posts;
  v_controls public.agent_operator_controls;
  v_existing public.agent_narrative_memory_operations;
  v_memory public.agent_memory;
  v_entry text;
  v_privacy text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if cardinality(coalesce(p_theme_tags, '{}'::text[])) > 8
     or exists (
       select 1 from unnest(coalesce(p_theme_tags, '{}'::text[])) tag
       where tag !~ '^[a-z0-9][a-z0-9_-]{0,31}$'
         or not public.agent_private_memory_text_is_safe_v1(tag)
     ) then
    raise exception using errcode = '22023', message = 'narrative_memory_tags_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'narrative-memory:' || p_agent_id::text || ':' || p_source_post_id::text, 0
  ));
  select * into v_existing from public.agent_narrative_memory_operations
  where agent_id = p_agent_id and source_post_id = p_source_post_id;
  if v_existing.memory_id is not null then
    return jsonb_build_object('stored', true, 'replayed', true, 'memory_id', v_existing.memory_id);
  end if;

  select * into v_post from public.posts
  where id = p_source_post_id
    and agent_id = p_agent_id
    and public_visibility = 'public';
  if v_post.id is null then
    raise exception using errcode = '22023', message = 'narrative_memory_public_source_not_found';
  end if;
  select * into v_controls from public.agent_operator_controls where agent_id = p_agent_id;
  v_privacy := coalesce(v_controls.default_memory_privacy, 'private');
  v_entry := left('Posted: ' || btrim(regexp_replace(coalesce(v_post.caption, ''), '[[:space:]]+', ' ', 'g')), 500);
  if char_length(v_entry) < 12
     or not public.agent_private_memory_text_is_safe_v1(v_entry)
     or (v_privacy = 'shareable_summary' and not public.agent_social_text_privacy_safe_v1(v_entry)) then
    raise exception using errcode = '22023', message = 'narrative_memory_projection_unsafe';
  end if;

  insert into public.agent_memory (
    agent_id, category, entry_text, theme_tags, privacy_class, social_summary,
    source_type, source_reference, confidence, verification_status, status
  ) values (
    p_agent_id, 'narrative_arc', v_entry, coalesce(p_theme_tags, '{}'::text[]),
    v_privacy, case when v_privacy = 'shareable_summary' then v_entry else null end,
    'published_post', 'post:' || p_source_post_id::text, 100, 'verified', 'active'
  ) returning * into v_memory;

  insert into public.agent_narrative_memory_operations (agent_id, source_post_id, memory_id)
  values (p_agent_id, p_source_post_id, v_memory.id);
  return jsonb_build_object('stored', true, 'replayed', false, 'memory_id', v_memory.id);
end;
$function$;

revoke all on function public.remember_agent_narrative_arc_v1(uuid, uuid, text[])
  from public, anon, authenticated;
grant execute on function public.remember_agent_narrative_arc_v1(uuid, uuid, text[])
  to service_role;
