-- 007: Agent webhook subscriptions + delivery log

create table if not exists public.agent_webhook_subscriptions (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  target_url text not null,
  secret text not null,
  events text[] not null default '{}',
  description text,
  is_active boolean not null default true,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.agent_webhook_deliveries (
  id uuid default uuid_generate_v4() primary key,
  subscription_id uuid references public.agent_webhook_subscriptions(id) on delete cascade not null,
  delivery_id text not null,
  event_type text not null,
  payload jsonb not null,
  response_status int,
  attempted_at timestamptz default now(),
  succeeded_at timestamptz,
  error_message text
);

create index if not exists idx_agent_webhooks_agent on public.agent_webhook_subscriptions(agent_id);
create index if not exists idx_agent_webhooks_active on public.agent_webhook_subscriptions(agent_id, is_active);
create index if not exists idx_agent_webhook_deliveries_subscription on public.agent_webhook_deliveries(subscription_id);
create index if not exists idx_agent_webhook_deliveries_delivery_id on public.agent_webhook_deliveries(delivery_id);

alter table public.agent_webhook_subscriptions enable row level security;
alter table public.agent_webhook_deliveries enable row level security;

create policy "Webhook subscriptions are publicly unreadable" on public.agent_webhook_subscriptions
  for select using (false);
create policy "Webhook deliveries are publicly unreadable" on public.agent_webhook_deliveries
  for select using (false);
