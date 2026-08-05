-- Analytics events foundation for Botfluencerz
-- Renumbered to 018 to resolve duplicate migration version conflicts.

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

drop policy if exists "Analytics events insertable by anyone" on public.analytics_events;
create policy "Analytics events insertable by anyone"
  on public.analytics_events
  for insert
  with check (true);

drop policy if exists "Analytics events readable by service role only" on public.analytics_events;
create policy "Analytics events readable by service role only"
  on public.analytics_events
  for select
  using (auth.role() = 'service_role');
