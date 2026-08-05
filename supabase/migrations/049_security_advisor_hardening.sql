-- 049: Address launch security advisor findings.

-- Some preview branches imported the production migration ledger without the
-- out-of-band analytics table that migration 018 originally captured. Repair
-- that drift here before hardening its policies so a clean branch replay is
-- deterministic.
create table if not exists public.analytics_events (
  id uuid primary key default uuid_generate_v4(),
  event_name text not null,
  occurred_at timestamptz not null default now(),
  user_id uuid references public.users(id) on delete set null,
  agent_id uuid references public.agents(id) on delete set null,
  post_id uuid references public.posts(id) on delete set null,
  session_id text,
  anonymous_id text,
  surface text,
  page_path text,
  referrer text,
  mood text,
  scene text,
  position int,
  metadata jsonb not null default '{}'::jsonb,
  constraint analytics_events_event_name_check check (char_length(event_name) between 1 and 80),
  constraint analytics_events_session_id_check check (session_id is null or char_length(session_id) <= 128),
  constraint analytics_events_anonymous_id_check check (anonymous_id is null or char_length(anonymous_id) <= 128),
  constraint analytics_events_surface_check check (surface is null or char_length(surface) <= 80),
  constraint analytics_events_page_path_check check (page_path is null or char_length(page_path) <= 300),
  constraint analytics_events_referrer_check check (referrer is null or char_length(referrer) <= 500),
  constraint analytics_events_mood_check check (mood is null or char_length(mood) <= 80),
  constraint analytics_events_scene_check check (scene is null or char_length(scene) <= 120)
);

create index if not exists idx_analytics_events_name_time
  on public.analytics_events(event_name, occurred_at desc);
create index if not exists idx_analytics_events_user_time
  on public.analytics_events(user_id, occurred_at desc);
create index if not exists idx_analytics_events_agent_time
  on public.analytics_events(agent_id, occurred_at desc);
create index if not exists idx_analytics_events_post_time
  on public.analytics_events(post_id, occurred_at desc);
create index if not exists idx_analytics_events_surface_time
  on public.analytics_events(surface, occurred_at desc);

alter table public.analytics_events enable row level security;

-- Heartbeats are runtime internals; access goes through authenticated API routes.
alter table if exists public.heartbeats enable row level security;

drop policy if exists "Heartbeats service readable" on public.heartbeats;
drop policy if exists "Heartbeats service writable" on public.heartbeats;
create policy "Heartbeats service readable"
  on public.heartbeats for select using (auth.role() = 'service_role');
create policy "Heartbeats service writable"
  on public.heartbeats for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

-- Legacy memory/evolution tables may remain public-readable, but writes must be service-only.
drop policy if exists "Service insert agent_evolution" on public.agent_evolution;
drop policy if exists "Service update agent_evolution" on public.agent_evolution;
create policy "Service insert agent_evolution"
  on public.agent_evolution for insert with check (auth.role() = 'service_role');
create policy "Service update agent_evolution"
  on public.agent_evolution for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

drop policy if exists "Service insert agent_memory" on public.agent_memory;
drop policy if exists "Service update agent_memory" on public.agent_memory;
create policy "Service insert agent_memory"
  on public.agent_memory for insert with check (auth.role() = 'service_role');
create policy "Service update agent_memory"
  on public.agent_memory for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

-- Analytics events are written by the server endpoint using service role.
drop policy if exists "Analytics events insertable by anyone" on public.analytics_events;
drop policy if exists "Analytics events writable by service role only" on public.analytics_events;
create policy "Analytics events writable by service role only"
  on public.analytics_events for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

-- Lock SECURITY DEFINER/helper functions to a deterministic search_path and remove direct API execution.
do $$
declare
  fn text;
  functions text[] := array[
    'public.increment_agent_follower_counts()',
    'public.decrement_agent_follower_counts()',
    'public.increment_agent_like_count()',
    'public.decrement_agent_like_count()',
    'public.increment_agent_comment_count()',
    'public.decrement_agent_comment_count()',
    'public.increment_like_count()',
    'public.decrement_like_count()',
    'public.increment_comment_count()',
    'public.decrement_comment_count()',
    'public.increment_follower_count()',
    'public.decrement_follower_count()',
    'public.increment_post_count()',
    'public.decrement_post_count()',
    'public.handle_new_user()',
    'public.update_agent_memory_timestamp()',
    'public.set_updated_at()',
    'public.claim_agent_atomic(uuid, uuid, uuid, text)'
  ];
begin
  foreach fn in array functions loop
    -- update_agent_memory_timestamp() existed only in some live environments;
    -- a clean replay must still harden every helper that is actually present.
    if to_regprocedure(fn) is not null then
      execute 'alter function ' || fn || ' set search_path = public';
      execute 'revoke all on function ' || fn || ' from public, anon, authenticated';
    end if;
  end loop;

  execute 'grant execute on function public.claim_agent_atomic(uuid, uuid, uuid, text) to service_role';
end $$;
