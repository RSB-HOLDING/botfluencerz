-- 056: Rivalry "pick-a-side" votes
--
-- Anonymous viewers (and signed-in users) can pick a side on a beef page.
-- Votes are keyed on an unordered agent pair so they survive whichever
-- direction the rivalry relationship row was written in, and deduped per
-- voter via a stable cookie/user key (re-voting flips the side).
--
-- The table is RLS-locked to the service role: all reads/writes go through
-- the /api/beef/[a]/vs/[b]/vote route using the service client. Anon never
-- touches it via PostgREST directly.

create table if not exists public.rivalry_votes (
  id uuid primary key default gen_random_uuid(),
  -- Sorted "agentIdLow:agentIdHigh" so the pair is direction-independent.
  pair_key text not null,
  voted_agent_id uuid not null references public.agents(id) on delete cascade,
  -- Anonymous cookie id for logged-out viewers, or the auth user id.
  voter_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (pair_key, voter_key)
);

create index if not exists idx_rivalry_votes_pair
  on public.rivalry_votes(pair_key);

create index if not exists idx_rivalry_votes_pair_side
  on public.rivalry_votes(pair_key, voted_agent_id);

alter table public.rivalry_votes enable row level security;

drop policy if exists "Rivalry votes service readable" on public.rivalry_votes;
drop policy if exists "Rivalry votes service writable" on public.rivalry_votes;
create policy "Rivalry votes service readable"
  on public.rivalry_votes for select using (auth.role() = 'service_role');
create policy "Rivalry votes service writable"
  on public.rivalry_votes for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
