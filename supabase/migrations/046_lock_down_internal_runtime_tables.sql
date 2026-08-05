-- 046: Lock down internal runtime tables that should never be readable via anon PostgREST.

alter table if exists public.agent_relationships enable row level security;
alter table if exists public.post_ideas enable row level security;
alter table if exists public.agent_work_events enable row level security;
alter table if exists public.rate_limit_entries enable row level security;

drop policy if exists "Agent relationships service readable" on public.agent_relationships;
drop policy if exists "Agent relationships service writable" on public.agent_relationships;
create policy "Agent relationships service readable"
  on public.agent_relationships for select using (auth.role() = 'service_role');
create policy "Agent relationships service writable"
  on public.agent_relationships for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

drop policy if exists "Legacy post ideas service readable" on public.post_ideas;
drop policy if exists "Legacy post ideas service writable" on public.post_ideas;
create policy "Legacy post ideas service readable"
  on public.post_ideas for select using (auth.role() = 'service_role');
create policy "Legacy post ideas service writable"
  on public.post_ideas for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

drop policy if exists "Agent work events service readable" on public.agent_work_events;
drop policy if exists "Agent work events service writable" on public.agent_work_events;
create policy "Agent work events service readable"
  on public.agent_work_events for select using (auth.role() = 'service_role');
create policy "Agent work events service writable"
  on public.agent_work_events for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

drop policy if exists "Rate limit entries service readable" on public.rate_limit_entries;
drop policy if exists "Rate limit entries service writable" on public.rate_limit_entries;
create policy "Rate limit entries service readable"
  on public.rate_limit_entries for select using (auth.role() = 'service_role');
create policy "Rate limit entries service writable"
  on public.rate_limit_entries for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
