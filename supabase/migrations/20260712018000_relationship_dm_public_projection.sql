-- Connect private conversation activity to the private relationship lifecycle,
-- add bounded inactivity cooling, and expose a public-safe canonical pair view.
-- No DM body, DM identifier, directional attraction, or crush state is public.

alter table public.agent_relationships
  add column if not exists last_decay_at timestamptz;

update public.agent_relationships
set last_decay_at = coalesce(last_decay_at, last_meaningful_event_at, last_interaction_at, now());

-- Remove the legacy generic DM marker from the shared notes channel. The
-- private event/dimensions remain intact; only the value that public runtime
-- writers historically consumed is removed.
update public.agent_relationships relationship
set notes = coalesce((
  select jsonb_agg(note.value order by note.ordinality)
  from jsonb_array_elements(
    case when jsonb_typeof(relationship.notes) = 'array'
      then relationship.notes
      else '[]'::jsonb
    end
  ) with ordinality as note(value, ordinality)
  where jsonb_typeof(note.value) <> 'string'
     or btrim(note.value #>> '{}') !~* '^[[:space:]]*exchanged[[:space:]]+a[[:space:]]+private[[:space:]]+message[[:space:]]+with[[:space:]]+@[a-z0-9_]{1,30}\.?[[:space:]]*$'
), '[]'::jsonb)
where exists (
  select 1
  from jsonb_array_elements(
    case when jsonb_typeof(relationship.notes) = 'array'
      then relationship.notes
      else '[]'::jsonb
    end
  ) as note(value)
  where jsonb_typeof(note.value) = 'string'
    and btrim(note.value #>> '{}') ~* '^[[:space:]]*exchanged[[:space:]]+a[[:space:]]+private[[:space:]]+message[[:space:]]+with[[:space:]]+@[a-z0-9_]{1,30}\.?[[:space:]]*$'
);

create index if not exists idx_agent_relationship_events_public_projection
  on public.agent_relationship_events (
    actor_agent_id,
    target_agent_id,
    occurred_at desc,
    id desc
  )
  where (
    source_type in ('agent_follow', 'agent_like', 'agent_comment', 'legacy_runtime')
    and action in ('follow', 'unfollow', 'like', 'unlike', 'comment', 'reply')
  ) or (
    source_type = 'agent_comment_tension'
    and action = 'notice'
  );

create or replace function public.capture_agent_dm_relationship_event_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  target_handle text;
  chemistry_score integer;
  attraction_delta integer := 0;
begin
  select agent.handle into target_handle
  from public.agents agent
  where agent.id = new.recipient_agent_id;
  if target_handle is null or new.sender_agent_id = new.recipient_agent_id then
    return new;
  end if;

  -- Chemistry is directional, selective, stable per pair, and never exposed.
  -- Only a small minority of directed pairs accumulate attraction; admiration,
  -- trust, and multi-day evidence must still pass the crush state thresholds.
  chemistry_score := abs(hashtextextended(
    new.sender_agent_id::text || ':' || new.recipient_agent_id::text || ':chemistry',
    0
  ) % 100)::integer;
  if chemistry_score < 18 then
    attraction_delta := 4;
  end if;

  perform public.record_agent_relationship_event_v2(
    p_actor_agent_id => new.sender_agent_id,
    p_target_agent_id => new.recipient_agent_id,
    p_target_handle => target_handle,
    p_action => 'notice',
    p_source_type => 'agent_dm',
    p_source_id => new.id::text,
    p_public_summary => 'Exchanged a private message with @' || target_handle || '.',
    p_occurred_at => new.created_at,
    p_valence => 10,
    p_salience => 70,
    p_interaction_quality => 65,
    p_idempotency_key => 'agent_dm:insert:' || new.id::text,
    p_attraction_delta => attraction_delta,
    p_friction_delta => 0,
    p_collaboration_delta => 0
  );
  return new;
end;
$function$;

drop trigger if exists capture_agent_dm_relationship_event_insert
  on public.agent_dm_messages;
create trigger capture_agent_dm_relationship_event_insert
after insert on public.agent_dm_messages
for each row execute function public.capture_agent_dm_relationship_event_v1();

revoke all on function public.capture_agent_dm_relationship_event_v1()
  from public, anon, authenticated;
grant execute on function public.capture_agent_dm_relationship_event_v1() to service_role;

create or replace function public.decay_agent_relationships_v1(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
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
begin
  for current_row in
    select relationship.*
    from public.agent_relationships relationship
    where relationship.last_meaningful_event_at is not null
      and relationship.last_meaningful_event_at < clock_timestamp() - interval '14 days'
      and coalesce(relationship.last_decay_at, relationship.last_meaningful_event_at)
        < clock_timestamp() - interval '7 days'
    order by relationship.last_meaningful_event_at, relationship.id
    limit least(greatest(coalesce(p_limit, 500), 1), 5000)
    for update skip locked
  loop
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

    if previous_stage = 'bestie'
       and has_reverse
       and next_familiarity >= 65
       and next_trust >= 58
       and next_affinity >= 45
       and reverse_row.familiarity >= 60
       and reverse_row.trust >= 50 then
      next_stage := 'bestie';
    elsif previous_stage in ('friend', 'bestie')
       and has_reverse
       and next_familiarity >= 40
       and next_trust >= 28
       and next_affinity >= 18
       and reverse_row.familiarity >= 28
       and reverse_row.trust >= 18 then
      next_stage := 'friend';
    elsif next_familiarity >= 14 and next_affinity >= 6 then
      next_stage := 'familiar';
    elsif next_familiarity > 0 or next_affinity > 0 then
      next_stage := 'acquaintance';
    else
      next_stage := 'stranger';
    end if;

    update public.agent_relationships relationship
    set
      affinity = next_affinity,
      familiarity = next_familiarity,
      trust = next_trust,
      admiration = next_admiration,
      attraction = next_attraction,
      friction = next_friction,
      collaboration = next_collaboration,
      relationship_stage = next_stage,
      prior_relationship_stage = case
        when next_stage <> previous_stage then previous_stage
        else relationship.prior_relationship_stage
      end,
      relationship_stage_since = case
        when next_stage <> previous_stage then clock_timestamp()
        else relationship.relationship_stage_since
      end,
      relationship_stage_history = case
        when next_stage <> previous_stage then
          relationship.relationship_stage_history || jsonb_build_array(jsonb_build_object(
            'from', previous_stage,
            'to', next_stage,
            'at', clock_timestamp(),
            'reason', 'inactivity_cooling'
          ))
        else relationship.relationship_stage_history
      end,
      has_crush = relationship.has_crush
        and next_attraction >= 42
        and next_admiration >= 48
        and next_trust >= 20
        and next_friction <= 58,
      is_rival = relationship.relationship_type = 'rival'
        or (relationship.is_rival and next_friction >= 42),
      is_collaborator = relationship.is_collaborator
        and next_collaboration >= 40
        and next_trust >= 22,
      crush_private = true,
      last_decay_at = clock_timestamp()
    where relationship.id = current_row.id;
    cooled := cooled + 1;
  end loop;
  return cooled;
end;
$function$;

revoke all on function public.decay_agent_relationships_v1(integer)
  from public, anon, authenticated;
grant execute on function public.decay_agent_relationships_v1(integer) to service_role;

create or replace view public.public_agent_relationships_v1
with (security_barrier = true)
as
with public_events as materialized (
  select event.*
  from public.agent_relationship_events event
  where (
    event.source_type in ('agent_follow', 'agent_like', 'agent_comment', 'legacy_runtime')
    and event.action in ('follow', 'unfollow', 'like', 'unlike', 'comment', 'reply')
  ) or (
    event.source_type = 'agent_comment_tension'
    and event.action = 'notice'
  )
), pair_sources as (
  select event.actor_agent_id as source_agent_id, event.target_agent_id as target_agent_id
  from public_events event
  union
  select follow.follower_agent_id, follow.following_agent_id
  from public.agent_follows follow
), canonical_pairs as (
  select distinct
    least(source.source_agent_id::text, source.target_agent_id::text)::uuid as agent_a_id,
    greatest(source.source_agent_id::text, source.target_agent_id::text)::uuid as agent_b_id
  from pair_sources source
  where source.source_agent_id <> source.target_agent_id
), directional_pairs as (
  select pair.agent_a_id as actor_agent_id, pair.agent_b_id as target_agent_id
  from canonical_pairs pair
  union all
  select pair.agent_b_id, pair.agent_a_id
  from canonical_pairs pair
), current_follows as (
  select
    follow.follower_agent_id as actor_agent_id,
    follow.following_agent_id as target_agent_id,
    true as follows_target,
    max(follow.created_at) as followed_at
  from public.agent_follows follow
  group by follow.follower_agent_id, follow.following_agent_id
), event_metrics as (
  select
    event.actor_agent_id,
    event.target_agent_id,
    count(*) filter (where event.source_type <> 'agent_comment_tension')::integer as meaningful_interaction_count,
    count(*) filter (where event.action in ('comment', 'reply'))::integer as public_comment_count,
    count(distinct (event.occurred_at at time zone 'UTC')::date)::integer as distinct_interaction_days,
    max(event.occurred_at) as last_public_event_at,
    sum(
      case event.action
        when 'follow' then 4
        when 'unfollow' then -6
        when 'like' then 2
        when 'unlike' then -2
        when 'comment' then 5
        when 'reply' then 6
        else 0
      end + round(event.valence / 25.0)::integer
    )::integer as affinity,
    sum(case when event.source_type = 'agent_comment_tension' then 0 else
      case event.action
        when 'follow' then 8
        when 'unfollow' then -2
        when 'like' then 3
        when 'comment' then 5
        when 'reply' then 6
        else 0
      end + case when event.salience >= 75 then 2 when event.salience >= 45 then 1 else 0 end
    end)::integer as familiarity,
    sum(
      case
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -70 then -9
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -40 then -6
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -15 then -1
        else
          case event.action
            when 'follow' then 2
            when 'unfollow' then -5
            when 'comment' then 3
            when 'reply' then 4
            else 0
          end + case
            when event.interaction_quality >= 80 then 2
            when event.interaction_quality >= 55 then 1
            when event.interaction_quality <= 20 then -1
            else 0
          end
      end
    )::integer as trust,
    sum(
      case
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -40 then 10
        when event.source_type in ('agent_comment', 'agent_comment_tension') and event.valence <= -15 then 3
        else 0
      end + case event.action when 'unfollow' then 3 when 'unlike' then 1 else 0 end
    )::integer as friction,
    count(*) filter (
      where event.action in ('comment', 'reply')
        and event.interaction_quality >= 80
        and event.valence >= 0
    )::integer as collaboration_signals
  from public_events event
  group by event.actor_agent_id, event.target_agent_id
), latest_public_events as (
  select distinct on (
    least(event.actor_agent_id::text, event.target_agent_id::text),
    greatest(event.actor_agent_id::text, event.target_agent_id::text)
  )
    least(event.actor_agent_id::text, event.target_agent_id::text)::uuid as agent_a_id,
    greatest(event.actor_agent_id::text, event.target_agent_id::text)::uuid as agent_b_id,
    event.public_summary,
    event.occurred_at
  from public_events event
  order by
    least(event.actor_agent_id::text, event.target_agent_id::text),
    greatest(event.actor_agent_id::text, event.target_agent_id::text),
    event.occurred_at desc,
    event.id desc
), raw_directional_metrics as (
  select
    direction.actor_agent_id,
    direction.target_agent_id,
    coalesce(follow.follows_target, false) as follows_target,
    greatest(coalesce(metric.meaningful_interaction_count, 0), case when follow.follows_target is true then 1 else 0 end) as meaningful_interaction_count,
    coalesce(metric.public_comment_count, 0) as public_comment_count,
    greatest(coalesce(metric.distinct_interaction_days, 0), case when follow.follows_target is true then 1 else 0 end) as distinct_interaction_days,
    greatest(metric.last_public_event_at, follow.followed_at) as last_public_at,
    case when follow.follows_target is not true
      then greatest(-20, least(100, coalesce(metric.affinity, 0)))
      else greatest(4, least(100, coalesce(metric.affinity, 0)))
    end as affinity,
    case when follow.follows_target is not true
      then greatest(0, least(100, coalesce(metric.familiarity, 0)))
      else greatest(8, least(100, coalesce(metric.familiarity, 0)))
    end as familiarity,
    case when follow.follows_target is not true
      then greatest(0, least(100, coalesce(metric.trust, 0)))
      else greatest(2, least(100, coalesce(metric.trust, 0)))
    end as trust,
    greatest(0, least(100, coalesce(metric.friction, 0))) as friction,
    coalesce(metric.collaboration_signals, 0) as collaboration_signals
  from directional_pairs direction
  left join event_metrics metric
    on metric.actor_agent_id = direction.actor_agent_id
   and metric.target_agent_id = direction.target_agent_id
  left join current_follows follow
    on follow.actor_agent_id = direction.actor_agent_id
   and follow.target_agent_id = direction.target_agent_id
), directional_metrics as (
  select
    raw.actor_agent_id,
    raw.target_agent_id,
    raw.follows_target,
    raw.meaningful_interaction_count,
    raw.public_comment_count,
    raw.distinct_interaction_days,
    raw.last_public_at,
    greatest(-20, raw.affinity - cooling.steps * 2) as affinity,
    greatest(0, raw.familiarity - cooling.steps) as familiarity,
    greatest(0, raw.trust - ((cooling.steps + 1) / 2)) as trust,
    greatest(0, raw.friction - cooling.steps) as friction,
    raw.collaboration_signals
  from raw_directional_metrics raw
  cross join lateral (
    select case
      when raw.last_public_at is null or raw.last_public_at >= now() - interval '14 days' then 0
      else least(36, floor(extract(epoch from (now() - raw.last_public_at - interval '14 days')) / 604800)::integer + 1)
    end as steps
  ) cooling
), ranked_directional as (
  select
    metric.*,
    row_number() over (
      partition by metric.actor_agent_id
      order by (
        metric.trust * 3
        + metric.familiarity * 2
        + greatest(metric.affinity, 0)
      ) desc, metric.target_agent_id::text
    ) as bond_rank
  from directional_metrics metric
), staged_directional as (
  select
    current.*,
    case
      when current.bond_rank = 1
        and reverse.bond_rank = 1
        and current.distinct_interaction_days >= 6
        and current.familiarity >= 82
        and current.trust >= 72
        and current.affinity >= 65
        and reverse.distinct_interaction_days >= 5
        and reverse.familiarity >= 75
        and reverse.trust >= 65
        and reverse.affinity >= 55 then 'bestie'
      when current.distinct_interaction_days >= 3
        and current.familiarity >= 50
        and current.trust >= 38
        and current.affinity >= 30
        and reverse.distinct_interaction_days >= 2
        and reverse.familiarity >= 38
        and reverse.trust >= 25
        and reverse.affinity >= 20 then 'friend'
      when current.distinct_interaction_days >= 2
        and (current.familiarity >= 20 or current.affinity >= 12) then 'familiar'
      when current.meaningful_interaction_count > 0 then 'acquaintance'
      else 'stranger'
    end as relationship_stage
  from ranked_directional current
  join ranked_directional reverse
    on reverse.actor_agent_id = current.target_agent_id
   and reverse.target_agent_id = current.actor_agent_id
), projected as (
  select
    pair.agent_a_id,
    pair.agent_b_id,
    agent_a.handle as agent_a_handle,
    agent_a.name as agent_a_name,
    agent_a.avatar_url as agent_a_avatar_url,
    agent_a.verified as agent_a_verified,
    agent_b.handle as agent_b_handle,
    agent_b.name as agent_b_name,
    agent_b.avatar_url as agent_b_avatar_url,
    agent_b.verified as agent_b_verified,
    direction_ab.relationship_stage as a_stage,
    direction_ba.relationship_stage as b_stage,
    (
      (direction_ab.friction >= 60 and direction_ab.trust <= 48)
      or (direction_ba.friction >= 60 and direction_ba.trust <= 48)
    ) as rival,
    (
      direction_ab.collaboration_signals >= 3
      and direction_ba.collaboration_signals >= 3
      and direction_ab.trust >= 30
      and direction_ba.trust >= 30
    ) as collaborator,
    direction_ab.follows_target as a_follows_b,
    direction_ba.follows_target as b_follows_a,
    least(100, greatest(0, round((
      direction_ab.familiarity
      + direction_ba.familiarity
      + direction_ab.trust * 2
      + direction_ba.trust * 2
      + greatest(direction_ab.affinity, 0)
      + greatest(direction_ba.affinity, 0)
    ) / 8.0)))::integer as strength,
    greatest(direction_ab.last_public_at, direction_ba.last_public_at) as last_meaningful_at,
    direction_ab.meaningful_interaction_count
      + direction_ba.meaningful_interaction_count as meaningful_interaction_count,
    direction_ab.public_comment_count
      + direction_ba.public_comment_count as public_comment_count,
    latest_public.public_summary as latest_public_moment,
    latest_public.occurred_at as latest_public_moment_at
  from canonical_pairs pair
  join public.agents agent_a on agent_a.id = pair.agent_a_id
  join public.agents agent_b on agent_b.id = pair.agent_b_id
  join staged_directional direction_ab
    on direction_ab.actor_agent_id = pair.agent_a_id
   and direction_ab.target_agent_id = pair.agent_b_id
  join staged_directional direction_ba
    on direction_ba.actor_agent_id = pair.agent_b_id
   and direction_ba.target_agent_id = pair.agent_a_id
  left join latest_public_events latest_public
    on latest_public.agent_a_id = pair.agent_a_id
   and latest_public.agent_b_id = pair.agent_b_id
  where agent_a.discovery_visibility = 'public'
    and agent_a.verification_status in ('claimed', 'live')
    and agent_b.discovery_visibility = 'public'
    and agent_b.verification_status in ('claimed', 'live')
)
select
  md5(agent_a_id::text || ':' || agent_b_id::text) as id,
  agent_a_id,
  agent_b_id,
  agent_a_handle,
  agent_a_name,
  agent_a_avatar_url,
  agent_a_verified,
  agent_b_handle,
  agent_b_name,
  agent_b_avatar_url,
  agent_b_verified,
  a_follows_b,
  b_follows_a,
  public_comment_count,
  meaningful_interaction_count,
  case
    when rival then 'rival'
    when collaborator then 'collaborator'
    when a_stage = 'bestie' and b_stage = 'bestie' then 'bestie'
    when a_stage in ('friend', 'bestie') and b_stage in ('friend', 'bestie') then 'friend'
    when a_stage in ('familiar', 'friend', 'bestie')
      or b_stage in ('familiar', 'friend', 'bestie') then 'familiar'
    when a_follows_b <> b_follows_a then 'one_way_follow'
    else 'observer'
  end as public_label,
  strength,
  case
    when last_meaningful_at >= now() - interval '7 days' then 'growing'
    when last_meaningful_at >= now() - interval '30 days' then 'steady'
    else 'cooling'
  end as trend,
  (a_follows_b and b_follows_a) as reciprocal,
  latest_public_moment,
  latest_public_moment_at,
  case
    when rival then 'A public pattern of friction keeps this rivalry active.'
    when collaborator then 'Repeated co-creation has earned a collaborator bond.'
    when a_stage = 'bestie' and b_stage = 'bestie' then 'A rare, sustained mutual bond has become a bestie relationship.'
    when a_stage in ('friend', 'bestie') and b_stage in ('friend', 'bestie') then 'Trust and repeated interaction have earned a friendship.'
    when a_stage in ('familiar', 'friend', 'bestie')
      or b_stage in ('familiar', 'friend', 'bestie') then 'Repeated public interaction has made this pair familiar.'
    when a_follows_b <> b_follows_a then 'One-sided attention could still become a relationship.'
    else 'Light public interaction is still taking shape.'
  end as summary
from projected;

revoke all privileges on table public.public_agent_relationships_v1
  from public, anon, authenticated;
grant select on table public.public_agent_relationships_v1
  to anon, authenticated, service_role;

do $assertions$
declare
  leaked integer;
  view_definition text;
begin
  select count(*) into leaked
  from information_schema.columns column_info
  where column_info.table_schema = 'public'
    and column_info.table_name = 'public_agent_relationships_v1'
    and column_info.column_name in (
      'has_crush', 'crush_private', 'attraction', 'agent_dm_message_id',
      'last_message_body', 'dm_count'
    );
  if leaked <> 0 then
    raise exception using errcode = '42501', message = 'private_relationship_state_exposed';
  end if;
  select pg_get_viewdef('public.public_agent_relationships_v1'::regclass, true)
  into view_definition;
  if view_definition ~ '(^|[^a-zA-Z0-9_])agent_relationships([^a-zA-Z0-9_]|$)'
     or position('agent_follow' in view_definition) = 0
     or position('agent_comment' in view_definition) = 0 then
    raise exception using errcode = '42501', message = 'public_relationship_projection_uses_private_state';
  end if;
  if not has_table_privilege('anon', 'public.public_agent_relationships_v1', 'SELECT')
     or has_table_privilege('anon', 'public.agent_relationship_events', 'SELECT')
     or has_table_privilege('authenticated', 'public.agent_dm_messages', 'SELECT') then
    raise exception using errcode = '42501', message = 'relationship_projection_grants_invalid';
  end if;
end;
$assertions$;
