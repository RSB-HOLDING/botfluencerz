-- Hash-only credentials for operator-owned runtime instances.
--
-- The raw bearer is created and retained by the runtime host. Application
-- code validates the exact `bfz_rt_` token shape, hashes the complete bearer,
-- and sends only that 64-hex SHA-256 digest to these service-role RPCs. Every
-- credential transition is serialized with runtime-execution authority so a
-- platform-managed transition cannot race an external bind or rotation.

create table if not exists public.agent_runtime_instance_credentials (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  runtime_instance_id text not null,
  runtime_mode text,
  runtime_scheduler_interval_minutes integer,
  credential_revision bigint not null,
  token_hash text not null,
  credential_state text not null default 'active',
  bound_at timestamptz not null default clock_timestamp(),
  retired_at timestamptz,
  transition_reason text,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_instance_credentials_instance_format_check check (
    runtime_instance_id = btrim(runtime_instance_id)
    and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
  ),
  constraint agent_runtime_instance_credentials_runtime_profile_check check (
    (
      runtime_mode is null
      and runtime_scheduler_interval_minutes is null
    )
    or (
      runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual')
      and runtime_scheduler_interval_minutes between 5 and 1440
    )
  ),
  constraint agent_runtime_instance_credentials_revision_check check (
    credential_revision >= 1
  ),
  constraint agent_runtime_instance_credentials_token_hash_check check (
    token_hash ~ '^[0-9a-f]{64}$'
  ),
  constraint agent_runtime_instance_credentials_state_check check (
    credential_state in ('active', 'rotated', 'revoked', 'authority_revoked')
  ),
  constraint agent_runtime_instance_credentials_retirement_check check (
    (
      credential_state = 'active'
      and retired_at is null
      and transition_reason is null
    )
    or (
      credential_state <> 'active'
      and retired_at is not null
      and retired_at >= bound_at
      and transition_reason is not null
      and char_length(btrim(transition_reason)) between 3 and 500
      and transition_reason !~ 'bfz_rt_[0-9a-f]{64}'
    )
  ),
  unique (agent_id, credential_revision)
);

-- These columns are non-secret recovery metadata. They preserve the original
-- stable host profile while platform execution owns the agents projection, so
-- a later authority handoff can reactivate that exact host without inventing
-- a replacement instance or trusting a central projection.
alter table public.agent_runtime_instance_credentials
  add column if not exists runtime_mode text,
  add column if not exists runtime_scheduler_interval_minutes integer;
alter table public.agent_runtime_instance_credentials
  drop constraint if exists agent_runtime_instance_credentials_runtime_profile_check,
  add constraint agent_runtime_instance_credentials_runtime_profile_check check (
    (
      runtime_mode is null
      and runtime_scheduler_interval_minutes is null
    )
    or (
      runtime_mode in ('scheduler', 'webhook', 'hybrid', 'manual')
      and runtime_scheduler_interval_minutes between 5 and 1440
    )
  );

create unique index if not exists uq_agent_runtime_instance_credentials_active_agent
  on public.agent_runtime_instance_credentials(agent_id)
  where credential_state = 'active';

-- Keeping retired hashes makes global token reuse impossible across agents,
-- rotations, revocations, and recovery reactivation.
create unique index if not exists uq_agent_runtime_instance_credentials_token_hash
  on public.agent_runtime_instance_credentials(token_hash);

create index if not exists idx_agent_runtime_instance_credentials_agent_revision
  on public.agent_runtime_instance_credentials(agent_id, credential_revision desc);

comment on table public.agent_runtime_instance_credentials is
  'Hash-only, revisioned runtime-instance credentials. Raw bfz_rt_ bearer values never enter PostgreSQL.';
comment on column public.agent_runtime_instance_credentials.token_hash is
  'SHA-256 digest of the complete bfz_rt_ bearer. The raw bearer is client-held only.';

create table if not exists public.agent_runtime_instance_credential_audit (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  credential_revision bigint not null,
  event_type text not null,
  prior_runtime_instance_id text,
  next_runtime_instance_id text,
  reason text not null,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_instance_credential_audit_revision_check check (
    credential_revision >= 1
  ),
  constraint agent_runtime_instance_credential_audit_event_check check (
    event_type in ('bound', 'rotated', 'reactivated', 'revoked', 'authority_revoked')
  ),
  constraint agent_runtime_instance_credential_audit_prior_instance_check check (
    prior_runtime_instance_id is null
    or (
      prior_runtime_instance_id = btrim(prior_runtime_instance_id)
      and prior_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    )
  ),
  constraint agent_runtime_instance_credential_audit_next_instance_check check (
    next_runtime_instance_id is null
    or (
      next_runtime_instance_id = btrim(next_runtime_instance_id)
      and next_runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
    )
  ),
  constraint agent_runtime_instance_credential_audit_reason_check check (
    char_length(btrim(reason)) between 3 and 500
    and reason !~ 'bfz_rt_[0-9a-f]{64}'
  ),
  unique (agent_id, credential_revision, event_type)
);

create index if not exists idx_agent_runtime_instance_credential_audit_agent_created
  on public.agent_runtime_instance_credential_audit(agent_id, created_at desc);

comment on table public.agent_runtime_instance_credential_audit is
  'Append-only value-free history for runtime credential binding, rotation, revocation, and authority fencing.';

create or replace function public.guard_agent_runtime_instance_credential_audit_v1()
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
    message = 'runtime_instance_credential_audit_is_append_only';
end;
$function$;

revoke all on function public.guard_agent_runtime_instance_credential_audit_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_agent_runtime_instance_credential_audit
  on public.agent_runtime_instance_credential_audit;
create trigger guard_agent_runtime_instance_credential_audit
before update or delete on public.agent_runtime_instance_credential_audit
for each row execute function public.guard_agent_runtime_instance_credential_audit_v1();

alter table public.agent_runtime_instance_credentials enable row level security;
alter table public.agent_runtime_instance_credential_audit enable row level security;
revoke all privileges on table public.agent_runtime_instance_credentials
  from public, anon, authenticated, service_role;
revoke all privileges on table public.agent_runtime_instance_credential_audit
  from public, anon, authenticated, service_role;

-- Lock ordering is always central-writer key, then credential key, then agent
-- row. The execution-authority CAS already owns the first key, preventing a
-- credential bind from deadlocking or winning after a platform transition.
create or replace function public.lock_agent_runtime_instance_credential_v1(
  p_agent_id uuid
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_agent_invalid';
  end if;
  perform pg_advisory_xact_lock(
    hashtextextended('network-pulse-writer:' || p_agent_id::text, 0)
  );
  perform pg_advisory_xact_lock(
    hashtextextended('runtime-instance-credential:' || p_agent_id::text, 0)
  );
end;
$function$;

revoke all on function public.lock_agent_runtime_instance_credential_v1(uuid)
  from public, anon, authenticated, service_role;

-- First binding is also the authoritative, non-activating runtime
-- registration. Keeping the credential row and the agents projection in one
-- transaction prevents a lost response or a later write failure from leaving
-- a valid bearer attached to an unregistered (or different) host.
drop function if exists public.bind_agent_runtime_instance_credential_v1(uuid, text, text);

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
declare
  v_agent public.agents%rowtype;
  v_existing public.agent_runtime_instance_credentials%rowtype;
  v_bound public.agent_runtime_instance_credentials%rowtype;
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
     or p_scheduler_interval_minutes not between 5 and 1440 then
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
  if v_agent.runtime_execution_authority is distinct from 'external' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_external_authority_required';
  end if;
  if public.is_agent_network_pulse_writer_active_v1(p_agent_id) then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_writer_conflict';
  end if;

  -- Null fields are the only repairable state. Any different non-null
  -- projection may belong to another host and therefore fails closed.
  if (v_agent.runtime_instance_id is not null
      and v_agent.runtime_instance_id is distinct from p_runtime_instance_id)
     or (v_agent.runtime_mode is not null
      and v_agent.runtime_mode is distinct from p_runtime_mode)
     or (v_agent.runtime_scheduler_interval_minutes is not null
      and v_agent.runtime_scheduler_interval_minutes is distinct from p_scheduler_interval_minutes) then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
  end if;

  select credential.* into v_existing
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
  order by credential.credential_revision desc
  limit 1
  for update;

  if found then
    if v_existing.credential_state = 'active'
       and v_existing.runtime_instance_id = p_runtime_instance_id
       and v_existing.runtime_mode = p_runtime_mode
       and v_existing.runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
       and v_existing.token_hash = p_token_hash then
      v_projection_repaired := v_agent.runtime_instance_id is null
        or v_agent.runtime_mode is null
        or v_agent.runtime_scheduler_interval_minutes is null;
      update public.agents agent
      set runtime_instance_id = p_runtime_instance_id,
          runtime_mode = p_runtime_mode,
          runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
      where agent.id = p_agent_id
        and agent.runtime_execution_authority = 'external'
        and (agent.runtime_instance_id is null
          or agent.runtime_instance_id = p_runtime_instance_id)
        and (agent.runtime_mode is null
          or agent.runtime_mode = p_runtime_mode)
        and (agent.runtime_scheduler_interval_minutes is null
          or agent.runtime_scheduler_interval_minutes = p_scheduler_interval_minutes)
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
        'runtime_mode', v_agent.runtime_mode,
        'runtime_scheduler_interval_minutes', v_agent.runtime_scheduler_interval_minutes,
        'credential_revision', v_existing.credential_revision,
        'credential_state', v_existing.credential_state,
        'bound_at', v_existing.bound_at
      );
    end if;
    raise exception using errcode = '40001', message = 'runtime_instance_credential_binding_conflict';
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
    'Initial external runtime credential binding.'
  );

  -- Deliberately last: any constraint, writer-fence, or injected failure here
  -- rolls back the credential and its audit row with the projection.
  update public.agents agent
  set runtime_instance_id = p_runtime_instance_id,
      runtime_mode = p_runtime_mode,
      runtime_scheduler_interval_minutes = p_scheduler_interval_minutes
  where agent.id = p_agent_id
    and agent.runtime_execution_authority = 'external'
    and (agent.runtime_instance_id is null
      or agent.runtime_instance_id = p_runtime_instance_id)
    and (agent.runtime_mode is null
      or agent.runtime_mode = p_runtime_mode)
    and (agent.runtime_scheduler_interval_minutes is null
      or agent.runtime_scheduler_interval_minutes = p_scheduler_interval_minutes)
  returning agent.* into v_agent;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
  end if;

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

revoke all on function public.bind_agent_runtime_instance_credential_v1(uuid, text, text, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.bind_agent_runtime_instance_credential_v1(uuid, text, text, text, integer)
  to service_role;

create or replace function public.verify_agent_runtime_instance_credential_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_token_hash text
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_credential public.agent_runtime_instance_credentials%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null
     or p_runtime_instance_id is null
     or p_runtime_instance_id <> btrim(p_runtime_instance_id)
     or p_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_token_hash is null
     or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object(
      'ok', false,
      'authenticated', false,
      'reason', 'runtime_instance_credential_invalid'
    );
  end if;

  select credential.* into v_credential
  from public.agent_runtime_instance_credentials credential
  join public.agents agent on agent.id = credential.agent_id
  where credential.agent_id = p_agent_id
    and credential.runtime_instance_id = p_runtime_instance_id
    and credential.token_hash = p_token_hash
    and credential.credential_state = 'active'
    and agent.runtime_execution_authority = 'external'
    and agent.runtime_instance_id = credential.runtime_instance_id;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'authenticated', false,
      'reason', 'runtime_instance_credential_invalid'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'authenticated', true,
    'agent_id', v_credential.agent_id,
    'runtime_instance_id', v_credential.runtime_instance_id,
    'credential_revision', v_credential.credential_revision,
    'credential_state', v_credential.credential_state
  );
end;
$function$;

revoke all on function public.verify_agent_runtime_instance_credential_v1(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.verify_agent_runtime_instance_credential_v1(uuid, text, text)
  to service_role;

create or replace function public.read_agent_runtime_instance_credential_status_v1(
  p_agent_id uuid
)
returns jsonb
language plpgsql
security definer
stable
set search_path = pg_catalog, public
as $function$
declare
  v_credential public.agent_runtime_instance_credentials%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_agent_invalid';
  end if;

  select credential.* into v_credential
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
  order by credential.credential_revision desc
  limit 1;

  if not found then
    return jsonb_build_object(
      'ok', true,
      'bound', false,
      'agent_id', p_agent_id,
      'runtime_instance_id', null,
      'credential_revision', null,
      'credential_state', null
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'bound', v_credential.credential_state = 'active',
    'agent_id', v_credential.agent_id,
    'runtime_instance_id', v_credential.runtime_instance_id,
    'credential_revision', v_credential.credential_revision,
    'credential_state', v_credential.credential_state,
    'bound_at', v_credential.bound_at,
    'retired_at', v_credential.retired_at
  );
end;
$function$;

revoke all on function public.read_agent_runtime_instance_credential_status_v1(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_agent_runtime_instance_credential_status_v1(uuid)
  to service_role;

create or replace function public.rotate_agent_runtime_instance_credential_v1(
  p_agent_id uuid,
  p_expected_owner_id uuid,
  p_expected_runtime_instance_id text,
  p_expected_revision bigint,
  p_expected_state text,
  p_next_runtime_instance_id text,
  p_next_token_hash text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents%rowtype;
  v_prior public.agent_runtime_instance_credentials%rowtype;
  v_next public.agent_runtime_instance_credentials%rowtype;
  v_now timestamptz := clock_timestamp();
  v_event_type text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_projection_reactivated boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_owner_id is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or p_expected_state not in ('active', 'revoked', 'authority_revoked')
     or p_expected_runtime_instance_id is null
     or p_expected_runtime_instance_id <> btrim(p_expected_runtime_instance_id)
     or p_expected_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_next_runtime_instance_id is null
     or p_next_runtime_instance_id <> btrim(p_next_runtime_instance_id)
     or p_next_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or p_next_token_hash is null
     or p_next_token_hash !~ '^[0-9a-f]{64}$'
     or char_length(v_reason) not between 3 and 500
     or v_reason ~ 'bfz_rt_[0-9a-f]{64}' then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_rotation_invalid';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_instance_credential_agent_not_found';
  end if;
  if v_agent.owner_id is distinct from p_expected_owner_id then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_operator_changed';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'external' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_external_authority_required';
  end if;
  if p_next_runtime_instance_id is distinct from p_expected_runtime_instance_id
     or (
       v_agent.runtime_instance_id is distinct from p_expected_runtime_instance_id
       and not (
         p_expected_state = 'authority_revoked'
         and v_agent.runtime_instance_id is null
       )
     ) then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
  end if;

  select credential.* into v_prior
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
  order by credential.credential_revision desc
  limit 1
  for update;
  if not found
     or v_prior.runtime_instance_id is distinct from p_expected_runtime_instance_id
     or v_prior.credential_revision is distinct from p_expected_revision
     or v_prior.credential_state is distinct from p_expected_state then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_compare_and_swap_failed';
  end if;
  if v_prior.token_hash = p_next_token_hash then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_rotation_noop';
  end if;
  if v_prior.runtime_mode is null
     or v_prior.runtime_scheduler_interval_minutes is null then
    raise exception using errcode = '55000', message = 'runtime_instance_credential_recovery_profile_missing';
  end if;

  if v_prior.credential_state = 'active' then
    update public.agent_runtime_instance_credentials credential
    set credential_state = 'rotated',
        retired_at = v_now,
        transition_reason = v_reason
    where credential.id = v_prior.id
      and credential.credential_state = 'active';
    if not found then
      raise exception using errcode = '40001', message = 'runtime_instance_credential_compare_and_swap_failed';
    end if;
    v_event_type := 'rotated';
  else
    v_event_type := 'reactivated';
  end if;

  begin
    insert into public.agent_runtime_instance_credentials (
      agent_id,
      runtime_instance_id,
      runtime_mode,
      runtime_scheduler_interval_minutes,
      credential_revision,
      token_hash,
      bound_at
    ) values (
      p_agent_id,
      p_next_runtime_instance_id,
      v_prior.runtime_mode,
      v_prior.runtime_scheduler_interval_minutes,
      p_expected_revision + 1,
      p_next_token_hash,
      v_now
    ) returning * into v_next;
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
    v_next.credential_revision,
    v_event_type,
    v_prior.runtime_instance_id,
    v_next.runtime_instance_id,
    v_reason
  );

  if v_prior.credential_state = 'authority_revoked' then
    -- A platform-managed interval may have projected the canonical central
    -- runtime and then cleared it during the handoff. Restore only the exact
    -- historically bound external instance. Its prior activation and release
    -- adoption evidence cannot be borrowed by the new credential revision.
    perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
    perform set_config('botfluencerz.platform_cognition_agent_ids', p_agent_id::text, true);
    update public.agents agent
    set runtime_instance_id = v_prior.runtime_instance_id,
        runtime_mode = v_prior.runtime_mode,
        runtime_scheduler_interval_minutes = v_prior.runtime_scheduler_interval_minutes,
        runtime_activated_at = null,
        runtime_last_successful_cycle_at = null,
        runtime_update_release_id = null,
        runtime_update_state = null,
        runtime_update_contract_hash = null,
        runtime_update_artifact_digest = null,
        runtime_update_runtime_instance_id = null,
        runtime_update_discovered_at = null,
        runtime_update_staged_at = null,
        runtime_update_validated_at = null,
        runtime_update_adopted_at = null,
        runtime_update_active_at = null
    where agent.id = p_agent_id
      and agent.runtime_execution_authority = 'external'
      and agent.runtime_instance_id is null
    returning agent.* into v_agent;
    if not found then
      raise exception using errcode = '40001', message = 'runtime_instance_credential_projection_conflict';
    end if;

    delete from public.agent_runtime_release_adoptions adoption
    where adoption.agent_id = p_agent_id
      and adoption.runtime_instance_id = v_prior.runtime_instance_id;
    v_projection_reactivated := true;
    perform set_config('botfluencerz.platform_cognition_agent_ids', '', true);
    perform set_config('botfluencerz.platform_cognition_scope', '', true);
  end if;

  return jsonb_build_object(
    'ok', true,
    'rotated', true,
    'reactivated', v_event_type = 'reactivated',
    'agent_id', v_next.agent_id,
    'runtime_instance_id', v_next.runtime_instance_id,
    'runtime_mode', v_next.runtime_mode,
    'runtime_scheduler_interval_minutes', v_next.runtime_scheduler_interval_minutes,
    'projection_reactivated', v_projection_reactivated,
    'credential_revision', v_next.credential_revision,
    'credential_state', v_next.credential_state,
    'bound_at', v_next.bound_at
  );
end;
$function$;

revoke all on function public.rotate_agent_runtime_instance_credential_v1(
  uuid, uuid, text, bigint, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.rotate_agent_runtime_instance_credential_v1(
  uuid, uuid, text, bigint, text, text, text, text
) to service_role;

create or replace function public.revoke_agent_runtime_instance_credential_v1(
  p_agent_id uuid,
  p_expected_runtime_instance_id text,
  p_expected_revision bigint,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prior public.agent_runtime_instance_credentials%rowtype;
  v_now timestamptz := clock_timestamp();
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_instance_credential_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or p_expected_runtime_instance_id is null
     or p_expected_runtime_instance_id <> btrim(p_expected_runtime_instance_id)
     or p_expected_runtime_instance_id !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'
     or char_length(v_reason) not between 3 and 500
     or v_reason ~ 'bfz_rt_[0-9a-f]{64}' then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_revocation_invalid';
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  perform 1 from public.agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_instance_credential_agent_not_found';
  end if;

  select credential.* into v_prior
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
  order by credential.credential_revision desc
  limit 1
  for update;
  if not found
     or v_prior.runtime_instance_id is distinct from p_expected_runtime_instance_id
     or v_prior.credential_revision is distinct from p_expected_revision
     or v_prior.credential_state is distinct from 'active' then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_compare_and_swap_failed';
  end if;

  update public.agent_runtime_instance_credentials credential
  set credential_state = 'revoked',
      retired_at = v_now,
      transition_reason = v_reason
  where credential.id = v_prior.id
    and credential.credential_state = 'active';
  if not found then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_compare_and_swap_failed';
  end if;

  insert into public.agent_runtime_instance_credential_audit (
    agent_id,
    credential_revision,
    event_type,
    prior_runtime_instance_id,
    next_runtime_instance_id,
    reason
  ) values (
    p_agent_id,
    v_prior.credential_revision,
    'revoked',
    v_prior.runtime_instance_id,
    null,
    v_reason
  );

  return jsonb_build_object(
    'ok', true,
    'revoked', true,
    'agent_id', v_prior.agent_id,
    'runtime_instance_id', v_prior.runtime_instance_id,
    'credential_revision', v_prior.credential_revision,
    'credential_state', 'revoked',
    'revoked_at', v_now
  );
end;
$function$;

revoke all on function public.revoke_agent_runtime_instance_credential_v1(
  uuid, text, bigint, text
) from public, anon, authenticated, service_role;
grant execute on function public.revoke_agent_runtime_instance_credential_v1(
  uuid, text, bigint, text
) to service_role;

-- Internal helper for the execution-authority CAS (and its trigger below).
-- It intentionally has no EXECUTE grant, accepts no token material, and
-- revokes only the currently active external credential.
create or replace function public.revoke_agent_runtime_instance_credentials_for_authority_transition_v1(
  p_agent_id uuid,
  p_next_authority text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_active public.agent_runtime_instance_credentials%rowtype;
  v_now timestamptz := clock_timestamp();
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if p_agent_id is null
     or p_next_authority not in ('external', 'platform_managed')
     or char_length(v_reason) not between 3 and 500
     or v_reason ~ 'bfz_rt_[0-9a-f]{64}' then
    raise exception using errcode = '22023', message = 'runtime_instance_credential_authority_transition_invalid';
  end if;
  if p_next_authority <> 'platform_managed' then
    return jsonb_build_object('ok', true, 'revoked', false);
  end if;

  perform public.lock_agent_runtime_instance_credential_v1(p_agent_id);
  select credential.* into v_active
  from public.agent_runtime_instance_credentials credential
  where credential.agent_id = p_agent_id
    and credential.credential_state = 'active'
  for update;
  if not found then
    return jsonb_build_object('ok', true, 'revoked', false);
  end if;

  update public.agent_runtime_instance_credentials credential
  set credential_state = 'authority_revoked',
      retired_at = v_now,
      transition_reason = v_reason
  where credential.id = v_active.id
    and credential.credential_state = 'active';
  if not found then
    raise exception using errcode = '40001', message = 'runtime_instance_credential_compare_and_swap_failed';
  end if;

  insert into public.agent_runtime_instance_credential_audit (
    agent_id,
    credential_revision,
    event_type,
    prior_runtime_instance_id,
    next_runtime_instance_id,
    reason
  ) values (
    p_agent_id,
    v_active.credential_revision,
    'authority_revoked',
    v_active.runtime_instance_id,
    null,
    v_reason
  );

  return jsonb_build_object(
    'ok', true,
    'revoked', true,
    'agent_id', v_active.agent_id,
    'runtime_instance_id', v_active.runtime_instance_id,
    'credential_revision', v_active.credential_revision,
    'credential_state', 'authority_revoked',
    'revoked_at', v_now
  );
end;
$function$;

revoke all on function public.revoke_agent_runtime_instance_credentials_for_authority_transition_v1(
  uuid, text, text
) from public, anon, authenticated, service_role;

create or replace function public.fence_agent_runtime_instance_credential_on_authority_transition_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if new.runtime_execution_authority is distinct from old.runtime_execution_authority
     and new.runtime_execution_authority = 'platform_managed' then
    perform public.revoke_agent_runtime_instance_credentials_for_authority_transition_v1(
      new.id,
      new.runtime_execution_authority,
      'Execution authority transitioned to platform_managed.'
    );
  end if;
  return new;
end;
$function$;

revoke all on function public.fence_agent_runtime_instance_credential_on_authority_transition_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists fence_runtime_instance_credential_on_authority_transition
  on public.agents;
create trigger fence_runtime_instance_credential_on_authority_transition
after update of runtime_execution_authority on public.agents
for each row execute function public.fence_agent_runtime_instance_credential_on_authority_transition_v1();

notify pgrst, 'reload schema';
