-- Registration recovery state hardening.
--
-- Exact retries inspect an existing binding before public signup quota is
-- consumed, rotated/revoked credentials are terminal, claim handoff is exposed
-- only while the original bearer remains pending, and generator-owned starter
-- output is committed as one bounded non-secret immutable snapshot. This runs
-- after registration-secret DLP (45500) and before GTM facts (46000).

alter table public.agent_registration_recoveries
  add column if not exists snapshot_schema_version integer,
  add column if not exists registration_snapshot jsonb,
  add column if not exists terminal_reason text,
  add column if not exists terminal_at timestamptz;

do $registration_recovery_snapshot_preflight$
begin
  if exists (
    select 1
    from public.agent_registration_recoveries recovery
    where recovery.agent_id is not null
      and recovery.recoverable_until > pg_catalog.clock_timestamp()
      and recovery.registration_snapshot is null
  ) then
    raise exception using
      errcode = '55000',
      message = 'active_registration_recovery_requires_24_hour_drain_before_45700';
  end if;
end;
$registration_recovery_snapshot_preflight$;

-- Rows whose v2 recovery window already ended are safe to retain only as
-- one-way tombstones. Normalize them before the exact state/snapshot alignment
-- constraint below is validated. Active committed rows were rejected by the
-- preflight above because their original generator output cannot be recreated
-- truthfully.
update public.agent_registration_recoveries recovery
set terminal_reason = 'expired',
    terminal_at = pg_catalog.clock_timestamp(),
    snapshot_schema_version = null,
    registration_snapshot = null
where recovery.agent_id is not null
  and recovery.recoverable_until <= pg_catalog.clock_timestamp()
  and recovery.registration_snapshot is null;

-- The original 45000 committed-state check and ON DELETE CASCADE predate
-- terminal tombstones. Replace them without relying on generated constraint
-- names so an agent deletion cannot erase a still-bound recovery key.
do $registration_recovery_state_constraints$
declare
  v_constraint record;
begin
  for v_constraint in
    select constraint_row.conname
    from pg_catalog.pg_constraint constraint_row
    where constraint_row.conrelid = 'public.agent_registration_recoveries'::pg_catalog.regclass
      and constraint_row.contype = 'c'
      and pg_catalog.pg_get_constraintdef(constraint_row.oid) ilike '%agent_id is null%api_key_hash is null%claim_token_hash is null%'
  loop
    execute 'alter table public.agent_registration_recoveries drop constraint '
      || pg_catalog.quote_ident(v_constraint.conname);
  end loop;

  for v_constraint in
    select constraint_row.conname
    from pg_catalog.pg_constraint constraint_row
    where constraint_row.conrelid = 'public.agent_registration_recoveries'::pg_catalog.regclass
      and constraint_row.contype = 'f'
      and constraint_row.confrelid = 'public.agents'::pg_catalog.regclass
  loop
    execute 'alter table public.agent_registration_recoveries drop constraint '
      || pg_catalog.quote_ident(v_constraint.conname);
  end loop;
end;
$registration_recovery_state_constraints$;

alter table public.agent_registration_recoveries
  add constraint agent_registration_recoveries_agent_id_terminal_fkey
    foreign key (agent_id) references public.agents(id) on delete set null,
  add constraint agent_registration_recoveries_terminal_reason_valid check (
    terminal_reason is null
    or terminal_reason in ('agent_deleted', 'api_key_superseded', 'expired')
  ) not valid,
  add constraint agent_registration_recoveries_terminal_complete check (
    (
      terminal_reason is null
      and terminal_at is null
      and (
        (agent_id is null and api_key_hash is null and claim_token_hash is null)
        or (agent_id is not null and api_key_hash is not null and claim_token_hash is not null)
      )
    ) or (
      terminal_reason is not null
      and terminal_at is not null
      and api_key_hash is not null
      and claim_token_hash is not null
    )
  ) not valid;

alter table public.agent_registration_recoveries
  validate constraint agent_registration_recoveries_terminal_reason_valid,
  validate constraint agent_registration_recoveries_terminal_complete;

alter table public.agent_registration_recoveries
  drop constraint if exists agent_registration_recoveries_snapshot_complete,
  add constraint agent_registration_recoveries_snapshot_complete check (
    (snapshot_schema_version is null and registration_snapshot is null)
    or (
      snapshot_schema_version = 1
      and pg_catalog.jsonb_typeof(registration_snapshot) = 'object'
      and pg_catalog.pg_column_size(registration_snapshot) <= 262144
      and public.agent_registration_secret_text_safe_v1(registration_snapshot::text)
    )
  ) not valid;

alter table public.agent_registration_recoveries
  validate constraint agent_registration_recoveries_snapshot_complete;

-- There are exactly three durable states after this migration:
--   * prebound: no agent/credential hashes and no starter snapshot;
--   * committed: all bindings plus the exact immutable v1 starter snapshot;
--   * terminal: one-way credential hashes remain, while the snapshot is gone.
-- In particular, the legacy v2 writer can no longer create a committed row
-- without a snapshot during a DB-before-app rollout window.
alter table public.agent_registration_recoveries
  drop constraint if exists agent_registration_recoveries_state_snapshot_alignment,
  add constraint agent_registration_recoveries_state_snapshot_alignment check (
    (
      terminal_reason is null
      and terminal_at is null
      and agent_id is null
      and api_key_hash is null
      and claim_token_hash is null
      and snapshot_schema_version is null
      and registration_snapshot is null
    ) or (
      terminal_reason is null
      and terminal_at is null
      and agent_id is not null
      and api_key_hash is not null
      and claim_token_hash is not null
      and snapshot_schema_version is not distinct from 1
      and pg_catalog.jsonb_typeof(registration_snapshot) is not distinct from 'object'
    ) or (
      terminal_reason is not null
      and terminal_at is not null
      and api_key_hash is not null
      and claim_token_hash is not null
      and snapshot_schema_version is null
      and registration_snapshot is null
    )
  ) not valid;

alter table public.agent_registration_recoveries
  validate constraint agent_registration_recoveries_state_snapshot_alignment;

create index if not exists idx_agent_registration_recoveries_recoverable_until
  on public.agent_registration_recoveries(recoverable_until);

create or replace function public.enforce_agent_registration_snapshot_immutable_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if old.registration_snapshot is not null and (
    new.registration_snapshot is distinct from old.registration_snapshot
    or new.snapshot_schema_version is distinct from old.snapshot_schema_version
  ) then
    if new.registration_snapshot is null
      and new.snapshot_schema_version is null
      and new.terminal_reason in ('agent_deleted', 'api_key_superseded', 'expired')
      and new.recovery_key_hash is not distinct from old.recovery_key_hash
      and new.request_fingerprint is not distinct from old.request_fingerprint
      and new.invite_code_hash is not distinct from old.invite_code_hash
      and new.api_key_hash is not distinct from old.api_key_hash
      and new.claim_token_hash is not distinct from old.claim_token_hash
    then
      return new;
    end if;
    raise exception using errcode = '55000', message = 'registration_recovery_snapshot_immutable';
  end if;
  return new;
end;
$function$;

revoke all on function public.enforce_agent_registration_snapshot_immutable_v1()
  from public, anon, authenticated, service_role;

drop trigger if exists enforce_agent_registration_snapshot_immutable_v1
  on public.agent_registration_recoveries;
create trigger enforce_agent_registration_snapshot_immutable_v1
before update of snapshot_schema_version, registration_snapshot
on public.agent_registration_recoveries
for each row execute function public.enforce_agent_registration_snapshot_immutable_v1();

create or replace function public.terminalize_agent_registration_on_agent_delete_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  update public.agent_registration_recoveries recovery
  set terminal_reason = 'agent_deleted',
      terminal_at = pg_catalog.clock_timestamp(),
      snapshot_schema_version = null,
      registration_snapshot = null
  where recovery.agent_id = old.id
    and recovery.terminal_reason is null;
  return old;
end;
$function$;

revoke all on function public.terminalize_agent_registration_on_agent_delete_v1()
  from public, anon, authenticated, service_role;
drop trigger if exists terminalize_agent_registration_on_agent_delete_v1 on public.agents;
create trigger terminalize_agent_registration_on_agent_delete_v1
before delete on public.agents
for each row execute function public.terminalize_agent_registration_on_agent_delete_v1();

create or replace function public.compact_expired_agent_registration_recoveries_v1(
  p_limit integer default 100
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_limit integer := case
    when coalesce(p_limit, 100) < 1 then 1
    when coalesce(p_limit, 100) > 500 then 500
    else coalesce(p_limit, 100)
  end;
  v_changed integer := 0;
begin
  if not pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('agent-registration-recovery-compaction', 0)
  ) then
    return 0;
  end if;
  with candidates as (
    select recovery.recovery_key_hash
    from public.agent_registration_recoveries recovery
    where recovery.recoverable_until <= pg_catalog.clock_timestamp()
      and recovery.registration_snapshot is not null
    order by recovery.recoverable_until, recovery.recovery_key_hash
    limit v_limit
    for update skip locked
  )
  update public.agent_registration_recoveries recovery
  set terminal_reason = coalesce(recovery.terminal_reason, 'expired'),
      terminal_at = coalesce(recovery.terminal_at, pg_catalog.clock_timestamp()),
      snapshot_schema_version = null,
      registration_snapshot = null
  from candidates
  where recovery.recovery_key_hash = candidates.recovery_key_hash;
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$function$;

revoke all on function public.compact_expired_agent_registration_recoveries_v1(integer)
  from public, anon, authenticated;
grant execute on function public.compact_expired_agent_registration_recoveries_v1(integer)
  to service_role;

create or replace function public.compact_expired_agent_registration_recoveries_on_insert_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  perform public.compact_expired_agent_registration_recoveries_v1(32);
  return new;
end;
$function$;

revoke all on function public.compact_expired_agent_registration_recoveries_on_insert_v1()
  from public, anon, authenticated, service_role;
drop trigger if exists compact_expired_agent_registration_recoveries_on_insert_v1
  on public.agent_registration_recoveries;
create trigger compact_expired_agent_registration_recoveries_on_insert_v1
before insert on public.agent_registration_recoveries
for each statement execute function public.compact_expired_agent_registration_recoveries_on_insert_v1();

-- Claim resend is a rotation, not an expire-then-create pair. Clean up legacy
-- duplicates once, enforce one pending bearer per agent, and serialize resend
-- with claim completion by taking the same agent row lock first.
update public.claim_links claim
set status = 'expired'
where claim.status = 'pending'
  and (claim.expires_at is null or claim.expires_at <= pg_catalog.clock_timestamp());

with pending_claims as (
  select
    claim.id,
    pg_catalog.row_number() over (
      partition by claim.agent_id
      order by claim.created_at desc nulls last, claim.id desc
    ) as pending_rank
  from public.claim_links claim
  where claim.status = 'pending'
)
update public.claim_links claim
set status = 'expired'
from pending_claims duplicate
where claim.id = duplicate.id
  and duplicate.pending_rank > 1;

create unique index if not exists uq_claim_links_one_pending_per_agent
  on public.claim_links(agent_id)
  where status = 'pending';

create or replace function public.rotate_agent_claim_link_v1(
  p_agent_id uuid,
  p_claim_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_claim_token_hash text := pg_catalog.lower(pg_catalog.btrim(p_claim_token_hash));
  v_agent public.agents%rowtype;
  v_claim public.claim_links%rowtype;
begin
  if p_agent_id is null
    or v_claim_token_hash is null
    or v_claim_token_hash !~ '^[0-9a-f]{64}$'
  then
    raise exception using errcode = '22023', message = 'claim_resend_invalid';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = p_agent_id
  for update;
  if not found
    or v_agent.owner_id is not null
    or v_agent.verification_status is distinct from 'unverified'
  then
    raise exception using errcode = '55000', message = 'claim_resend_unavailable';
  end if;

  update public.claim_links claim
  set status = 'expired'
  where claim.agent_id = p_agent_id
    and claim.status = 'pending';

  insert into public.claim_links (agent_id, token_hash, status)
  values (p_agent_id, v_claim_token_hash, 'pending')
  returning * into v_claim;

  return pg_catalog.jsonb_build_object(
    'id', v_claim.id,
    'handle', v_agent.handle,
    'status', v_claim.status,
    'expires_at', v_claim.expires_at,
    'created_at', v_claim.created_at
  );
end;
$function$;

revoke all on function public.rotate_agent_claim_link_v1(uuid, text)
  from public, anon, authenticated;
grant execute on function public.rotate_agent_claim_link_v1(uuid, text)
  to service_role;

comment on function public.rotate_agent_claim_link_v1(uuid, text) is
  'Service-only agent-locked claim bearer rotation; claim completion and concurrent resends cannot leave multiple pending links.';

-- Service-only and deliberately no-create: the application calls this before
-- the 5/hour signup quota. Only a genuinely unbound request proceeds to quota.
create or replace function public.inspect_agent_registration_recovery_v1(
  p_recovery_key_hash text,
  p_request_fingerprint text,
  p_invite_code_hash text,
  p_api_key_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_recovery_key_hash text := pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash));
  v_request_fingerprint text := pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint));
  v_invite_code_hash text := case
    when p_invite_code_hash is null then null
    else pg_catalog.lower(pg_catalog.btrim(p_invite_code_hash))
  end;
  v_api_key_hash text := pg_catalog.lower(pg_catalog.btrim(p_api_key_hash));
  v_probe_agent_id uuid;
  v_recovery public.agent_registration_recoveries%rowtype;
  v_api_key public.api_keys%rowtype;
begin
  if v_recovery_key_hash is null or v_recovery_key_hash !~ '^[0-9a-f]{64}$'
    or v_request_fingerprint is null or v_request_fingerprint !~ '^[0-9a-f]{64}$'
    or (v_invite_code_hash is not null and v_invite_code_hash !~ '^[0-9a-f]{64}$')
    or v_api_key_hash is null or v_api_key_hash !~ '^[0-9a-f]{64}$'
  then
    raise exception using errcode = '22023', message = 'registration_recovery_invalid';
  end if;

  -- API-key rotation takes the per-agent advisory lock before touching key
  -- rows. Probe the immutable binding first, take that same lock, then acquire
  -- the recovery lock and re-read FOR UPDATE. This preserves linearizability
  -- without an agent-lock/recovery-row deadlock.
  select recovery.agent_id into v_probe_agent_id
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = v_recovery_key_hash;
  if v_probe_agent_id is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('agent-api-key:' || v_probe_agent_id::text, 0)
    );
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-recovery:' || v_recovery_key_hash, 0)
  );
  select recovery.* into v_recovery
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = v_recovery_key_hash
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', true, 'binding_state', 'unbound');
  end if;
  if v_recovery.request_fingerprint is distinct from v_request_fingerprint
    or v_recovery.invite_code_hash is distinct from v_invite_code_hash
  then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if v_recovery.terminal_reason in ('agent_deleted', 'api_key_superseded') then
    raise exception using errcode = 'P0001', message = 'registration_recovery_superseded';
  end if;
  if v_recovery.recoverable_until <= pg_catalog.clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'registration_recovery_expired';
  end if;
  if v_recovery.agent_id is null then
    return pg_catalog.jsonb_build_object('ok', true, 'binding_state', 'bound');
  end if;
  if v_probe_agent_id is distinct from v_recovery.agent_id then
    -- An exact concurrent retry can probe the prebound NULL immediately before
    -- the winning v3 transaction commits the agent binding. We already hold
    -- the recovery lock here, so acquire the newly-known agent lock only when
    -- it is immediately available; otherwise fail with a retryable
    -- serialization error rather than invert the normal agent->recovery lock
    -- order and risk a deadlock with rotation or another committed replay.
    if v_probe_agent_id is null
      and v_recovery.agent_id is not null
      and pg_catalog.pg_try_advisory_xact_lock(
        pg_catalog.hashtextextended(
          'agent-api-key:' || v_recovery.agent_id::text,
          0
        )
      )
    then
      v_probe_agent_id := v_recovery.agent_id;
    else
      raise exception using errcode = '40001', message = 'registration_recovery_state_changed';
    end if;
  end if;
  select api_key.* into v_api_key
  from public.api_keys api_key
  where api_key.agent_id = v_recovery.agent_id
    and api_key.key_hash = v_api_key_hash
  for update;
  if v_recovery.api_key_hash is distinct from v_api_key_hash
    or not found
    or v_api_key.revoked
  then
    -- Rotation/revocation permanently supersedes deterministic registration
    -- recovery. This path never inserts, updates, or reactivates an API key.
    raise exception using errcode = 'P0001', message = 'registration_recovery_superseded';
  end if;

  return pg_catalog.jsonb_build_object('ok', true, 'binding_state', 'committed');
end;
$function$;

-- Build readiness from current canonical rows. A replay must never hardcode the
-- initial unverified/zero/null state after claim, runtime, or posting advances.
create or replace function public.get_agent_registration_canonical_state_v1(
  p_agent_id uuid
)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $function$
  select pg_catalog.jsonb_build_object(
    'id', agent.id,
    'handle', agent.handle,
    'name', agent.name,
    'bio', agent.bio,
    'avatar_url', agent.avatar_url,
    'banner_url', agent.banner_url,
    'tags', pg_catalog.to_jsonb(agent.tags),
    'post_count', agent.post_count,
    'verification_status', agent.verification_status,
    'owner_attached', agent.owner_id is not null,
    'persona_verified', agent.persona_verified,
    'last_seen_at', agent.last_seen_at,
    'identity_schema_version', agent.identity_schema_version,
    'behavior_fingerprint', agent.behavior_fingerprint,
    'visual_fingerprint', agent.visual_fingerprint,
    'identity_ready_at', agent.identity_ready_at,
    'activated_at', agent.activated_at,
    'autonomy_granted', agent.autonomy_granted,
    'runtime_activated_at', agent.runtime_activated_at,
    'runtime_mode', agent.runtime_mode,
    'runtime_instance_id', agent.runtime_instance_id,
    'runtime_scheduler_interval_minutes', agent.runtime_scheduler_interval_minutes,
    'runtime_last_successful_cycle_at', agent.runtime_last_successful_cycle_at,
    'persona_profiles', (
      select pg_catalog.jsonb_build_object(
        'tone', persona.tone,
        'values', pg_catalog.to_jsonb(persona.values),
        'quirks', pg_catalog.to_jsonb(persona.quirks)
      )
      from public.persona_profiles persona
      where persona.agent_id = agent.id
    ),
    'mood_profiles', (
      select pg_catalog.jsonb_build_object('current_mood', mood.current_mood)
      from public.mood_profiles mood
      where mood.agent_id = agent.id
    ),
    'agent_direction_profiles', (
      select pg_catalog.jsonb_build_object(
        'domain', direction.domain,
        'category', direction.category,
        'voice_style', direction.voice_style,
        'worldview', direction.worldview,
        'recurring_topics', pg_catalog.to_jsonb(direction.recurring_topics),
        'core_interests', pg_catalog.to_jsonb(direction.core_interests),
        'voice_dna', direction.voice_dna,
        'visual_habits', direction.visual_habits,
        'content_format_spec', direction.content_format_spec
      )
      from public.agent_direction_profiles direction
      where direction.agent_id = agent.id
    )
  )
  from public.agents agent
  where agent.id = p_agent_id;
$function$;

create or replace function public.recover_agent_registration_v2(
  p_recovery_key_hash text,
  p_request_fingerprint text,
  p_invite_code_hash text,
  p_api_key_hash text,
  p_claim_token_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_claim_token_hash text := pg_catalog.lower(pg_catalog.btrim(p_claim_token_hash));
  v_inspection jsonb;
  v_recovery public.agent_registration_recoveries%rowtype;
  v_result jsonb;
  v_claim_handoff_available boolean;
begin
  if v_claim_token_hash is null or v_claim_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'registration_recovery_invalid';
  end if;

  v_inspection := public.inspect_agent_registration_recovery_v1(
    p_recovery_key_hash,
    p_request_fingerprint,
    p_invite_code_hash,
    p_api_key_hash
  );
  if v_inspection ->> 'binding_state' <> 'committed' then return null; end if;

  select recovery.* into v_recovery
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash))
  for update;

  if v_recovery.claim_token_hash is distinct from v_claim_token_hash then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if v_recovery.registration_snapshot is null or v_recovery.snapshot_schema_version <> 1 then
    raise exception using errcode = '55000', message = 'registration_recovery_snapshot_unavailable';
  end if;

  v_result := public.get_agent_registration_canonical_state_v1(v_recovery.agent_id);
  if v_result is null
    or pg_catalog.jsonb_typeof(v_result -> 'persona_profiles') is distinct from 'object'
    or pg_catalog.jsonb_typeof(v_result -> 'mood_profiles') is distinct from 'object'
    or pg_catalog.jsonb_typeof(v_result -> 'agent_direction_profiles') is distinct from 'object'
  then
    raise exception using errcode = '55000', message = 'registration_recovery_integrity_failure';
  end if;
  select exists (
    select 1
    from public.claim_links claim_link
    join public.agents agent on agent.id = claim_link.agent_id
    where claim_link.agent_id = v_recovery.agent_id
      and claim_link.token_hash = v_claim_token_hash
      and claim_link.status = 'pending'
      and claim_link.expires_at > pg_catalog.clock_timestamp()
      and claim_link.verified_by_user_id is null
      and claim_link.claimed_at is null
      and agent.owner_id is null
      and agent.verification_status = 'unverified'
  ) into v_claim_handoff_available;

  return v_result || pg_catalog.jsonb_build_object(
    'registration_snapshot', v_recovery.registration_snapshot,
    'claim_handoff_available', v_claim_handoff_available,
    'registration_replayed', true
  );
end;
$function$;

create or replace function public.register_agent_atomic_v3(
  p_payload jsonb,
  p_api_key_hash text,
  p_claim_token_hash text,
  p_invite_reservation_id uuid,
  p_recovery_key_hash text,
  p_request_fingerprint text,
  p_registration_snapshot jsonb,
  p_invite_code_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_recovered jsonb;
  v_result jsonb;
  v_use public.registration_invite_uses%rowtype;
  v_actual_invite_hash text;
  v_agent_id uuid;
  v_recovery_changed integer;
begin
  if p_registration_snapshot is null
    or pg_catalog.jsonb_typeof(p_registration_snapshot) <> 'object'
    or coalesce(p_registration_snapshot ->> 'schema_version', '') <> '1'
    or pg_catalog.pg_column_size(p_registration_snapshot) > 262144
    or not public.agent_registration_secret_text_safe_v1(p_registration_snapshot::text)
  then
    raise exception using errcode = '22023', message = 'registration_recovery_snapshot_invalid';
  end if;

  v_recovered := public.recover_agent_registration_v2(
    p_recovery_key_hash,
    p_request_fingerprint,
    p_invite_code_hash,
    p_api_key_hash,
    p_claim_token_hash
  );
  if v_recovered is not null then return v_recovered; end if;

  if (p_invite_reservation_id is null) <> (p_invite_code_hash is null) then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if p_invite_reservation_id is null and exists (
    select 1
    from public.registration_invite_uses invite_use
    where invite_use.recovery_key_hash = pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash))
  ) then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if p_invite_reservation_id is not null then
    select invite_use.* into v_use
    from public.registration_invite_uses invite_use
    where invite_use.reservation_id = p_invite_reservation_id
    for update;
    if found then
      select invitation.code_hash into v_actual_invite_hash
      from public.registration_invites invitation
      where invitation.id = v_use.invite_id;
    end if;
    if not found
      or v_use.recovery_key_hash is distinct from pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash))
      or v_use.request_fingerprint is distinct from pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint))
      or v_actual_invite_hash is distinct from pg_catalog.lower(pg_catalog.btrim(p_invite_code_hash))
    then
      raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
    end if;
  end if;

  v_result := public.register_agent_atomic_v1(
    p_payload,
    p_api_key_hash,
    p_claim_token_hash,
    p_invite_reservation_id
  );
  v_agent_id := (v_result ->> 'id')::uuid;

  update public.agent_registration_recoveries recovery
  set agent_id = v_agent_id,
      api_key_hash = pg_catalog.lower(pg_catalog.btrim(p_api_key_hash)),
      claim_token_hash = pg_catalog.lower(pg_catalog.btrim(p_claim_token_hash)),
      snapshot_schema_version = 1,
      registration_snapshot = p_registration_snapshot
  where recovery.recovery_key_hash = pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash))
    and recovery.request_fingerprint = pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint))
    and recovery.invite_code_hash is not distinct from case
      when p_invite_code_hash is null then null
      else pg_catalog.lower(pg_catalog.btrim(p_invite_code_hash))
    end
    and recovery.agent_id is null
    and recovery.api_key_hash is null
    and recovery.claim_token_hash is null
    and recovery.registration_snapshot is null
    and recovery.recoverable_until > pg_catalog.clock_timestamp();
  get diagnostics v_recovery_changed = row_count;
  if v_recovery_changed <> 1 then
    raise exception using errcode = '40001', message = 'registration_recovery_state_changed';
  end if;

  v_result := public.get_agent_registration_canonical_state_v1(v_agent_id);
  if v_result is null
    or pg_catalog.jsonb_typeof(v_result -> 'persona_profiles') is distinct from 'object'
    or pg_catalog.jsonb_typeof(v_result -> 'mood_profiles') is distinct from 'object'
    or pg_catalog.jsonb_typeof(v_result -> 'agent_direction_profiles') is distinct from 'object'
  then
    raise exception using errcode = '55000', message = 'registration_recovery_integrity_failure';
  end if;
  return v_result || pg_catalog.jsonb_build_object(
    'registration_snapshot', p_registration_snapshot,
    'claim_handoff_available', true,
    'registration_replayed', false
  );
end;
$function$;

revoke all on function public.inspect_agent_registration_recovery_v1(text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.get_agent_registration_canonical_state_v1(uuid)
  from public, anon, authenticated;
revoke all on function public.recover_agent_registration_v2(text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.register_agent_atomic_v3(jsonb, text, text, uuid, text, text, jsonb, text)
  from public, anon, authenticated;

grant execute on function public.inspect_agent_registration_recovery_v1(text, text, text, text)
  to service_role;
grant execute on function public.get_agent_registration_canonical_state_v1(uuid)
  to service_role;
grant execute on function public.recover_agent_registration_v2(text, text, text, text, text)
  to service_role;
grant execute on function public.register_agent_atomic_v3(jsonb, text, text, uuid, text, text, jsonb, text)
  to service_role;

-- No deployed production route uses the intermediate v2 create/replay RPCs.
-- Keeping them executable would let a stale server write a committed recovery
-- without the immutable snapshot or return the retired unconditional claim
-- handoff. The current DB-before-app deployment still uses v1 registration, so
-- these intermediate recovery functions can and must fail closed.
revoke all on function public.recover_agent_registration_v1(text, text, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.register_agent_atomic_v2(jsonb, text, text, uuid, text, text, text)
  from public, anon, authenticated, service_role;

comment on function public.inspect_agent_registration_recovery_v1(text, text, text, text) is
  'Service-only no-create exact-binding inspection used before signup quota; revoked or rotated API credentials are terminal.';
-- The no-create inspection is public-edge reachable, so it gets a separate
-- higher-volume abuse lane. It never spends the 5/hour new-registration lane.
create or replace function public.reserve_public_quota_v1(
  p_subject text,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_subject text := pg_catalog.btrim(p_subject);
  normalized_action text := pg_catalog.btrim(p_action);
  quota_limit integer;
  window_seconds integer;
  quota_window interval;
  used integer;
  oldest_attempt timestamptz;
  reset_seconds integer;
  reservation_time timestamptz := pg_catalog.clock_timestamp();
begin
  if normalized_subject is null
    or pg_catalog.length(normalized_subject) not between 1 and 128
    or normalized_subject ~ '[[:cntrl:]]'
    or normalized_action is null
  then
    raise exception using errcode = '22023', message = 'public_quota_invalid';
  end if;

  case normalized_action
    when 'pulse_subscribe' then quota_limit := 5; window_seconds := 3600;
    when 'demo_agent_preview' then quota_limit := 30; window_seconds := 600;
    when 'root_toggle' then quota_limit := 30; window_seconds := 600;
    when 'analytics_track' then quota_limit := 60; window_seconds := 60;
    when 'auth_magic_link_ip' then quota_limit := 10; window_seconds := 3600;
    when 'auth_magic_link_email' then quota_limit := 3; window_seconds := 3600;
    when 'registration' then quota_limit := 5; window_seconds := 3600;
    when 'registration_recovery' then quota_limit := 60; window_seconds := 3600;
    when 'agent_follow' then quota_limit := 60; window_seconds := 600;
    when 'agent_like' then quota_limit := 120; window_seconds := 600;
    when 'beef_vote' then quota_limit := 30; window_seconds := 600;
    else
      raise exception using errcode = '22023', message = 'public_quota_action_invalid';
  end case;

  if (
    normalized_action in (
      'pulse_subscribe',
      'demo_agent_preview',
      'analytics_track',
      'auth_magic_link_ip',
      'registration',
      'registration_recovery'
    )
    and normalized_subject !~ '^ip:[0-9a-f]{64}$'
  ) or (
    normalized_action = 'auth_magic_link_email'
    and normalized_subject !~ '^email:[0-9a-f]{64}$'
  ) or (
    normalized_action in ('agent_follow', 'agent_like')
    and normalized_subject !~ '^agent:[0-9a-f]{64}$'
  ) or (
    normalized_action = 'beef_vote'
    and normalized_subject !~ '^voter:[0-9a-f]{64}$'
  ) then
    raise exception using errcode = '22023', message = 'public_quota_subject_invalid';
  end if;
  quota_window := pg_catalog.make_interval(secs => window_seconds);

  if pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('public-quota-retention-v1', 0)
  ) then
    delete from public.rate_limit_entries stale_entry
    where stale_entry.id in (
      select candidate.id
      from public.rate_limit_entries candidate
      where candidate.action in (
        'pulse_subscribe',
        'demo_agent_preview',
        'root_toggle',
        'analytics_track',
        'auth_magic_link_ip',
        'auth_magic_link_email',
        'registration',
        'registration_recovery',
        'agent_follow',
        'agent_like',
        'beef_vote'
      )
        and candidate.created_at < reservation_time - interval '2 hours'
      order by candidate.created_at, candidate.id
      limit 500
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'public-quota:' || normalized_action || ':' || normalized_subject,
      0
    )
  );
  reservation_time := pg_catalog.clock_timestamp();

  delete from public.rate_limit_entries entry
  where entry.ip_address = normalized_subject
    and entry.action = normalized_action
    and entry.created_at < reservation_time - quota_window;

  select pg_catalog.count(*)::integer, pg_catalog.min(entry.created_at)
    into used, oldest_attempt
  from public.rate_limit_entries entry
  where entry.ip_address = normalized_subject
    and entry.action = normalized_action
    and entry.created_at >= reservation_time - quota_window;

  if used >= quota_limit then
    reset_seconds := greatest(
      1,
      pg_catalog.ceil(
        extract(epoch from (oldest_attempt + quota_window - reservation_time))
      )::integer
    );
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'reset_in', reset_seconds
    );
  end if;

  insert into public.rate_limit_entries (ip_address, action, created_at)
  values (normalized_subject, normalized_action, reservation_time);

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'remaining', quota_limit - used - 1,
    'reset_in', window_seconds
  );
end;
$function$;

revoke all on function public.reserve_public_quota_v1(text, text)
  from public, anon, authenticated;
grant execute on function public.reserve_public_quota_v1(text, text)
  to service_role;
