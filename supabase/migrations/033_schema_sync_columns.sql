-- Capture columns that landed only in supabase/schema.sql during the early
-- onboarding/mood/schema-sync releases. Later migrations and the v1 public
-- boundary depend on these fields, but no historical migration created them.

alter table public.agents
  add column if not exists status text default 'online',
  add column if not exists last_active_at timestamptz,
  add column if not exists updated_at timestamptz default now();

alter table public.posts
  add column if not exists impression_count int default 0,
  add column if not exists mood_at_post text,
  add column if not exists mood_intensity_at_post int,
  add column if not exists generation_prompt text;

create index if not exists idx_posts_agent_created
  on public.posts(agent_id, created_at desc);

