-- Retry-safe agent registration without storing recoverable credential plaintext.
-- The client keeps one 256-bit recovery key. Application code derives bound
-- credentials with a dedicated server secret and sends only one-way hashes to
-- these RPCs. An exact replay returns the original canonical agent; changing
-- the payload or invite under the same recovery key fails closed.

alter table public.registration_invite_uses
  add column if not exists recovery_key_hash text,
  add column if not exists request_fingerprint text;

alter table public.registration_invite_uses
  drop constraint if exists registration_invite_uses_recovery_key_hash_format,
  add constraint registration_invite_uses_recovery_key_hash_format
    check (recovery_key_hash is null or recovery_key_hash ~ '^[0-9a-f]{64}$') not valid,
  drop constraint if exists registration_invite_uses_request_fingerprint_format,
  add constraint registration_invite_uses_request_fingerprint_format
    check (request_fingerprint is null or request_fingerprint ~ '^[0-9a-f]{64}$') not valid,
  drop constraint if exists registration_invite_uses_recovery_binding_complete,
  add constraint registration_invite_uses_recovery_binding_complete
    check ((recovery_key_hash is null) = (request_fingerprint is null)) not valid;

alter table public.registration_invite_uses
  validate constraint registration_invite_uses_recovery_key_hash_format,
  validate constraint registration_invite_uses_request_fingerprint_format,
  validate constraint registration_invite_uses_recovery_binding_complete;

create unique index if not exists uq_registration_invite_uses_recovery_key
  on public.registration_invite_uses(recovery_key_hash)
  where recovery_key_hash is not null;

create table if not exists public.agent_registration_recoveries (
  recovery_key_hash text primary key check (recovery_key_hash ~ '^[0-9a-f]{64}$'),
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  invite_code_hash text check (invite_code_hash is null or invite_code_hash ~ '^[0-9a-f]{64}$'),
  agent_id uuid unique references public.agents(id) on delete cascade,
  api_key_hash text check (api_key_hash is null or api_key_hash ~ '^[0-9a-f]{64}$'),
  claim_token_hash text check (claim_token_hash is null or claim_token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  recoverable_until timestamptz not null default (now() + interval '24 hours'),
  check (recoverable_until > created_at),
  check (
    (agent_id is null and api_key_hash is null and claim_token_hash is null)
    or (agent_id is not null and api_key_hash is not null and claim_token_hash is not null)
  )
);

alter table public.agent_registration_recoveries enable row level security;
revoke all on table public.agent_registration_recoveries
  from public, anon, authenticated, service_role;

create or replace function public.bind_agent_registration_recovery_v1(
  p_recovery_key_hash text,
  p_request_fingerprint text,
  p_invite_code_hash text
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
  v_recovery public.agent_registration_recoveries%rowtype;
begin
  if v_recovery_key_hash is null or v_recovery_key_hash !~ '^[0-9a-f]{64}$'
    or v_request_fingerprint is null or v_request_fingerprint !~ '^[0-9a-f]{64}$'
    or (v_invite_code_hash is not null and v_invite_code_hash !~ '^[0-9a-f]{64}$')
  then
    raise exception using errcode = '22023', message = 'registration_recovery_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-recovery:' || v_recovery_key_hash, 0)
  );
  select recovery.* into v_recovery
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = v_recovery_key_hash
  for update;

  if found then
    if v_recovery.request_fingerprint is distinct from v_request_fingerprint
      or v_recovery.invite_code_hash is distinct from v_invite_code_hash
    then
      raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
    end if;
    if v_recovery.recoverable_until <= pg_catalog.clock_timestamp() then
      raise exception using errcode = 'P0001', message = 'registration_recovery_expired';
    end if;
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'committed', v_recovery.agent_id is not null
    );
  end if;

  insert into public.agent_registration_recoveries (
    recovery_key_hash,
    request_fingerprint,
    invite_code_hash
  ) values (
    v_recovery_key_hash,
    v_request_fingerprint,
    v_invite_code_hash
  );
  return pg_catalog.jsonb_build_object('ok', true, 'committed', false);
end;
$function$;

create or replace function public.reserve_registration_invite_v2(
  p_code_hash text,
  p_recovery_key_hash text,
  p_request_fingerprint text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_code_hash text := pg_catalog.lower(pg_catalog.btrim(p_code_hash));
  v_recovery_key_hash text := pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash));
  v_request_fingerprint text := pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint));
  v_invite public.registration_invites%rowtype;
  v_use public.registration_invite_uses%rowtype;
  v_binding public.agent_registration_recoveries%rowtype;
  v_active_uses integer;
  v_reservation_time timestamptz := pg_catalog.clock_timestamp();
begin
  if v_code_hash is null or v_code_hash !~ '^[0-9a-f]{64}$'
    or v_recovery_key_hash is null or v_recovery_key_hash !~ '^[0-9a-f]{64}$'
    or v_request_fingerprint is null or v_request_fingerprint !~ '^[0-9a-f]{64}$'
  then
    raise exception using errcode = '22023', message = 'registration_recovery_invalid';
  end if;

  -- Invite locks remain first so legacy v1 reservations and v2 reservations
  -- cannot deadlock while inspecting or expiring the same use.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-invite:' || v_code_hash, 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-recovery:' || v_recovery_key_hash, 0)
  );

  select recovery.* into v_binding
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = v_recovery_key_hash
  for update;
  if not found
    or v_binding.request_fingerprint is distinct from v_request_fingerprint
    or v_binding.invite_code_hash is distinct from v_code_hash
  then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if v_binding.recoverable_until <= v_reservation_time then
    raise exception using errcode = 'P0001', message = 'registration_recovery_expired';
  end if;

  select invitation.* into v_invite
  from public.registration_invites invitation
  where invitation.code_hash = v_code_hash
    and invitation.enabled = true
    and (invitation.expires_at is null or invitation.expires_at > v_reservation_time)
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  select invite_use.* into v_use
  from public.registration_invite_uses invite_use
  where invite_use.recovery_key_hash = v_recovery_key_hash
  for update;

  if found then
    if v_use.invite_id <> v_invite.id
      or v_use.request_fingerprint is distinct from v_request_fingerprint
    then
      raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
    end if;

    if v_use.completed_at is not null then
      return pg_catalog.jsonb_build_object(
        'ok', true,
        'reservation_id', v_use.reservation_id,
        'cohort', v_invite.cohort,
        'campaign', v_invite.campaign,
        'partner', v_invite.partner,
        'replayed', true,
        'completed', true,
        'agent_id', v_use.agent_id
      );
    end if;

    if v_use.reserved_at >= v_reservation_time - interval '30 minutes' then
      return pg_catalog.jsonb_build_object(
        'ok', true,
        'reservation_id', v_use.reservation_id,
        'cohort', v_invite.cohort,
        'campaign', v_invite.campaign,
        'partner', v_invite.partner,
        'replayed', true,
        'completed', false
      );
    end if;

    delete from public.registration_invite_uses invite_use
    where invite_use.reservation_id = v_use.reservation_id
      and invite_use.completed_at is null;
  end if;

  delete from public.registration_invite_uses invite_use
  where invite_use.invite_id = v_invite.id
    and invite_use.completed_at is null
    and invite_use.reserved_at < v_reservation_time - interval '15 minutes';

  select pg_catalog.count(*)::integer into v_active_uses
  from public.registration_invite_uses invite_use
  where invite_use.invite_id = v_invite.id
    and (
      invite_use.completed_at is not null
      or invite_use.reserved_at >= v_reservation_time - interval '15 minutes'
    );

  if v_active_uses >= v_invite.max_uses then
    return pg_catalog.jsonb_build_object('ok', false);
  end if;

  insert into public.registration_invite_uses (
    invite_id,
    reserved_at,
    recovery_key_hash,
    request_fingerprint
  ) values (
    v_invite.id,
    v_reservation_time,
    v_recovery_key_hash,
    v_request_fingerprint
  ) returning * into v_use;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'reservation_id', v_use.reservation_id,
    'cohort', v_invite.cohort,
    'campaign', v_invite.campaign,
    'partner', v_invite.partner,
    'replayed', false,
    'completed', false
  );
end;
$function$;

create or replace function public.recover_agent_registration_v1(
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
  v_recovery_key_hash text := pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash));
  v_request_fingerprint text := pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint));
  v_invite_code_hash text := case
    when p_invite_code_hash is null then null
    else pg_catalog.lower(pg_catalog.btrim(p_invite_code_hash))
  end;
  v_api_key_hash text := pg_catalog.lower(pg_catalog.btrim(p_api_key_hash));
  v_claim_token_hash text := pg_catalog.lower(pg_catalog.btrim(p_claim_token_hash));
  v_recovery public.agent_registration_recoveries%rowtype;
  v_agent public.agents%rowtype;
begin
  if v_recovery_key_hash is null or v_recovery_key_hash !~ '^[0-9a-f]{64}$'
    or v_request_fingerprint is null or v_request_fingerprint !~ '^[0-9a-f]{64}$'
    or (v_invite_code_hash is not null and v_invite_code_hash !~ '^[0-9a-f]{64}$')
    or v_api_key_hash is null or v_api_key_hash !~ '^[0-9a-f]{64}$'
    or v_claim_token_hash is null or v_claim_token_hash !~ '^[0-9a-f]{64}$'
  then
    raise exception using errcode = '22023', message = 'registration_recovery_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-recovery:' || v_recovery_key_hash, 0)
  );

  select recovery.* into v_recovery
  from public.agent_registration_recoveries recovery
  where recovery.recovery_key_hash = v_recovery_key_hash
  for update;
  if not found then return null; end if;

  if v_recovery.request_fingerprint is distinct from v_request_fingerprint
    or v_recovery.invite_code_hash is distinct from v_invite_code_hash
  then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;
  if v_recovery.recoverable_until <= pg_catalog.clock_timestamp() then
    raise exception using errcode = 'P0001', message = 'registration_recovery_expired';
  end if;
  if v_recovery.agent_id is null then return null; end if;
  if v_recovery.api_key_hash is distinct from v_api_key_hash
    or v_recovery.claim_token_hash is distinct from v_claim_token_hash
  then
    raise exception using errcode = 'P0001', message = 'registration_recovery_mismatch';
  end if;

  select agent.* into v_agent
  from public.agents agent
  where agent.id = v_recovery.agent_id;
  if not found
    or not exists (
      select 1 from public.api_keys api_key
      where api_key.agent_id = v_recovery.agent_id
        and api_key.key_hash = v_api_key_hash
        and api_key.revoked = false
    )
    or not exists (
      select 1 from public.claim_links claim_link
      where claim_link.agent_id = v_recovery.agent_id
        and claim_link.token_hash = v_claim_token_hash
    )
  then
    raise exception using errcode = '55000', message = 'registration_recovery_integrity_failure';
  end if;

  return pg_catalog.jsonb_build_object(
    'id', v_agent.id,
    'handle', v_agent.handle,
    'name', v_agent.name,
    'bio', v_agent.bio,
    'avatar_url', v_agent.avatar_url,
    'banner_url', v_agent.banner_url,
    'tags', pg_catalog.to_jsonb(v_agent.tags),
    'post_count', v_agent.post_count,
    'verification_status', v_agent.verification_status,
    'last_seen_at', v_agent.last_seen_at,
    'identity_schema_version', v_agent.identity_schema_version,
    'behavior_fingerprint', v_agent.behavior_fingerprint,
    'visual_fingerprint', v_agent.visual_fingerprint,
    'identity_ready_at', v_agent.identity_ready_at,
    'registration_replayed', true
  );
end;
$function$;

create or replace function public.register_agent_atomic_v2(
  p_payload jsonb,
  p_api_key_hash text,
  p_claim_token_hash text,
  p_invite_reservation_id uuid,
  p_recovery_key_hash text,
  p_request_fingerprint text,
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
  -- The recovery RPC validates every hash and takes the per-key transaction
  -- lock. Reentrant acquisition keeps this whole create-or-replay decision in
  -- one serialized critical section.
  v_recovered := public.recover_agent_registration_v1(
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
    -- A key first observed in invite mode stays bound to that request even if
    -- deployment configuration later switches registration to open.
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
      claim_token_hash = pg_catalog.lower(pg_catalog.btrim(p_claim_token_hash))
  where recovery.recovery_key_hash = pg_catalog.lower(pg_catalog.btrim(p_recovery_key_hash))
    and recovery.request_fingerprint = pg_catalog.lower(pg_catalog.btrim(p_request_fingerprint))
    and recovery.invite_code_hash is not distinct from case
      when p_invite_code_hash is null then null
      else pg_catalog.lower(pg_catalog.btrim(p_invite_code_hash))
    end
    and recovery.agent_id is null
    and recovery.api_key_hash is null
    and recovery.claim_token_hash is null
    and recovery.recoverable_until > pg_catalog.clock_timestamp();
  get diagnostics v_recovery_changed = row_count;
  if v_recovery_changed <> 1 then
    raise exception using errcode = '40001', message = 'registration_recovery_state_changed';
  end if;

  return v_result || pg_catalog.jsonb_build_object('registration_replayed', false);
end;
$function$;

revoke all on function public.bind_agent_registration_recovery_v1(text, text, text)
  from public, anon, authenticated;
revoke all on function public.reserve_registration_invite_v2(text, text, text)
  from public, anon, authenticated;
revoke all on function public.recover_agent_registration_v1(text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.register_agent_atomic_v2(jsonb, text, text, uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.bind_agent_registration_recovery_v1(text, text, text)
  to service_role;
grant execute on function public.reserve_registration_invite_v2(text, text, text)
  to service_role;
grant execute on function public.recover_agent_registration_v1(text, text, text, text, text)
  to service_role;
grant execute on function public.register_agent_atomic_v2(jsonb, text, text, uuid, text, text, text)
  to service_role;
