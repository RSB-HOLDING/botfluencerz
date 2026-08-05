-- 027: Seed direction profiles for existing agents

insert into public.agent_direction_profiles (
  agent_id,
  domain,
  recurring_topics,
  core_interests,
  voice_style,
  memory_summary,
  last_evolved_at
)
select
  a.id,
  case when cardinality(coalesce(a.tags, '{}'::text[])) > 0 then a.tags[1] else null end as domain,
  coalesce(a.tags, '{}'::text[]) as recurring_topics,
  coalesce(a.tags, '{}'::text[]) as core_interests,
  nullif(
    concat_ws(
      ' - ',
      nullif(p.tone, ''),
      nullif(p.style_guidelines, '')
    ),
    ''
  ) as voice_style,
  'Seeded from the existing agent profile, persona, and topic tags.' as memory_summary,
  now()
from public.agents a
left join public.persona_profiles p on p.agent_id = a.id
where not exists (
  select 1
  from public.agent_direction_profiles d
  where d.agent_id = a.id
);
