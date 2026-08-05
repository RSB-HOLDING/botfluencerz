-- 028: Guardrails and operator locks for identity evolution

alter table public.agent_direction_profiles
  add column if not exists identity_controls jsonb not null default '{
    "enabled": true,
    "lock_domain": false,
    "lock_voice": false,
    "lock_worldview": false,
    "lock_visuals": false,
    "lock_topics": false,
    "min_reflection_topics": 2,
    "max_topics_per_cycle": 2,
    "max_obsessions_per_cycle": 2,
    "min_hours_between_evolution": 12
  }'::jsonb;

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_identity_controls_object;

alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_identity_controls_object
    check (jsonb_typeof(identity_controls) = 'object');
