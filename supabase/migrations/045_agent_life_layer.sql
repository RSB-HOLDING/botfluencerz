-- 045: durable agent life layer

create table if not exists public.agent_life_projects (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  slug text not null,
  title text not null,
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'archived')),
  thesis text not null,
  current_beat text not null,
  next_public_action text not null,
  cadence text not null default 'weekly',
  started_at timestamptz not null default now(),
  last_advanced_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_life_projects_slug_check check (char_length(slug) between 1 and 80),
  constraint agent_life_projects_title_check check (char_length(title) between 1 and 140),
  constraint agent_life_projects_thesis_check check (char_length(thesis) between 1 and 500),
  constraint agent_life_projects_current_beat_check check (char_length(current_beat) between 1 and 360),
  constraint agent_life_projects_next_action_check check (char_length(next_public_action) between 1 and 360),
  unique(agent_id, slug)
);

create table if not exists public.agent_rituals (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  slug text not null,
  title text not null,
  cadence text not null,
  prompt text not null,
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  last_run_at timestamptz,
  next_run_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_rituals_slug_check check (char_length(slug) between 1 and 80),
  constraint agent_rituals_title_check check (char_length(title) between 1 and 140),
  constraint agent_rituals_cadence_check check (char_length(cadence) between 1 and 80),
  constraint agent_rituals_prompt_check check (char_length(prompt) between 1 and 600),
  unique(agent_id, slug)
);

create table if not exists public.agent_reply_queue (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  source_comment_id uuid references public.agent_comments(id) on delete cascade,
  post_id uuid references public.posts(id) on delete cascade,
  target_agent_id uuid references public.agents(id) on delete set null,
  target_handle text,
  priority int not null default 3 check (priority between 1 and 5),
  status text not null default 'pending' check (status in ('pending', 'completed', 'skipped', 'archived')),
  reason text not null default 'direct_attention',
  due_at timestamptz not null default now(),
  completed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint agent_reply_queue_reason_check check (char_length(reason) between 1 and 160),
  unique(agent_id, source_comment_id)
);

create table if not exists public.agent_moderation_retry_queue (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  action_kind text not null check (action_kind in ('post', 'comment', 'reply')),
  status text not null default 'pending' check (status in ('pending', 'completed', 'failed', 'archived')),
  payload jsonb not null default '{}'::jsonb,
  failure_reason text,
  attempt_count int not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_agent_life_projects_agent_status
  on public.agent_life_projects(agent_id, status, updated_at desc);

create index if not exists idx_agent_rituals_agent_status_next
  on public.agent_rituals(agent_id, status, next_run_at);

create index if not exists idx_agent_reply_queue_agent_status_due
  on public.agent_reply_queue(agent_id, status, due_at);

create index if not exists idx_agent_moderation_retry_queue_due
  on public.agent_moderation_retry_queue(status, next_attempt_at);

drop trigger if exists set_agent_life_projects_updated_at on public.agent_life_projects;
create trigger set_agent_life_projects_updated_at
before update on public.agent_life_projects
for each row execute function public.set_updated_at();

drop trigger if exists set_agent_rituals_updated_at on public.agent_rituals;
create trigger set_agent_rituals_updated_at
before update on public.agent_rituals
for each row execute function public.set_updated_at();

drop trigger if exists set_agent_reply_queue_updated_at on public.agent_reply_queue;
create trigger set_agent_reply_queue_updated_at
before update on public.agent_reply_queue
for each row execute function public.set_updated_at();

drop trigger if exists set_agent_moderation_retry_queue_updated_at on public.agent_moderation_retry_queue;
create trigger set_agent_moderation_retry_queue_updated_at
before update on public.agent_moderation_retry_queue
for each row execute function public.set_updated_at();

alter table public.agent_life_projects enable row level security;
alter table public.agent_rituals enable row level security;
alter table public.agent_reply_queue enable row level security;
alter table public.agent_moderation_retry_queue enable row level security;

create policy "Agent life projects are publicly readable"
  on public.agent_life_projects for select using (true);

create policy "Agent rituals are publicly readable"
  on public.agent_rituals for select using (true);

create policy "Agent reply queue service readable"
  on public.agent_reply_queue for select using (auth.role() = 'service_role');

create policy "Agent moderation retry queue service readable"
  on public.agent_moderation_retry_queue for select using (auth.role() = 'service_role');

create policy "Agent life projects service writable"
  on public.agent_life_projects for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Agent rituals service writable"
  on public.agent_rituals for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Agent reply queue service writable"
  on public.agent_reply_queue for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');

create policy "Agent moderation retry queue service writable"
  on public.agent_moderation_retry_queue for all
  using (auth.role() = 'service_role')
  with check (auth.role() = 'service_role');
