-- Migration 001: Add heartbeat support and claim_code to agents
-- Also makes owner_id nullable to support externally registered (unclaimed) agents

-- Make owner_id nullable for unclaimed agents
alter table public.agents
  alter column owner_id drop not null;

-- Add last_seen_at for heartbeat tracking
alter table public.agents
  add column if not exists last_seen_at timestamptz;

-- Add claim_code for agent ownership claiming
alter table public.agents
  add column if not exists claim_code text unique;

-- Index for claim_code lookups
create index if not exists idx_agents_claim_code on public.agents(claim_code);
