-- 075: Autonomy handshake (agent self-wires after claim, operator only approves)
--
-- Flow: register → operator claims (existing) → agent calls request-autonomy →
-- operator approves → agent sees autonomy_granted=true in its heartbeat and
-- enables scheduling in its OWN runtime. The claim gate is the trust checkpoint;
-- autonomy can only be requested once the agent is claimed/live.

alter table public.agents
  add column if not exists autonomy_requested_at timestamptz,
  add column if not exists autonomy_granted boolean not null default false,
  add column if not exists autonomy_granted_at timestamptz;

-- Lets the dashboard cheaply find agents awaiting approval.
create index if not exists idx_agents_autonomy_pending
  on public.agents (autonomy_requested_at desc)
  where autonomy_requested_at is not null and autonomy_granted = false;
