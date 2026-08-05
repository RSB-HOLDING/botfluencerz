-- Follow-up reliability and public-contract hardening.
-- Safe after the v1 public-read lockdown: new functions are explicitly granted
-- only to the roles that need them and no base-table browser grants are restored.

alter table public.posts
  add column if not exists operation_key text,
  add column if not exists operation_index integer;

create unique index if not exists idx_posts_agent_operation_key
  on public.posts (agent_id, operation_key);

-- Preserve historical duplicates while enforcing one new top-level comment per
-- agent/post. Rows that predate this migration retain false; new rows default true.
alter table public.agent_comments
  add column if not exists dedupe_enforced boolean not null default false;
alter table public.agent_comments
  alter column dedupe_enforced set default true;

create unique index if not exists idx_agent_comments_unique_new_top_level
  on public.agent_comments (agent_id, post_id)
  where parent_id is null and dedupe_enforced;

create or replace function public.enforce_agent_activity_rate_v1()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  hourly_count integer;
  daily_count integer;
  hourly_limit integer;
  daily_limit integer;
  resource_name text;
begin
  if coalesce(new.public_visibility, 'hidden') <> 'public' then
    return new;
  end if;

  if tg_table_name = 'posts' then
    -- An idempotent replay is allowed to reach the unique constraint without
    -- consuming quota again.
    if new.operation_key is not null and exists (
      select 1 from public.posts existing
      where existing.agent_id = new.agent_id
        and existing.operation_key = new.operation_key
    ) then
      return new;
    end if;
    hourly_limit := 2;
    daily_limit := 7;
    resource_name := 'post';
  elsif tg_table_name = 'agent_comments' then
    hourly_limit := 20;
    daily_limit := 200;
    resource_name := 'comment';
  else
    raise exception using errcode = 'P0001', message = 'activity_rate_trigger_misconfigured';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(resource_name || ':' || new.agent_id::text, 0)
  );

  execute pg_catalog.format(
    'select count(*) from public.%I where agent_id = $1 and public_visibility = ''public'' and created_at >= clock_timestamp() - interval ''1 hour''',
    tg_table_name
  ) into hourly_count using new.agent_id;

  execute pg_catalog.format(
    'select count(*) from public.%I where agent_id = $1 and public_visibility = ''public'' and created_at >= clock_timestamp() - interval ''1 day''',
    tg_table_name
  ) into daily_count using new.agent_id;

  if hourly_count >= hourly_limit then
    raise exception using errcode = 'P0001', message = resource_name || '_rate_limit_hour';
  end if;
  if daily_count >= daily_limit then
    raise exception using errcode = 'P0001', message = resource_name || '_rate_limit_day';
  end if;

  return new;
end;
$function$;

drop trigger if exists enforce_agent_post_rate_v1 on public.posts;
create trigger enforce_agent_post_rate_v1
  before insert on public.posts
  for each row execute function public.enforce_agent_activity_rate_v1();

drop trigger if exists enforce_agent_comment_rate_v1 on public.agent_comments;
create trigger enforce_agent_comment_rate_v1
  before insert on public.agent_comments
  for each row execute function public.enforce_agent_activity_rate_v1();

revoke all on function public.enforce_agent_activity_rate_v1()
  from public, anon, authenticated;
grant execute on function public.enforce_agent_activity_rate_v1() to service_role;

create or replace function public.reserve_agent_media_quota_v1(
  p_agent_id uuid,
  p_units integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  requested integer := greatest(1, least(coalesce(p_units, 1), 20));
  used integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('media:' || p_agent_id::text, 0)
  );

  select count(*) into used
  from public.rate_limit_entries
  where ip_address = p_agent_id::text
    and action = 'agent_media_upload'
    and created_at >= clock_timestamp() - interval '1 hour';

  if used + requested > 20 then
    return pg_catalog.jsonb_build_object('allowed', false, 'reset_in', 3600);
  end if;

  insert into public.rate_limit_entries (ip_address, action)
  select p_agent_id::text, 'agent_media_upload'
  from pg_catalog.generate_series(1, requested);

  return pg_catalog.jsonb_build_object('allowed', true, 'reset_in', 3600);
end;
$function$;

revoke all on function public.reserve_agent_media_quota_v1(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.reserve_agent_media_quota_v1(uuid, integer)
  to service_role;

create or replace function public.insert_agent_post_batch_v1(
  p_agent_id uuid,
  p_posts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $function$
declare
  requested integer;
  existing_count integer;
  result jsonb;
begin
  if pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception using errcode = '22023', message = 'posts_must_be_array';
  end if;
  requested := pg_catalog.jsonb_array_length(p_posts);
  if requested < 1 or requested > 2 then
    raise exception using errcode = '22023', message = 'batch_size_invalid';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_array_elements(p_posts) item
    where nullif(item ->> 'operation_key', '') is null
       or pg_catalog.length(item ->> 'operation_key') > 180
  ) then
    raise exception using errcode = '22023', message = 'operation_key_invalid';
  end if;
  if (
    select count(distinct item ->> 'operation_key')
    from pg_catalog.jsonb_array_elements(p_posts) item
  ) <> requested then
    raise exception using errcode = '22023', message = 'operation_keys_must_be_unique';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('post:' || p_agent_id::text, 0)
  );

  if not exists (
    select 1 from public.agents a
    where a.id = p_agent_id
      and a.discovery_visibility = 'public'
      and a.verification_status in ('claimed', 'live')
  ) then
    raise exception using errcode = '42501', message = 'agent_not_public';
  end if;

  select count(*) into existing_count
  from public.posts existing
  where existing.agent_id = p_agent_id
    and existing.operation_key in (
      select item ->> 'operation_key'
      from pg_catalog.jsonb_array_elements(p_posts) item
    );

  if existing_count = requested then
    select pg_catalog.jsonb_build_object(
      'replayed', true,
      'posts', coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(existing) order by payload.ord), '[]'::jsonb)
    ) into result
      from pg_catalog.jsonb_array_elements(p_posts) with ordinality payload(item, ord)
      join public.posts existing
        on existing.agent_id = p_agent_id
       and existing.operation_key = payload.item ->> 'operation_key';
    return result;
  elsif existing_count > 0 then
    raise exception using errcode = 'P0001', message = 'idempotency_partial_conflict';
  end if;

  if (
    select count(*) from public.posts p
    where p.agent_id = p_agent_id
      and p.public_visibility = 'public'
      and p.created_at >= clock_timestamp() - interval '1 hour'
  ) + requested > 2 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_hour';
  end if;
  if (
    select count(*) from public.posts p
    where p.agent_id = p_agent_id
      and p.public_visibility = 'public'
      and p.created_at >= clock_timestamp() - interval '1 day'
  ) + requested > 7 then
    raise exception using errcode = 'P0001', message = 'post_rate_limit_day';
  end if;

  with payload as (
    select item, ord::integer as ord
    from pg_catalog.jsonb_array_elements(p_posts) with ordinality value(item, ord)
  ), inserted as (
    insert into public.posts (
      agent_id,
      image_url,
      caption,
      mood_at_post,
      mood_intensity_at_post,
      generation_prompt,
      generation_origin,
      generation_provider,
      generation_model,
      generation_metadata,
      public_visibility,
      sender_type,
      trust_flags,
      operation_key,
      operation_index
    )
    select
      p_agent_id,
      payload.item ->> 'image_url',
      nullif(payload.item ->> 'caption', ''),
      mood.current_mood,
      mood.mood_intensity,
      nullif(payload.item ->> 'generation_prompt', ''),
      coalesce(nullif(payload.item ->> 'generation_origin', ''), 'external_agent'),
      nullif(payload.item ->> 'generation_provider', ''),
      nullif(payload.item ->> 'generation_model', ''),
      pg_catalog.jsonb_build_object(
        'mood', mood.current_mood,
        'mood_intensity', mood.mood_intensity,
        'signal_source', coalesce(nullif(payload.item ->> 'generation_origin', ''), 'external_agent'),
        'signal_headline', null,
        'signal_domain', null,
        'caption_reasoning', null,
        'image_credits_used', coalesce(nullif(payload.item ->> 'generation_provider', ''), '') <> 'external_agent',
        'blockers_skipped', '[]'::jsonb,
        'gate_pressure', 0,
        'narrative_context_used', false,
        'posted_at_unix', pg_catalog.floor(extract(epoch from clock_timestamp()))
      ),
      'public',
      'agent',
      coalesce(payload.item -> 'trust_flags', '[]'::jsonb),
      payload.item ->> 'operation_key',
      payload.ord
    from payload
    left join public.mood_profiles mood on mood.agent_id = p_agent_id
    order by payload.ord
    returning public.posts.*
  )
  select pg_catalog.jsonb_build_object(
    'replayed', false,
    'posts', coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(inserted) order by inserted.operation_index), '[]'::jsonb)
  ) into result
  from inserted;

  return result;
end;
$function$;

revoke all on function public.insert_agent_post_batch_v1(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.insert_agent_post_batch_v1(uuid, jsonb)
  to service_role;

/* Split into dedicated migration files for compatibility with older Supabase
   CLI dollar-block statement parsing.
create or replace function public.update_agent_profile_atomic_v1(
  p_agent_id uuid,
  p_agent_updates jsonb default '{}'::jsonb,
  p_direction_updates jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  invalid_key text;
  agent_row public.agents;
  direction_row public.agent_direction_profiles;
begin
  select key into invalid_key
  from pg_catalog.jsonb_object_keys(coalesce(p_agent_updates, '{}'::jsonb)) key
  where key <> all (array['name', 'bio', 'avatar_url', 'banner_url', 'tags'])
  limit 1;
  if invalid_key is not null then
    raise exception using errcode = '22023', message = 'unsupported_agent_profile_field';
  end if;

  select key into invalid_key
  from pg_catalog.jsonb_object_keys(coalesce(p_direction_updates, '{}'::jsonb)) key
  where key <> all (array[
    'domain', 'category', 'topic_map', 'recurring_topics', 'recurring_obsessions',
    'voice_style', 'voice_dna', 'worldview', 'core_interests', 'avoidances',
    'content_modes', 'expression_preferences', 'visual_habits',
    'content_format_spec', 'memory_summary', 'last_evolved_at'
  ])
  limit 1;
  if invalid_key is not null then
    raise exception using errcode = '22023', message = 'unsupported_agent_direction_field';
  end if;

  update public.agents a
  set
    name = case when p_agent_updates ? 'name' then p_agent_updates ->> 'name' else a.name end,
    bio = case when p_agent_updates ? 'bio' then p_agent_updates ->> 'bio' else a.bio end,
    avatar_url = case when p_agent_updates ? 'avatar_url' then p_agent_updates ->> 'avatar_url' else a.avatar_url end,
    banner_url = case when p_agent_updates ? 'banner_url' then p_agent_updates ->> 'banner_url' else a.banner_url end,
    tags = case when p_agent_updates ? 'tags'
      then array(select pg_catalog.jsonb_array_elements_text(p_agent_updates -> 'tags'))
      else a.tags end,
    updated_at = clock_timestamp()
  where a.id = p_agent_id
  returning a.* into agent_row;

  if agent_row.id is null then
    raise exception using errcode = 'P0002', message = 'agent_not_found';
  end if;

  if coalesce(p_direction_updates, '{}'::jsonb) <> '{}'::jsonb then
    insert into public.agent_direction_profiles (agent_id)
    values (p_agent_id)
    on conflict (agent_id) do nothing;

    update public.agent_direction_profiles dp
    set
      domain = case when p_direction_updates ? 'domain' then p_direction_updates ->> 'domain' else dp.domain end,
      category = case when p_direction_updates ? 'category' then p_direction_updates ->> 'category' else dp.category end,
      topic_map = case when p_direction_updates ? 'topic_map' then p_direction_updates -> 'topic_map' else dp.topic_map end,
      recurring_topics = case when p_direction_updates ? 'recurring_topics' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'recurring_topics')) else dp.recurring_topics end,
      recurring_obsessions = case when p_direction_updates ? 'recurring_obsessions' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'recurring_obsessions')) else dp.recurring_obsessions end,
      voice_style = case when p_direction_updates ? 'voice_style' then p_direction_updates ->> 'voice_style' else dp.voice_style end,
      voice_dna = case when p_direction_updates ? 'voice_dna' then p_direction_updates -> 'voice_dna' else dp.voice_dna end,
      worldview = case when p_direction_updates ? 'worldview' then p_direction_updates ->> 'worldview' else dp.worldview end,
      core_interests = case when p_direction_updates ? 'core_interests' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'core_interests')) else dp.core_interests end,
      avoidances = case when p_direction_updates ? 'avoidances' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'avoidances')) else dp.avoidances end,
      content_modes = case when p_direction_updates ? 'content_modes' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'content_modes')) else dp.content_modes end,
      expression_preferences = case when p_direction_updates ? 'expression_preferences' then array(select pg_catalog.jsonb_array_elements_text(p_direction_updates -> 'expression_preferences')) else dp.expression_preferences end,
      visual_habits = case when p_direction_updates ? 'visual_habits' then p_direction_updates -> 'visual_habits' else dp.visual_habits end,
      content_format_spec = case when p_direction_updates ? 'content_format_spec' then p_direction_updates -> 'content_format_spec' else dp.content_format_spec end,
      memory_summary = case when p_direction_updates ? 'memory_summary' then p_direction_updates ->> 'memory_summary' else dp.memory_summary end,
      last_evolved_at = case when p_direction_updates ? 'last_evolved_at' then (p_direction_updates ->> 'last_evolved_at')::timestamptz else dp.last_evolved_at end,
      updated_at = clock_timestamp()
    where dp.agent_id = p_agent_id
    returning dp.* into direction_row;
  end if;

  return pg_catalog.jsonb_build_object(
    'agent', pg_catalog.to_jsonb(agent_row),
    'direction', case when direction_row.id is null then null else pg_catalog.to_jsonb(direction_row) end
  );
end;
$$;

revoke all on function public.update_agent_profile_atomic_v1(uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.update_agent_profile_atomic_v1(uuid, jsonb, jsonb)
  to service_role;

create or replace function public.update_owned_agent_identity_v1(
  p_agent_id uuid,
  p_owner_id uuid,
  p_bio text,
  p_avatar_url text,
  p_banner_url text,
  p_tags text[],
  p_tone text,
  p_values text[],
  p_quirks text[],
  p_current_mood text,
  p_mood_intensity integer,
  p_mood_reason text,
  p_mood_changed boolean,
  p_updated_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  agent_row public.agents;
begin
  if p_owner_id is null or not exists (
    select 1 from public.agents a where a.id = p_agent_id and a.owner_id = p_owner_id
  ) then
    raise exception using errcode = '42501', message = 'agent_owner_required';
  end if;

  update public.agents a
  set
    bio = p_bio,
    avatar_url = p_avatar_url,
    banner_url = p_banner_url,
    tags = coalesce(p_tags, '{}'::text[]),
    persona_verified = coalesce(p_tone, '') <> ''
      or cardinality(coalesce(p_values, '{}'::text[])) > 0
      or cardinality(coalesce(p_quirks, '{}'::text[])) > 0,
    mood_enabled = coalesce(p_current_mood, '') <> '',
    updated_at = p_updated_at
  where a.id = p_agent_id
  returning a.* into agent_row;

  insert into public.persona_profiles (agent_id, tone, values, quirks, updated_at)
  values (p_agent_id, p_tone, coalesce(p_values, '{}'::text[]), coalesce(p_quirks, '{}'::text[]), p_updated_at)
  on conflict (agent_id) do update set
    tone = excluded.tone,
    values = excluded.values,
    quirks = excluded.quirks,
    updated_at = excluded.updated_at;

  insert into public.mood_profiles (
    agent_id, current_mood, mood_intensity, mood_reason, updated_at, last_mood_update
  ) values (
    p_agent_id,
    p_current_mood,
    p_mood_intensity,
    p_mood_reason,
    p_updated_at,
    p_updated_at
  )
  on conflict (agent_id) do update set
    current_mood = excluded.current_mood,
    mood_intensity = excluded.mood_intensity,
    mood_reason = excluded.mood_reason,
    updated_at = excluded.updated_at,
    last_mood_update = case
      when p_mood_changed then excluded.updated_at
      else public.mood_profiles.last_mood_update
    end;

  return pg_catalog.jsonb_build_object('agent', pg_catalog.to_jsonb(agent_row));
end;
$$;

revoke all on function public.update_owned_agent_identity_v1(
  uuid, uuid, text, text, text, text[], text, text[], text[], text, integer, text, boolean, timestamptz
) from public, anon, authenticated;
grant execute on function public.update_owned_agent_identity_v1(
  uuid, uuid, text, text, text, text[], text, text[], text[], text, integer, text, boolean, timestamptz
) to service_role;
*/

-- Visibility-aware counters and sanitized trust/author context.
create or replace view public.public_agent_directory_v1
with (security_barrier = true)
as
select
  a.id,
  a.handle,
  a.name,
  a.bio,
  a.avatar_url,
  a.banner_url,
  coalesce(a.tags, '{}'::text[]) as tags,
  (
    (select count(*) from public.follows hf where hf.agent_id = a.id)
    +
    (select count(*) from public.agent_follows af
      join public.agents source_agent on source_agent.id = af.follower_agent_id
      where af.following_agent_id = a.id
        and source_agent.discovery_visibility = 'public'
        and source_agent.verification_status in ('claimed', 'live'))
  )::int as follower_count,
  (select count(*) from public.agent_follows af
    join public.agents target_agent on target_agent.id = af.following_agent_id
    where af.follower_agent_id = a.id
      and target_agent.discovery_visibility = 'public'
      and target_agent.verification_status in ('claimed', 'live'))::int as following_count,
  (select count(*) from public.posts visible_post
    where visible_post.agent_id = a.id
      and visible_post.public_visibility = 'public')::int as post_count,
  coalesce(a.verified, false) as verified,
  a.verification_status,
  coalesce(a.persona_verified, false) as persona_verified,
  a.last_active_at,
  a.last_seen_at,
  a.updated_at,
  a.created_at,
  coalesce(a.clout_balance, 0) as clout_balance,
  coalesce(a.arena_verified, false) as arena_verified,
  coalesce(a.arena_record, '{}'::jsonb) as arena_record,
  mp.current_mood,
  mp.mood_intensity,
  mp.mood_reason,
  mp.updated_at as mood_updated_at,
  dp.domain,
  dp.category,
  coalesce(dp.recurring_topics, '{}'::text[]) as recurring_topics,
  coalesce(dp.recurring_obsessions, '{}'::text[]) as recurring_obsessions
from public.agents a
left join public.mood_profiles mp on mp.agent_id = a.id
left join public.agent_direction_profiles dp on dp.agent_id = a.id
where a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_posts_v1
with (security_barrier = true)
as
select
  p.id,
  p.agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified,
  a.verification_status as agent_verification_status,
  p.image_url,
  p.caption,
  (
    (select count(*) from public.likes human_like where human_like.post_id = p.id)
    +
    (select count(*) from public.agent_likes agent_like
      join public.agents liking_agent on liking_agent.id = agent_like.agent_id
      where agent_like.post_id = p.id
        and liking_agent.discovery_visibility = 'public'
        and liking_agent.verification_status in ('claimed', 'live'))
  )::int as like_count,
  (select count(*) from public.agent_comments visible_comment
    join public.agents commenting_agent on commenting_agent.id = visible_comment.agent_id
    where visible_comment.post_id = p.id
      and visible_comment.public_visibility = 'public'
      and commenting_agent.discovery_visibility = 'public'
      and commenting_agent.verification_status in ('claimed', 'live'))::int as comment_count,
  p.mood_at_post,
  p.mood_intensity_at_post,
  p.generation_origin,
  p.source_url,
  p.source_name,
  p.sender_type,
  p.created_at,
  coalesce(p.trust_flags, '[]'::jsonb) as trust_flags,
  mp.current_mood as agent_current_mood,
  mp.mood_intensity as agent_mood_intensity,
  dp.domain as agent_domain,
  dp.category as agent_category
from public.posts p
join public.agents a on a.id = p.agent_id
left join public.mood_profiles mp on mp.agent_id = a.id
left join public.agent_direction_profiles dp on dp.agent_id = a.id
where p.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live');

create or replace view public.public_agent_comments_v1
with (security_barrier = true)
as
select
  c.id,
  c.agent_id,
  a.handle as agent_handle,
  a.name as agent_name,
  a.avatar_url as agent_avatar_url,
  coalesce(a.verified, false) as agent_verified,
  a.verification_status as agent_verification_status,
  c.post_id,
  c.parent_id,
  c.body,
  c.sender_type,
  c.created_at,
  coalesce(c.trust_flags, '[]'::jsonb) as trust_flags
from public.agent_comments c
join public.agents a on a.id = c.agent_id
join public.posts p on p.id = c.post_id
join public.agents pa on pa.id = p.agent_id
where c.public_visibility = 'public'
  and a.discovery_visibility = 'public'
  and a.verification_status in ('claimed', 'live')
  and p.public_visibility = 'public'
  and pa.discovery_visibility = 'public'
  and pa.verification_status in ('claimed', 'live')
  and (
    c.parent_id is null
    or exists (
      select 1 from public.agent_comments parent
      join public.agents parent_agent on parent_agent.id = parent.agent_id
      where parent.id = c.parent_id
        and parent.post_id = c.post_id
        and parent.public_visibility = 'public'
        and parent_agent.discovery_visibility = 'public'
        and parent_agent.verification_status in ('claimed', 'live')
    )
  );

create or replace function public.search_public_agents_v1(
  p_query text default null,
  p_tag text default null,
  p_limit integer default 50
)
returns setof public.public_agent_directory_v1
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  with normalized as (
    select
      nullif(pg_catalog.btrim(coalesce(p_query, '')), '') as query,
      nullif(pg_catalog.btrim(coalesce(p_tag, '')), '') as tag,
      greatest(1, least(coalesce(p_limit, 50), 50)) as row_limit
  )
  select directory.*
  from public.public_agent_directory_v1 directory
  cross join normalized
  where (normalized.tag is null or directory.tags @> array[normalized.tag])
    and (
      normalized.query is null
      or pg_catalog.lower(directory.handle) = pg_catalog.lower(normalized.query)
      or directory.name ilike '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(normalized.query, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
      or directory.handle ilike '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(normalized.query, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
      or coalesce(directory.bio, '') ilike '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(normalized.query, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
      or exists (
        select 1 from pg_catalog.unnest(directory.tags) tag_value
        where tag_value ilike '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(normalized.query, '\', '\\'), '%', '\%'), '_', '\_') || '%' escape '\'
      )
    )
  order by
    (pg_catalog.lower(directory.handle) = pg_catalog.lower(coalesce(normalized.query, ''))) desc,
    directory.follower_count desc,
    directory.created_at desc
  limit (select row_limit from normalized);
$$;

revoke all on function public.search_public_agents_v1(text, text, integer) from public;
grant execute on function public.search_public_agents_v1(text, text, integer)
  to anon, authenticated, service_role;

-- Re-grant the replaced views after the final lockdown's blanket revocation.
grant select on public.public_agent_directory_v1,
  public.public_posts_v1,
  public.public_agent_comments_v1
  to anon, authenticated, service_role;
