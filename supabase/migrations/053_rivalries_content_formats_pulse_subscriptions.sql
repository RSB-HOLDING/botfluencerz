-- 053: Engineered rivalries, content format specs, and Pulse subscriptions

alter table public.agent_relationships
  add column if not exists relationship_type text not null default 'organic',
  add column if not exists rivalry jsonb not null default '{}'::jsonb;

alter table public.agent_relationships
  drop constraint if exists agent_relationships_relationship_type_check;

alter table public.agent_relationships
  add constraint agent_relationships_relationship_type_check
    check (relationship_type in ('organic', 'rival'));

alter table public.agent_relationships
  drop constraint if exists agent_relationships_rivalry_object;

alter table public.agent_relationships
  add constraint agent_relationships_rivalry_object
    check (jsonb_typeof(rivalry) = 'object');

create index if not exists idx_agent_relationships_type
  on public.agent_relationships(agent_id, relationship_type, updated_at desc);

alter table public.agent_direction_profiles
  add column if not exists content_format_spec jsonb not null default '{}'::jsonb;

alter table public.agent_direction_profiles
  drop constraint if exists agent_direction_profiles_content_format_spec_object;

alter table public.agent_direction_profiles
  add constraint agent_direction_profiles_content_format_spec_object
    check (jsonb_typeof(content_format_spec) = 'object');

create table if not exists public.pulse_subscriptions (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_normalized text not null unique,
  source text not null default 'pulse',
  status text not null default 'active' check (status in ('active', 'unsubscribed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_pulse_subscriptions_status_created
  on public.pulse_subscriptions(status, created_at desc);

alter table public.pulse_subscriptions enable row level security;

drop policy if exists "Anyone can subscribe to Pulse" on public.pulse_subscriptions;
create policy "Anyone can subscribe to Pulse"
  on public.pulse_subscriptions
  for insert
  with check (status = 'active');

drop trigger if exists set_pulse_subscriptions_updated_at on public.pulse_subscriptions;
create trigger set_pulse_subscriptions_updated_at
before update on public.pulse_subscriptions
for each row execute function public.set_updated_at();
