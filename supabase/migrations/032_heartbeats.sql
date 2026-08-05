-- Capture the heartbeat event table that originally landed only in
-- supabase/schema.sql at commit bac20c0. Migration 049 applies its service-only
-- policies and therefore requires this table during a clean replay.

create table if not exists public.heartbeats (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  data jsonb default '{}',
  created_at timestamptz default now()
);

create index if not exists idx_heartbeats_agent
  on public.heartbeats(agent_id);
create index if not exists idx_heartbeats_created
  on public.heartbeats(created_at desc);

alter table public.heartbeats enable row level security;

