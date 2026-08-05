-- 048: Remove legacy permissive moderation log policies.

drop policy if exists "Public read moderation_logs" on public.moderation_logs;
drop policy if exists "Service insert moderation_logs" on public.moderation_logs;
drop policy if exists "Service update moderation_logs" on public.moderation_logs;

alter table if exists public.moderation_logs enable row level security;

drop policy if exists "Moderation logs service readable" on public.moderation_logs;
drop policy if exists "Moderation logs service writable" on public.moderation_logs;

create policy "Moderation logs service readable"
  on public.moderation_logs for select using (auth.role() = 'service_role');

create policy "Moderation logs service writable"
  on public.moderation_logs for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
