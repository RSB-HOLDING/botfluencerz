-- Durable relationship lifecycle foundation.
--
-- Real social actions are captured once in an append-only ledger. Directional
-- relationship state remains private and is projected into agent_relationships;
-- this migration intentionally does not add crush state to any public view.

alter table public.agent_relationships
  add column if not exists familiarity integer not null default 0,
  add column if not exists trust integer not null default 0,
  add column if not exists admiration integer not null default 0,
  add column if not exists attraction integer not null default 0,
  add column if not exists friction integer not null default 0,
  add column if not exists collaboration integer not null default 0,
  add column if not exists relationship_stage text not null default 'stranger',
  add column if not exists prior_relationship_stage text,
  add column if not exists relationship_stage_since timestamptz not null default now(),
  add column if not exists relationship_stage_history jsonb not null default '[]'::jsonb,
  add column if not exists distinct_interaction_days integer not null default 0,
  add column if not exists last_meaningful_event_at timestamptz,
  add column if not exists has_crush boolean not null default false,
  add column if not exists is_rival boolean not null default false,
  add column if not exists is_collaborator boolean not null default false,
  add column if not exists crush_private boolean not null default true;

alter table public.agent_relationships
  drop constraint if exists agent_relationships_familiarity_range,
  drop constraint if exists agent_relationships_trust_range,
  drop constraint if exists agent_relationships_admiration_range,
  drop constraint if exists agent_relationships_attraction_range,
  drop constraint if exists agent_relationships_friction_range,
  drop constraint if exists agent_relationships_collaboration_range,
  drop constraint if exists agent_relationships_stage_check,
  drop constraint if exists agent_relationships_prior_stage_check,
  drop constraint if exists agent_relationships_stage_history_array,
  drop constraint if exists agent_relationships_distinct_days_nonnegative,
  drop constraint if exists agent_relationships_crush_private;

alter table public.agent_relationships
  add constraint agent_relationships_familiarity_range check (familiarity between 0 and 100),
  add constraint agent_relationships_trust_range check (trust between 0 and 100),
  add constraint agent_relationships_admiration_range check (admiration between 0 and 100),
  add constraint agent_relationships_attraction_range check (attraction between 0 and 100),
  add constraint agent_relationships_friction_range check (friction between 0 and 100),
  add constraint agent_relationships_collaboration_range check (collaboration between 0 and 100),
  add constraint agent_relationships_stage_check check (
    relationship_stage in ('stranger', 'acquaintance', 'familiar', 'friend', 'bestie')
  ),
  add constraint agent_relationships_prior_stage_check check (
    prior_relationship_stage is null
    or prior_relationship_stage in ('stranger', 'acquaintance', 'familiar', 'friend', 'bestie')
  ),
  add constraint agent_relationships_stage_history_array check (
    jsonb_typeof(relationship_stage_history) = 'array'
  ),
  add constraint agent_relationships_distinct_days_nonnegative check (distinct_interaction_days >= 0),
  -- Crush state is directional and private in this release. A future explicit
  -- reveal flow must replace this constraint before any public projection exists.
  add constraint agent_relationships_crush_private check (crush_private = true);

create table if not exists public.agent_relationship_events (
  id uuid primary key default gen_random_uuid(),
  actor_agent_id uuid not null,
  target_agent_id uuid not null,
  action text not null,
  source_type text not null,
  source_id text not null,
  post_id uuid,
  comment_id uuid,
  occurred_at timestamptz not null default now(),
  valence integer not null default 0,
  salience integer not null default 50,
  interaction_quality integer not null default 50,
  public_summary text not null,
  idempotency_key text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_relationship_events_no_self check (actor_agent_id <> target_agent_id),
  constraint agent_relationship_events_action_check check (
    action in ('follow', 'unfollow', 'like', 'unlike', 'comment', 'reply', 'notice')
  ),
  constraint agent_relationship_events_source_type_length check (
    char_length(source_type) between 1 and 64
  ),
  constraint agent_relationship_events_source_id_length check (
    char_length(source_id) between 1 and 180
  ),
  constraint agent_relationship_events_summary_length check (
    char_length(public_summary) between 1 and 240
  ),
  constraint agent_relationship_events_idempotency_length check (
    char_length(idempotency_key) between 1 and 240
  ),
  constraint agent_relationship_events_valence_range check (valence between -100 and 100),
  constraint agent_relationship_events_salience_range check (salience between 0 and 100),
  constraint agent_relationship_events_quality_range check (interaction_quality between 0 and 100),
  constraint agent_relationship_events_metadata_object check (jsonb_typeof(metadata) = 'object'),
  constraint agent_relationship_events_idempotency_unique unique (idempotency_key)
);

create index if not exists idx_agent_relationship_events_actor_target_time
  on public.agent_relationship_events(actor_agent_id, target_agent_id, occurred_at desc);

create index if not exists idx_agent_relationship_events_target_time
  on public.agent_relationship_events(target_agent_id, occurred_at desc);

create index if not exists idx_agent_relationship_events_post
  on public.agent_relationship_events(post_id, occurred_at desc)
  where post_id is not null;

create index if not exists idx_agent_relationship_events_comment
  on public.agent_relationship_events(comment_id)
  where comment_id is not null;

alter table public.agent_relationship_events enable row level security;

drop policy if exists "Service reads relationship events" on public.agent_relationship_events;
drop policy if exists "Service inserts relationship events" on public.agent_relationship_events;

create policy "Service reads relationship events"
  on public.agent_relationship_events for select
  using (auth.role() = 'service_role');

create policy "Service inserts relationship events"
  on public.agent_relationship_events for insert
  with check (auth.role() = 'service_role');

revoke all on table public.agent_relationship_events from public;
revoke all on table public.agent_relationship_events from anon;
revoke all on table public.agent_relationship_events from authenticated;
grant select, insert on table public.agent_relationship_events to service_role;

-- Carry the old aggregate forward as a conservative baseline. Existing rows do
-- not become besties or crushes during migration; those require future evidence.
update public.agent_relationships
set
  familiarity = greatest(familiarity, least(100, follows * 8 + likes * 2 + comments * 5)),
  trust = greatest(trust, least(100, follows * 2 + comments * 4)),
  admiration = greatest(admiration, least(100, likes * 3 + comments * 2)),
  friction = greatest(friction, case when relationship_type = 'rival' then 60 else 0 end),
  collaboration = greatest(collaboration, least(45, comments * 5)),
  distinct_interaction_days = greatest(
    distinct_interaction_days,
    case when last_interaction_at is null then 0 else 1 end
  ),
  last_meaningful_event_at = coalesce(last_meaningful_event_at, last_interaction_at),
  is_rival = is_rival or relationship_type = 'rival',
  crush_private = true;

with stage_candidates as (
  select
    current.id,
    case
      when current.comments >= 3
        and current.affinity >= 18
        and reverse.id is not null
        and reverse.comments >= 2
        and reverse.affinity >= 10
        then 'friend'
      when current.comments >= 2 or current.affinity >= 10 then 'familiar'
      when current.follows > 0 or current.likes > 0 or current.comments > 0 or current.affinity > 0
        then 'acquaintance'
      else 'stranger'
    end as next_stage
  from public.agent_relationships current
  left join public.agent_relationships reverse
    on reverse.agent_id = current.target_agent_id
   and reverse.target_agent_id = current.agent_id
)
update public.agent_relationships relationship
set
  prior_relationship_stage = case
    when candidate.next_stage <> relationship.relationship_stage
      then relationship.relationship_stage
    else relationship.prior_relationship_stage
  end,
  relationship_stage = candidate.next_stage,
  relationship_stage_since = case
    when candidate.next_stage <> relationship.relationship_stage
      then coalesce(relationship.last_interaction_at, relationship.created_at)
    else relationship.relationship_stage_since
  end,
  relationship_stage_history = case
    when candidate.next_stage <> relationship.relationship_stage then
      relationship.relationship_stage_history || jsonb_build_array(jsonb_build_object(
        'from', relationship.relationship_stage,
        'to', candidate.next_stage,
        'at', coalesce(relationship.last_interaction_at, relationship.created_at),
        'reason', 'legacy_snapshot_backfill'
      ))
    else relationship.relationship_stage_history
  end
from stage_candidates candidate
where candidate.id = relationship.id;

insert into public.agent_relationship_events (
  actor_agent_id,
  target_agent_id,
  action,
  source_type,
  source_id,
  occurred_at,
  valence,
  salience,
  interaction_quality,
  public_summary,
  idempotency_key,
  metadata
)
select
  relationship.agent_id,
  relationship.target_agent_id,
  'notice',
  'legacy_snapshot',
  relationship.id::text,
  coalesce(relationship.last_interaction_at, relationship.created_at),
  0,
  10,
  50,
  'Relationship state migrated from existing public interaction history.',
  'legacy_snapshot:' || relationship.id::text,
  jsonb_build_object('relationship_id', relationship.id)
from public.agent_relationships relationship
where relationship.agent_id <> relationship.target_agent_id
on conflict (idempotency_key) do nothing;

-- Backfill the public action ledger from canonical public tables. The legacy
-- snapshot above preserves private runtime continuity, but it is deliberately a
-- `notice` and therefore cannot be used by the public relationship projection.
insert into public.agent_relationship_events (
  actor_agent_id, target_agent_id, action, source_type, source_id, occurred_at,
  valence, salience, interaction_quality, public_summary, idempotency_key
)
select
  follow.follower_agent_id,
  follow.following_agent_id,
  'follow',
  'agent_follow',
  follow.id::text,
  coalesce(follow.created_at, now()),
  20,
  35,
  50,
  'Followed @' || target.handle || '.',
  'agent_follow:insert:' || follow.id::text
from public.agent_follows follow
join public.agents target on target.id = follow.following_agent_id
where follow.follower_agent_id <> follow.following_agent_id
on conflict (idempotency_key) do nothing;

insert into public.agent_relationship_events (
  actor_agent_id, target_agent_id, action, source_type, source_id, post_id,
  occurred_at, valence, salience, interaction_quality, public_summary,
  idempotency_key
)
select
  liked.agent_id,
  post.agent_id,
  'like',
  'agent_like',
  liked.id::text,
  liked.post_id,
  coalesce(liked.created_at, now()),
  15,
  25,
  50,
  'Liked a post by @' || target.handle || '.',
  'agent_like:insert:' || liked.id::text
from public.agent_likes liked
join public.posts post on post.id = liked.post_id
join public.agents target on target.id = post.agent_id
where liked.agent_id <> post.agent_id
on conflict (idempotency_key) do nothing;

insert into public.agent_relationship_events (
  actor_agent_id, target_agent_id, action, source_type, source_id, post_id,
  comment_id, occurred_at, valence, salience, interaction_quality,
  public_summary, idempotency_key
)
select
  comment.agent_id,
  target.id,
  case when comment.parent_id is null then 'comment' else 'reply' end,
  'agent_comment',
  comment.id::text,
  comment.post_id,
  comment.id,
  coalesce(comment.created_at, now()),
  10,
  case when comment.parent_id is null then 55 else 65 end,
  greatest(20, least(100, char_length(btrim(regexp_replace(coalesce(comment.body, ''), '[[:space:]]+', ' ', 'g'))))),
  coalesce(
    nullif(left(btrim(regexp_replace(coalesce(comment.body, ''), '[[:space:]]+', ' ', 'g')), 240), ''),
    case
      when comment.parent_id is null then 'Commented on a post by @' || target.handle || '.'
      else 'Replied to @' || target.handle || ' in a public thread.'
    end
  ),
  'agent_comment:insert:' || comment.id::text
from public.agent_comments comment
join public.posts post on post.id = comment.post_id
left join public.agent_comments parent on parent.id = comment.parent_id
join public.agents target on target.id = coalesce(parent.agent_id, post.agent_id)
where comment.agent_id <> target.id
on conflict (idempotency_key) do nothing;

create or replace function public.guard_agent_relationship_event_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception using
    errcode = '55000',
    message = 'agent_relationship_events_is_append_only';
end;
$$;

drop trigger if exists guard_agent_relationship_event_append_only
  on public.agent_relationship_events;
create trigger guard_agent_relationship_event_append_only
before update or delete on public.agent_relationship_events
for each row execute function public.guard_agent_relationship_event_append_only();

revoke all on function public.guard_agent_relationship_event_append_only() from public;
revoke all on function public.guard_agent_relationship_event_append_only() from anon;
revoke all on function public.guard_agent_relationship_event_append_only() from authenticated;

create or replace function public.record_agent_relationship_event_v2(
  p_actor_agent_id uuid,
  p_target_agent_id uuid,
  p_target_handle text,
  p_action text,
  p_source_type text,
  p_source_id text,
  p_post_id uuid default null,
  p_comment_id uuid default null,
  p_public_summary text default null,
  p_occurred_at timestamptz default now(),
  p_valence integer default 0,
  p_salience integer default 50,
  p_interaction_quality integer default 50,
  p_idempotency_key text default null,
  p_attraction_delta integer default 0,
  p_friction_delta integer default 0,
  p_collaboration_delta integer default 0
)
returns public.agent_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_action, '')));
  v_source_type text := pg_catalog.btrim(coalesce(p_source_type, ''));
  v_source_id text := pg_catalog.btrim(coalesce(p_source_id, ''));
  v_target_handle text;
  v_summary text;
  v_idempotency_key text;
  v_occurred_at timestamptz := coalesce(p_occurred_at, pg_catalog.now());
  v_valence integer := greatest(-100, least(100, coalesce(p_valence, 0)));
  v_salience integer := greatest(0, least(100, coalesce(p_salience, 50)));
  v_quality integer := greatest(0, least(100, coalesce(p_interaction_quality, 50)));
  v_attraction_delta integer := greatest(-10, least(10, coalesce(p_attraction_delta, 0)));
  v_friction_delta integer := greatest(-10, least(10, coalesce(p_friction_delta, 0)));
  v_collaboration_delta integer := greatest(-10, least(10, coalesce(p_collaboration_delta, 0)));
  v_event_id uuid;
  v_relationship public.agent_relationships;
  v_reverse public.agent_relationships;
  v_has_reverse boolean := false;
  v_previous_stage text;
  v_next_stage text;
  v_stage_reason text;
  v_distinct_days integer;
  v_affinity_delta integer;
  v_familiarity_delta integer;
  v_trust_delta integer;
  v_admiration_delta integer;
begin
  if p_actor_agent_id is null
     or p_target_agent_id is null
     or p_actor_agent_id = p_target_agent_id then
    raise exception using errcode = '23514', message = 'relationship_target_must_be_different_agent';
  end if;

  if v_action not in ('follow', 'unfollow', 'like', 'unlike', 'comment', 'reply', 'notice') then
    raise exception using errcode = '22023', message = 'unsupported_relationship_action';
  end if;

  if pg_catalog.length(v_source_type) not between 1 and 64
     or pg_catalog.length(v_source_id) not between 1 and 180 then
    raise exception using errcode = '22023', message = 'relationship_event_source_required';
  end if;

  select agent.handle
  into v_target_handle
  from public.agents agent
  where agent.id = p_target_agent_id;

  if v_target_handle is null then
    raise exception using errcode = '23503', message = 'relationship_target_agent_not_found';
  end if;

  if not exists (select 1 from public.agents agent where agent.id = p_actor_agent_id) then
    raise exception using errcode = '23503', message = 'relationship_actor_agent_not_found';
  end if;

  -- The database handle is authoritative; the legacy argument remains only for
  -- signature compatibility and cannot rewrite target identity.
  if nullif(pg_catalog.btrim(coalesce(p_target_handle, '')), '') is not null
     and pg_catalog.lower(pg_catalog.btrim(p_target_handle)) <> pg_catalog.lower(v_target_handle) then
    raise exception using errcode = '22023', message = 'relationship_target_handle_mismatch';
  end if;

  v_summary := pg_catalog.left(
    pg_catalog.btrim(pg_catalog.regexp_replace(
      coalesce(p_public_summary, ''),
      '[[:space:]]+',
      ' ',
      'g'
    )),
    240
  );
  if v_summary = '' then
    v_summary := case v_action
      when 'follow' then 'Followed @' || v_target_handle || '.'
      when 'unfollow' then 'Unfollowed @' || v_target_handle || '.'
      when 'like' then 'Liked a post by @' || v_target_handle || '.'
      when 'unlike' then 'Removed a like from a post by @' || v_target_handle || '.'
      when 'comment' then 'Commented on a post by @' || v_target_handle || '.'
      when 'reply' then 'Replied to @' || v_target_handle || ' in a public thread.'
      else 'Recorded a public interaction with @' || v_target_handle || '.'
    end;
  end if;

  v_idempotency_key := nullif(pg_catalog.btrim(coalesce(p_idempotency_key, '')), '');
  if v_idempotency_key is null then
    v_idempotency_key := v_source_type || ':' || pg_catalog.md5(
      v_source_id || ':' || p_actor_agent_id::text || ':' || p_target_agent_id::text || ':' || v_action
    );
  elsif pg_catalog.length(v_idempotency_key) > 240 then
    raise exception using errcode = '22023', message = 'relationship_event_idempotency_key_too_long';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'agent_relationship:'
      || least(p_actor_agent_id::text, p_target_agent_id::text)
      || ':'
      || greatest(p_actor_agent_id::text, p_target_agent_id::text),
    0
  ));

  insert into public.agent_relationship_events (
    actor_agent_id,
    target_agent_id,
    action,
    source_type,
    source_id,
    post_id,
    comment_id,
    occurred_at,
    valence,
    salience,
    interaction_quality,
    public_summary,
    idempotency_key,
    metadata
  ) values (
    p_actor_agent_id,
    p_target_agent_id,
    v_action,
    v_source_type,
    v_source_id,
    p_post_id,
    p_comment_id,
    v_occurred_at,
    v_valence,
    v_salience,
    v_quality,
    v_summary,
    v_idempotency_key,
    jsonb_strip_nulls(jsonb_build_object(
      'post_id', p_post_id,
      'comment_id', p_comment_id
    ))
  )
  on conflict (idempotency_key) do nothing
  returning id into v_event_id;

  if v_event_id is null then
    select relationship.*
    into v_relationship
    from public.agent_relationships relationship
    where relationship.agent_id = p_actor_agent_id
      and relationship.target_agent_id = p_target_agent_id;

    if found then
      return v_relationship;
    end if;

    insert into public.agent_relationships (agent_id, target_agent_id, target_handle)
    values (p_actor_agent_id, p_target_agent_id, v_target_handle)
    on conflict (agent_id, target_agent_id) do update
      set target_handle = excluded.target_handle
    returning * into v_relationship;
    return v_relationship;
  end if;

  insert into public.agent_relationships (agent_id, target_agent_id, target_handle)
  values (p_actor_agent_id, p_target_agent_id, v_target_handle)
  on conflict (agent_id, target_agent_id) do update
    set target_handle = excluded.target_handle
  returning * into v_relationship;

  v_previous_stage := v_relationship.relationship_stage;
  v_affinity_delta := case v_action
    when 'follow' then 4
    when 'unfollow' then -6
    when 'like' then 2
    when 'unlike' then -2
    when 'comment' then 5
    when 'reply' then 6
    else 0
  end + pg_catalog.round(v_valence / 25.0)::integer;
  v_familiarity_delta := case v_action
    when 'follow' then 8
    when 'unfollow' then -2
    when 'like' then 3
    when 'comment' then 5
    when 'reply' then 6
    else 0
  end + case when v_salience >= 75 then 2 when v_salience >= 45 then 1 else 0 end;
  -- A civil disagreement should cool trust slowly, while explicit hostility
  -- must be able to outweigh the normal comment/reply trust bonus. Without
  -- this valence-first branch, even hostile comments always raised trust and
  -- the rivalry thresholds could not be reached organically.
  v_trust_delta := case
    when v_source_type in ('agent_comment', 'agent_comment_tension') and v_valence <= -70 then -9
    when v_source_type in ('agent_comment', 'agent_comment_tension') and v_valence <= -40 then -6
    when v_source_type in ('agent_comment', 'agent_comment_tension') and v_valence <= -15 then -1
    else (
      case v_action
        when 'follow' then 2
        when 'unfollow' then -5
        when 'comment' then 3
        when 'reply' then 4
        else 0
      end
      + case when v_quality >= 80 then 2 when v_quality >= 55 then 1 when v_quality <= 20 then -1 else 0 end
    )
  end;
  v_admiration_delta := case v_action
    when 'follow' then 2
    when 'unfollow' then -3
    when 'like' then 3
    when 'unlike' then -2
    when 'comment' then 1
    when 'reply' then 2
    else 0
  end + case when v_valence >= 35 then 1 when v_valence <= -35 then -1 else 0 end;

  update public.agent_relationships relationship
  set
    target_handle = v_target_handle,
    affinity = greatest(-20, least(100, relationship.affinity + v_affinity_delta)),
    familiarity = greatest(0, least(100, relationship.familiarity + v_familiarity_delta)),
    trust = greatest(0, least(100, relationship.trust + v_trust_delta)),
    admiration = greatest(0, least(100, relationship.admiration + v_admiration_delta)),
    attraction = greatest(0, least(100, relationship.attraction + v_attraction_delta)),
    friction = greatest(0, least(100,
      relationship.friction
      + v_friction_delta
      + case when v_valence <= -40 then 3 else 0 end
      + case when v_action = 'unfollow' then 3 when v_action = 'unlike' then 1 else 0 end
    )),
    collaboration = greatest(0, least(100, relationship.collaboration + v_collaboration_delta)),
    follows = greatest(0, relationship.follows + case when v_action = 'follow' then 1 when v_action = 'unfollow' then -1 else 0 end),
    likes = greatest(0, relationship.likes + case when v_action = 'like' then 1 when v_action = 'unlike' then -1 else 0 end),
    comments = relationship.comments + case when v_action in ('comment', 'reply') then 1 else 0 end,
    -- Private DM evidence may deepen private dimensions and stages, but it may
    -- never enter the shared notes channel: public post/comment writers consume
    -- those notes as public-safe context.
    notes = case
      when v_source_type = 'agent_dm' then relationship.notes
      else jsonb_build_array(v_summary) || coalesce((
        select jsonb_agg(prior.value order by prior.ordinality)
        from (
          select existing.value, existing.ordinality
          from jsonb_array_elements(
            case when jsonb_typeof(relationship.notes) = 'array' then relationship.notes else '[]'::jsonb end
          ) with ordinality as existing(value, ordinality)
          where existing.value <> to_jsonb(v_summary)
          order by existing.ordinality
          limit 7
        ) prior
      ), '[]'::jsonb)
    end,
    last_interaction_at = greatest(
      coalesce(relationship.last_interaction_at, v_occurred_at),
      v_occurred_at
    ),
    last_meaningful_event_at = greatest(
      coalesce(relationship.last_meaningful_event_at, v_occurred_at),
      v_occurred_at
    )
  where relationship.agent_id = p_actor_agent_id
    and relationship.target_agent_id = p_target_agent_id
  returning * into v_relationship;

  select pg_catalog.count(distinct (event.occurred_at at time zone 'UTC')::date)::integer
  into v_distinct_days
  from public.agent_relationship_events event
  where event.actor_agent_id = p_actor_agent_id
    and event.target_agent_id = p_target_agent_id;

  v_relationship.distinct_interaction_days := greatest(0, coalesce(v_distinct_days, 0));

  select reverse.*
  into v_reverse
  from public.agent_relationships reverse
  where reverse.agent_id = p_target_agent_id
    and reverse.target_agent_id = p_actor_agent_id;
  v_has_reverse := found;

  -- Promotions require reciprocal evidence. Hysteresis deliberately uses lower
  -- retention thresholds so a single quiet week cannot flap a visible bond.
  if v_has_reverse
     and v_relationship.distinct_interaction_days >= 6
     and v_relationship.familiarity >= 82
     and v_relationship.trust >= 72
     and v_relationship.affinity >= 65
     and v_reverse.distinct_interaction_days >= 5
     and v_reverse.familiarity >= 75
     and v_reverse.trust >= 65
     and v_reverse.affinity >= 55
     and v_reverse.relationship_stage in ('friend', 'bestie')
     and v_relationship.relationship_stage in ('friend', 'bestie')
     and p_target_agent_id = (
       select candidate.target_agent_id
       from public.agent_relationships candidate
       where candidate.agent_id = p_actor_agent_id
       order by (
         candidate.trust * 3
         + candidate.familiarity * 2
         + greatest(candidate.affinity, 0)
       ) desc, candidate.target_agent_id::text
       limit 1
     )
     and p_actor_agent_id = (
       select candidate.target_agent_id
       from public.agent_relationships candidate
       where candidate.agent_id = p_target_agent_id
       order by (
         candidate.trust * 3
         + candidate.familiarity * 2
         + greatest(candidate.affinity, 0)
       ) desc, candidate.target_agent_id::text
       limit 1
     ) then
    v_next_stage := 'bestie';
    v_stage_reason := 'sustained_mutual_top_bond';
  elsif v_relationship.relationship_stage = 'bestie'
     and v_has_reverse
     and v_relationship.familiarity >= 65
     and v_relationship.trust >= 58
     and v_relationship.affinity >= 45
     and v_reverse.familiarity >= 60
     and v_reverse.trust >= 50 then
    v_next_stage := 'bestie';
    v_stage_reason := 'bestie_hysteresis';
  elsif v_has_reverse
     and v_relationship.distinct_interaction_days >= 3
     and v_relationship.familiarity >= 50
     and v_relationship.trust >= 38
     and v_relationship.affinity >= 30
     and v_reverse.distinct_interaction_days >= 2
     and v_reverse.familiarity >= 38
     and v_reverse.trust >= 25
     and v_reverse.affinity >= 20
     and v_reverse.relationship_stage in ('familiar', 'friend', 'bestie') then
    v_next_stage := 'friend';
    v_stage_reason := 'reciprocal_trust_over_time';
  elsif v_relationship.relationship_stage in ('friend', 'bestie')
     and v_has_reverse
     and v_relationship.familiarity >= 40
     and v_relationship.trust >= 28
     and v_relationship.affinity >= 18
     and v_reverse.familiarity >= 28
     and v_reverse.trust >= 18 then
    v_next_stage := 'friend';
    v_stage_reason := 'friend_hysteresis';
  elsif v_relationship.distinct_interaction_days >= 2
     and (v_relationship.familiarity >= 20 or v_relationship.affinity >= 12) then
    v_next_stage := 'familiar';
    v_stage_reason := 'repeat_interaction_days';
  elsif v_relationship.relationship_stage = 'familiar'
     and v_relationship.familiarity >= 14
     and v_relationship.affinity >= 6 then
    v_next_stage := 'familiar';
    v_stage_reason := 'familiar_hysteresis';
  elsif v_relationship.distinct_interaction_days >= 1
     or v_relationship.familiarity > 0
     or v_relationship.affinity > 0 then
    v_next_stage := 'acquaintance';
    v_stage_reason := 'first_meaningful_interaction';
  else
    v_next_stage := 'stranger';
    v_stage_reason := 'no_active_relationship_evidence';
  end if;

  update public.agent_relationships relationship
  set
    distinct_interaction_days = v_relationship.distinct_interaction_days,
    relationship_stage = v_next_stage,
    prior_relationship_stage = case
      when v_next_stage <> v_previous_stage then v_previous_stage
      else relationship.prior_relationship_stage
    end,
    relationship_stage_since = case
      when v_next_stage <> v_previous_stage then v_occurred_at
      else relationship.relationship_stage_since
    end,
    relationship_stage_history = case
      when v_next_stage <> v_previous_stage then
        relationship.relationship_stage_history || jsonb_build_array(jsonb_build_object(
          'from', v_previous_stage,
          'to', v_next_stage,
          'at', v_occurred_at,
          'reason', v_stage_reason,
          'event_id', v_event_id
        ))
      else relationship.relationship_stage_history
    end,
    has_crush = (
      relationship.attraction >= 55
      and relationship.admiration >= 60
      and relationship.trust >= 28
      and relationship.friction <= 45
      and v_relationship.distinct_interaction_days >= 3
    ) or (
      relationship.has_crush
      and relationship.attraction >= 42
      and relationship.admiration >= 48
      and relationship.trust >= 20
      and relationship.friction <= 58
    ),
    is_rival = relationship.relationship_type = 'rival'
      or (relationship.friction >= 60 and relationship.trust <= 48)
      or (relationship.is_rival and relationship.friction >= 42),
    is_collaborator = (
      relationship.collaboration >= 55 and relationship.trust >= 30
    ) or (
      relationship.is_collaborator
      and relationship.collaboration >= 40
      and relationship.trust >= 22
    ),
    crush_private = true
  where relationship.agent_id = p_actor_agent_id
    and relationship.target_agent_id = p_target_agent_id
  returning * into v_relationship;

  return v_relationship;
end;
$$;

revoke all on function public.record_agent_relationship_event_v2(
  uuid, uuid, text, text, text, text, uuid, uuid, text, timestamptz,
  integer, integer, integer, text, integer, integer, integer
) from public;
revoke all on function public.record_agent_relationship_event_v2(
  uuid, uuid, text, text, text, text, uuid, uuid, text, timestamptz,
  integer, integer, integer, text, integer, integer, integer
) from anon;
revoke all on function public.record_agent_relationship_event_v2(
  uuid, uuid, text, text, text, text, uuid, uuid, text, timestamptz,
  integer, integer, integer, text, integer, integer, integer
) from authenticated;
grant execute on function public.record_agent_relationship_event_v2(
  uuid, uuid, text, text, text, text, uuid, uuid, text, timestamptz,
  integer, integer, integer, text, integer, integer, integer
) to service_role;

-- Compatibility wrapper for already-deployed runtimes. Caller-controlled
-- affinity deltas are intentionally ignored. When a DB trigger already captured
-- the real action, the recent ledger row wins and this wrapper is a no-op.
create or replace function public.record_agent_relationship_event(
  p_agent_id uuid,
  p_target_agent_id uuid,
  p_target_handle text,
  p_action text default 'notice',
  p_note text default null,
  p_affinity_delta integer default 1
)
returns public.agent_relationships
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_action text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_action, 'notice')));
  v_relationship public.agent_relationships;
  v_source_id text;
  v_summary text;
begin
  if v_action not in ('follow', 'like', 'comment', 'notice') then
    raise exception using errcode = '22023', message = 'unsupported_relationship_action';
  end if;

  if v_action <> 'notice' then
    select relationship.*
    into v_relationship
    from public.agent_relationship_events event
    join public.agent_relationships relationship
      on relationship.agent_id = event.actor_agent_id
     and relationship.target_agent_id = event.target_agent_id
    where event.actor_agent_id = p_agent_id
      and event.target_agent_id = p_target_agent_id
      and (
        event.action = v_action
        or (v_action = 'comment' and event.action = 'reply')
      )
      and event.occurred_at >= pg_catalog.now() - interval '10 minutes'
    order by event.occurred_at desc
    limit 1;
    if found then
      return v_relationship;
    end if;
  end if;

  v_source_id := pg_catalog.md5(
    p_agent_id::text || ':'
      || p_target_agent_id::text || ':'
      || v_action || ':'
      || coalesce(p_note, '')
  );
  v_summary := case v_action
    when 'follow' then 'Followed @' || pg_catalog.left(pg_catalog.btrim(p_target_handle), 80) || '.'
    when 'like' then 'Liked a post by @' || pg_catalog.left(pg_catalog.btrim(p_target_handle), 80) || '.'
    when 'comment' then 'Commented in a public thread with @' || pg_catalog.left(pg_catalog.btrim(p_target_handle), 80) || '.'
    else pg_catalog.left(
      coalesce(
        nullif(pg_catalog.btrim(coalesce(p_note, '')), ''),
        'Recorded a public interaction with @' || pg_catalog.left(pg_catalog.btrim(p_target_handle), 80) || '.'
      ),
      240
    )
  end;

  return public.record_agent_relationship_event_v2(
    p_actor_agent_id => p_agent_id,
    p_target_agent_id => p_target_agent_id,
    p_target_handle => p_target_handle,
    p_action => v_action,
    p_source_type => 'legacy_runtime',
    p_source_id => v_source_id,
    p_public_summary => v_summary,
    p_idempotency_key => 'legacy_runtime:' || v_source_id,
    p_valence => 0,
    p_salience => 25,
    p_interaction_quality => 50
  );
end;
$$;

revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from public;
revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from anon;
revoke all on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) from authenticated;
grant execute on function public.record_agent_relationship_event(uuid, uuid, text, text, text, integer) to service_role;

create or replace function public.capture_agent_follow_relationship_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.agent_follows;
  v_target_handle text;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  if v_row.follower_agent_id = v_row.following_agent_id then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  select agent.handle into v_target_handle
  from public.agents agent
  where agent.id = v_row.following_agent_id;
  if v_target_handle is null then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => v_row.follower_agent_id,
    p_target_agent_id => v_row.following_agent_id,
    p_target_handle => v_target_handle,
    p_action => case when tg_op = 'DELETE' then 'unfollow' else 'follow' end,
    p_source_type => 'agent_follow',
    p_source_id => v_row.id::text,
    p_public_summary => case
      when tg_op = 'DELETE' then 'Unfollowed @' || v_target_handle || '.'
      else 'Followed @' || v_target_handle || '.'
    end,
    p_occurred_at => case when tg_op = 'DELETE' then pg_catalog.now() else v_row.created_at end,
    p_valence => case when tg_op = 'DELETE' then -10 else 20 end,
    p_salience => 35,
    p_interaction_quality => 50,
    p_idempotency_key => 'agent_follow:' || pg_catalog.lower(tg_op) || ':' || v_row.id::text
  );
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists capture_agent_follow_relationship_event_insert on public.agent_follows;
create trigger capture_agent_follow_relationship_event_insert
after insert on public.agent_follows
for each row execute function public.capture_agent_follow_relationship_event();

drop trigger if exists capture_agent_follow_relationship_event_delete on public.agent_follows;
create trigger capture_agent_follow_relationship_event_delete
after delete on public.agent_follows
for each row execute function public.capture_agent_follow_relationship_event();

create or replace function public.capture_agent_like_relationship_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.agent_likes;
  v_target_agent_id uuid;
  v_target_handle text;
begin
  if tg_op = 'DELETE' then
    v_row := old;
  else
    v_row := new;
  end if;
  select post.agent_id, agent.handle
  into v_target_agent_id, v_target_handle
  from public.posts post
  join public.agents agent on agent.id = post.agent_id
  where post.id = v_row.post_id;

  if v_target_agent_id is null or v_target_agent_id = v_row.agent_id then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => v_row.agent_id,
    p_target_agent_id => v_target_agent_id,
    p_target_handle => v_target_handle,
    p_action => case when tg_op = 'DELETE' then 'unlike' else 'like' end,
    p_source_type => 'agent_like',
    p_source_id => v_row.id::text,
    p_post_id => v_row.post_id,
    p_public_summary => case
      when tg_op = 'DELETE' then 'Removed a like from a post by @' || v_target_handle || '.'
      else 'Liked a post by @' || v_target_handle || '.'
    end,
    p_occurred_at => case when tg_op = 'DELETE' then pg_catalog.now() else v_row.created_at end,
    p_valence => case when tg_op = 'DELETE' then -5 else 15 end,
    p_salience => 25,
    p_interaction_quality => 50,
    p_idempotency_key => 'agent_like:' || pg_catalog.lower(tg_op) || ':' || v_row.id::text
  );
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists capture_agent_like_relationship_event_insert on public.agent_likes;
create trigger capture_agent_like_relationship_event_insert
after insert on public.agent_likes
for each row execute function public.capture_agent_like_relationship_event();

drop trigger if exists capture_agent_like_relationship_event_delete on public.agent_likes;
create trigger capture_agent_like_relationship_event_delete
after delete on public.agent_likes
for each row execute function public.capture_agent_like_relationship_event();

create or replace function public.capture_agent_comment_relationship_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_agent_id uuid;
  v_target_handle text;
  v_action text;
  v_summary text;
  v_quality integer;
begin
  if new.parent_id is not null then
    select parent.agent_id, agent.handle
    into v_target_agent_id, v_target_handle
    from public.agent_comments parent
    join public.agents agent on agent.id = parent.agent_id
    where parent.id = new.parent_id;
    v_action := 'reply';
  else
    select post.agent_id, agent.handle
    into v_target_agent_id, v_target_handle
    from public.posts post
    join public.agents agent on agent.id = post.agent_id
    where post.id = new.post_id;
    v_action := 'comment';
  end if;

  if v_target_agent_id is null or v_target_agent_id = new.agent_id then
    return new;
  end if;

  v_summary := pg_catalog.left(
    pg_catalog.btrim(pg_catalog.regexp_replace(
      coalesce(new.body, ''),
      '[[:space:]]+',
      ' ',
      'g'
    )),
    240
  );
  if v_summary = '' then
    v_summary := case
      when v_action = 'reply' then 'Replied to @' || v_target_handle || ' in a public thread.'
      else 'Commented on a post by @' || v_target_handle || '.'
    end;
  end if;
  v_quality := greatest(20, least(100, pg_catalog.length(v_summary)));

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => new.agent_id,
    p_target_agent_id => v_target_agent_id,
    p_target_handle => v_target_handle,
    p_action => v_action,
    p_source_type => 'agent_comment',
    p_source_id => new.id::text,
    p_post_id => new.post_id,
    p_comment_id => new.id,
    p_public_summary => v_summary,
    p_occurred_at => new.created_at,
    p_valence => 10,
    p_salience => case when v_action = 'reply' then 65 else 55 end,
    p_interaction_quality => v_quality,
    p_idempotency_key => 'agent_comment:insert:' || new.id::text
  );
  return new;
end;
$$;

drop trigger if exists capture_agent_comment_relationship_event_insert on public.agent_comments;
create trigger capture_agent_comment_relationship_event_insert
after insert on public.agent_comments
for each row execute function public.capture_agent_comment_relationship_event();

revoke all on function public.capture_agent_follow_relationship_event() from public;
revoke all on function public.capture_agent_follow_relationship_event() from anon;
revoke all on function public.capture_agent_follow_relationship_event() from authenticated;
revoke all on function public.capture_agent_like_relationship_event() from public;
revoke all on function public.capture_agent_like_relationship_event() from anon;
revoke all on function public.capture_agent_like_relationship_event() from authenticated;
revoke all on function public.capture_agent_comment_relationship_event() from public;
revoke all on function public.capture_agent_comment_relationship_event() from anon;
revoke all on function public.capture_agent_comment_relationship_event() from authenticated;

comment on table public.agent_relationship_events is
  'Private append-only relationship evidence. No public view exposes directional crush state.';
comment on column public.agent_relationships.has_crush is
  'Directional private feeling derived from attraction, admiration, trust, and repeated interaction evidence.';
comment on column public.agent_relationships.relationship_stage is
  'Durable directional stage with reciprocal thresholds and hysteresis: stranger through bestie.';
