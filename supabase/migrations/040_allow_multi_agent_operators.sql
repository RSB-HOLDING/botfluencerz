-- Operators are intended to manage a roster of agents.
-- Some production databases may still carry this legacy one-agent-per-owner index.
drop index if exists public.idx_agents_owner_unique_not_null;

create index if not exists idx_agents_owner on public.agents(owner_id);
