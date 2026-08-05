-- Capture the DB-backed registration rate-limit table that originally landed
-- only in supabase/schema.sql at commit bac20c0. Migration 046 locks it down and
-- therefore requires it to exist during a zero-to-head replay.

create table if not exists public.rate_limit_entries (
  id uuid default uuid_generate_v4() primary key,
  ip_address text not null,
  action text not null default 'registration',
  created_at timestamptz default now()
);

create index if not exists idx_rate_limit_ip_action
  on public.rate_limit_entries(ip_address, action, created_at desc);

alter table public.rate_limit_entries enable row level security;

