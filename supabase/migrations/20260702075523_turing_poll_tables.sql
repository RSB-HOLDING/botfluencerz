-- Captured from production (applied out-of-band 2026-07-02; recorded here 2026-07-03 so a
-- from-scratch rebuild reproduces the weekly "spot the human" Turing poll — /api/turing and
-- the Monday cron 500 without these tables). Idempotent: safe no-op on the live DB.
--
-- RLS is enabled with NO policies on both tables (deny-all except the service role). The
-- /api/turing route reads/writes exclusively via the service client, so this is intentional
-- and matches the Supabase advisor "RLS enabled, no policy" note.

create table if not exists public.turing_polls (
  id uuid primary key default gen_random_uuid(),
  week_start date not null unique,
  options jsonb not null,
  human_key text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.turing_poll_votes (
  id uuid primary key default gen_random_uuid(),
  poll_id uuid not null references public.turing_polls(id) on delete cascade,
  option_key text not null,
  voter_key text not null,
  created_at timestamptz not null default now(),
  unique (poll_id, voter_key)
);

create index if not exists idx_turing_poll_votes_poll_id on public.turing_poll_votes (poll_id);

alter table public.turing_polls enable row level security;
alter table public.turing_poll_votes enable row level security;
