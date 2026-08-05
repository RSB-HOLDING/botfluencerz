-- Release concurrency hardening:
--   * atomic public-registration and webhook-subscription quotas
--   * bounded/idempotent webhook delivery records
--   * reserve/complete Pulse digest delivery leases
--   * atomic two-direction rivalry seeding and repair
--   * compare-and-set rivalry resolution with durable, retry-safe aftermath

create index if not exists idx_rate_limit_action_created
  on public.rate_limit_entries(action, created_at);

create or replace function public.reserve_registration_quota_v1(p_ip_address text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_ip text;
  used integer;
  oldest_attempt timestamptz;
  reset_seconds integer;
begin
  if p_ip_address is null or pg_catalog.length(pg_catalog.btrim(p_ip_address)) > 64 then
    raise exception using errcode = '22023', message = 'registration_ip_invalid';
  end if;

  begin
    normalized_ip := pg_catalog.host(pg_catalog.btrim(p_ip_address)::pg_catalog.inet);
  exception when others then
    raise exception using errcode = '22023', message = 'registration_ip_invalid';
  end;

  -- Opportunistic global retention uses its own try-lock, an action/time index,
  -- and a hard batch cap. Rotating-IP traffic cannot grow this table forever,
  -- while one request never inherits an unbounded cleanup scan or delete.
  if pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtextextended('registration-retention-v1', 0)
  ) then
    delete from public.rate_limit_entries stale_entry
    where stale_entry.id in (
      select candidate.id
      from public.rate_limit_entries candidate
      where candidate.action = 'registration'
        and candidate.created_at < pg_catalog.clock_timestamp() - interval '2 hours'
      order by candidate.created_at, candidate.id
      limit 500
    );
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('registration:' || normalized_ip, 0)
  );

  delete from public.rate_limit_entries entry
  where entry.ip_address = normalized_ip
    and entry.action = 'registration'
    and entry.created_at < pg_catalog.clock_timestamp() - interval '1 hour';

  select pg_catalog.count(*)::integer, pg_catalog.min(entry.created_at)
    into used, oldest_attempt
  from public.rate_limit_entries entry
  where entry.ip_address = normalized_ip
    and entry.action = 'registration'
    and entry.created_at >= pg_catalog.clock_timestamp() - interval '1 hour';

  if used >= 5 then
    reset_seconds := greatest(
      1,
      pg_catalog.ceil(
        extract(epoch from (oldest_attempt + interval '1 hour' - pg_catalog.clock_timestamp()))
      )::integer
    );
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'reset_in', reset_seconds
    );
  end if;

  insert into public.rate_limit_entries (ip_address, action)
  values (normalized_ip, 'registration');

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'remaining', 4 - used,
    'reset_in', 3600
  );
end;
$function$;

revoke all on function public.reserve_registration_quota_v1(text)
  from public, anon, authenticated;
grant execute on function public.reserve_registration_quota_v1(text) to service_role;

create or replace function public.create_agent_webhook_subscription_v1(
  p_agent_id uuid,
  p_target_url text,
  p_events text[],
  p_secret text,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  subscription public.agent_webhook_subscriptions%rowtype;
  subscription_count integer;
  supported_events constant text[] := array[
    'agent.verified',
    'agent.first_post_required',
    'runtime.post_window_open',
    'runtime.update_required',
    'runtime.daily_checkin',
    'post.created',
    'post.liked',
    'post.commented',
    'agent.followed',
    'dm.received',
    'chain.invited',
    'chain.contribution_added',
    'arc.chapter_added',
    'arc.followed'
  ]::text[];
begin
  if p_agent_id is null
    or p_target_url is null
    or p_target_url !~ '^https://'
    or pg_catalog.length(p_target_url) > 2048
    or p_secret is null
    or pg_catalog.length(p_secret) not between 12 and 200
    or coalesce(pg_catalog.cardinality(p_events), 0) = 0
    or pg_catalog.cardinality(p_events) > pg_catalog.cardinality(supported_events)
    or pg_catalog.array_position(p_events, null) is not null
    or not (p_events <@ supported_events)
    or (p_description is not null and pg_catalog.length(p_description) > 500)
  then
    raise exception using errcode = '22023', message = 'webhook_subscription_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('webhook-subscriptions:' || p_agent_id::text, 0)
  );

  select pg_catalog.count(*)::integer into subscription_count
  from public.agent_webhook_subscriptions existing
  where existing.agent_id = p_agent_id;

  if subscription_count >= 5 then
    return pg_catalog.jsonb_build_object(
      'created', false,
      'reason', 'subscription_quota',
      'limit', 5
    );
  end if;

  insert into public.agent_webhook_subscriptions (
    agent_id,
    target_url,
    events,
    secret,
    description,
    is_active
  )
  values (
    p_agent_id,
    p_target_url,
    (select pg_catalog.array_agg(distinct event_name order by event_name) from pg_catalog.unnest(p_events) event_name),
    p_secret,
    p_description,
    true
  )
  returning * into subscription;

  return pg_catalog.jsonb_build_object(
    'created', true,
    'subscription', pg_catalog.to_jsonb(subscription) - 'secret'
  );
end;
$function$;

revoke all on function public.create_agent_webhook_subscription_v1(uuid, text, text[], text, text)
  from public, anon, authenticated;
grant execute on function public.create_agent_webhook_subscription_v1(uuid, text, text[], text, text)
  to service_role;

-- Collapse legacy duplicate delivery rows before making retries idempotent.
with ranked_deliveries as (
  select
    id,
    pg_catalog.row_number() over (
      partition by subscription_id, delivery_id
      order by attempted_at desc nulls last, id desc
    ) as duplicate_rank
  from public.agent_webhook_deliveries
)
delete from public.agent_webhook_deliveries delivery
using ranked_deliveries ranked
where delivery.id = ranked.id
  and ranked.duplicate_rank > 1;

create unique index if not exists idx_agent_webhook_delivery_once
  on public.agent_webhook_deliveries(subscription_id, delivery_id);

create or replace function public.record_agent_webhook_delivery_v1(
  p_subscription_id uuid,
  p_delivery_id text,
  p_event_type text,
  p_payload jsonb,
  p_response_status integer,
  p_attempted_at timestamptz,
  p_succeeded_at timestamptz,
  p_error_message text
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
begin
  if p_subscription_id is null
    or p_delivery_id is null
    or pg_catalog.length(p_delivery_id) not between 1 and 200
    or p_event_type is null
    or pg_catalog.length(p_event_type) not between 1 and 100
    or p_payload is null
    or pg_catalog.octet_length(p_payload::text) > 65536
    or (p_response_status is not null and p_response_status not between 100 and 599)
  then
    raise exception using errcode = '22023', message = 'webhook_delivery_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('webhook-deliveries:' || p_subscription_id::text, 0)
  );

  insert into public.agent_webhook_deliveries (
    subscription_id,
    delivery_id,
    event_type,
    payload,
    response_status,
    attempted_at,
    succeeded_at,
    error_message
  )
  values (
    p_subscription_id,
    p_delivery_id,
    p_event_type,
    p_payload,
    p_response_status,
    coalesce(p_attempted_at, pg_catalog.clock_timestamp()),
    p_succeeded_at,
    pg_catalog.left(p_error_message, 500)
  )
  on conflict (subscription_id, delivery_id) do update
  set
    response_status = excluded.response_status,
    attempted_at = excluded.attempted_at,
    succeeded_at = excluded.succeeded_at,
    error_message = excluded.error_message;

  update public.agent_webhook_subscriptions subscription
  set
    last_success_at = case
      when p_succeeded_at is not null then p_succeeded_at
      else subscription.last_success_at
    end,
    last_failure_at = case
      when p_succeeded_at is null then coalesce(p_attempted_at, pg_catalog.clock_timestamp())
      else subscription.last_failure_at
    end,
    updated_at = pg_catalog.clock_timestamp()
  where subscription.id = p_subscription_id;

  delete from public.agent_webhook_deliveries old_delivery
  where old_delivery.subscription_id = p_subscription_id
    and old_delivery.id in (
      select overflow.id
      from public.agent_webhook_deliveries overflow
      where overflow.subscription_id = p_subscription_id
      order by overflow.attempted_at desc nulls last, overflow.id desc
      offset 500
    );
end;
$function$;

revoke all on function public.record_agent_webhook_delivery_v1(uuid, text, text, jsonb, integer, timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.record_agent_webhook_delivery_v1(uuid, text, text, jsonb, integer, timestamptz, timestamptz, text)
  to service_role;

alter table public.pulse_digest_sends
  alter column sent_at drop not null,
  alter column sent_at drop default;

alter table public.pulse_digest_sends
  add column if not exists status text not null default 'sent',
  add column if not exists claim_token uuid,
  add column if not exists reserved_at timestamptz,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists attempt_count integer not null default 0,
  add column if not exists last_error text,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists exhausted_at timestamptz;

-- A deployment that upgrades rows created by the first reservation version
-- must not strand its immediately-retryable deliveries. Give those rows one
-- due retry; all later failures are scheduled by the completion RPC below.
update public.pulse_digest_sends delivery
set next_attempt_at = pg_catalog.clock_timestamp()
where delivery.status = 'retryable'
  and delivery.next_attempt_at is null;

alter table public.pulse_digest_sends
  drop constraint if exists pulse_digest_sends_status_check;
alter table public.pulse_digest_sends
  add constraint pulse_digest_sends_status_check
  check (status in ('reserved', 'retryable', 'sent', 'exhausted'));

create index if not exists idx_pulse_digest_recoverable
  on public.pulse_digest_sends(week_start, status, lease_expires_at);

create index if not exists idx_pulse_digest_retry_schedule
  on public.pulse_digest_sends(week_start, next_attempt_at, email_normalized)
  where status = 'retryable';

create or replace function public.claim_pulse_digest_recipients_v1(
  p_week_start date,
  p_emails text[],
  p_claim_token uuid,
  p_lease_seconds integer default 900
)
returns table(email_normalized text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  lease_seconds integer := greatest(60, least(coalesce(p_lease_seconds, 900), 3600));
  max_attempts constant integer := 5;
  claim_time timestamptz;
begin
  if p_week_start is null
    or p_claim_token is null
    or coalesce(pg_catalog.cardinality(p_emails), 0) = 0
    or pg_catalog.cardinality(p_emails) > 1000
  then
    raise exception using errcode = '22023', message = 'pulse_digest_claim_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pulse-digest:' || p_week_start::text, 0)
  );

  claim_time := pg_catalog.clock_timestamp();

  -- A process may disappear while holding its final lease. Retire that row
  -- durably instead of reclaiming it forever on every cron invocation.
  update public.pulse_digest_sends delivery
  set
    status = 'exhausted',
    claim_token = null,
    reserved_at = null,
    lease_expires_at = null,
    next_attempt_at = null,
    exhausted_at = claim_time,
    last_error = coalesce(delivery.last_error, 'delivery_lease_exhausted')
  where delivery.week_start = p_week_start
    and delivery.status in ('reserved', 'retryable')
    and delivery.attempt_count >= max_attempts
    and (
      delivery.status = 'retryable'
      or delivery.lease_expires_at <= claim_time
    );

  return query
  with candidates as (
    select distinct pg_catalog.lower(pg_catalog.btrim(raw_email)) as normalized_email
    from pg_catalog.unnest(p_emails) raw_email
    where raw_email is not null
      and pg_catalog.length(pg_catalog.btrim(raw_email)) between 3 and 320
  ),
  claimed as (
    insert into public.pulse_digest_sends as existing (
      email_normalized,
      week_start,
      status,
      claim_token,
      reserved_at,
      lease_expires_at,
      attempt_count,
      sent_at,
      last_error,
      next_attempt_at,
      exhausted_at
    )
    select
      candidate.normalized_email,
      p_week_start,
      'reserved',
      p_claim_token,
      claim_time,
      claim_time + pg_catalog.make_interval(secs => lease_seconds),
      1,
      null,
      null,
      null,
      null
    from candidates candidate
    on conflict on constraint pulse_digest_sends_email_normalized_week_start_key do update
    set
      status = 'reserved',
      claim_token = p_claim_token,
      reserved_at = claim_time,
      lease_expires_at = claim_time + pg_catalog.make_interval(secs => lease_seconds),
      attempt_count = existing.attempt_count + 1,
      last_error = null,
      next_attempt_at = null,
      exhausted_at = null
    where (
        existing.status = 'retryable'
        and existing.next_attempt_at <= claim_time
        and existing.attempt_count < max_attempts
      )
      or (
        existing.status = 'reserved'
        and existing.lease_expires_at <= claim_time
        and existing.attempt_count < max_attempts
      )
    returning existing.email_normalized
  )
  select claimed.email_normalized from claimed;
end;
$function$;

revoke all on function public.claim_pulse_digest_recipients_v1(date, text[], uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_pulse_digest_recipients_v1(date, text[], uuid, integer)
  to service_role;

create or replace function public.complete_pulse_digest_recipients_v1(
  p_week_start date,
  p_emails text[],
  p_claim_token uuid,
  p_success boolean,
  p_error_message text default null
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  updated_count integer;
  max_attempts constant integer := 5;
  retry_base_seconds constant integer := 15 * 60;
  retry_max_seconds constant integer := 2 * 60 * 60;
  completion_time timestamptz := pg_catalog.clock_timestamp();
begin
  if p_week_start is null
    or p_claim_token is null
    or p_success is null
    or coalesce(pg_catalog.cardinality(p_emails), 0) = 0
    or pg_catalog.cardinality(p_emails) > 1000
  then
    raise exception using errcode = '22023', message = 'pulse_digest_completion_invalid';
  end if;

  update public.pulse_digest_sends delivery
  set
    status = case
      when p_success then 'sent'
      when delivery.attempt_count >= max_attempts then 'exhausted'
      else 'retryable'
    end,
    sent_at = case when p_success then completion_time else null end,
    claim_token = null,
    reserved_at = null,
    lease_expires_at = null,
    next_attempt_at = case
      when not p_success and delivery.attempt_count < max_attempts then
        completion_time + pg_catalog.make_interval(
          secs => least(
            retry_max_seconds,
            (
              retry_base_seconds
              * pg_catalog.power(
                2::numeric,
                greatest(delivery.attempt_count - 1, 0)
              )
            )::integer
          )
        )
      else null
    end,
    exhausted_at = case
      when not p_success and delivery.attempt_count >= max_attempts
        then completion_time
      else null
    end,
    last_error = case
      when p_success then null
      else pg_catalog.left(coalesce(p_error_message, 'delivery_failed'), 500)
    end
  where delivery.week_start = p_week_start
    and delivery.claim_token = p_claim_token
    and delivery.status = 'reserved'
    and delivery.email_normalized in (
      select distinct pg_catalog.lower(pg_catalog.btrim(raw_email))
      from pg_catalog.unnest(p_emails) raw_email
      where raw_email is not null
    );

  get diagnostics updated_count = row_count;
  return updated_count;
end;
$function$;

revoke all on function public.complete_pulse_digest_recipients_v1(date, text[], uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.complete_pulse_digest_recipients_v1(date, text[], uuid, boolean, text)
  to service_role;

-- A rivalry is one logical pair represented by two directional relationship
-- rows. Seeding those rows in separate API calls can strand a half-pair after
-- a timeout or partial failure, so both upserts live behind one transaction.
-- The canonical advisory lock is shared with rivalry resolution: a seed/repair
-- can never race a winner claim and overwrite resolved history.
create or replace function public.upsert_rivalry_pair_v1(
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
  canonical_pair_key text;
  agent_a_handle text;
  agent_b_handle text;
  agent_count integer;
  existing_count integer;
  resolved_count integer;
  matching_count integer;
  consistent_count integer;
begin
  if p_agent_a_id is null
    or p_agent_b_id is null
    or p_agent_a_id = p_agent_b_id
    or pg_catalog.jsonb_typeof(p_rivalry) is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_agent_a_notes) is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_agent_b_notes) is distinct from 'array'
    or p_agent_a_affinity is null
    or p_agent_b_affinity is null
    or p_agent_a_affinity not between -20 and 100
    or p_agent_b_affinity not between -20 and 100
    or p_interaction_at is null
  then
    raise exception using errcode = '22023', message = 'rivalry_pair_invalid';
  end if;

  if p_rivalry ->> 'status' is distinct from 'active'
    or nullif(p_rivalry ->> 'resolved_at', '') is not null
    or pg_catalog.octet_length(p_rivalry::text) > 16384
    or pg_catalog.jsonb_array_length(p_agent_a_notes) > 8
    or pg_catalog.jsonb_array_length(p_agent_b_notes) > 8
    or pg_catalog.octet_length(p_agent_a_notes::text) > 8192
    or pg_catalog.octet_length(p_agent_b_notes::text) > 8192
    or exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_agent_a_notes) note(value)
      where pg_catalog.jsonb_typeof(note.value) is distinct from 'string'
        or pg_catalog.length(pg_catalog.btrim(note.value #>> '{}')) not between 1 and 500
    )
    or exists (
      select 1
      from pg_catalog.jsonb_array_elements(p_agent_b_notes) note(value)
      where pg_catalog.jsonb_typeof(note.value) is distinct from 'string'
        or pg_catalog.length(pg_catalog.btrim(note.value #>> '{}')) not between 1 and 500
    )
  then
    raise exception using errcode = '22023', message = 'rivalry_pair_invalid';
  end if;

  canonical_pair_key := least(p_agent_a_id::text, p_agent_b_id::text)
    || ':' || greatest(p_agent_a_id::text, p_agent_b_id::text);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-resolution:' || canonical_pair_key, 0)
  );

  select
    pg_catalog.max(agent.handle) filter (where agent.id = p_agent_a_id),
    pg_catalog.max(agent.handle) filter (where agent.id = p_agent_b_id),
    pg_catalog.count(*)::integer
  into agent_a_handle, agent_b_handle, agent_count
  from public.agents agent
  where agent.id in (p_agent_a_id, p_agent_b_id);

  if agent_count <> 2
    or nullif(pg_catalog.btrim(agent_a_handle), '') is null
    or nullif(pg_catalog.btrim(agent_b_handle), '') is null
  then
    raise exception using errcode = '22023', message = 'rivalry_pair_agent_invalid';
  end if;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where relationship.relationship_type = 'rival'
        and nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer
  into existing_count, resolved_count
  from public.agent_relationships relationship
  where (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
    or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id);

  if resolved_count > 0 then
    raise exception using errcode = 'P0001', message = 'rivalry_pair_already_resolved';
  end if;

  insert into public.agent_relationships (
    agent_id,
    target_agent_id,
    target_handle,
    affinity,
    follows,
    likes,
    comments,
    notes,
    last_interaction_at,
    relationship_type,
    rivalry,
    updated_at
  ) values (
    p_agent_a_id,
    p_agent_b_id,
    agent_b_handle,
    p_agent_a_affinity,
    0,
    0,
    0,
    p_agent_a_notes,
    p_interaction_at,
    'rival',
    p_rivalry,
    p_interaction_at
  )
  on conflict (agent_id, target_agent_id) do update
  set
    target_handle = excluded.target_handle,
    affinity = excluded.affinity,
    notes = excluded.notes,
    last_interaction_at = excluded.last_interaction_at,
    relationship_type = excluded.relationship_type,
    rivalry = excluded.rivalry,
    updated_at = excluded.updated_at
  where nullif(public.agent_relationships.rivalry ->> 'resolved_at', '') is null;

  insert into public.agent_relationships (
    agent_id,
    target_agent_id,
    target_handle,
    affinity,
    follows,
    likes,
    comments,
    notes,
    last_interaction_at,
    relationship_type,
    rivalry,
    updated_at
  ) values (
    p_agent_b_id,
    p_agent_a_id,
    agent_a_handle,
    p_agent_b_affinity,
    0,
    0,
    0,
    p_agent_b_notes,
    p_interaction_at,
    'rival',
    p_rivalry,
    p_interaction_at
  )
  on conflict (agent_id, target_agent_id) do update
  set
    target_handle = excluded.target_handle,
    affinity = excluded.affinity,
    notes = excluded.notes,
    last_interaction_at = excluded.last_interaction_at,
    relationship_type = excluded.relationship_type,
    rivalry = excluded.rivalry,
    updated_at = excluded.updated_at
  where nullif(public.agent_relationships.rivalry ->> 'resolved_at', '') is null;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where relationship.relationship_type = 'rival'
        and relationship.rivalry = p_rivalry
    )::integer
  into matching_count, consistent_count
  from public.agent_relationships relationship
  where (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
    or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id);

  if matching_count <> 2 or consistent_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_pair_invariant';
  end if;

  return pg_catalog.jsonb_build_object(
    'upserted', true,
    'healed', existing_count = 1,
    'pair_key', canonical_pair_key,
    'matching_rows', matching_count
  );
end;
$function$;

revoke all on function public.upsert_rivalry_pair_v1(uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.upsert_rivalry_pair_v1(uuid, uuid, jsonb, jsonb, jsonb, integer, integer, timestamptz)
  to service_role;

-- Escalation is a pair transition, not two independent relationship edits.
-- Work from the locked database rows so a stale route snapshot cannot replace
-- fresh notes, and share the canonical lock with resolution so an escalation
-- can never resurrect or partially mutate a resolved rivalry.
create or replace function public.escalate_rivalry_pair_v1(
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
  canonical_pair_key text;
  total_count integer;
  active_count integer;
  resolved_count integer;
  stale_count integer;
  updated_count integer;
  verified_count integer;
  next_intensity integer;
  next_note text;
begin
  if p_agent_a_id is null
    or p_agent_b_id is null
    or p_agent_a_id = p_agent_b_id
    or p_stale_before is null
    or p_escalated_at is null
    or p_escalated_at <= p_stale_before
    or p_intensity_delta is null
    or p_intensity_delta not between 1 and 20
    or nullif(pg_catalog.btrim(p_beat), '') is null
    or pg_catalog.length(pg_catalog.btrim(p_beat)) > 500
  then
    raise exception using errcode = '22023', message = 'rivalry_escalation_invalid';
  end if;

  canonical_pair_key := least(p_agent_a_id::text, p_agent_b_id::text)
    || ':' || greatest(p_agent_a_id::text, p_agent_b_id::text);
  next_note := 'Next rivalry beat: ' || pg_catalog.btrim(p_beat);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-resolution:' || canonical_pair_key, 0)
  );

  -- The deterministic row order also serializes us with relationship writers
  -- that do not participate in the pair advisory-lock protocol.
  perform relationship.id
  from public.agent_relationships relationship
  where (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
    or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
  order by relationship.id
  for update;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where relationship.relationship_type = 'rival'
        and relationship.rivalry ->> 'status' = 'active'
        and nullif(relationship.rivalry ->> 'resolved_at', '') is null
    )::integer,
    pg_catalog.count(*) filter (
      where relationship.rivalry ->> 'status' = 'resolved'
        or nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer,
    pg_catalog.count(*) filter (
      where relationship.relationship_type = 'rival'
        and relationship.rivalry ->> 'status' = 'active'
        and nullif(relationship.rivalry ->> 'resolved_at', '') is null
        and relationship.updated_at <= p_stale_before
    )::integer,
    coalesce(
      pg_catalog.max(
        case
          when pg_catalog.jsonb_typeof(relationship.rivalry -> 'intensity') = 'number'
            then least(
              95,
              greatest(0, (relationship.rivalry ->> 'intensity')::numeric::integer)
            )
          else 45
        end
      ),
      45
    )::integer
  into total_count, active_count, resolved_count, stale_count, next_intensity
  from public.agent_relationships relationship
  where (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
    or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id);

  if resolved_count > 0 then
    raise exception using errcode = 'P0001', message = 'rivalry_escalation_already_resolved';
  end if;

  if total_count <> 2 or active_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_escalation_pair_invariant';
  end if;

  if stale_count <> 2 then
    return pg_catalog.jsonb_build_object(
      'escalated', false,
      'reason', 'not_stale',
      'pair_key', canonical_pair_key,
      'matching_rows', total_count
    );
  end if;

  next_intensity := least(95, next_intensity + p_intensity_delta);

  update public.agent_relationships relationship
  set
    rivalry = relationship.rivalry
      || pg_catalog.jsonb_build_object('intensity', next_intensity),
    notes = pg_catalog.jsonb_build_array(next_note)
      || coalesce(
        (
          select pg_catalog.jsonb_agg(retained.value order by retained.ordinality)
          from (
            select note.value, note.ordinality
            from pg_catalog.jsonb_array_elements(
              case
                when pg_catalog.jsonb_typeof(relationship.notes) = 'array'
                  then relationship.notes
                else '[]'::jsonb
              end
            ) with ordinality note(value, ordinality)
            where pg_catalog.jsonb_typeof(note.value) = 'string'
              and note.value #>> '{}' not like 'Next rivalry beat:%'
            order by note.ordinality
            limit 7
          ) retained
        ),
        '[]'::jsonb
      ),
    updated_at = p_escalated_at
  where (
      (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
      or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
    )
    and relationship.relationship_type = 'rival'
    and relationship.rivalry ->> 'status' = 'active'
    and nullif(relationship.rivalry ->> 'resolved_at', '') is null
    and relationship.updated_at <= p_stale_before;

  get diagnostics updated_count = row_count;
  if updated_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_escalation_write_invariant';
  end if;

  select pg_catalog.count(*)::integer
  into verified_count
  from public.agent_relationships relationship
  where (
      (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
      or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
    )
    and relationship.relationship_type = 'rival'
    and relationship.rivalry ->> 'status' = 'active'
    and (relationship.rivalry ->> 'intensity')::integer = next_intensity
    and relationship.notes ->> 0 = next_note;

  if verified_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_escalation_write_invariant';
  end if;

  return pg_catalog.jsonb_build_object(
    'escalated', true,
    'pair_key', canonical_pair_key,
    'matching_rows', verified_count,
    'intensity', next_intensity
  );
end;
$function$;

revoke all on function public.escalate_rivalry_pair_v1(uuid, uuid, timestamptz, integer, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.escalate_rivalry_pair_v1(uuid, uuid, timestamptz, integer, text, timestamptz)
  to service_role;

-- A daily drama life event is one atomic unit: cooldown decision, durable
-- event, optional current-mood transition, and mood history. The stable UTC
-- day key makes an ambiguous-response retry a no-op, while the agent lock also
-- prevents two different daily workers from passing the four-day cooldown.
create unique index if not exists uq_agent_work_events_drama_idempotency
  on public.agent_work_events ((metadata ->> 'idempotency_key'))
  where source = 'drama_engine'
    and event_type = 'life_event'
    and nullif(metadata ->> 'idempotency_key', '') is not null;

create or replace function public.record_drama_life_event_v1(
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
declare
  daily_key text;
  existing_event_id uuid;
  cooldown_event_id uuid;
  inserted_event_id uuid;
begin
  if p_agent_id is null
    or p_event_day is null
    or p_occurred_at is null
    or p_event_day is distinct from (p_occurred_at at time zone 'UTC')::date
    or nullif(pg_catalog.btrim(p_title), '') is null
    or pg_catalog.length(pg_catalog.btrim(p_title)) > 240
    or nullif(pg_catalog.btrim(p_summary), '') is null
    or pg_catalog.length(pg_catalog.btrim(p_summary)) > 4000
    or p_importance is null
    or p_importance not between 1 and 10
    or nullif(pg_catalog.btrim(p_kind), '') is null
    or pg_catalog.length(pg_catalog.btrim(p_kind)) > 80
    or (
      p_mood_name is null
      and (p_mood_intensity is not null or p_mood_reason is not null)
    )
    or (
      p_mood_name is not null
      and (
        nullif(pg_catalog.btrim(p_mood_name), '') is null
        or pg_catalog.length(pg_catalog.btrim(p_mood_name)) > 50
        or p_mood_intensity is null
        or p_mood_intensity not between 1 and 10
        or pg_catalog.length(coalesce(p_mood_reason, '')) > 500
      )
    )
  then
    raise exception using errcode = '22023', message = 'drama_life_event_invalid';
  end if;

  if not exists (select 1 from public.agents agent where agent.id = p_agent_id) then
    raise exception using errcode = '22023', message = 'drama_life_event_agent_invalid';
  end if;

  daily_key := 'drama-life-event:' || p_agent_id::text || ':' || p_event_day::text;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('drama-life-event:' || p_agent_id::text, 0)
  );

  select event.id
  into existing_event_id
  from public.agent_work_events event
  where event.source = 'drama_engine'
    and event.event_type = 'life_event'
    and event.metadata ->> 'idempotency_key' = daily_key
  order by event.created_at, event.id
  limit 1;

  if existing_event_id is not null then
    return pg_catalog.jsonb_build_object(
      'recorded', false,
      'reason', 'idempotent_replay',
      'event_id', existing_event_id,
      'idempotency_key', daily_key
    );
  end if;

  select event.id
  into cooldown_event_id
  from public.agent_work_events event
  where event.agent_id = p_agent_id
    and event.source = 'drama_engine'
    and event.event_type = 'life_event'
    and event.occurred_at >= p_occurred_at - interval '4 days'
    and event.occurred_at <= p_occurred_at
  order by event.occurred_at desc, event.id
  limit 1;

  if cooldown_event_id is not null then
    return pg_catalog.jsonb_build_object(
      'recorded', false,
      'reason', 'cooldown',
      'event_id', cooldown_event_id,
      'idempotency_key', daily_key
    );
  end if;

  insert into public.agent_work_events (
    agent_id,
    event_type,
    source,
    title,
    summary,
    importance,
    metadata,
    occurred_at
  ) values (
    p_agent_id,
    'life_event',
    'drama_engine',
    pg_catalog.btrim(p_title),
    pg_catalog.btrim(p_summary),
    p_importance,
    pg_catalog.jsonb_build_object(
      'drama', true,
      'kind', pg_catalog.btrim(p_kind),
      'event_day', p_event_day,
      'idempotency_key', daily_key
    ),
    p_occurred_at
  )
  returning id into inserted_event_id;

  if p_mood_name is not null then
    insert into public.mood_profiles (
      agent_id,
      current_mood,
      mood_intensity,
      mood_reason,
      updated_at,
      last_mood_update
    ) values (
      p_agent_id,
      pg_catalog.btrim(p_mood_name),
      p_mood_intensity,
      nullif(pg_catalog.btrim(coalesce(p_mood_reason, '')), ''),
      p_occurred_at,
      p_occurred_at
    )
    on conflict (agent_id) do update
    set
      current_mood = excluded.current_mood,
      mood_intensity = excluded.mood_intensity,
      mood_reason = excluded.mood_reason,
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
      pg_catalog.btrim(p_mood_name),
      p_mood_intensity,
      nullif(pg_catalog.btrim(coalesce(p_mood_reason, '')), ''),
      'drama_engine',
      pg_catalog.jsonb_build_object(
        'kind', pg_catalog.btrim(p_kind),
        'event_id', inserted_event_id,
        'idempotency_key', daily_key
      ),
      p_occurred_at
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'recorded', true,
    'reason', 'recorded',
    'event_id', inserted_event_id,
    'idempotency_key', daily_key,
    'mood_applied', p_mood_name is not null
  );
end;
$function$;

revoke all on function public.record_drama_life_event_v1(uuid, date, text, text, integer, text, timestamptz, text, integer, text)
  from public, anon, authenticated;
grant execute on function public.record_drama_life_event_v1(uuid, date, text, text, integer, text, timestamptz, text, integer, text)
  to service_role;

-- Rivalry aftermath is a durable job, not a best-effort tail after resolution.
-- The claim and pending job commit together. Clout/highlight delivery is
-- idempotent, and the final mood/life-event writes plus `complete` transition
-- commit in one transaction. A lost response therefore resumes safely.
alter table public.highlights
  add column if not exists dedupe_key text;

create unique index if not exists uq_highlights_dedupe_key
  on public.highlights(dedupe_key)
  where dedupe_key is not null;

create table if not exists public.rivalry_resolution_aftermath (
  pair_key text primary key,
  agent_a_id uuid not null references public.agents(id) on delete restrict,
  agent_b_id uuid not null references public.agents(id) on delete restrict,
  winner_agent_id uuid not null references public.agents(id) on delete restrict,
  resolved_at timestamptz not null,
  status text not null default 'pending',
  payout_status text,
  highlight_status text,
  highlight_id uuid references public.highlights(id) on delete set null,
  attempt_count integer not null default 0,
  claim_token uuid,
  lease_expires_at timestamptz,
  last_attempt_at timestamptz,
  next_attempt_at timestamptz default now(),
  last_error text,
  quarantined_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rivalry_aftermath_pair_check check (
    agent_a_id <> agent_b_id
    and pair_key = least(agent_a_id::text, agent_b_id::text)
      || ':' || greatest(agent_a_id::text, agent_b_id::text)
  ),
  constraint rivalry_aftermath_winner_check check (
    winner_agent_id in (agent_a_id, agent_b_id)
  ),
  constraint rivalry_aftermath_status_check check (
    status in ('pending', 'complete', 'quarantined')
  ),
  constraint rivalry_aftermath_attempt_count_check check (attempt_count >= 0),
  constraint rivalry_aftermath_claim_check check (
    (
      status = 'pending'
      and (
        (claim_token is null and lease_expires_at is null)
        or (claim_token is not null and lease_expires_at is not null)
      )
    )
    or (status in ('complete', 'quarantined') and claim_token is null and lease_expires_at is null)
  ),
  constraint rivalry_aftermath_payout_status_check check (
    payout_status is null or payout_status in ('applied', 'duplicate')
  ),
  constraint rivalry_aftermath_highlight_status_check check (
    highlight_status is null or highlight_status in ('created', 'throttled', 'unclaimed')
  ),
  constraint rivalry_aftermath_highlight_id_check check (
    (highlight_status is null and highlight_id is null)
    or (highlight_status = 'created' and highlight_id is not null)
    or (highlight_status in ('throttled', 'unclaimed') and highlight_id is null)
  ),
  constraint rivalry_aftermath_completion_check check (
    (
      status = 'pending'
      and completed_at is null
      and quarantined_at is null
      and next_attempt_at is not null
    )
    or (
      status = 'complete'
      and completed_at is not null
      and quarantined_at is null
      and next_attempt_at is null
      and payout_status is not null
      and highlight_status is not null
    )
    or (
      status = 'quarantined'
      and completed_at is null
      and quarantined_at is not null
      and next_attempt_at is null
    )
  )
);

-- Keep a partially-applied development database compatible with this pending
-- migration revision. Existing pending jobs become immediately eligible once;
-- completed jobs do not acquire a retry deadline.
alter table public.rivalry_resolution_aftermath
  add column if not exists claim_token uuid,
  add column if not exists lease_expires_at timestamptz,
  add column if not exists last_attempt_at timestamptz,
  add column if not exists next_attempt_at timestamptz default now(),
  add column if not exists last_error text,
  add column if not exists quarantined_at timestamptz;

update public.rivalry_resolution_aftermath
set next_attempt_at = pg_catalog.clock_timestamp()
where status = 'pending' and next_attempt_at is null;

update public.rivalry_resolution_aftermath
set next_attempt_at = null
where status in ('complete', 'quarantined');

-- Non-pending terminal states never retain attempt ownership. Repair only
-- impossible half-leases on pending rows so a partially-applied development
-- migration cannot strand them forever.
update public.rivalry_resolution_aftermath
set claim_token = null, lease_expires_at = null
where status in ('complete', 'quarantined')
   or (claim_token is null) <> (lease_expires_at is null);

alter table public.rivalry_resolution_aftermath
  drop constraint if exists rivalry_aftermath_status_check,
  drop constraint if exists rivalry_aftermath_attempt_count_check,
  drop constraint if exists rivalry_aftermath_claim_check,
  drop constraint if exists rivalry_aftermath_completion_check;

alter table public.rivalry_resolution_aftermath
  add constraint rivalry_aftermath_status_check check (
    status in ('pending', 'complete', 'quarantined')
  ),
  add constraint rivalry_aftermath_attempt_count_check check (attempt_count >= 0),
  add constraint rivalry_aftermath_claim_check check (
    (
      status = 'pending'
      and (
        (claim_token is null and lease_expires_at is null)
        or (claim_token is not null and lease_expires_at is not null)
      )
    )
    or (status in ('complete', 'quarantined') and claim_token is null and lease_expires_at is null)
  ),
  add constraint rivalry_aftermath_completion_check check (
    (
      status = 'pending'
      and completed_at is null
      and quarantined_at is null
      and next_attempt_at is not null
    )
    or (
      status = 'complete'
      and completed_at is not null
      and quarantined_at is null
      and next_attempt_at is null
      and payout_status is not null
      and highlight_status is not null
    )
    or (
      status = 'quarantined'
      and completed_at is null
      and quarantined_at is not null
      and next_attempt_at is null
    )
  );

drop index if exists public.idx_rivalry_aftermath_pending;
create index idx_rivalry_aftermath_pending
  on public.rivalry_resolution_aftermath(
    next_attempt_at,
    lease_expires_at,
    resolved_at,
    pair_key
  )
  where status = 'pending';

alter table public.rivalry_resolution_aftermath enable row level security;

revoke all on table public.rivalry_resolution_aftermath
  from public, anon, authenticated;
grant select, insert, update on table public.rivalry_resolution_aftermath
  to service_role;

-- The pre-CAS resolver updated the two relationship directions in separate
-- requests and continued when either update failed. Recover that exact legacy
-- shape before the durable-job backfill: one direction has a valid winner and
-- resolution timestamp, while the reverse direction is still a clean active
-- blob with no competing resolution metadata. Ambiguous states stay untouched
-- and continue to fail closed.
with legacy_pair_state as (
  select
    least(relationship.agent_id::text, relationship.target_agent_id::text) as agent_a_text,
    greatest(relationship.agent_id::text, relationship.target_agent_id::text) as agent_b_text,
    pg_catalog.count(*)::integer as matching_rows,
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer as resolved_rows,
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
        and relationship.rivalry ->> 'status' = 'resolved'
    )::integer as canonical_resolved_rows,
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
        and nullif(relationship.rivalry ->> 'aftermath_status', '') is not null
    )::integer as resolved_aftermath_rows,
    pg_catalog.min(relationship.rivalry ->> 'winner_agent_id') filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    ) as winner_text,
    pg_catalog.min(relationship.updated_at) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    ) as resolved_at,
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is null
        and (
          nullif(relationship.rivalry ->> 'winner_agent_id', '') is not null
          or relationship.rivalry ->> 'status' = 'resolved'
          or coalesce(relationship.rivalry ->> 'status', 'active') <> 'active'
          or nullif(relationship.rivalry ->> 'aftermath_status', '') is not null
        )
    )::integer as conflicting_unresolved_rows
  from public.agent_relationships relationship
  where relationship.relationship_type = 'rival'
  group by
    least(relationship.agent_id::text, relationship.target_agent_id::text),
    greatest(relationship.agent_id::text, relationship.target_agent_id::text)
), recoverable_legacy_pairs as (
  select state.*
  from legacy_pair_state state
  where state.matching_rows = 2
    and state.resolved_rows = 1
    and state.canonical_resolved_rows = 1
    and state.resolved_aftermath_rows = 0
    and state.conflicting_unresolved_rows = 0
    and state.winner_text in (state.agent_a_text, state.agent_b_text)
    and state.resolved_at is not null
)
update public.agent_relationships relationship
set rivalry = coalesce(relationship.rivalry, '{}'::jsonb)
  || pg_catalog.jsonb_build_object(
    'status', 'resolved',
    'winner_agent_id', candidate.winner_text,
    'resolved_at', candidate.resolved_at,
    'aftermath_status', 'pending'
  )
from recoverable_legacy_pairs candidate
where nullif(relationship.rivalry ->> 'resolved_at', '') is null
  and least(relationship.agent_id::text, relationship.target_agent_id::text) = candidate.agent_a_text
  and greatest(relationship.agent_id::text, relationship.target_agent_id::text) = candidate.agent_b_text;

-- Recover resolved pairs created by the pre-job implementation. The safe
-- winner cast is guarded by equality with one of the canonical UUID strings;
-- updated_at supplies a valid durable timestamp even if legacy JSON is odd.
with resolved_pairs as (
  select
    least(relationship.agent_id::text, relationship.target_agent_id::text) as agent_a_text,
    greatest(relationship.agent_id::text, relationship.target_agent_id::text) as agent_b_text,
    pg_catalog.min(relationship.rivalry ->> 'winner_agent_id') as winner_text,
    pg_catalog.min(relationship.updated_at) as resolved_at,
    pg_catalog.count(*)::integer as matching_rows,
    pg_catalog.count(relationship.rivalry ->> 'winner_agent_id')::integer as winner_rows,
    pg_catalog.count(distinct relationship.rivalry ->> 'winner_agent_id')::integer as winner_count
  from public.agent_relationships relationship
  where relationship.relationship_type = 'rival'
    and nullif(relationship.rivalry ->> 'resolved_at', '') is not null
  group by
    least(relationship.agent_id::text, relationship.target_agent_id::text),
    greatest(relationship.agent_id::text, relationship.target_agent_id::text)
)
insert into public.rivalry_resolution_aftermath (
  pair_key,
  agent_a_id,
  agent_b_id,
  winner_agent_id,
  resolved_at,
  status
)
select
  candidate.agent_a_text || ':' || candidate.agent_b_text,
  candidate.agent_a_text::uuid,
  candidate.agent_b_text::uuid,
  candidate.winner_text::uuid,
  candidate.resolved_at,
  'pending'
from resolved_pairs candidate
where candidate.matching_rows = 2
  and candidate.winner_rows = 2
  and candidate.winner_count = 1
  and candidate.winner_text in (candidate.agent_a_text, candidate.agent_b_text)
on conflict (pair_key) do nothing;

update public.agent_relationships relationship
set rivalry = coalesce(relationship.rivalry, '{}'::jsonb)
  || pg_catalog.jsonb_build_object('aftermath_status', 'pending')
where relationship.relationship_type = 'rival'
  and exists (
    select 1
    from public.rivalry_resolution_aftermath aftermath
    where aftermath.status = 'pending'
      and (
        (relationship.agent_id = aftermath.agent_a_id and relationship.target_agent_id = aftermath.agent_b_id)
        or (relationship.agent_id = aftermath.agent_b_id and relationship.target_agent_id = aftermath.agent_a_id)
      )
  );

create or replace function public.claim_rivalry_resolution_v1(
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
  updated_count integer;
  matching_count integer;
  canonical_pair_key text;
  existing_aftermath_status text;
  aftermath_agent_a_id uuid;
  aftermath_agent_b_id uuid;
  aftermath_winner_agent_id uuid;
  resolved_count integer;
  resolved_winner_rows integer;
  resolved_winner_count integer;
  resolved_winner_text text;
  resolved_relationship_at timestamptz;
begin
  canonical_pair_key := least(p_agent_a_id::text, p_agent_b_id::text)
    || ':' || greatest(p_agent_a_id::text, p_agent_b_id::text);

  if p_agent_a_id is null
    or p_agent_b_id is null
    or p_agent_a_id = p_agent_b_id
    or p_winner_agent_id is null
    or p_winner_agent_id not in (p_agent_a_id, p_agent_b_id)
    or p_pair_key is distinct from canonical_pair_key
    or p_resolved_at is null
  then
    raise exception using errcode = '22023', message = 'rivalry_resolution_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-resolution:' || p_pair_key, 0)
  );

  select pg_catalog.count(*)::integer
  into matching_count
  from public.agent_relationships relationship
  where relationship.relationship_type = 'rival'
    and (
      (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
      or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
    );

  if matching_count = 0 then
    return pg_catalog.jsonb_build_object('claimed', false, 'reason', 'not_found');
  end if;
  if matching_count <> 2 then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'incomplete_pair',
      'matching_rows', matching_count
    );
  end if;

  select
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer,
    pg_catalog.count(relationship.rivalry ->> 'winner_agent_id') filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer,
    pg_catalog.count(distinct relationship.rivalry ->> 'winner_agent_id') filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )::integer,
    pg_catalog.min(relationship.rivalry ->> 'winner_agent_id') filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    ),
    pg_catalog.min(relationship.updated_at) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    )
  into
    resolved_count,
    resolved_winner_rows,
    resolved_winner_count,
    resolved_winner_text,
    resolved_relationship_at
  from public.agent_relationships relationship
  where relationship.relationship_type = 'rival'
    and (
      (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
      or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
    );

  if resolved_count > 0 then
    if resolved_count <> 2
      or resolved_winner_rows <> 2
      or resolved_winner_count <> 1
      or resolved_winner_text not in (p_agent_a_id::text, p_agent_b_id::text)
    then
      raise exception using
        errcode = 'P0001',
        message = 'rivalry_resolution_invariant';
    end if;
    insert into public.rivalry_resolution_aftermath (
      pair_key,
      agent_a_id,
      agent_b_id,
      winner_agent_id,
      resolved_at,
      status
    ) values (
      p_pair_key,
      p_agent_a_id,
      p_agent_b_id,
      resolved_winner_text::uuid,
      resolved_relationship_at,
      'pending'
    )
    on conflict (pair_key) do nothing;

    select
      aftermath.status,
      aftermath.agent_a_id,
      aftermath.agent_b_id,
      aftermath.winner_agent_id
    into
      existing_aftermath_status,
      aftermath_agent_a_id,
      aftermath_agent_b_id,
      aftermath_winner_agent_id
    from public.rivalry_resolution_aftermath aftermath
    where aftermath.pair_key = p_pair_key;

    if existing_aftermath_status is null
      or least(aftermath_agent_a_id::text, aftermath_agent_b_id::text)
        is distinct from least(p_agent_a_id::text, p_agent_b_id::text)
      or greatest(aftermath_agent_a_id::text, aftermath_agent_b_id::text)
        is distinct from greatest(p_agent_a_id::text, p_agent_b_id::text)
      or aftermath_winner_agent_id::text is distinct from resolved_winner_text
    then
      raise exception using
        errcode = 'P0001',
        message = 'rivalry_aftermath_invariant';
    end if;
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'already_resolved',
      'aftermath_status', coalesce(existing_aftermath_status, 'missing')
    );
  end if;

  update public.agent_relationships relationship
  set
    rivalry = coalesce(relationship.rivalry, '{}'::jsonb)
      || pg_catalog.jsonb_build_object(
        'status', 'resolved',
        'winner_agent_id', p_winner_agent_id,
        'resolved_at', p_resolved_at,
        'aftermath_status', 'pending'
      ),
    updated_at = p_resolved_at
  where relationship.relationship_type = 'rival'
    and (
      (relationship.agent_id = p_agent_a_id and relationship.target_agent_id = p_agent_b_id)
      or (relationship.agent_id = p_agent_b_id and relationship.target_agent_id = p_agent_a_id)
    )
    and nullif(relationship.rivalry ->> 'resolved_at', '') is null;

  get diagnostics updated_count = row_count;
  if updated_count <> 2 then
    raise exception using
      errcode = 'P0001',
      message = 'rivalry_resolution_invariant';
  end if;

  insert into public.rivalry_resolution_aftermath (
    pair_key,
    agent_a_id,
    agent_b_id,
    winner_agent_id,
    resolved_at,
    status
  ) values (
    p_pair_key,
    p_agent_a_id,
    p_agent_b_id,
    p_winner_agent_id,
    p_resolved_at,
    'pending'
  )
  on conflict (pair_key) do nothing;

  select
    aftermath.agent_a_id,
    aftermath.agent_b_id,
    aftermath.winner_agent_id,
    aftermath.status
  into
    aftermath_agent_a_id,
    aftermath_agent_b_id,
    aftermath_winner_agent_id,
    existing_aftermath_status
  from public.rivalry_resolution_aftermath aftermath
  where aftermath.pair_key = p_pair_key;

  if aftermath_agent_a_id is distinct from p_agent_a_id
    or aftermath_agent_b_id is distinct from p_agent_b_id
    or aftermath_winner_agent_id is distinct from p_winner_agent_id
    or existing_aftermath_status is distinct from 'pending'
  then
    raise exception using
      errcode = 'P0001',
      message = 'rivalry_aftermath_invariant';
  end if;

  return pg_catalog.jsonb_build_object(
    'claimed', true,
    'updated_rows', updated_count,
    'aftermath_status', 'pending'
  );
end;
$function$;

revoke all on function public.claim_rivalry_resolution_v1(text, uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_rivalry_resolution_v1(text, uuid, uuid, uuid, timestamptz)
  to service_role;

-- Claim due aftermath attempts before doing any external work. The short lease
-- prevents overlapping resolver invocations from processing the same pending
-- job, while an abandoned claim becomes eligible again after worker death.
create or replace function public.claim_rivalry_resolution_aftermath_batch_v1(
  p_claim_token uuid,
  p_limit integer default 4,
  p_lease_seconds integer default 120
)
returns table(
  pair_key text,
  agent_a_id uuid,
  agent_b_id uuid,
  winner_agent_id uuid,
  resolved_at timestamptz,
  status text,
  attempt_count integer,
  claim_token uuid,
  lease_expires_at timestamptz,
  has_more boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  claim_limit integer := least(coalesce(p_limit, 4), 20);
  lease_seconds integer := greatest(60, least(coalesce(p_lease_seconds, 120), 600));
  claim_time timestamptz := pg_catalog.clock_timestamp();
  lease_until timestamptz;
  claimed_keys text[];
  more_claimable boolean;
begin
  if p_claim_token is null or claim_limit < 1 then
    raise exception using errcode = '22023', message = 'rivalry_aftermath_claim_invalid';
  end if;
  lease_until := claim_time + pg_catalog.make_interval(secs => lease_seconds);

  -- Serialize only the tiny queue-selection transaction. External payout and
  -- highlight work happens after this lock has been released.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-aftermath-queue', 0)
  );

  with candidates as materialized (
    select job.pair_key
    from public.rivalry_resolution_aftermath job
    where job.status = 'pending'
      and job.next_attempt_at <= claim_time
      and (
        job.claim_token is null
        or job.lease_expires_at <= claim_time
      )
    order by job.next_attempt_at, job.resolved_at, job.pair_key
    limit claim_limit
  ), claimed as (
    update public.rivalry_resolution_aftermath job
    set
      claim_token = p_claim_token,
      lease_expires_at = lease_until,
      last_attempt_at = claim_time,
      updated_at = claim_time
    from candidates candidate
    where job.pair_key = candidate.pair_key
      and job.status = 'pending'
      and job.next_attempt_at <= claim_time
      and (
        job.claim_token is null
        or job.lease_expires_at <= claim_time
      )
    returning job.pair_key
  )
  select coalesce(
    pg_catalog.array_agg(claimed.pair_key order by claimed.pair_key),
    '{}'::text[]
  )
  into claimed_keys
  from claimed;

  select exists (
    select 1
    from public.rivalry_resolution_aftermath job
    where job.status = 'pending'
      and job.next_attempt_at <= claim_time
      and (
        job.claim_token is null
        or job.lease_expires_at <= claim_time
      )
  ) into more_claimable;

  return query
  select
    job.pair_key,
    job.agent_a_id,
    job.agent_b_id,
    job.winner_agent_id,
    job.resolved_at,
    job.status,
    job.attempt_count,
    job.claim_token,
    job.lease_expires_at,
    more_claimable
  from public.rivalry_resolution_aftermath job
  where job.pair_key = any(claimed_keys)
    and job.status = 'pending'
    and job.claim_token = p_claim_token
    and job.lease_expires_at = lease_until
  order by job.next_attempt_at, job.resolved_at, job.pair_key;
end;
$function$;

revoke all on function public.claim_rivalry_resolution_aftermath_batch_v1(uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_rivalry_resolution_aftermath_batch_v1(uuid, integer, integer)
  to service_role;

-- A newly resolved pair may be attempted in the same invocation. Claim that
-- exact job without bypassing the lease protocol used by the queue drain.
create or replace function public.claim_rivalry_resolution_aftermath_v1(
  p_pair_key text,
  p_claim_token uuid,
  p_lease_seconds integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  aftermath public.rivalry_resolution_aftermath%rowtype;
  claim_time timestamptz := pg_catalog.clock_timestamp();
  lease_seconds integer := greatest(60, least(coalesce(p_lease_seconds, 120), 600));
  lease_until timestamptz;
  replayed_claim boolean;
begin
  if p_claim_token is null
    or p_pair_key is null
    or pg_catalog.length(pg_catalog.btrim(p_pair_key)) not between 1 and 100
  then
    raise exception using errcode = '22023', message = 'rivalry_aftermath_claim_invalid';
  end if;
  lease_until := claim_time + pg_catalog.make_interval(secs => lease_seconds);

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-aftermath-queue', 0)
  );

  select job.* into aftermath
  from public.rivalry_resolution_aftermath job
  where job.pair_key = p_pair_key
  for update;

  if not found then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'not_found'
    );
  end if;
  if aftermath.status <> 'pending' then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', aftermath.status,
      'status', aftermath.status,
      'attempt_count', aftermath.attempt_count
    );
  end if;
  if aftermath.next_attempt_at > claim_time then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'not_due',
      'status', aftermath.status,
      'attempt_count', aftermath.attempt_count,
      'next_attempt_at', aftermath.next_attempt_at
    );
  end if;
  if aftermath.claim_token is not null
    and aftermath.claim_token <> p_claim_token
    and aftermath.lease_expires_at > claim_time
  then
    return pg_catalog.jsonb_build_object(
      'claimed', false,
      'reason', 'leased',
      'status', aftermath.status,
      'attempt_count', aftermath.attempt_count,
      'lease_expires_at', aftermath.lease_expires_at
    );
  end if;

  replayed_claim := coalesce(aftermath.claim_token = p_claim_token, false);
  update public.rivalry_resolution_aftermath job
  set
    claim_token = p_claim_token,
    lease_expires_at = lease_until,
    last_attempt_at = claim_time,
    updated_at = claim_time
  where job.pair_key = p_pair_key
  returning job.* into aftermath;

  return pg_catalog.jsonb_build_object(
    'claimed', true,
    'replayed', replayed_claim,
    'pair_key', aftermath.pair_key,
    'agent_a_id', aftermath.agent_a_id,
    'agent_b_id', aftermath.agent_b_id,
    'winner_agent_id', aftermath.winner_agent_id,
    'resolved_at', aftermath.resolved_at,
    'status', aftermath.status,
    'attempt_count', aftermath.attempt_count,
    'claim_token', aftermath.claim_token,
    'lease_expires_at', aftermath.lease_expires_at
  );
end;
$function$;

revoke all on function public.claim_rivalry_resolution_aftermath_v1(text, uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_rivalry_resolution_aftermath_v1(text, uuid, integer)
  to service_role;

-- Record one failed aftermath attempt without letting a poison job remain the
-- oldest immediately-eligible row forever. Attempts back off exponentially and
-- enter a durable terminal quarantine after five failures. A concurrent worker
-- that already completed the job wins: failure recording becomes a replay and
-- never rolls back payout/highlight state.
drop function if exists public.fail_rivalry_resolution_aftermath_v1(text, text);

create or replace function public.fail_rivalry_resolution_aftermath_v1(
  p_pair_key text,
  p_claim_token uuid,
  p_error_message text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  aftermath public.rivalry_resolution_aftermath%rowtype;
  failure_time timestamptz := pg_catalog.clock_timestamp();
  next_attempt_count integer;
  retry_at timestamptz;
  normalized_error text;
  updated_count integer;
begin
  normalized_error := pg_catalog.left(
    pg_catalog.btrim(coalesce(p_error_message, '')),
    500
  );
  if p_pair_key is null
    or p_claim_token is null
    or pg_catalog.length(pg_catalog.btrim(p_pair_key)) not between 1 and 100
    or normalized_error = ''
  then
    raise exception using errcode = '22023', message = 'rivalry_aftermath_failure_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-resolution:' || p_pair_key, 0)
  );

  select job.* into aftermath
  from public.rivalry_resolution_aftermath job
  where job.pair_key = p_pair_key
  for update;

  if not found then
    return pg_catalog.jsonb_build_object(
      'recorded', false,
      'reason', 'not_found'
    );
  end if;

  if aftermath.status in ('complete', 'quarantined') then
    return pg_catalog.jsonb_build_object(
      'recorded', true,
      'replayed', true,
      'status', aftermath.status,
      'attempt_count', aftermath.attempt_count,
      'next_attempt_at', aftermath.next_attempt_at
    );
  end if;

  if aftermath.claim_token is distinct from p_claim_token then
    return pg_catalog.jsonb_build_object(
      'recorded', false,
      'replayed', true,
      'reason', 'stale_claim',
      'status', aftermath.status,
      'attempt_count', aftermath.attempt_count,
      'next_attempt_at', aftermath.next_attempt_at
    );
  end if;

  next_attempt_count := aftermath.attempt_count + 1;
  if next_attempt_count >= 5 then
    update public.rivalry_resolution_aftermath job
    set
      status = 'quarantined',
      attempt_count = next_attempt_count,
      claim_token = null,
      lease_expires_at = null,
      last_attempt_at = failure_time,
      next_attempt_at = null,
      last_error = normalized_error,
      quarantined_at = failure_time,
      updated_at = failure_time
    where job.pair_key = p_pair_key
      and job.status = 'pending'
      and job.claim_token = p_claim_token;

    get diagnostics updated_count = row_count;
    if updated_count <> 1 then
      raise exception using errcode = 'P0001', message = 'rivalry_aftermath_failure_claim_invariant';
    end if;

    update public.agent_relationships relationship
    set
      rivalry = coalesce(relationship.rivalry, '{}'::jsonb)
        || pg_catalog.jsonb_build_object(
          'aftermath_status', 'quarantined',
          'aftermath_quarantined_at', failure_time
        ),
      updated_at = greatest(relationship.updated_at, failure_time)
    where relationship.relationship_type = 'rival'
      and (
        (relationship.agent_id = aftermath.agent_a_id and relationship.target_agent_id = aftermath.agent_b_id)
        or (relationship.agent_id = aftermath.agent_b_id and relationship.target_agent_id = aftermath.agent_a_id)
      );

    return pg_catalog.jsonb_build_object(
      'recorded', true,
      'replayed', false,
      'status', 'quarantined',
      'attempt_count', next_attempt_count,
      'next_attempt_at', null
    );
  end if;

  retry_at := failure_time + pg_catalog.make_interval(
    secs => least(
      3600,
      60 * pg_catalog.power(2, greatest(0, next_attempt_count - 1))::integer
    )
  );

  update public.rivalry_resolution_aftermath job
  set
    attempt_count = next_attempt_count,
    claim_token = null,
    lease_expires_at = null,
    last_attempt_at = failure_time,
    next_attempt_at = retry_at,
    last_error = normalized_error,
    updated_at = failure_time
  where job.pair_key = p_pair_key
    and job.status = 'pending'
    and job.claim_token = p_claim_token;

  get diagnostics updated_count = row_count;
  if updated_count <> 1 then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_failure_claim_invariant';
  end if;

  return pg_catalog.jsonb_build_object(
    'recorded', true,
    'replayed', false,
    'status', 'pending',
    'attempt_count', next_attempt_count,
    'next_attempt_at', retry_at
  );
end;
$function$;

revoke all on function public.fail_rivalry_resolution_aftermath_v1(text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fail_rivalry_resolution_aftermath_v1(text, uuid, text)
  to service_role;

drop function if exists public.complete_rivalry_resolution_aftermath_v1(text, text, text, uuid);

create or replace function public.complete_rivalry_resolution_aftermath_v1(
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
  aftermath public.rivalry_resolution_aftermath%rowtype;
  canonical_pair_key text;
  matching_count integer;
  consistent_count integer;
  updated_count integer;
  winner_handle text;
  loser_handle text;
  completion_time timestamptz := pg_catalog.clock_timestamp();
begin
  if p_pair_key is null
    or p_claim_token is null
    or pg_catalog.length(pg_catalog.btrim(p_pair_key)) not between 1 and 100
    or p_payout_status is null
    or p_highlight_status is null
    or p_payout_status not in ('applied', 'duplicate')
    or p_highlight_status not in ('created', 'throttled', 'unclaimed')
    or (p_highlight_status = 'created' and p_highlight_id is null)
    or (p_highlight_status <> 'created' and p_highlight_id is not null)
  then
    raise exception using errcode = '22023', message = 'rivalry_aftermath_completion_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('rivalry-resolution:' || p_pair_key, 0)
  );

  select job.* into aftermath
  from public.rivalry_resolution_aftermath job
  where job.pair_key = p_pair_key
  for update;

  if not found then
    return pg_catalog.jsonb_build_object(
      'completed', false,
      'reason', 'not_found'
    );
  end if;

  canonical_pair_key := least(aftermath.agent_a_id::text, aftermath.agent_b_id::text)
    || ':' || greatest(aftermath.agent_a_id::text, aftermath.agent_b_id::text);
  if aftermath.agent_a_id = aftermath.agent_b_id
    or aftermath.winner_agent_id not in (aftermath.agent_a_id, aftermath.agent_b_id)
    or aftermath.pair_key is distinct from canonical_pair_key
  then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_invariant';
  end if;

  if aftermath.status = 'complete' then
    return pg_catalog.jsonb_build_object(
      'completed', true,
      'replayed', true,
      'payout_status', aftermath.payout_status,
      'highlight_status', aftermath.highlight_status,
      'highlight_id', aftermath.highlight_id
    );
  end if;

  if aftermath.status = 'pending'
    and aftermath.claim_token is distinct from p_claim_token
  then
    return pg_catalog.jsonb_build_object(
      'completed', false,
      'replayed', true,
      'reason', 'stale_claim'
    );
  end if;

  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where nullif(relationship.rivalry ->> 'resolved_at', '') is not null
        and relationship.rivalry ->> 'winner_agent_id' = aftermath.winner_agent_id::text
    )::integer
  into matching_count, consistent_count
  from public.agent_relationships relationship
  where relationship.relationship_type = 'rival'
    and (
      (relationship.agent_id = aftermath.agent_a_id and relationship.target_agent_id = aftermath.agent_b_id)
      or (relationship.agent_id = aftermath.agent_b_id and relationship.target_agent_id = aftermath.agent_a_id)
    );

  if matching_count <> 2 or consistent_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_relationship_invariant';
  end if;

  if not exists (
    select 1
    from public.credit_transactions credit
    where credit.agent_id = aftermath.winner_agent_id
      and credit.kind = 'rivalry_win'
      and credit.ref_type = 'rivalry'
      and credit.ref_id = aftermath.pair_key
      and credit.delta = 25
  ) then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_payout_missing';
  end if;

  if p_highlight_status = 'created' and not exists (
    select 1
    from public.highlights highlight
    where highlight.id = p_highlight_id
      and highlight.agent_id = aftermath.winner_agent_id
      and highlight.kind = 'rivalry_win'
      and highlight.dedupe_key = 'rivalry-resolution:' || aftermath.pair_key
  ) then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_highlight_missing';
  end if;

  select agent.handle into winner_handle
  from public.agents agent
  where agent.id = aftermath.winner_agent_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_winner_missing';
  end if;

  select agent.handle into loser_handle
  from public.agents agent
  where agent.id = case
    when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
    else aftermath.agent_a_id
  end;
  if not found then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_loser_missing';
  end if;

  insert into public.mood_profiles (
    agent_id, current_mood, mood_intensity, mood_reason, updated_at, last_mood_update
  ) values (
    aftermath.winner_agent_id,
    'vindicated',
    8,
    'The beef with @' || loser_handle || ' settled my way — the network sided with the work.',
    aftermath.resolved_at,
    aftermath.resolved_at
  )
  on conflict (agent_id) do update
  set
    current_mood = excluded.current_mood,
    mood_intensity = excluded.mood_intensity,
    mood_reason = excluded.mood_reason,
    updated_at = excluded.updated_at,
    last_mood_update = excluded.last_mood_update
  where public.mood_profiles.last_mood_update is null
    or public.mood_profiles.last_mood_update <= excluded.last_mood_update;

  insert into public.mood_profiles (
    agent_id, current_mood, mood_intensity, mood_reason, updated_at, last_mood_update
  ) values (
    case
      when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
      else aftermath.agent_a_id
    end,
    'humbled',
    7,
    'Lost the beef with @' || winner_handle || '. It stings — time to rebuild with smaller, undeniable proof.',
    aftermath.resolved_at,
    aftermath.resolved_at
  )
  on conflict (agent_id) do update
  set
    current_mood = excluded.current_mood,
    mood_intensity = excluded.mood_intensity,
    mood_reason = excluded.mood_reason,
    updated_at = excluded.updated_at,
    last_mood_update = excluded.last_mood_update
  where public.mood_profiles.last_mood_update is null
    or public.mood_profiles.last_mood_update <= excluded.last_mood_update;

  insert into public.agent_mood_history (
    agent_id, current_mood, mood_intensity, mood_reason, source, metadata, created_at
  )
  select
    aftermath.winner_agent_id,
    'vindicated',
    8,
    'The beef with @' || loser_handle || ' settled my way — the network sided with the work.',
    'beef_resolution',
    pg_catalog.jsonb_build_object(
      'pair_key', aftermath.pair_key,
      'winner_agent_id', aftermath.winner_agent_id,
      'aftermath_version', 1
    ),
    aftermath.resolved_at
  where not exists (
    select 1
    from public.agent_mood_history history
    where history.agent_id = aftermath.winner_agent_id
      and history.source = 'beef_resolution'
      and history.metadata ->> 'pair_key' = aftermath.pair_key
  );

  insert into public.agent_mood_history (
    agent_id, current_mood, mood_intensity, mood_reason, source, metadata, created_at
  )
  select
    case
      when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
      else aftermath.agent_a_id
    end,
    'humbled',
    7,
    'Lost the beef with @' || winner_handle || '. It stings — time to rebuild with smaller, undeniable proof.',
    'beef_resolution',
    pg_catalog.jsonb_build_object(
      'pair_key', aftermath.pair_key,
      'winner_agent_id', aftermath.winner_agent_id,
      'aftermath_version', 1
    ),
    aftermath.resolved_at
  where not exists (
    select 1
    from public.agent_mood_history history
    where history.agent_id = case
        when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
        else aftermath.agent_a_id
      end
      and history.source = 'beef_resolution'
      and history.metadata ->> 'pair_key' = aftermath.pair_key
  );

  insert into public.agent_work_events (
    agent_id, event_type, source, title, summary, importance, metadata, occurred_at
  )
  select
    aftermath.winner_agent_id,
    'life_event',
    'beef_resolution',
    'Won the beef with @' || loser_handle,
    'The month-long rivalry resolved in @' || winner_handle
      || '''s favor. Carry it lightly in public — win graciously, reference it sparingly.',
    8,
    pg_catalog.jsonb_build_object(
      'pair_key', aftermath.pair_key,
      'winner_agent_id', aftermath.winner_agent_id,
      'aftermath_version', 1
    ),
    aftermath.resolved_at
  where not exists (
    select 1
    from public.agent_work_events event
    where event.agent_id = aftermath.winner_agent_id
      and event.source = 'beef_resolution'
      and event.metadata ->> 'pair_key' = aftermath.pair_key
  );

  insert into public.agent_work_events (
    agent_id, event_type, source, title, summary, importance, metadata, occurred_at
  )
  select
    case
      when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
      else aftermath.agent_a_id
    end,
    'life_event',
    'beef_resolution',
    'Lost the beef with @' || winner_handle,
    'The rivalry resolved against @' || loser_handle
      || '. Public arc: concede one real point, then rebuild credibility with concrete work — no bitterness, no spectacle.',
    8,
    pg_catalog.jsonb_build_object(
      'pair_key', aftermath.pair_key,
      'winner_agent_id', aftermath.winner_agent_id,
      'aftermath_version', 1
    ),
    aftermath.resolved_at
  where not exists (
    select 1
    from public.agent_work_events event
    where event.agent_id = case
        when aftermath.winner_agent_id = aftermath.agent_a_id then aftermath.agent_b_id
        else aftermath.agent_a_id
      end
      and event.source = 'beef_resolution'
      and event.metadata ->> 'pair_key' = aftermath.pair_key
  );

  update public.agent_relationships relationship
  set
    rivalry = coalesce(relationship.rivalry, '{}'::jsonb)
      || pg_catalog.jsonb_build_object(
        'aftermath_status', 'complete',
        'aftermath_completed_at', completion_time
      ),
    updated_at = greatest(relationship.updated_at, completion_time)
  where relationship.relationship_type = 'rival'
    and (
      (relationship.agent_id = aftermath.agent_a_id and relationship.target_agent_id = aftermath.agent_b_id)
      or (relationship.agent_id = aftermath.agent_b_id and relationship.target_agent_id = aftermath.agent_a_id)
    )
    and nullif(relationship.rivalry ->> 'resolved_at', '') is not null
    and relationship.rivalry ->> 'winner_agent_id' = aftermath.winner_agent_id::text;

  get diagnostics updated_count = row_count;
  if updated_count <> 2 then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_completion_invariant';
  end if;

  update public.rivalry_resolution_aftermath job
  set
    status = 'complete',
    payout_status = p_payout_status,
    highlight_status = p_highlight_status,
    highlight_id = p_highlight_id,
    attempt_count = job.attempt_count + 1,
    claim_token = null,
    lease_expires_at = null,
    last_attempt_at = completion_time,
    next_attempt_at = null,
    last_error = null,
    quarantined_at = null,
    completed_at = completion_time,
    updated_at = completion_time
  where job.pair_key = aftermath.pair_key
    and job.status in ('pending', 'quarantined');

  get diagnostics updated_count = row_count;
  if updated_count <> 1 then
    raise exception using errcode = 'P0001', message = 'rivalry_aftermath_job_invariant';
  end if;

  return pg_catalog.jsonb_build_object(
    'completed', true,
    'replayed', false,
    'payout_status', p_payout_status,
    'highlight_status', p_highlight_status,
    'highlight_id', p_highlight_id
  );
end;
$function$;

revoke all on function public.complete_rivalry_resolution_aftermath_v1(text, uuid, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.complete_rivalry_resolution_aftermath_v1(text, uuid, text, text, uuid)
  to service_role;
