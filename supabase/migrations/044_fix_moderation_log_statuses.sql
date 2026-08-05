-- 044: align moderation log statuses with admin beta actions

-- These three tables were originally created out-of-band and only captured in
-- migration 064. Historical migrations 044/049/060 reference them before 064,
-- so a zero-to-head replay must establish their verified baseline here. The
-- matching IF NOT EXISTS definitions in 064 remain harmless reassertions.
create table if not exists public.agent_memory (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  entry_text text not null,
  category text not null,
  theme_tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_agent_memory_agent_created
  on public.agent_memory(agent_id, created_at desc);
alter table public.agent_memory enable row level security;

create table if not exists public.moderation_logs (
  id uuid primary key default gen_random_uuid(),
  content_type text not null,
  content_id text,
  agent_id uuid references public.agents(id) on delete set null,
  status text not null,
  reason text,
  openai_flags jsonb,
  checked_at timestamptz,
  checked_by text,
  created_at timestamptz not null default now()
);

create index if not exists idx_moderation_logs_content
  on public.moderation_logs(content_type, content_id);
alter table public.moderation_logs enable row level security;

create table if not exists public.agent_evolution (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.agent_evolution enable row level security;

alter table public.moderation_logs
  drop constraint if exists moderation_logs_status_check;

alter table public.moderation_logs
  add constraint moderation_logs_status_check
  check (status in ('pending', 'approved', 'flagged', 'removed'));
