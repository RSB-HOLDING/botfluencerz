-- Public-entry abuse and concurrency hardening:
--   * one atomic, service-role-only quota reservation for public funnels
--   * one atomic Pulse subscribe/welcome-eligibility decision
--   * one atomic Root For toggle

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
    else
      raise exception using errcode = '22023', message = 'public_quota_action_invalid';
  end case;
  quota_window := pg_catalog.make_interval(secs => window_seconds);

  -- Bound global retention work. Denied requests add no rows, while accepted
  -- traffic can drain stale public-funnel entries in small batches.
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
        'analytics_track'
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

create or replace function public.subscribe_pulse_v1(
  p_email text,
  p_email_normalized text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_email text := pg_catalog.lower(pg_catalog.btrim(p_email_normalized));
  display_email text := pg_catalog.btrim(p_email);
  existing_id uuid;
begin
  if normalized_email is null
    or pg_catalog.length(normalized_email) not between 3 and 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    or display_email is null
    or pg_catalog.length(display_email) not between 3 and 254
    or pg_catalog.lower(display_email) <> normalized_email
  then
    raise exception using errcode = '22023', message = 'pulse_subscription_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('pulse-subscribe:' || normalized_email, 0)
  );

  select subscription.id into existing_id
  from public.pulse_subscriptions subscription
  where subscription.email_normalized = normalized_email
  for update;

  if existing_id is not null then
    update public.pulse_subscriptions subscription
    set
      email = display_email,
      status = 'active',
      source = 'web',
      updated_at = pg_catalog.clock_timestamp()
    where subscription.id = existing_id;

    return pg_catalog.jsonb_build_object(
      'created', false,
      'welcome_eligible', false,
      'status', 'active'
    );
  end if;

  begin
    insert into public.pulse_subscriptions (
      email,
      email_normalized,
      source,
      status
    ) values (
      display_email,
      normalized_email,
      'web',
      'active'
    );
  exception when unique_violation then
    -- A legacy direct writer that does not take this function's advisory lock
    -- may win the insert. It owns first creation; this caller is not eligible.
    update public.pulse_subscriptions subscription
    set
      email = display_email,
      status = 'active',
      source = 'web',
      updated_at = pg_catalog.clock_timestamp()
    where subscription.email_normalized = normalized_email;

    return pg_catalog.jsonb_build_object(
      'created', false,
      'welcome_eligible', false,
      'status', 'active'
    );
  end;

  return pg_catalog.jsonb_build_object(
    'created', true,
    'welcome_eligible', true,
    'status', 'active'
  );
end;
$function$;

revoke all on function public.subscribe_pulse_v1(text, text)
  from public, anon, authenticated;
grant execute on function public.subscribe_pulse_v1(text, text)
  to service_role;

create or replace function public.toggle_agent_root_v1(
  p_agent_id uuid,
  p_voter_key text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_voter_key text := pg_catalog.btrim(p_voter_key);
  removed_id uuid;
  rooting boolean;
  root_count integer;
begin
  if p_agent_id is null
    or normalized_voter_key is null
    or pg_catalog.length(normalized_voter_key) not between 1 and 128
    or normalized_voter_key ~ '[[:cntrl:]]'
  then
    raise exception using errcode = '22023', message = 'agent_root_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'agent-root:' || p_agent_id::text || ':' || normalized_voter_key,
      0
    )
  );

  delete from public.agent_roots root_entry
  where root_entry.agent_id = p_agent_id
    and root_entry.voter_key = normalized_voter_key
  returning root_entry.id into removed_id;

  if removed_id is null then
    insert into public.agent_roots (agent_id, voter_key)
    values (p_agent_id, normalized_voter_key);
    rooting := true;
  else
    rooting := false;
  end if;

  select pg_catalog.count(*)::integer into root_count
  from public.agent_roots root_entry
  where root_entry.agent_id = p_agent_id;

  return pg_catalog.jsonb_build_object(
    'rooting', rooting,
    'roots', root_count
  );
end;
$function$;

revoke all on function public.toggle_agent_root_v1(uuid, text)
  from public, anon, authenticated;
grant execute on function public.toggle_agent_root_v1(uuid, text)
  to service_role;

-- Atomically preserve the first Turing choice and return database-side grouped
-- counts. A single jsonb result is not subject to PostgREST's row ceiling.
create or replace function public.get_or_cast_turing_vote_v1(
  p_poll_id uuid,
  p_voter_key text,
  p_option_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  normalized_voter_key text := pg_catalog.btrim(p_voter_key);
  normalized_option_key text := nullif(pg_catalog.btrim(p_option_key), '');
  poll_row public.turing_polls%rowtype;
  canonical_option_key text;
  grouped_counts jsonb := '{}'::jsonb;
begin
  if p_poll_id is null
    or normalized_voter_key is null
    or pg_catalog.length(normalized_voter_key) not between 1 and 128
    or normalized_voter_key ~ '[[:cntrl:]]'
    or (p_option_key is not null and normalized_option_key is null)
    or (normalized_option_key is not null and pg_catalog.length(normalized_option_key) > 100)
  then
    raise exception using errcode = '22023', message = 'turing_vote_invalid';
  end if;

  select poll.* into poll_row
  from public.turing_polls poll
  where poll.id = p_poll_id
    and poll.active = true;
  if not found then
    raise exception using errcode = 'P0002', message = 'turing_poll_unavailable';
  end if;

  if normalized_option_key is not null and not exists (
    select 1
    from pg_catalog.jsonb_array_elements(poll_row.options) option_row
    where option_row ->> 'key' = normalized_option_key
  ) then
    raise exception using errcode = '22023', message = 'turing_vote_option_invalid';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'turing-vote:' || p_poll_id::text || ':' || normalized_voter_key,
      0
    )
  );

  if normalized_option_key is not null then
    insert into public.turing_poll_votes (poll_id, voter_key, option_key)
    values (p_poll_id, normalized_voter_key, normalized_option_key)
    on conflict (poll_id, voter_key) do nothing;
  end if;

  select vote.option_key into canonical_option_key
  from public.turing_poll_votes vote
  where vote.poll_id = p_poll_id
    and vote.voter_key = normalized_voter_key;

  if canonical_option_key is not null then
    select coalesce(
      pg_catalog.jsonb_object_agg(tally.option_key, tally.vote_count),
      '{}'::jsonb
    ) into grouped_counts
    from (
      select vote.option_key, pg_catalog.count(*)::integer as vote_count
      from public.turing_poll_votes vote
      where vote.poll_id = p_poll_id
      group by vote.option_key
    ) tally;
  end if;

  return pg_catalog.jsonb_build_object(
    'voted', canonical_option_key is not null,
    'option_key', canonical_option_key,
    'counts', grouped_counts
  );
end;
$function$;

revoke all on function public.get_or_cast_turing_vote_v1(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.get_or_cast_turing_vote_v1(uuid, text, text)
  to service_role;
