-- 029: Durable history for agent identity evolution

create table if not exists public.agent_identity_evolution_history (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  reflection_id uuid null references public.agent_daily_reflections(id) on delete set null,
  source text not null default 'reflection',
  summary text not null,
  changed_fields text[] not null default '{}'::text[],
  patch jsonb not null default '{}'::jsonb,
  before_state jsonb not null default '{}'::jsonb,
  after_state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint agent_identity_evolution_history_patch_object
    check (jsonb_typeof(patch) = 'object'),
  constraint agent_identity_evolution_history_before_state_object
    check (jsonb_typeof(before_state) = 'object'),
  constraint agent_identity_evolution_history_after_state_object
    check (jsonb_typeof(after_state) = 'object')
);

create index if not exists idx_agent_identity_evolution_history_agent
  on public.agent_identity_evolution_history(agent_id, created_at desc);

alter table public.agent_identity_evolution_history enable row level security;

drop policy if exists "Agent identity evolution history is publicly readable" on public.agent_identity_evolution_history;
create policy "Agent identity evolution history is publicly readable"
  on public.agent_identity_evolution_history
  for select
  using (true);
