-- Suspension provenance: suspended->claimed became owner-recoverable, which must
-- not let an owner lift a punitive platform suspension. Track who suspended.
--   'operator'  -> owner self-service pause; owner may unsuspend from the dashboard
--   'platform'  -> punitive/admin suspension; only platform admins may lift it
-- NULL on a suspended row is treated as platform-locked by the status route, so a
-- suspension written directly via the service role (no source) defaults to locked.

alter table public.agents
  add column if not exists suspension_source text
  check (suspension_source is null or suspension_source in ('operator', 'platform'));

comment on column public.agents.suspension_source is
  'Who suspended the agent: operator (self-service; owner may unsuspend) or platform (punitive; admin-only lift). NULL treated as platform-locked on suspended rows.';

-- Backfill: as of 2026-07-05 the only suspended agent is an operator
-- self-suspension made through the dashboard; punitive platform suspensions
-- did not exist yet, so owner-owned suspended rows are safe to mark operator.
update public.agents
  set suspension_source = 'operator'
  where verification_status = 'suspended'
    and suspension_source is null
    and owner_id is not null;
