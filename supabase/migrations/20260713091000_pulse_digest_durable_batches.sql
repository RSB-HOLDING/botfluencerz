-- Durable, bounded Pulse digest batches.
--
-- Each cron invocation claims only a small database-selected page. Weekly
-- content is snapshotted once, and every recipient's exact Resend request body
-- is persisted before the provider call so retries using the same idempotency
-- key are byte-identical.

create table if not exists public.pulse_digest_snapshots (
  week_start date primary key,
  from_address text not null,
  subject text not null,
  html_template text not null,
  created_at timestamptz not null default now(),
  constraint pulse_digest_snapshots_from_length
    check (pg_catalog.length(from_address) between 3 and 320),
  constraint pulse_digest_snapshots_subject_length
    check (pg_catalog.length(subject) between 1 and 300),
  constraint pulse_digest_snapshots_html_size
    check (pg_catalog.octet_length(html_template) between 1 and 500000)
);

alter table public.pulse_digest_snapshots enable row level security;
revoke all privileges on table public.pulse_digest_snapshots
  from public, anon, authenticated;
grant select, insert, update, delete on table public.pulse_digest_snapshots
  to service_role;

alter table public.pulse_digest_sends
  add column if not exists provider_idempotency_key text,
  add column if not exists provider_payload_text text,
  add column if not exists provider_prepared_at timestamptz;

-- Preserve compatibility with a partially-applied development revision while
-- establishing the start of the provider's finite idempotency window.
update public.pulse_digest_sends delivery
set provider_prepared_at = coalesce(
  delivery.reserved_at,
  delivery.sent_at,
  pg_catalog.clock_timestamp()
)
where delivery.provider_idempotency_key is not null
  and delivery.provider_payload_text is not null
  and delivery.provider_prepared_at is null;

update public.pulse_digest_sends delivery
set provider_prepared_at = null
where delivery.provider_idempotency_key is null
  and delivery.provider_payload_text is null;

alter table public.pulse_digest_sends
  drop constraint if exists pulse_digest_sends_provider_payload_pair;
alter table public.pulse_digest_sends
  add constraint pulse_digest_sends_provider_payload_pair check (
    (
      provider_idempotency_key is null
      and provider_payload_text is null
      and provider_prepared_at is null
    )
    or (
      pg_catalog.length(provider_idempotency_key) between 1 and 200
      and pg_catalog.octet_length(provider_payload_text) between 2 and 512000
      and provider_prepared_at is not null
    )
  );

create unique index if not exists uq_pulse_digest_provider_idempotency_key
  on public.pulse_digest_sends(provider_idempotency_key)
  where provider_idempotency_key is not null;

create index if not exists idx_pulse_subscriptions_active_email
  on public.pulse_subscriptions(status, email_normalized);

create index if not exists idx_pulse_digest_retry_due
  on public.pulse_digest_sends(
    next_attempt_at,
    provider_prepared_at,
    week_start,
    email_normalized
  )
  where status = 'retryable';

create index if not exists idx_pulse_digest_lease_due
  on public.pulse_digest_sends(
    lease_expires_at,
    provider_prepared_at,
    week_start,
    email_normalized
  )
  where status = 'reserved';

create or replace function public.get_or_create_pulse_digest_snapshot_v2(
  p_week_start date,
  p_from_address text,
  p_subject text,
  p_html_template text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  snapshot public.pulse_digest_snapshots;
begin
  if p_week_start is null
    or pg_catalog.length(pg_catalog.btrim(coalesce(p_from_address, ''))) not between 3 and 320
    or pg_catalog.length(coalesce(p_subject, '')) not between 1 and 300
    or pg_catalog.octet_length(coalesce(p_html_template, '')) not between 1 and 500000
  then
    raise exception using errcode = '22023', message = 'pulse_digest_snapshot_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pulse-digest-snapshot:' || p_week_start::text, 0)
  );

  insert into public.pulse_digest_snapshots (
    week_start,
    from_address,
    subject,
    html_template
  ) values (
    p_week_start,
    pg_catalog.btrim(p_from_address),
    p_subject,
    p_html_template
  )
  on conflict (week_start) do nothing;

  select stored.* into strict snapshot
  from public.pulse_digest_snapshots stored
  where stored.week_start = p_week_start;

  return pg_catalog.jsonb_build_object(
    'week_start', snapshot.week_start,
    'from_address', snapshot.from_address,
    'subject', snapshot.subject,
    'html_template', snapshot.html_template
  );
end;
$function$;

revoke all on function public.get_or_create_pulse_digest_snapshot_v2(date, text, text, text)
  from public, anon, authenticated;
grant execute on function public.get_or_create_pulse_digest_snapshot_v2(date, text, text, text)
  to service_role;

-- Historical retry batches must use the exact snapshot persisted for their
-- original delivery week. This read never fabricates old-week content.
create or replace function public.get_pulse_digest_snapshot_v2(
  p_week_start date
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  snapshot public.pulse_digest_snapshots;
begin
  if p_week_start is null then
    raise exception using errcode = '22023', message = 'pulse_digest_snapshot_invalid';
  end if;

  select stored.* into snapshot
  from public.pulse_digest_snapshots stored
  where stored.week_start = p_week_start;

  if not found then
    return null;
  end if;

  return pg_catalog.jsonb_build_object(
    'week_start', snapshot.week_start,
    'from_address', snapshot.from_address,
    'subject', snapshot.subject,
    'html_template', snapshot.html_template
  );
end;
$function$;

revoke all on function public.get_pulse_digest_snapshot_v2(date)
  from public, anon, authenticated;
grant execute on function public.get_pulse_digest_snapshot_v2(date)
  to service_role;

create or replace function public.claim_pulse_digest_batch_v2(
  p_week_start date,
  p_claim_token uuid,
  p_batch_size integer default 25,
  p_lease_seconds integer default 120
)
returns table(email_normalized text)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_size integer := least(coalesce(p_batch_size, 25), 100);
  lease_seconds integer := greatest(60, least(coalesce(p_lease_seconds, 120), 600));
  max_attempts constant integer := 5;
  claim_time timestamptz;
begin
  if p_week_start is null
    or p_claim_token is null
    or batch_size < 1
  then
    raise exception using errcode = '22023', message = 'pulse_digest_batch_claim_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pulse-digest:' || p_week_start::text, 0)
  );

  claim_time := pg_catalog.clock_timestamp();

  -- Terminalize poison rows under the same weekly lock used for selection.
  -- This covers both a completed fifth failure and a worker that disappeared
  -- while holding its fifth/final lease.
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
  with candidates as materialized (
    select subscription.email_normalized
    from public.pulse_subscriptions subscription
    left join public.pulse_digest_sends delivery
      on delivery.week_start = p_week_start
     and delivery.email_normalized = subscription.email_normalized
    where subscription.status = 'active'
      and pg_catalog.length(subscription.email_normalized) between 3 and 254
      and (
        delivery.id is null
        or (
          delivery.status = 'retryable'
          and delivery.next_attempt_at <= claim_time
          and delivery.attempt_count < max_attempts
        )
        or (
          delivery.status = 'reserved'
          and delivery.lease_expires_at <= claim_time
          and delivery.attempt_count < max_attempts
        )
      )
    -- Never-attempted recipients drain before retries. Within each class the
    -- oldest eligible delivery wins, with email as a deterministic tie-break.
    -- A lexically early poison set therefore cannot monopolize every page.
    order by
      case when delivery.id is null then 0 else 1 end,
      coalesce(
        delivery.next_attempt_at,
        delivery.lease_expires_at,
        '-infinity'::timestamptz
      ),
      subscription.email_normalized
    limit batch_size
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
      candidate.email_normalized,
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
  select claimed.email_normalized
  from claimed
  order by claimed.email_normalized;
end;
$function$;

revoke all on function public.claim_pulse_digest_batch_v2(date, uuid, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_pulse_digest_batch_v2(date, uuid, integer, integer)
  to service_role;

-- Rollover-safe two-lane drain. Each bounded page reserves capacity for one
-- database-selected recoverable week and for never-attempted recipients in the
-- current week. Only one historical snapshot can therefore be needed per run.
-- Provider-prepared rows are never reclaimed outside Resend's 24-hour
-- idempotency window; a one-hour safety margin leaves time for the outbound call.
create or replace function public.claim_pulse_digest_batch_v3(
  p_current_week_start date,
  p_claim_token uuid,
  p_batch_size integer default 25,
  p_retry_slots integer default 5,
  p_lease_seconds integer default 120
)
returns table(email_normalized text, week_start date)
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  batch_size integer := least(coalesce(p_batch_size, 25), 25);
  retry_slots integer := least(coalesce(p_retry_slots, 5), batch_size);
  lease_seconds integer := greatest(60, least(coalesce(p_lease_seconds, 120), 600));
  max_attempts constant integer := 5;
  safe_provider_retry_window constant interval := interval '23 hours';
  claim_time timestamptz;
  recovery_week date;
begin
  if p_current_week_start is null
    or p_claim_token is null
    or batch_size < 1
    or retry_slots < 1
  then
    raise exception using errcode = '22023', message = 'pulse_digest_batch_claim_invalid';
  end if;

  -- All v3 drains share one short transaction lock because a page may contain
  -- the current week plus one historical week. Concurrent invocations still
  -- perform provider sends independently after their disjoint claims commit.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pulse-digest-drain-v3', 0)
  );
  claim_time := pg_catalog.clock_timestamp();

  -- Retire recoverable rows that cannot safely be sent again. The attempt cap
  -- handles poison deliveries; the provider deadline prevents an ambiguous
  -- accepted request from being replayed after idempotency-key expiry.
  update public.pulse_digest_sends delivery
  set
    status = 'exhausted',
    claim_token = null,
    reserved_at = null,
    lease_expires_at = null,
    next_attempt_at = null,
    exhausted_at = claim_time,
    last_error = case
      when delivery.provider_prepared_at <= claim_time - safe_provider_retry_window
        then 'provider_idempotency_window_expired'
      when not exists (
        select 1
        from public.pulse_subscriptions subscription
        where subscription.email_normalized = delivery.email_normalized
          and subscription.status = 'active'
      ) then 'subscription_inactive'
      else coalesce(delivery.last_error, 'delivery_lease_exhausted')
    end
  where delivery.week_start <= p_current_week_start
    and (
      delivery.status = 'retryable'
      or (
        delivery.status = 'reserved'
        and delivery.lease_expires_at <= claim_time
      )
    )
    and (
      delivery.attempt_count >= max_attempts
      or delivery.provider_prepared_at <= claim_time - safe_provider_retry_window
      or not exists (
        select 1
        from public.pulse_subscriptions subscription
        where subscription.email_normalized = delivery.email_normalized
          and subscription.status = 'active'
      )
    );

  -- Select one recoverable week by provider urgency, then by oldest due work.
  -- This bounds snapshot reads to the current week plus at most one rollover.
  select delivery.week_start
  into recovery_week
  from public.pulse_digest_sends delivery
  join public.pulse_subscriptions subscription
    on subscription.email_normalized = delivery.email_normalized
   and subscription.status = 'active'
  where delivery.week_start <= p_current_week_start
    and delivery.attempt_count < max_attempts
    and (
      delivery.provider_prepared_at is null
      or delivery.provider_prepared_at > claim_time - safe_provider_retry_window
    )
    and (
      (delivery.status = 'retryable' and delivery.next_attempt_at <= claim_time)
      or (
        delivery.status = 'reserved'
        and delivery.lease_expires_at <= claim_time
      )
    )
  order by
    delivery.provider_prepared_at asc nulls last,
    coalesce(delivery.next_attempt_at, delivery.lease_expires_at),
    delivery.week_start,
    delivery.email_normalized
  limit 1;

  return query
  with recoverable as materialized (
    select
      delivery.email_normalized,
      delivery.week_start,
      delivery.provider_prepared_at,
      coalesce(delivery.next_attempt_at, delivery.lease_expires_at) as eligible_at
    from public.pulse_digest_sends delivery
    join public.pulse_subscriptions subscription
      on subscription.email_normalized = delivery.email_normalized
     and subscription.status = 'active'
    where delivery.week_start = recovery_week
      and delivery.attempt_count < max_attempts
      and (
        delivery.provider_prepared_at is null
        or delivery.provider_prepared_at > claim_time - safe_provider_retry_window
      )
      and (
        (delivery.status = 'retryable' and delivery.next_attempt_at <= claim_time)
        or (
          delivery.status = 'reserved'
          and delivery.lease_expires_at <= claim_time
        )
      )
  ),
  priority_retries as materialized (
    select candidate.*
    from recoverable candidate
    order by
      candidate.provider_prepared_at asc nulls last,
      candidate.eligible_at,
      candidate.email_normalized
    limit retry_slots
  ),
  fresh_candidates as materialized (
    select
      subscription.email_normalized,
      p_current_week_start as week_start
    from public.pulse_subscriptions subscription
    left join public.pulse_digest_sends delivery
      on delivery.week_start = p_current_week_start
     and delivery.email_normalized = subscription.email_normalized
    where subscription.status = 'active'
      and pg_catalog.length(subscription.email_normalized) between 3 and 254
      and delivery.id is null
      and not exists (
        select 1
        from priority_retries retry
        where retry.email_normalized = subscription.email_normalized
      )
    order by subscription.email_normalized
    limit greatest(
      batch_size - (select pg_catalog.count(*)::integer from priority_retries),
      0
    )
  ),
  overflow_retries as materialized (
    select candidate.*
    from recoverable candidate
    where not exists (
      select 1
      from priority_retries selected
      where selected.week_start = candidate.week_start
        and selected.email_normalized = candidate.email_normalized
    )
    order by
      candidate.provider_prepared_at asc nulls last,
      candidate.eligible_at,
      candidate.email_normalized
    limit greatest(
      batch_size
        - (select pg_catalog.count(*)::integer from priority_retries)
        - (select pg_catalog.count(*)::integer from fresh_candidates),
      0
    )
  ),
  candidates as materialized (
    select retry.email_normalized, retry.week_start, 0 as lane
    from priority_retries retry
    union all
    select fresh.email_normalized, fresh.week_start, 1 as lane
    from fresh_candidates fresh
    union all
    select retry.email_normalized, retry.week_start, 2 as lane
    from overflow_retries retry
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
      candidate.email_normalized,
      candidate.week_start,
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
    order by candidate.lane, candidate.email_normalized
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
        and (
          existing.provider_prepared_at is null
          or existing.provider_prepared_at > claim_time - safe_provider_retry_window
        )
      )
      or (
        existing.status = 'reserved'
        and existing.lease_expires_at <= claim_time
        and existing.attempt_count < max_attempts
        and (
          existing.provider_prepared_at is null
          or existing.provider_prepared_at > claim_time - safe_provider_retry_window
        )
      )
    returning existing.email_normalized, existing.week_start
  )
  select claimed.email_normalized, claimed.week_start
  from claimed
  order by claimed.week_start, claimed.email_normalized;
end;
$function$;

revoke all on function public.claim_pulse_digest_batch_v3(date, uuid, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.claim_pulse_digest_batch_v3(date, uuid, integer, integer, integer)
  to service_role;

create or replace function public.prepare_pulse_digest_delivery_v2(
  p_week_start date,
  p_email text,
  p_claim_token uuid,
  p_provider_idempotency_key text,
  p_provider_payload_text text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_email text := pg_catalog.lower(pg_catalog.btrim(p_email));
  payload jsonb;
  delivery public.pulse_digest_sends;
begin
  begin
    payload := p_provider_payload_text::jsonb;
  exception when others then
    raise exception using errcode = '22023', message = 'pulse_digest_provider_payload_invalid';
  end;

  if p_week_start is null
    or p_claim_token is null
    or pg_catalog.length(normalized_email) not between 3 and 254
    or pg_catalog.length(coalesce(p_provider_idempotency_key, '')) not between 1 and 200
    or p_provider_idempotency_key !~ '^pulse-digest-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9a-f]{40}$'
    or p_provider_idempotency_key not like ('pulse-digest-' || p_week_start::text || '-%')
    or pg_catalog.octet_length(coalesce(p_provider_payload_text, '')) not between 2 and 512000
    or pg_catalog.jsonb_typeof(payload) is distinct from 'object'
    or payload ->> 'to' is distinct from normalized_email
    or pg_catalog.length(coalesce(payload ->> 'from', '')) not between 3 and 320
    or pg_catalog.length(coalesce(payload ->> 'subject', '')) not between 1 and 300
    or pg_catalog.length(coalesce(payload ->> 'html', '')) < 1
    or pg_catalog.jsonb_typeof(payload -> 'headers') is distinct from 'object'
  then
    raise exception using errcode = '22023', message = 'pulse_digest_provider_payload_invalid';
  end if;

  select stored.* into delivery
  from public.pulse_digest_sends stored
  where stored.week_start = p_week_start
    and stored.email_normalized = normalized_email
    and stored.status = 'reserved'
    and stored.claim_token = p_claim_token
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'pulse_digest_claim_stale';
  end if;

  if delivery.provider_idempotency_key is null
    and delivery.provider_payload_text is null
  then
    update public.pulse_digest_sends stored
    set
      provider_idempotency_key = p_provider_idempotency_key,
      provider_payload_text = p_provider_payload_text,
      provider_prepared_at = pg_catalog.clock_timestamp()
    where stored.id = delivery.id
    returning stored.* into delivery;
  elsif delivery.provider_idempotency_key is null
    or delivery.provider_payload_text is null
  then
    raise exception using errcode = '23514', message = 'pulse_digest_provider_payload_inconsistent';
  end if;

  return pg_catalog.jsonb_build_object(
    'provider_idempotency_key', delivery.provider_idempotency_key,
    'provider_payload_text', delivery.provider_payload_text
  );
end;
$function$;

revoke all on function public.prepare_pulse_digest_delivery_v2(date, text, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.prepare_pulse_digest_delivery_v2(date, text, uuid, text, text)
  to service_role;
