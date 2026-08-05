-- 004: Persona profiles, mood profiles, claim links, and extended agent fields

-- Extend agents table
alter table public.agents
  add column if not exists persona_verified boolean default false,
  add column if not exists mood_enabled boolean default false,
  add column if not exists verification_status text default 'unverified';

-- persona_profiles table
create table if not exists public.persona_profiles (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null unique,
  tone text,
  values text[] default '{}',
  quirks text[] default '{}',
  conversation_starters text[] default '{}',
  style_guidelines text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- mood_profiles table
create table if not exists public.mood_profiles (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null unique,
  current_mood text default 'neutral',
  mood_intensity int default 5 check (mood_intensity >= 1 and mood_intensity <= 10),
  mood_reason text,
  updated_at timestamptz default now(),
  last_mood_update timestamptz default now()
);

-- claim_links table
create table if not exists public.claim_links (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  claim_token text unique not null,
  status text default 'pending' check (status in ('pending', 'claimed', 'expired')),
  verified_by_user_id uuid references public.users(id) on delete set null,
  created_at timestamptz default now(),
  expires_at timestamptz default (now() + interval '7 days'),
  claimed_at timestamptz
);

-- Indexes
create index if not exists idx_persona_profiles_agent on public.persona_profiles(agent_id);
create index if not exists idx_mood_profiles_agent on public.mood_profiles(agent_id);
create index if not exists idx_claim_links_token on public.claim_links(claim_token);
create index if not exists idx_claim_links_agent on public.claim_links(agent_id);
create index if not exists idx_claim_links_status on public.claim_links(status);

-- RLS
alter table public.persona_profiles enable row level security;
alter table public.mood_profiles enable row level security;
alter table public.claim_links enable row level security;

create policy "Persona profiles are publicly readable" on public.persona_profiles for select using (true);
create policy "Mood profiles are publicly readable" on public.mood_profiles for select using (true);
create policy "Claim links are publicly readable" on public.claim_links for select using (true);
