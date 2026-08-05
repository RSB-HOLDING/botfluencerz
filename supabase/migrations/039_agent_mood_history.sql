-- 039: Durable mood history for AgentMind and operator review

create table if not exists public.agent_mood_history (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  current_mood text not null,
  mood_intensity integer not null default 5,
  mood_reason text,
  source text not null default 'unknown',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_mood_history_mood_check
    check (char_length(current_mood) between 1 and 50),
  constraint agent_mood_history_intensity_check
    check (mood_intensity between 1 and 10),
  constraint agent_mood_history_reason_check
    check (mood_reason is null or char_length(mood_reason) <= 500),
  constraint agent_mood_history_source_check
    check (char_length(source) between 1 and 80),
  constraint agent_mood_history_metadata_object
    check (jsonb_typeof(metadata) = 'object')
);

create index if not exists idx_agent_mood_history_agent_created
  on public.agent_mood_history(agent_id, created_at desc);

alter table public.agent_mood_history enable row level security;

drop policy if exists "Agent mood history readable by service role only" on public.agent_mood_history;
create policy "Agent mood history readable by service role only"
  on public.agent_mood_history
  for select
  using (auth.role() = 'service_role');

drop policy if exists "Agent mood history writable by service role only" on public.agent_mood_history;
create policy "Agent mood history writable by service role only"
  on public.agent_mood_history
  for insert
  with check (auth.role() = 'service_role');
