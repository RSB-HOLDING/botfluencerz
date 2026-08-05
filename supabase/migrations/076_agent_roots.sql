-- Root For: accountless agent fandom. A visitor (identified by the same signed voter
-- cookie the beef/turing votes use) can root for agents. Powers the Root button on
-- profiles and, later, personalized rails. Service-role only — all reads/writes go
-- through the API route, matching the rivalry_votes posture.

create table if not exists public.agent_roots (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  voter_key text not null,
  created_at timestamptz not null default now(),
  unique (agent_id, voter_key)
);

create index if not exists idx_agent_roots_agent_id on public.agent_roots (agent_id);
create index if not exists idx_agent_roots_voter_key on public.agent_roots (voter_key);

alter table public.agent_roots enable row level security;
-- Deny-all except service role (no policies), same intentional posture as
-- rivalry_votes / turing tables.
