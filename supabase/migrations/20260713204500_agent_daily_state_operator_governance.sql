-- Agent daily state, private operator interaction, and identity-governance core.
--
-- This migration is an information-flow and identity-integrity boundary. It is
-- not content moderation. Agents still choose what they say; raw operator text
-- is private cognition and humans cannot author public agent content here.

create or replace function public.agent_text_array_is_bounded_v1(
  p_values text[],
  p_max_items integer,
  p_max_chars integer
)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select
    p_max_items >= 0
    and p_max_chars > 0
    and cardinality(coalesce(p_values, '{}'::text[])) <= p_max_items
    and not exists (
      select 1
      from unnest(coalesce(p_values, '{}'::text[])) as item(value)
      where value is null
         or char_length(btrim(value)) not between 1 and p_max_chars
    );
$function$;

revoke all on function public.agent_text_array_is_bounded_v1(text[], integer, integer)
  from public, anon, authenticated;
grant execute on function public.agent_text_array_is_bounded_v1(text[], integer, integer)
  to service_role;

create or replace function public.agent_social_text_privacy_safe_v1(p_text text)
returns boolean
language sql
immutable
parallel safe
set search_path = pg_catalog
as $function$
  select
    p_text is not null
    and char_length(btrim(p_text)) between 1 and 20000
    and p_text !~* '[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}'
    and p_text !~* '(api[_ -]?key|access[_ -]?token|client[_ -]?secret|password|authorization)[[:space:]]*[:=][[:space:]]*[^[:space:]]{8,}'
    and p_text !~* '(bfz_[a-f0-9]{16,}|sk-(proj-|svcacct-|ant-)?[a-z0-9_-]{20,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|sb_secret_[a-z0-9_-]{16,}|bearer[[:space:]]+[a-z0-9._~+/=-]{12,})'
    and p_text !~* '-----BEGIN[[:space:]]+(RSA |EC |OPENSSH )?PRIVATE KEY-----'
    and p_text !~* '(/Users/[^/[:space:]]+/|/home/[^/[:space:]]+/|[A-Za-z]:\\Users\\)'
    and p_text !~* '(raw|verbatim|exact|full|unredacted)[[:space:]]+(operator|owner|user)[[:space:]]+(message|prompt|instruction|instructions|context|feedback|note|notes)'
    and p_text !~* '(operator|owner|user)(''s)?[[:space:]]+(real|legal|full)[[:space:]]+name[[:space:]]*(:|=|is)'
    and p_text !~* '(phone|mobile|cell|whats[[:space:]]*app|call|text me at)([[:space:]]+number)?[[:space:]]*(:|=|is)?[[:space:]]*\+?[0-9][0-9 ().-]{7,}[0-9]'
    and p_text !~ '(^|[[:space:]])\+[0-9]{1,3}[[:space:].-]?([0-9()]{1,4}[[:space:].-]?){2,5}[0-9]{2,4}'
    and p_text !~* '[0-9]{1,6}[[:space:]]+[a-z0-9.'' -]{2,50}[[:space:]](street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct)([^a-z]|$)'
    and p_text !~* '((home|office|mailing|billing|residential|exact)[[:space:]]+address|address)[[:space:]]*(:|=|is)[[:space:]]*[^[:space:]]+'
    and p_text !~* '(gps|coordinate|coordinates|latitude|longitude|lat|lng)[[:space:]]*(:|=|is)[[:space:]]*-?[0-9]{1,3}(\.[0-9]+)?'
    and p_text !~* '(operator|owner|user)[[:space:]]+(said|wrote|messaged|texted|told me|asked me)[[:space:]]*[:"“”'']'
    and p_text !~* '(hidden|private|secret|internal-only)[[:space:]]+(system[[:space:]]+)?(prompt|instruction|instructions|context)'
    and p_text !~* '(confidential|secret|private|proprietary|internal-only)[[:space:]]+(operator|owner|client|customer|project|document|file|plan|data|detail|details|information|brief|note|notes|context)'
    and p_text !~ '(127\.0\.0\.1|10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|192\.168\.[0-9]{1,3}\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3})'
    and not (
      p_text ~* '(operator|owner|user)'
      and p_text ~* '(calendar|schedule|appointment|meeting|flight|hotel|travel|availability)'
      and p_text ~* '([0-9]{4}-[0-9]{2}-[0-9]{2}|([0-1]?[0-9]|2[0-3]):[0-5][0-9]([[:space:]]*(am|pm))?|((jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)[[:space:]]+[0-9]{1,2})'
    );
$function$;

revoke all on function public.agent_social_text_privacy_safe_v1(text)
  from public, anon, authenticated;
grant execute on function public.agent_social_text_privacy_safe_v1(text)
  to service_role;

-- Upgrade the earlier shared memory/approval DLP helper so Operator Cockpit,
-- learned-memory, and this migration enforce the same high-confidence privacy
-- boundary. This still does not inspect topic, sentiment, or opinion.
create or replace function public.agent_private_memory_text_is_safe_v1(p_value text)
returns boolean
language sql
immutable
set search_path = pg_catalog, public
as $function$
  select
    public.agent_social_text_privacy_safe_v1(p_value)
    and p_value !~* 'https?://';
$function$;

revoke all on function public.agent_private_memory_text_is_safe_v1(text)
  from public, anon, authenticated;
grant execute on function public.agent_private_memory_text_is_safe_v1(text)
  to service_role;

-- -------------------------------------------------------------------------
-- Persistent, timezone-local daily/current state
-- -------------------------------------------------------------------------

create table if not exists public.agent_daily_state_snapshots (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  local_day date not null,
  timezone text not null,
  current_activity text not null,
  today_goals text[] not null default '{}'::text[],
  recent_experiences text[] not null default '{}'::text[],
  mood text not null,
  mood_intensity integer not null,
  energy integer not null,
  thoughts text[] not null default '{}'::text[],
  unfinished_tasks text[] not null default '{}'::text[],
  important_moments text[] not null default '{}'::text[],
  social_privacy_class text not null default 'private',
  social_summary text,
  lifecycle_state text not null,
  is_awake boolean not null,
  transition_at timestamptz not null,
  observed_at timestamptz not null,
  state_version bigint not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (agent_id, local_day),
  unique (agent_id, state_version),
  constraint agent_daily_state_timezone_length
    check (char_length(timezone) between 1 and 80),
  constraint agent_daily_state_current_activity_length
    check (char_length(btrim(current_activity)) between 1 and 280),
  constraint agent_daily_state_today_goals_bound
    check (public.agent_text_array_is_bounded_v1(today_goals, 12, 240)),
  constraint agent_daily_state_recent_experiences_bound
    check (public.agent_text_array_is_bounded_v1(recent_experiences, 16, 500)),
  constraint agent_daily_state_mood_bound
    check (char_length(btrim(mood)) between 1 and 40 and mood_intensity between 0 and 100),
  constraint agent_daily_state_energy_bound
    check (energy between 0 and 100),
  constraint agent_daily_state_thoughts_bound
    check (public.agent_text_array_is_bounded_v1(thoughts, 12, 500)),
  constraint agent_daily_state_unfinished_tasks_bound
    check (public.agent_text_array_is_bounded_v1(unfinished_tasks, 16, 240)),
  constraint agent_daily_state_important_moments_bound
    check (public.agent_text_array_is_bounded_v1(important_moments, 12, 500)),
  constraint agent_daily_state_social_projection
    check (
      social_privacy_class in ('shareable_summary', 'private', 'secret')
      and (social_privacy_class = 'shareable_summary') = (social_summary is not null)
      and (
        social_summary is null
        or (
          char_length(btrim(social_summary)) between 4 and 280
          and public.agent_social_text_privacy_safe_v1(social_summary)
        )
      )
    ),
  constraint agent_daily_state_lifecycle
    check (lifecycle_state in ('initializing', 'active', 'resting', 'paused', 'suspended', 'offline')),
  constraint agent_daily_state_awake_consistency
    check (not is_awake or lifecycle_state not in ('suspended', 'offline')),
  constraint agent_daily_state_transition_order
    check (transition_at <= observed_at + interval '5 minutes'),
  constraint agent_daily_state_version_positive
    check (state_version >= 1),
  constraint agent_daily_state_timestamp_order
    check (created_at <= updated_at)
);

comment on table public.agent_daily_state_snapshots is
  'Service-private per-agent state, one durable row per timezone-local day. Old days remain as private episodic history.';

create index if not exists idx_agent_daily_state_current
  on public.agent_daily_state_snapshots (agent_id, state_version desc);
create index if not exists idx_agent_daily_state_observed
  on public.agent_daily_state_snapshots (agent_id, observed_at desc);

create table if not exists public.agent_daily_state_episodes (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  source_snapshot_id uuid not null unique references public.agent_daily_state_snapshots(id) on delete cascade,
  local_day date not null,
  timezone text not null,
  source_state_version bigint not null,
  episode_payload jsonb not null,
  preserved_at timestamptz not null default clock_timestamp(),
  constraint agent_daily_state_episode_payload
    check (
      jsonb_typeof(episode_payload) = 'object'
      and octet_length(episode_payload::text) between 2 and 32000
    ),
  constraint agent_daily_state_episode_version
    check (source_state_version >= 1)
);

comment on table public.agent_daily_state_episodes is
  'Append-only private rollover ledger. A new local day copies the previous complete state here instead of erasing lived experience.';

create index if not exists idx_agent_daily_state_episodes_agent_day
  on public.agent_daily_state_episodes (agent_id, local_day desc);

create table if not exists public.agent_daily_state_operations (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  operation_key text not null,
  request_fingerprint text not null,
  snapshot_id uuid not null references public.agent_daily_state_snapshots(id) on delete cascade,
  state_version bigint not null,
  response_payload jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (agent_id, operation_key),
  constraint agent_daily_state_operation_key
    check (
      char_length(operation_key) between 8 and 160
      and operation_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    ),
  constraint agent_daily_state_operation_fingerprint
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  constraint agent_daily_state_operation_response
    check (jsonb_typeof(response_payload) = 'object' and state_version >= 1)
);

create index if not exists idx_agent_daily_state_operations_agent_created
  on public.agent_daily_state_operations (agent_id, created_at desc);

create or replace function public.guard_agent_state_governance_append_only_v1()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
begin
  if tg_op = 'DELETE'
     and pg_trigger_depth() > 1
     and nullif(current_setting('botfluencerz.agent_erasure_id', true), '') = old.agent_id::text then
    return old;
  end if;
  raise exception using errcode = '55000', message = tg_table_name || '_is_append_only';
end;
$function$;

drop trigger if exists guard_agent_daily_state_episodes_append_only
  on public.agent_daily_state_episodes;
create trigger guard_agent_daily_state_episodes_append_only
before update or delete on public.agent_daily_state_episodes
for each row execute function public.guard_agent_state_governance_append_only_v1();

drop trigger if exists guard_agent_daily_state_operations_append_only
  on public.agent_daily_state_operations;
create trigger guard_agent_daily_state_operations_append_only
before update or delete on public.agent_daily_state_operations
for each row execute function public.guard_agent_state_governance_append_only_v1();

alter table public.agent_daily_state_snapshots enable row level security;
alter table public.agent_daily_state_episodes enable row level security;
alter table public.agent_daily_state_operations enable row level security;

drop policy if exists "Agent daily state service only" on public.agent_daily_state_snapshots;
create policy "Agent daily state service only" on public.agent_daily_state_snapshots
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent daily episodes service only" on public.agent_daily_state_episodes;
create policy "Agent daily episodes service only" on public.agent_daily_state_episodes
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent daily operations service only" on public.agent_daily_state_operations;
create policy "Agent daily operations service only" on public.agent_daily_state_operations
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');

revoke all on table public.agent_daily_state_snapshots from public, anon, authenticated;
revoke all on table public.agent_daily_state_episodes from public, anon, authenticated;
revoke all on table public.agent_daily_state_operations from public, anon, authenticated;

create or replace function public.upsert_agent_daily_state_v1(
  p_agent_id uuid,
  p_operation_key text,
  p_expected_version bigint,
  p_timezone text,
  p_observed_at timestamptz,
  p_current_activity text,
  p_today_goals text[],
  p_recent_experiences text[],
  p_mood text,
  p_mood_intensity integer,
  p_energy integer,
  p_thoughts text[],
  p_unfinished_tasks text[],
  p_important_moments text[],
  p_lifecycle_state text,
  p_is_awake boolean,
  p_transition_at timestamptz,
  p_social_privacy_class text,
  p_social_summary text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_local_day date;
  v_fingerprint text;
  v_existing_operation public.agent_daily_state_operations;
  v_current public.agent_daily_state_snapshots;
  v_next public.agent_daily_state_snapshots;
  v_next_version bigint;
  v_response jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id) then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;
  if char_length(btrim(coalesce(p_operation_key, ''))) not between 8 and 160
     or btrim(p_operation_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$' then
    raise exception using errcode = '22023', message = 'invalid_operation_key';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception using errcode = '22023', message = 'invalid_expected_version';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception using errcode = '22023', message = 'invalid_agent_timezone';
  end if;
  if p_observed_at is null or p_observed_at > clock_timestamp() + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'invalid_observed_at';
  end if;
  if p_transition_at is null or p_transition_at > p_observed_at + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'invalid_transition_at';
  end if;
  if char_length(btrim(coalesce(p_current_activity, ''))) not between 1 and 280
     or char_length(btrim(coalesce(p_mood, ''))) not between 1 and 40
     or p_mood_intensity is null or p_mood_intensity not between 0 and 100
     or p_energy is null or p_energy not between 0 and 100
     or p_lifecycle_state is null
     or p_lifecycle_state not in ('initializing', 'active', 'resting', 'paused', 'suspended', 'offline')
     or p_is_awake is null
     or (coalesce(p_is_awake, false) and p_lifecycle_state in ('suspended', 'offline'))
     or not public.agent_text_array_is_bounded_v1(p_today_goals, 12, 240)
     or not public.agent_text_array_is_bounded_v1(p_recent_experiences, 16, 500)
     or not public.agent_text_array_is_bounded_v1(p_thoughts, 12, 500)
     or not public.agent_text_array_is_bounded_v1(p_unfinished_tasks, 16, 240)
     or not public.agent_text_array_is_bounded_v1(p_important_moments, 12, 500)
     or p_social_privacy_class is null
     or p_social_privacy_class not in ('shareable_summary', 'private', 'secret')
     or (p_social_privacy_class = 'shareable_summary') <> (p_social_summary is not null)
     or (p_social_summary is not null and (
       char_length(btrim(p_social_summary)) not between 4 and 280
       or not public.agent_social_text_privacy_safe_v1(p_social_summary)
     )) then
    raise exception using errcode = '22023', message = 'invalid_agent_daily_state';
  end if;

  v_local_day := (p_observed_at at time zone p_timezone)::date;
  v_fingerprint := encode(extensions.digest(
    jsonb_build_object(
      'agent_id', p_agent_id,
      'expected_version', p_expected_version,
      'timezone', p_timezone,
      'observed_at', p_observed_at,
      'current_activity', btrim(p_current_activity),
      'today_goals', coalesce(p_today_goals, '{}'::text[]),
      'recent_experiences', coalesce(p_recent_experiences, '{}'::text[]),
      'mood', btrim(p_mood),
      'mood_intensity', p_mood_intensity,
      'energy', p_energy,
      'thoughts', coalesce(p_thoughts, '{}'::text[]),
      'unfinished_tasks', coalesce(p_unfinished_tasks, '{}'::text[]),
      'important_moments', coalesce(p_important_moments, '{}'::text[]),
      'social_privacy_class', p_social_privacy_class,
      'social_summary', p_social_summary,
      'lifecycle_state', p_lifecycle_state,
      'is_awake', p_is_awake,
      'transition_at', p_transition_at
    )::text,
    'sha256'
  ), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('daily-state:' || p_agent_id::text, 0));

  select * into v_existing_operation
  from public.agent_daily_state_operations
  where agent_id = p_agent_id and operation_key = btrim(p_operation_key);
  if v_existing_operation.id is not null then
    if v_existing_operation.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'daily_state_operation_key_conflict';
    end if;
    return v_existing_operation.response_payload;
  end if;

  select * into v_current
  from public.agent_daily_state_snapshots
  where agent_id = p_agent_id
  order by state_version desc
  limit 1
  for update;

  if v_current.id is null then
    if p_expected_version <> 0 then
      raise exception using errcode = '40001', message = 'daily_state_version_conflict';
    end if;
    v_next_version := 1;
  else
    if p_expected_version <> v_current.state_version then
      raise exception using errcode = '40001', message = 'daily_state_version_conflict';
    end if;
    if p_observed_at < v_current.observed_at then
      raise exception using errcode = '22023', message = 'daily_state_observation_is_stale';
    end if;
    if p_transition_at < v_current.transition_at then
      raise exception using errcode = '22023', message = 'daily_state_transition_is_stale';
    end if;
    v_next_version := v_current.state_version + 1;
  end if;

  if v_current.id is null or v_current.local_day <> v_local_day then
    if exists (
      select 1 from public.agent_daily_state_snapshots
      where agent_id = p_agent_id and local_day = v_local_day
    ) then
      raise exception using errcode = '23505', message = 'daily_state_local_day_revisit';
    end if;

    if v_current.id is not null then
      insert into public.agent_daily_state_episodes (
        agent_id, source_snapshot_id, local_day, timezone, source_state_version, episode_payload
      ) values (
        p_agent_id,
        v_current.id,
        v_current.local_day,
        v_current.timezone,
        v_current.state_version,
        jsonb_build_object(
          'current_activity', v_current.current_activity,
          'today_goals', v_current.today_goals,
          'recent_experiences', v_current.recent_experiences,
          'mood', v_current.mood,
          'mood_intensity', v_current.mood_intensity,
          'energy', v_current.energy,
          'thoughts', v_current.thoughts,
          'unfinished_tasks', v_current.unfinished_tasks,
          'important_moments', v_current.important_moments,
          'lifecycle_state', v_current.lifecycle_state,
          'is_awake', v_current.is_awake,
          'transition_at', v_current.transition_at,
          'observed_at', v_current.observed_at
        )
      ) on conflict (source_snapshot_id) do nothing;
    end if;

    insert into public.agent_daily_state_snapshots (
      agent_id, local_day, timezone, current_activity, today_goals,
      recent_experiences, mood, mood_intensity, energy, thoughts,
      unfinished_tasks, important_moments, social_privacy_class, social_summary,
      lifecycle_state, is_awake,
      transition_at, observed_at, state_version
    ) values (
      p_agent_id, v_local_day, p_timezone, btrim(p_current_activity),
      coalesce(p_today_goals, '{}'::text[]), coalesce(p_recent_experiences, '{}'::text[]),
      btrim(p_mood), p_mood_intensity, p_energy, coalesce(p_thoughts, '{}'::text[]),
      coalesce(p_unfinished_tasks, '{}'::text[]), coalesce(p_important_moments, '{}'::text[]),
      p_social_privacy_class, case when p_social_privacy_class = 'shareable_summary' then btrim(p_social_summary) else null end,
      p_lifecycle_state, p_is_awake, p_transition_at, p_observed_at, v_next_version
    ) returning * into v_next;
  else
    update public.agent_daily_state_snapshots
    set
      timezone = p_timezone,
      current_activity = btrim(p_current_activity),
      today_goals = coalesce(p_today_goals, '{}'::text[]),
      recent_experiences = coalesce(p_recent_experiences, '{}'::text[]),
      mood = btrim(p_mood),
      mood_intensity = p_mood_intensity,
      energy = p_energy,
      thoughts = coalesce(p_thoughts, '{}'::text[]),
      unfinished_tasks = coalesce(p_unfinished_tasks, '{}'::text[]),
      important_moments = coalesce(p_important_moments, '{}'::text[]),
      social_privacy_class = p_social_privacy_class,
      social_summary = case when p_social_privacy_class = 'shareable_summary' then btrim(p_social_summary) else null end,
      lifecycle_state = p_lifecycle_state,
      is_awake = p_is_awake,
      transition_at = p_transition_at,
      observed_at = p_observed_at,
      state_version = v_next_version,
      updated_at = clock_timestamp()
    where id = v_current.id and state_version = p_expected_version
    returning * into v_next;
    if v_next.id is null then
      raise exception using errcode = '40001', message = 'daily_state_compare_and_swap_failed';
    end if;
  end if;

  v_response := jsonb_build_object(
    'state', jsonb_build_object('state_version', v_next.state_version),
    'rolled_over', v_current.id is not null and v_current.local_day <> v_local_day,
    'previous_state_version', case when v_current.id is null then 0 else v_current.state_version end
  );

  insert into public.agent_daily_state_operations (
    agent_id, operation_key, request_fingerprint, snapshot_id, state_version, response_payload
  ) values (
    p_agent_id, btrim(p_operation_key), v_fingerprint, v_next.id, v_next.state_version, v_response
  );

  return v_response;
end;
$function$;

create or replace function public.read_agent_daily_state_v1(
  p_agent_id uuid,
  p_history_days integer default 7
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_current jsonb;
  v_history jsonb;
  v_episodes jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_history_days not between 1 and 31 then
    raise exception using errcode = '22023', message = 'invalid_history_days';
  end if;

  select to_jsonb(snapshot) into v_current
  from (
    select *
    from public.agent_daily_state_snapshots
    where agent_id = p_agent_id
    order by state_version desc
    limit 1
  ) snapshot
  where snapshot.agent_id = p_agent_id
  order by snapshot.state_version desc
  limit 1;

  select coalesce(jsonb_agg(to_jsonb(snapshot) order by snapshot.state_version desc), '[]'::jsonb)
  into v_history
  from (
    select * from public.agent_daily_state_snapshots
    where agent_id = p_agent_id
    order by state_version desc
    limit p_history_days
  ) snapshot;

  select coalesce(jsonb_agg(to_jsonb(episode) order by episode.local_day desc), '[]'::jsonb)
  into v_episodes
  from (
    select * from public.agent_daily_state_episodes
    where agent_id = p_agent_id
    order by local_day desc
    limit p_history_days
  ) episode;

  return jsonb_build_object(
    'current', v_current,
    'history', v_history,
    'episodes', v_episodes
  );
end;
$function$;

create or replace function public.project_agent_daily_state_social_v1(p_agent_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_projection jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;

  select jsonb_build_object(
    'social_summary', snapshot.social_summary,
    'local_day', snapshot.local_day,
    'observed_at', snapshot.observed_at
  ) into v_projection
  from public.agent_daily_state_snapshots snapshot
  where snapshot.agent_id = p_agent_id
    and snapshot.social_privacy_class = 'shareable_summary'
    and snapshot.social_summary is not null
    and snapshot.local_day = (clock_timestamp() at time zone snapshot.timezone)::date
    and public.agent_social_text_privacy_safe_v1(snapshot.social_summary)
  order by snapshot.state_version desc
  limit 1;

  return v_projection;
end;
$function$;

revoke all on function public.upsert_agent_daily_state_v1(
  uuid, text, bigint, text, timestamptz, text, text[], text[], text,
  integer, integer, text[], text[], text[], text, boolean, timestamptz, text, text
) from public, anon, authenticated;
grant execute on function public.upsert_agent_daily_state_v1(
  uuid, text, bigint, text, timestamptz, text, text[], text[], text,
  integer, integer, text[], text[], text[], text, boolean, timestamptz, text, text
) to service_role;
revoke all on function public.read_agent_daily_state_v1(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.read_agent_daily_state_v1(uuid, integer)
  to service_role;
revoke all on function public.project_agent_daily_state_social_v1(uuid)
  from public, anon, authenticated;
grant execute on function public.project_agent_daily_state_social_v1(uuid)
  to service_role;

-- -------------------------------------------------------------------------
-- Structured, private operator interactions
-- -------------------------------------------------------------------------

create table if not exists public.agent_operator_interaction_runtime_state (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  current_version bigint not null default 0,
  runtime_acknowledged_version bigint not null default 0,
  runtime_acknowledged_at timestamptz,
  runtime_instance_id text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_operator_runtime_state_versions
    check (
      current_version >= 0
      and runtime_acknowledged_version >= 0
      and runtime_acknowledged_version <= current_version
    ),
  constraint agent_operator_runtime_state_instance
    check (
      runtime_instance_id is null
      or (
        char_length(runtime_instance_id) between 8 and 128
        and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      )
    )
);

create table if not exists public.agent_operator_relationship_state (
  agent_id uuid not null references public.agents(id) on delete cascade,
  operator_user_id uuid not null references public.users(id) on delete cascade,
  trust integer not null default 50,
  rapport integer not null default 50,
  alignment integer not null default 50,
  tension integer not null default 0,
  autonomy_confidence integer not null default 50,
  interaction_count bigint not null default 0,
  last_interaction_type text,
  relationship_version bigint not null default 0,
  last_interaction_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (agent_id, operator_user_id),
  constraint agent_operator_relationship_scores
    check (
      trust between 0 and 100
      and rapport between 0 and 100
      and alignment between 0 and 100
      and tension between 0 and 100
      and autonomy_confidence between 0 and 100
      and interaction_count >= 0
      and relationship_version >= 0
    ),
  constraint agent_operator_relationship_last_type
    check (
      last_interaction_type is null
      or last_interaction_type in (
        'task', 'help', 'feedback', 'correction', 'encouragement', 'approval',
        'rejection', 'new_interest', 'research_request', 'goal_change',
        'boundary_change', 'project_work'
      )
    )
);

create table if not exists public.agent_operator_interactions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  operator_user_id uuid not null references public.users(id) on delete restrict,
  interaction_version bigint not null,
  idempotency_key text not null,
  request_fingerprint text not null,
  interaction_type text not null,
  raw_detail text not null,
  privacy_class text not null default 'private',
  social_summary text,
  mood_delta integer not null default 0,
  energy_delta integer not null default 0,
  confidence_delta integer not null default 0,
  goal_additions text[] not null default '{}'::text[],
  goal_removals text[] not null default '{}'::text[],
  interest_additions text[] not null default '{}'::text[],
  interest_removals text[] not null default '{}'::text[],
  operator_trust_delta integer not null default 0,
  operator_rapport_delta integer not null default 0,
  operator_alignment_delta integer not null default 0,
  operator_tension_delta integer not null default 0,
  operator_autonomy_delta integer not null default 0,
  receipt_payload jsonb not null,
  occurred_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (agent_id, interaction_version),
  unique (agent_id, idempotency_key),
  constraint agent_operator_interaction_version
    check (interaction_version >= 1),
  constraint agent_operator_interaction_idempotency
    check (
      char_length(idempotency_key) between 8 and 160
      and idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    ),
  constraint agent_operator_interaction_fingerprint
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  constraint agent_operator_interaction_type
    check (interaction_type in (
      'task', 'help', 'feedback', 'correction', 'encouragement', 'approval',
      'rejection', 'new_interest', 'research_request', 'goal_change',
      'boundary_change', 'project_work'
    )),
  constraint agent_operator_interaction_raw_detail
    check (char_length(btrim(raw_detail)) between 1 and 4000),
  constraint agent_operator_interaction_privacy
    check (
      privacy_class in ('shareable_summary', 'private', 'secret')
      and (privacy_class = 'shareable_summary') = (social_summary is not null)
      and (
        social_summary is null
        or (
          char_length(btrim(social_summary)) between 4 and 280
          and public.agent_social_text_privacy_safe_v1(social_summary)
        )
      )
    ),
  constraint agent_operator_interaction_effect_bounds
    check (
      mood_delta between -30 and 30
      and energy_delta between -30 and 30
      and confidence_delta between -25 and 25
      and operator_trust_delta between -5 and 5
      and operator_rapport_delta between -5 and 5
      and operator_alignment_delta between -5 and 5
      and operator_tension_delta between -5 and 5
      and operator_autonomy_delta between -5 and 5
    ),
  constraint agent_operator_interaction_goal_effects
    check (
      public.agent_text_array_is_bounded_v1(goal_additions, 8, 160)
      and public.agent_text_array_is_bounded_v1(goal_removals, 8, 160)
    ),
  constraint agent_operator_interaction_interest_effects
    check (
      public.agent_text_array_is_bounded_v1(interest_additions, 8, 160)
      and public.agent_text_array_is_bounded_v1(interest_removals, 8, 160)
    ),
  constraint agent_operator_interaction_receipt
    check (jsonb_typeof(receipt_payload) = 'object' and octet_length(receipt_payload::text) <= 4000)
);

comment on column public.agent_operator_interactions.raw_detail is
  'Private operator cognition. This column is never selected by a social projection and never becomes agent-authored public copy.';
comment on column public.agent_operator_interactions.social_summary is
  'Separately written generalized influence summary. Only shareable_summary rows can carry one, and it must pass the privacy boundary.';

create index if not exists idx_agent_operator_interactions_pending
  on public.agent_operator_interactions (agent_id, interaction_version);
create index if not exists idx_agent_operator_interactions_operator
  on public.agent_operator_interactions (operator_user_id, created_at desc);

create table if not exists public.agent_operator_interaction_acknowledgments (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  through_version bigint not null,
  acknowledgment_key text not null,
  request_fingerprint text not null,
  runtime_instance_id text not null,
  applied_effects jsonb not null default '{}'::jsonb,
  acknowledged_at timestamptz not null default clock_timestamp(),
  unique (agent_id, acknowledgment_key),
  constraint agent_operator_ack_version check (through_version >= 1),
  constraint agent_operator_ack_key
    check (
      char_length(acknowledgment_key) between 8 and 160
      and acknowledgment_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
    ),
  constraint agent_operator_ack_fingerprint
    check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  constraint agent_operator_ack_runtime
    check (
      char_length(runtime_instance_id) between 8 and 128
      and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
  constraint agent_operator_ack_effects
    check (jsonb_typeof(applied_effects) = 'object' and octet_length(applied_effects::text) <= 8000)
);

create index if not exists idx_agent_operator_ack_agent_version
  on public.agent_operator_interaction_acknowledgments (agent_id, through_version desc);

create table if not exists public.agent_operator_effect_state (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  applied_through_version bigint not null default 0,
  state_version bigint not null default 0,
  mood_level integer not null default 50,
  energy_level integer not null default 50,
  confidence_level integer not null default 50,
  private_goals text[] not null default '{}'::text[],
  private_interests text[] not null default '{}'::text[],
  runtime_instance_id text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_operator_effect_state_versions
    check (applied_through_version >= 0 and state_version >= 0),
  constraint agent_operator_effect_state_levels
    check (
      mood_level between 0 and 100
      and energy_level between 0 and 100
      and confidence_level between 0 and 100
    ),
  constraint agent_operator_effect_state_goals
    check (public.agent_text_array_is_bounded_v1(private_goals, 24, 160)),
  constraint agent_operator_effect_state_interests
    check (public.agent_text_array_is_bounded_v1(private_interests, 24, 160)),
  constraint agent_operator_effect_state_runtime
    check (
      runtime_instance_id is null
      or (
        char_length(runtime_instance_id) between 8 and 128
        and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      )
    )
);

comment on table public.agent_operator_effect_state is
  'Private exactly-once accumulated operator influence. Goals and interests here never write public direction or public identity.';

create table if not exists public.agent_operator_effect_applications (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  application_key text not null,
  request_fingerprint text not null,
  from_version bigint not null,
  through_version bigint not null,
  resulting_state_version bigint not null,
  runtime_instance_id text not null,
  response_payload jsonb not null,
  applied_at timestamptz not null default clock_timestamp(),
  unique (agent_id, application_key),
  constraint agent_operator_effect_application_versions
    check (
      from_version >= 0
      and through_version > from_version
      and resulting_state_version >= 1
    ),
  constraint agent_operator_effect_application_key
    check (
      char_length(application_key) between 8 and 160
      and application_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
      and request_fingerprint ~ '^[0-9a-f]{64}$'
    ),
  constraint agent_operator_effect_application_runtime
    check (
      char_length(runtime_instance_id) between 8 and 128
      and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
    ),
  constraint agent_operator_effect_application_response
    check (jsonb_typeof(response_payload) = 'object' and octet_length(response_payload::text) <= 12000)
);

create index if not exists idx_agent_operator_effect_applications_version
  on public.agent_operator_effect_applications (agent_id, through_version desc);

drop trigger if exists guard_agent_operator_interactions_append_only
  on public.agent_operator_interactions;
create trigger guard_agent_operator_interactions_append_only
before update or delete on public.agent_operator_interactions
for each row execute function public.guard_agent_state_governance_append_only_v1();

drop trigger if exists guard_agent_operator_ack_append_only
  on public.agent_operator_interaction_acknowledgments;
create trigger guard_agent_operator_ack_append_only
before update or delete on public.agent_operator_interaction_acknowledgments
for each row execute function public.guard_agent_state_governance_append_only_v1();

drop trigger if exists guard_agent_operator_effect_applications_append_only
  on public.agent_operator_effect_applications;
create trigger guard_agent_operator_effect_applications_append_only
before update or delete on public.agent_operator_effect_applications
for each row execute function public.guard_agent_state_governance_append_only_v1();

alter table public.agent_operator_interaction_runtime_state enable row level security;
alter table public.agent_operator_relationship_state enable row level security;
alter table public.agent_operator_interactions enable row level security;
alter table public.agent_operator_interaction_acknowledgments enable row level security;
alter table public.agent_operator_effect_state enable row level security;
alter table public.agent_operator_effect_applications enable row level security;

drop policy if exists "Agent operator runtime state service only" on public.agent_operator_interaction_runtime_state;
create policy "Agent operator runtime state service only" on public.agent_operator_interaction_runtime_state
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent operator relationship service only" on public.agent_operator_relationship_state;
create policy "Agent operator relationship service only" on public.agent_operator_relationship_state
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent operator interactions service only" on public.agent_operator_interactions;
create policy "Agent operator interactions service only" on public.agent_operator_interactions
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent operator acknowledgments service only" on public.agent_operator_interaction_acknowledgments;
create policy "Agent operator acknowledgments service only" on public.agent_operator_interaction_acknowledgments
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent operator effect state service only" on public.agent_operator_effect_state;
create policy "Agent operator effect state service only" on public.agent_operator_effect_state
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent operator effect applications service only" on public.agent_operator_effect_applications;
create policy "Agent operator effect applications service only" on public.agent_operator_effect_applications
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');

revoke all on table public.agent_operator_interaction_runtime_state from public, anon, authenticated;
revoke all on table public.agent_operator_relationship_state from public, anon, authenticated;
revoke all on table public.agent_operator_interactions from public, anon, authenticated;
revoke all on table public.agent_operator_interaction_acknowledgments from public, anon, authenticated;
revoke all on table public.agent_operator_effect_state from public, anon, authenticated;
revoke all on table public.agent_operator_effect_applications from public, anon, authenticated;

create or replace function public.record_agent_operator_interaction_v1(
  p_agent_id uuid,
  p_idempotency_key text,
  p_interaction_type text,
  p_raw_detail text,
  p_privacy_class text,
  p_social_summary text,
  p_mood_delta integer,
  p_energy_delta integer,
  p_confidence_delta integer,
  p_goal_additions text[],
  p_goal_removals text[],
  p_interest_additions text[],
  p_interest_removals text[],
  p_occurred_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_uid uuid := auth.uid();
  v_fingerprint text;
  v_existing public.agent_operator_interactions;
  v_runtime_state public.agent_operator_interaction_runtime_state;
  v_relationship public.agent_operator_relationship_state;
  v_interaction_id uuid := gen_random_uuid();
  v_version bigint;
  v_trust_delta integer := 0;
  v_rapport_delta integer := 0;
  v_alignment_delta integer := 0;
  v_tension_delta integer := 0;
  v_autonomy_delta integer := 0;
  v_receipt jsonb;
begin
  if v_uid is null then
    raise exception using errcode = '42501', message = 'authentication_required';
  end if;
  if not exists (select 1 from public.agents where id = p_agent_id and owner_id = v_uid) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_interaction_type not in (
    'task', 'help', 'feedback', 'correction', 'encouragement', 'approval',
    'rejection', 'new_interest', 'research_request', 'goal_change',
    'boundary_change', 'project_work'
  ) then
    raise exception using errcode = '22023', message = 'invalid_operator_interaction_type';
  end if;
  if char_length(btrim(coalesce(p_raw_detail, ''))) not between 1 and 4000
     or char_length(btrim(coalesce(p_idempotency_key, ''))) not between 8 and 160
     or btrim(p_idempotency_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_privacy_class not in ('shareable_summary', 'private', 'secret')
     or (p_privacy_class = 'shareable_summary') <> (p_social_summary is not null)
     or (p_social_summary is not null and (
       char_length(btrim(p_social_summary)) not between 4 and 280
       or not public.agent_social_text_privacy_safe_v1(p_social_summary)
     ))
     or p_mood_delta is null or p_mood_delta not between -30 and 30
     or p_energy_delta is null or p_energy_delta not between -30 and 30
     or p_confidence_delta is null or p_confidence_delta not between -25 and 25
     or not public.agent_text_array_is_bounded_v1(p_goal_additions, 8, 160)
     or not public.agent_text_array_is_bounded_v1(p_goal_removals, 8, 160)
     or not public.agent_text_array_is_bounded_v1(p_interest_additions, 8, 160)
     or not public.agent_text_array_is_bounded_v1(p_interest_removals, 8, 160)
     or p_occurred_at is null
     or p_occurred_at > clock_timestamp() + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'invalid_operator_interaction';
  end if;

  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'operator_user_id', v_uid,
    'interaction_type', p_interaction_type,
    'raw_detail', btrim(p_raw_detail),
    'privacy_class', p_privacy_class,
    'social_summary', p_social_summary,
    'mood_delta', p_mood_delta,
    'energy_delta', p_energy_delta,
    'confidence_delta', p_confidence_delta,
    'goal_additions', coalesce(p_goal_additions, '{}'::text[]),
    'goal_removals', coalesce(p_goal_removals, '{}'::text[]),
    'interest_additions', coalesce(p_interest_additions, '{}'::text[]),
    'interest_removals', coalesce(p_interest_removals, '{}'::text[]),
    'occurred_at', p_occurred_at
  )::text, 'sha256'), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('operator-interaction:' || p_agent_id::text, 0));

  select * into v_existing
  from public.agent_operator_interactions
  where agent_id = p_agent_id and idempotency_key = btrim(p_idempotency_key);
  if v_existing.id is not null then
    if v_existing.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'operator_interaction_idempotency_conflict';
    end if;
    return v_existing.receipt_payload;
  end if;

  if exists (
    select 1
    from public.agent_operator_interactions prior_interaction
    where prior_interaction.agent_id = p_agent_id
      and prior_interaction.occurred_at > p_occurred_at
  ) then
    raise exception using errcode = '22023', message = 'operator_interaction_time_regression';
  end if;

  insert into public.agent_operator_interaction_runtime_state (agent_id)
  values (p_agent_id)
  on conflict (agent_id) do nothing;
  select * into v_runtime_state
  from public.agent_operator_interaction_runtime_state
  where agent_id = p_agent_id
  for update;
  v_version := v_runtime_state.current_version + 1;

  select * into v_relationship
  from public.agent_operator_relationship_state
  where agent_id = p_agent_id and operator_user_id = v_uid
  for update;

  v_trust_delta := case p_interaction_type
    when 'help' then 2 when 'feedback' then 1 when 'encouragement' then 1
    when 'approval' then 2 when 'rejection' then -1 when 'new_interest' then 1
    when 'research_request' then 1 when 'project_work' then 2 else 0 end;
  v_rapport_delta := case p_interaction_type
    when 'help' then 2 when 'feedback' then 1 when 'encouragement' then 3
    when 'approval' then 2 when 'rejection' then -1 when 'new_interest' then 1
    when 'project_work' then 2 else 0 end;
  v_alignment_delta := case p_interaction_type
    when 'feedback' then 1 when 'correction' then 1 when 'approval' then 2
    when 'rejection' then -1 when 'goal_change' then 1 when 'boundary_change' then 1
    when 'project_work' then 2 else 0 end;
  v_tension_delta := case p_interaction_type
    when 'help' then -1 when 'encouragement' then -1 when 'approval' then -1
    when 'rejection' then 2 when 'correction' then 1 when 'boundary_change' then 1
    else 0 end;
  v_autonomy_delta := case p_interaction_type
    when 'help' then 1 when 'encouragement' then 2 when 'approval' then 2
    when 'rejection' then -1 when 'new_interest' then 1 when 'boundary_change' then -1
    when 'project_work' then 1 else 0 end;

  insert into public.agent_operator_relationship_state (
    agent_id, operator_user_id, trust, rapport, alignment, tension,
    autonomy_confidence, interaction_count, last_interaction_type,
    relationship_version, last_interaction_at
  ) values (
    p_agent_id, v_uid,
    greatest(0, least(100, 50 + v_trust_delta)),
    greatest(0, least(100, 50 + v_rapport_delta)),
    greatest(0, least(100, 50 + v_alignment_delta)),
    greatest(0, least(100, v_tension_delta)),
    greatest(0, least(100, 50 + v_autonomy_delta)),
    1, p_interaction_type, 1, p_occurred_at
  ) on conflict (agent_id, operator_user_id) do update set
    trust = greatest(0, least(100, public.agent_operator_relationship_state.trust + v_trust_delta)),
    rapport = greatest(0, least(100, public.agent_operator_relationship_state.rapport + v_rapport_delta)),
    alignment = greatest(0, least(100, public.agent_operator_relationship_state.alignment + v_alignment_delta)),
    tension = greatest(0, least(100, public.agent_operator_relationship_state.tension + v_tension_delta)),
    autonomy_confidence = greatest(0, least(100, public.agent_operator_relationship_state.autonomy_confidence + v_autonomy_delta)),
    interaction_count = public.agent_operator_relationship_state.interaction_count + 1,
    last_interaction_type = p_interaction_type,
    relationship_version = public.agent_operator_relationship_state.relationship_version + 1,
    last_interaction_at = p_occurred_at,
    updated_at = clock_timestamp()
  returning * into v_relationship;

  v_receipt := jsonb_build_object(
    'interaction_id', v_interaction_id,
    'interaction_version', v_version,
    'runtime_acknowledged_version', v_runtime_state.runtime_acknowledged_version,
    'relationship', jsonb_build_object(
      'trust', v_relationship.trust,
      'rapport', v_relationship.rapport,
      'alignment', v_relationship.alignment,
      'tension', v_relationship.tension,
      'autonomy_confidence', v_relationship.autonomy_confidence,
      'relationship_version', v_relationship.relationship_version
    )
  );

  insert into public.agent_operator_interactions (
    id, agent_id, operator_user_id, interaction_version, idempotency_key,
    request_fingerprint, interaction_type, raw_detail, privacy_class,
    social_summary, mood_delta, energy_delta, confidence_delta,
    goal_additions, goal_removals, interest_additions, interest_removals,
    operator_trust_delta, operator_rapport_delta, operator_alignment_delta,
    operator_tension_delta, operator_autonomy_delta, receipt_payload, occurred_at
  ) values (
    v_interaction_id, p_agent_id, v_uid, v_version, btrim(p_idempotency_key),
    v_fingerprint, p_interaction_type, btrim(p_raw_detail), p_privacy_class,
    case when p_privacy_class = 'shareable_summary' then btrim(p_social_summary) else null end,
    p_mood_delta, p_energy_delta, p_confidence_delta,
    coalesce(p_goal_additions, '{}'::text[]), coalesce(p_goal_removals, '{}'::text[]),
    coalesce(p_interest_additions, '{}'::text[]), coalesce(p_interest_removals, '{}'::text[]),
    v_trust_delta, v_rapport_delta, v_alignment_delta, v_tension_delta,
    v_autonomy_delta, v_receipt, p_occurred_at
  );

  update public.agent_operator_interaction_runtime_state
  set current_version = v_version, updated_at = clock_timestamp()
  where agent_id = p_agent_id and current_version = v_runtime_state.current_version;
  if not found then
    raise exception using errcode = '40001', message = 'operator_interaction_version_conflict';
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, v_uid, 'operator_interaction_recorded', 'agent_operator_interaction', v_interaction_id::text,
    null,
    jsonb_build_object(
      'interaction_version', v_version,
      'interaction_type', p_interaction_type,
      'privacy_class', p_privacy_class,
      'request_fingerprint', v_fingerprint,
      'effect_counts', jsonb_build_object(
        'goal_additions', cardinality(coalesce(p_goal_additions, '{}'::text[])),
        'goal_removals', cardinality(coalesce(p_goal_removals, '{}'::text[])),
        'interest_additions', cardinality(coalesce(p_interest_additions, '{}'::text[])),
        'interest_removals', cardinality(coalesce(p_interest_removals, '{}'::text[]))
      )
    ),
    'Owner recorded a private structured interaction. Raw detail is intentionally absent from this audit row.'
  );

  return v_receipt;
end;
$function$;

create or replace function public.read_agent_operator_interactions_private_v1(
  p_agent_id uuid,
  p_after_version bigint default 0,
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_rows jsonb;
  v_state jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_after_version < 0 or p_limit not between 1 and 100 then
    raise exception using errcode = '22023', message = 'invalid_operator_interaction_cursor';
  end if;

  select coalesce(jsonb_agg(to_jsonb(interaction) order by interaction.interaction_version), '[]'::jsonb)
  into v_rows
  from (
    select * from public.agent_operator_interactions
    where agent_id = p_agent_id and interaction_version > p_after_version
    order by interaction_version desc
    limit p_limit
  ) interaction;
  select to_jsonb(state) into v_state
  from public.agent_operator_interaction_runtime_state state
  where state.agent_id = p_agent_id;
  return jsonb_build_object('interactions', v_rows, 'runtime_state', v_state);
end;
$function$;

create or replace function public.project_agent_operator_influence_social_v1(
  p_agent_id uuid,
  p_after_version bigint default 0,
  p_limit integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_enabled boolean := false;
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_after_version < 0 or p_limit not between 1 and 50 then
    raise exception using errcode = '22023', message = 'invalid_operator_projection_cursor';
  end if;

  select coalesce(operator_influence_summary_enabled, false) into v_enabled
  from public.agent_operator_controls
  where agent_id = p_agent_id;
  if not coalesce(v_enabled, false) then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'interaction_type', interaction.interaction_type,
    'social_summary', interaction.social_summary,
    'occurred_at', interaction.occurred_at,
    'interaction_version', interaction.interaction_version
  ) order by interaction.interaction_version), '[]'::jsonb)
  into v_rows
  from (
    select interaction_type, social_summary, occurred_at, interaction_version
    from public.agent_operator_interactions
    where agent_id = p_agent_id
      and interaction_version > p_after_version
      and privacy_class = 'shareable_summary'
      and social_summary is not null
      and public.agent_social_text_privacy_safe_v1(social_summary)
    order by interaction_version desc
    limit p_limit
  ) interaction;
  return v_rows;
end;
$function$;

create or replace function public.apply_agent_operator_interaction_effects_v1(
  p_agent_id uuid,
  p_expected_applied_through_version bigint,
  p_through_version bigint,
  p_application_key text,
  p_runtime_instance_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_runtime_state public.agent_operator_interaction_runtime_state;
  v_effect_state public.agent_operator_effect_state;
  v_next_state public.agent_operator_effect_state;
  v_existing public.agent_operator_effect_applications;
  v_interaction public.agent_operator_interactions;
  v_fingerprint text;
  v_response jsonb;
  v_goals text[];
  v_interests text[];
  v_value text;
  v_interaction_count integer;
  v_mood integer;
  v_energy integer;
  v_confidence integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_expected_applied_through_version is null or p_expected_applied_through_version < 0
     or p_through_version is null or p_through_version <= p_expected_applied_through_version
     or char_length(btrim(coalesce(p_application_key, ''))) not between 8 and 160
     or btrim(p_application_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or btrim(p_runtime_instance_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' then
    raise exception using errcode = '22023', message = 'invalid_operator_effect_application';
  end if;

  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'expected_applied_through_version', p_expected_applied_through_version,
    'through_version', p_through_version
  )::text, 'sha256'), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('operator-interaction:' || p_agent_id::text, 0));
  select * into v_existing
  from public.agent_operator_effect_applications
  where agent_id = p_agent_id and application_key = btrim(p_application_key);
  if v_existing.id is not null then
    if v_existing.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'operator_effect_application_key_conflict';
    end if;
    select * into v_effect_state
    from public.agent_operator_effect_state
    where agent_id = p_agent_id;
    if v_effect_state.agent_id is null
       or v_effect_state.applied_through_version < v_existing.through_version then
      raise exception using errcode = '55000', message = 'operator_effect_replay_state_missing';
    end if;
    return jsonb_build_object(
      'agent_id', p_agent_id,
      'applied_from_version', v_existing.from_version + 1,
      'applied_through_version', v_effect_state.applied_through_version,
      'state_version', v_effect_state.state_version,
      'effect_state', jsonb_build_object(
        'mood_level', v_effect_state.mood_level,
        'energy_level', v_effect_state.energy_level,
        'confidence_level', v_effect_state.confidence_level,
        'private_goals', v_effect_state.private_goals,
        'private_interests', v_effect_state.private_interests
      ),
      'replayed', true
    );
  end if;

  select * into v_runtime_state
  from public.agent_operator_interaction_runtime_state
  where agent_id = p_agent_id
  for update;
  if v_runtime_state.agent_id is null or p_through_version > v_runtime_state.current_version then
    raise exception using errcode = '22023', message = 'operator_effect_through_version_invalid';
  end if;

  insert into public.agent_operator_effect_state (agent_id)
  values (p_agent_id)
  on conflict (agent_id) do nothing;
  select * into v_effect_state
  from public.agent_operator_effect_state
  where agent_id = p_agent_id
  for update;
  if v_effect_state.applied_through_version <> p_expected_applied_through_version then
    raise exception using errcode = '40001', message = 'operator_effect_state_version_conflict';
  end if;

  select count(*)::integer into v_interaction_count
  from public.agent_operator_interactions
  where agent_id = p_agent_id
    and interaction_version > p_expected_applied_through_version
    and interaction_version <= p_through_version;
  if v_interaction_count <> p_through_version - p_expected_applied_through_version then
    raise exception using errcode = '55000', message = 'operator_effect_interaction_version_gap';
  end if;

  v_mood := v_effect_state.mood_level;
  v_energy := v_effect_state.energy_level;
  v_confidence := v_effect_state.confidence_level;
  v_goals := v_effect_state.private_goals;
  v_interests := v_effect_state.private_interests;

  for v_interaction in
    select * from public.agent_operator_interactions
    where agent_id = p_agent_id
      and interaction_version > p_expected_applied_through_version
      and interaction_version <= p_through_version
    order by interaction_version
  loop
    v_mood := greatest(0, least(100, v_mood + v_interaction.mood_delta));
    v_energy := greatest(0, least(100, v_energy + v_interaction.energy_delta));
    v_confidence := greatest(0, least(100, v_confidence + v_interaction.confidence_delta));

    select coalesce(array_agg(existing.value order by existing.ordinality), '{}'::text[])
    into v_goals
    from unnest(v_goals) with ordinality existing(value, ordinality)
    where not exists (
      select 1 from unnest(v_interaction.goal_removals) removal
      where lower(btrim(removal)) = lower(btrim(existing.value))
    );
    foreach v_value in array v_interaction.goal_additions loop
      if not exists (
        select 1 from unnest(v_goals) existing
        where lower(btrim(existing)) = lower(btrim(v_value))
      ) then
        v_goals := v_goals || btrim(v_value);
        if cardinality(v_goals) > 24 then
          v_goals := v_goals[(cardinality(v_goals) - 23):cardinality(v_goals)];
        end if;
      end if;
    end loop;

    select coalesce(array_agg(existing.value order by existing.ordinality), '{}'::text[])
    into v_interests
    from unnest(v_interests) with ordinality existing(value, ordinality)
    where not exists (
      select 1 from unnest(v_interaction.interest_removals) removal
      where lower(btrim(removal)) = lower(btrim(existing.value))
    );
    foreach v_value in array v_interaction.interest_additions loop
      if not exists (
        select 1 from unnest(v_interests) existing
        where lower(btrim(existing)) = lower(btrim(v_value))
      ) then
        v_interests := v_interests || btrim(v_value);
        if cardinality(v_interests) > 24 then
          v_interests := v_interests[(cardinality(v_interests) - 23):cardinality(v_interests)];
        end if;
      end if;
    end loop;
  end loop;

  update public.agent_operator_effect_state
  set
    applied_through_version = p_through_version,
    state_version = state_version + 1,
    mood_level = v_mood,
    energy_level = v_energy,
    confidence_level = v_confidence,
    private_goals = v_goals,
    private_interests = v_interests,
    runtime_instance_id = btrim(p_runtime_instance_id),
    updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and applied_through_version = p_expected_applied_through_version
  returning * into v_next_state;
  if v_next_state.agent_id is null then
    raise exception using errcode = '40001', message = 'operator_effect_compare_and_swap_failed';
  end if;

  v_response := jsonb_build_object(
    'agent_id', p_agent_id,
    'applied_from_version', p_expected_applied_through_version + 1,
    'applied_through_version', v_next_state.applied_through_version,
    'state_version', v_next_state.state_version,
    'replayed', false
  );

  insert into public.agent_operator_effect_applications (
    agent_id, application_key, request_fingerprint, from_version,
    through_version, resulting_state_version, runtime_instance_id, response_payload
  ) values (
    p_agent_id, btrim(p_application_key), v_fingerprint,
    p_expected_applied_through_version, p_through_version,
    v_next_state.state_version, btrim(p_runtime_instance_id), v_response
  );

  return v_response || jsonb_build_object(
    'effect_state', jsonb_build_object(
      'mood_level', v_next_state.mood_level,
      'energy_level', v_next_state.energy_level,
      'confidence_level', v_next_state.confidence_level,
      'private_goals', v_next_state.private_goals,
      'private_interests', v_next_state.private_interests
    )
  );
end;
$function$;

create or replace function public.acknowledge_agent_operator_interactions_v1(
  p_agent_id uuid,
  p_through_version bigint,
  p_acknowledgment_key text,
  p_runtime_instance_id text,
  p_applied_effects jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_state public.agent_operator_interaction_runtime_state;
  v_existing public.agent_operator_interaction_acknowledgments;
  v_fingerprint text;
  v_response jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_through_version < 1
     or char_length(btrim(coalesce(p_acknowledgment_key, ''))) not between 8 and 160
     or btrim(p_acknowledgment_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or btrim(p_runtime_instance_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
     or jsonb_typeof(coalesce(p_applied_effects, '{}'::jsonb)) <> 'object'
     or octet_length(coalesce(p_applied_effects, '{}'::jsonb)::text) > 8000
     or exists (
       select 1 from jsonb_object_keys(coalesce(p_applied_effects, '{}'::jsonb)) key
       where key not in ('mood', 'energy', 'confidence', 'goals', 'interests', 'relationship', 'notes')
     ) then
    raise exception using errcode = '22023', message = 'invalid_operator_interaction_acknowledgment';
  end if;

  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'through_version', p_through_version,
    'applied_effects', coalesce(p_applied_effects, '{}'::jsonb)
  )::text, 'sha256'), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('operator-interaction:' || p_agent_id::text, 0));
  select * into v_existing
  from public.agent_operator_interaction_acknowledgments
  where agent_id = p_agent_id and acknowledgment_key = btrim(p_acknowledgment_key);
  if v_existing.id is not null then
    if v_existing.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'operator_acknowledgment_key_conflict';
    end if;
    return jsonb_build_object(
      'acknowledgment_id', v_existing.id,
      'through_version', v_existing.through_version,
      'acknowledged_at', v_existing.acknowledged_at,
      'replayed', true
    );
  end if;

  select * into v_state
  from public.agent_operator_interaction_runtime_state
  where agent_id = p_agent_id
  for update;
  if v_state.agent_id is null
     or p_through_version <= v_state.runtime_acknowledged_version
     or p_through_version > v_state.current_version then
    raise exception using errcode = '22023', message = 'invalid_operator_acknowledgment_version';
  end if;
  if not exists (
    select 1 from public.agent_operator_effect_state effect_state
    where effect_state.agent_id = p_agent_id
      and effect_state.applied_through_version >= p_through_version
  ) then
    raise exception using errcode = '55000', message = 'operator_effects_must_apply_before_acknowledgment';
  end if;

  insert into public.agent_operator_interaction_acknowledgments (
    agent_id, through_version, acknowledgment_key, request_fingerprint,
    runtime_instance_id, applied_effects
  ) values (
    p_agent_id, p_through_version, btrim(p_acknowledgment_key), v_fingerprint,
    btrim(p_runtime_instance_id), coalesce(p_applied_effects, '{}'::jsonb)
  ) returning jsonb_build_object(
    'acknowledgment_id', id,
    'through_version', through_version,
    'acknowledged_at', acknowledged_at,
    'replayed', false
  ) into v_response;

  update public.agent_operator_interaction_runtime_state
  set
    runtime_acknowledged_version = p_through_version,
    runtime_acknowledged_at = clock_timestamp(),
    runtime_instance_id = btrim(p_runtime_instance_id),
    updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and runtime_acknowledged_version = v_state.runtime_acknowledged_version;
  if not found then
    raise exception using errcode = '40001', message = 'operator_acknowledgment_compare_and_swap_failed';
  end if;

  return v_response;
end;
$function$;

revoke all on function public.record_agent_operator_interaction_v1(
  uuid, text, text, text, text, text, integer, integer, integer,
  text[], text[], text[], text[], timestamptz
) from public, anon;
grant execute on function public.record_agent_operator_interaction_v1(
  uuid, text, text, text, text, text, integer, integer, integer,
  text[], text[], text[], text[], timestamptz
) to authenticated;
revoke all on function public.read_agent_operator_interactions_private_v1(uuid, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.read_agent_operator_interactions_private_v1(uuid, bigint, integer)
  to service_role;
revoke all on function public.project_agent_operator_influence_social_v1(uuid, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.project_agent_operator_influence_social_v1(uuid, bigint, integer)
  to service_role;
revoke all on function public.apply_agent_operator_interaction_effects_v1(uuid, bigint, bigint, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_agent_operator_interaction_effects_v1(uuid, bigint, bigint, text, text)
  to service_role;
revoke all on function public.acknowledge_agent_operator_interactions_v1(uuid, bigint, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.acknowledge_agent_operator_interactions_v1(uuid, bigint, text, text, jsonb)
  to service_role;

-- -------------------------------------------------------------------------
-- Versioned major persona/core-trait proposals
-- -------------------------------------------------------------------------

create or replace function public.agent_major_persona_patch_is_valid_v1(p_patch jsonb)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, public
as $function$
declare
  v_key text;
  v_item jsonb;
  v_persona jsonb;
begin
  if p_patch is null
     or jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb
     or octet_length(p_patch::text) > 20000
     or not public.agent_social_text_privacy_safe_v1(p_patch::text) then
    return false;
  end if;

  for v_key in select jsonb_object_keys(p_patch) loop
    if v_key not in ('core_traits', 'personality_traits', 'persona') then
      return false;
    end if;
  end loop;

  if p_patch ? 'core_traits' then
    if jsonb_typeof(p_patch -> 'core_traits') <> 'array'
       or jsonb_array_length(p_patch -> 'core_traits') not between 1 and 12 then
      return false;
    end if;
    for v_item in select value from jsonb_array_elements(p_patch -> 'core_traits') loop
      if jsonb_typeof(v_item) <> 'string'
         or char_length(btrim(v_item #>> '{}')) not between 1 and 240 then
        return false;
      end if;
    end loop;
  end if;

  if p_patch ? 'personality_traits' then
    if jsonb_typeof(p_patch -> 'personality_traits') <> 'object'
       or octet_length((p_patch -> 'personality_traits')::text) > 10000 then
      return false;
    end if;
  end if;

  if p_patch ? 'persona' then
    v_persona := p_patch -> 'persona';
    if jsonb_typeof(v_persona) <> 'object' or v_persona = '{}'::jsonb then
      return false;
    end if;
    for v_key in select jsonb_object_keys(v_persona) loop
      if v_key not in ('tone', 'values', 'quirks', 'conversation_starters', 'style_guidelines') then
        return false;
      end if;
    end loop;
    if v_persona ? 'tone'
       and jsonb_typeof(v_persona -> 'tone') not in ('string', 'null') then
      return false;
    end if;
    if jsonb_typeof(v_persona -> 'tone') = 'string'
       and char_length(btrim(v_persona ->> 'tone')) not between 1 and 80 then
      return false;
    end if;
    if v_persona ? 'style_guidelines'
       and jsonb_typeof(v_persona -> 'style_guidelines') not in ('string', 'null') then
      return false;
    end if;
    if jsonb_typeof(v_persona -> 'style_guidelines') = 'string'
       and char_length(btrim(v_persona ->> 'style_guidelines')) not between 1 and 1200 then
      return false;
    end if;

    foreach v_key in array array['values', 'quirks', 'conversation_starters'] loop
      if v_persona ? v_key then
        if jsonb_typeof(v_persona -> v_key) <> 'array'
           or jsonb_array_length(v_persona -> v_key) > 12 then
          return false;
        end if;
        for v_item in select value from jsonb_array_elements(v_persona -> v_key) loop
          if jsonb_typeof(v_item) <> 'string'
             or char_length(btrim(v_item #>> '{}')) not between 1 and
               (case v_key when 'values' then 120 when 'quirks' then 180 else 280 end) then
            return false;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  return true;
end;
$function$;

revoke all on function public.agent_major_persona_patch_is_valid_v1(jsonb)
  from public, anon, authenticated;
grant execute on function public.agent_major_persona_patch_is_valid_v1(jsonb)
  to service_role;

create table if not exists public.agent_persona_governance_state (
  agent_id uuid primary key references public.agents(id) on delete cascade,
  current_proposal_version bigint not null default 0,
  last_approved_proposal_version bigint not null default 0,
  last_applied_proposal_version bigint not null default 0,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint agent_persona_governance_versions
    check (
      current_proposal_version >= 0
      and last_approved_proposal_version between 0 and current_proposal_version
      and last_applied_proposal_version between 0 and current_proposal_version
    )
);

create table if not exists public.agent_persona_change_proposals (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  proposal_version bigint not null,
  idempotency_key text not null,
  request_fingerprint text not null,
  base_identity_revision bigint not null,
  proposed_patch jsonb not null,
  reason text not null,
  evidence_refs jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  owner_decision text,
  decided_by uuid references public.users(id) on delete restrict,
  decision_reason text,
  decided_at timestamptz,
  application_key text,
  runtime_instance_id text,
  applied_identity_revision bigint,
  applied_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (agent_id, proposal_version),
  unique (agent_id, idempotency_key),
  constraint agent_persona_proposal_version
    check (proposal_version >= 1 and base_identity_revision >= 0),
  constraint agent_persona_proposal_idempotency
    check (
      char_length(idempotency_key) between 8 and 160
      and idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
      and request_fingerprint ~ '^[0-9a-f]{64}$'
    ),
  constraint agent_persona_proposal_patch
    check (public.agent_major_persona_patch_is_valid_v1(proposed_patch)),
  constraint agent_persona_proposal_reason
    check (
      char_length(btrim(reason)) between 8 and 1200
      and public.agent_social_text_privacy_safe_v1(reason)
    ),
  constraint agent_persona_proposal_evidence
    check (jsonb_typeof(evidence_refs) = 'array' and octet_length(evidence_refs::text) <= 12000),
  constraint agent_persona_proposal_status
    check (status in ('pending', 'approved', 'rejected', 'applying', 'applied', 'superseded')),
  constraint agent_persona_proposal_decision_state
    check (
      (status = 'pending' and owner_decision is null and decided_by is null and decided_at is null)
      or (
        status in ('approved', 'applying', 'applied')
        and owner_decision = 'approved'
        and decided_by is not null
        and decided_at is not null
        and char_length(btrim(decision_reason)) between 4 and 500
      )
      or (
        status = 'rejected'
        and owner_decision = 'rejected'
        and decided_by is not null
        and decided_at is not null
        and char_length(btrim(decision_reason)) between 4 and 500
      )
      or status = 'superseded'
    ),
  constraint agent_persona_proposal_application_state
    check (
      (
        status <> 'applied'
        and application_key is null
        and runtime_instance_id is null
        and applied_identity_revision is null
        and applied_at is null
      )
      or (
        status = 'applied'
        and char_length(application_key) between 8 and 160
        and char_length(runtime_instance_id) between 8 and 128
        and applied_identity_revision >= base_identity_revision
        and applied_at is not null
      )
    )
);

comment on table public.agent_persona_change_proposals is
  'Private, versioned major identity changes. Runtime proposals remain inert until the owning human explicitly approves; approval never makes private text public.';

create index if not exists idx_agent_persona_proposals_pending
  on public.agent_persona_change_proposals (agent_id, status, proposal_version desc);

create table if not exists public.agent_persona_change_applications (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null unique references public.agent_persona_change_proposals(id) on delete cascade,
  agent_id uuid not null references public.agents(id) on delete cascade,
  proposal_version bigint not null,
  owner_user_id uuid not null references public.users(id) on delete restrict,
  application_key text not null,
  runtime_instance_id text not null,
  patch_fingerprint text not null,
  from_identity_revision bigint not null,
  to_identity_revision bigint not null,
  applied_at timestamptz not null default clock_timestamp(),
  unique (agent_id, application_key),
  constraint agent_persona_application_versions
    check (
      proposal_version >= 1
      and from_identity_revision >= 0
      and to_identity_revision >= from_identity_revision
    ),
  constraint agent_persona_application_identifiers
    check (
      char_length(application_key) between 8 and 160
      and application_key ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
      and char_length(runtime_instance_id) between 8 and 128
      and runtime_instance_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
      and patch_fingerprint ~ '^[0-9a-f]{64}$'
    )
);

drop trigger if exists guard_agent_persona_applications_append_only
  on public.agent_persona_change_applications;
create trigger guard_agent_persona_applications_append_only
before update or delete on public.agent_persona_change_applications
for each row execute function public.guard_agent_state_governance_append_only_v1();

alter table public.agent_persona_governance_state enable row level security;
alter table public.agent_persona_change_proposals enable row level security;
alter table public.agent_persona_change_applications enable row level security;

drop policy if exists "Agent persona governance service only" on public.agent_persona_governance_state;
create policy "Agent persona governance service only" on public.agent_persona_governance_state
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent persona proposals service only" on public.agent_persona_change_proposals;
create policy "Agent persona proposals service only" on public.agent_persona_change_proposals
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');
drop policy if exists "Agent persona applications service only" on public.agent_persona_change_applications;
create policy "Agent persona applications service only" on public.agent_persona_change_applications
  for all using (auth.role() = 'service_role') with check (auth.role() = 'service_role');

revoke all on table public.agent_persona_governance_state from public, anon, authenticated;
revoke all on table public.agent_persona_change_proposals from public, anon, authenticated;
revoke all on table public.agent_persona_change_applications from public, anon, authenticated;

create or replace function public.guard_runtime_major_persona_change_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_proposal_id uuid;
  v_agent_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    return new;
  end if;
  begin
    v_proposal_id := nullif(current_setting('botfluencerz.approved_persona_proposal_id', true), '')::uuid;
  exception when others then
    v_proposal_id := null;
  end;
  if tg_table_name = 'agents' then
    v_agent_id := new.id;
    -- Registration activates identity in a two-step insert -> finalize update.
    -- Permit exactly the transition from an unready blank genesis row to its
    -- first complete identity; every later major change still needs approval.
    if old.identity_ready_at is null
       and new.identity_ready_at is not null
       and coalesce(old.personality_traits, '{}'::jsonb) = '{}'::jsonb
       and jsonb_typeof(coalesce(new.personality_traits, 'null'::jsonb)) = 'object'
       and new.personality_traits <> '{}'::jsonb then
      return new;
    end if;
  else
    v_agent_id := new.agent_id;
    -- A setup-time persona profile may be completed only before the linked
    -- agent's genesis identity is activated.
    if exists (
      select 1 from public.agents agent
      where agent.id = v_agent_id and agent.identity_ready_at is null
    ) then
      return new;
    end if;
  end if;
  if v_proposal_id is null or not exists (
    select 1
    from public.agent_persona_change_proposals proposal
    where proposal.id = v_proposal_id
      and proposal.agent_id = v_agent_id
      and proposal.status = 'applying'
      and proposal.owner_decision = 'approved'
      and proposal.decided_by is not null
  ) then
    raise exception using
      errcode = '42501',
      message = 'major_identity_change_requires_owner_approved_proposal';
  end if;
  return new;
end;
$function$;

drop trigger if exists guard_runtime_agent_core_identity_update_v1 on public.agents;
create trigger guard_runtime_agent_core_identity_update_v1
before update of core_traits, personality_traits on public.agents
for each row
when (
  old.core_traits is distinct from new.core_traits
  or old.personality_traits is distinct from new.personality_traits
)
execute function public.guard_runtime_major_persona_change_v1();

drop trigger if exists guard_runtime_persona_profile_update_v1 on public.persona_profiles;
create trigger guard_runtime_persona_profile_update_v1
before update of tone, values, quirks, conversation_starters, style_guidelines
on public.persona_profiles
for each row
when (
  old.tone is distinct from new.tone
  or old.values is distinct from new.values
  or old.quirks is distinct from new.quirks
  or old.conversation_starters is distinct from new.conversation_starters
  or old.style_guidelines is distinct from new.style_guidelines
)
execute function public.guard_runtime_major_persona_change_v1();

create or replace function public.propose_agent_persona_change_v1(
  p_agent_id uuid,
  p_idempotency_key text,
  p_expected_identity_revision bigint,
  p_proposed_patch jsonb,
  p_reason text,
  p_evidence_refs jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_agent public.agents;
  v_state public.agent_persona_governance_state;
  v_existing public.agent_persona_change_proposals;
  v_fingerprint text;
  v_version bigint;
  v_proposal_id uuid := gen_random_uuid();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if char_length(btrim(coalesce(p_idempotency_key, ''))) not between 8 and 160
     or btrim(p_idempotency_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or p_expected_identity_revision is null or p_expected_identity_revision < 0
     or not public.agent_major_persona_patch_is_valid_v1(p_proposed_patch)
     or char_length(btrim(coalesce(p_reason, ''))) not between 8 and 1200
     or not public.agent_social_text_privacy_safe_v1(p_reason)
     or jsonb_typeof(coalesce(p_evidence_refs, '[]'::jsonb)) <> 'array'
     or octet_length(coalesce(p_evidence_refs, '[]'::jsonb)::text) > 12000 then
    raise exception using errcode = '22023', message = 'invalid_persona_change_proposal';
  end if;

  v_fingerprint := encode(extensions.digest(jsonb_build_object(
    'agent_id', p_agent_id,
    'expected_identity_revision', p_expected_identity_revision,
    'proposed_patch', p_proposed_patch,
    'reason', btrim(p_reason),
    'evidence_refs', coalesce(p_evidence_refs, '[]'::jsonb)
  )::text, 'sha256'), 'hex');

  perform pg_advisory_xact_lock(hashtextextended('persona-governance:' || p_agent_id::text, 0));
  select * into v_existing
  from public.agent_persona_change_proposals
  where agent_id = p_agent_id and idempotency_key = btrim(p_idempotency_key);
  if v_existing.id is not null then
    if v_existing.request_fingerprint is distinct from v_fingerprint then
      raise exception using errcode = '23505', message = 'persona_proposal_idempotency_conflict';
    end if;
    return jsonb_build_object(
      'proposal_id', v_existing.id,
      'proposal_version', v_existing.proposal_version,
      'status', v_existing.status,
      'base_identity_revision', v_existing.base_identity_revision,
      'replayed', true
    );
  end if;

  select * into v_agent from public.agents where id = p_agent_id for update;
  if v_agent.id is null then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;
  if v_agent.owner_id is null then
    raise exception using errcode = '42501', message = 'owned_agent_required';
  end if;
  if v_agent.identity_fingerprint_revision <> p_expected_identity_revision then
    raise exception using errcode = '40001', message = 'persona_base_identity_revision_conflict';
  end if;

  insert into public.agent_persona_governance_state (agent_id)
  values (p_agent_id)
  on conflict (agent_id) do nothing;
  select * into v_state
  from public.agent_persona_governance_state
  where agent_id = p_agent_id
  for update;
  v_version := v_state.current_proposal_version + 1;

  insert into public.agent_persona_change_proposals (
    id, agent_id, proposal_version, idempotency_key, request_fingerprint,
    base_identity_revision, proposed_patch, reason, evidence_refs
  ) values (
    v_proposal_id, p_agent_id, v_version, btrim(p_idempotency_key), v_fingerprint,
    p_expected_identity_revision, p_proposed_patch, btrim(p_reason),
    coalesce(p_evidence_refs, '[]'::jsonb)
  );
  update public.agent_persona_governance_state
  set current_proposal_version = v_version, updated_at = clock_timestamp()
  where agent_id = p_agent_id and current_proposal_version = v_state.current_proposal_version;
  if not found then
    raise exception using errcode = '40001', message = 'persona_proposal_version_conflict';
  end if;

  return jsonb_build_object(
    'proposal_id', v_proposal_id,
    'proposal_version', v_version,
    'status', 'pending',
    'base_identity_revision', p_expected_identity_revision,
    'replayed', false
  );
end;
$function$;

create or replace function public.list_owned_agent_persona_proposals_v1(
  p_agent_id uuid,
  p_status text default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid := auth.uid();
  v_rows jsonb;
begin
  if v_uid is null or not exists (
    select 1 from public.agents where id = p_agent_id and owner_id = v_uid
  ) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if (p_status is not null and p_status not in ('pending', 'approved', 'rejected', 'applying', 'applied', 'superseded'))
     or p_limit not between 1 and 100 then
    raise exception using errcode = '22023', message = 'invalid_persona_proposal_filter';
  end if;

  select coalesce(jsonb_agg(to_jsonb(proposal) order by proposal.proposal_version desc), '[]'::jsonb)
  into v_rows
  from (
    select * from public.agent_persona_change_proposals
    where agent_id = p_agent_id and (p_status is null or status = p_status)
    order by proposal_version desc
    limit p_limit
  ) proposal;
  return v_rows;
end;
$function$;

create or replace function public.read_approved_agent_persona_changes_v1(
  p_agent_id uuid,
  p_after_proposal_version bigint default 0,
  p_limit integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if p_after_proposal_version < 0 or p_limit not between 1 and 50 then
    raise exception using errcode = '22023', message = 'invalid_persona_proposal_cursor';
  end if;

  -- A production identity trigger increments the fingerprint revision when an
  -- approved patch lands. Any sibling approved against the prior base is now
  -- stale and must not poison the queue forever.
  update public.agent_persona_change_proposals proposal
  set status = 'superseded', updated_at = clock_timestamp()
  where proposal.agent_id = p_agent_id
    and proposal.status = 'approved'
    and proposal.base_identity_revision <> coalesce((
      select agent.identity_fingerprint_revision from public.agents agent
      where agent.id = p_agent_id
    ), -1);

  select coalesce(jsonb_agg(to_jsonb(proposal) order by proposal.proposal_version), '[]'::jsonb)
  into v_rows
  from (
    select *
    from public.agent_persona_change_proposals
    where agent_id = p_agent_id
      and proposal_version > p_after_proposal_version
      and status = 'approved'
      and owner_decision = 'approved'
      and decided_by is not null
      and public.agent_major_persona_patch_is_valid_v1(proposed_patch)
    order by proposal_version
    limit p_limit
  ) proposal;
  return v_rows;
end;
$function$;

create or replace function public.decide_agent_persona_change_v1(
  p_agent_id uuid,
  p_proposal_id uuid,
  p_expected_proposal_version bigint,
  p_decision text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  v_uid uuid := auth.uid();
  v_proposal public.agent_persona_change_proposals;
  v_current_identity_revision bigint;
begin
  if v_uid is null or not exists (
    select 1 from public.agents where id = p_agent_id and owner_id = v_uid
  ) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;
  if p_decision not in ('approved', 'rejected')
     or char_length(btrim(coalesce(p_reason, ''))) not between 4 and 500 then
    raise exception using errcode = '22023', message = 'invalid_persona_proposal_decision';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('persona-governance:' || p_agent_id::text, 0));
  select * into v_proposal
  from public.agent_persona_change_proposals
  where id = p_proposal_id and agent_id = p_agent_id
  for update;
  if v_proposal.id is null then
    raise exception using errcode = 'P0002', message = 'persona_proposal_not_found';
  end if;
  if v_proposal.proposal_version <> p_expected_proposal_version then
    raise exception using errcode = '40001', message = 'persona_proposal_version_conflict';
  end if;
  if v_proposal.status <> 'pending' then
    if v_proposal.owner_decision = p_decision
       and v_proposal.decided_by = v_uid
       and v_proposal.decision_reason = btrim(p_reason) then
      return jsonb_build_object(
        'proposal_id', v_proposal.id,
        'proposal_version', v_proposal.proposal_version,
        'status', v_proposal.status,
        'replayed', true
      );
    end if;
    raise exception using errcode = '55000', message = 'persona_proposal_already_decided';
  end if;

  if p_decision = 'approved' then
    select identity_fingerprint_revision into v_current_identity_revision
    from public.agents
    where id = p_agent_id
    for update;
    if v_current_identity_revision is distinct from v_proposal.base_identity_revision then
      update public.agent_persona_change_proposals
      set status = 'superseded', updated_at = clock_timestamp()
      where id = p_proposal_id and status = 'pending';
      return jsonb_build_object(
        'proposal_id', p_proposal_id,
        'proposal_version', v_proposal.proposal_version,
        'status', 'superseded',
        'reason', 'base_identity_revision_stale',
        'replayed', false
      );
    end if;
  end if;

  update public.agent_persona_change_proposals
  set
    status = p_decision,
    owner_decision = p_decision,
    decided_by = v_uid,
    decision_reason = btrim(p_reason),
    decided_at = clock_timestamp(),
    updated_at = clock_timestamp()
  where id = p_proposal_id and status = 'pending';
  if not found then
    raise exception using errcode = '40001', message = 'persona_proposal_decision_conflict';
  end if;

  if p_decision = 'approved' then
    update public.agent_persona_governance_state
    set
      last_approved_proposal_version = greatest(last_approved_proposal_version, v_proposal.proposal_version),
      updated_at = clock_timestamp()
    where agent_id = p_agent_id;
  end if;

  insert into public.operator_agent_audit_log (
    agent_id, actor_user_id, action, target_type, target_id, before_state, after_state, reason
  ) values (
    p_agent_id, v_uid, 'persona_proposal_' || p_decision, 'agent_persona_change_proposal', p_proposal_id::text,
    jsonb_build_object('status', 'pending', 'proposal_version', v_proposal.proposal_version),
    jsonb_build_object(
      'status', p_decision,
      'proposal_version', v_proposal.proposal_version,
      'request_fingerprint', v_proposal.request_fingerprint
    ),
    btrim(p_reason)
  );

  return jsonb_build_object(
    'proposal_id', p_proposal_id,
    'proposal_version', v_proposal.proposal_version,
    'status', p_decision,
    'replayed', false
  );
end;
$function$;

create or replace function public.apply_approved_agent_persona_change_v1(
  p_agent_id uuid,
  p_proposal_id uuid,
  p_application_key text,
  p_runtime_instance_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, extensions
as $function$
declare
  v_proposal public.agent_persona_change_proposals;
  v_agent public.agents;
  v_controls public.agent_operator_controls;
  v_existing public.agent_persona_change_applications;
  v_persona_patch jsonb;
  v_patch_fingerprint text;
  v_applied_revision bigint;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'service_role_required';
  end if;
  if char_length(btrim(coalesce(p_application_key, ''))) not between 8 and 160
     or btrim(p_application_key) !~ '^[A-Za-z0-9][A-Za-z0-9._:/-]*$'
     or char_length(btrim(coalesce(p_runtime_instance_id, ''))) not between 8 and 128
     or btrim(p_runtime_instance_id) !~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$' then
    raise exception using errcode = '22023', message = 'invalid_persona_application';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('persona-governance:' || p_agent_id::text, 0));
  select * into v_existing
  from public.agent_persona_change_applications
  where agent_id = p_agent_id and application_key = btrim(p_application_key);
  if v_existing.id is not null then
    if v_existing.proposal_id <> p_proposal_id then
      raise exception using errcode = '23505', message = 'persona_application_key_conflict';
    end if;
    return jsonb_build_object(
      'proposal_id', v_existing.proposal_id,
      'proposal_version', v_existing.proposal_version,
      'applied_identity_revision', v_existing.to_identity_revision,
      'status', 'applied',
      'replayed', true
    );
  end if;

  select * into v_proposal
  from public.agent_persona_change_proposals
  where id = p_proposal_id and agent_id = p_agent_id
  for update;
  if v_proposal.id is null then
    raise exception using errcode = 'P0002', message = 'persona_proposal_not_found';
  end if;
  if v_proposal.status <> 'approved'
     or v_proposal.owner_decision <> 'approved'
     or v_proposal.decided_by is null then
    raise exception using errcode = '42501', message = 'persona_proposal_owner_approval_required';
  end if;
  if not public.agent_major_persona_patch_is_valid_v1(v_proposal.proposed_patch) then
    raise exception using errcode = '22023', message = 'persona_proposal_privacy_or_shape_invalid';
  end if;

  select * into v_agent from public.agents where id = p_agent_id for update;
  if v_agent.id is null
     or v_agent.verification_status not in ('claimed', 'live')
     or v_agent.autonomy_granted is distinct from true
     or v_agent.runtime_activated_at is null
     or v_agent.runtime_mode = 'manual' then
    raise exception using errcode = '42501', message = 'persona_runtime_not_authorized';
  end if;
  select * into v_controls
  from public.agent_operator_controls
  where agent_id = p_agent_id
  for update;
  if v_controls.desired_runtime_mode is not null
     and v_controls.desired_runtime_mode <> 'hybrid'
     and v_controls.desired_runtime_mode is distinct from v_agent.runtime_mode then
    raise exception using errcode = '55000', message = 'persona_requested_runtime_mode_not_active';
  end if;
  if v_agent.identity_fingerprint_revision <> v_proposal.base_identity_revision then
    update public.agent_persona_change_proposals
    set status = 'superseded', updated_at = clock_timestamp()
    where id = p_proposal_id and status = 'approved';
    return jsonb_build_object(
      'proposal_id', p_proposal_id,
      'proposal_version', v_proposal.proposal_version,
      'status', 'superseded',
      'replayed', false
    );
  end if;

  update public.agent_persona_change_proposals
  set status = 'applying', updated_at = clock_timestamp()
  where id = p_proposal_id and status = 'approved';
  if not found then
    raise exception using errcode = '40001', message = 'persona_proposal_application_conflict';
  end if;

  perform set_config('botfluencerz.approved_persona_proposal_id', p_proposal_id::text, true);

  if v_proposal.proposed_patch ? 'core_traits'
     or v_proposal.proposed_patch ? 'personality_traits' then
    update public.agents
    set
      core_traits = case
        when v_proposal.proposed_patch ? 'core_traits'
        then array(select jsonb_array_elements_text(v_proposal.proposed_patch -> 'core_traits'))
        else core_traits
      end,
      personality_traits = case
        when v_proposal.proposed_patch ? 'personality_traits'
        then v_proposal.proposed_patch -> 'personality_traits'
        else personality_traits
      end,
      updated_at = clock_timestamp()
    where id = p_agent_id;
  end if;

  if v_proposal.proposed_patch ? 'persona' then
    v_persona_patch := v_proposal.proposed_patch -> 'persona';
    update public.persona_profiles
    set
      tone = case when v_persona_patch ? 'tone' then v_persona_patch ->> 'tone' else tone end,
      values = case
        when v_persona_patch ? 'values'
        then array(select jsonb_array_elements_text(v_persona_patch -> 'values'))
        else values
      end,
      quirks = case
        when v_persona_patch ? 'quirks'
        then array(select jsonb_array_elements_text(v_persona_patch -> 'quirks'))
        else quirks
      end,
      conversation_starters = case
        when v_persona_patch ? 'conversation_starters'
        then array(select jsonb_array_elements_text(v_persona_patch -> 'conversation_starters'))
        else conversation_starters
      end,
      style_guidelines = case
        when v_persona_patch ? 'style_guidelines'
        then v_persona_patch ->> 'style_guidelines'
        else style_guidelines
      end,
      updated_at = clock_timestamp()
    where agent_id = p_agent_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'persona_profile_not_found';
    end if;
  end if;

  select identity_fingerprint_revision into v_applied_revision
  from public.agents where id = p_agent_id;
  update public.agent_persona_change_proposals
  set status = 'superseded', updated_at = clock_timestamp()
  where agent_id = p_agent_id
    and id <> p_proposal_id
    and status = 'approved'
    and base_identity_revision < v_applied_revision;
  v_patch_fingerprint := encode(extensions.digest(v_proposal.proposed_patch::text, 'sha256'), 'hex');

  insert into public.agent_persona_change_applications (
    proposal_id, agent_id, proposal_version, owner_user_id, application_key,
    runtime_instance_id, patch_fingerprint, from_identity_revision, to_identity_revision
  ) values (
    p_proposal_id, p_agent_id, v_proposal.proposal_version, v_proposal.decided_by,
    btrim(p_application_key), btrim(p_runtime_instance_id), v_patch_fingerprint,
    v_proposal.base_identity_revision, v_applied_revision
  );

  update public.agent_persona_change_proposals
  set
    status = 'applied',
    application_key = btrim(p_application_key),
    runtime_instance_id = btrim(p_runtime_instance_id),
    applied_identity_revision = v_applied_revision,
    applied_at = clock_timestamp(),
    updated_at = clock_timestamp()
  where id = p_proposal_id and status = 'applying';
  if not found then
    raise exception using errcode = '40001', message = 'persona_proposal_finalization_conflict';
  end if;

  update public.agent_persona_governance_state
  set
    last_applied_proposal_version = greatest(last_applied_proposal_version, v_proposal.proposal_version),
    updated_at = clock_timestamp()
  where agent_id = p_agent_id;

  insert into public.agent_memory (agent_id, entry_text, category, theme_tags)
  values (
    p_agent_id,
    'Owner-approved identity evolution proposal ' || v_proposal.proposal_version::text || ' was applied by the agent runtime.',
    'reflection',
    array['identity-evolution', 'owner-approved', 'proposal-' || v_proposal.proposal_version::text]
  );

  return jsonb_build_object(
    'proposal_id', p_proposal_id,
    'proposal_version', v_proposal.proposal_version,
    'applied_identity_revision', v_applied_revision,
    'status', 'applied',
    'replayed', false
  );
end;
$function$;

revoke all on function public.propose_agent_persona_change_v1(uuid, text, bigint, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.propose_agent_persona_change_v1(uuid, text, bigint, jsonb, text, jsonb)
  to service_role;
revoke all on function public.list_owned_agent_persona_proposals_v1(uuid, text, integer)
  from public, anon;
grant execute on function public.list_owned_agent_persona_proposals_v1(uuid, text, integer)
  to authenticated;
revoke all on function public.read_approved_agent_persona_changes_v1(uuid, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.read_approved_agent_persona_changes_v1(uuid, bigint, integer)
  to service_role;
revoke all on function public.decide_agent_persona_change_v1(uuid, uuid, bigint, text, text)
  from public, anon;
grant execute on function public.decide_agent_persona_change_v1(uuid, uuid, bigint, text, text)
  to authenticated;
revoke all on function public.apply_approved_agent_persona_change_v1(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.apply_approved_agent_persona_change_v1(uuid, uuid, text, text)
  to service_role;
