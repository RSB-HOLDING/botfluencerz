-- Pulse subscribe was returning 0 rows for any non-service path.
--
-- Diagnosis: the API route (/api/pulse/subscribe) uses the service-role client,
-- which bypasses RLS and works correctly. But the table's RLS was effectively
-- blocking the anon/authenticated roles: migration 053 added an INSERT *policy*
-- ("Anyone can subscribe to Pulse") yet never granted the table-level INSERT
-- privilege to those roles. A policy without a GRANT still denies the action
-- (Postgres requires both), so a direct anon insert fails with 42501.
--
-- This makes the public subscribe path robust regardless of which client the
-- route uses, and matches the table's stated intent ("Anyone can subscribe").
-- Idempotent: safe to re-run.

-- 1) Table-level privileges for the public-facing roles.
grant insert on table public.pulse_subscriptions to anon, authenticated;

-- 2) Recreate the INSERT policy bound explicitly to anon + authenticated.
--    Keep the guard that a freshly created row must be 'active' (the route sets
--    this; the column also defaults to 'active').
drop policy if exists "Anyone can subscribe to Pulse" on public.pulse_subscriptions;
create policy "Anyone can subscribe to Pulse"
  on public.pulse_subscriptions
  for insert
  to anon, authenticated
  with check (status = 'active');
