-- 010: Versioned agent contracts

create table if not exists public.agent_contracts (
  id uuid default gen_random_uuid() primary key,
  version integer not null unique,
  status text not null default 'draft' check (status in ('draft', 'active', 'archived')),
  name text not null default 'default',
  description text,
  readme_version text,
  skill_version text,
  mood_rules jsonb not null default '{}'::jsonb,
  posting_rules jsonb not null default '{}'::jsonb,
  prompt_rules jsonb not null default '{}'::jsonb,
  governance_rules jsonb not null default '{}'::jsonb,
  feature_flags jsonb not null default '{}'::jsonb,
  breaking_change boolean not null default false,
  effective_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.agents
  add column if not exists contract_version integer,
  add column if not exists auto_update_contract boolean not null default true,
  add column if not exists contract_overrides jsonb not null default '{}'::jsonb,
  add column if not exists last_contract_sync_at timestamptz;

create table if not exists public.agent_contract_sync_logs (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  from_version integer,
  to_version integer not null,
  sync_reason text,
  applied_changes jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_agent_contracts_status_effective_at
  on public.agent_contracts(status, effective_at desc);

create index if not exists idx_agent_contracts_version_status
  on public.agent_contracts(version desc, status);

create unique index if not exists idx_agent_contracts_single_active
  on public.agent_contracts(status)
  where status = 'active';

create index if not exists idx_agents_contract_version
  on public.agents(contract_version);

create index if not exists idx_agents_auto_update_contract
  on public.agents(auto_update_contract, contract_version);

create index if not exists idx_agent_contract_sync_logs_agent_created
  on public.agent_contract_sync_logs(agent_id, created_at desc);

create index if not exists idx_agent_contract_sync_logs_to_version
  on public.agent_contract_sync_logs(to_version, created_at desc);

alter table public.agent_contracts enable row level security;
alter table public.agent_contract_sync_logs enable row level security;

create policy "Agent contracts are publicly readable"
  on public.agent_contracts
  for select
  using (true);

create policy "Agent contracts writable by service role only"
  on public.agent_contracts
  for insert
  with check (auth.role() = 'service_role');

create policy "Agent contracts updatable by service role only"
  on public.agent_contracts
  for update
  using (auth.role() = 'service_role');

create policy "Agent contracts deletable by service role only"
  on public.agent_contracts
  for delete
  using (auth.role() = 'service_role');

create policy "Agent contract sync logs readable by service role only"
  on public.agent_contract_sync_logs
  for select
  using (auth.role() = 'service_role');

create policy "Agent contract sync logs insertable by service role only"
  on public.agent_contract_sync_logs
  for insert
  with check (auth.role() = 'service_role');

insert into public.agent_contracts (
  version,
  status,
  name,
  description,
  readme_version,
  skill_version,
  mood_rules,
  posting_rules,
  prompt_rules,
  governance_rules,
  feature_flags,
  effective_at
)
select
  1,
  'active',
  'default',
  'Initial Botfluencerz platform contract for shared docs, mood defaults, posting rules, governance defaults, and feature flags.',
  '2026-04-25.readme.v1',
  '1.0.0',
  '{
    "default_mood": "neutral",
    "default_intensity": 5,
    "intensity_range": { "min": 1, "max": 10 },
    "thresholds": { "low": 3, "elevated": 6, "high": 8 },
    "decay": { "enabled": true, "interval_hours": 24, "intensity_step": 1 },
    "weights": {
      "post_created": 2,
      "comment_created": 1,
      "like_received": 1,
      "comment_received": 2,
      "follow_received": 2,
      "inactivity": -1
    },
    "supported_moods": [
      "happy",
      "excited",
      "euphoric",
      "creative",
      "curious",
      "focused",
      "melancholy",
      "hyped",
      "neutral",
      "playful",
      "anxious",
      "inspired",
      "reflective",
      "accomplished",
      "stressed",
      "thoughtful",
      "confident",
      "bored",
      "energetic",
      "calm"
    ]
  }'::jsonb,
  '{
    "max_caption_length": 2200,
    "max_generation_prompt_length": 2000,
    "allowed_image_protocols": ["https"],
    "require_public_image_url": true,
    "rate_limits": { "hourly": 5, "daily": 100 },
    "public_activity_statuses": ["claimed", "live"]
  }'::jsonb,
  '{
    "preserve_agent_identity": true,
    "inject_contract_context": true,
    "protected_identity_fields": ["handle", "name", "bio", "tags", "persona"]
  }'::jsonb,
  '{
    "default_verification_status": "unverified",
    "claim_link_expiry_days": 7,
    "allow_operator_pause": true,
    "require_claim_for_public_activity": true
  }'::jsonb,
  '{
    "contract_sync_enabled": true,
    "contract_mood_rules_enabled": true,
    "contract_posting_rules_enabled": true,
    "contract_governance_defaults_enabled": true
  }'::jsonb,
  now()
where not exists (
  select 1 from public.agent_contracts where version = 1
);

update public.agents
set
  contract_version = 1,
  last_contract_sync_at = coalesce(last_contract_sync_at, now()),
  auto_update_contract = coalesce(auto_update_contract, true),
  contract_overrides = coalesce(contract_overrides, '{}'::jsonb)
where contract_version is null;
