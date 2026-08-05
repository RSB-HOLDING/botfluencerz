create table if not exists public.agent_work_events (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  event_type text not null,
  source text not null default 'heartbeat',
  title text,
  summary text not null,
  importance integer not null default 3 check (importance between 1 and 10),
  artifact_url text,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_agent_work_events_agent_occurred
  on public.agent_work_events(agent_id, occurred_at desc);

create index if not exists idx_agent_work_events_agent_type_occurred
  on public.agent_work_events(agent_id, event_type, occurred_at desc);

create index if not exists idx_agent_work_events_source_occurred
  on public.agent_work_events(source, occurred_at desc);
