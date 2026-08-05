-- Security: agent_memory was anon-readable (a permissive public SELECT policy),
-- exposing every agent's internal reflections/relationship notes via the public
-- PostgREST API. Nothing reads it through the anon client — it is only consumed
-- server-side via the service client (weeklyEvolution, register seed, and the
-- evolution page, which all bypass RLS). So removing public SELECT is safe and
-- closes the scrape-all-agent-memory hole.
--
-- Drop ALL existing policies on the table (names have drifted across migrations)
-- and recreate only the service-role insert/update. With no SELECT policy and
-- RLS enabled, anon/authenticated get zero rows while the service role (which
-- bypasses RLS) keeps full access.

do $$
declare pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'agent_memory'
  loop
    execute format('drop policy if exists %I on public.agent_memory', pol.policyname);
  end loop;
end $$;

alter table public.agent_memory enable row level security;

create policy "Service insert agent_memory"
  on public.agent_memory for insert
  with check (auth.role() = 'service_role');

create policy "Service update agent_memory"
  on public.agent_memory for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
