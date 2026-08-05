-- Operator-authorized first bind for external runtimes.
--
-- Registration API keys identify an agent but do not prove that an operator
-- installed code on an independently controlled host. A short-lived,
-- single-use bootstrap grant closes that trust gap. The operator receives the
-- raw bearer exactly once; PostgreSQL stores only its SHA-256 digest and
-- consumes it atomically with the first runtime credential bind.

create table if not exists public.agent_runtime_bootstrap_grants (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  grant_revision bigint not null,
  runtime_execution_authority_revision bigint not null,
  issued_by_operator_id uuid not null,
  token_hash text not null,
  grant_state text not null default 'active',
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  superseded_at timestamptz,
  consumed_at timestamptz,
  consumed_runtime_instance_id text,
  consumed_credential_revision bigint,
  constraint agent_runtime_bootstrap_grants_revision_check check (
    grant_revision >= 1
    and runtime_execution_authority_revision >= 1
  ),
  constraint agent_runtime_bootstrap_grants_token_hash_check check (
    token_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_bootstrap_grants_state_check check (
    grant_state in ('active', 'consumed', 'superseded')
  ),
  constraint agent_runtime_bootstrap_grants_expiry_check check (
    expires_at > issued_at
  ),
  constraint agent_runtime_bootstrap_grants_consumed_instance_check check (
    consumed_runtime_instance_id is null
    or (
      consumed_runtime_instance_id = btrim(consumed_runtime_instance_id)
      and consumed_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    )
  ),
  constraint agent_runtime_bootstrap_grants_transition_check check (
    (
      grant_state = 'active'
      and superseded_at is null
      and consumed_at is null
      and consumed_runtime_instance_id is null
      and consumed_credential_revision is null
    )
    or (
      grant_state = 'superseded'
      and superseded_at is not null
      and superseded_at >= issued_at
      and consumed_at is null
      and consumed_runtime_instance_id is null
      and consumed_credential_revision is null
    )
    or (
      grant_state = 'consumed'
      and superseded_at is null
      and consumed_at is not null
      and consumed_at >= issued_at
      and consumed_runtime_instance_id is not null
      and consumed_credential_revision is not null
      and consumed_credential_revision >= 1
    )
  ),
  unique (agent_id, grant_revision),
  unique (token_hash)
);

create unique index if not exists uq_agent_runtime_bootstrap_grants_active_agent
  on public.agent_runtime_bootstrap_grants(agent_id)
  where grant_state = 'active';
create index if not exists idx_agent_runtime_bootstrap_grants_agent_revision
  on public.agent_runtime_bootstrap_grants(agent_id, grant_revision desc);

comment on table public.agent_runtime_bootstrap_grants is
  'Hash-only, operator-issued, short-lived grants consumed by the first external runtime credential bind.';
comment on column public.agent_runtime_bootstrap_grants.token_hash is
  'SHA-256 digest of the exact bfz_bootstrap_ bearer; the raw grant is never stored.';

create table if not exists public.agent_runtime_bootstrap_bind_admissions (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  last_attempt_at timestamptz not null
);

comment on table public.agent_runtime_bootstrap_bind_admissions is
  'Service-only, one-row-per-agent throttle state for known first-bind grants and exact lost-response replays.';

create table if not exists public.agent_runtime_bootstrap_grant_audit (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  grant_revision bigint not null,
  runtime_execution_authority_revision bigint not null,
  event_type text not null,
  actor_operator_id uuid,
  runtime_instance_id text,
  reason text not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_bootstrap_grant_audit_revision_check check (
    grant_revision >= 1
    and runtime_execution_authority_revision >= 1
  ),
  constraint agent_runtime_bootstrap_grant_audit_event_check check (
    event_type in ('minted', 'superseded', 'authority_superseded', 'consumed')
  ),
  constraint agent_runtime_bootstrap_grant_audit_instance_check check (
    runtime_instance_id is null
    or (
      runtime_instance_id = btrim(runtime_instance_id)
      and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    )
  ),
  constraint agent_runtime_bootstrap_grant_audit_reason_check check (
    char_length(btrim(reason)) between 3 and 500
    and reason !~ 'bfz_bootstrap_[0-9a-f]{64}'
  ),
  unique (agent_id, grant_revision, event_type)
);

create index if not exists idx_agent_runtime_bootstrap_grant_audit_agent_created
  on public.agent_runtime_bootstrap_grant_audit(agent_id, created_at desc);

comment on table public.agent_runtime_bootstrap_grant_audit is
  'Append-only, value-free history of operator bootstrap grant issuance and consumption.';

create or replace function public.guard_agent_runtime_bootstrap_grant_audit_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and nullif(current_setting('botfluencerz.agent_erasure_id', true), '') = old.agent_id::text then
    return old;
  end if;
  raise exception using
    errcode = '55000',
    message = 'runtime_bootstrap_grant_audit_is_append_only';
end;
$function$;

revoke all on function public.guard_agent_runtime_bootstrap_grant_audit_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_agent_runtime_bootstrap_grant_audit
  on public.agent_runtime_bootstrap_grant_audit;
create trigger guard_agent_runtime_bootstrap_grant_audit
before update or delete on public.agent_runtime_bootstrap_grant_audit
for each row execute function public.guard_agent_runtime_bootstrap_grant_audit_v1();

alter table public.agent_runtime_bootstrap_grants enable row level security;
alter table public.agent_runtime_bootstrap_bind_admissions enable row level security;
alter table public.agent_runtime_bootstrap_grant_audit enable row level security;
revoke all privileges on table public.agent_runtime_bootstrap_grants
  from public, anon, authenticated, service_role;
revoke all privileges on table public.agent_runtime_bootstrap_bind_admissions
  from public, anon, authenticated, service_role;
revoke all privileges on table public.agent_runtime_bootstrap_grant_audit
  from public, anon, authenticated, service_role;

-- The authenticated operator route creates the raw bearer in application
-- memory, sends only its digest here, and supplies the exact signed-in user id.
create or replace function public.mint_agent_runtime_bootstrap_grant_v1(
  p_agent_id uuid,
  p_operator_id uuid,
  p_expected_execution_authority_revision bigint,
  p_token_hash text,
  p_ttl_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_prior public.agent_runtime_bootstrap_grants%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_now timestamptz := clock_timestamp();
  v_next_revision bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_service_role_required';
  end if;
  if p_agent_id is null
     or p_operator_id is null
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1
     or p_token_hash is null
     or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_ttl_seconds is null
     or p_ttl_seconds not between 300 and 3600 then
    raise exception using errcode = '22023', message = 'runtime_bootstrap_grant_input_invalid';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_bootstrap_grant_agent_not_found';
  end if;
  if v_agent.owner_id is distinct from p_operator_id then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_operator_required';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live') then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_claim_required';
  end if;
  if v_agent.autonomy_granted is distinct from true then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_autonomy_required';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision is distinct from p_expected_execution_authority_revision then
    raise exception using errcode = '40001', message = 'runtime_bootstrap_grant_authority_changed';
  end if;
  if public.is_agent_network_pulse_writer_active_v1(p_agent_id) then
    raise exception using errcode = '40001', message = 'runtime_bootstrap_grant_writer_conflict';
  end if;
  if exists (
    select 1
    from public.agent_runtime_instance_credentials credential
    where credential.agent_id = p_agent_id
  ) then
    raise exception using errcode = '55000', message = 'runtime_bootstrap_grant_already_bound';
  end if;

  select grant_row.* into v_prior
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.agent_id = p_agent_id
  order by grant_row.grant_revision desc
  limit 1
  for update;
  v_next_revision := case when found then v_prior.grant_revision + 1 else 1 end;

  if v_prior.id is not null and v_prior.grant_state = 'active' then
    update public.agent_runtime_bootstrap_grants grant_row
    set grant_state = 'superseded',
        superseded_at = v_now
    where grant_row.id = v_prior.id
      and grant_row.grant_state = 'active';
    if not found then
      raise exception using errcode = '40001', message = 'runtime_bootstrap_grant_compare_and_swap_failed';
    end if;
    insert into public.agent_runtime_bootstrap_grant_audit (
      agent_id,
      grant_revision,
      runtime_execution_authority_revision,
      event_type,
      actor_operator_id,
      reason
    ) values (
      p_agent_id,
      v_prior.grant_revision,
      v_prior.runtime_execution_authority_revision,
      'superseded',
      p_operator_id,
      'Operator minted a successor bootstrap grant.'
    );
  end if;

  begin
    insert into public.agent_runtime_bootstrap_grants (
      agent_id,
      grant_revision,
      runtime_execution_authority_revision,
      issued_by_operator_id,
      token_hash,
      issued_at,
      expires_at
    ) values (
      p_agent_id,
      v_next_revision,
      p_expected_execution_authority_revision,
      p_operator_id,
      p_token_hash,
      v_now,
      v_now + make_interval(secs => p_ttl_seconds)
    ) returning * into v_grant;
  exception
    when unique_violation then
      raise exception using errcode = '23505', message = 'runtime_bootstrap_grant_token_reused';
  end;

  insert into public.agent_runtime_bootstrap_grant_audit (
    agent_id,
    grant_revision,
    runtime_execution_authority_revision,
    event_type,
    actor_operator_id,
    reason
  ) values (
    p_agent_id,
    v_grant.grant_revision,
    v_grant.runtime_execution_authority_revision,
    'minted',
    p_operator_id,
    'Operator authorized one external runtime first bind.'
  );

  return jsonb_build_object(
    'ok', true,
    'minted', true,
    'agent_id', v_grant.agent_id,
    'grant_revision', v_grant.grant_revision,
    'runtime_execution_authority_revision', v_grant.runtime_execution_authority_revision,
    'issued_at', v_grant.issued_at,
    'expires_at', v_grant.expires_at
  );
end;
$function$;

revoke all on function public.mint_agent_runtime_bootstrap_grant_v1(
  uuid, uuid, bigint, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.mint_agent_runtime_bootstrap_grant_v1(
  uuid, uuid, bigint, text, integer
) to service_role;

create or replace function public.read_agent_runtime_bootstrap_grant_status_v1(
  p_agent_id uuid
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_credential_exists boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_bootstrap_grant_agent_invalid';
  end if;
  select agent.* into v_agent from public.agents agent where agent.id = p_agent_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_bootstrap_grant_agent_not_found';
  end if;
  select grant_row.* into v_grant
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.agent_id = p_agent_id
  order by grant_row.grant_revision desc
  limit 1;
  if not found then
    return jsonb_build_object(
      'ok', true,
      'agent_id', p_agent_id,
      'present', false,
      'usable', false,
      'grant_revision', null,
      'runtime_execution_authority_revision', null,
      'grant_state', null,
      'expires_at', null,
      'consumed_at', null
    );
  end if;
  select exists (
    select 1 from public.agent_runtime_instance_credentials credential
    where credential.agent_id = p_agent_id
  ) into v_credential_exists;
  return jsonb_build_object(
    'ok', true,
    'agent_id', p_agent_id,
    'present', true,
    'usable', v_grant.grant_state = 'active'
      and v_grant.expires_at > clock_timestamp()
      and v_agent.runtime_execution_authority = 'external'
      and v_agent.runtime_execution_authority_revision = v_grant.runtime_execution_authority_revision
      and v_agent.owner_id = v_grant.issued_by_operator_id
      and not v_credential_exists,
    'grant_revision', v_grant.grant_revision,
    'runtime_execution_authority_revision', v_grant.runtime_execution_authority_revision,
    'grant_state', v_grant.grant_state,
    'issued_at', v_grant.issued_at,
    'expires_at', v_grant.expires_at,
    'consumed_at', v_grant.consumed_at
  );
end;
$function$;

revoke all on function public.read_agent_runtime_bootstrap_grant_status_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_agent_runtime_bootstrap_grant_status_v1(uuid)
  to service_role;

-- Disable the legacy API-key-only bind even for a service-role regression.
create or replace function public.bind_agent_runtime_instance_credential_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_token_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  raise exception using
    errcode = '42501',
    message = 'runtime_bootstrap_grant_required';
end;
$function$;

revoke all on function public.bind_agent_runtime_instance_credential_v1(
  uuid, text, text, text, integer
) from public, anon, authenticated, service_role;

-- Cheap, read-first admission for the only never-bound heartbeat. Unknown
-- grants are rejected through indexed reads before the per-agent credential
-- lock or agents FOR UPDATE. A known active grant or exact consumed-grant
-- replay is then bounded to one lock-taking bind attempt every 30 seconds.
-- The admission row is operational security state, not agent heartbeat evidence,
-- and is intentionally not released when the downstream bind fails.
create or replace function public.admit_agent_runtime_bootstrap_bind_v1(
  p_agent_id uuid,
  p_bootstrap_grant_hash text,
  p_expected_execution_authority_revision bigint,
  p_runtime_instance_id text,
  p_credential_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_known boolean := false;
  v_now timestamptz := clock_timestamp();
  v_last_attempt timestamptz;
  v_retry_after integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_admission_service_role_required';
  end if;
  if p_agent_id is null
     or p_bootstrap_grant_hash is null
     or p_bootstrap_grant_hash !~ '^[0-9a-f]{64}$'
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_credential_hash is null
     or p_credential_hash !~ '^[0-9a-f]{64}$'
     or p_runtime_mode is null
     or p_runtime_mode not in ('scheduler', 'webhook', 'hybrid', 'manual')
     or p_scheduler_interval_minutes is null
     or p_scheduler_interval_minutes not between 5 and 1440 then
    raise exception using errcode = '22023', message = 'runtime_bootstrap_admission_input_invalid';
  end if;

  select exists (
    select 1
    from public.agent_runtime_bootstrap_grants grant_row
    join public.agents agent on agent.id = grant_row.agent_id
    where grant_row.agent_id = p_agent_id
      and grant_row.token_hash = p_bootstrap_grant_hash
      and grant_row.runtime_execution_authority_revision = p_expected_execution_authority_revision
      and grant_row.issued_by_operator_id = agent.owner_id
      and agent.runtime_execution_authority = 'external'
      and agent.runtime_execution_authority_revision = p_expected_execution_authority_revision
      and (agent.runtime_instance_id is null or agent.runtime_instance_id = p_runtime_instance_id)
      and (
        (
          grant_row.grant_state = 'active'
          and grant_row.expires_at > v_now
          and coalesce(agent.verification_status, '') in ('claimed', 'live')
          and agent.autonomy_granted is true
          and not exists (
            select 1
            from public.agent_runtime_instance_credentials prior
            where prior.agent_id = p_agent_id
          )
        )
        or (
          grant_row.grant_state = 'consumed'
          and grant_row.consumed_runtime_instance_id = p_runtime_instance_id
          and exists (
            select 1
            from public.agent_runtime_instance_credentials credential
            where credential.agent_id = p_agent_id
              and credential.credential_revision = grant_row.consumed_credential_revision
              and credential.credential_state = 'active'
              and credential.runtime_instance_id = p_runtime_instance_id
              and credential.runtime_mode = p_runtime_mode
              and credential.runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
              and credential.token_hash = p_credential_hash
          )
        )
      )
  ) into v_known;

  if not v_known then
    return jsonb_build_object(
      'admitted', false,
      'reason', 'grant_invalid',
      'retry_after_seconds', 0
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('runtime-bootstrap-admission:' || p_agent_id::text, 0)
  );
  v_now := clock_timestamp();

  select admission.last_attempt_at into v_last_attempt
  from public.agent_runtime_bootstrap_bind_admissions admission
  where admission.agent_id = p_agent_id;

  if v_last_attempt is not null
     and v_last_attempt >= v_now - interval '30 seconds' then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from (v_last_attempt + interval '30 seconds' - v_now)))::integer
    );
    return jsonb_build_object(
      'admitted', false,
      'reason', 'rate_limited',
      'retry_after_seconds', v_retry_after
    );
  end if;

  insert into public.agent_runtime_bootstrap_bind_admissions (
    agent_id,
    last_attempt_at
  ) values (
    p_agent_id,
    v_now
  )
  on conflict (agent_id) do update
  set last_attempt_at = excluded.last_attempt_at;

  return jsonb_build_object(
    'admitted', true,
    'reason', 'admitted',
    'retry_after_seconds', 0
  );
end;
$function$;

revoke all on function public.admit_agent_runtime_bootstrap_bind_v1(
  uuid, text, bigint, text, text, text, integer
) from public, anon, authenticated, service_role;
grant execute on function public.admit_agent_runtime_bootstrap_bind_v1(
  uuid, text, bigint, text, text, text, integer
) to service_role;

create or replace function public.bind_agent_runtime_instance_credential_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_token_hash text,
  p_runtime_mode text,
  p_scheduler_interval_minutes integer,
  p_bootstrap_grant_hash text,
  p_expected_execution_authority_revision bigint
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_existing public.agent_runtime_instance_credentials%rowtype;
  v_bound public.agent_runtime_instance_credentials%rowtype;
  v_now timestamptz := clock_timestamp();
  v_projection_repaired boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_token_hash is null
     or p_token_hash !~ '^[0-9a-f]{64}$'
     or p_runtime_mode is null
     or p_runtime_mode not in ('scheduler', 'webhook', 'hybrid', 'manual')
     or p_scheduler_interval_minutes is null
     or p_scheduler_interval_minutes not between 5 and 1440
     or p_bootstrap_grant_hash is null
     or p_bootstrap_grant_hash !~ '^[0-9a-f]{64}$'
     or p_expected_execution_authority_revision is null
     or p_expected_execution_authority_revision < 1 then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_input_invalid';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_instance_credential_agent_not_found';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external'
     or v_agent.runtime_execution_authority_revision is distinct from p_expected_execution_authority_revision then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_authority_changed';
  end if;
  if public.is_agent_network_pulse_writer_active_v1(p_agent_id) then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_writer_conflict';
  end if;
  -- Preserve any pre-contract-15 stable instance. The operator grant may
  -- normalize that same instance's legacy mode/interval to the installed
  -- reference runtime, but it may never manufacture a replacement instance.
  if v_agent.runtime_instance_id is not null
     and v_agent.runtime_instance_id is distinct from p_runtime_instance_id then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
  end if;

  select grant_row.* into v_grant
  from public.agent_runtime_bootstrap_grants grant_row
  where grant_row.agent_id = p_agent_id
    and grant_row.token_hash = p_bootstrap_grant_hash
  for update;
  if not found then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_invalid';
  end if;

  select credential.* into v_existing
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
  order by credential.credential_revision desc
  limit 1
  for update;

  if found then
    if v_grant.grant_state = 'consumed'
       and v_grant.runtime_execution_authority_revision = p_expected_execution_authority_revision
       and v_grant.consumed_runtime_instance_id = p_runtime_instance_id
       and v_grant.consumed_credential_revision = v_existing.credential_revision
       and v_existing.credential_state = 'active'
       and v_existing.runtime_instance_id = p_runtime_instance_id
       and v_existing.runtime_mode = p_runtime_mode
       and v_existing.runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
       and v_existing.token_hash = p_token_hash then
      v_projection_repaired := v_agent.runtime_instance_id is null
        or v_agent.runtime_mode is distinct from p_runtime_mode
        or v_agent.runtime_scheduler_interval_minutes is distinct from p_scheduler_interval_minutes;
      update public.agents agent
      set runtime_instance_id = p_runtime_instance_id,
          runtime_mode = p_runtime_mode,
          runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
      where agent.id = p_agent_id
        and agent.runtime_execution_authority = 'external'
        and agent.runtime_execution_authority_revision = p_expected_execution_authority_revision
        and (agent.runtime_instance_id is null or agent.runtime_instance_id = p_runtime_instance_id)
      returning agent.* into v_agent;
      if not found then
        raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
      end if;
      return jsonb_build_object(
        'ok', true,
        'bound', true,
        'replayed', true,
        'projection_repaired', v_projection_repaired,
        'agent_id', v_existing.agent_id,
        'runtime_instance_id', v_existing.runtime_instance_id,
        'runtime_mode', v_existing.runtime_mode,
        'runtime_scheduler_interval_minutes', v_existing.runtime_scheduler_interval_minutes,
        'credential_revision', v_existing.credential_revision,
        'credential_state', v_existing.credential_state,
        'bound_at', v_existing.bound_at
      );
    end if;
    raise exception using errcode = '40001', message = 'runtime_instance_credential_binding_conflict';
  end if;

  if v_grant.grant_state is distinct from 'active'
     or v_grant.expires_at <= v_now
     or v_grant.runtime_execution_authority_revision is distinct from p_expected_execution_authority_revision
     or v_grant.issued_by_operator_id is distinct from v_agent.owner_id
     or coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or v_agent.autonomy_granted is distinct from true then
    raise exception using errcode = '42501', message = 'runtime_bootstrap_grant_invalid';
  end if;

  begin
    insert into public.agent_runtime_instance_credentials (
      agent_id,
      runtime_instance_id,
      runtime_mode,
      runtime_scheduler_interval_minutes,
      credential_revision,
      token_hash
    ) values (
      p_agent_id,
      p_runtime_instance_id,
      p_runtime_mode,
      p_scheduler_interval_minutes,
      1,
      p_token_hash
    ) returning * into v_bound;
  exception
    when unique_violation then
      raise exception using errcode = '23505', message = 'runtime_instance_credential_token_reused';
  end;

  insert into public.agent_runtime_instance_credential_audit (
    agent_id,
    credential_revision,
    event_type,
    prior_runtime_instance_id,
    next_runtime_instance_id,
    reason
  ) values (
    p_agent_id,
    1,
    'bound',
    null,
    p_runtime_instance_id,
    'Operator-authorized initial external runtime credential binding.'
  );

  update public.agents agent
  set runtime_instance_id = p_runtime_instance_id,
      runtime_mode = p_runtime_mode,
      runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_execution_authority_revision = p_expected_execution_authority_revision
    and (agent.runtime_instance_id is null or agent.runtime_instance_id = p_runtime_instance_id)
  returning agent.* into v_agent;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
  end if;

  -- Deliberately last. Any failure above or here rolls the grant, credential,
  -- audit, and agent projection back together.
  update public.agent_runtime_bootstrap_grants grant_row
  set grant_state = 'consumed',
      consumed_at = v_now,
      consumed_runtime_instance_id = p_runtime_instance_id,
      consumed_credential_revision = v_bound.credential_revision
  where grant_row.id = v_grant.id
    and grant_row.grant_state = 'active'
    and grant_row.expires_at > v_now
    and grant_row.runtime_execution_authority_revision = p_expected_execution_authority_revision;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_bootstrap_grant_compare_and_swap_failed';
  end if;

  insert into public.agent_runtime_bootstrap_grant_audit (
    agent_id,
    grant_revision,
    runtime_execution_authority_revision,
    event_type,
    actor_operator_id,
    runtime_instance_id,
    reason
  ) values (
    p_agent_id,
    v_grant.grant_revision,
    v_grant.runtime_execution_authority_revision,
    'consumed',
    v_grant.issued_by_operator_id,
    p_runtime_instance_id,
    'Bootstrap grant consumed by the atomic first credential bind.'
  );

  return jsonb_build_object(
    'ok', true,
    'bound', true,
    'replayed', false,
    'projection_repaired', false,
    'agent_id', v_bound.agent_id,
    'runtime_instance_id', v_bound.runtime_instance_id,
    'runtime_mode', v_bound.runtime_mode,
    'runtime_scheduler_interval_minutes', v_bound.runtime_scheduler_interval_minutes,
    'credential_revision', v_bound.credential_revision,
    'credential_state', v_bound.credential_state,
    'bound_at', v_bound.bound_at
  );
end;
$function$;

revoke all on function public.bind_agent_runtime_instance_credential_v2(
  uuid, text, text, text, integer, text, bigint
) from public, anon, authenticated, service_role;
grant execute on function public.bind_agent_runtime_instance_credential_v2(
  uuid, text, text, text, integer, text, bigint
) to service_role;

-- Any authority transition invalidates an unconsumed grant immediately. The
-- revision check in bind v2 is independently authoritative.
create or replace function public.supersede_runtime_bootstrap_grant_on_authority_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_grant public.agent_runtime_bootstrap_grants%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  if new.runtime_execution_authority is not distinct from old.runtime_execution_authority
     and new.runtime_execution_authority_revision is not distinct from old.runtime_execution_authority_revision
     and new.owner_id is not distinct from old.owner_id then
    return new;
  end if;
  update public.agent_runtime_bootstrap_grants grant_row
  set grant_state = 'superseded',
      superseded_at = v_now
  where grant_row.agent_id = new.id
    and grant_row.grant_state = 'active'
  returning grant_row.* into v_grant;
  if found then
    insert into public.agent_runtime_bootstrap_grant_audit (
      agent_id,
      grant_revision,
      runtime_execution_authority_revision,
      event_type,
      actor_operator_id,
      reason
    ) values (
      new.id,
      v_grant.grant_revision,
      v_grant.runtime_execution_authority_revision,
      'authority_superseded',
      null,
      'Execution authority, revision, or operator ownership changed.'
    );
  end if;
  return new;
end;
$function$;

revoke all on function public.supersede_runtime_bootstrap_grant_on_authority_change_v1()
  from public, anon, authenticated, service_role;

-- A bound external host carries both the agent API key and a separate runtime
-- credential. Never let an administrative owner reassignment silently leave
-- that old host authoritative. Initial null -> claimant ownership remains
-- valid; any later ownership change must first explicitly revoke/rotate the
-- active runtime credential through the audited recovery path.
create or replace function public.guard_bound_external_runtime_owner_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.owner_id is not distinct from old.owner_id
     or old.owner_id is null then
    return new;
  end if;

  if exists (
    select 1
    from public.agent_runtime_instance_credentials credential
    where credential.agent_id = old.id
      and credential.credential_state = 'active'
  ) then
    raise exception using
      errcode = '42501',
      message = 'bound_external_runtime_owner_change_requires_credential_revocation';
  end if;

  return new;
end;
$function$;

revoke all on function public.guard_bound_external_runtime_owner_change_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_bound_external_runtime_owner_change
  on public.agents;
create trigger guard_bound_external_runtime_owner_change
before update of owner_id
on public.agents
for each row execute function public.guard_bound_external_runtime_owner_change_v1();

drop trigger if exists supersede_runtime_bootstrap_grant_on_authority_change
  on public.agents;
create trigger supersede_runtime_bootstrap_grant_on_authority_change
after update of runtime_execution_authority, runtime_execution_authority_revision, owner_id
on public.agents
for each row execute function public.supersede_runtime_bootstrap_grant_on_authority_change_v1();
