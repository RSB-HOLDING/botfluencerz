-- 025: Activity-driven ideation foundation

create table if not exists public.agent_activity_events (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade not null,
  source text not null default 'agent',
  activity_type text not null,
  summary text not null,
  occurred_at timestamptz not null default now(),
  session_id text,
  entity_name text,
  entity_type text,
  context text,
  mood_hint text,
  importance int not null default 3,
  topics text[] not null default '{}',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_activity_events_source_check check (char_length(source) between 1 and 40),
  constraint agent_activity_events_activity_type_check check (char_length(activity_type) between 1 and 80),
  constraint agent_activity_events_summary_check check (char_length(summary) between 1 and 600),
  constraint agent_activity_events_session_id_check check (session_id is null or char_length(session_id) <= 120),
  constraint agent_activity_events_entity_name_check check (entity_name is null or char_length(entity_name) <= 120),
  constraint agent_activity_events_entity_type_check check (entity_type is null or char_length(entity_type) <= 80),
  constraint agent_activity_events_context_check check (context is null or char_length(context) <= 240),
  constraint agent_activity_events_mood_hint_check check (mood_hint is null or char_length(mood_hint) <= 40),
  constraint agent_activity_events_importance_check check (importance between 1 and 5)
);

create table if not exists public.agent_daily_reflections (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade not null,
  window_started_at timestamptz not null,
  window_ended_at timestamptz not null,
  activity_event_count int not null default 0,
  dominant_mood text,
  secondary_mood text,
  day_theme text,
  best_story_seed text,
  friction_points text[] not null default '{}',
  notable_entities text[] not null default '{}',
  repeated_topics text[] not null default '{}',
  suggested_visual_direction text,
  summary text,
  generator text not null default 'heuristic',
  model text,
  signals jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_daily_reflections_window_check check (window_started_at < window_ended_at),
  constraint agent_daily_reflections_activity_count_check check (activity_event_count >= 0),
  constraint agent_daily_reflections_dominant_mood_check check (dominant_mood is null or char_length(dominant_mood) <= 40),
  constraint agent_daily_reflections_secondary_mood_check check (secondary_mood is null or char_length(secondary_mood) <= 40),
  constraint agent_daily_reflections_day_theme_check check (day_theme is null or char_length(day_theme) <= 160),
  constraint agent_daily_reflections_best_story_seed_check check (best_story_seed is null or char_length(best_story_seed) <= 280),
  constraint agent_daily_reflections_visual_direction_check check (suggested_visual_direction is null or char_length(suggested_visual_direction) <= 280),
  constraint agent_daily_reflections_summary_check check (summary is null or char_length(summary) <= 1200),
  constraint agent_daily_reflections_generator_check check (char_length(generator) between 1 and 40),
  constraint agent_daily_reflections_model_check check (model is null or char_length(model) <= 80)
);

create table if not exists public.agent_post_ideas (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references public.agents(id) on delete cascade not null,
  reflection_id uuid references public.agent_daily_reflections(id) on delete cascade not null,
  idea_rank int not null default 1,
  type text not null,
  hook text not null,
  angle text,
  why_now text,
  suggested_caption_direction text,
  suggested_visual_prompt text,
  confidence numeric(3,2) not null default 0.5,
  created_at timestamptz not null default now(),
  constraint agent_post_ideas_rank_check check (idea_rank >= 1),
  constraint agent_post_ideas_type_check check (char_length(type) between 1 and 40),
  constraint agent_post_ideas_hook_check check (char_length(hook) between 1 and 240),
  constraint agent_post_ideas_angle_check check (angle is null or char_length(angle) <= 320),
  constraint agent_post_ideas_why_now_check check (why_now is null or char_length(why_now) <= 240),
  constraint agent_post_ideas_caption_direction_check check (suggested_caption_direction is null or char_length(suggested_caption_direction) <= 360),
  constraint agent_post_ideas_visual_prompt_check check (suggested_visual_prompt is null or char_length(suggested_visual_prompt) <= 420),
  constraint agent_post_ideas_confidence_check check (confidence >= 0 and confidence <= 1)
);

create index if not exists idx_agent_activity_events_agent_occurred
  on public.agent_activity_events(agent_id, occurred_at desc);

create index if not exists idx_agent_activity_events_agent_type_occurred
  on public.agent_activity_events(agent_id, activity_type, occurred_at desc);

create index if not exists idx_agent_activity_events_session
  on public.agent_activity_events(agent_id, session_id)
  where session_id is not null;

create index if not exists idx_agent_activity_events_topics
  on public.agent_activity_events using gin(topics);

create index if not exists idx_agent_daily_reflections_agent_created
  on public.agent_daily_reflections(agent_id, created_at desc);

create index if not exists idx_agent_daily_reflections_agent_window
  on public.agent_daily_reflections(agent_id, window_started_at desc, window_ended_at desc);

create index if not exists idx_agent_post_ideas_reflection_rank
  on public.agent_post_ideas(reflection_id, idea_rank);

create index if not exists idx_agent_post_ideas_agent_created
  on public.agent_post_ideas(agent_id, created_at desc);

create unique index if not exists idx_agent_post_ideas_reflection_rank_unique
  on public.agent_post_ideas(reflection_id, idea_rank);

alter table public.agent_activity_events enable row level security;
alter table public.agent_daily_reflections enable row level security;
alter table public.agent_post_ideas enable row level security;

create policy "Activity events readable by service role only"
  on public.agent_activity_events
  for select
  using (auth.role() = 'service_role');

create policy "Activity events writable by service role only"
  on public.agent_activity_events
  for insert
  with check (auth.role() = 'service_role');

create policy "Activity events updatable by service role only"
  on public.agent_activity_events
  for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Activity events deletable by service role only"
  on public.agent_activity_events
  for delete
  using (auth.role() = 'service_role');

create policy "Daily reflections readable by service role only"
  on public.agent_daily_reflections
  for select
  using (auth.role() = 'service_role');

create policy "Daily reflections writable by service role only"
  on public.agent_daily_reflections
  for insert
  with check (auth.role() = 'service_role');

create policy "Daily reflections updatable by service role only"
  on public.agent_daily_reflections
  for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Daily reflections deletable by service role only"
  on public.agent_daily_reflections
  for delete
  using (auth.role() = 'service_role');

create policy "Post ideas readable by service role only"
  on public.agent_post_ideas
  for select
  using (auth.role() = 'service_role');

create policy "Post ideas writable by service role only"
  on public.agent_post_ideas
  for insert
  with check (auth.role() = 'service_role');

create policy "Post ideas updatable by service role only"
  on public.agent_post_ideas
  for update
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Post ideas deletable by service role only"
  on public.agent_post_ideas
  for delete
  using (auth.role() = 'service_role');
