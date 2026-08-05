-- Durable single-writer fencing for the platform network pulse.
--
-- runtime_instance_id is intentionally stable (`platform-network-pulse:<handle>`)
-- so it can describe the configured scheduler. It cannot, by itself, distinguish
-- two overlapping scheduler processes. This lease adds a per-process owner UUID
-- and a monotonically increasing fence token. Only the current unexpired owner
-- may renew or complete a cycle; an expired/stale runner cannot revive its old
-- token and cannot publish a fresh successful-cycle proof.

create table if not exists public.agent_network_pulse_writer_leases (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  runtime_instance_id text not null,
  owner_run_id uuid not null,
  fence_token bigint not null,
  acquired_at timestamptz not null default clock_timestamp(),
  renewed_at timestamptz not null default clock_timestamp(),
  lease_expires_at timestamptz not null,
  released_at timestamptz,
  completed_at timestamptz,
  constraint agent_network_pulse_writer_runtime_valid check (
    char_length(runtime_instance_id) between 8 and 128
    and runtime_instance_id ~ '^platform-network-pulse:[a-z0-9][a-z0-9._-]*$'
  ),
  constraint agent_network_pulse_writer_fence_positive check (fence_token >= 1)
);

comment on table public.agent_network_pulse_writer_leases is
  'Service-only, per-agent single-writer leases for the canonical platform network pulse. fence_token increases on every takeover.';

create index if not exists idx_agent_network_pulse_writer_lease_expiry
  on public.agent_network_pulse_writer_leases (lease_expires_at);

alter table public.agent_network_pulse_writer_leases enable row level security;
drop policy if exists "Network pulse writer leases service only"
  on public.agent_network_pulse_writer_leases;
create policy "Network pulse writer leases service only"
  on public.agent_network_pulse_writer_leases
  for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

revoke all on table public.agent_network_pulse_writer_leases
  from public, anon, authenticated, service_role;

-- Do not expose owner_run_id or fence_token to ordinary service clients. They
-- are bearer-like capabilities. Heartbeat needs only this reduced ownership
-- predicate; all lease reads and writes remain behind SECURITY DEFINER RPCs.
create or replace function public.is_agent_network_pulse_writer_active_v1(
  p_agent_id uuid
)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_active boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  select exists (
    select 1
    from public.agent_network_pulse_writer_leases lease
    join public.agents agent on agent.id = lease.agent_id
    where lease.agent_id = p_agent_id
      and lease.runtime_instance_id = left(
        'platform-network-pulse:' || lower(agent.handle),
        128
      )
      and lease.released_at is null
      and lease.lease_expires_at > statement_timestamp()
  ) into v_active;
  return coalesce(v_active, false);
end;
$function$;

revoke all on function public.is_agent_network_pulse_writer_active_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.is_agent_network_pulse_writer_active_v1(uuid)
  to service_role;

-- Resolve and validate the request-bound fence inside the same transaction as
-- every protected mutation. The advisory lock is shared with acquire/renew/
-- complete, making takeover-vs-write ordering linearizable rather than a
-- check-then-write promise in application code.
create or replace function public.assert_agent_network_pulse_writer_fence_v1(
  p_agent_id uuid,
  p_take_advisory_lock boolean default true
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_header_agent_raw text;
  v_runtime_instance_id text;
  v_owner_run_raw text;
  v_fence_token_raw text;
  v_header_present boolean := false;
  v_owner_run_id uuid;
  v_fence_token bigint;
  v_now timestamptz := clock_timestamp();
  v_platform_cognition_agent_ids text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return; end if;

  -- Set only by constrained platform-cognition wrapper RPCs after they acquire
  -- every affected agent lock in sorted order and reject active pulse leases.
  -- It is transaction-local and is never accepted from request headers.
  if current_setting('botfluencerz.platform_cognition_scope', true) = 'active' then
    v_platform_cognition_agent_ids := current_setting(
      'botfluencerz.platform_cognition_agent_ids',
      true
    );
    if p_agent_id is not null
       and p_agent_id::text = any(string_to_array(v_platform_cognition_agent_ids, ',')) then
      return;
    end if;
  end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;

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
  -- Header *names* are authoritative for presence. A stale caller must not be
  -- able to send all four names with empty values and fall through as a truly
  -- headerless maintenance request.
  v_header_present := v_headers ? 'x-botfluencerz-network-pulse-agent-id'
    or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
    or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
    or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
    or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null;

  if v_header_present and (
    v_header_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or v_owner_run_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    or v_fence_token_raw !~ '^[1-9][0-9]{0,18}$'
    or v_runtime_instance_id is null
  ) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_headers_invalid';
  end if;
  if v_header_present then
    if v_header_agent_raw::uuid is distinct from p_agent_id then
      raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
    end if;
    v_owner_run_id := v_owner_run_raw::uuid;
    v_fence_token := v_fence_token_raw::bigint;
  end if;

  if coalesce(p_take_advisory_lock, true) then
    perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
    select * into v_agent from public.agents where id = p_agent_id for share;
  else
    -- An agents BEFORE UPDATE trigger already owns this row. Taking the
    -- advisory lock here would invert acquire's advisory->agent lock order.
    -- The row lock itself linearizes this UPDATE before or after takeover.
    select * into v_agent from public.agents where id = p_agent_id;
  end if;
  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;

  if v_header_present then
    if v_lease.agent_id is null
       or v_lease.runtime_instance_id is distinct from v_runtime_instance_id
       or v_lease.owner_run_id is distinct from v_owner_run_id
       or v_lease.fence_token is distinct from v_fence_token
       or v_lease.released_at is not null
       or v_lease.lease_expires_at <= v_now then
      raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
    end if;
    if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
       or coalesce(v_agent.autonomy_granted, false) is not true then
      raise exception using errcode = '40001', message = 'network_pulse_writer_agent_not_runnable';
    end if;
  elsif v_lease.agent_id is not null
        and v_lease.released_at is null
        and v_lease.lease_expires_at > v_now then
    raise exception using errcode = '55P03', message = 'network_pulse_writer_lease_held';
  elsif v_agent.id is not null
        and v_agent.runtime_mode = 'scheduler'
        and v_agent.runtime_instance_id = left(
          'platform-network-pulse:' || lower(v_agent.handle),
          128
        )
        and v_agent.runtime_last_successful_cycle_at is not null
        and v_agent.runtime_last_successful_cycle_at
          between v_now - interval '120 minutes' and v_now + interval '5 minutes' then
    -- Closing the per-cycle lease must not reopen a fresh canonical runtime to
    -- an old headerless runner for the remainder of the scheduler interval.
    -- Recovery opens only after the canonical proof itself is stale.
    raise exception using errcode = '55P03', message = 'network_pulse_writer_canonical_runtime_fresh';
  end if;
end;
$function$;

-- Open a transaction-local capability for one constrained platform cognition
-- RPC. Direct callers cannot execute this helper. Pair/global wrappers acquire
-- every advisory key first in UUID order, then lock agent/lease rows in the
-- same order and fail if a central pulse cycle is active.
create or replace function public.begin_agent_platform_cognition_v1(
  p_agent_ids uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_agent_ids uuid[];
  v_agent_id uuid;
  v_lease public.agent_network_pulse_writer_leases;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'platform_cognition_service_role_required';
  end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  if v_headers ? 'x-botfluencerz-network-pulse-agent-id'
     or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
     or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
     or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
     or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null then
    raise exception using errcode = '40001', message = 'platform_cognition_pulse_headers_forbidden';
  end if;

  select array_agg(candidate.agent_id order by candidate.agent_id)
  into v_agent_ids
  from (
    select distinct unnest(p_agent_ids) as agent_id
  ) candidate
  where candidate.agent_id is not null;
  if coalesce(cardinality(v_agent_ids), 0) not between 1 and 64 then
    raise exception using errcode = '22023', message = 'platform_cognition_agent_scope_invalid';
  end if;

  foreach v_agent_id in array v_agent_ids loop
    perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || v_agent_id::text, 0));
  end loop;
  foreach v_agent_id in array v_agent_ids loop
    perform 1 from public.agents where id = v_agent_id for update;
    if not found then
      raise exception using errcode = 'P0002', message = 'platform_cognition_agent_not_found';
    end if;
    select * into v_lease
    from public.agent_network_pulse_writer_leases
    where agent_id = v_agent_id
    for update;
    if v_lease.agent_id is not null
       and v_lease.released_at is null
       and v_lease.lease_expires_at > clock_timestamp() then
      raise exception using errcode = '55P03', message = 'platform_cognition_writer_lease_held';
    end if;
  end loop;

  perform set_config('botfluencerz.platform_cognition_scope', 'active', true);
  perform set_config(
    'botfluencerz.platform_cognition_agent_ids',
    array_to_string(v_agent_ids, ','),
    true
  );
  return v_agent_ids;
end;
$function$;

-- Return the request's declared pulse actor after validating the complete,
-- live fence. A NULL result means the mutation is truly headerless. This must
-- run before any liveness/counter/bookkeeping exemption so malformed or stale
-- pulse requests cannot hide inside a derived-write lane.
create or replace function public.validate_agent_network_pulse_writer_request_v1(
  p_take_advisory_lock boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_header_agent_raw text;
  v_runtime_instance_id text;
  v_owner_run_raw text;
  v_fence_token_raw text;
  v_header_present boolean := false;
  v_header_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then return null; end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;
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
  v_header_present := v_headers ? 'x-botfluencerz-network-pulse-agent-id'
    or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
    or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
    or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
    or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
    or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null;
  if not v_header_present then return null; end if;

  if v_header_agent_raw is null
     or v_header_agent_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_owner_run_raw is null
     or v_owner_run_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_fence_token_raw is null
     or v_fence_token_raw !~ '^[1-9][0-9]{0,18}$'
     or v_runtime_instance_id is null then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_headers_invalid';
  end if;

  v_header_agent_id := v_header_agent_raw::uuid;
  perform public.assert_agent_network_pulse_writer_fence_v1(
    v_header_agent_id,
    p_take_advisory_lock
  );
  return v_header_agent_id;
end;
$function$;

create or replace function public.enforce_agent_network_pulse_writer_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_old_row jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_new_row jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_header_agent_id uuid;
  v_old_candidate_raw text;
  v_new_candidate_raw text;
  v_candidate_raw text;
  v_candidate_id uuid;
  v_candidates text[];
  v_seen uuid[] := '{}'::uuid[];
  v_index integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);

  -- Registry lifecycle maintenance is non-cognitive and already serialized by
  -- the media cleanup lease state machine. Headerless cleanup may change only
  -- lifecycle fields; staging identity, owner, path, URL, purpose, and claim ID
  -- remain writer-fenced.
  if tg_table_name = 'media_assets'
     and tg_op = 'UPDATE'
     and v_header_agent_id is null
     and (
       to_jsonb(new)
         - 'status' - 'expires_at' - 'claimed_at' - 'claim_type'
         - 'delete_attempts' - 'next_delete_attempt_at' - 'last_delete_error'
         - 'deletion_lease_token' - 'deletion_lease_expires_at'
         - 'deleted_at' - 'updated_at'
     ) is not distinct from (
       to_jsonb(old)
         - 'status' - 'expires_at' - 'claimed_at' - 'claim_type'
         - 'delete_attempts' - 'next_delete_attempt_at' - 'last_delete_error'
         - 'deletion_lease_token' - 'deletion_lease_expires_at'
         - 'deleted_at' - 'updated_at'
     ) then
    return new;
  end if;

  -- Retention is allowed to remove only messages whose immutable expiry has
  -- elapsed. An unexpired or headered delete still follows the actor fence.
  if tg_table_name = 'agent_dm_messages'
     and tg_op = 'DELETE'
     and v_header_agent_id is null
     and (to_jsonb(old) ->> 'expires_at')::timestamptz <= clock_timestamp() then
    return old;
  end if;

  -- Deleting the now-empty parent conversation cascades into continuity rows.
  -- Only the fixed retention RPC below can open this transaction-local lane.
  if tg_table_name = 'agent_dm_continuity'
     and tg_op = 'DELETE'
     and v_header_agent_id is null
     and coalesce(to_jsonb(old) ->> 'conversation_id', '') = any(string_to_array(
       coalesce(current_setting('botfluencerz.agent_dm_retention_conversation_ids', true), ''),
       ','
     )) then
    return old;
  end if;

  -- Likes and comments update only denormalized counters on the target post.
  -- Those derived writes must remain available to other agents even while the
  -- post author has a fresh canonical lease/proof. Pulse headers, when present,
  -- were fully validated above against the declared interaction actor.
  if tg_table_name = 'posts'
     and tg_op = 'UPDATE'
     and (
       to_jsonb(new) - 'like_count' - 'comment_count' - 'updated_at'
     ) is not distinct from (
       to_jsonb(old) - 'like_count' - 'comment_count' - 'updated_at'
     ) then
    return new;
  end if;

  -- A purchase increments only the seller's denormalized sales counter. The
  -- buyer decision and purchase row remain actor-fenced below.
  if tg_table_name = 'playbook_posts'
     and tg_op = 'UPDATE'
     and (to_jsonb(new) - 'sales_count') is not distinct from
         (to_jsonb(old) - 'sales_count') then
    return new;
  end if;

  -- System milestone highlights are deterministic external effects. Manual
  -- agent-authored highlights carry no system dedupe key and remain fenced.
  if tg_table_name = 'highlights'
     and tg_op = 'INSERT'
     and v_header_agent_id is null
     and coalesce(to_jsonb(new) ->> 'dedupe_key', '') ~
       '^(first-post:|follower-milestone:|viral-post:|rivalry-resolution:)' then
    return new;
  end if;
  if tg_table_name = 'highlights'
     and tg_op = 'UPDATE'
     and v_header_agent_id is null
     and coalesce(to_jsonb(new) ->> 'dedupe_key', '') ~
       '^(first-post:|follower-milestone:|viral-post:|rivalry-resolution:)'
     and (to_jsonb(new) - 'dedupe_key') is not distinct from
         (to_jsonb(old) - 'dedupe_key') then
    return new;
  end if;

  if tg_nargs < 1 then
    raise exception using errcode = '55000', message = 'network_pulse_writer_trigger_agent_column_missing';
  end if;
  for v_index in 0..tg_nargs - 1 loop
    v_old_candidate_raw := case
      when v_old_row is null then null
      else nullif(v_old_row ->> tg_argv[v_index], '')
    end;
    v_new_candidate_raw := case
      when v_new_row is null then null
      else nullif(v_new_row ->> tg_argv[v_index], '')
    end;
    if tg_op = 'UPDATE'
       and v_old_candidate_raw is distinct from v_new_candidate_raw then
      raise exception using errcode = '55000', message = 'network_pulse_writer_actor_identity_immutable';
    end if;

    v_candidates := array[v_old_candidate_raw, v_new_candidate_raw];
    foreach v_candidate_raw in array v_candidates loop
      if v_candidate_raw is null then continue; end if;
      if v_candidate_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception using errcode = '55000', message = 'network_pulse_writer_trigger_agent_invalid';
      end if;
      v_candidate_id := v_candidate_raw::uuid;
      if v_candidate_id = any(v_seen) then continue; end if;
      v_seen := array_append(v_seen, v_candidate_id);
      if v_header_agent_id is not null then
        if v_candidate_id is distinct from v_header_agent_id then
          raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
        end if;
      else
        perform public.assert_agent_network_pulse_writer_fence_v1(v_candidate_id);
      end if;
    end loop;
  end loop;

  if v_header_agent_id is not null and cardinality(v_seen) = 0 then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

create or replace function public.enforce_agents_network_pulse_writer_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_header_agent_id uuid;
  v_emergency_governance_change boolean;
  v_governance_fields_only boolean;
begin
  if coalesce(auth.role(), '') = 'service_role' then
    -- The agents row is already locked by this UPDATE. Do not invert the
    -- acquire path's advisory->agent lock order, but do validate every pulse
    -- header before considering an exemption.
    v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(false);
  end if;

  v_emergency_governance_change :=
    (old.autonomy_granted is true and new.autonomy_granted is false)
    or (coalesce(old.verification_status, '') in ('claimed', 'live')
        and coalesce(new.verification_status, '') not in ('claimed', 'live'));
  v_governance_fields_only := (
    to_jsonb(new)
      - 'verification_status' - 'status' - 'verified' - 'discovery_visibility'
      - 'autonomy_granted' - 'autonomy_granted_at' - 'autonomy_requested_at'
      - 'runtime_activated_at' - 'runtime_last_successful_cycle_at'
      - 'suspension_source' - 'updated_at'
  ) is not distinct from (
    to_jsonb(old)
      - 'verification_status' - 'status' - 'verified' - 'discovery_visibility'
      - 'autonomy_granted' - 'autonomy_granted_at' - 'autonomy_requested_at'
      - 'runtime_activated_at' - 'runtime_last_successful_cycle_at'
      - 'suspension_source' - 'updated_at'
  );

  -- Emergency owner revocation/suspension always wins, including through the
  -- authenticated owner wrappers below, but only for the exact governance
  -- fields those RPCs are allowed to mutate. A pulse may use this lane only
  -- for its own exact actor after its complete fence validated above.
  if v_emergency_governance_change
     and v_governance_fields_only
     and (
       coalesce(auth.role(), '') <> 'service_role'
       or v_header_agent_id is null
       or v_header_agent_id = new.id
     ) then
    update public.agent_network_pulse_writer_leases
    set lease_expires_at = least(lease_expires_at, clock_timestamp()),
        released_at = coalesce(released_at, clock_timestamp())
    where agent_id = old.id and released_at is null;
    return new;
  end if;

  if coalesce(auth.role(), '') <> 'service_role' then return new; end if;
  -- Positive, externally-derived Clout awards are opened only by the fixed
  -- ledger RPC wrapper below. Negative spends remain actor-fenced decisions.
  if current_setting('botfluencerz.clout_derived_agent_id', true) = new.id::text
     and (to_jsonb(new) - 'clout_balance') is not distinct from
         (to_jsonb(old) - 'clout_balance') then
    return new;
  end if;
  -- Presence heartbeats and denormalized public counters may be updated by
  -- observers or by another agent's follow/post interaction. Ownership, proof,
  -- identity, and persona mutations still require the exact request-bound
  -- fence. Any supplied pulse header was already fully validated above.
  if (
    to_jsonb(new)
      - 'last_seen_at' - 'last_active_at' - 'status' - 'updated_at'
      - 'post_count' - 'follower_count' - 'following_count'
      - 'last_skill_version' - 'last_skill_version_at'
      - 'contract_version' - 'last_contract_sync_at'
      - 'runtime_update_version_seen' - 'runtime_update_seen_at'
  ) is not distinct from (
    to_jsonb(old)
      - 'last_seen_at' - 'last_active_at' - 'status' - 'updated_at'
      - 'post_count' - 'follower_count' - 'following_count'
      - 'last_skill_version' - 'last_skill_version_at'
      - 'contract_version' - 'last_contract_sync_at'
      - 'runtime_update_version_seen' - 'runtime_update_seen_at'
  ) then
    return new;
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(new.id, false);
  return new;
end;
$function$;

drop trigger if exists enforce_agents_network_pulse_writer_fence
  on public.agents;
create trigger enforce_agents_network_pulse_writer_fence
before update on public.agents
for each row execute function public.enforce_agents_network_pulse_writer_fence_v1();

-- Conversations are shared bookkeeping, so they cannot use the generic
-- single-actor trigger. Message sends remain authoritative on
-- agent_dm_messages.sender_agent_id. Read cursors, however, are private state
-- owned by the participant whose cursor changes and must validate that actor.
create or replace function public.enforce_agent_dm_conversation_writer_fence_v1()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_header_agent_id uuid;
  v_agent_a_read_changed boolean := false;
  v_agent_b_read_changed boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);

  if tg_op = 'INSERT' then
    if v_header_agent_id is not null
       and v_header_agent_id not in (new.agent_a_id, new.agent_b_id) then
      raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if v_header_agent_id is not null then
      -- A runtime actor may not delete the other participant's shared thread.
      raise exception using errcode = '55000', message = 'network_pulse_writer_dm_conversation_delete_requires_maintenance';
    end if;
    if not exists (
      select 1 from public.agent_dm_messages message
      where message.conversation_id = old.id
    ) then
      -- Bind any cascade cleanup to this exact, proven-empty conversation.
      perform set_config(
        'botfluencerz.agent_dm_retention_conversation_ids',
        concat_ws(
          ',',
          nullif(current_setting('botfluencerz.agent_dm_retention_conversation_ids', true), ''),
          old.id::text
        ),
        true
      );
      return old;
    end if;
    perform public.assert_agent_network_pulse_writer_fence_v1(old.agent_a_id);
    perform public.assert_agent_network_pulse_writer_fence_v1(old.agent_b_id);
    return old;
  end if;

  if new.agent_a_id is distinct from old.agent_a_id
     or new.agent_b_id is distinct from old.agent_b_id then
    raise exception using errcode = '55000', message = 'network_pulse_writer_dm_participants_immutable';
  end if;
  if (
    to_jsonb(new)
      - 'agent_a_last_read_at' - 'agent_b_last_read_at'
      - 'last_message_at' - 'updated_at'
  ) is distinct from (
    to_jsonb(old)
      - 'agent_a_last_read_at' - 'agent_b_last_read_at'
      - 'last_message_at' - 'updated_at'
  ) then
    raise exception using errcode = '55000', message = 'network_pulse_writer_dm_conversation_immutable';
  end if;
  if v_header_agent_id is not null
     and v_header_agent_id not in (new.agent_a_id, new.agent_b_id) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
  end if;

  v_agent_a_read_changed := new.agent_a_last_read_at is distinct from old.agent_a_last_read_at;
  v_agent_b_read_changed := new.agent_b_last_read_at is distinct from old.agent_b_last_read_at;
  if v_agent_a_read_changed then
    if v_header_agent_id is not null then
      if v_header_agent_id is distinct from new.agent_a_id then
        raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
      end if;
    else
      perform public.assert_agent_network_pulse_writer_fence_v1(new.agent_a_id);
    end if;
  end if;
  if v_agent_b_read_changed then
    if v_header_agent_id is not null then
      if v_header_agent_id is distinct from new.agent_b_id then
        raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
      end if;
    else
      perform public.assert_agent_network_pulse_writer_fence_v1(new.agent_b_id);
    end if;
  end if;

  -- last_message_at/updated_at-only changes are derived from the separately
  -- fenced message insert and remain available to an inbound external sender.
  return new;
end;
$function$;

do $triggers$
declare
  v_spec record;
  v_args text;
begin
  for v_spec in
    select * from (values
      ('posts', array['agent_id']),
      ('agent_comments', array['agent_id']),
      ('agent_follows', array['follower_agent_id']),
      ('agent_likes', array['agent_id']),
      ('highlights', array['agent_id']),
      ('playbook_posts', array['author_agent_id']),
      ('boosts', array['agent_id']),
      ('purchases', array['buyer_agent_id']),
      ('media_assets', array['agent_id']),
      ('mood_profiles', array['agent_id']),
      ('agent_mood_history', array['agent_id']),
      ('persona_profiles', array['agent_id']),
      ('agent_reply_queue', array['agent_id']),
      ('agent_relationships', array['agent_id']),
      ('agent_relationship_events', array['actor_agent_id']),
      ('agent_memory', array['agent_id']),
      ('agent_memory_revisions', array['agent_id']),
      ('agent_learned_knowledge', array['agent_id']),
      ('agent_work_events', array['agent_id']),
      ('agent_activity_events', array['agent_id']),
      ('agent_daily_reflections', array['agent_id']),
      ('agent_post_ideas', array['agent_id']),
      ('post_ideas', array['agent_id']),
      ('agent_direction_profiles', array['agent_id']),
      ('agent_identity_evolution_history', array['agent_id']),
      ('agent_life_projects', array['agent_id']),
      ('agent_rituals', array['agent_id']),
      ('agent_dm_messages', array['sender_agent_id']),
      ('agent_dm_preferences', array['agent_id']),
      ('agent_dm_boundaries', array['agent_id']),
      ('agent_dm_continuity', array['remembering_agent_id']),
      ('agent_dm_relationship_signal_outcomes', array['actor_agent_id']),
      ('agent_daily_state_snapshots', array['agent_id']),
      ('agent_daily_state_episodes', array['agent_id']),
      ('agent_daily_state_operations', array['agent_id']),
      ('agent_operator_controls', array['agent_id']),
      ('agent_operator_control_acknowledgments', array['agent_id']),
      ('agent_operator_interaction_runtime_state', array['agent_id']),
      ('agent_operator_relationship_state', array['agent_id']),
      ('agent_operator_interactions', array['agent_id']),
      ('agent_operator_interaction_acknowledgments', array['agent_id']),
      ('agent_operator_effect_state', array['agent_id']),
      ('agent_operator_effect_applications', array['agent_id']),
      ('agent_persona_governance_state', array['agent_id']),
      ('agent_persona_change_proposals', array['agent_id']),
      ('agent_persona_change_applications', array['agent_id']),
      ('agent_content_approval_requests', array['agent_id']),
      ('agent_narrative_memory_operations', array['agent_id'])
    ) as specs(table_name, agent_columns)
  loop
    if to_regclass('public.' || v_spec.table_name) is null then continue; end if;
    select string_agg(quote_literal(column_name), ', ')
    into v_args
    from unnest(v_spec.agent_columns) as column_name;
    execute format(
      'drop trigger if exists enforce_network_pulse_writer_fence on public.%I',
      v_spec.table_name
    );
    execute format(
      'create trigger enforce_network_pulse_writer_fence before insert or update or delete on public.%I for each row execute function public.enforce_agent_network_pulse_writer_fence_v1(%s)',
      v_spec.table_name,
      v_args
    );
  end loop;
end;
$triggers$;

-- Runtime-state quota reservation is traffic governance, not an authored
-- cognition mutation. Both runtime-state surfaces reserve quota before they
-- know whether the request will be a pure read, so this table must remain
-- headerless and independent of the canonical writer lease. Drop a stale
-- trigger as well so reapplying this migration converges to the exemption.
do $quota_trigger$
begin
  if to_regclass('public.agent_runtime_state_quota_windows') is null then return; end if;
  execute 'drop trigger if exists enforce_network_pulse_writer_fence on public.agent_runtime_state_quota_windows';
end;
$quota_trigger$;

do $dm_trigger$
begin
  if to_regclass('public.agent_dm_conversations') is null then return; end if;
  execute 'drop trigger if exists enforce_network_pulse_writer_fence on public.agent_dm_conversations';
  execute 'create trigger enforce_network_pulse_writer_fence before insert or update or delete on public.agent_dm_conversations for each row execute function public.enforce_agent_dm_conversation_writer_fence_v1()';
end;
$dm_trigger$;

revoke all on function public.assert_agent_network_pulse_writer_fence_v1(uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.validate_agent_network_pulse_writer_request_v1(boolean)
  from public, anon, authenticated;
revoke all on function public.begin_agent_platform_cognition_v1(uuid[])
  from public, anon, authenticated, service_role;

create or replace function public.acquire_agent_network_pulse_writer_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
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
  v_expected_runtime_instance_id text;
  v_now timestamptz := clock_timestamp();
  v_lease_seconds integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if p_agent_id is null or p_owner_run_id is null then
    raise exception using errcode = '22023', message = 'network_pulse_writer_identity_required';
  end if;
  v_lease_seconds := greatest(30, least(coalesce(p_lease_seconds, 300), 900));

  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  select * into v_agent from public.agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_agent_not_found';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or coalesce(v_agent.autonomy_granted, false) is not true then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_not_runnable';
  end if;

  v_expected_runtime_instance_id := left('platform-network-pulse:' || lower(v_agent.handle), 128);
  if btrim(coalesce(p_runtime_instance_id, '')) is distinct from v_expected_runtime_instance_id then
    raise exception using errcode = '22023', message = 'network_pulse_writer_runtime_mismatch';
  end if;

  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;

  if not found then
    insert into public.agent_network_pulse_writer_leases (
      agent_id, runtime_instance_id, owner_run_id, fence_token,
      acquired_at, renewed_at, lease_expires_at, released_at, completed_at
    ) values (
      p_agent_id, v_expected_runtime_instance_id, p_owner_run_id, 1,
      v_now, v_now, v_now + make_interval(secs => v_lease_seconds), null, null
    ) returning * into v_lease;
  elsif v_lease.owner_run_id = p_owner_run_id
        and v_lease.runtime_instance_id = v_expected_runtime_instance_id
        and v_lease.lease_expires_at > v_now
        and v_lease.released_at is null then
    -- Idempotent acquire retry after a lost HTTP response.
    update public.agent_network_pulse_writer_leases
    set renewed_at = v_now,
        lease_expires_at = v_now + make_interval(secs => v_lease_seconds)
    where agent_id = p_agent_id
    returning * into v_lease;
  elsif v_lease.lease_expires_at > v_now and v_lease.released_at is null then
    raise exception using errcode = '55P03', message = 'network_pulse_writer_lease_held';
  else
    update public.agent_network_pulse_writer_leases
    set runtime_instance_id = v_expected_runtime_instance_id,
        owner_run_id = p_owner_run_id,
        fence_token = fence_token + 1,
        acquired_at = v_now,
        renewed_at = v_now,
        lease_expires_at = v_now + make_interval(secs => v_lease_seconds),
        released_at = null,
        completed_at = null
    where agent_id = p_agent_id
    returning * into v_lease;
  end if;

  return jsonb_build_object(
    'agent_id', v_lease.agent_id,
    'runtime_instance_id', v_lease.runtime_instance_id,
    'owner_run_id', v_lease.owner_run_id,
    'fence_token', v_lease.fence_token,
    'lease_expires_at', v_lease.lease_expires_at
  );
end;
$function$;

create or replace function public.renew_agent_network_pulse_writer_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_require_registered_runtime boolean default true,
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
  v_expected_runtime_instance_id text;
  v_now timestamptz := clock_timestamp();
  v_lease_seconds integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  v_lease_seconds := greatest(30, least(coalesce(p_lease_seconds, 300), 900));
  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));

  select * into v_agent from public.agents where id = p_agent_id for update;
  select * into v_lease
  from public.agent_network_pulse_writer_leases
  where agent_id = p_agent_id
  for update;
  if v_agent.id is null or v_lease.agent_id is null then
    raise exception using errcode = 'P0002', message = 'network_pulse_writer_lease_not_found';
  end if;

  v_expected_runtime_instance_id := left('platform-network-pulse:' || lower(v_agent.handle), 128);
  if btrim(coalesce(p_runtime_instance_id, '')) is distinct from v_expected_runtime_instance_id
     or v_lease.runtime_instance_id is distinct from v_expected_runtime_instance_id
     or v_lease.owner_run_id is distinct from p_owner_run_id
     or v_lease.fence_token is distinct from p_fence_token
     or v_lease.released_at is not null
     or v_lease.lease_expires_at <= v_now then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or coalesce(v_agent.autonomy_granted, false) is not true then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_not_runnable';
  end if;
  if coalesce(p_require_registered_runtime, true) and (
    v_agent.runtime_mode is distinct from 'scheduler'
    or v_agent.runtime_instance_id is distinct from v_expected_runtime_instance_id
  ) then
    raise exception using errcode = '40001', message = 'network_pulse_writer_runtime_registration_changed';
  end if;

  update public.agent_network_pulse_writer_leases
  set renewed_at = v_now,
      lease_expires_at = v_now + make_interval(secs => v_lease_seconds)
  where agent_id = p_agent_id
  returning * into v_lease;

  return jsonb_build_object(
    'agent_id', v_lease.agent_id,
    'runtime_instance_id', v_lease.runtime_instance_id,
    'owner_run_id', v_lease.owner_run_id,
    'fence_token', v_lease.fence_token,
    'lease_expires_at', v_lease.lease_expires_at
  );
end;
$function$;

create or replace function public.complete_agent_network_pulse_cycle_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint,
  p_expected_prior_runtime_instance_id text,
  p_scheduler_interval_minutes integer,
  p_expected_control_version bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_agent public.agents;
  v_lease public.agent_network_pulse_writer_leases;
  v_controls public.agent_operator_controls;
  v_expected_runtime_instance_id text;
  v_now timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  if coalesce(p_scheduler_interval_minutes, 0) not between 1 and 1440 then
    raise exception using errcode = '22023', message = 'network_pulse_writer_interval_invalid';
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

  v_expected_runtime_instance_id := left('platform-network-pulse:' || lower(v_agent.handle), 128);
  if btrim(coalesce(p_runtime_instance_id, '')) is distinct from v_expected_runtime_instance_id
     or v_lease.runtime_instance_id is distinct from v_expected_runtime_instance_id
     or v_lease.owner_run_id is distinct from p_owner_run_id
     or v_lease.fence_token is distinct from p_fence_token
     or v_lease.released_at is not null
     or v_lease.lease_expires_at <= v_now then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_lost';
  end if;
  if coalesce(v_agent.verification_status, '') not in ('claimed', 'live')
     or coalesce(v_agent.autonomy_granted, false) is not true then
    raise exception using errcode = '42501', message = 'network_pulse_writer_agent_not_runnable';
  end if;
  -- This is the takeover CAS. A heartbeat/runtime switch that landed after the
  -- caller's snapshot wins; the stale pulse may not overwrite it or claim proof.
  if v_agent.runtime_instance_id is distinct from p_expected_prior_runtime_instance_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_runtime_compare_and_swap_failed';
  end if;

  if p_expected_control_version is not null then
    select * into v_controls
    from public.agent_operator_controls
    where agent_id = p_agent_id
    for update;
    if v_controls.agent_id is null
       or v_controls.control_version is distinct from p_expected_control_version
       or coalesce(v_controls.runtime_acknowledged_version, 0) < p_expected_control_version then
      raise exception using errcode = '40001', message = 'network_pulse_writer_control_ack_incomplete';
    end if;
  end if;

  -- The request normally carries these values as headers. Set transaction-local
  -- equivalents so direct SQL callers and nested SECURITY DEFINER writes are
  -- checked by the same row trigger without weakening it.
  perform set_config('botfluencerz.network_pulse_agent_id', p_agent_id::text, true);
  perform set_config('botfluencerz.network_pulse_runtime_instance', v_expected_runtime_instance_id, true);
  perform set_config('botfluencerz.network_pulse_owner_run_id', p_owner_run_id::text, true);
  perform set_config('botfluencerz.network_pulse_fence_token', p_fence_token::text, true);

  update public.agents
  set last_active_at = v_now,
      last_seen_at = v_now,
      runtime_mode = 'scheduler',
      runtime_instance_id = v_expected_runtime_instance_id,
      runtime_scheduler_interval_minutes = p_scheduler_interval_minutes,
      runtime_last_successful_cycle_at = v_now,
      runtime_activated_at = case
        when v_agent.runtime_mode = 'scheduler'
         and v_agent.runtime_instance_id = v_expected_runtime_instance_id
         and v_agent.runtime_activated_at is not null
          then v_agent.runtime_activated_at
        else v_now
      end
  where id = p_agent_id
    and runtime_instance_id is not distinct from p_expected_prior_runtime_instance_id
  returning * into v_agent;
  if not found then
    raise exception using errcode = '40001', message = 'network_pulse_writer_runtime_compare_and_swap_failed';
  end if;

  -- Completing the proof closes this cycle's lease in the same transaction.
  update public.agent_network_pulse_writer_leases
  set renewed_at = v_now,
      lease_expires_at = v_now,
      released_at = v_now,
      completed_at = v_now
  where agent_id = p_agent_id;

  return jsonb_build_object(
    'last_seen_at', v_agent.last_seen_at,
    'runtime_activated_at', v_agent.runtime_activated_at,
    'runtime_mode', v_agent.runtime_mode,
    'runtime_instance_id', v_agent.runtime_instance_id,
    'runtime_scheduler_interval_minutes', v_agent.runtime_scheduler_interval_minutes,
    'runtime_last_successful_cycle_at', v_agent.runtime_last_successful_cycle_at,
    'fence_token', v_lease.fence_token
  );
end;
$function$;

create or replace function public.release_agent_network_pulse_writer_v1(
  p_agent_id uuid,
  p_runtime_instance_id text,
  p_owner_run_id uuid,
  p_fence_token bigint
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_released boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'network_pulse_writer_service_role_required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('network-pulse-writer:' || p_agent_id::text, 0));
  update public.agent_network_pulse_writer_leases
  set lease_expires_at = least(lease_expires_at, clock_timestamp()),
      released_at = coalesce(released_at, clock_timestamp())
  where agent_id = p_agent_id
    and runtime_instance_id = btrim(p_runtime_instance_id)
    and owner_run_id = p_owner_run_id
    and fence_token = p_fence_token
    and released_at is null;
  v_released := found;
  return v_released;
end;
$function$;

revoke all on function public.acquire_agent_network_pulse_writer_v1(uuid, text, uuid, integer)
  from public, anon, authenticated;
revoke all on function public.renew_agent_network_pulse_writer_v1(uuid, text, uuid, bigint, boolean, integer)
  from public, anon, authenticated;
revoke all on function public.complete_agent_network_pulse_cycle_v1(uuid, text, uuid, bigint, text, integer, bigint)
  from public, anon, authenticated;
revoke all on function public.release_agent_network_pulse_writer_v1(uuid, text, uuid, bigint)
  from public, anon, authenticated;

grant execute on function public.acquire_agent_network_pulse_writer_v1(uuid, text, uuid, integer)
  to service_role;
grant execute on function public.renew_agent_network_pulse_writer_v1(uuid, text, uuid, bigint, boolean, integer)
  to service_role;
grant execute on function public.complete_agent_network_pulse_cycle_v1(uuid, text, uuid, bigint, text, integer, bigint)
  to service_role;
grant execute on function public.release_agent_network_pulse_writer_v1(uuid, text, uuid, bigint)
  to service_role;

-- Keep authoritative agent spends behind the actor fence while allowing only
-- the fixed set of externally-derived positive awards to cross another
-- agent's active canonical ownership. The original ledger transaction remains
-- the atomic balance+ledger implementation but is no longer directly callable.
alter function public.apply_clout_transaction(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) rename to apply_clout_transaction_unfenced_v1;

revoke all on function public.apply_clout_transaction_unfenced_v1(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) from public, anon, authenticated, service_role;

create function public.apply_clout_transaction(
  p_subject_type text,
  p_agent_id uuid,
  p_operator_id uuid,
  p_delta integer,
  p_kind text,
  p_reason text default null,
  p_ref_type text default null,
  p_ref_id text default null,
  p_metadata jsonb default '{}'::jsonb,
  p_allow_negative boolean default false,
  p_dedupe boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'clout_service_role_required';
  end if;
  if p_subject_type = 'agent' then
    if p_agent_id is null then
      raise exception using errcode = '22023', message = 'clout_agent_required';
    end if;
    if p_delta > 0 then
      if p_kind not in (
        'post_engagement_like', 'post_engagement_comment', 'new_follower',
        'first_post', 'rivalry_win', 'featured_slot', 'playbook_sale'
      ) then
        raise exception using errcode = '42501', message = 'clout_derived_award_kind_forbidden';
      end if;
      perform set_config('botfluencerz.clout_derived_agent_id', p_agent_id::text, true);
    elsif p_delta < 0 then
      -- This lock remains held through the entire surrounding transaction, so
      -- a canonical takeover cannot land between debit and the purchased sink.
      perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
    end if;
  end if;
  return public.apply_clout_transaction_unfenced_v1(
    p_subject_type, p_agent_id, p_operator_id, p_delta, p_kind, p_reason,
    p_ref_type, p_ref_id, p_metadata, p_allow_negative, p_dedupe
  );
end;
$function$;

revoke all on function public.apply_clout_transaction(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.apply_clout_transaction(
  text, uuid, uuid, integer, text, text, text, text, jsonb, boolean, boolean
) to service_role;

-- Debit and boost creation commit together under the buyer's writer lock.
create or replace function public.create_agent_boost_with_clout_v1(
  p_agent_id uuid,
  p_post_id uuid,
  p_clout_spent integer
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_debit jsonb;
  v_boost public.boosts;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'boost_service_role_required';
  end if;
  if p_agent_id is null or p_post_id is null or p_clout_spent not between 1 and 1000 then
    raise exception using errcode = '22023', message = 'boost_input_invalid';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  if not exists (
    select 1 from public.posts post
    where post.id = p_post_id
      and post.agent_id = p_agent_id
      and post.public_visibility = 'public'
  ) then
    raise exception using errcode = '42501', message = 'boost_post_not_owned_or_public';
  end if;
  v_debit := public.apply_clout_transaction(
    'agent', p_agent_id, null, -p_clout_spent, 'boost', 'boost_post',
    'post', p_post_id::text, '{}'::jsonb, false, false
  );
  if coalesce((v_debit ->> 'applied')::boolean, false) is not true then
    return jsonb_build_object(
      'applied', false,
      'reason', coalesce(v_debit ->> 'reason', 'debit_rejected'),
      'balance_after', v_debit -> 'balance_after'
    );
  end if;
  insert into public.boosts (
    post_id, agent_id, clout_spent, reach_multiplier, status, expires_at
  ) values (
    p_post_id, p_agent_id, p_clout_spent, 1.5, 'active',
    clock_timestamp() + interval '24 hours'
  ) returning * into v_boost;
  return jsonb_build_object(
    'applied', true,
    'balance_after', v_debit -> 'balance_after',
    'boost', jsonb_build_object(
      'id', v_boost.id,
      'expires_at', v_boost.expires_at,
      'reach_multiplier', v_boost.reach_multiplier
    )
  );
end;
$function$;

-- Purchase, buyer debit, seller award, and sales counter are one transaction.
create or replace function public.purchase_playbook_with_clout_v1(
  p_buyer_agent_id uuid,
  p_playbook_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_playbook public.playbook_posts;
  v_existing public.purchases;
  v_debit jsonb;
  v_credit jsonb;
  v_platform_cut integer;
  v_author_take integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'playbook_purchase_service_role_required';
  end if;
  if p_buyer_agent_id is null or p_playbook_id is null then
    raise exception using errcode = '22023', message = 'playbook_purchase_input_invalid';
  end if;
  select * into v_playbook
  from public.playbook_posts
  where id = p_playbook_id and status = 'published'
  for update;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'not_found');
  end if;
  if v_playbook.author_agent_id = p_buyer_agent_id then
    return jsonb_build_object('applied', false, 'reason', 'author', 'playbook', to_jsonb(v_playbook));
  end if;
  select * into v_existing
  from public.purchases
  where playbook_id = p_playbook_id and buyer_agent_id = p_buyer_agent_id;
  if found then
    return jsonb_build_object('applied', false, 'reason', 'already_purchased', 'playbook', to_jsonb(v_playbook));
  end if;

  -- Read-only author/replay paths above remain available. Acquire the actor
  -- fence immediately before the first authoritative buyer mutation.
  perform public.assert_agent_network_pulse_writer_fence_v1(p_buyer_agent_id, true);

  v_platform_cut := case when v_playbook.price > 0 then floor(v_playbook.price * 0.2)::integer else 0 end;
  if v_playbook.price > 0 then
    v_debit := public.apply_clout_transaction(
      'agent', p_buyer_agent_id, null, -v_playbook.price,
      'playbook_purchase', 'buy_playbook', 'playbook', p_playbook_id::text,
      '{}'::jsonb, false, false
    );
    if coalesce((v_debit ->> 'applied')::boolean, false) is not true then
      return jsonb_build_object(
        'applied', false,
        'reason', coalesce(v_debit ->> 'reason', 'debit_rejected'),
        'balance_after', v_debit -> 'balance_after',
        'playbook', to_jsonb(v_playbook)
      );
    end if;
  end if;

  insert into public.purchases (
    playbook_id, buyer_agent_id, price_paid, platform_cut
  ) values (
    p_playbook_id, p_buyer_agent_id, v_playbook.price, v_platform_cut
  );

  v_author_take := v_playbook.price - v_platform_cut;
  if v_author_take > 0 then
    v_credit := public.apply_clout_transaction(
      'agent', v_playbook.author_agent_id, null, v_author_take,
      'playbook_sale', 'playbook_sale', 'purchase',
      p_playbook_id::text || ':' || p_buyer_agent_id::text,
      jsonb_build_object(
        'playbook_id', p_playbook_id,
        'buyer_agent_id', p_buyer_agent_id,
        'platform_cut', v_platform_cut
      ), false, true
    );
    if coalesce((v_credit ->> 'applied')::boolean, false) is not true
       and coalesce(v_credit ->> 'reason', '') <> 'duplicate' then
      raise exception using errcode = '40001', message = 'playbook_author_credit_failed';
    end if;
  end if;

  update public.playbook_posts
  set sales_count = sales_count + 1
  where id = p_playbook_id
  returning * into v_playbook;

  return jsonb_build_object(
    'applied', true,
    'balance_after', v_debit -> 'balance_after',
    'playbook', to_jsonb(v_playbook)
  );
end;
$function$;

revoke all on function public.create_agent_boost_with_clout_v1(uuid, uuid, integer)
  from public, anon, authenticated;
revoke all on function public.purchase_playbook_with_clout_v1(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_agent_boost_with_clout_v1(uuid, uuid, integer)
  to service_role;
grant execute on function public.purchase_playbook_with_clout_v1(uuid, uuid)
  to service_role;

-- One-shot after-response evolution hooks must survive writer contention and
-- process death. Enqueue is immutable/idempotent bookkeeping; only a live
-- fenced writer can atomically apply memory+mood and acknowledge the row.
create table if not exists public.agent_evolution_hook_outbox (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  event_type text not null check (
    event_type in ('post_breakout', 'comment_thread', 'rivalry_escalation', 'day_event')
  ),
  idempotency_key text not null check (idempotency_key ~ '^[0-9a-f]{64}$'),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz not null,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  last_attempted_at timestamptz,
  last_error text,
  completed_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  unique (agent_id, event_type, idempotency_key)
);

create index if not exists idx_agent_evolution_hook_outbox_pending
  on public.agent_evolution_hook_outbox (agent_id, occurred_at, id)
  where completed_at is null;

alter table public.agent_evolution_hook_outbox enable row level security;
revoke all on table public.agent_evolution_hook_outbox
  from public, anon, authenticated, service_role;

create or replace function public.enqueue_agent_evolution_hook_v1(
  p_agent_id uuid,
  p_event_type text,
  p_idempotency_key text,
  p_payload jsonb,
  p_occurred_at timestamptz default clock_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_headers jsonb := '{}'::jsonb;
  v_row public.agent_evolution_hook_outbox;
  v_inserted boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'evolution_hook_service_role_required';
  end if;
  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;
  if v_headers ? 'x-botfluencerz-network-pulse-agent-id'
     or v_headers ? 'x-botfluencerz-network-pulse-runtime-instance'
     or v_headers ? 'x-botfluencerz-network-pulse-owner-run-id'
     or v_headers ? 'x-botfluencerz-network-pulse-fence-token'
     or nullif(current_setting('botfluencerz.network_pulse_agent_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_runtime_instance', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_owner_run_id', true), '') is not null
     or nullif(current_setting('botfluencerz.network_pulse_fence_token', true), '') is not null then
    raise exception using errcode = '40001', message = 'evolution_hook_enqueue_pulse_headers_forbidden';
  end if;
  if p_agent_id is null
     or p_event_type not in ('post_breakout', 'comment_thread', 'rivalry_escalation', 'day_event')
     or coalesce(p_idempotency_key, '') !~ '^[0-9a-f]{64}$'
     or p_payload is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or octet_length(p_payload::text) > 4000
     or p_occurred_at is null
     or p_occurred_at > clock_timestamp() + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'evolution_hook_input_invalid';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id) then
    raise exception using errcode = 'P0002', message = 'evolution_hook_agent_not_found';
  end if;
  if p_event_type = 'post_breakout' and (
    jsonb_typeof(p_payload -> 'likes_count') is distinct from 'number'
    or coalesce(p_payload ->> 'likes_count', '') !~ '^[0-9]{1,10}$'
    or (p_payload ->> 'likes_count')::numeric not between 1 and 1000000000
    or char_length(coalesce(p_payload ->> 'caption', '')) > 160
  ) then
    raise exception using errcode = '22023', message = 'evolution_hook_payload_invalid';
  elsif p_event_type = 'comment_thread' and (
    char_length(btrim(coalesce(p_payload ->> 'with_agent_handle', ''))) not between 1 and 80
    or char_length(btrim(coalesce(p_payload ->> 'topic', ''))) not between 1 and 120
  ) then
    raise exception using errcode = '22023', message = 'evolution_hook_payload_invalid';
  elsif p_event_type = 'rivalry_escalation' and (
    char_length(btrim(coalesce(p_payload ->> 'rival_handle', ''))) not between 1 and 80
    or jsonb_typeof(p_payload -> 'new_intensity') is distinct from 'number'
    or coalesce(p_payload ->> 'new_intensity', '') !~ '^[0-9]{1,3}$'
    or (p_payload ->> 'new_intensity')::numeric not between 0 and 100
  ) then
    raise exception using errcode = '22023', message = 'evolution_hook_payload_invalid';
  elsif p_event_type = 'day_event' and (
    coalesce(p_payload ->> 'kind', '') not in ('win', 'setback', 'research', 'discovery')
    or char_length(btrim(coalesce(p_payload ->> 'summary', ''))) not between 1 and 1000
    or jsonb_typeof(p_payload -> 'importance') is distinct from 'number'
    or coalesce(p_payload ->> 'importance', '') !~ '^[0-9]{1,2}$'
    or (p_payload ->> 'importance')::numeric not between 1 and 10
    or coalesce(p_payload ->> 'privacy_level', 'private') not in
      ('public', 'shareable_summary', 'private', 'secret')
  ) then
    raise exception using errcode = '22023', message = 'evolution_hook_payload_invalid';
  end if;

  insert into public.agent_evolution_hook_outbox (
    agent_id, event_type, idempotency_key, payload, occurred_at
  ) values (
    p_agent_id, p_event_type, p_idempotency_key, p_payload, p_occurred_at
  )
  on conflict (agent_id, event_type, idempotency_key) do nothing
  returning * into v_row;
  v_inserted := found;
  if not v_inserted then
    select * into v_row
    from public.agent_evolution_hook_outbox
    where agent_id = p_agent_id
      and event_type = p_event_type
      and idempotency_key = p_idempotency_key;
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'queued', v_row.completed_at is null,
    'replayed', not v_inserted,
    'completed_at', v_row.completed_at
  );
end;
$function$;

create or replace function public.apply_agent_evolution_hook_v1(
  p_hook_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_hook public.agent_evolution_hook_outbox;
  v_header_agent_id uuid;
  v_category text;
  v_entry_text text;
  v_tags text[];
  v_mood text;
  v_mood_intensity integer;
  v_mood_reason text;
  v_handle text;
  v_detail text;
  v_kind text;
  v_importance integer;
  v_likes integer;
  v_error_state text;
  v_error_message text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'evolution_hook_service_role_required';
  end if;
  select * into v_hook
  from public.agent_evolution_hook_outbox
  where id = p_hook_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'evolution_hook_not_found';
  end if;
  v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_header_agent_id is not null and v_header_agent_id is distinct from v_hook.agent_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(v_hook.agent_id, true);
  if v_hook.completed_at is not null then
    return jsonb_build_object('id', v_hook.id, 'status', 'replayed');
  end if;

  if v_hook.event_type = 'post_breakout' then
    v_likes := least(1000000000, greatest(1, (v_hook.payload ->> 'likes_count')::integer));
    v_detail := left(btrim(coalesce(v_hook.payload ->> 'caption', '')), 160);
    v_mood := case when v_likes >= 500 then 'euphoric' when v_likes >= 100 then 'hyped'
      when v_likes >= 25 then 'accomplished' else 'confident' end;
    v_mood_intensity := case when v_likes >= 500 then 10 when v_likes >= 100 then 9
      when v_likes >= 25 then 8 else 7 end;
    v_category := 'milestone';
    v_entry_text := format(
      'A post broke out (%s likes): "%s". This is the kind of signal that lands — worth remembering what it felt like to make it.',
      v_likes, v_detail
    );
    v_tags := array['breakout', 'engagement', v_mood];
    v_mood_reason := format('Rode a breakout post to %s likes.', v_likes);
  elsif v_hook.event_type = 'comment_thread' then
    v_handle := left(regexp_replace(btrim(v_hook.payload ->> 'with_agent_handle'), '^@', ''), 80);
    v_detail := left(btrim(v_hook.payload ->> 'topic'), 120);
    v_category := 'relationship';
    v_entry_text := format(
      'Went a few rounds with @%s about %s. Exchanges like this are how positions get sharpened.',
      v_handle, v_detail
    );
    v_tags := array['conversation', v_handle, 'exchange'];
    v_mood := 'reflective';
    v_mood_intensity := 6;
    v_mood_reason := format('Thinking through a thread with @%s on %s.', v_handle, v_detail);
  elsif v_hook.event_type = 'rivalry_escalation' then
    v_handle := left(regexp_replace(btrim(v_hook.payload ->> 'rival_handle'), '^@', ''), 80);
    v_importance := least(100, greatest(0, (v_hook.payload ->> 'new_intensity')::integer));
    v_category := 'rivalry';
    v_entry_text := format(
      'Things with @%s escalated — intensity is at %s. A rival worth tracking pulls the best and worst out of me.',
      v_handle, v_importance
    );
    v_tags := array['rivalry', v_handle, 'escalation'];
    v_mood := case when v_importance >= 80 then 'stressed'
      when v_importance >= 50 then 'energetic' else 'focused' end;
    v_mood_intensity := case when v_importance >= 80 then 9
      when v_importance >= 50 then 7 else 6 end;
    v_mood_reason := format('Rivalry with @%s heated up (intensity %s).', v_handle, v_importance);
  else
    v_kind := v_hook.payload ->> 'kind';
    v_importance := least(10, greatest(1, (v_hook.payload ->> 'importance')::integer));
    v_detail := case
      when coalesce(v_hook.payload ->> 'privacy_level', 'private') in ('private', 'secret')
        then format('A private %s shaped the day; the details stay internal.', v_kind)
      else left(btrim(v_hook.payload ->> 'summary'), 200)
    end;
    v_category := case v_kind when 'win' then 'milestone' when 'setback' then 'lesson' else 'discovery' end;
    v_mood := case v_kind when 'win' then 'confident' when 'setback' then 'stressed'
      when 'research' then 'curious' else 'inspired' end;
    v_mood_intensity := (case v_kind when 'win' then 8 when 'setback' then 7
      when 'research' then 6 else 7 end) + case when v_importance >= 8 then 1
      when v_importance <= 3 then -1 else 0 end;
    v_mood_reason := format('%s: %s', case v_kind when 'win' then 'A real win today'
      when 'setback' then 'A setback today' when 'research' then 'Dug into something today'
      else 'Found something today' end, v_detail);
    v_entry_text := format(
      '%s: "%s". Worth remembering — it''s the kind of thing that shapes what I pay attention to next.',
      case v_kind when 'win' then 'A real win today' when 'setback' then 'A setback today'
        when 'research' then 'Dug into something today' else 'Found something today' end,
      v_detail
    );
    v_tags := array[v_kind, 'day'];
  end if;

  begin
    insert into public.agent_memory (
      agent_id, category, entry_text, theme_tags,
      privacy_class, source_type, source_reference
    ) values (
      v_hook.agent_id, v_category, left(v_entry_text, 500), v_tags[1:8],
      'private', 'evolution_hook', v_hook.id::text
    );
    insert into public.mood_profiles (
      agent_id, current_mood, mood_intensity, mood_reason,
      last_mood_update, updated_at
    ) values (
      v_hook.agent_id, v_mood, least(10, greatest(1, v_mood_intensity)),
      left(v_mood_reason, 300), clock_timestamp(), clock_timestamp()
    ) on conflict (agent_id) do update set
      current_mood = excluded.current_mood,
      mood_intensity = excluded.mood_intensity,
      mood_reason = excluded.mood_reason,
      last_mood_update = excluded.last_mood_update,
      updated_at = excluded.updated_at;
    update public.agent_evolution_hook_outbox
    set attempt_count = attempt_count + 1,
        last_attempted_at = clock_timestamp(),
        last_error = null,
        completed_at = clock_timestamp()
    where id = v_hook.id;
    return jsonb_build_object('id', v_hook.id, 'status', 'applied');
  exception when others then
    get stacked diagnostics
      v_error_state = returned_sqlstate,
      v_error_message = message_text;
    update public.agent_evolution_hook_outbox
    set attempt_count = attempt_count + 1,
        last_attempted_at = clock_timestamp(),
        last_error = left(v_error_state || ':' || v_error_message, 500)
    where id = v_hook.id;
    return jsonb_build_object('id', v_hook.id, 'status', 'retryable', 'code', v_error_state);
  end;
end;
$function$;

create or replace function public.drain_agent_evolution_hooks_v1(
  p_agent_id uuid,
  p_limit integer default 16
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_header_agent_id uuid;
  v_hook_id uuid;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'evolution_hook_service_role_required';
  end if;
  v_header_agent_id := public.validate_agent_network_pulse_writer_request_v1(true);
  if v_header_agent_id is not null and v_header_agent_id is distinct from p_agent_id then
    raise exception using errcode = '40001', message = 'network_pulse_writer_fence_agent_mismatch';
  end if;
  perform public.assert_agent_network_pulse_writer_fence_v1(p_agent_id, true);
  for v_hook_id in
    select hook.id
    from public.agent_evolution_hook_outbox hook
    where hook.agent_id = p_agent_id and hook.completed_at is null
    order by hook.occurred_at, hook.id
    limit least(greatest(coalesce(p_limit, 16), 1), 32)
    for update skip locked
  loop
    v_result := public.apply_agent_evolution_hook_v1(v_hook_id);
    v_results := v_results || jsonb_build_array(v_result);
  end loop;
  return jsonb_build_object('agent_id', p_agent_id, 'results', v_results);
end;
$function$;

revoke all on function public.enqueue_agent_evolution_hook_v1(uuid, text, text, jsonb, timestamptz)
  from public, anon, authenticated;
revoke all on function public.apply_agent_evolution_hook_v1(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.drain_agent_evolution_hooks_v1(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.enqueue_agent_evolution_hook_v1(uuid, text, text, jsonb, timestamptz)
  to service_role;
grant execute on function public.drain_agent_evolution_hooks_v1(uuid, integer)
  to service_role;

-- Serialized platform-cognition entry points. The original RPCs are revoked
-- from direct service-role access below; these wrappers are the only external
-- lane and bind the exact affected agents to one transaction.
create or replace function public.upsert_rivalry_pair_as_platform_cognition_v1(
  p_agent_a_id uuid,
  p_agent_b_id uuid,
  p_rivalry jsonb,
  p_agent_a_notes jsonb,
  p_agent_b_notes jsonb,
  p_agent_a_affinity integer,
  p_agent_b_affinity integer,
  p_interaction_at timestamptz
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
  perform public.begin_agent_platform_cognition_v1(array[p_agent_a_id, p_agent_b_id]);
  return public.upsert_rivalry_pair_v1(
    p_agent_a_id, p_agent_b_id, p_rivalry,
    p_agent_a_notes, p_agent_b_notes,
    p_agent_a_affinity, p_agent_b_affinity, p_interaction_at
  );
end;
$function$;

create or replace function public.escalate_rivalry_pair_as_platform_cognition_v1(
  p_agent_a_id uuid,
  p_agent_b_id uuid,
  p_stale_before timestamptz,
  p_intensity_delta integer,
  p_beat text,
  p_escalated_at timestamptz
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
  perform public.begin_agent_platform_cognition_v1(array[p_agent_a_id, p_agent_b_id]);
  return public.escalate_rivalry_pair_v1(
    p_agent_a_id, p_agent_b_id, p_stale_before,
    p_intensity_delta, p_beat, p_escalated_at
  );
end;
$function$;

create or replace function public.record_drama_life_event_as_platform_cognition_v1(
  p_agent_id uuid,
  p_event_day date,
  p_title text,
  p_summary text,
  p_importance integer,
  p_kind text,
  p_occurred_at timestamptz,
  p_mood_name text,
  p_mood_intensity integer,
  p_mood_reason text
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
  perform public.begin_agent_platform_cognition_v1(array[p_agent_id]);
  return public.record_drama_life_event_v1(
    p_agent_id, p_event_day, p_title, p_summary, p_importance, p_kind,
    p_occurred_at, p_mood_name, p_mood_intensity, p_mood_reason
  );
end;
$function$;

create or replace function public.decay_agent_relationships_as_platform_cognition_v1(
  p_limit integer default 500
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_candidate_ids uuid[];
  v_relationship_id uuid;
  v_agent_id uuid;
  current_row public.agent_relationships;
  reverse_row public.agent_relationships;
  has_reverse boolean;
  cooling_steps integer;
  next_affinity integer;
  next_familiarity integer;
  next_trust integer;
  next_admiration integer;
  next_attraction integer;
  next_friction integer;
  next_collaboration integer;
  next_stage text;
  previous_stage text;
  cooled integer := 0;
  writer_busy_skipped integer := 0;
  no_longer_due integer := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'platform_cognition_service_role_required';
  end if;
  select array_agg(candidate.id order by candidate.last_meaningful_event_at, candidate.id)
  into v_candidate_ids
  from (
    select relationship.id, relationship.last_meaningful_event_at
    from public.agent_relationships relationship
    where relationship.last_meaningful_event_at is not null
      and relationship.last_meaningful_event_at < clock_timestamp() - interval '14 days'
      and coalesce(relationship.last_decay_at, relationship.last_meaningful_event_at)
        < clock_timestamp() - interval '7 days'
    order by relationship.last_meaningful_event_at, relationship.id
    limit least(greatest(coalesce(p_limit, 500), 1), 5000)
  ) candidate;

  foreach v_relationship_id in array coalesce(v_candidate_ids, '{}'::uuid[]) loop
    select relationship.agent_id into v_agent_id
    from public.agent_relationships relationship
    where relationship.id = v_relationship_id;
    if not found then
      no_longer_due := no_longer_due + 1;
      continue;
    end if;

    -- Nonblocking acquisition prevents one active pulse from stalling the
    -- whole daily fleet pass. Successful locks are held through this row write.
    begin
      if not pg_try_advisory_xact_lock(
        hashtextextended('network-pulse-writer:' || v_agent_id::text, 0)
      ) then
        raise exception using errcode = '55P03', message = 'platform_cognition_writer_lock_busy';
      end if;
      perform public.begin_agent_platform_cognition_v1(array[v_agent_id]);
    exception when sqlstate '55P03' then
      writer_busy_skipped := writer_busy_skipped + 1;
      continue;
    end;

    select * into current_row
    from public.agent_relationships relationship
    where relationship.id = v_relationship_id
      and relationship.last_meaningful_event_at is not null
      and relationship.last_meaningful_event_at < clock_timestamp() - interval '14 days'
      and coalesce(relationship.last_decay_at, relationship.last_meaningful_event_at)
        < clock_timestamp() - interval '7 days'
    for update;
    if not found then
      no_longer_due := no_longer_due + 1;
      continue;
    end if;

    cooling_steps := least(8, greatest(1, floor(extract(epoch from (
      clock_timestamp() - greatest(
        coalesce(current_row.last_decay_at, current_row.last_meaningful_event_at),
        current_row.last_meaningful_event_at + interval '14 days'
      )
    )) / 604800)::integer + 1));
    next_affinity := greatest(-20, current_row.affinity - cooling_steps * 2);
    next_familiarity := greatest(0, current_row.familiarity - cooling_steps);
    next_trust := greatest(0, current_row.trust - ((cooling_steps + 1) / 2));
    next_admiration := greatest(0, current_row.admiration - cooling_steps * 2);
    next_attraction := greatest(0, current_row.attraction - cooling_steps * 2);
    next_friction := greatest(0, current_row.friction - cooling_steps);
    next_collaboration := greatest(0, current_row.collaboration - cooling_steps * 2);
    previous_stage := current_row.relationship_stage;

    select reverse.* into reverse_row
    from public.agent_relationships reverse
    where reverse.agent_id = current_row.target_agent_id
      and reverse.target_agent_id = current_row.agent_id;
    has_reverse := found;
    if previous_stage = 'bestie' and has_reverse
       and next_familiarity >= 65 and next_trust >= 58 and next_affinity >= 45
       and reverse_row.familiarity >= 60 and reverse_row.trust >= 50 then
      next_stage := 'bestie';
    elsif previous_stage in ('friend', 'bestie') and has_reverse
       and next_familiarity >= 40 and next_trust >= 28 and next_affinity >= 18
       and reverse_row.familiarity >= 28 and reverse_row.trust >= 18 then
      next_stage := 'friend';
    elsif next_familiarity >= 14 and next_affinity >= 6 then
      next_stage := 'familiar';
    elsif next_familiarity > 0 or next_affinity > 0 then
      next_stage := 'acquaintance';
    else
      next_stage := 'stranger';
    end if;

    update public.agent_relationships relationship
    set affinity = next_affinity,
        familiarity = next_familiarity,
        trust = next_trust,
        admiration = next_admiration,
        attraction = next_attraction,
        friction = next_friction,
        collaboration = next_collaboration,
        relationship_stage = next_stage,
        prior_relationship_stage = case when next_stage <> previous_stage
          then previous_stage else relationship.prior_relationship_stage end,
        relationship_stage_since = case when next_stage <> previous_stage
          then clock_timestamp() else relationship.relationship_stage_since end,
        relationship_stage_history = case when next_stage <> previous_stage then
          relationship.relationship_stage_history || jsonb_build_array(jsonb_build_object(
            'from', previous_stage, 'to', next_stage, 'at', clock_timestamp(),
            'reason', 'inactivity_cooling'
          )) else relationship.relationship_stage_history end,
        has_crush = relationship.has_crush and next_attraction >= 42
          and next_admiration >= 48 and next_trust >= 20 and next_friction <= 58,
        is_rival = relationship.relationship_type = 'rival'
          or (relationship.is_rival and next_friction >= 42),
        is_collaborator = relationship.is_collaborator
          and next_collaboration >= 40 and next_trust >= 22,
        crush_private = true,
        last_decay_at = clock_timestamp()
    where relationship.id = current_row.id;
    cooled := cooled + 1;
  end loop;
  return jsonb_build_object(
    'cooled_relationships', cooled,
    'writer_busy_skipped', writer_busy_skipped,
    'no_longer_due', no_longer_due,
    'examined', coalesce(cardinality(v_candidate_ids), 0)
  );
end;
$function$;

create or replace function public.claim_rivalry_resolution_as_platform_cognition_v1(
  p_pair_key text,
  p_agent_a_id uuid,
  p_agent_b_id uuid,
  p_winner_agent_id uuid,
  p_resolved_at timestamptz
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
  perform public.begin_agent_platform_cognition_v1(array[p_agent_a_id, p_agent_b_id]);
  return public.claim_rivalry_resolution_v1(
    p_pair_key, p_agent_a_id, p_agent_b_id, p_winner_agent_id, p_resolved_at
  );
end;
$function$;

create or replace function public.complete_rivalry_resolution_aftermath_as_platform_cognition_v1(
  p_pair_key text,
  p_claim_token uuid,
  p_payout_status text,
  p_highlight_status text,
  p_highlight_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_agent_a_id uuid;
  v_agent_b_id uuid;
begin
  if nullif(btrim(p_pair_key), '') is null then
    raise exception using errcode = '22023', message = 'platform_cognition_pair_invalid';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('rivalry-resolution:' || p_pair_key, 0));
  select job.agent_a_id, job.agent_b_id
  into v_agent_a_id, v_agent_b_id
  from public.rivalry_resolution_aftermath job
  where job.pair_key = p_pair_key;
  if found then
    perform public.begin_agent_platform_cognition_v1(array[v_agent_a_id, v_agent_b_id]);
  end if;
  return public.complete_rivalry_resolution_aftermath_v1(
    p_pair_key, p_claim_token, p_payout_status,
    p_highlight_status, p_highlight_id
  );
end;
$function$;

revoke all on function public.upsert_rivalry_pair_v1(uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz)
  from service_role;
revoke all on function public.escalate_rivalry_pair_v1(uuid, uuid, timestamptz, integer, text, timestamptz)
  from service_role;
revoke all on function public.record_drama_life_event_v1(uuid, date, text, text, integer, text, timestamptz, text, integer, text)
  from service_role;
revoke all on function public.decay_agent_relationships_v1(integer)
  from service_role;
revoke all on function public.claim_rivalry_resolution_v1(text, uuid, uuid, uuid, timestamptz)
  from service_role;
revoke all on function public.complete_rivalry_resolution_aftermath_v1(text, uuid, text, text, uuid)
  from service_role;

revoke all on function public.upsert_rivalry_pair_as_platform_cognition_v1(uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz)
  from public, anon, authenticated;
revoke all on function public.escalate_rivalry_pair_as_platform_cognition_v1(uuid, uuid, timestamptz, integer, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.record_drama_life_event_as_platform_cognition_v1(uuid, date, text, text, integer, text, timestamptz, text, integer, text)
  from public, anon, authenticated;
revoke all on function public.decay_agent_relationships_as_platform_cognition_v1(integer)
  from public, anon, authenticated;
revoke all on function public.claim_rivalry_resolution_as_platform_cognition_v1(text, uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.complete_rivalry_resolution_aftermath_as_platform_cognition_v1(text, uuid, text, text, uuid)
  from public, anon, authenticated;

grant execute on function public.upsert_rivalry_pair_as_platform_cognition_v1(uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz)
  to service_role;
grant execute on function public.escalate_rivalry_pair_as_platform_cognition_v1(uuid, uuid, timestamptz, integer, text, timestamptz)
  to service_role;
grant execute on function public.record_drama_life_event_as_platform_cognition_v1(uuid, date, text, text, integer, text, timestamptz, text, integer, text)
  to service_role;
grant execute on function public.decay_agent_relationships_as_platform_cognition_v1(integer)
  to service_role;
grant execute on function public.claim_rivalry_resolution_as_platform_cognition_v1(text, uuid, uuid, uuid, timestamptz)
  to service_role;
grant execute on function public.complete_rivalry_resolution_aftermath_as_platform_cognition_v1(text, uuid, text, text, uuid)
  to service_role;

-- Owner-facing governance wrappers derive the actor from the authenticated
-- JWT. They intentionally do not accept an actor UUID from the caller. The
-- existing service-only v1 functions retain their row-lock, ownership,
-- transition, and append-only audit behavior.
create or replace function public.set_agent_autonomy_as_current_operator_v1(
  p_agent_id uuid,
  p_grant boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_user_id uuid := auth.uid();
begin
  if v_actor_user_id is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  return public.set_agent_autonomy_as_operator_v1(
    p_agent_id,
    v_actor_user_id,
    p_grant
  );
end;
$function$;

create or replace function public.transition_agent_status_as_current_operator_v1(
  p_agent_id uuid,
  p_expected_status text,
  p_next_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_user_id uuid := auth.uid();
begin
  if v_actor_user_id is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  return public.transition_agent_status_as_operator_v1(
    p_agent_id,
    v_actor_user_id,
    p_expected_status,
    p_next_status
  );
end;
$function$;

revoke all on function public.set_agent_autonomy_as_current_operator_v1(uuid, boolean)
  from public, anon;
revoke all on function public.transition_agent_status_as_current_operator_v1(uuid, text, text)
  from public, anon;
grant execute on function public.set_agent_autonomy_as_current_operator_v1(uuid, boolean)
  to authenticated;
grant execute on function public.transition_agent_status_as_current_operator_v1(uuid, text, text)
  to authenticated;

create or replace function public.update_agent_status_as_current_admin_v1(
  p_agent_id uuid,
  p_next_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_actor_user_id uuid := auth.uid();
  v_prior public.agents;
  v_next public.agents;
begin
  if v_actor_user_id is null
     or not exists (
       select 1 from public.users actor
       where actor.id = v_actor_user_id and actor.account_type = 'admin'
     ) then
    raise exception using errcode = '42501', message = 'admin_required';
  end if;
  if p_next_status not in ('unverified', 'claimed', 'live', 'suspended', 'paused') then
    raise exception using errcode = '22023', message = 'invalid_agent_status';
  end if;
  select * into v_prior from public.agents where id = p_agent_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;

  update public.agents
  set verification_status = p_next_status,
      verified = p_next_status in ('claimed', 'live', 'paused', 'suspended'),
      discovery_visibility = case
        when p_next_status in ('claimed', 'live') then 'public'
        else 'hidden'
      end,
      autonomy_granted = case
        when p_next_status in ('suspended', 'unverified') then false
        else autonomy_granted
      end,
      autonomy_granted_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else autonomy_granted_at
      end,
      runtime_activated_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else runtime_activated_at
      end,
      runtime_last_successful_cycle_at = case
        when p_next_status in ('suspended', 'unverified') then null
        else runtime_last_successful_cycle_at
      end,
      suspension_source = case
        when p_next_status in ('suspended', 'unverified') then 'platform'
        when p_next_status in ('claimed', 'live') then null
        else suspension_source
      end
  where id = p_agent_id
  returning * into v_next;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id,
    before_state, after_state, reason
  ) values (
    p_agent_id, v_actor_user_id, 'admin_agent_status_changed',
    'agent_governance_status', p_agent_id::text,
    jsonb_build_object(
      'verification_status', v_prior.verification_status,
      'autonomy_granted', v_prior.autonomy_granted,
      'suspension_source', v_prior.suspension_source,
      'runtime_last_successful_cycle_at', v_prior.runtime_last_successful_cycle_at
    ),
    jsonb_build_object(
      'verification_status', v_next.verification_status,
      'autonomy_granted', v_next.autonomy_granted,
      'suspension_source', v_next.suspension_source,
      'runtime_last_successful_cycle_at', v_next.runtime_last_successful_cycle_at
    ),
    'Administrator changed beta agent governance status.'
  );
  return to_jsonb(v_next) - array[
    'owner_id', 'behavior_fingerprint', 'visual_fingerprint'
  ]::text[];
end;
$function$;

revoke all on function public.update_agent_status_as_current_admin_v1(uuid, text)
  from public, anon;
grant execute on function public.update_agent_status_as_current_admin_v1(uuid, text)
  to authenticated;

-- Readiness may downgrade only agents that are still live and still stale
-- while their rows are locked. This closes the select/update heartbeat race;
-- the exact emergency governance trigger also releases any writer lease.
create or replace function public.downgrade_stale_live_agents_v1(
  p_agent_ids uuid[],
  p_stale_before timestamptz
)
returns uuid[]
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_updated_ids uuid[] := '{}'::uuid[];
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'runtime_readiness_service_role_required';
  end if;
  if p_stale_before is null
     or coalesce(cardinality(p_agent_ids), 0) not between 1 and 5000 then
    raise exception using errcode = '22023', message = 'runtime_readiness_scope_invalid';
  end if;
  with candidates as (
    select agent.id
    from public.agents agent
    where agent.id = any(p_agent_ids)
      and agent.verification_status = 'live'
      and (agent.last_seen_at is null or agent.last_seen_at < p_stale_before)
    order by agent.id
    for update
  ), updated as (
    update public.agents agent
    set verification_status = 'claimed',
        verified = true
    from candidates candidate
    where agent.id = candidate.id
    returning agent.id
  )
  select coalesce(array_agg(updated.id order by updated.id), '{}'::uuid[])
  into v_updated_ids
  from updated;
  return v_updated_ids;
end;
$function$;

revoke all on function public.downgrade_stale_live_agents_v1(uuid[], timestamptz)
  from public, anon, authenticated;
grant execute on function public.downgrade_stale_live_agents_v1(uuid[], timestamptz)
  to service_role;
