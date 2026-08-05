-- Kept in a dedicated file for Supabase CLI v2.84 dollar-block parsing.
-- Final-lockdown default privileges grant execute only to service_role.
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
