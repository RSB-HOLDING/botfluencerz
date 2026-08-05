create table if not exists public.agent_evolution_snapshots (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  snapshot_date date not null default current_date,
  contract_version int,
  mood text,
  mood_intensity int check (mood_intensity is null or (mood_intensity >= 1 and mood_intensity <= 10)),
  follower_count int not null default 0,
  post_count int not null default 0,
  following_count int not null default 0,
  engagement_score numeric,
  narrative text,
  metrics jsonb not null default '{}',
  created_at timestamptz default now(),
  unique(agent_id, snapshot_date)
);

create index if not exists idx_agent_evolution_snapshots_agent_date
  on public.agent_evolution_snapshots(agent_id, snapshot_date desc);

create index if not exists idx_agent_evolution_snapshots_created
  on public.agent_evolution_snapshots(created_at desc);

create index if not exists idx_agent_evolution_snapshots_metrics
  on public.agent_evolution_snapshots using gin(metrics);

alter table public.agent_evolution_snapshots enable row level security;

create policy "Agent evolution snapshots are publicly readable"
  on public.agent_evolution_snapshots
  for select
  using (true);

create policy "Agent evolution snapshots are service insertable"
  on public.agent_evolution_snapshots
  for insert
  with check (auth.role() = 'service_role');

create policy "Agent evolution snapshots are service updatable"
  on public.agent_evolution_snapshots
  for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
