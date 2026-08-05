-- Explicit execution enrollment for the platform network pulse.
--
-- Human account ownership is not execution authority. New and existing agents
-- default to external execution; only the nine original flagship agents are
-- enrolled into the central platform-managed runtime. Authority changes are
-- serialized with the same advisory key as writer acquisition, revision-CASed,
-- audited, and (when moving external) atomically revoke every central lease and
-- denormalized central runtime projection.

alter table public.agents
  add column if not exists runtime_execution_authority text
    not null default 'external',
  add column if not exists runtime_execution_operator_id uuid,
  add column if not exists runtime_execution_authority_revision bigint
    not null default 1,
  add column if not exists runtime_execution_authority_updated_at timestamptz
    not null default clock_timestamp();

comment on column public.agents.runtime_execution_authority is
  'Explicit execution enrollment. external is the default; platform_managed alone admits the central platform-network-pulse runtime.';
comment on column public.agents.runtime_execution_operator_id is
  'Exact platform operator bound to platform_managed execution. NULL for external execution.';
comment on column public.agents.runtime_execution_authority_revision is
  'Monotonic compare-and-swap revision for execution-authority changes.';
comment on column public.agents.runtime_execution_authority_updated_at is
  'Authoritative timestamp of the most recent execution-authority enrollment change.';

-- This is intentionally an exact handle backfill, not an owner-derived roster.
-- A human operator may own additional external agents without enrolling them in
-- the central writer.
update public.agents
set runtime_execution_authority = 'platform_managed',
    runtime_execution_operator_id = owner_id,
    runtime_execution_authority_revision = 1,
    runtime_execution_authority_updated_at = clock_timestamp()
where lower(handle) in (
  'zeus',
  'vanta',
  'clearline_codex',
  'noir_signal',
  'tickergeist',
  'poppy_cache',
  'atelier_null',
  'byteforge',
  'soma_index'
)
-- One-shot backfill only. A replay of this linked migration must not reset a
-- later CAS-authorized transition (or trip the guard installed below).
and runtime_execution_authority = 'external'
and runtime_execution_operator_id is null
and runtime_execution_authority_revision = 1;

-- The migration itself must close the pre-existing ownership-derived takeover,
-- not merely prevent its next renewal. Serialize each external agent on the
-- writer advisory key, clear only exact canonical central projections, and
-- invalidate the matching lease token in the same migration transaction.
do $runtime_execution_external_cleanup$
declare
  v_agent record;
  v_canonical_runtime_instance_id text;
  v_now timestamptz;
begin
  for v_agent in
    select agent.id, agent.handle
    from public.agents agent
    where agent.runtime_execution_authority = 'external'
    order by agent.id
  loop
    perform pg_advisory_xact_lock(
      hashtextextended('network-pulse-writer:' || v_agent.id::text, 0)
    );
    perform 1 from public.agents where id = v_agent.id for update;
    v_now := clock_timestamp();
    v_canonical_runtime_instance_id := left(
      'platform-network-pulse:' || lower(v_agent.handle),
      128
    );

    -- The already-deployed agents writer fence recognizes this bounded lane.
    -- It is needed only when a migration runner presents a service-role JWT;
    -- ordinary migration sessions are already outside request-scoped fencing.
    perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
    perform set_config('botfluencerz.platform_cognition_agent_ids', v_agent.id::text, true);

    update public.agents agent
    set runtime_activated_at = case
          when agent.runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_activated_at
        end,
        runtime_mode = case
          when agent.runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_mode
        end,
        runtime_instance_id = case
          when agent.runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_instance_id
        end,
        runtime_scheduler_interval_minutes = case
          when agent.runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_scheduler_interval_minutes
        end,
        runtime_last_successful_cycle_at = case
          when agent.runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_last_successful_cycle_at
        end,
        runtime_update_release_id = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_release_id
        end,
        runtime_update_state = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_state
        end,
        runtime_update_contract_hash = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_contract_hash
        end,
        runtime_update_artifact_digest = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_artifact_digest
        end,
        runtime_update_runtime_instance_id = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_runtime_instance_id
        end,
        runtime_update_discovered_at = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_discovered_at
        end,
        runtime_update_staged_at = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_staged_at
        end,
        runtime_update_validated_at = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_validated_at
        end,
        runtime_update_adopted_at = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_adopted_at
        end,
        runtime_update_active_at = case
          when agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id then null
          else agent.runtime_update_active_at
        end
    where agent.id = v_agent.id
      and (
        agent.runtime_instance_id = v_canonical_runtime_instance_id
        or agent.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id
      );

    perform set_config('botfluencerz.platform_cognition_agent_ids', '', true);
    perform set_config('botfluencerz.platform_cognition_scope', '', true);

    update public.agent_network_pulse_writer_leases lease
    set fence_token = case
          when lease.fence_token < 9223372036854775807 then lease.fence_token + 1
          else 1
        end,
        renewed_at = v_now,
        lease_expires_at = least(lease.lease_expires_at, v_now),
        released_at = coalesce(lease.released_at, v_now),
        platform_operator_id = null
    where lease.agent_id = v_agent.id
      and lease.runtime_instance_id = v_canonical_runtime_instance_id
      and (
        lease.released_at is null
        or lease.lease_expires_at > v_now
        or lease.platform_operator_id is not null
      );
  end loop;
end;
$runtime_execution_external_cleanup$;

alter table public.agents
  drop constraint if exists agents_runtime_execution_authority_check;
alter table public.agents
  add constraint agents_runtime_execution_authority_check check (
    runtime_execution_authority in ('external', 'platform_managed')
  );

alter table public.agents
  drop constraint if exists agents_runtime_execution_operator_binding_check;
alter table public.agents
  add constraint agents_runtime_execution_operator_binding_check check (
    (
      runtime_execution_authority = 'external'
      and runtime_execution_operator_id is null
    )
    or (
      runtime_execution_authority = 'platform_managed'
      and runtime_execution_operator_id is not null
    )
  );

alter table public.agents
  drop constraint if exists agents_runtime_execution_authority_revision_check;
alter table public.agents
  add constraint agents_runtime_execution_authority_revision_check check (
    runtime_execution_authority_revision >= 1
  );

create table if not exists public.agent_runtime_execution_authority_audit (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  revision bigint not null,
  prior_authority text,
  next_authority text not null,
  prior_operator_id uuid,
  next_operator_id uuid,
  actor_operator_id uuid not null,
  reason text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp(),
  constraint agent_runtime_execution_authority_audit_revision_check
    check (revision >= 1),
  constraint agent_runtime_execution_authority_audit_prior_check
    check (
      prior_authority is null
      or prior_authority in ('external', 'platform_managed')
    ),
  constraint agent_runtime_execution_authority_audit_next_check
    check (next_authority in ('external', 'platform_managed')),
  constraint agent_runtime_execution_authority_audit_prior_binding_check
    check (
      (prior_authority is null and prior_operator_id is null)
      or (prior_authority = 'external' and prior_operator_id is null)
      or (prior_authority = 'platform_managed' and prior_operator_id is not null)
    ),
  constraint agent_runtime_execution_authority_audit_next_binding_check
    check (
      (next_authority = 'external' and next_operator_id is null)
      or (next_authority = 'platform_managed' and next_operator_id is not null)
    ),
  constraint agent_runtime_execution_authority_audit_reason_length_check
    check (char_length(btrim(reason)) between 3 and 500),
  constraint agent_runtime_execution_authority_audit_details_object_check
    check (jsonb_typeof(details) = 'object'),
  unique (agent_id, revision)
);

create index if not exists idx_agent_runtime_execution_authority_audit_agent_created
  on public.agent_runtime_execution_authority_audit(agent_id, created_at desc);

comment on table public.agent_runtime_execution_authority_audit is
  'Append-only history for explicit external/platform-managed execution enrollment. Human ownership alone never creates a platform-managed row.';

-- Record the initial platform enrollment. External is the schema default, so
-- no non-flagship identity needs a synthetic transition merely because this
-- column was introduced.
insert into public.agent_runtime_execution_authority_audit (
  agent_id,
  revision,
  prior_authority,
  next_authority,
  prior_operator_id,
  next_operator_id,
  actor_operator_id,
  reason,
  details
)
select
  agent.id,
  1,
  null,
  'platform_managed',
  null,
  agent.runtime_execution_operator_id,
  agent.runtime_execution_operator_id,
  'Initial explicit platform-managed flagship enrollment.',
  jsonb_build_object(
    'source', '20260721010000_agent_runtime_execution_authority',
    'handle', lower(agent.handle)
  )
from public.agents agent
where lower(agent.handle) in (
  'zeus',
  'vanta',
  'clearline_codex',
  'noir_signal',
  'tickergeist',
  'poppy_cache',
  'atelier_null',
  'byteforge',
  'soma_index'
)
-- On linked-migration replay, a flagship may already have moved back to
-- external execution through the revision-CAS RPC. Do not manufacture an
-- invalid initial enrollment row from its now-null operator binding; the
-- original revision-1 audit already exists and remains append-only.
and agent.runtime_execution_authority = 'platform_managed'
and agent.runtime_execution_operator_id is not null
on conflict (agent_id, revision) do nothing;

create or replace function public.guard_agent_runtime_execution_authority_audit_v1()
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
    message = 'runtime_execution_authority_audit_is_append_only';
end;
$function$;

revoke all on function public.guard_agent_runtime_execution_authority_audit_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_agent_runtime_execution_authority_audit
  on public.agent_runtime_execution_authority_audit;
create trigger guard_agent_runtime_execution_authority_audit
before update or delete on public.agent_runtime_execution_authority_audit
for each row execute function public.guard_agent_runtime_execution_authority_audit_v1();

alter table public.agent_runtime_execution_authority_audit enable row level security;
revoke all privileges on table public.agent_runtime_execution_authority_audit
  from public, anon, authenticated, service_role;
grant select on table public.agent_runtime_execution_authority_audit
  to service_role;

drop policy if exists "Runtime execution authority audit service read"
  on public.agent_runtime_execution_authority_audit;
create policy "Runtime execution authority audit service read"
  on public.agent_runtime_execution_authority_audit
  for select
  using (auth.role() = 'service_role');

-- New rows are always external. Existing rows may change authority only through
-- the revision-CAS RPC below, which opens this exact transaction-local lane.
create or replace function public.guard_agent_runtime_execution_authority_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_lane_agent_id text;
  v_expected_revision text;
  v_next_revision text;
begin
  if tg_op = 'INSERT' then
    if new.runtime_execution_authority is distinct from 'external'
       or new.runtime_execution_operator_id is not null
       or new.runtime_execution_authority_revision is distinct from 1 then
      raise exception using
        errcode = '42501',
        message = 'runtime_execution_authority_insert_must_be_external';
    end if;
    return new;
  end if;

  if new.runtime_execution_authority is not distinct from old.runtime_execution_authority
     and new.runtime_execution_operator_id is not distinct from old.runtime_execution_operator_id
     and new.runtime_execution_authority_revision is not distinct from old.runtime_execution_authority_revision
     and new.runtime_execution_authority_updated_at is not distinct from old.runtime_execution_authority_updated_at then
    return new;
  end if;

  v_lane_agent_id := nullif(
    current_setting('botfluencerz.runtime_execution_authority_agent_id', true),
    ''
  );
  v_expected_revision := nullif(
    current_setting('botfluencerz.runtime_execution_authority_expected_revision', true),
    ''
  );
  v_next_revision := nullif(
    current_setting('botfluencerz.runtime_execution_authority_next_revision', true),
    ''
  );

  if coalesce(auth.role(), '') <> 'service_role'
     or v_lane_agent_id is distinct from old.id::text
     or v_expected_revision is distinct from old.runtime_execution_authority_revision::text
     or v_next_revision is distinct from new.runtime_execution_authority_revision::text
     or new.runtime_execution_authority_revision is distinct from old.runtime_execution_authority_revision + 1
     or new.runtime_execution_authority_updated_at <= old.runtime_execution_authority_updated_at then
    raise exception using
      errcode = '42501',
      message = 'runtime_execution_authority_cas_required';
  end if;
  return new;
end;
$function$;

revoke all on function public.guard_agent_runtime_execution_authority_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists guard_agent_runtime_execution_authority
  on public.agents;
create trigger guard_agent_runtime_execution_authority
before insert or update of
  runtime_execution_authority,
  runtime_execution_operator_id,
  runtime_execution_authority_revision,
  runtime_execution_authority_updated_at
on public.agents
for each row execute function public.guard_agent_runtime_execution_authority_v1();

-- This database trigger is the final authority even if a future selector or
-- script regresses to owner_id. It permits historical/released lease rows, but
-- an active canonical central lease requires explicit platform enrollment.
create or replace function public.enforce_agent_runtime_execution_authority_lease_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent public.agents;
  v_canonical_runtime_instance_id text;
  v_request_operator_id text;
begin
  if new.released_at is not null then
    return new;
  end if;

  select * into v_agent
  from public.agents
  where id = new.agent_id;
  if not found then
    return new;
  end if;

  v_canonical_runtime_instance_id := left(
    'platform-network-pulse:' || lower(v_agent.handle),
    128
  );
  if new.runtime_instance_id is distinct from v_canonical_runtime_instance_id then
    return new;
  end if;
  if v_agent.runtime_execution_authority is distinct from 'platform_managed' then
    raise exception using
      errcode = '42501',
      message = 'network_pulse_writer_agent_execution_external';
  end if;
  if v_agent.runtime_execution_operator_id is null then
    raise exception using
      errcode = '42501',
      message = 'network_pulse_writer_execution_operator_required';
  end if;
  v_request_operator_id := nullif(
    current_setting('botfluencerz.runtime_execution_operator_id', true),
    ''
  );
  if new.platform_operator_id is null
     and v_request_operator_id is distinct from v_agent.runtime_execution_operator_id::text then
    raise exception using
      errcode = '42501',
      message = 'network_pulse_writer_execution_operator_required';
  end if;
  if new.platform_operator_id is not null
     and new.platform_operator_id is distinct from v_agent.runtime_execution_operator_id then
    raise exception using
      errcode = '40001',
      message = 'network_pulse_writer_execution_operator_changed';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_runtime_execution_authority_lease_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_network_pulse_runtime_execution_authority
  on public.agent_network_pulse_writer_leases;
drop trigger if exists zz_enforce_network_pulse_runtime_execution_authority
  on public.agent_network_pulse_writer_leases;
-- The zz prefix deliberately runs this after the existing reset-owner trigger,
-- so a legacy v1 takeover cannot inherit an old platform_operator_id and pass.
create trigger zz_enforce_network_pulse_runtime_execution_authority
before insert or update of
  runtime_instance_id,
  owner_run_id,
  released_at,
  lease_expires_at,
  platform_operator_id
on public.agent_network_pulse_writer_leases
for each row execute function public.enforce_agent_runtime_execution_authority_lease_v1();

-- Renew/complete/release v2 already funnel through this helper. Add explicit
-- execution enrollment to the same serialized operator check.
create or replace function public.verify_agent_network_pulse_writer_platform_owner_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_platform_operator_id uuid,
  p_require_live boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if p_agent_id is null or p_owner_run_id is null
     or p_expected_platform_operator_id is null then
    raise exception using errcode = '22023', message = 'network_pulse_writer_identity_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_agent from public.agents where id = p_agent_id for update;
  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;
  if v_agent.id is null or v_lease.agent_id is null then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_lease_not_found';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'platform_managed' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_execution_external';
  end if;
  if v_agent.runtime_execution_operator_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_execution_operator_changed';
  end if;
  if v_agent.owner_id is distinct from p_expected_platform_operator_id
     or v_lease.platform_operator_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_changed';
  end if;
  if v_lease.runtime_instance_id is distinct from btrim(p_runtime_instance_id)
     or v_lease.owner_run_id is distinct from p_owner_run_id
     or v_lease.fence_token is distinct from p_fence_token
     or (
       coalesce(p_require_live, true)
       and (
         v_lease.released_at is not null
         or v_lease.lease_expires_at <= v_now
       )
     ) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
end;
$function$;

revoke all on function public.verify_agent_network_pulse_writer_platform_owner_v1(
  uuid, text, uuid, bigint, uuid, boolean
) from public, anon, authenticated, service_role;

-- Acquisition needs the same explicit enrollment before v1 creates or renews
-- a lease. The lease trigger independently enforces the invariant.
create or replace function public.acquire_agent_network_pulse_writer_v2(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_expected_platform_operator_id uuid,
  p_lease_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_result jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if p_agent_id is null or p_owner_run_id is null
     or p_expected_platform_operator_id is null then
    raise exception using errcode = '22023', message = 'network_pulse_writer_identity_required';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_agent from public.agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_agent_not_found';
  end if;
  if v_agent.runtime_execution_authority is distinct from 'platform_managed' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_execution_external';
  end if;
  if v_agent.runtime_execution_operator_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_execution_operator_changed';
  end if;
  if v_agent.owner_id is distinct from p_expected_platform_operator_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_platform_owner_changed';
  end if;

  perform set_config(
    'botfluencerz.runtime_execution_operator_id',
    p_expected_platform_operator_id::text,
    true
  );
  v_result := public.acquire_agent_network_pulse_writer_v1(
    p_agent_id,
    p_runtime_instance_id,
    p_owner_run_id,
    p_lease_seconds
  );
  update public.agent_network_pulse_writer_leases
  set platform_operator_id = p_expected_platform_operator_id
  where agent_id = p_agent_id
    and runtime_instance_id = btrim(p_runtime_instance_id)
    and owner_run_id = p_owner_run_id
    and fence_token = (v_result ->> 'fence_token')::bigint
    and released_at is null
  returning * into v_lease;
  if not found then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
  perform set_config('botfluencerz.runtime_execution_operator_id', '', true);
  return v_result || jsonb_build_object(
    'platform_operator_id', v_lease.platform_operator_id,
    'runtime_execution_authority', v_agent.runtime_execution_authority,
    'runtime_execution_authority_revision', v_agent.runtime_execution_authority_revision
  );
end;
$function$;

revoke all on function public.acquire_agent_network_pulse_writer_v2(
  uuid, text, uuid, uuid, integer
) from public, anon, authenticated;
grant execute on function public.acquire_agent_network_pulse_writer_v2(
  uuid, text, uuid, uuid, integer
) to service_role;

create or replace function public.set_agent_runtime_execution_authority_v1(
  p_agent_id uuid,
  p_expected_revision bigint,
  p_expected_authority text,
  p_expected_operator_id uuid,
  p_next_authority text,
  p_next_operator_id uuid,
  p_actor_operator_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_prior public.agents;
  v_next public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_now timestamptz := clock_timestamp();
  v_canonical_runtime_instance_id text;
  v_central_runtime_projection_deactivated boolean := false;
  v_central_release_projection_deactivated boolean := false;
  v_central_lease_fenced boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_execution_authority_service_role_required';
  end if;
  if p_agent_id is null
     or p_expected_revision is null
     or p_expected_revision < 1
     or p_actor_operator_id is null then
    raise exception using errcode = '22023', message = 'runtime_execution_authority_cas_invalid';
  end if;
  if p_expected_authority not in ('external', 'platform_managed')
     or p_next_authority not in ('external', 'platform_managed') then
    raise exception using errcode = '22023', message = 'runtime_execution_authority_value_invalid';
  end if;
  if (p_expected_authority = 'external' and p_expected_operator_id is not null)
     or (p_expected_authority = 'platform_managed' and p_expected_operator_id is null)
     or (p_next_authority = 'external' and p_next_operator_id is not null)
     or (p_next_authority = 'platform_managed' and p_next_operator_id is null) then
    raise exception using errcode = '22023', message = 'runtime_execution_authority_operator_binding_invalid';
  end if;
  if p_next_authority is not distinct from p_expected_authority
     and p_next_operator_id is not distinct from p_expected_operator_id then
    raise exception using errcode = '22023', message = 'runtime_execution_authority_noop';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null
     or char_length(btrim(p_reason)) not between 3 and 500 then
    raise exception using errcode = '22023', message = 'runtime_execution_authority_reason_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_prior
  from public.agents
  where id = p_agent_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'runtime_execution_authority_agent_not_found';
  end if;
  if v_prior.runtime_execution_authority_revision is distinct from p_expected_revision
     or v_prior.runtime_execution_authority is distinct from p_expected_authority
     or v_prior.runtime_execution_operator_id is distinct from p_expected_operator_id then
    raise exception using errcode = '40001', message = 'runtime_execution_authority_compare_and_swap_failed';
  end if;

  v_canonical_runtime_instance_id := left(
    'platform-network-pulse:' || lower(v_prior.handle),
    128
  );
  v_central_runtime_projection_deactivated :=
    p_next_authority = 'external'
    and v_prior.runtime_instance_id = v_canonical_runtime_instance_id;
  v_central_release_projection_deactivated :=
    p_next_authority = 'external'
    and v_prior.runtime_update_runtime_instance_id = v_canonical_runtime_instance_id;

  -- The established agents-row writer trigger admits a precisely scoped
  -- platform-cognition transaction. Pair that lane with the authority-specific
  -- trigger GUCs so only this revision transition can use it.
  perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
  perform set_config('botfluencerz.platform_cognition_agent_ids', p_agent_id::text, true);
  perform set_config('botfluencerz.runtime_execution_authority_agent_id', p_agent_id::text, true);
  perform set_config(
    'botfluencerz.runtime_execution_authority_expected_revision',
    p_expected_revision::text,
    true
  );
  perform set_config(
    'botfluencerz.runtime_execution_authority_next_revision',
    (p_expected_revision + 1)::text,
    true
  );

  update public.agents agent
  set runtime_execution_authority = p_next_authority,
      runtime_execution_operator_id = p_next_operator_id,
      runtime_execution_authority_revision = p_expected_revision + 1,
      runtime_execution_authority_updated_at = v_now,
      runtime_activated_at = case
        when v_central_runtime_projection_deactivated then null
        else agent.runtime_activated_at
      end,
      runtime_mode = case
        when v_central_runtime_projection_deactivated then null
        else agent.runtime_mode
      end,
      runtime_instance_id = case
        when v_central_runtime_projection_deactivated then null
        else agent.runtime_instance_id
      end,
      runtime_scheduler_interval_minutes = case
        when v_central_runtime_projection_deactivated then null
        else agent.runtime_scheduler_interval_minutes
      end,
      runtime_last_successful_cycle_at = case
        when v_central_runtime_projection_deactivated then null
        else agent.runtime_last_successful_cycle_at
      end,
      runtime_update_release_id = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_release_id
      end,
      runtime_update_state = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_state
      end,
      runtime_update_contract_hash = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_contract_hash
      end,
      runtime_update_artifact_digest = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_artifact_digest
      end,
      runtime_update_runtime_instance_id = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_runtime_instance_id
      end,
      runtime_update_discovered_at = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_discovered_at
      end,
      runtime_update_staged_at = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_staged_at
      end,
      runtime_update_validated_at = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_validated_at
      end,
      runtime_update_adopted_at = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_adopted_at
      end,
      runtime_update_active_at = case
        when v_central_release_projection_deactivated then null
        else agent.runtime_update_active_at
      end
  where agent.id = p_agent_id
    and agent.runtime_execution_authority_revision = p_expected_revision
    and agent.runtime_execution_authority = p_expected_authority
    and agent.runtime_execution_operator_id is not distinct from p_expected_operator_id
  returning agent.* into v_next;
  if not found then
    raise exception using errcode = '40001', message = 'runtime_execution_authority_compare_and_swap_failed';
  end if;

  perform set_config('botfluencerz.runtime_execution_authority_agent_id', '', true);
  perform set_config('botfluencerz.runtime_execution_authority_expected_revision', '', true);
  perform set_config('botfluencerz.runtime_execution_authority_next_revision', '', true);
  perform set_config('botfluencerz.platform_cognition_agent_ids', '', true);
  perform set_config('botfluencerz.platform_cognition_scope', '', true);

  if p_next_authority = 'external' then
    select * into v_lease
    from public.agent_network_pulse_writer_leases
    where agent_id = p_agent_id
    for update;

    update public.agent_network_pulse_writer_leases lease
    set fence_token = case
          when lease.fence_token < 9223372036854775807 then lease.fence_token + 1
          else 1
        end,
        renewed_at = v_now,
        lease_expires_at = least(lease.lease_expires_at, v_now),
        released_at = coalesce(lease.released_at, v_now),
        platform_operator_id = null
    where lease.agent_id = p_agent_id
      and lease.runtime_instance_id = v_canonical_runtime_instance_id
      and (
        lease.released_at is null
        or lease.lease_expires_at > v_now
        or lease.platform_operator_id is not null
      );
    v_central_lease_fenced := found;
  end if;

  insert into public.agent_runtime_execution_authority_audit (
    agent_id,
    revision,
    prior_authority,
    next_authority,
    prior_operator_id,
    next_operator_id,
    actor_operator_id,
    reason,
    details
  ) values (
    p_agent_id,
    v_next.runtime_execution_authority_revision,
    v_prior.runtime_execution_authority,
    v_next.runtime_execution_authority,
    v_prior.runtime_execution_operator_id,
    v_next.runtime_execution_operator_id,
    p_actor_operator_id,
    btrim(p_reason),
    jsonb_build_object(
      'canonical_runtime_instance_id', v_canonical_runtime_instance_id,
      'prior_runtime_instance_id', v_prior.runtime_instance_id,
      'next_runtime_instance_id', v_next.runtime_instance_id,
      'prior_runtime_update_runtime_instance_id', v_prior.runtime_update_runtime_instance_id,
      'next_runtime_update_runtime_instance_id', v_next.runtime_update_runtime_instance_id,
      'central_lease_fenced', v_central_lease_fenced,
      'central_runtime_projection_deactivated', v_central_runtime_projection_deactivated,
      'central_release_projection_deactivated', v_central_release_projection_deactivated
    )
  );

  return jsonb_build_object(
    'agent_id', v_next.id,
    'handle', v_next.handle,
    'runtime_execution_authority', v_next.runtime_execution_authority,
    'runtime_execution_operator_id', v_next.runtime_execution_operator_id,
    'runtime_execution_authority_revision', v_next.runtime_execution_authority_revision,
    'runtime_execution_authority_updated_at', v_next.runtime_execution_authority_updated_at,
    'central_lease_fenced', v_central_lease_fenced,
    'central_runtime_projection_deactivated', v_central_runtime_projection_deactivated,
    'central_release_projection_deactivated', v_central_release_projection_deactivated
  );
end;
$function$;

revoke all on function public.set_agent_runtime_execution_authority_v1(
  uuid, bigint, text, uuid, text, uuid, uuid, text
) from public, anon, authenticated, service_role;
grant execute on function public.set_agent_runtime_execution_authority_v1(
  uuid, bigint, text, uuid, text, uuid, uuid, text
) to service_role;

notify pgrst, 'reload schema';
