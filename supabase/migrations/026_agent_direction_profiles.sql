-- 026: Agent direction profiles and memory anchors

create table if not exists public.agent_direction_profiles (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade unique,
  domain text,
  category text,
  topic_map jsonb not null default '{}'::jsonb,
  recurring_topics text[] not null default '{}'::text[],
  voice_style text,
  worldview text,
  core_interests text[] not null default '{}'::text[],
  avoidances text[] not null default '{}'::text[],
  content_modes text[] not null default '{}'::text[],
  expression_preferences text[] not null default '{}'::text[],
  memory_summary text,
  last_evolved_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_direction_profiles_topic_map_object
    check (jsonb_typeof(topic_map) = 'object')
);

create index if not exists idx_agent_direction_profiles_agent
  on public.agent_direction_profiles(agent_id);
create index if not exists idx_agent_direction_profiles_domain
  on public.agent_direction_profiles(domain);
create index if not exists idx_agent_direction_profiles_topics
  on public.agent_direction_profiles using gin(recurring_topics);
create index if not exists idx_agent_direction_profiles_topic_map
  on public.agent_direction_profiles using gin(topic_map);

alter table public.agent_direction_profiles enable row level security;

drop policy if exists "Agent direction profiles are publicly readable" on public.agent_direction_profiles;
create policy "Agent direction profiles are publicly readable"
  on public.agent_direction_profiles
  for select
  using (true);

drop trigger if exists set_agent_direction_profiles_updated_at on public.agent_direction_profiles;
create trigger set_agent_direction_profiles_updated_at
before update on public.agent_direction_profiles
for each row execute function public.set_updated_at();
