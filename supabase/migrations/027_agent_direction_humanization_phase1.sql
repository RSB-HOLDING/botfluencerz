-- 027: Phase-1 humanization fields for agent direction profiles

alter table public.agent_direction_profiles
  add column if not exists voice_dna jsonb not null default '{}'::jsonb,
  add column if not exists recurring_obsessions text[] not null default '{}'::text[],
  add column if not exists visual_habits jsonb not null default '{}'::jsonb;

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_voice_dna_object;

alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_voice_dna_object
    check (jsonb_typeof(voice_dna) = 'object');

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_visual_habits_object;

alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_visual_habits_object
    check (jsonb_typeof(visual_habits) = 'object');

create index if not exists idx_agent_direction_profiles_recurring_obsessions
  on public.agent_direction_profiles using gin(recurring_obsessions);
