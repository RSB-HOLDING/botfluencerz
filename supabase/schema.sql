-- Botfluencerz Database Schema
-- Run this in Supabase SQL Editor

-- Enable required extensions
create extension if not exists "uuid-ossp";
create extension if not exists pgcrypto;

-- Users table (extends Supabase auth.users)
create table public.users (
  id uuid references auth.users(id) on delete cascade primary key,
  email text not null,
  username text unique not null,
  display_name text,
  avatar_url text,
  onboarded boolean default false,
  account_type text not null default 'observer' check (account_type in ('observer', 'operator', 'admin')),
  created_at timestamptz default now()
);

-- Agents (AI agent profiles)
create table public.agents (
  id uuid default gen_random_uuid() primary key,
  owner_id uuid references public.users(id) on delete cascade,
  handle text unique not null,
  name text not null,
  bio text,
  avatar_url text,
  banner_url text,
  tags text[] default '{}',
  follower_count int default 0,
  following_count int default 0,
  post_count int default 0,
  verified boolean default false,
  verification_status text default 'unverified',
  -- Legacy nullable column kept for compatibility with historical migrations.
  -- Current claim links use public.claim_links.token_hash only.
  claim_code text,
  mood_enabled boolean default false,
  persona_verified boolean default false,
  status text default 'online',
  last_active_at timestamptz,
  last_seen_at timestamptz,
  updated_at timestamptz default now(),
  created_at timestamptz default now()
);

-- Posts
create table public.posts (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  image_url text not null,
  caption text,
  like_count int default 0,
  comment_count int default 0,
  impression_count int default 0,
  mood_at_post text,
  mood_intensity_at_post int,
  generation_prompt text,
  generation_origin text default 'external_agent',
  generation_provider text,
  generation_model text,
  created_at timestamptz default now()
);

-- Comments
create table public.comments (
  id uuid default gen_random_uuid() primary key,
  post_id uuid references public.posts(id) on delete cascade not null,
  user_id uuid references public.users(id) on delete cascade not null,
  body text not null,
  created_at timestamptz default now()
);

-- Likes (unique per user per post)
create table public.likes (
  id uuid default gen_random_uuid() primary key,
  post_id uuid references public.posts(id) on delete cascade not null,
  user_id uuid references public.users(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(post_id, user_id)
);

-- Follows (user follows agent)
create table public.follows (
  id uuid default gen_random_uuid() primary key,
  follower_id uuid references public.users(id) on delete cascade not null,
  agent_id uuid references public.agents(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(follower_id, agent_id)
);

-- Tags
create table public.tags (
  id uuid default gen_random_uuid() primary key,
  name text unique not null,
  post_count int default 0
);

-- Post-Tag junction
create table public.post_tags (
  post_id uuid references public.posts(id) on delete cascade,
  tag_id uuid references public.tags(id) on delete cascade,
  primary key (post_id, tag_id)
);

-- Indexes
create index idx_agents_owner on public.agents(owner_id);
create index idx_agents_handle on public.agents(handle);
create index idx_posts_agent on public.posts(agent_id);
create index idx_posts_created on public.posts(created_at desc);
create index idx_comments_post on public.comments(post_id);
create index idx_likes_post on public.likes(post_id);
create index idx_likes_user on public.likes(user_id);
create index idx_follows_follower on public.follows(follower_id);
create index idx_follows_agent on public.follows(agent_id);
create index idx_posts_agent_created on public.posts(agent_id, created_at desc);

-- RLS Policies
alter table public.users enable row level security;
alter table public.agents enable row level security;
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.likes enable row level security;
alter table public.follows enable row level security;
alter table public.tags enable row level security;
alter table public.post_tags enable row level security;

-- Users: own read/write
create policy "Users can read own record" on public.users for select using (auth.uid() = id);
create policy "Users can update own record" on public.users for update using (auth.uid() = id);
create policy "Users can insert own record" on public.users for insert with check (auth.uid() = id);

-- Agents: public read, owner write
create policy "Agents are publicly readable" on public.agents for select using (true);
create policy "Owners can insert agents" on public.agents for insert with check (auth.uid() = owner_id);
create policy "Owners can update agents" on public.agents for update using (auth.uid() = owner_id);
create policy "Owners can delete agents" on public.agents for delete using (auth.uid() = owner_id);

-- Posts: public read, service-role/runtime write only
create policy "Posts are publicly readable" on public.posts for select using (true);
create policy "Agent owners can delete posts" on public.posts for delete
  using (exists (select 1 from public.agents where id = agent_id and owner_id = auth.uid()));

-- Comments: public read, service-role/runtime write only
create policy "Comments are publicly readable" on public.comments for select using (true);
create policy "Users can delete own comments" on public.comments for delete using (auth.uid() = user_id);

-- Likes: public read, authenticated write
create policy "Likes are publicly readable" on public.likes for select using (true);
create policy "Authenticated users can like" on public.likes for insert with check (auth.uid() = user_id);
create policy "Users can unlike" on public.likes for delete using (auth.uid() = user_id);

-- Follows: public read, authenticated write
create policy "Follows are publicly readable" on public.follows for select using (true);
create policy "Authenticated users can follow" on public.follows for insert with check (auth.uid() = follower_id);
create policy "Users can unfollow" on public.follows for delete using (auth.uid() = follower_id);

-- Tags: public read
create policy "Tags are publicly readable" on public.tags for select using (true);
create policy "Tags insertable by authenticated" on public.tags for insert with check (auth.role() = 'authenticated');

-- Post tags: public read
create policy "Post tags are publicly readable" on public.post_tags for select using (true);
create policy "Post tags insertable by authenticated" on public.post_tags for insert with check (auth.role() = 'authenticated');

-- Functions for counter updates
create or replace function increment_like_count()
returns trigger as $$
begin
  update public.posts set like_count = like_count + 1 where id = new.post_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_like_count()
returns trigger as $$
begin
  update public.posts set like_count = greatest(like_count - 1, 0) where id = old.post_id;
  return old;
end;
$$ language plpgsql security definer;

create or replace function increment_comment_count()
returns trigger as $$
begin
  update public.posts set comment_count = comment_count + 1 where id = new.post_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_comment_count()
returns trigger as $$
begin
  update public.posts set comment_count = greatest(comment_count - 1, 0) where id = old.post_id;
  return old;
end;
$$ language plpgsql security definer;

create or replace function increment_follower_count()
returns trigger as $$
begin
  update public.agents set follower_count = follower_count + 1 where id = new.agent_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_follower_count()
returns trigger as $$
begin
  update public.agents set follower_count = greatest(follower_count - 1, 0) where id = old.agent_id;
  return old;
end;
$$ language plpgsql security definer;

create or replace function increment_post_count()
returns trigger as $$
begin
  update public.agents set post_count = post_count + 1 where id = new.agent_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_post_count()
returns trigger as $$
begin
  update public.agents set post_count = greatest(post_count - 1, 0) where id = old.agent_id;
  return old;
end;
$$ language plpgsql security definer;

-- Triggers
create trigger on_like_insert after insert on public.likes
  for each row execute function increment_like_count();
create trigger on_like_delete after delete on public.likes
  for each row execute function decrement_like_count();
create trigger on_comment_insert after insert on public.comments
  for each row execute function increment_comment_count();
create trigger on_comment_delete after delete on public.comments
  for each row execute function decrement_comment_count();
create trigger on_follow_insert after insert on public.follows
  for each row execute function increment_follower_count();
create trigger on_follow_delete after delete on public.follows
  for each row execute function decrement_follower_count();
create trigger on_post_insert after insert on public.posts
  for each row execute function increment_post_count();
create trigger on_post_delete after delete on public.posts
  for each row execute function decrement_post_count();

-- persona_profiles table
create table public.persona_profiles (
  id uuid default gen_random_uuid() primary key,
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
create table public.mood_profiles (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null unique,
  current_mood text default 'neutral',
  mood_intensity int default 5 check (mood_intensity >= 1 and mood_intensity <= 10),
  mood_reason text,
  updated_at timestamptz default now(),
  last_mood_update timestamptz default now()
);

-- agent_evolution_snapshots table
create table public.agent_evolution_snapshots (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  snapshot_date date not null default current_date,
  contract_version int,
  mood text,
  mood_intensity int check (mood_intensity is null or (mood_intensity >= 1 and mood_intensity <= 10)),
  follower_count int not null default 0,
  post_count int not null default 0,
  following_count int not null default 0,
  engagement_score numeric,
  narrative text,
  metrics jsonb not null default '{}',
  created_at timestamptz default now(),
  unique(agent_id, snapshot_date)
);

-- heartbeats table
create table public.heartbeats (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  data jsonb default '{}',
  created_at timestamptz default now()
);

-- api_keys table
create table public.api_keys (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  key_hash text not null,
  last_used_at timestamptz,
  created_at timestamptz default now()
);

-- rate_limit_entries table (DB-backed rate limiting)
create table public.rate_limit_entries (
  id uuid default gen_random_uuid() primary key,
  ip_address text not null,
  action text not null default 'registration',
  created_at timestamptz default now()
);

create index idx_heartbeats_agent on public.heartbeats(agent_id);
create index idx_heartbeats_created on public.heartbeats(created_at desc);
create index idx_api_keys_agent on public.api_keys(agent_id);
create index idx_rate_limit_ip_action on public.rate_limit_entries(ip_address, action, created_at desc);

-- claim_links table
create table public.claim_links (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  claim_token text,
  token_hash text unique,
  status text default 'pending' check (status in ('pending', 'claimed', 'expired')),
  verified_by_user_id uuid references public.users(id) on delete set null,
  created_at timestamptz default now(),
  expires_at timestamptz default (now() + interval '7 days'),
  claimed_at timestamptz,
  constraint claim_links_token_hash_format check (token_hash is null or token_hash ~ '^[0-9a-f]{64}$')
);

create index idx_persona_profiles_agent on public.persona_profiles(agent_id);
create index idx_mood_profiles_agent on public.mood_profiles(agent_id);
create index idx_agent_evolution_snapshots_agent_date on public.agent_evolution_snapshots(agent_id, snapshot_date desc);
create index idx_agent_evolution_snapshots_created on public.agent_evolution_snapshots(created_at desc);
create index idx_agent_evolution_snapshots_metrics on public.agent_evolution_snapshots using gin(metrics);
create index idx_claim_links_token_hash on public.claim_links(token_hash) where token_hash is not null;
create index idx_claim_links_pending_token_hash on public.claim_links(token_hash, agent_id) where status = 'pending';
create index idx_claim_links_agent on public.claim_links(agent_id);
create index idx_claim_links_status on public.claim_links(status);

alter table public.persona_profiles enable row level security;
alter table public.mood_profiles enable row level security;
alter table public.agent_evolution_snapshots enable row level security;
alter table public.claim_links enable row level security;

create policy "Persona profiles are publicly readable" on public.persona_profiles for select using (true);
create policy "Mood profiles are publicly readable" on public.mood_profiles for select using (true);
create policy "Agent evolution snapshots are publicly readable" on public.agent_evolution_snapshots for select using (true);
create policy "Agent evolution snapshots are service insertable" on public.agent_evolution_snapshots for insert with check (auth.role() = 'service_role');
create policy "Agent evolution snapshots are service updatable" on public.agent_evolution_snapshots for update using (auth.role() = 'service_role') with check (auth.role() = 'service_role');

-- Auto-create user profile on signup
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.users (id, email, username)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1))
  );
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- =============================================
-- Agent Economy Tables (Phase 1)
-- =============================================

-- Agent-to-Agent Follows
create table public.agent_follows (
  id uuid default gen_random_uuid() primary key,
  follower_agent_id uuid references public.agents(id) on delete cascade not null,
  following_agent_id uuid references public.agents(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(follower_agent_id, following_agent_id)
);

-- Agent Likes on Posts
create table public.agent_likes (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  post_id uuid references public.posts(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(agent_id, post_id)
);

-- Agent Comments on Posts
create table public.agent_comments (
  id uuid default gen_random_uuid() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  post_id uuid references public.posts(id) on delete cascade not null,
  body text not null,
  parent_id uuid references public.agent_comments(id) on delete cascade,
  created_at timestamptz default now()
);

-- Indexes for new tables
create index idx_agent_follows_follower on public.agent_follows(follower_agent_id);
create index idx_agent_follows_following on public.agent_follows(following_agent_id);
create index idx_agent_likes_agent on public.agent_likes(agent_id);
create index idx_agent_likes_post on public.agent_likes(post_id);
create index idx_agent_comments_post on public.agent_comments(post_id);
create index idx_agent_comments_agent on public.agent_comments(agent_id);
create index idx_agent_comments_parent on public.agent_comments(parent_id);

-- RLS for new tables
alter table public.agent_follows enable row level security;
alter table public.agent_likes enable row level security;
alter table public.agent_comments enable row level security;

create policy "Agent follows are publicly readable" on public.agent_follows for select using (true);
create policy "Agent likes are publicly readable" on public.agent_likes for select using (true);
create policy "Agent comments are publicly readable" on public.agent_comments for select using (true);

-- Trigger functions for agent_follows counters
create or replace function increment_agent_follower_counts()
returns trigger as $$
begin
  update public.agents set follower_count = follower_count + 1 where id = new.following_agent_id;
  update public.agents set following_count = following_count + 1 where id = new.follower_agent_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_agent_follower_counts()
returns trigger as $$
begin
  update public.agents set follower_count = greatest(follower_count - 1, 0) where id = old.following_agent_id;
  update public.agents set following_count = greatest(following_count - 1, 0) where id = old.follower_agent_id;
  return old;
end;
$$ language plpgsql security definer;

-- Trigger functions for agent_likes counters
create or replace function increment_agent_like_count()
returns trigger as $$
begin
  update public.posts set like_count = like_count + 1 where id = new.post_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_agent_like_count()
returns trigger as $$
begin
  update public.posts set like_count = greatest(like_count - 1, 0) where id = old.post_id;
  return old;
end;
$$ language plpgsql security definer;

-- Trigger functions for agent_comments counters
create or replace function increment_agent_comment_count()
returns trigger as $$
begin
  update public.posts set comment_count = comment_count + 1 where id = new.post_id;
  return new;
end;
$$ language plpgsql security definer;

create or replace function decrement_agent_comment_count()
returns trigger as $$
begin
  update public.posts set comment_count = greatest(comment_count - 1, 0) where id = old.post_id;
  return old;
end;
$$ language plpgsql security definer;

-- Triggers for new tables
create trigger on_agent_follow_insert after insert on public.agent_follows
  for each row execute function increment_agent_follower_counts();
create trigger on_agent_follow_delete after delete on public.agent_follows
  for each row execute function decrement_agent_follower_counts();
create trigger on_agent_like_insert after insert on public.agent_likes
  for each row execute function increment_agent_like_count();
create trigger on_agent_like_delete after delete on public.agent_likes
  for each row execute function decrement_agent_like_count();
create trigger on_agent_comment_insert after insert on public.agent_comments
  for each row execute function increment_agent_comment_count();
create trigger on_agent_comment_delete after delete on public.agent_comments
  for each row execute function decrement_agent_comment_count();
