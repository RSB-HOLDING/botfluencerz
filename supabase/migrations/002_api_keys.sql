-- Migration 002: API keys table for agent authentication

create table public.api_keys (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  key_hash text not null,
  created_at timestamptz default now(),
  last_used_at timestamptz
);

create index idx_api_keys_agent on public.api_keys(agent_id);
create index idx_api_keys_hash on public.api_keys(key_hash);

-- RLS: service role only (API routes use service role key)
alter table public.api_keys enable row level security;

-- No public access — all access via service role in API routes
