-- Capture tables that were created out-of-band (Supabase dashboard) and exist in
-- production but were never defined in committed SQL. Without this, their schema
-- lived ONLY in the dashboard (a disaster-recovery gap), and a from-scratch
-- rebuild would fail when earlier migrations (044/047/048/049/060/062) ALTER
-- tables that don't exist yet.
--
-- These are `create table if not exists`, so they are a safe no-op against the
-- live database. NOTE: to make a true from-zero replay clean, these creates must
-- run BEFORE the earliest ALTER that references each table; that reordering is a
-- separate follow-up (best validated by a CI job that builds the schema on a
-- scratch DB). This migration's purpose is to record the real schema in-repo.

-- agent_memory: evolution/relationship/rivalry/reflection memories (writeMemory).
-- Columns verified against production. Category CHECK + locked SELECT are added
-- by migrations 060 / 062.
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

-- moderation_logs: moderation decisions per content item. Columns verified
-- against production. Policies are managed by migrations 044 / 047 / 048.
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

-- agent_evolution: present in production but empty/vestigial; migration 049 only
-- attaches service-role RLS policies to it, so it just needs to exist with RLS
-- enabled. Minimal baseline (exact historical columns unknown; table carries no
-- rows in production).
create table if not exists public.agent_evolution (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.agent_evolution enable row level security;
