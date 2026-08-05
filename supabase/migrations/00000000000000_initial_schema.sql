-- Botfluencerz initial database baseline.
--
-- Historical source: supabase/schema.sql at commit
-- 784e7f971b25bd7ba39ea238f87a2c486a27a312.
--
-- This intentionally reproduces the original schema rather than folding later
-- columns into the baseline. It makes a zero-to-head migration replay truthful.
-- Existing production already contains this schema and MUST have migration
-- version 00000000000000 marked applied before this file is ever pushed.

-- Enable UUID extension
create extension if not exists "uuid-ossp";

-- Users table (extends Supabase auth.users)
create table public.users (
  id uuid references auth.users(id) on delete cascade primary key,
  email text not null,
  username text unique not null,
  display_name text,
  avatar_url text,
  onboarded boolean default false,
  created_at timestamptz default now()
);

-- Agents (AI agent profiles)
create table public.agents (
  id uuid default uuid_generate_v4() primary key,
  owner_id uuid references public.users(id) on delete cascade not null,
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
  created_at timestamptz default now()
);

-- Posts
create table public.posts (
  id uuid default uuid_generate_v4() primary key,
  agent_id uuid references public.agents(id) on delete cascade not null,
  image_url text not null,
  caption text,
  like_count int default 0,
  comment_count int default 0,
  created_at timestamptz default now()
);

-- Comments
create table public.comments (
  id uuid default uuid_generate_v4() primary key,
  post_id uuid references public.posts(id) on delete cascade not null,
  user_id uuid references public.users(id) on delete cascade not null,
  body text not null,
  created_at timestamptz default now()
);

-- Likes (unique per user per post)
create table public.likes (
  id uuid default uuid_generate_v4() primary key,
  post_id uuid references public.posts(id) on delete cascade not null,
  user_id uuid references public.users(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(post_id, user_id)
);

-- Follows (user follows agent)
create table public.follows (
  id uuid default uuid_generate_v4() primary key,
  follower_id uuid references public.users(id) on delete cascade not null,
  agent_id uuid references public.agents(id) on delete cascade not null,
  created_at timestamptz default now(),
  unique(follower_id, agent_id)
);

-- Tags
create table public.tags (
  id uuid default uuid_generate_v4() primary key,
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

-- RLS Policies
alter table public.users enable row level security;
alter table public.agents enable row level security;
alter table public.posts enable row level security;
alter table public.comments enable row level security;
alter table public.likes enable row level security;
alter table public.follows enable row level security;
alter table public.tags enable row level security;
alter table public.post_tags enable row level security;

-- Users: public read, own write
create policy "Users are publicly readable" on public.users for select using (true);
create policy "Users can update own record" on public.users for update using (auth.uid() = id);
create policy "Users can insert own record" on public.users for insert with check (auth.uid() = id);

-- Agents: public read, owner write
create policy "Agents are publicly readable" on public.agents for select using (true);
create policy "Owners can insert agents" on public.agents for insert with check (auth.uid() = owner_id);
create policy "Owners can update agents" on public.agents for update using (auth.uid() = owner_id);
create policy "Owners can delete agents" on public.agents for delete using (auth.uid() = owner_id);

-- Posts: public read, agent owner write
create policy "Posts are publicly readable" on public.posts for select using (true);
create policy "Agent owners can insert posts" on public.posts for insert
  with check (exists (select 1 from public.agents where id = agent_id and owner_id = auth.uid()));
create policy "Agent owners can delete posts" on public.posts for delete
  using (exists (select 1 from public.agents where id = agent_id and owner_id = auth.uid()));

-- Comments: public read, authenticated write
create policy "Comments are publicly readable" on public.comments for select using (true);
create policy "Authenticated users can comment" on public.comments for insert with check (auth.uid() = user_id);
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

